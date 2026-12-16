import type { BlobStoreResolver } from "@talos/adapters";
import {
  and,
  type Database,
  desc,
  type Executor,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  rowsOf,
  type SQL,
  schema,
  sql,
} from "@talos/db";
import { type BlockSpec, blockSpecText, parseBlockSpec } from "@talos/ui/blocks/spec";
import { type AgentsDmReads, agentsDmReads, readerOf } from "../agents-dm-reads";
import { runAuthorityById, UUID } from "../authority";
import { blockShows } from "../block-state";
import { caches } from "../cache";
import { inSessionSql, type SessionWindow, sessionWindowAt } from "../conversation-sessions";
import { isAgentOnlyDm } from "../dms";
import { quietNoticeSql } from "../notices";
import { getMembership } from "../organizations";
import { isRoutineRoomKey, routineRoomKey } from "../routine-brief";
import { replyThreadOf } from "../runs";
import { readRefusal } from "../standing";
import { channelReaderSql } from "../task-access";
import { rangeStillVisible, threadRunInfo } from "../threads";
import { visualPageText } from "./visual-page-text";

/**
 * Strict conversation-bound history scope and keyset queries (docs/adr/doug-0092-history-recall-and-session-handoff.md).
 * Every read is anchored to the calling run (`ctx.orgId`, `ctx.agentId`, `ctx.channelId`, `ctx.runId`), checks both
 * the agent's membership and the person behind the run (`channelReaderSql`, never letting an administrator read another
 * person's DM), isolates exchanges in agents-only DMs (`agentsDmReads`), enforces the active "Nova sessão" window
 * (`sessionWindowAt`, `inSessionSql`), resolves anchor timestamps in the database for partition pruning on `messages`,
 * and re-verifies returned rows after reading to prevent TOCTOU leaks across concurrent resets, deletes or edits.
 */

const {
  agentRuns,
  agents,
  artifacts,
  artifactVersions,
  blobs,
  blockStates,
  channelMembers,
  channels,
  messages,
  users,
} = schema;

export const HISTORY_UNAVAILABLE_MESSAGE = "History is unavailable in this conversation.";

export class HistoryReferenceUnavailable extends Error {
  constructor() {
    super("History reference is unavailable. Read recent history again.");
  }
}

export interface ConversationScopeInput {
  orgId: string;
  agentId: string;
  channelId: string;
  threadRootId?: string | null;
  runId: string;
}

export interface ConversationScope {
  orgId: string;
  agentId: string;
  runId: string;
  runCreatedAt: Date;
  channelId: string;
  channelKind: schema.ChannelKind;
  /** Null for a flat channel/DM conversation; the thread root message id when the run is inside a thread. */
  threadRootId: string | null;
  kind: "thread" | "channel";
  /** The active `conversation_sessions.id` for this run, or null when no "Nova sessão" boundary precedes it. */
  resetSessionId: string | null;
  sessionWindow: SessionWindow | null;
  /** True when `resetSessionId !== null` and the conversation has at least one message before the boundary. */
  hasEarlierChat: boolean;
  /** Context range when a thread was created from a range of messages and the range is still visible. */
  range: {
    channelId: string;
    firstAt: Date;
    lastAt: Date;
    excluded: string[];
  } | null;
  dmReads: AgentsDmReads | null;
}

export interface HistoryAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
}

export interface HistoryMessageRow {
  id: string;
  createdAt: Date;
  editedAt: Date | null;
  authorType: "person" | "agent" | "app";
  authorUserId: string | null;
  authorAgentId: string | null;
  /** `"assistant"` for the calling agent's own messages; `"user"` for people and other agents. */
  author: "user" | "assistant";
  /** Display name or handle of the sender (`"Ana"`, `"Ada (@ada)"`). */
  authorName: string;
  /** When an agent sent the message to other agents (`mentionedAgentIds`), their ids. */
  sentTo?: string[];
  /** When the message answers a choice card or block, who answered it. */
  answeredBy?: { id: string; name: string };
  body: string;
  agentRunId: string | null;
  meta: Record<string, unknown>;
  attachments: HistoryAttachment[];
}

export interface HistorySelection {
  messageId?: string;
  before?: string;
  author?: "user" | "assistant";
  limit: number;
}

/** Resolves and validates the calling run's conversation scope. Fails closed on any mismatch or missing access. */
export async function resolveConversationScope(db: Executor, ctx: ConversationScopeInput): Promise<ConversationScope> {
  if (!UUID.test(ctx.orgId) || !UUID.test(ctx.agentId) || !UUID.test(ctx.channelId) || !UUID.test(ctx.runId)) {
    throw new Error(HISTORY_UNAVAILABLE_MESSAGE);
  }

  const [run] = await db
    .select({
      id: agentRuns.id,
      orgId: agentRuns.orgId,
      agentId: agentRuns.agentId,
      channelId: agentRuns.channelId,
      threadRootId: agentRuns.threadRootId,
      triggerMessageId: agentRuns.triggerMessageId,
      background: agentRuns.background,
      createdAt: agentRuns.createdAt,
    })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.id, ctx.runId),
        eq(agentRuns.orgId, ctx.orgId),
        eq(agentRuns.agentId, ctx.agentId),
        eq(agentRuns.channelId, ctx.channelId),
      ),
    );
  if (!run) throw new Error(HISTORY_UNAVAILABLE_MESSAGE);

  // If the caller supplied threadRootId, it must match the run's threadRootId (or channelId for flat runs).
  if (ctx.threadRootId && ctx.threadRootId !== run.threadRootId && ctx.threadRootId !== run.channelId) {
    throw new Error(HISTORY_UNAVAILABLE_MESSAGE);
  }

  const [channel] = await db
    .select({
      id: channels.id,
      orgId: channels.orgId,
      kind: channels.kind,
      visibility: channels.visibility,
      dmKey: channels.dmKey,
      deletedAt: channels.deletedAt,
      archivedAt: channels.archivedAt,
    })
    .from(channels)
    .where(
      and(
        eq(channels.id, ctx.channelId),
        eq(channels.orgId, ctx.orgId),
        isNull(channels.deletedAt),
        isNull(channels.archivedAt),
      ),
    );
  if (!channel) throw new Error(HISTORY_UNAVAILABLE_MESSAGE);

  // Routine room key must belong to this agent (`routineRoomKey`: `routine|a:<agent>|r:<routine>`; the check read
  // `a:<agent>` before 2026-12-06, so no routine room's history or handoff was ever read).
  const routineRoom = isRoutineRoomKey(channel.dmKey);
  if (routineRoom && !channel.dmKey?.startsWith(routineRoomKey(ctx.agentId, ""))) {
    throw new Error(HISTORY_UNAVAILABLE_MESSAGE);
  }

  // Verify the agent can access this channel: a public channel, or an explicit channel_members row.
  const isPublicChannel = channel.kind === "channel" && channel.visibility === "public" && !routineRoom;
  if (!isPublicChannel) {
    const [agentMember] = await db
      .select({ id: channelMembers.id })
      .from(channelMembers)
      .where(
        and(
          eq(channelMembers.orgId, ctx.orgId),
          eq(channelMembers.channelId, ctx.channelId),
          eq(channelMembers.agentId, ctx.agentId),
        ),
      )
      .limit(1);
    if (!agentMember) throw new Error(HISTORY_UNAVAILABLE_MESSAGE);
  }

  const authority = await runAuthorityById(db, ctx.orgId, run.id);
  const agentsDm = isAgentOnlyDm(channel) && !routineRoom;

  if (!agentsDm && !routineRoom && authority.kind === "person") {
    const membership = await getMembership(db as Database, authority.personId, ctx.orgId);
    if (!membership || readRefusal(membership.standing)) {
      throw new Error(HISTORY_UNAVAILABLE_MESSAGE);
    }
    if (!isPublicChannel) {
      const [reads] = rowsOf<{ ok: boolean }>(
        await db.execute(
          sql`select ${channelReaderSql(sql`${ctx.channelId}::uuid`, sql`${authority.personId}::text`)} as ok`,
        ),
      );
      if (reads?.ok !== true && (reads?.ok as unknown) !== 1 && String(reads?.ok) !== "t") {
        throw new Error(HISTORY_UNAVAILABLE_MESSAGE);
      }
    }
  }

  const dmReads = agentsDm ? await agentsDmReads(db, ctx.orgId, ctx.channelId, async () => readerOf(authority)) : null;

  // Always read the fresh sessionWindow from DB (clearing the cache entry so concurrent resets in tests/other
  // connections are seen immediately).
  caches.sessions.delete(`${ctx.orgId}:${ctx.channelId}`);
  const sessionWindow = await sessionWindowAt(db, ctx.orgId, ctx.channelId, run.createdAt);

  const threadRootId = replyThreadOf(run);
  const kind: "thread" | "channel" = threadRootId ? "thread" : "channel";

  let range: ConversationScope["range"] = null;
  if (threadRootId) {
    const info = await threadRunInfo(db as Database, ctx.orgId, threadRootId).catch(() => null);
    const rawRange = info?.range ?? null;
    if (rawRange) {
      const visible =
        rawRange.channelId === ctx.channelId ||
        (await rangeStillVisible(db as Database, ctx.orgId, ctx.channelId, rawRange.channelId).catch(() => false));
      if (visible) {
        range = {
          channelId: rawRange.channelId,
          firstAt: rawRange.firstAt,
          lastAt: rawRange.lastAt,
          excluded: rawRange.excluded,
        };
      }
    }
  }

  let hasEarlierChat = false;
  if (sessionWindow) {
    const [earlier] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, ctx.orgId),
          eq(messages.channelId, ctx.channelId),
          isNull(messages.deletedAt),
          lt(messages.createdAt, sessionWindow.from),
          sql`not (${inSessionSql(sessionWindow, run.id)})`,
        ),
      )
      .limit(1);
    hasEarlierChat = Boolean(earlier);
  }

  return {
    orgId: ctx.orgId,
    agentId: ctx.agentId,
    runId: run.id,
    runCreatedAt: run.createdAt,
    channelId: ctx.channelId,
    channelKind: channel.kind as schema.ChannelKind,
    threadRootId,
    kind,
    resetSessionId: sessionWindow?.sessionId ?? null,
    sessionWindow,
    hasEarlierChat,
    range,
    dmReads,
  };
}

/** Builds the SQL predicate for messages visible in `scope`. */
export function allowedMessagesSql(scope: ConversationScope): SQL {
  const base = and(
    eq(messages.orgId, scope.orgId),
    isNull(messages.deletedAt),
    sql`not ${quietNoticeSql(sql`${messages.meta}`)}`,
    sql`coalesce(${messages.meta}->>'ack', '') <> 'true'`,
    sql`(${messages.meta}->'notice' is null or ${messages.authorAgentId} = ${scope.agentId}::uuid)`,
    scope.sessionWindow ? inSessionSql(scope.sessionWindow, scope.runId) : undefined,
  ) as SQL;

  if (scope.kind === "channel" || !scope.threadRootId) {
    return and(base, eq(messages.channelId, scope.channelId), isNull(messages.threadId)) as SQL;
  }

  const inThread = and(
    eq(messages.channelId, scope.channelId),
    or(eq(messages.id, scope.threadRootId), eq(messages.threadId, scope.threadRootId)),
  ) as SQL;

  if (!scope.range) {
    return and(base, inThread) as SQL;
  }

  const inRange = and(
    eq(messages.channelId, scope.range.channelId),
    isNull(messages.threadId),
    gte(messages.createdAt, scope.range.firstAt),
    lte(messages.createdAt, scope.range.lastAt),
    ne(messages.id, scope.threadRootId),
    scope.range.excluded.length > 0 ? notInArray(messages.id, scope.range.excluded) : undefined,
  ) as SQL;

  return and(base, or(inThread, inRange)) as SQL;
}

function extractMetaAttachments(meta: Record<string, unknown> | null | undefined): HistoryAttachment[] {
  const out: HistoryAttachment[] = [];
  const seen = new Set<string>();
  const add = (id: unknown, name: unknown, mimeType: unknown, size: unknown) => {
    if (typeof id !== "string" || !id || seen.has(id)) return;
    seen.add(id);
    out.push({
      id,
      name: typeof name === "string" && name.trim() ? name.trim() : "file",
      mimeType: typeof mimeType === "string" && mimeType.trim() ? mimeType.trim() : "application/octet-stream",
      size: typeof size === "number" && Number.isFinite(size) ? size : 0,
    });
  };
  if (Array.isArray(meta?.attachments)) {
    for (const item of meta.attachments as Record<string, unknown>[]) {
      if (item && typeof item === "object") {
        add(item.id, item.name ?? item.title, item.mimeType ?? item.contentType, item.size);
      }
    }
  }
  if (Array.isArray(meta?.artifacts)) {
    for (const item of meta.artifacts as (Record<string, unknown> | string)[]) {
      if (typeof item === "string") add(item, "file", "application/octet-stream", 0);
      else if (item && typeof item === "object") {
        add(item.id, item.title ?? item.name, item.mimeType ?? item.contentType, item.size);
      }
    }
  }
  return out;
}

function linkedArtifactIdsOf(meta: Record<string, unknown> | null | undefined): { id: string; version?: number }[] {
  const out: { id: string; version?: number }[] = [];
  const seen = new Set<string>();
  const push = (id: unknown, version?: unknown) => {
    if (typeof id !== "string" || !UUID.test(id) || seen.has(id)) return;
    seen.add(id);
    out.push({
      id,
      ...(typeof version === "number" && Number.isSafeInteger(version) ? { version } : {}),
    });
  };
  if (Array.isArray(meta?.artifacts)) {
    for (const f of meta.artifacts as (Record<string, unknown> | string)[]) {
      if (typeof f === "string") push(f);
      else if (f && typeof f === "object") push(f.id, f.version);
    }
  }
  if (Array.isArray(meta?.artifactIds)) {
    for (const id of meta.artifactIds) push(id);
  }
  const block = meta?.block;
  if (typeof block === "string") push(block);
  else if (block && typeof block === "object")
    push((block as { id?: unknown }).id, (block as { version?: unknown }).version);
  return out;
}

/**
 * Reads messages in `scope`, newest first, with database-anchored keyset pagination (`before` or `messageId`).
 * Throws `HistoryReferenceUnavailable` when `messageId` or `before` is not found within `scope`.
 */
export async function readConversationHistory(
  db: Executor,
  scope: ConversationScope,
  selection: HistorySelection,
): Promise<{ resetSessionId: string | null; messages: HistoryMessageRow[] }> {
  const allowed = allowedMessagesSql(scope);
  const anchorId = selection.messageId ?? selection.before;
  let anchor: { id: string; createdAt: Date } | null = null;

  if (anchorId !== undefined) {
    if (!UUID.test(anchorId)) throw new HistoryReferenceUnavailable();
    const [found] = await db
      .select({ id: messages.id, createdAt: messages.createdAt })
      .from(messages)
      .where(and(allowed, eq(messages.id, anchorId)))
      .limit(1);
    if (!found) throw new HistoryReferenceUnavailable();
    if (scope.dmReads && !(await scope.dmReads.ofMessages([found.id]))) {
      throw new HistoryReferenceUnavailable();
    }
    anchor = found;
  }

  const authorFilter =
    selection.author === "assistant"
      ? and(eq(messages.authorType, "agent"), eq(messages.authorAgentId, scope.agentId))
      : selection.author === "user"
        ? or(
            ne(messages.authorType, "agent"),
            isNull(messages.authorAgentId),
            ne(messages.authorAgentId, scope.agentId),
          )
        : undefined;

  const targetCount = Math.max(1, selection.limit);
  const batchSize = scope.dmReads ? Math.max(targetCount * 3, 20) : targetCount;

  const collected: (typeof messages.$inferSelect)[] = [];
  let cursorAt = anchor?.createdAt ?? null;
  let cursorId = anchor?.id ?? null;
  const singleMessage = selection.messageId !== undefined;

  while (collected.length < targetCount) {
    const keyset =
      singleMessage && anchor
        ? and(eq(messages.createdAt, anchor.createdAt), eq(messages.id, anchor.id))
        : cursorAt && cursorId
          ? and(
              lte(messages.createdAt, cursorAt),
              sql`(${messages.createdAt} < ${cursorAt.toISOString()}::timestamptz or (${messages.createdAt} = ${cursorAt.toISOString()}::timestamptz and ${messages.id} < ${cursorId}::uuid))`,
            )
          : undefined;

    const rows = await db
      .select()
      .from(messages)
      .where(and(allowed, authorFilter, keyset))
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(singleMessage ? 1 : batchSize);

    if (rows.length === 0) break;

    if (scope.dmReads) {
      const checks = await Promise.all(rows.map((r) => scope.dmReads?.ofMessages([r.id])));
      for (const [i, row] of rows.entries()) {
        if (checks[i] === true) {
          collected.push(row);
          if (collected.length >= targetCount) break;
        }
      }
    } else {
      for (const row of rows) {
        collected.push(row);
        if (collected.length >= targetCount) break;
      }
    }

    const last = rows.at(-1);
    if (singleMessage || !last || rows.length < batchSize) break;
    cursorAt = last.createdAt;
    cursorId = last.id;
  }

  if (singleMessage && collected.length === 0) {
    throw new HistoryReferenceUnavailable();
  }

  // Batch-load author names and artifact metadata for attachments.
  const userIds = [...new Set(collected.flatMap((m) => (m.authorUserId ? [m.authorUserId] : [])))];
  const agentIds = [...new Set(collected.flatMap((m) => (m.authorAgentId ? [m.authorAgentId] : [])))];
  const artifactIds = [...new Set(collected.flatMap((m) => linkedArtifactIdsOf(m.meta).map((a) => a.id)))];

  const [userRows, agentRows, artifactRows] = await Promise.all([
    userIds.length > 0
      ? db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
      : Promise.resolve([]),
    agentIds.length > 0
      ? db
          .select({ id: agents.id, name: agents.name, handle: agents.handle })
          .from(agents)
          .where(and(eq(agents.orgId, scope.orgId), inArray(agents.id, agentIds)))
      : Promise.resolve([]),
    artifactIds.length > 0
      ? db
          .select({
            id: artifacts.id,
            title: artifacts.title,
            kind: artifacts.kind,
            currentVersion: artifacts.currentVersion,
          })
          .from(artifacts)
          .where(and(eq(artifacts.orgId, scope.orgId), inArray(artifacts.id, artifactIds), isNull(artifacts.deletedAt)))
      : Promise.resolve([]),
  ]);

  const versionMap = new Map<string, { contentType: string; size: number; fileName: string | null }>();
  if (artifactRows.length > 0) {
    const vRows = await db
      .select({
        artifactId: artifactVersions.artifactId,
        version: artifactVersions.version,
        contentType: artifactVersions.contentType,
        size: artifactVersions.size,
        fileName: artifactVersions.fileName,
      })
      .from(artifactVersions)
      .where(
        and(
          eq(artifactVersions.orgId, scope.orgId),
          inArray(
            artifactVersions.artifactId,
            artifactRows.map((a) => a.id),
          ),
        ),
      );
    for (const v of vRows) {
      versionMap.set(`${v.artifactId}:${v.version}`, v);
      if (!versionMap.has(v.artifactId)) versionMap.set(v.artifactId, v);
    }
  }

  const userNameMap = new Map(userRows.map((u) => [u.id, u.name]));
  const agentNameMap = new Map(agentRows.map((a) => [a.id, `${a.name} (@${a.handle})`]));
  const artifactMap = new Map(artifactRows.map((a) => [a.id, a]));

  const mapped: HistoryMessageRow[] = collected.map((m) => {
    const isOwnAgent = m.authorType === "agent" && m.authorAgentId === scope.agentId;
    const author: "user" | "assistant" = isOwnAgent ? "assistant" : "user";
    const authorName =
      m.authorType === "person"
        ? m.authorUserId
          ? (userNameMap.get(m.authorUserId) ?? "user")
          : "user"
        : m.authorType === "app"
          ? (((m.meta?.app as { name?: unknown } | undefined)?.name as string | undefined) ?? "app")
          : m.authorAgentId
            ? (agentNameMap.get(m.authorAgentId) ?? "agent")
            : "agent";

    const attachments = extractMetaAttachments(m.meta);
    for (const ref of linkedArtifactIdsOf(m.meta)) {
      const art = artifactMap.get(ref.id);
      if (!art) continue;
      const ver = versionMap.get(`${art.id}:${ref.version ?? art.currentVersion}`) ?? versionMap.get(art.id);
      const existing = attachments.find((a) => a.id === art.id);
      if (existing) {
        if (existing.name === "file" && art.title) existing.name = ver?.fileName ?? art.title;
        if (existing.mimeType === "application/octet-stream" && ver?.contentType) existing.mimeType = ver.contentType;
        if (existing.size === 0 && ver?.size) existing.size = ver.size;
      } else {
        attachments.push({
          id: art.id,
          name: ver?.fileName ?? art.title,
          mimeType:
            ver?.contentType ?? (art.kind === "block" || art.kind === "html" ? "text/html" : "application/json"),
          size: ver?.size ?? 0,
        });
      }
    }

    const choiceReply = m.meta?.choiceReply as { id?: unknown; title?: unknown } | undefined;
    const blockReply = m.meta?.blockReply as { id?: unknown; title?: unknown } | undefined;
    const answeredBy =
      (choiceReply || blockReply) && m.authorUserId
        ? { id: m.authorUserId, name: userNameMap.get(m.authorUserId) ?? authorName }
        : undefined;

    const sentTo =
      m.authorType === "agent" && Array.isArray(m.mentionedAgentIds) && m.mentionedAgentIds.length > 0
        ? m.mentionedAgentIds
        : undefined;

    return {
      id: m.id,
      createdAt: m.createdAt,
      editedAt: m.editedAt,
      authorType: m.authorType,
      authorUserId: m.authorUserId,
      authorAgentId: m.authorAgentId,
      author,
      authorName,
      ...(sentTo ? { sentTo } : {}),
      ...(answeredBy ? { answeredBy } : {}),
      body: m.body,
      agentRunId: m.agentRunId,
      meta: (m.meta && typeof m.meta === "object" ? m.meta : {}) as Record<string, unknown>,
      attachments,
    };
  });

  return {
    resetSessionId: scope.resetSessionId,
    messages: mapped,
  };
}

/**
 * Post-read anti-TOCTOU verification: confirms the active `conversation_sessions` boundary has not changed and every
 * returned message still exists within the allowed scope with identical content and edit timestamp.
 */
export async function verifyEntriesUnchanged(
  db: Executor,
  scope: ConversationScope,
  entries: readonly { id: string; body: string; editedAt: Date | null }[],
): Promise<void> {
  caches.sessions.delete(`${scope.orgId}:${scope.channelId}`);
  const currentWindow = await sessionWindowAt(db, scope.orgId, scope.channelId, scope.runCreatedAt);
  if ((currentWindow?.sessionId ?? null) !== scope.resetSessionId) {
    throw new Error(HISTORY_UNAVAILABLE_MESSAGE);
  }
  if (entries.length === 0) return;

  const allowed = allowedMessagesSql({ ...scope, sessionWindow: currentWindow });
  const ids = entries.map((e) => e.id);
  const rows = await db
    .select({ id: messages.id, body: messages.body, editedAt: messages.editedAt })
    .from(messages)
    .where(and(allowed, inArray(messages.id, ids)));

  if (rows.length !== entries.length) {
    throw new Error(HISTORY_UNAVAILABLE_MESSAGE);
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const entry of entries) {
    const current = byId.get(entry.id);
    if (
      !current ||
      current.body !== entry.body ||
      (current.editedAt?.getTime() ?? null) !== (entry.editedAt?.getTime() ?? null)
    ) {
      throw new Error(HISTORY_UNAVAILABLE_MESSAGE);
    }
  }
}

export interface MessageBlockPage {
  title: string;
  hasPage: true;
  /** Extracted visible text when `includeText` is true (single-message read by `messageId`). */
  text: string | null;
}

async function decodeBlockVersionBytes(
  db: Executor,
  orgId: string,
  version: { storageConfigId: string | null; blobKey: string },
  blobResolver?: BlobStoreResolver,
): Promise<string | null> {
  if (blobResolver) {
    try {
      const store = await blobResolver.forConfig(orgId, version.storageConfigId);
      const obj = await store.get(version.blobKey);
      if (obj) return new TextDecoder("utf-8").decode(obj.body);
    } catch {
      // Fall back to direct blobs table lookup.
    }
  }
  const [blob] = await db
    .select({ content: blobs.content })
    .from(blobs)
    .where(and(eq(blobs.key, version.blobKey), eq(blobs.orgId, orgId)))
    .limit(1);
  if (!blob?.content) return null;
  try {
    return Buffer.from(blob.content, "base64").toString("utf8");
  } catch {
    return null;
  }
}

/**
 * Inspects whether a message carries a live block (`kind = 'block'` or `'html'` or `meta.block`).
 * - In list mode (`includeText = false`), returns `{ title, hasPage: true, text: null }`.
 * - In single-message mode (`includeText = true`), extracts the block's text using `visualPageText(html)` or
 *   `blockSpecText(spec)` (+ `blockShows` when state exists).
 */
export async function loadBlockTextForMessage(
  db: Executor,
  orgId: string,
  message: Pick<HistoryMessageRow, "id" | "meta">,
  options: { includeText: boolean; blobs?: BlobStoreResolver } = { includeText: false },
): Promise<MessageBlockPage | null> {
  const inlineBlock = message.meta?.block as
    | { id?: unknown; title?: unknown; html?: unknown; spec?: unknown }
    | undefined;
  if (inlineBlock && typeof inlineBlock === "object") {
    const title =
      typeof inlineBlock.title === "string" && inlineBlock.title.trim() ? inlineBlock.title.trim() : "Block";
    if (typeof inlineBlock.html === "string" && inlineBlock.html.trim()) {
      return {
        title,
        hasPage: true,
        text: options.includeText ? visualPageText(inlineBlock.html) : null,
      };
    }
    if (inlineBlock.spec && typeof inlineBlock.spec === "object") {
      if (!options.includeText) return { title, hasPage: true, text: null };
      try {
        const parsed = parseBlockSpec(inlineBlock.spec);
        return { title, hasPage: true, text: blockSpecText(parsed) };
      } catch {
        return { title, hasPage: true, text: JSON.stringify(inlineBlock.spec) };
      }
    }
  }

  const refs = linkedArtifactIdsOf(message.meta);
  if (refs.length === 0) return null;

  const rows = await db
    .select({
      id: artifacts.id,
      title: artifacts.title,
      kind: artifacts.kind,
      excerpt: artifacts.excerpt,
      currentVersion: artifacts.currentVersion,
    })
    .from(artifacts)
    .where(
      and(
        eq(artifacts.orgId, orgId),
        inArray(
          artifacts.id,
          refs.map((r) => r.id),
        ),
        isNull(artifacts.deletedAt),
        inArray(artifacts.kind, ["block", "html"]),
      ),
    );
  const blockArt = rows[0];
  if (!blockArt) return null;

  if (!options.includeText) {
    return { title: blockArt.title, hasPage: true, text: null };
  }

  const ref = refs.find((r) => r.id === blockArt.id);
  const targetVersion = ref?.version ?? blockArt.currentVersion;
  const [ver] = await db
    .select({
      version: artifactVersions.version,
      storageConfigId: artifactVersions.storageConfigId,
      blobKey: artifactVersions.blobKey,
    })
    .from(artifactVersions)
    .where(
      and(
        eq(artifactVersions.orgId, orgId),
        eq(artifactVersions.artifactId, blockArt.id),
        eq(artifactVersions.version, targetVersion),
      ),
    )
    .limit(1);

  if (ver) {
    const raw = await decodeBlockVersionBytes(db, orgId, ver, options.blobs);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as { kind?: unknown; html?: unknown; spec?: unknown };
        if (typeof parsed.html === "string") {
          return { title: blockArt.title, hasPage: true, text: visualPageText(parsed.html) };
        }
        if (parsed.spec && typeof parsed.spec === "object") {
          const spec = parseBlockSpec(parsed.spec as BlockSpec);
          const [stateRow] = await db
            .select({ state: blockStates.state })
            .from(blockStates)
            .where(
              and(
                eq(blockStates.orgId, orgId),
                eq(blockStates.artifactId, blockArt.id),
                eq(blockStates.version, targetVersion),
              ),
            )
            .limit(1);
          const specText = blockSpecText(spec, stateRow?.state);
          const shows = stateRow ? blockShows(spec, stateRow.state) : {};
          const showsText = Object.keys(shows).length > 0 ? `\n${JSON.stringify(shows)}` : "";
          return { title: blockArt.title, hasPage: true, text: `${specText}${showsText}`.trim() };
        }
      } catch {
        return { title: blockArt.title, hasPage: true, text: visualPageText(raw) };
      }
    }
  }

  const fallback = blockArt.excerpt ? visualPageText(blockArt.excerpt) : blockArt.title;
  return { title: blockArt.title, hasPage: true, text: fallback };
}
