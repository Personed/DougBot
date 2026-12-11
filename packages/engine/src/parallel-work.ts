import type { PubSub } from "@talos/adapters";
import { and, asc, type Database, type Executor, eq, inArray, ne, or, schema, sql } from "@talos/db";
import { effectiveBusyMessageModeInTx } from "./busy-mode";
import { publishChannelEvent } from "./events";
import { cutText } from "./format";
import type { Message, ReplyRef } from "./messages";
import { holdsMessages } from "./run-hold";
import { ACTIVE_RUN_STATUSES, queueOnRun } from "./run-inbox";
import { inChannelRun } from "./run-scope";
import { type AgentRun, addRunStep, replyThreadOf } from "./runs";
import { withoutSteerNote } from "./steer-framing";

const { agentRuns, messages } = schema;

/**
 * Parallel work (docs/adr/doug-0038-parallel-work.md, amended by docs/adr/doug-0091-steer-like-lab.md): when an agent
 * has multiple active runs in one conversation (for instance, one paused on an approval and another answering a new
 * request), deterministic quote-to-sibling routing (`moveToSibling`) moves replies that quote a sibling run to that
 * run's inbox, and `alongsideHere` keeps each session aware of its siblings so they don't collide.
 */

/** At most this many active sibling runs inspected in one conversation. */
export const MAX_PARALLEL_RUNS = 3;

/** SQL: an active run of the same agent in the same conversation as `run` (`heldHere` reads the conversation so). */
function sameConversation(
  run: Pick<AgentRun, "orgId" | "agentId" | "channelId" | "threadRootId" | "triggerMessageId">,
) {
  return and(
    eq(agentRuns.orgId, run.orgId),
    eq(agentRuns.agentId, run.agentId),
    eq(agentRuns.channelId, run.channelId),
    eq(agentRuns.background, false),
    inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES]),
    or(eq(agentRuns.threadRootId, run.threadRootId), replyThreadOf(run) ? undefined : inChannelRun(sql`${agentRuns}`)),
  );
}

/** How many runs of the agent are active in this conversation, `run` included. */
export async function activeHere(
  db: Executor,
  run: Pick<AgentRun, "orgId" | "agentId" | "channelId" | "threadRootId" | "triggerMessageId">,
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)`.mapWith(Number) })
    .from(agentRuns)
    .where(sameConversation(run));
  return row?.n ?? 0;
}

/** What a run works on, as its judges read it: its request, grown with what the person added, else its trigger. */
export async function taskOf(
  db: Executor,
  run: Pick<AgentRun, "orgId" | "triggerMessageId" | "transcript">,
): Promise<string | null> {
  const request = (run.transcript as { request?: unknown } | null)?.request;
  if (typeof request === "string") {
    const clean = withoutSteerNote(request);
    if (clean) return clean;
  }
  const [trigger] = await db
    .select({ body: messages.body })
    .from(messages)
    .where(and(eq(messages.orgId, run.orgId), eq(messages.id, run.triggerMessageId)))
    .limit(1);
  return trigger?.body.trim() || null;
}

/**
 * The agent's other runs at work in this conversation that take messages (not held by a decision, `holdsMessages`),
 * oldest first, with what each works on. `read`: those runs already read (`othersHere`, which the run's context reads
 * anyway), so no statement of its own while there are none.
 */
export async function siblingRuns(
  db: Executor,
  run: Pick<AgentRun, "id" | "orgId" | "agentId" | "channelId" | "threadRootId" | "triggerMessageId">,
  read?: AgentRun[],
): Promise<{ run: AgentRun; task: string | null }[]> {
  const rows = read
    ? read.filter((r) => r.id !== run.id && !r.background && r.agentId === run.agentId).slice(0, MAX_PARALLEL_RUNS)
    : await db
        .select()
        .from(agentRuns)
        .where(and(sameConversation(run), ne(agentRuns.id, run.id)))
        .orderBy(asc(agentRuns.createdAt))
        .limit(MAX_PARALLEL_RUNS);
  const out: { run: AgentRun; task: string | null }[] = [];
  for (const row of rows) {
    if (await holdsMessages(db, row)) continue;
    out.push({ run: row, task: await taskOf(db, row).catch(() => null) });
  }
  return out;
}

/** The run a quote reply points at: the run that wrote the quoted message, or the one it asked. Null for none. */
export async function quotedRunId(db: Executor, message: Pick<Message, "orgId" | "meta">): Promise<string | null> {
  const quoted = (message.meta.replyTo as ReplyRef | undefined)?.messageId;
  if (typeof quoted !== "string") return null;
  const [row] = await db
    .select({ runId: messages.agentRunId })
    .from(messages)
    .where(and(eq(messages.orgId, message.orgId), eq(messages.id, quoted)))
    .limit(1);
  if (row?.runId) return row.runId;
  const [asked] = await db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, message.orgId), eq(agentRuns.triggerMessageId, quoted)))
    .orderBy(sql`${agentRuns.createdAt} desc`)
    .limit(1);
  return asked?.id ?? null;
}

/** Rolls the move back: the message stays in the first run's inbox. */
class NotMoved extends Error {}

/**
 * A message that went into one run (`pending_message_ids` or `after_message_ids`) quotes another of the agent's runs
 * at work there: it moves to that run's inbox while still unread in the first, respecting the target run's
 * `busyMessageMode`. False: read already, or the other run no longer takes messages; it stays where it was.
 */
export async function moveToSibling(
  db: Database,
  pubsub: PubSub | undefined,
  from: AgentRun,
  to: AgentRun,
  message: Message,
): Promise<boolean> {
  const moved = await db
    .transaction(async (tx) => {
      const taken = await tx
        .update(agentRuns)
        .set({
          pendingMessageIds: sql`array_remove(${agentRuns.pendingMessageIds}, ${message.id}::uuid)`,
          afterMessageIds: sql`array_remove(${agentRuns.afterMessageIds}, ${message.id}::uuid)`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(agentRuns.id, from.id),
            inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES]),
            sql`(${message.id}::uuid = any(${agentRuns.pendingMessageIds}) or ${message.id}::uuid = any(${agentRuns.afterMessageIds}))`,
          ),
        )
        .returning({ id: agentRuns.id });
      if (taken.length === 0) return false;
      const [target] = await tx
        .select({ status: agentRuns.status })
        .from(agentRuns)
        .where(eq(agentRuns.id, to.id))
        .limit(1);
      const after =
        target?.status === "running" &&
        message.meta?.steerNow !== true &&
        (message.meta?.queueAfter === true ||
          (await effectiveBusyMessageModeInTx(tx, to.orgId, to.agentId)) === "queue");
      if (!(await queueOnRun(tx, to.id, message.id, { after }))) throw new NotMoved();
      await steeredInto(tx, message, from.id, to.id);
      return true;
    })
    .catch((e) => {
      if (e instanceof NotMoved) return false;
      throw e;
    });
  if (!moved) return false;
  await addRunStep(db, from, "context", {
    redispatchedMessageIds: [message.id],
    reason: "sibling",
    toRunId: to.id,
  }).catch(() => undefined);
  await publishChannelEvent(pubsub, {
    type: "agent.run.redispatched",
    channelId: from.channelId,
    threadId: replyThreadOf(from),
    agentId: from.agentId,
    runId: from.id,
    newRunId: to.id,
    messageIds: [message.id],
  });
  return true;
}

/** The message's `steeredRunIds` names the run that has it now, never the one it left (receipts, the router). */
async function steeredInto(
  tx: Executor,
  message: Pick<Message, "id" | "orgId" | "createdAt">,
  from: string,
  to: string,
) {
  const runs = sql`(coalesce(${messages.meta}->'steeredRunIds', '[]'::jsonb) - ${from}::text - ${to}::text) || jsonb_build_array(${to}::text)`;
  await tx
    .update(messages)
    .set({ meta: sql`jsonb_set(${messages.meta}, '{steeredRunIds}', ${runs})` })
    .where(
      and(
        eq(messages.orgId, message.orgId),
        eq(messages.id, message.id),
        sql`${messages.createdAt} >= ${new Date(new Date(message.createdAt).getTime() - 1000).toISOString()}::timestamptz`,
      ),
    );
}

/**
 * The context line of a run with siblings at work in the same conversation: what each other one works on, so the two
 * neither collide nor redo each other's work. Null when it works alone.
 */
export async function alongsideHere(
  db: Executor,
  run: Pick<AgentRun, "id" | "orgId" | "agentId" | "channelId" | "threadRootId" | "triggerMessageId">,
  read?: AgentRun[],
): Promise<string | null> {
  const others = await siblingRuns(db, run, read);
  if (others.length === 0) return null;
  return [
    "# Also at work here",
    "You are also working on this in another session of yours in this conversation, right now:",
    ...others.map((o) => `- ${cutText(o.task ?? "(a task asked here)", 300)}`),
    "That session does it and answers it itself: don't redo it, don't answer for it, and don't touch the same files or records at once. Do only what you were asked here; if your work depends on it, say so.",
  ].join("\n");
}
