import { and, asc, type Database, desc, eq, inArray, schema, sql } from "@talos/db";
import { type IssueActor, type IssueDeps, updateIssue } from "./issues";
import {
  derivePortalTaskTransition,
  type PortalTaskTransitionResult,
  type PortalTaskTrigger,
} from "./portal-task-sync";
import { rightHandId } from "./right-hand";

const { issueActivity, issues, organizationMembers } = schema;
const NO_CHANNEL = "00000000-0000-0000-0000-000000000000";

/**
 * Most recent non-automatic person `status_changed` timestamp (epoch ms) for each issue in `issueIds`,
 * scoped strictly to `orgId`. Used to enforce the manual-override grace window without N+1 queries.
 */
export async function lastManualStatusChangesAt(
  db: Database,
  orgId: string,
  issueIds: readonly string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (issueIds.length === 0) return out;
  const rows = await db
    .selectDistinctOn([issueActivity.issueId], {
      issueId: issueActivity.issueId,
      createdAt: issueActivity.createdAt,
    })
    .from(issueActivity)
    .where(
      and(
        eq(issueActivity.orgId, orgId),
        inArray(issueActivity.issueId, [...issueIds]),
        eq(issueActivity.event, "status_changed"),
        eq(issueActivity.authorType, "person"),
        sql`coalesce((${issueActivity.data}->>'auto')::boolean, false) = false`,
      ),
    )
    .orderBy(issueActivity.issueId, desc(issueActivity.createdAt));
  for (const r of rows) out.set(r.issueId, r.createdAt.getTime());
  return out;
}

/** Most recent non-automatic person `status_changed` timestamp (epoch ms) for one issue, or null. */
export async function lastManualStatusChangeAt(db: Database, orgId: string, issueId: string): Promise<number | null> {
  return (await lastManualStatusChangesAt(db, orgId, [issueId])).get(issueId) ?? null;
}

/** Default actor for automatic status transitions: the workspace's right hand, else its owner. */
export async function systemIssueActor(db: Database, orgId: string): Promise<IssueActor | null> {
  const rightHand = await rightHandId(db, orgId);
  if (rightHand) return { type: "agent", agentId: rightHand, channelId: NO_CHANNEL };
  const [owner] = await db
    .select({ userId: organizationMembers.userId })
    .from(organizationMembers)
    .where(and(eq(organizationMembers.orgId, orgId), eq(organizationMembers.role, "owner")))
    .orderBy(asc(organizationMembers.createdAt))
    .limit(1);
  return owner ? { type: "person", userId: owner.userId } : null;
}

/**
 * Resolves the workspace task linked to a team Review (`video_reviews` row): by explicit `taskId`,
 * by its portal card (`source->>'cardId'`), or by the task's own conversation channel (`conversationChannelId`).
 */
export async function resolveIssueIdForReview(
  db: Database,
  orgId: string,
  review: { taskId?: string | null; portalCard?: string | null; channelId?: string | null },
): Promise<string | null> {
  if (review.taskId) return review.taskId;
  if (review.portalCard) {
    const [byCard] = await db
      .select({ id: issues.id })
      .from(issues)
      .where(
        and(
          eq(issues.orgId, orgId),
          sql`${issues.source}->>'type' = 'portal'`,
          sql`${issues.source}->>'cardId' = ${review.portalCard}`,
        ),
      )
      .limit(1);
    if (byCard) return byCard.id;
  }
  if (review.channelId) {
    const [byChannel] = await db
      .select({ id: issues.id })
      .from(issues)
      .where(and(eq(issues.orgId, orgId), eq(issues.conversationChannelId, review.channelId)))
      .limit(1);
    if (byChannel) return byChannel.id;
  }
  return null;
}

/**
 * Evaluates `derivePortalTaskTransition` for a single task and applies the change via `updateIssue`
 * (recording `issue_activity` with `auto: true` and an org-scoped `audit_log` row).
 */
export async function applyAutoTaskTransition(
  deps: IssueDeps,
  input: {
    orgId: string;
    issueId: string;
    trigger: PortalTaskTrigger;
    actor?: IssueActor | null;
    auditActor?: { type: "person" | "agent" | "system"; id: string | null };
    eventAtMs?: number | null;
    nowMs?: number;
    boardRank?: number;
    details?: Record<string, unknown>;
  },
): Promise<PortalTaskTransitionResult | null> {
  const [row] = await deps.db
    .select({ id: issues.id, status: issues.status })
    .from(issues)
    .where(and(eq(issues.orgId, input.orgId), eq(issues.id, input.issueId)))
    .limit(1);
  if (!row) return null;
  const nowMs = input.nowMs ?? Date.now();
  const manualAt = await lastManualStatusChangeAt(deps.db, input.orgId, row.id);
  const transition = derivePortalTaskTransition({
    currentStatus: row.status,
    trigger: input.trigger,
    nowMs,
    lastManualStatusChangeAtMs: manualAt,
    eventAtMs: input.eventAtMs ?? nowMs,
  });
  if (!transition.changed) return transition;
  const actor = input.actor ?? (await systemIssueActor(deps.db, input.orgId));
  if (!actor) return null;
  await updateIssue(deps, actor, input.orgId, row.id, {
    status: transition.nextStatus,
    ...(input.boardRank !== undefined && transition.nextStatus !== "done" && transition.nextStatus !== "canceled"
      ? { boardRank: input.boardRank }
      : {}),
    autoStatus: {
      reason: transition.reason,
      details: input.details,
      auditActor: input.auditActor ?? { type: "system", id: null },
    },
  });
  return transition;
}

/**
 * Convenience hook for review / delivery workflows: finds the task linked to `review` and applies the automatic
 * status transition immediately. Best-effort safe when no task is linked.
 */
export async function syncTaskForReviewEvent(
  deps: IssueDeps,
  orgId: string,
  review: { id: string; taskId?: string | null; portalCard?: string | null; channelId?: string | null },
  trigger: PortalTaskTrigger,
  options: {
    actor?: IssueActor | null;
    auditActor?: { type: "person" | "agent" | "system"; id: string | null };
    eventAtMs?: number | null;
    details?: Record<string, unknown>;
  } = {},
): Promise<PortalTaskTransitionResult | null> {
  const issueId = await resolveIssueIdForReview(deps.db, orgId, review);
  if (!issueId) return null;
  return applyAutoTaskTransition(deps, {
    orgId,
    issueId,
    trigger,
    actor: options.actor,
    auditActor: options.auditActor,
    eventAtMs: options.eventAtMs ?? Date.now(),
    details: { reviewId: review.id, ...(options.details ?? {}) },
  });
}
