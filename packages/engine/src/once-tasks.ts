import type { PubSub } from "@talos/adapters";
import { and, type Database, type Executor, eq, isNull, schema } from "@talos/db";
import { openPersonAgentDm } from "./dms";
import { publishMessageCreated } from "./events";
import { insertMessageWithRuns, messageView } from "./messages";
import { notifyRoutinePaused } from "./notification-producers";
import { can, getMembership, type Membership } from "./organizations";
import { enqueue } from "./outbox";
import { personCanPost, type RoutinePausedReason, routineCodeText } from "./routine-state";

/**
 * One-off scheduled tasks (docs/adr/doug-0153-one-off-scheduled-tasks.md): "envie uma mensagem pro John às 17h" is a
 * routine with `trigger_type` `once` that names its recipient when the person sets it up. Here: who it may reach, and
 * how its words go out by themselves at that time (`send_exact`).
 */

/** Who a one-off task is for, as the person named them when they set it up (ids, never names: checked then). */
export type OnceRecipient =
  | { kind: "dm"; userId: string }
  | { kind: "channel"; channelId: string }
  | { kind: "whatsapp"; chatId?: string; phone?: string; number?: string };

/** `send_exact`: its text goes out as it is, with no run; `run_agent`: the agent is asked to do it then. */
export type OnceDelivery = "run_agent" | "send_exact";

export const ONCE_DELIVERIES: readonly OnceDelivery[] = ["run_agent", "send_exact"];

const { routines, routineRuns, channelMembers } = schema;

type RoutineRow = typeof routines.$inferSelect;
type OnceTarget = {
  type: "conversation";
  channelId: string;
  threadId: string | null;
  recipient?: OnceRecipient;
  delivery?: OnceDelivery;
};

/** A one-off task's recipient from its stored target, when well formed; null for any other routine. */
export function onceRecipientOf(row: Pick<RoutineRow, "triggerType" | "target">): OnceRecipient | null {
  if (row.triggerType !== "once") return null;
  const t = row.target as { type?: unknown; recipient?: Record<string, unknown> };
  const r = t.type === "conversation" ? t.recipient : undefined;
  if (!r || typeof r !== "object") return null;
  if (r.kind === "dm" && typeof r.userId === "string") return { kind: "dm", userId: r.userId };
  if (r.kind === "channel" && typeof r.channelId === "string") return { kind: "channel", channelId: r.channelId };
  if (r.kind === "whatsapp") {
    const s = (v: unknown) => (typeof v === "string" && v ? v : undefined);
    return {
      kind: "whatsapp",
      ...(s(r.chatId) ? { chatId: s(r.chatId) } : {}),
      ...(s(r.phone) ? { phone: s(r.phone) } : {}),
      ...(s(r.number) ? { number: s(r.number) } : {}),
    };
  }
  return null;
}

/**
 * The one-off task a routine run works for, when a person set it up and it is still there: its row and recipient.
 * Recurring routines, reminders and anything without a creator are null, so nothing here widens their reach.
 */
export async function oneOffTaskOf(db: Executor, orgId: string, routineId: string) {
  const [row] = await db
    .select()
    .from(routines)
    .where(and(eq(routines.id, routineId), eq(routines.orgId, orgId), isNull(routines.deletedAt)));
  if (row?.triggerType !== "once" || !row.createdByUserId) return null;
  const recipient = onceRecipientOf(row);
  return recipient ? { row, recipient, creatorUserId: row.createdByUserId } : null;
}

/**
 * The person a one-off task's run may DM besides its creator: the one its creator named when setting it up, while
 * both are still active members (a blocked account or one waiting for its deletion is nobody, `getMembership`). Null
 * when the run isn't a one-off task's or it names nobody.
 */
export async function oneOffDmRecipient(db: Database, orgId: string, routineId: string): Promise<string | null> {
  const task = await oneOffTaskOf(db, orgId, routineId);
  if (task?.recipient.kind !== "dm") return null;
  const [creator, recipient] = await Promise.all([
    getMembership(db, task.creatorUserId, orgId),
    getMembership(db, task.recipient.userId, orgId),
  ]);
  return creator && can(creator, "post") && recipient ? task.recipient.userId : null;
}

/** Where its words go at that time; `pause`/`skip` when they can't any more. */
type Delivery =
  | { channelId: string; threadId: string | null; dmWith: string | null }
  | { pause: RoutinePausedReason }
  | { skip: "recipient_unreachable" };

async function agentIn(db: Executor, channelId: string, agentId: string) {
  const [row] = await db
    .select({ id: channelMembers.id })
    .from(channelMembers)
    .where(and(eq(channelMembers.channelId, channelId), eq(channelMembers.agentId, agentId)));
  return Boolean(row);
}

/** Where a `send_exact` one-off posts, checked again now: its creator may still post there, its recipient is still here. */
async function deliveryOf(
  db: Database,
  orgId: string,
  agentId: string,
  creator: string,
  creatorMembership: Membership,
  target: OnceTarget,
): Promise<Delivery> {
  const recipient = target.recipient;
  if (!recipient || recipient.kind === "channel") {
    const channelId = recipient?.kind === "channel" ? recipient.channelId : target.channelId;
    if (!(await personCanPost(db, orgId, creator, channelId))) return { pause: "creator_no_access" };
    if (!(await agentIn(db, channelId, agentId))) return { pause: "agent_not_in_channel" };
    return { channelId, threadId: recipient ? null : target.threadId, dmWith: null };
  }
  if (recipient.kind === "dm") {
    if (!can(creatorMembership, "post")) return { pause: "creator_no_access" };
    if (!(await getMembership(db, recipient.userId, orgId))) return { skip: "recipient_unreachable" };
    const dm = await openPersonAgentDm(db, orgId, recipient.userId, agentId);
    return { channelId: dm.id, threadId: null, dmWith: recipient.userId };
  }
  // WhatsApp leaves only through its tool, approved ahead (`run_agent`): never here.
  return { skip: "recipient_unreachable" };
}

/**
 * Fires a `send_exact` one-off: its text, as the person wrote it when setting it up, posted by the agent where they
 * said (a DM with the person they named, a channel, or the conversation it was asked in). No run, so nothing can
 * change the words or the recipient; the run's row is `reported` with `once_sent`. A recipient who left skips it
 * (`recipient_unreachable`) and tells its creator.
 */
export async function deliverOnceExact(
  deps: { db: Database; pubsub: PubSub },
  input: {
    routine: RoutineRow;
    run: { id: string };
    agentId: string;
    creator: string;
    creatorMembership: Membership;
    target: OnceTarget;
  },
): Promise<{ sent: true } | { pause: RoutinePausedReason } | { skip: "recipient_unreachable" }> {
  const { db } = deps;
  const { routine, run, agentId, creator } = input;
  const where = await deliveryOf(db, routine.orgId, agentId, creator, input.creatorMembership, input.target);
  if ("pause" in where) return where;
  if ("skip" in where) {
    await notifyRoutinePaused(deps, {
      orgId: routine.orgId,
      routineId: routine.id,
      name: routine.name,
      agentId,
      creatorUserId: creator,
      reason: where.skip,
      text: routineCodeText(where.skip),
      key: run.id,
    }).catch(() => {});
    return where;
  }
  const message = await db.transaction(async (tx) => {
    const written = await insertMessageWithRuns(
      tx,
      {
        orgId: routine.orgId,
        channelId: where.channelId,
        threadId: where.threadId,
        author: { type: "agent", agentId, runId: null, hop: 0, stretchId: null },
        body: routine.prompt,
        meta: {
          routineId: routine.id,
          routineRunId: run.id,
          routine: { id: routine.id, name: routine.name, runId: run.id },
          onceTask: { byUserId: creator },
          // Sent on someone's behalf: the person it is for is notified, as for `send_dm`.
          ...(where.dmWith ? { agentDm: { onceTask: routine.id } } : {}),
        },
      },
      { startRuns: false },
    );
    await tx
      .update(routineRuns)
      .set({ status: "reported", code: "once_sent", messageId: written.message.id, finishedAt: new Date() })
      .where(eq(routineRuns.id, run.id));
    await enqueue(tx, {
      orgId: routine.orgId,
      kind: "notifications.message",
      payload: { messageId: written.message.id },
      dedupeKey: `notifications.message:${written.message.id}`,
      maxAttempts: 4,
    });
    return written.message;
  });
  await publishMessageCreated(deps.pubsub, messageView(message));
  return { sent: true };
}
