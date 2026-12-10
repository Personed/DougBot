import type { LiveActivityMessage, LiveActivitySender } from "@dougbot/adapters";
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
  ne,
  or,
  rowsOf,
  schema,
  sql,
} from "@dougbot/db";
import { botDoAgente, corDoBot } from "@dougbot/ui/brand/dougbot-time";
import { approvalActionTitle } from "./approval-action-title";
import { ForbiddenError, NotFoundError } from "./errors";
import { getMembership } from "./organizations";
import { pushLocale, pushStrings } from "./push-messages";
import { runPlanFromStep } from "./run-plan";
import { runProof } from "./run-proof";

const {
  liveActivities,
  agentConsultations,
  agentQuestions,
  agentRuns,
  agentRunSteps,
  agents,
  approvals,
  messages,
  issues,
} = schema;

/**
 * Live Activities on iPhones (docs/adr/doug-0021-lock-screen.md, addendum 2026-12-04). When a person sends work to an
 * agent from the phone, the app starts one activity for that workspace on the lock screen and in the Dynamic Island.
 * It shows the person's own work there from its start (`since`): every run their messages started, the one that matters
 * most in front (`liveSummary`: waiting on them, then at work, then in line; once all ended, the last to end), the
 * others as faces and a count. Everything on it is the run's own: its status, its agent's own line, the steps of its
 * plan (`run-plan.ts`), the question it asked and what it delivered (`run-proof.ts`); nothing is estimated.
 *
 * The app updates it itself while it runs (`GET …/live-activities/state`), and while it is closed the server does,
 * straight to Apple (`syncLiveActivities`), only with its own APNs key: through the push relay there is no sender.
 */

/** Apple ends an activity after eight hours: one still open by then is ended here too. */
export const LIVE_ACTIVITY_MAX_MS = 8 * 3600_000;
/** Work that ended this soon after it started leaves at once (the person likely saw the answer already). */
export const LIVE_ACTIVITY_QUICK_MS = 30_000;
/** How long a finished activity stays on the lock screen, with what was delivered. */
export const LIVE_ACTIVITY_LINGER_MS = 3600_000;
/** Without an update by then, the system shows it as out of date. */
export const LIVE_ACTIVITY_STALE_MS = 15 * 60_000;
/** The same state is sent again this often, so its stale date moves on while the work goes. */
export const LIVE_ACTIVITY_REFRESH_MS = 10 * 60_000;
/** The app says it shows the activity itself (it is open) for this long, and says it again while it stays open. */
export const LIVE_ACTIVITY_PRESENT_MS = 2 * 60_000;
/** Activities read per tick. */
const SYNC_BATCH = 200;
/** The person's runs one activity reads (the newest). */
const LIVE_RUNS = 12;
/** Faces shown together, the front one first. */
export const LIVE_FACES = 3;
/** The words of what was asked, on the activity. */
export const LIVE_TITLE_MAX = 40;
const LINE_MAX = 64;
const DETAIL_MAX = 140;
const ROLE_MAX = 24;
/** Answers the lock screen offers for a question: one row of buttons, short enough to read whole. */
export const LIVE_ANSWERS_MAX = 3;
const ANSWER_MAX = 20;
const ANSWERS_CHARS = 36;
/** Proof items named on a finished activity; the rest are "+N". */
const PROOF_SHOWN = 3;

/** Where the work in front is, as the widget draws it (its color, its face's look, its end). */
export type LivePhase = "queued" | "work" | "wait" | "done" | "stopped" | "failed";

/**
 * The activity's content state, exactly as the widget's Swift `ContentState` decodes it
 * (apps/mobile/targets/live-activity/DougActivityAttributes.swift): change both together, field for field.
 */
export interface LiveState {
  phase: LivePhase;
  /** The agent in front: its face is the app's drawing of it, in the app group (`<agentId>-<look>-<theme>.png`). */
  agentId: string;
  agentName: string;
  /** Its role in a few words ("Vídeo"), "" without one. */
  role: string;
  /** Its own color, "#rrggbb": its initial when no face was drawn. */
  color: string;
  /** The line in the phase's color: its own words or what was asked, after what it is doing. */
  line: string;
  /** The question it asks, in quotes, or what it delivered ("Cobranças.xlsx · PR #42 · +2"); "" for nothing. */
  detail: string;
  /** Its plan's steps done and in all (0 without a plan): the segments. */
  stepsDone: number;
  steps: number;
  /** "3 de 4 · legendas", "" without a plan. */
  stepLine: string;
  /** When the work in front started (seconds since 1970): the time shown counts from it. */
  since: number;
  /** How many of the person's runs are open (in line, at work or waiting on them). */
  open: number;
  /** The agents of the open runs, the one in front first, at most `LIVE_FACES`. */
  faces: string[];
  /** The question's answers the lock screen offers, the first the main one; [] when it offers none. */
  answers: string[];
  /** The question those answers answer; "" without one. */
  questionId: string;
  /** Where a tap opens: the conversation, and its thread when the work is in one (""). */
  channelId: string;
  threadId: string;
  /** What it says once it is out of date (no update reached it in time). */
  stale: string;
}

const OPEN = ["queued", "running", "waiting_approval", "waiting_input"] as const;
const OPEN_PHASES = new Set<LivePhase>(["queued", "work", "wait"]);
/** In front: what waits on the person, then work, then work in line. */
const RANK: Record<LivePhase, number> = { wait: 0, work: 1, queued: 2, failed: 3, done: 3, stopped: 3 };

const clip = (s: string, max: number) => {
  const one = s.replace(/\s+/g, " ").trim();
  if (one.length <= max) return one;
  const cut = one.slice(0, max - 1);
  // On a word when there is one in the last third, never half a word in front of "…".
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.66 ? cut.slice(0, space) : cut).trimEnd()}…`;
};

/** What was asked, in a few words: the task's title, else the message without its leading mentions. */
export function liveTitle(input: { issueTitle?: string | null; body?: string | null }): string {
  if (input.issueTitle?.trim()) return clip(input.issueTitle, LIVE_TITLE_MAX);
  return clip((input.body ?? "").replace(/^(\s*@[\w.-]+[,:]?)+/, ""), LIVE_TITLE_MAX);
}

/** The answers a question's buttons can carry on the lock screen: all of them short enough, or none. */
export function liveAnswers(choices: readonly string[] | null | undefined): string[] {
  const list = (choices ?? []).map((c) => c.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (list.length === 0 || list.length > LIVE_ANSWERS_MAX) return [];
  if (list.some((c) => c.length > ANSWER_MAX)) return [];
  return list.reduce((n, c) => n + c.length, 0) > ANSWERS_CHARS ? [] : list;
}

/** A plan's line: "3 de 4 · legendas" (the step under way and its words), "4 de 4" once every step is done. */
export function liveSteps(
  plan: readonly { text: string; state: "done" | "now" | "next" }[] | null,
  locale: string,
): { stepsDone: number; steps: number; stepLine: string } {
  if (!plan || plan.length === 0) return { stepsDone: 0, steps: 0, stepLine: "" };
  const s = pushStrings(pushLocale(locale));
  const done = plan.filter((p) => p.state === "done").length;
  const now = plan.find((p) => p.state === "now");
  const at = now ? Math.min(plan.length, done + 1) : done;
  const step = s.liveStep(Math.max(at, 1), plan.length);
  return {
    stepsDone: done,
    steps: plan.length,
    stepLine: now ? `${step} · ${clip(now.text, 32)}` : step,
  };
}

/** A run as the activity reads it: its row, its agent, what it waits on and what was asked. */
interface LiveRun {
  id: string;
  agentId: string;
  status: string;
  channelId: string;
  threadRootId: string;
  replyInThread: boolean;
  replyMessageId: string | null;
  waitingMachineId: string | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  pending: { calls?: PendingCall[] } | null;
  brainWait: { code?: string } | null;
  outage: boolean;
  body: string | null;
  issueTitle: string | null;
  agentName: string;
  handle: string;
  role: string;
  builtin: string | null;
  appearance: Record<string, unknown> | null;
  statusText: string | null;
  statusRunId: string | null;
  statusSource: string | null;
}

const jsonExpression = (value: unknown) => {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

interface PendingCall {
  waitId?: string;
  approvalId?: string;
  questionId?: string;
  secretRequestId?: string;
  result?: unknown;
}

const openCalls = (r: LiveRun) => (r.pending?.calls ?? []).filter((c) => !c.result);

/**
 * Where a run is for the person who asked: waiting on them (an approval, a question, a secret, their help in the
 * browser, a connection), at work (thinking, or waiting on a colleague's answer), in line (its computer, its plan or
 * its AI), or ended. `colleagueWaits`: the waits that are another agent's answer (`ask_agent`).
 */
export function livePhaseOf(
  run: Pick<LiveRun, "status" | "waitingMachineId" | "pending" | "brainWait" | "outage">,
  colleagueWaits: ReadonlySet<string> = new Set(),
): LivePhase {
  switch (run.status) {
    case "queued":
      return "queued";
    case "running":
      return run.waitingMachineId ? "queued" : "work";
    case "waiting_approval":
      return "wait";
    case "waiting_input": {
      if (run.waitingMachineId || run.brainWait || run.outage) return "queued";
      const calls = openCalls(run as LiveRun);
      if (calls.length === 0) return "work";
      if (calls.some((c) => c.approvalId || c.questionId || c.secretRequestId)) return "wait";
      return calls.every((c) => c.waitId && colleagueWaits.has(c.waitId)) ? "work" : "wait";
    }
    case "done":
      return "done";
    case "canceled":
      return "stopped";
    default:
      return "failed";
  }
}

const seconds = (d: Date) => Math.floor(d.getTime() / 1000);

/** The newest plan of each run (`run-plan.ts`: a computer brain's steps, kept as a `context` step). */
async function plansOf(db: Executor, orgId: string, runIds: string[]) {
  if (runIds.length === 0) return new Map<string, ReturnType<typeof runPlanFromStep>>();
  const rows = await db
    .selectDistinctOn([agentRunSteps.runId], { runId: agentRunSteps.runId, data: agentRunSteps.data })
    .from(agentRunSteps)
    .where(
      and(
        eq(agentRunSteps.orgId, orgId),
        inArray(agentRunSteps.runId, runIds),
        eq(agentRunSteps.kind, "context"),
        sql`${agentRunSteps.data} -> 'plan' is not null`,
      ),
    )
    .orderBy(agentRunSteps.runId, desc(agentRunSteps.seq));
  return new Map(rows.map((r) => [r.runId, runPlanFromStep(r.data)]));
}

/** The person's runs since the activity started: open ones, and ended ones still worth showing. */
async function personRuns(db: Executor, userId: string, orgId: string, since: Date, now: Date): Promise<LiveRun[]> {
  const rows = await db
    .select({
      id: agentRuns.id,
      agentId: agentRuns.agentId,
      status: agentRuns.status,
      channelId: agentRuns.channelId,
      threadRootId: agentRuns.threadRootId,
      replyInThread: agentRuns.replyInThread,
      replyMessageId: agentRuns.replyMessageId,
      waitingMachineId: agentRuns.waitingMachineId,
      createdAt: agentRuns.createdAt,
      startedAt: agentRuns.startedAt,
      finishedAt: agentRuns.finishedAt,
      // Only what the activity reads of the transcript, never the whole of it.
      pending: sql<LiveRun["pending"]>`${agentRuns.transcript} -> 'pending'`.mapWith(jsonExpression),
      brainWait: sql<LiveRun["brainWait"]>`${agentRuns.transcript} -> 'waitingForBrain'`.mapWith(jsonExpression),
      outage: sql<boolean>`coalesce(${agentRuns.transcript} -> 'outage' is not null, false)`,
      body: messages.body,
      issueTitle: issues.title,
      agentName: agents.name,
      handle: agents.handle,
      role: agents.role,
      builtin: agents.builtin,
      appearance: agents.appearance,
      statusText: agents.statusText,
      statusRunId: agents.statusRunId,
      statusSource: agents.statusSource,
    })
    .from(agentRuns)
    .innerJoin(messages, and(eq(messages.orgId, agentRuns.orgId), eq(messages.id, agentRuns.triggerMessageId)))
    .innerJoin(agents, and(eq(agents.orgId, agentRuns.orgId), eq(agents.id, agentRuns.agentId)))
    .leftJoin(issues, and(eq(issues.orgId, agentRuns.orgId), eq(issues.id, agentRuns.issueId)))
    .where(
      and(
        eq(agentRuns.orgId, orgId),
        eq(agentRuns.background, false),
        eq(messages.authorUserId, userId),
        gte(agentRuns.createdAt, since),
        or(
          inArray(agentRuns.status, [...OPEN]),
          gte(agentRuns.finishedAt, new Date(now.getTime() - LIVE_ACTIVITY_LINGER_MS)),
        ),
      ),
    )
    .orderBy(desc(agentRuns.createdAt))
    .limit(LIVE_RUNS);
  // A run that never started (released to another, steered away) or ended saying nothing isn't work to show.
  return (rows as LiveRun[]).filter(
    (r) => !(r.status === "canceled" && !r.startedAt) && !(r.status === "done" && !r.replyMessageId),
  );
}

/** What the activity shows now, and whether the work it follows is over. */
export interface LiveSummary {
  state: LiveState;
  /** Nothing open any more: the activity ends with `state`. */
  ended: boolean;
  /** Once ended, how long it stays on the lock screen. */
  dismissInMs: number;
}

/**
 * The person's work in a workspace since `since`, as their activity shows it now; null when there is none to show
 * (every run left out, or none at all).
 */
export async function liveSummary(
  db: Executor,
  input: { userId: string; orgId: string; since: Date; locale: string; now?: Date },
): Promise<LiveSummary | null> {
  const now = input.now ?? new Date();
  const runs = await personRuns(db, input.userId, input.orgId, input.since, now);
  if (runs.length === 0) return null;
  const waiting = runs.filter((r) => r.status === "waiting_input");
  const waitIds = waiting.flatMap((r) => openCalls(r).flatMap((c) => (c.waitId ? [c.waitId] : [])));
  const colleague =
    waitIds.length > 0
      ? await db
          .select({ waitId: agentConsultations.waitId })
          .from(agentConsultations)
          .where(
            and(
              eq(agentConsultations.orgId, input.orgId),
              inArray(
                agentConsultations.askerRunId,
                waiting.map((r) => r.id),
              ),
              inArray(agentConsultations.waitId, waitIds),
            ),
          )
      : [];
  const colleagueWaits = new Set(colleague.map((c) => c.waitId));
  const phased = runs.map((run) => ({ run, phase: livePhaseOf(run, colleagueWaits) }));
  const open = phased.filter((p) => OPEN_PHASES.has(p.phase));
  // In front: what matters most among the open runs (the newest of a kind); once all ended, the last to end.
  const front =
    open.length > 0
      ? [...open].sort((a, b) => RANK[a.phase] - RANK[b.phase] || +b.run.createdAt - +a.run.createdAt)[0]
      : [...phased].sort((a, b) => +(b.run.finishedAt ?? 0) - +(a.run.finishedAt ?? 0))[0];
  if (!front) return null;
  const { run, phase } = front;
  const s = pushStrings(pushLocale(input.locale));
  const title = liveTitle({ issueTitle: run.issueTitle, body: run.body });
  const after = (lead: string) => (title ? `${lead} · ${title}` : lead);

  let detail = "";
  let answers: string[] = [];
  let questionId = "";
  if (phase === "wait") {
    const calls = openCalls(run);
    const asked = calls.flatMap((c) => (c.questionId ? [c.questionId] : []));
    const approval = calls.flatMap((c) => (c.approvalId ? [c.approvalId] : []));
    const [question] =
      asked.length > 0
        ? await db
            .select({ id: agentQuestions.id, text: agentQuestions.text, choices: agentQuestions.choices })
            .from(agentQuestions)
            .where(
              and(
                eq(agentQuestions.orgId, input.orgId),
                inArray(agentQuestions.id, asked),
                eq(agentQuestions.status, "open"),
                // Only a question this person may answer: one for anyone in the conversation, or for them.
                or(isNull(agentQuestions.requestedForUserId), eq(agentQuestions.requestedForUserId, input.userId)),
              ),
            )
            .limit(1)
        : [];
    if (question) {
      detail = s.liveQuote(clip(question.text, DETAIL_MAX));
      answers = liveAnswers(question.choices);
      questionId = answers.length > 0 ? question.id : "";
    } else if (approval.length > 0 || run.status === "waiting_approval") {
      // An approval is decided in the app, never from the lock screen: its title says what, a tap opens it.
      const [row] = await db
        .select({
          tool: approvals.tool,
          title: approvals.title,
          why: approvals.why,
          params: approvals.params,
        })
        .from(approvals)
        .where(
          and(
            eq(approvals.orgId, input.orgId),
            eq(approvals.status, "pending"),
            approval.length > 0 ? inArray(approvals.id, approval) : eq(approvals.runId, run.id),
          ),
        )
        .limit(1);
      if (row) {
        const lang = input.locale.toLowerCase().startsWith("pt") ? "pt" : "en";
        detail = clip(approvalActionTitle(row, lang), DETAIL_MAX);
      }
    }
  } else if (phase === "done") {
    const { items } = await runProof(db, { orgId: input.orgId, id: run.id, channelId: run.channelId });
    const named = items.slice(0, PROOF_SHOWN).map((i) => i.label);
    const more = items.length - named.length;
    detail = clip([...named, ...(more > 0 ? [`+${more}`] : [])].join(" · "), DETAIL_MAX);
  }

  const ownWords =
    run.statusSource === "self" && run.statusRunId === run.id && run.statusText?.trim()
      ? clip(run.statusText, LINE_MAX)
      : null;
  const line =
    phase === "work"
      ? (ownWords ?? (title || s.liveWorking))
      : phase === "queued"
        ? after(s.liveQueued)
        : phase === "wait"
          ? after(s.liveWaitsOnYou)
          : phase === "done"
            ? title || s.liveDone
            : phase === "failed"
              ? after(s.liveFailed)
              : after(s.liveStopped);

  const plan = OPEN_PHASES.has(phase) ? ((await plansOf(db, input.orgId, [run.id])).get(run.id) ?? null) : null;
  const faces = [...new Set([run.agentId, ...open.map((o) => o.run.agentId)])].slice(0, LIVE_FACES);
  const look = run.appearance as Parameters<typeof botDoAgente>[0]["look"];
  const state: LiveState = {
    phase,
    agentId: run.agentId,
    agentName: clip(run.agentName, 32),
    role: clip(run.role, ROLE_MAX),
    color: corDoBot(
      botDoAgente({ name: run.agentName, handle: run.handle, role: run.role, builtin: run.builtin, look }),
    ).toLowerCase(),
    line: clip(line, LINE_MAX),
    detail,
    ...liveSteps(plan, input.locale),
    since: seconds(run.startedAt ?? run.createdAt),
    open: open.length,
    faces,
    answers,
    questionId,
    channelId: run.channelId,
    threadId: run.replyInThread ? run.threadRootId : "",
    stale: s.liveStale,
  };
  const ended = open.length === 0;
  // Over quickly, or stopped by the person: gone at once. Otherwise it stays an hour, with what was done.
  const ran = (run.finishedAt ?? now).getTime() - input.since.getTime();
  const dismissInMs =
    !ended || phase === "stopped" || (runs.length === 1 && ran < LIVE_ACTIVITY_QUICK_MS) ? 0 : LIVE_ACTIVITY_LINGER_MS;
  return { state, ended, dismissInMs };
}

/** The run a person's message started, with what its activity shows first; null: no run (or not theirs). */
export interface LiveActivityStart {
  runId: string;
  agentId: string;
  agentName: string;
  agentHandle: string;
  /** Where the activity starts following the person's work (seconds since 1970): the app keeps it and sends it back. */
  since: number;
  state: LiveState;
}

/**
 * What the app needs to start an activity for a message the person just sent: the run it started (the first agent's,
 * the person's own work only, never a routine's), the agent, and the first state. Null when it started none, or ended.
 */
export async function liveActivityStartFor(
  db: Database,
  userId: string,
  orgId: string,
  messageId: string,
  locale: string,
): Promise<LiveActivityStart | null> {
  if (!(await getMembership(db, userId, orgId))) throw new ForbiddenError();
  const [message] = await db
    .select({ authorUserId: messages.authorUserId })
    .from(messages)
    .where(and(eq(messages.orgId, orgId), eq(messages.id, messageId)));
  if (!message) throw new NotFoundError("Message not found");
  if (message.authorUserId !== userId) throw new ForbiddenError();
  const [found] = await db
    .select({
      id: agentRuns.id,
      status: agentRuns.status,
      agentId: agentRuns.agentId,
      createdAt: agentRuns.createdAt,
      agentName: agents.name,
      agentHandle: agents.handle,
    })
    .from(agentRuns)
    .innerJoin(agents, and(eq(agents.orgId, agentRuns.orgId), eq(agents.id, agentRuns.agentId)))
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.triggerMessageId, messageId), eq(agentRuns.background, false)))
    .orderBy(asc(agentRuns.createdAt))
    .limit(1);
  if (!found || !(OPEN as readonly string[]).includes(found.status)) return null;
  const since = new Date(found.createdAt.getTime() - 1000);
  const summary = await liveSummary(db, { userId, orgId, since, locale });
  if (!summary || summary.ended) return null;
  return {
    runId: found.id,
    agentId: found.agentId,
    agentName: found.agentName,
    agentHandle: found.agentHandle,
    since: seconds(since),
    state: summary.state,
  };
}

/** The earliest `since` an activity may name: Apple ends activities older than eight hours. */
const sinceFrom = (since: number, now: Date) => new Date(Math.max(since * 1000, now.getTime() - LIVE_ACTIVITY_MAX_MS));

/**
 * What a person's activity shows now, for the app to update it itself (open, or just closed): the same summary the
 * server pushes. Null: nothing to show (the app ends it).
 */
export async function liveActivityStateFor(
  db: Database,
  userId: string,
  orgId: string,
  input: { since: number; locale: string },
  now = new Date(),
): Promise<LiveSummary | null> {
  if (!(await getMembership(db, userId, orgId))) throw new ForbiddenError();
  return liveSummary(db, { userId, orgId, since: sinceFrom(input.since, now), locale: input.locale, now });
}

export interface LiveActivityInput {
  /** The activity's push token (hex). */
  token: string;
  /** Where it follows the person's work from (seconds since 1970), as `…/start` said. */
  since: number;
  appId?: string | null;
  sandbox?: boolean;
  locale: string;
}

/**
 * Registers an activity's push token for the person's work in a workspace. A new token of the same activity (Apple may
 * give another) takes the old one's place. Returns the row's id.
 */
export async function registerLiveActivity(
  db: Database,
  userId: string,
  orgId: string,
  input: LiveActivityInput,
  now = new Date(),
): Promise<string> {
  if (!(await getMembership(db, userId, orgId))) throw new ForbiddenError();
  const since = sinceFrom(input.since, now);
  const values = {
    orgId,
    userId,
    token: input.token,
    since,
    appId: input.appId ?? null,
    apnsSandbox: input.sandbox === true,
    locale: input.locale,
    // A fresh token belongs to an activity the app just started or rolled: it shows it itself until it says otherwise.
    presentUntil: new Date(now.getTime() + LIVE_ACTIVITY_PRESENT_MS),
    state: null,
  };
  return db.transaction(async (tx) => {
    // The same activity's earlier token (same workspace, same start): one row per activity, the newest token.
    await tx
      .update(liveActivities)
      .set({ endedAt: now })
      .where(
        and(
          eq(liveActivities.userId, userId),
          eq(liveActivities.orgId, orgId),
          eq(liveActivities.since, since),
          ne(liveActivities.token, input.token),
          isNull(liveActivities.endedAt),
        ),
      );
    const [row] = await tx
      .insert(liveActivities)
      .values({ ...values, createdAt: now })
      // A token already someone else's is never taken over.
      .onConflictDoUpdate({
        target: liveActivities.token,
        set: { ...values, endedAt: null },
        setWhere: eq(liveActivities.userId, userId),
      })
      .returning({ id: liveActivities.id });
    if (!row) throw new ForbiddenError();
    return row.id;
  });
}

/**
 * The app shows the activity itself (`present`: it is open and updates it) or no longer does (it went to the
 * background): the server pushes only while nobody else does, and its first push after that repeats the whole state.
 */
export async function setLiveActivityPresence(
  db: Database,
  userId: string,
  token: string,
  present: boolean,
  now = new Date(),
): Promise<boolean> {
  const rows = await db
    .update(liveActivities)
    .set({ presentUntil: present ? new Date(now.getTime() + LIVE_ACTIVITY_PRESENT_MS) : null, state: null })
    .where(and(eq(liveActivities.userId, userId), eq(liveActivities.token, token), isNull(liveActivities.endedAt)))
    .returning({ id: liveActivities.id });
  return rows.length > 0;
}

/** The person ended an activity on the phone (or the app found it gone): nothing more is sent to it. */
export async function endLiveActivity(db: Database, userId: string, token: string, now = new Date()) {
  const rows = await db
    .update(liveActivities)
    .set({ endedAt: now })
    .where(and(eq(liveActivities.userId, userId), eq(liveActivities.token, token), isNull(liveActivities.endedAt)))
    .returning({ id: liveActivities.id });
  return rows.length > 0;
}

export interface LiveSyncDeps {
  db: Database;
  /** Straight to Apple (`createApnsPushSender().liveActivities`); absent: nothing is sent, nothing ends here. */
  sender?: LiveActivitySender | null;
  now?: () => Date;
}

/** Field by field: the database keeps a JSON object's keys in its own order. */
export function sameLiveState(a: Record<string, unknown> | null, b: LiveState): boolean {
  return (
    a !== null && (Object.keys(b) as (keyof LiveState)[]).every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]))
  );
}

/**
 * Apple budgets the pushes that light the screen (priority 10): only what the person must see goes so, a new wait on
 * them and the end. Everything else, and the first push after the app stops showing it (`before` null: it repeats
 * what the app showed), goes at 5.
 */
export function liveUrgent(before: Record<string, unknown> | null, next: LiveState): boolean {
  if (!before || next.phase !== "wait") return false;
  return before.phase !== "wait" || before.agentId !== next.agentId || before.questionId !== next.questionId;
}

/**
 * One pass over the open activities: each person's work read once, an update sent where what it shows changed (at
 * most one per activity a tick), and its end once nothing is open. An activity Apple says is gone, or one past
 * Apple's eight hours, is ended. While the app says it shows one itself, nothing is sent but its end. Returns how many
 * pushes went.
 */
export async function syncLiveActivities(deps: LiveSyncDeps): Promise<number> {
  const { sender } = deps;
  if (!sender) return 0;
  // One replica at a time: another one's pass would send the same change twice.
  return deps.db.transaction(async (db) => {
    const lock = rowsOf<{ ok: boolean }>(
      await db.execute(sql`select pg_try_advisory_xact_lock(hashtextextended('live_activities.sync', 0)) as ok`),
    );
    if (lock[0]?.ok === false) return 0;
    return syncPass(db, sender, deps.now?.() ?? new Date());
  });
}

async function syncPass(db: Executor, sender: LiveActivitySender, now: Date): Promise<number> {
  const rows = await db
    .select()
    .from(liveActivities)
    .where(isNull(liveActivities.endedAt))
    .orderBy(asc(liveActivities.createdAt))
    .limit(SYNC_BATCH);
  const out: { id: string; message: LiveActivityMessage; state: Record<string, unknown>; end: boolean }[] = [];
  const gone: string[] = [];
  for (const a of rows) {
    const since = a.since ?? a.createdAt;
    const summary = await liveSummary(db, { userId: a.userId, orgId: a.orgId, since, locale: a.locale, now });
    const apns = { ...(a.appId ? { topic: a.appId } : {}), ...(a.apnsSandbox ? { sandbox: true } : {}) };
    if (!summary) {
      // Nothing left to show (its work was released or left no trace): off the lock screen at once, with what it
      // showed last (the widget fills what it lacks).
      gone.push(a.id);
      const state = a.state ?? {};
      out.push({ id: a.id, message: { to: a.token, event: "end", state, apns, dismissAt: now }, state, end: true });
      continue;
    }
    const old = now.getTime() - since.getTime() >= LIVE_ACTIVITY_MAX_MS;
    const end = summary.ended || old;
    const present = a.presentUntil !== null && a.presentUntil > now;
    if (!end && present) continue;
    const before = a.state ?? null;
    const same = sameLiveState(before, summary.state);
    if (!end && same && a.sentAt && now.getTime() - a.sentAt.getTime() < LIVE_ACTIVITY_REFRESH_MS) continue;
    const message: LiveActivityMessage = {
      to: a.token,
      event: end ? "end" : "update",
      state: { ...summary.state },
      apns,
      urgent: end || (!same && liveUrgent(before, summary.state)),
      ...(end
        ? { dismissAt: new Date(now.getTime() + (old ? 0 : summary.dismissInMs)) }
        : { staleAt: new Date(now.getTime() + LIVE_ACTIVITY_STALE_MS) }),
    };
    out.push({ id: a.id, message, state: { ...summary.state }, end });
  }
  if (gone.length > 0) await db.update(liveActivities).set({ endedAt: now }).where(inArray(liveActivities.id, gone));
  if (out.length === 0) return 0;
  const results = await sender.send(out.map((o) => o.message));
  let sent = 0;
  for (const [i, o] of out.entries()) {
    const r = results[i];
    if (r?.ok) {
      sent++;
      await db
        .update(liveActivities)
        .set({ state: { ...o.state }, sentAt: now, ...(o.end ? { endedAt: now } : {}) })
        .where(eq(liveActivities.id, o.id));
    } else if (r?.unregistered || (r && r.retryable === false)) {
      // Gone (dismissed, the app removed), or refused for good: tried no more.
      await db.update(liveActivities).set({ endedAt: now }).where(eq(liveActivities.id, o.id));
    }
  }
  return sent;
}

/** Ended activities a day old are forgotten. */
export async function purgeLiveActivities(db: Database, now = new Date()) {
  await db.delete(liveActivities).where(lt(liveActivities.endedAt, new Date(now.getTime() - 24 * 3600_000)));
}
