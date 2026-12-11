import type { PubSub } from "@talos/adapters";
import { and, asc, type Database, type Executor, eq, inArray, rowsOf, type SQL, schema, sql } from "@talos/db";
import { recordAudit } from "./audit";
import { actingFor } from "./audit-chain";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishUserEvent } from "./events";
import { can, requireActiveMembership } from "./organizations";
import { membersWhoMaySql } from "./permissions";

const { issues, issueAssignees } = schema;

/**
 * Each assignee's queue (ADR doug-0022): the open tasks on one person or agent, in the order they are to be done. A
 * task has a place in the queue of each of its assignees (ADR 0188; `issue_assignees.queue_position`, addendum
 * 2026-11-20). Someone put on a task gets it at the end of their queue, so the queue starts as arrival order; owners
 * and administrators move tasks on Início's agenda. Positions are fractional: a move takes the middle of its new
 * neighbours and nothing else is written.
 */

/** The statuses a task holds its place in: what is still to do. */
export const QUEUE_STATUSES = ["todo", "in_progress", "in_review"] as const;

export type QueueAssignee = { type: "person" | "agent"; id: string };

/** Two neighbours closer than this: the queue is renumbered 1, 2, 3… before the move. */
const MIN_GAP = 1e-6;

/** The tasks of `assignee`'s queue, over `issues` joined to `issue_assignees` (`queueJoin`). */
const inQueue = (orgId: string, assignee: QueueAssignee) =>
  and(
    eq(issueAssignees.orgId, orgId),
    eq(issueAssignees.assigneeType, assignee.type),
    eq(issueAssignees.assigneeId, assignee.id),
    inArray(issues.status, [...QUEUE_STATUSES]),
  );

/** Joins a select from `issues` to the rows of who has each task: one row per task and assignee. */
export const queueJoin = eq(issueAssignees.issueId, issues.id);

/**
 * The position after the last task of `assignee`'s queue, as SQL for an insert or an update of `issue_assignees`:
 * read in the same statement, so a task never lands ahead of one that reached the queue before it.
 */
export function queueEndSql(orgId: string, assignee: QueueAssignee): SQL {
  return sql`(select coalesce(max(qa.queue_position), 0) + 1 from ${issueAssignees} qa
    join ${issues} q on q.id = qa.issue_id
    where qa.org_id = ${orgId}::uuid and qa.assignee_type = ${assignee.type} and qa.assignee_id = ${assignee.id}
      and q.status in ('todo', 'in_progress', 'in_review'))`;
}

/**
 * The order the queue reads in, over a select joined with `queueJoin`: the assignee's position, then a task with none
 * (one that predates the queue) by number.
 */
export const queueOrder = () => [sql`${issueAssignees.queuePosition} asc nulls last`, asc(issues.number)];

/** Every assignee of a task that opens again gets it at the end of their queue: it arrives again (ADR doug-0022). */
export async function requeueTask(tx: Executor, issue: { id: string; orgId: string }) {
  await tx
    .update(issueAssignees)
    .set({
      queuePosition: sql`(select coalesce(max(qa.queue_position), 0) + 1 from ${issueAssignees} qa
        join ${issues} q on q.id = qa.issue_id
        where qa.org_id = ${issue.orgId}::uuid and qa.assignee_type = ${issueAssignees.assigneeType}
          and qa.assignee_id = ${issueAssignees.assigneeId} and qa.issue_id <> ${issue.id}::uuid
          and q.status in ('todo', 'in_progress', 'in_review'))`,
    })
    .where(eq(issueAssignees.issueId, issue.id));
}

/** One assignee's row of a task. */
const atAssignee = (issueId: string, assignee: QueueAssignee) =>
  and(
    eq(issueAssignees.issueId, issueId),
    eq(issueAssignees.assigneeType, assignee.type),
    eq(issueAssignees.assigneeId, assignee.id),
  );

export interface QueueMove {
  /** The task that moves. */
  taskId: string;
  /** The task it goes right after, as the screen showed them; null: the top of the queue. */
  afterId: string | null;
}

/**
 * Moves one task of `assignee`'s queue to right after `afterId` (or to the top). Owners and administrators only, the
 * people who see the team agenda (ADR 0151). Audited, and every administrator's open screens hear `issue.queue`.
 * Returns the queue's task ids in their new order.
 */
export async function moveInQueue(
  deps: { db: Database; pubsub?: PubSub },
  userId: string,
  orgId: string,
  assignee: QueueAssignee,
  move: QueueMove,
): Promise<string[]> {
  const { db } = deps;
  const membership = await requireActiveMembership(db, userId, orgId);
  if (!can(membership, "administrator")) throw new ForbiddenError();
  if (move.afterId === move.taskId) throw new ValidationError("a task can't go after itself");
  const order = await db.transaction(async (tx) => {
    // One move at a time per workspace's queues: two people dragging at once each see the other's result.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`task-queue:${orgId}:${assignee.type}:${assignee.id}`}))`,
    );
    const read = () =>
      tx
        .select({ id: issues.id, position: issueAssignees.queuePosition, number: issues.number })
        .from(issues)
        .innerJoin(issueAssignees, queueJoin)
        .where(inQueue(orgId, assignee))
        .orderBy(...queueOrder());
    let rows = await read();
    if (!rows.some((r) => r.id === move.taskId)) throw new NotFoundError("task not in this queue");
    if (move.afterId && !rows.some((r) => r.id === move.afterId)) throw new NotFoundError("task not in this queue");
    const rest = rows.filter((r) => r.id !== move.taskId);
    const at = move.afterId ? rest.findIndex((r) => r.id === move.afterId) + 1 : 0;
    const before = rest[at - 1];
    const after = rest[at];
    const tooClose = before?.position != null && after?.position != null && after.position - before.position < MIN_GAP;
    if (rows.some((r) => r.position === null) || tooClose) {
      // Renumber once: tasks with no place yet, or neighbours too close for another middle.
      for (const [i, r] of rows.entries()) {
        await tx
          .update(issueAssignees)
          .set({ queuePosition: i + 1 })
          .where(atAssignee(r.id, assignee));
      }
      rows = await read();
    }
    const now = rows.filter((r) => r.id !== move.taskId);
    const prev = now[at - 1]?.position ?? null;
    const next = now[at]?.position ?? null;
    const position =
      prev === null && next === null
        ? 1
        : prev === null
          ? (next as number) - 1
          : next === null
            ? prev + 1
            : (prev + next) / 2;
    await tx.update(issueAssignees).set({ queuePosition: position }).where(atAssignee(move.taskId, assignee));
    const from = rows.findIndex((r) => r.id === move.taskId);
    const moved = rows[from] as (typeof rows)[number];
    await recordAudit(tx, {
      orgId,
      ...actingFor(userId),
      action: "issue.queue_changed",
      target: { type: "issue", id: move.taskId },
      details: { number: moved.number, assignee, from: from + 1, to: at + 1 },
    });
    const ids = now.map((r) => r.id);
    ids.splice(at, 0, move.taskId);
    return ids;
  });
  await announceQueue(deps, orgId, assignee);
  return order;
}

/** Every administrator's screens read the agenda again: only who's queue moved goes out, never a task. */
async function announceQueue(deps: { db: Database; pubsub?: PubSub }, orgId: string, assignee: QueueAssignee) {
  if (!deps.pubsub) return;
  const admins = rowsOf<{ user_id: string }>(
    await deps.db.execute(membersWhoMaySql(sql`${orgId}::uuid`, "administrator")),
  ).map((r) => r.user_id);
  for (const userId of new Set(admins)) {
    await publishUserEvent(deps.pubsub, orgId, userId, { type: "issue.queue", assignee });
  }
}

/**
 * The places in `userId`'s queue of their tasks from the approval portal, by card id: "Your tasks" on Início lists
 * the cards in this order inside each day (ADR doug-0022).
 */
export async function portalQueueOf(db: Database, orgId: string, userId: string): Promise<Map<string, number>> {
  const rows = await db
    .select({ card: sql<string | null>`${issues.source}->>'cardId'`, position: issueAssignees.queuePosition })
    .from(issues)
    .innerJoin(issueAssignees, queueJoin)
    .where(and(inQueue(orgId, { type: "person", id: userId }), sql`${issues.source}->>'type' = 'portal'`));
  return new Map(rows.flatMap((r) => (r.card && r.position !== null ? [[r.card, r.position] as const] : [])));
}
