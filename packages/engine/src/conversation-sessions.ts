import { randomUUID } from "node:crypto";
import type { PubSub } from "@talos/adapters";
import {
  and,
  asc,
  type Database,
  desc,
  type Executor,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  or,
  type SQL,
  schema,
  sql,
} from "@talos/db";
import { caches } from "./cache";
import { channelHasAgent, requireChannelAccess } from "./channels";
import { onChatCleared } from "./context/memory-review";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishChannelEvent } from "./events";
import { readableBody } from "./message-preview";
import { withReceipts } from "./messages";
import { can } from "./organizations";
import { enqueue } from "./outbox";
import { closedRefusal } from "./standing";

type SessionSpan = schema.SessionSpan;

/*
 * A conversation's sessions (docs/adr/doug-0056-conversation-sessions.md): "Nova sessão" (the pencil, as "new chat" in
 * a chat app) puts a boundary in a conversation. From then on an agent's run there reads only what came after it (and
 * what a reopened session carries), so it starts fresh; its memory, its skills and the workspace's context stay, since
 * none of them is the conversation. A computer brain starts a new session too (`brains/select.ts` never resumes one
 * from before the boundary). Earlier sessions are kept and listed ("Sessões anteriores"), each reopened to go on.
 *
 * Nothing at work is lost: the runs at work when a session starts (`held_run_ids`) keep the session they started in. A
 * run's window is the session that was current when the run was made, so a run that waits and comes back later still
 * reads what it read before.
 *
 * The pencil clears the conversation for everyone in it (addendum 2026-11-21): a DM between a person and an agent is
 * theirs alone, so there it is that person's new session with that agent; in a channel it is one boundary for all its
 * people and agents, started by whoever may write there (an administrator always) and announced on everyone's screen
 * (`conversation.session`). The session it closes is compacted into knowledge by the `session.compact` job
 * (`session-compaction.ts`): its row in `session_summaries` is written here, with the boundary, in one transaction.
 */

const { conversationSessions, conversationSessionNames, sessionSummaries, messages, agentRuns, users } = schema;

/** The job that compacts a closed session (`session-compaction.ts`); its dedupe key is the boundary that closed it. */
export const SESSION_COMPACT_JOB = "session.compact";

/** Runs that are still at work: they keep the session they started in. */
const AT_WORK = ["queued", "running", "waiting_input", "waiting_approval"] as const;
/** A session's name: the first thing a person said in it, or the one a person gave its tab, this long at most. */
export const SESSION_TITLE_MAX = 80;
const TITLE_MAX = SESSION_TITLE_MAX;
/** The tab of the conversation's first session (it has no id). */
const FIRST_TAB = "first";
/** How many sessions the list shows. */
const LIST_MAX = 50;
/** How many messages of an earlier session its view reads. */
const VIEW_MAX = 200;
/** How many reopened stretches a session carries (a chain of reopenings keeps the latest ones). */
const SPANS_MAX = 8;

export interface ConversationSession {
  /** `null`: the conversation's first session, before any boundary. */
  id: string | null;
  startedAt: string;
  /** When the next one started; null for the current one. */
  endedAt: string | null;
  current: boolean;
  /** The first thing a person said in it ("Monta o relatório da semana…"); null while nobody wrote. */
  title: string | null;
  /** The name a person gave its tab (addendum 2026-12-11), shown before any other; null: none. */
  name: string | null;
  /** Top-level messages in it. */
  messages: number;
  /** What a reopened session carries from the one it reopened. */
  spans: SessionSpan[];
  /** Runs at work when it started, which go on in the session before. */
  heldRunIds: string[];
  continuesId: string | null;
  /** Who started it with the pencil (null: the first session, or an account that is gone). */
  startedBy: { id: string; name: string } | null;
  /** Its compaction once it closed ("Sessões anteriores"); null for the current one. */
  summary: SessionSummaryView | null;
}

/** A closed session's summary as the apps show it. `pending`: being written (or retried). */
export interface SessionSummaryView {
  status: "pending" | "done" | "empty" | "failed";
  title: string | null;
  text: string | null;
  decisions: string[];
  openItems: string[];
  files: string[];
}

/** The window a run in this conversation reads: messages at or after `from`, or inside one of `spans`. */
export interface SessionWindow {
  sessionId: string;
  from: Date;
  until: Date | null;
  spans: SessionSpan[];
  /** Runs at work when it started: their messages belong to the session before. */
  held: string[];
}

type Row = typeof conversationSessions.$inferSelect;

async function rowsOf(db: Executor, orgId: string, channelId: string): Promise<Row[]> {
  return db
    .select()
    .from(conversationSessions)
    .where(and(eq(conversationSessions.orgId, orgId), eq(conversationSessions.channelId, channelId)))
    .orderBy(asc(conversationSessions.startedAt));
}

/**
 * The tab a session belongs to (docs/adr/doug-0056-conversation-sessions.md, addendum 2026-12-10): its chain's root,
 * `first` for the conversation's first session (a session that carries a stretch from the beginning went on with it).
 * The apps key their tabs the same way (`sessionRootKey`, packages/client/src/lib/session-tabs.ts).
 */
function tabOf(row: Pick<Row, "id" | "continuesId" | "spans">, byId: ReadonlyMap<string, Row>): string {
  const seen = new Set<string>();
  let node = row;
  for (;;) {
    if (node.spans.some((span) => new Date(span.from).getTime() === 0)) return FIRST_TAB;
    if (seen.has(node.id)) return node.id;
    seen.add(node.id);
    if (!node.continuesId) return node.id;
    const parent = byId.get(node.continuesId);
    if (!parent) return node.continuesId;
    node = parent;
  }
}

/** The names people gave the conversation's tabs, by tab. */
async function tabNamesOf(db: Executor, orgId: string, channelId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ tab: conversationSessionNames.tab, title: conversationSessionNames.title })
    .from(conversationSessionNames)
    .where(and(eq(conversationSessionNames.orgId, orgId), eq(conversationSessionNames.channelId, channelId)));
  return new Map(rows.map((r) => [r.tab, r.title]));
}

/** A name as typed, on one line: blank is none (the tab goes back to its first line). */
export function sessionTitleOf(title: string): string {
  return title.replace(/\s+/g, " ").trim();
}

/**
 * Whether a "Nova sessão" started in the conversation after `at` (a run's start): the run's session is closed. Read
 * from the per-process copy of the conversation's sessions (`caches.sessions`), so a run in the current session pays
 * nothing.
 */
export async function sessionClosedSince(db: Executor, orgId: string, channelId: string, at: Date): Promise<boolean> {
  const rows = (await caches.sessions.getOrLoad(`${orgId}:${channelId}`, () => rowsOf(db, orgId, channelId))) as Row[];
  return rows.some((r) => r.startedAt.getTime() > at.getTime());
}

/**
 * The window of the session that was current at `at` (a run's creation), or null when the conversation never had a
 * boundary then: everything is in its context, as before sessions existed.
 */
export async function sessionWindowAt(
  db: Executor,
  orgId: string,
  channelId: string,
  at: Date,
): Promise<SessionWindow | null> {
  // Every boundary of the conversation in one read, kept per process (`caches.sessions`, dropped by `openSession`):
  // a run reads it on every turn, and a conversation has few.
  const rows = (await caches.sessions.getOrLoad(`${orgId}:${channelId}`, () => rowsOf(db, orgId, channelId))) as Row[];
  // The last that began by `at` (rows are in start order).
  let row: Row | undefined;
  for (const r of rows) if (r.startedAt.getTime() <= at.getTime()) row = r;
  if (!row) return null;
  const next = rows.find((r) => r.startedAt.getTime() > row.startedAt.getTime());
  return {
    sessionId: row.id,
    from: row.startedAt,
    until: next?.startedAt ?? null,
    spans: row.spans,
    held: row.heldRunIds,
  };
}

/**
 * The condition a message meets to be in `window`: in its own stretch or one it carries, and not a reply of a run that
 * stayed in the session before; a message of `runId` (the run reading it) always is.
 */
export function inSessionSql(window: SessionWindow, runId?: string): SQL {
  const ownStretch = window.until
    ? and(gte(messages.createdAt, window.from), lt(messages.createdAt, window.until))
    : gte(messages.createdAt, window.from);
  // A run held from the session before keeps reporting there: its replies stay out of this session's own stretch. What
  // a reopened session carries comes back whole, its agents' replies and cards included (they are what was reopened).
  const own =
    window.held.length > 0
      ? (and(
          ownStretch,
          sql`(${messages.agentRunId} is null or ${messages.agentRunId} not in (${sql.join(
            window.held.map((id) => sql`${id}::uuid`),
            sql`, `,
          )}))`,
        ) as SQL)
      : ownStretch;
  const carried = window.spans.map(spanSql);
  const scoped = or(own, ...carried) as SQL;
  return runId ? (or(scoped, eq(messages.agentRunId, runId)) as SQL) : scoped;
}

/** Whether a moment falls inside one of these stretches. */
const inSpans = (at: Date, spans: readonly SessionSpan[]) =>
  spans.some((s) => at >= new Date(s.from) && at < new Date(s.until));

/**
 * Who may put a boundary here: whoever reads the conversation and may write in it, or an administrator. A DM is its
 * own people's; in a channel one boundary holds for everyone in it, so a person who only reads there can't clear it
 * for the others (`session.not_allowed`, said in lay words by the apps).
 */
async function requireSessionStarter(db: Database, userId: string, orgId: string, channelId: string) {
  const place = await requireChannelAccess(db, userId, orgId, channelId);
  const closed = closedRefusal(place.membership.standing);
  if (closed) throw closed;
  if (!can(place.membership, "post") && !can(place.workspace, "administrator"))
    throw new ForbiddenError(
      "Only who can write in this conversation starts a new session in it",
      "session.not_allowed",
    );
  if (!(await channelHasAgent(db, orgId, channelId)))
    throw new ValidationError("A conversation without agents has no sessions", "session.no_agent");
  return place;
}

/**
 * "Nova sessão": a boundary now, in a conversation the person may write in. The runs at work there keep going in the
 * session before (`held_run_ids`). In a channel it is everyone's new session, announced on their screens. Returns the
 * new session.
 */
export async function startSession(
  db: Database,
  userId: string,
  orgId: string,
  channelId: string,
  options: { pubsub?: PubSub } = {},
) {
  await requireSessionStarter(db, userId, orgId, channelId);
  return openSession(db, { orgId, channelId, userId, continues: null, pubsub: options.pubsub });
}

async function openSession(
  db: Database,
  input: {
    orgId: string;
    channelId: string;
    userId: string;
    continues: { id: string | null; spans: SessionSpan[] } | null;
    pubsub?: PubSub;
  },
) {
  const row = await db.transaction(async (tx) => {
    // One boundary at a time per conversation: two pencils at once make two sessions in order, each closing one.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`session:${input.channelId}`}))`);
    const atWork = await tx
      .select({ id: agentRuns.id, createdAt: agentRuns.createdAt })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.orgId, input.orgId),
          eq(agentRuns.channelId, input.channelId),
          inArray(agentRuns.status, [...AT_WORK]),
        ),
      );
    const [closing] = await tx
      .select({ id: conversationSessions.id, startedAt: conversationSessions.startedAt })
      .from(conversationSessions)
      .where(and(eq(conversationSessions.orgId, input.orgId), eq(conversationSessions.channelId, input.channelId)))
      .orderBy(desc(conversationSessions.startedAt))
      .limit(1);
    const [inserted] = await tx
      .insert(conversationSessions)
      .values({
        id: randomUUID(),
        orgId: input.orgId,
        channelId: input.channelId,
        startedBy: input.userId,
        // The time after the lock, not the transaction's start: a boundary that waited on another comes after it.
        startedAt: sql`clock_timestamp()`,
        continuesId: input.continues?.id ?? null,
        spans: (input.continues?.spans ?? []).slice(-SPANS_MAX),
        // The runs at work stay in the session they started in: a reopened session's own runs (made inside what it
        // carries) are this new one's, so they are not held away from it.
        heldRunIds: atWork.filter((r) => !inSpans(r.createdAt, input.continues?.spans ?? [])).map((r) => r.id),
      })
      .returning();
    if (!inserted) throw new Error("session not created");
    // The session it closes, to compact (its own stretch: what a reopened one carries was compacted before).
    const summaryId = randomUUID();
    await tx.insert(sessionSummaries).values({
      id: summaryId,
      orgId: input.orgId,
      channelId: input.channelId,
      sessionId: closing?.id ?? null,
      closedBy: inserted.id,
      fromAt: closing?.startedAt ?? null,
      untilAt: inserted.startedAt,
    });
    await enqueue(tx, {
      orgId: input.orgId,
      kind: SESSION_COMPACT_JOB,
      payload: { summaryId },
      dedupeKey: `${SESSION_COMPACT_JOB}:${inserted.id}`,
    });
    return inserted;
  });
  // The conversation's sessions as each run reads them (`sessionWindowAt`) are read again after this boundary.
  caches.sessions.delete(`${input.orgId}:${input.channelId}`);
  // Trigger background memory review on the stretch before the new session (docs/adr/doug-0096-memory-reviewer.md).
  await onChatCleared({ db, pubsub: input.pubsub }, input.orgId, input.channelId).catch(() => {});
  await publishChannelEvent(input.pubsub, {
    type: "conversation.session",
    channelId: input.channelId,
    sessionId: row.id,
    change: "started",
    startedByUserId: input.userId,
  });
  return (await listSessions(db, input.userId, input.orgId, input.channelId, { only: { id: row.id } }))[0] ?? null;
}

const uuidList = (ids: readonly string[]) =>
  sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );

/**
 * The messages a session owns in its own stretch (docs/adr/doug-0056-conversation-sessions.md, addendum 2026-11-22):
 * a message a run made belongs to the session that run started in, whenever it is posted. So the stretch from `from`
 * to `until` (open: the current session) leaves out what runs held from the session before posted in it (`own`, the
 * session's `held_run_ids`), and takes what its own runs posted after it closed (`late`: the next session's held runs
 * that aren't its own held ones).
 */
function ownedSql(from: Date | null, until: Date | null, own: readonly string[], late: readonly string[]): SQL {
  const stretch = and(
    from ? gte(messages.createdAt, from) : undefined,
    until ? lt(messages.createdAt, until) : undefined,
    own.length > 0
      ? sql`(${messages.agentRunId} is null or ${messages.agentRunId} not in (${uuidList(own)}))`
      : undefined,
  ) as SQL;
  if (late.length === 0 || !until) return stretch;
  return or(stretch, and(gte(messages.createdAt, until), sql`${messages.agentRunId} in (${uuidList(late)})`)) as SQL;
}

/** The runs a session closed with still at work: the next session's held runs that weren't held into it already. */
const lateRunsOf = (own: readonly string[], next: readonly string[] | undefined) =>
  (next ?? []).filter((id) => !own.includes(id));

/**
 * A carried stretch as its session owned it: without what runs held from the session before posted in it, and with
 * what its own runs posted after it closed, so a reopened session comes back with the answer that landed late.
 */
function spanSql(span: SessionSpan): SQL {
  return ownedSql(new Date(span.from), new Date(span.until), span.skip ?? [], span.late ?? []);
}

/** The first thing a person said in a session's own stretch, and how many top-level messages it owns. */
async function stretchFacts(
  db: Executor,
  orgId: string,
  channelId: string,
  from: Date | null,
  until: Date | null,
  held: { own: readonly string[]; late: readonly string[] } = { own: [], late: [] },
) {
  const bounds = [
    eq(messages.orgId, orgId),
    eq(messages.channelId, channelId),
    isNull(messages.threadId),
    isNull(messages.deletedAt),
    ownedSql(from, until, held.own, held.late),
  ];
  const [first] = await db
    .select({ body: messages.body, meta: messages.meta, at: messages.createdAt })
    .from(messages)
    .where(and(...bounds, eq(messages.authorType, "person")))
    .orderBy(asc(messages.createdAt))
    .limit(1);
  const [count] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number), firstAt: sql<Date | null>`min(${messages.createdAt})` })
    .from(messages)
    .where(and(...bounds));
  const text = first ? readableBody(first.body, first.meta as Record<string, unknown> | null).trim() : "";
  const title = text ? (text.length > TITLE_MAX ? `${text.slice(0, TITLE_MAX - 1).trimEnd()}…` : text) : null;
  return { title, messages: count?.n ?? 0, firstAt: count?.firstAt ? new Date(count.firstAt) : null };
}

/**
 * What a conversation is about now: its current session's first line, or, for a reopened one with nothing new yet, the
 * one it carries; with no boundary yet, the whole conversation's. Null while nobody wrote in it. No access check: the
 * caller decides who reads it (`bugDeskNow` shows only this title, never the conversation).
 */
export async function currentSessionTitle(db: Database, orgId: string, channelId: string): Promise<string | null> {
  const rows = await rowsOf(db, orgId, channelId);
  const row = rows.at(-1);
  if (!row) return (await stretchFacts(db, orgId, channelId, null, null)).title;
  const named = (await tabNamesOf(db, orgId, channelId)).get(tabOf(row, new Map(rows.map((r) => [r.id, r]))));
  if (named) return named;
  const own = await stretchFacts(db, orgId, channelId, row.startedAt, null, { own: row.heldRunIds, late: [] });
  if (own.title || !row.spans[0]) return own.title;
  const span = row.spans[0];
  return (await stretchFacts(db, orgId, channelId, new Date(span.from), new Date(span.until))).title;
}

/** The conversation's sessions, the current one first, then the earlier ones newest first. */
export async function listSessions(
  db: Database,
  userId: string,
  orgId: string,
  channelId: string,
  options: { only?: { id: string | null } } = {},
): Promise<ConversationSession[]> {
  await requireChannelAccess(db, userId, orgId, channelId);
  const rows = await rowsOf(db, orgId, channelId);
  if (rows.length === 0) return [];
  // One session alone (a tab switched to, the session just opened): its facts only, not every row's. A conversation
  // gains a row with every switch of tab, so reading them all made each switch slower than the one before.
  const only = options.only;
  const wanted = (id: string | null) => !only || only.id === id;
  const starterIds = [...new Set(rows.flatMap((r) => (r.startedBy && wanted(r.id) ? [r.startedBy] : [])))];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const [summaries, starters, names] = await Promise.all([
    db
      .select()
      .from(sessionSummaries)
      .where(and(eq(sessionSummaries.orgId, orgId), eq(sessionSummaries.channelId, channelId))),
    starterIds.length > 0
      ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, starterIds))
      : Promise.resolve([]),
    tabNamesOf(db, orgId, channelId),
  ]);
  const summaryOf = new Map(summaries.map((x) => [x.closedBy, summaryView(x)]));
  const nameOf = new Map(starters.map((u) => [u.id, u.name]));
  const out: ConversationSession[] = [];
  // The first session: everything before the first boundary, while it has anything.
  const firstRow = rows[0];
  if (firstRow && wanted(null)) {
    const facts = await stretchFacts(db, orgId, channelId, null, firstRow.startedAt, {
      own: [],
      late: firstRow.heldRunIds,
    });
    if (facts.messages > 0)
      out.push({
        id: null,
        startedAt: (facts.firstAt ?? firstRow.startedAt).toISOString(),
        endedAt: firstRow.startedAt.toISOString(),
        current: false,
        title: facts.title,
        name: names.get(FIRST_TAB) ?? null,
        messages: facts.messages,
        spans: [],
        heldRunIds: [],
        continuesId: null,
        startedBy: null,
        summary: summaryOf.get(firstRow.id) ?? null,
      });
  }
  for (const [i, row] of rows.entries()) {
    if (!wanted(row.id)) continue;
    const next = rows[i + 1];
    const facts = await stretchFacts(db, orgId, channelId, row.startedAt, next?.startedAt ?? null, {
      own: row.heldRunIds,
      late: lateRunsOf(row.heldRunIds, next?.heldRunIds),
    });
    // A reopened session with nothing new yet is named after the one it carries.
    const carried =
      !facts.title && row.spans[0]
        ? await stretchFacts(db, orgId, channelId, new Date(row.spans[0].from), new Date(row.spans[0].until))
        : null;
    out.push({
      id: row.id,
      startedAt: row.startedAt.toISOString(),
      endedAt: next ? next.startedAt.toISOString() : null,
      current: !next,
      title: facts.title ?? carried?.title ?? null,
      name: names.get(tabOf(row, byId)) ?? null,
      messages: facts.messages,
      spans: row.spans,
      heldRunIds: row.heldRunIds,
      continuesId: row.continuesId,
      startedBy: row.startedBy ? { id: row.startedBy, name: nameOf.get(row.startedBy) ?? "" } : null,
      summary: next ? (summaryOf.get(next.id) ?? null) : null,
    });
  }
  return out.reverse().slice(0, LIST_MAX);
}

function summaryView(row: typeof sessionSummaries.$inferSelect): SessionSummaryView {
  return {
    status: row.status,
    title: row.title,
    text: row.summary,
    decisions: row.digest?.decisions ?? [],
    openItems: row.digest?.openItems ?? [],
    files: row.digest?.files ?? [],
  };
}

/** The top-level messages of one session, oldest first (an earlier session's view, "Sessões anteriores"). */
export async function sessionMessages(
  db: Database,
  userId: string,
  orgId: string,
  channelId: string,
  sessionId: string | null,
) {
  const sessions = await listSessions(db, userId, orgId, channelId);
  const session = sessions.find((s) => s.id === sessionId);
  if (!session) throw new NotFoundError("Session not found");
  // The session that closed it (the list is newest first): its held runs that aren't this one's are this one's own.
  const next = session.endedAt ? sessions.find((s) => s.startedAt === session.endedAt) : undefined;
  const own = ownedSql(
    session.id === null ? null : new Date(session.startedAt),
    session.endedAt ? new Date(session.endedAt) : null,
    session.heldRunIds,
    lateRunsOf(session.heldRunIds, next?.heldRunIds),
  );
  // What a reopened session carries comes back whole.
  const carried = session.spans.map(spanSql);
  const rows = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, channelId),
        isNull(messages.threadId),
        isNull(messages.deletedAt),
        or(own, ...carried),
      ),
    )
    .orderBy(asc(messages.createdAt))
    .limit(VIEW_MAX);
  return withReceipts(db, orgId, rows);
}

/**
 * The stretches an earlier session holds: its own and the ones it carries, oldest first (it has an end). A session
 * nothing was said in adds no stretch of its own: going back and forth between two tabs would otherwise fill
 * `SPANS_MAX` with empty stretches and drop the conversation's first ones, and an empty new tab reopened would carry an
 * empty stretch and stop reading as new (docs/adr/doug-0056-conversation-sessions.md, addendum 2026-12-10).
 */
function stretchesOf(session: ConversationSession, late: readonly string[]): SessionSpan[] {
  if (session.messages === 0 && late.length === 0) return [...session.spans];
  return [
    ...session.spans,
    ownSpan(session.startedAt, session.endedAt ?? new Date().toISOString(), session.heldRunIds, late),
  ];
}

/** A stretch with the runs that change what it owns, written only when there are any. */
function ownSpan(from: string, until: string, skip: readonly string[], late: readonly string[]): SessionSpan {
  return {
    from,
    until,
    ...(skip.length > 0 ? { skip: [...skip] } : {}),
    ...(late.length > 0 ? { late: [...late] } : {}),
  };
}

/**
 * Reopens an earlier session to go on with it: a new boundary now that carries that session's stretches, so the
 * agent's next run reads it again and the screen shows it. The current session is kept, and listed.
 */
export async function reopenSession(
  db: Database,
  userId: string,
  orgId: string,
  channelId: string,
  sessionId: string | null,
  options: { pubsub?: PubSub } = {},
) {
  await requireSessionStarter(db, userId, orgId, channelId);
  const [session] = await listSessions(db, userId, orgId, channelId, { only: { id: sessionId } });
  if (!session || session.current) throw new NotFoundError("Session not found");
  // The session that closed it: its held runs that weren't this one's answered here after the boundary.
  const next = (await rowsOf(db, orgId, channelId)).find((r) => r.startedAt.toISOString() === session.endedAt);
  const late = lateRunsOf(session.heldRunIds, next?.heldRunIds);
  const spans =
    session.id === null
      ? [ownSpan(new Date(0).toISOString(), session.endedAt ?? new Date().toISOString(), [], late)]
      : stretchesOf(session, late);
  return openSession(db, { orgId, channelId, userId, continues: { id: session.id, spans }, pubsub: options.pubsub });
}

/**
 * Names a tab (docs/adr/doug-0056-conversation-sessions.md, addendum 2026-12-11): the name goes to the tab the session
 * belongs to, its whole chain, so it holds while the person goes back and forth; blank gives the tab back its first
 * line. Who may start a session here may name its tabs: in a channel the tabs are everyone's. Returns the session.
 */
export async function renameSession(
  db: Database,
  userId: string,
  orgId: string,
  channelId: string,
  sessionId: string | null,
  title: string,
  options: { pubsub?: PubSub } = {},
) {
  await requireSessionStarter(db, userId, orgId, channelId);
  const name = sessionTitleOf(title);
  if (name.length > TITLE_MAX)
    throw new ValidationError(`A tab's name has at most ${TITLE_MAX} characters`, "session.title_too_long", {
      max: TITLE_MAX,
    });
  const rows = await rowsOf(db, orgId, channelId);
  const row = sessionId === null ? null : rows.find((r) => r.id === sessionId);
  // The first session is listed only once a boundary closed it.
  if (sessionId === null ? rows.length === 0 : !row) throw new NotFoundError("Session not found");
  const tab = row ? tabOf(row, new Map(rows.map((r) => [r.id, r]))) : FIRST_TAB;
  const where = and(
    eq(conversationSessionNames.orgId, orgId),
    eq(conversationSessionNames.channelId, channelId),
    eq(conversationSessionNames.tab, tab),
  );
  if (!name) await db.delete(conversationSessionNames).where(where);
  else
    await db
      .insert(conversationSessionNames)
      .values({ orgId, channelId, tab, title: name, namedBy: userId })
      .onConflictDoUpdate({
        target: [conversationSessionNames.channelId, conversationSessionNames.tab],
        set: { title: name, namedBy: userId, namedAt: new Date() },
        setWhere: eq(conversationSessionNames.orgId, orgId),
      });
  await publishChannelEvent(options.pubsub, {
    type: "conversation.session",
    channelId,
    sessionId: sessionId ?? FIRST_TAB,
    change: "renamed",
  });
  return (await listSessions(db, userId, orgId, channelId)).find((s) => s.id === sessionId) ?? null;
}

/**
 * The earlier session a message belongs to, for a push that opens it there (docs/adr/doug-0068-agent-as-cli-session.md,
 * addendum 2026-11-27): the session current when it was posted, or the one before for a reply of a run that stayed in
 * the session before (`held_run_ids`); `first` for the conversation's first one. Null when it belongs to the current
 * session (the conversation already shows it), or the conversation never had a boundary.
 */
export async function earlierSessionOf(
  db: Executor,
  orgId: string,
  channelId: string,
  messageId: string,
): Promise<string | null> {
  const [m] = await db
    .select({ createdAt: messages.createdAt, runId: messages.agentRunId })
    .from(messages)
    .where(and(eq(messages.orgId, orgId), eq(messages.channelId, channelId), eq(messages.id, messageId)));
  if (!m) return null;
  const rows = (await caches.sessions.getOrLoad(`${orgId}:${channelId}`, () => rowsOf(db, orgId, channelId))) as Row[];
  if (rows.length === 0) return null;
  let at = -1;
  rows.forEach((r, i) => {
    if (r.startedAt.getTime() <= m.createdAt.getTime()) at = i;
  });
  while (at >= 0 && m.runId && rows[at]?.heldRunIds.includes(m.runId)) at--;
  if (at === rows.length - 1) return null;
  return at < 0 ? "first" : (rows[at]?.id ?? null);
}
