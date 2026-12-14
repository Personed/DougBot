import { and, type Executor, eq, isNull, rowsOf, schema, sql } from "@talos/db";
import type { Approval } from "./tools/gateway";

const { approvals } = schema;

/**
 * Approvals keep the order they were asked in (ADR 0182), within the task that asked them: a card holds one run's
 * requests only (`openApprovalCard`, docs/adr/doug-0152-task-scoped-cards.md). A run does its own calls in the order
 * asked once every request of its pause is decided (the executor's resume), and one approved before a request asked
 * before it on its card was refused or expired doesn't run at all: what it came after never happened. Another run's
 * requests never hold, wait for or cancel this one's: each task goes on as its own card is decided. Actions approved
 * ahead (`run_at`, done at their routine's time) and a mission's requests (no run) stand outside.
 */

/**
 * Why an approved action must not run: a request its own run asked before it on its card was refused, or expired
 * unanswered, after this one was approved. The person approved it counting on that earlier one; one approved after the
 * refusal was approved knowing it, and runs. Another run's requests never count.
 */
export async function notRunAfter(
  db: Executor,
  approval: Pick<Approval, "id" | "status" | "messageId" | "runId" | "runAt" | "decidedAt">,
): Promise<NotRunBefore | null> {
  if (approval.status !== "approved" || !approval.messageId || !approval.runId || approval.runAt) return null;
  if (!approval.decidedAt) return null;
  const [row] = rowsOf<NotRunBefore>(
    await db.execute(sql`select b.id, b.title, b.status, b.params from approvals a
      join approvals b on b.org_id = a.org_id and b.message_id = a.message_id and b.id <> a.id
        and b.run_id = a.run_id and b.run_at is null
        and (b.created_at, b.id) < (a.created_at, a.id)
      where a.id = ${approval.id}::uuid and b.status in ('refused', 'expired')
        and coalesce(b.decided_at, b.expires_at) > a.decided_at
      order by b.created_at, b.id
      limit 1`),
  );
  return row ?? null;
}

/** The earlier request that keeps an approved action from running (`notRunAfter`). */
export interface NotRunBefore {
  id: string;
  title: string;
  status: "refused" | "expired";
  params?: Record<string, unknown> | null;
}

/** A request as the agent asked it: its tool and its first short values, so two of one tool tell apart. */
function askedAs(before: Pick<NotRunBefore, "title" | "params">) {
  const values = Object.entries(before.params ?? {})
    .filter((e): e is [string, string | number | boolean] => ["string", "number", "boolean"].includes(typeof e[1]))
    .slice(0, 3)
    .map(([k, v]) => `${k}=${String(v).slice(0, 60)}`)
    .join(", ");
  return values ? `"${before.title}" (${values})` : `"${before.title}"`;
}

/** What the agent reads (and the request's result says) for an action kept from running by `notRunAfter`. */
export function notRunText(before: Pick<NotRunBefore, "title" | "status" | "params">) {
  const what = before.status === "refused" ? "was refused" : "expired unanswered";
  return `Not done: ${askedAs(before)}, asked before this, ${what} after this one was approved, so this didn't run. If it still makes sense on its own, ask for it again.`;
}

/**
 * Keeps an approved action from running (`notRunAfter`): its result says why and names the earlier request
 * (`notRunAfter` in the stored result, read by the apps). Null when it already ran or was kept already.
 */
export async function markNotRun(db: Executor, approvalId: string, before: NotRunBefore): Promise<Approval | null> {
  const [row] = await db
    .update(approvals)
    .set({ result: { content: notRunText(before), isError: true, notRunAfter: before.id } })
    .where(and(eq(approvals.id, approvalId), isNull(approvals.executedAt), isNull(approvals.result)))
    .returning();
  return row ?? null;
}
