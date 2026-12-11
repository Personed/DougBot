/**
 * Access reviews (docs/adr/doug-0152-auditable-ai-governance.md, part 2): every so many months (quarterly unless the
 * workspace says otherwise, `organization_settings.access_review_every_months`) a review opens with one item per grant
 * an agent holds; a person keeps or cuts each one. Cut deletes exactly that grant, under the item's row lock, with
 * the permission deciding needs; every decision is an audit row with the person as actor.
 */

import { and, asc, type Database, desc, type Executor, eq, inArray, isNull, schema, sql } from "@talos/db";
import { ACCESS_COLUMNS, listsAgentTo, managesAgent } from "../audience";
import { recordAudit } from "../audit";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { type NotificationDeps, notify } from "../notifications";
import { isRightHand } from "../right-hand";
import { openOrg } from "../standing";
import { forgetAgentScopes, mailConnectionIds } from "../tools/scopes";
import { requireGovernanceAdmin, requireGovernanceReader } from "./access";
import { workspaceOwnerIds } from "./assessments";
import { type AiConnectionGrant, loadAgentReach } from "./inventory";

const { accessReviewItems, accessReviews, agents, agentScopes, organizationSettings } = schema;

/** The cadences a workspace may pick, in months; 0 opens none on its own. */
export const ACCESS_REVIEW_CADENCES = [0, 1, 3, 6, 12] as const;
export type AccessReviewCadence = (typeof ACCESS_REVIEW_CADENCES)[number];
export const DEFAULT_ACCESS_REVIEW_MONTHS = 3;

/** A review's period: `2026-Q4` when quarterly, else the year and month it opened (`2026-12`), in UTC. */
export function accessReviewPeriod(at: Date, everyMonths: number): string {
  const y = at.getUTCFullYear();
  const m = at.getUTCMonth();
  if (everyMonths === 3) return `${y}-Q${Math.floor(m / 3) + 1}`;
  if (everyMonths === 12) return `${y}`;
  if (everyMonths === 6) return `${y}-H${m < 6 ? 1 : 2}`;
  return `${y}-${String(m + 1).padStart(2, "0")}`;
}

export async function accessReviewCadence(db: Executor, orgId: string): Promise<number> {
  const [row] = await db
    .select({ months: organizationSettings.accessReviewEveryMonths })
    .from(organizationSettings)
    .where(eq(organizationSettings.orgId, orgId));
  return row?.months ?? DEFAULT_ACCESS_REVIEW_MONTHS;
}

/** Sets the cadence (owners and administrators). */
export async function setAccessReviewCadence(
  db: Database,
  actorId: string,
  orgId: string,
  everyMonths: number,
): Promise<number> {
  await requireGovernanceAdmin(db, actorId, orgId);
  if (!(ACCESS_REVIEW_CADENCES as readonly number[]).includes(everyMonths)) {
    throw new ValidationError(`everyMonths must be one of: ${ACCESS_REVIEW_CADENCES.join(", ")}`);
  }
  await db.transaction(async (tx) => {
    await tx
      .insert(organizationSettings)
      .values({ orgId, accessReviewEveryMonths: everyMonths })
      .onConflictDoUpdate({
        target: organizationSettings.orgId,
        set: { accessReviewEveryMonths: everyMonths, updatedAt: new Date() },
      });
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "access_review.cadence",
      target: { type: "organization", id: orgId },
      details: { everyMonths },
    });
  });
  return everyMonths;
}

export interface AccessReviewSummary {
  id: string;
  period: string;
  status: "open" | "done";
  openedAt: string;
  openedBy: string | null;
  closedAt: string | null;
  closedBy: string | null;
  items: number;
  decided: number;
  cut: number;
}

export interface AccessReviewItemView {
  id: string;
  agentId: string;
  agentName: string;
  connectionId: string | null;
  connectionLabel: string | null;
  connectionKind: AiConnectionGrant["kind"] | null;
  connector: string | null;
  scope: string;
  decision: "keep" | "cut" | null;
  decidedBy: string | null;
  decidedAt: string | null;
  /** Whether the caller may decide it (`managesAgent`); cut only where the agent's grants are changed here. */
  canDecide: boolean;
  cuttable: boolean;
}

export interface AccessReviewDetail {
  review: AccessReviewSummary;
  items: AccessReviewItemView[];
}

const summaryOf = (
  r: typeof accessReviews.$inferSelect,
  counts: { items: number; decided: number; cut: number } | undefined,
): AccessReviewSummary => ({
  id: r.id,
  period: r.period,
  status: r.status,
  openedAt: r.openedAt.toISOString(),
  openedBy: r.openedBy,
  closedAt: r.closedAt?.toISOString() ?? null,
  closedBy: r.closedBy,
  items: counts?.items ?? 0,
  decided: counts?.decided ?? 0,
  cut: counts?.cut ?? 0,
});

async function countsOf(db: Executor, reviewIds: string[]) {
  if (reviewIds.length === 0) return new Map<string, { items: number; decided: number; cut: number }>();
  const rows = await db
    .select({
      reviewId: accessReviewItems.reviewId,
      items: sql<number>`count(*)::int`,
      decided: sql<number>`count(${accessReviewItems.decision})::int`,
      cut: sql<number>`count(*) filter (where ${accessReviewItems.decision} = 'cut')::int`,
    })
    .from(accessReviewItems)
    .where(inArray(accessReviewItems.reviewId, reviewIds))
    .groupBy(accessReviewItems.reviewId);
  return new Map(rows.map((r) => [r.reviewId, r]));
}

/**
 * Opens a review with one item per grant of every live agent. `actorId` null: opened by the system on its cadence.
 * One open review at a time per workspace (refused with `aiGov.reviewOpen`).
 */
export async function openAccessReview(
  deps: NotificationDeps,
  actorId: string | null,
  orgId: string,
  now = new Date(),
): Promise<AccessReviewSummary> {
  const { db } = deps;
  if (actorId) await requireGovernanceAdmin(db, actorId, orgId);
  const everyMonths = await accessReviewCadence(db, orgId);
  const period = accessReviewPeriod(now, everyMonths || DEFAULT_ACCESS_REVIEW_MONTHS);
  const review = await db.transaction(async (tx) => {
    const [open] = await tx
      .select({ id: accessReviews.id })
      .from(accessReviews)
      .where(and(eq(accessReviews.orgId, orgId), eq(accessReviews.status, "open")));
    if (open) throw new ConflictError("A review is already open", "aiGov.reviewOpen");
    const [made] = await tx
      .insert(accessReviews)
      .values({ orgId, period, openedBy: actorId, openedAt: now })
      .returning();
    if (!made) throw new Error("review insert returned nothing");
    const grants = await tx
      .select({ agentId: agentScopes.agentId, connectionId: agentScopes.connectionId, scope: agentScopes.scope })
      .from(agentScopes)
      .innerJoin(agents, and(eq(agents.orgId, agentScopes.orgId), eq(agents.id, agentScopes.agentId)))
      .where(and(eq(agentScopes.orgId, orgId), isNull(agents.deletedAt), isNull(agents.archivedAt)))
      .orderBy(asc(agentScopes.agentId), asc(agentScopes.createdAt));
    if (grants.length > 0) {
      await tx.insert(accessReviewItems).values(grants.map((g) => ({ ...g, reviewId: made.id, orgId })));
    }
    await recordAudit(tx, {
      orgId,
      actor: actorId ? { type: "person", id: actorId } : { type: "system", id: null },
      action: "access_review.opened",
      target: { type: "access_review", id: made.id },
      details: { period, items: grants.length },
    });
    return { row: made, items: grants.length };
  });
  await notify(deps, {
    orgId,
    userIds: await workspaceOwnerIds(db, orgId),
    kind: "ai_governance",
    groupKey: `ai-gov:review:${review.row.id}`,
    actor: actorId ? { type: "user", id: actorId } : null,
    source: {},
    latest: { reason: "access_review_open", title: period },
  }).catch(() => []);
  return summaryOf(review.row, { items: review.items, decided: 0, cut: 0 });
}

/**
 * Opens the review each workspace is due: its cadence isn't 0, it has an agent with a grant, and no review opened in
 * the current period. For the workers' tick; returns how many opened.
 */
export async function openDueAccessReviews(deps: NotificationDeps, now = new Date()): Promise<number> {
  const { db } = deps;
  const orgs = await db
    .selectDistinct({ orgId: agentScopes.orgId })
    .from(agentScopes)
    .innerJoin(agents, and(eq(agents.orgId, agentScopes.orgId), eq(agents.id, agentScopes.agentId)))
    // A workspace closed for deletion, held or suspended is asked nothing (docs/adr/doug-0152-auditable-ai-governance.md).
    .innerJoin(schema.organizations, eq(schema.organizations.id, agentScopes.orgId))
    .where(and(isNull(agents.deletedAt), isNull(agents.archivedAt), openOrg));
  let opened = 0;
  for (const { orgId } of orgs) {
    const everyMonths = await accessReviewCadence(db, orgId);
    if (everyMonths === 0) continue;
    const period = accessReviewPeriod(now, everyMonths);
    const [seen] = await db
      .select({ id: accessReviews.id })
      .from(accessReviews)
      .where(
        and(
          eq(accessReviews.orgId, orgId),
          sql`(${accessReviews.status} = 'open' or ${accessReviews.period} = ${period})`,
        ),
      )
      .limit(1);
    if (seen) continue;
    try {
      await openAccessReview(deps, null, orgId, now);
      opened++;
    } catch (error) {
      // Another replica opened it first.
      if (!(error instanceof ConflictError)) throw error;
    }
  }
  return opened;
}

/** The workspace's reviews, newest first. */
export async function listAccessReviews(db: Database, actorId: string, orgId: string): Promise<AccessReviewSummary[]> {
  await requireGovernanceReader(db, actorId, orgId);
  const rows = await db
    .select()
    .from(accessReviews)
    .where(eq(accessReviews.orgId, orgId))
    .orderBy(desc(accessReviews.openedAt))
    .limit(40);
  const counts = await countsOf(
    db,
    rows.map((r) => r.id),
  );
  return rows.map((r) => summaryOf(r, counts.get(r.id)));
}

async function reviewRow(db: Executor, orgId: string, reviewId: string) {
  const [row] = await db
    .select()
    .from(accessReviews)
    .where(and(eq(accessReviews.orgId, orgId), eq(accessReviews.id, reviewId)));
  if (!row) throw new NotFoundError("Review not found");
  return row;
}

/** One review with the items of the agents the caller sees in the hub. */
export async function getAccessReview(
  db: Database,
  actorId: string,
  orgId: string,
  reviewId: string,
): Promise<AccessReviewDetail> {
  const membership = await requireGovernanceReader(db, actorId, orgId);
  const review = await reviewRow(db, orgId, reviewId);
  const items = await db
    .select()
    .from(accessReviewItems)
    .where(eq(accessReviewItems.reviewId, reviewId))
    .orderBy(asc(accessReviewItems.agentId), asc(accessReviewItems.scope));
  const agentIds = [...new Set(items.map((i) => i.agentId))];
  const agentRows = agentIds.length
    ? await db
        .select({ id: agents.id, name: agents.name, builtin: agents.builtin, ...ACCESS_COLUMNS })
        .from(agents)
        .where(and(eq(agents.orgId, orgId), inArray(agents.id, agentIds)))
    : [];
  const shown = new Map(agentRows.filter((a) => listsAgentTo(a, actorId, membership)).map((a) => [a.id, a]));
  const reach = await loadAgentReach(db, orgId, [...shown.keys()]);
  const connection = new Map<string, AiConnectionGrant>();
  for (const r of reach.values()) for (const c of r.connections) connection.set(c.connectionId, c);
  const own = await mailConnectionIds(
    db,
    orgId,
    items.map((i) => i.connectionId),
  );
  const counts = await countsOf(db, [reviewId]);
  return {
    review: summaryOf(review, counts.get(reviewId)),
    items: items.flatMap((i) => {
      const agent = shown.get(i.agentId);
      if (!agent) return [];
      const c = i.connectionId ? connection.get(i.connectionId) : undefined;
      return [
        {
          id: i.id,
          agentId: i.agentId,
          agentName: agent.name,
          connectionId: i.connectionId,
          connectionLabel: c?.label ?? null,
          connectionKind: c?.kind ?? null,
          connector: c?.connector ?? null,
          scope: i.scope,
          decision: i.decision,
          decidedBy: i.decidedBy,
          decidedAt: i.decidedAt?.toISOString() ?? null,
          canDecide: review.status === "open" && managesAgent(agent, actorId, membership),
          cuttable: !isRightHand(agent) && !(i.connectionId && own.has(i.connectionId)),
        },
      ];
    }),
  };
}

/**
 * Keeps or cuts one grant of an open review: who manages its agent. Cut deletes that one grant and no other
 * (a grant already gone is recorded as cut); the right hand's grants and mailboxes' or databases' are changed on the
 * agent's page (`aiGov.cutElsewhere`). One audit row per decision.
 */
export async function decideAccessReviewItem(
  db: Database,
  actorId: string,
  orgId: string,
  itemId: string,
  decision: "keep" | "cut",
): Promise<AccessReviewItemView> {
  const membership = await requireGovernanceReader(db, actorId, orgId);
  const [item] = await db
    .select()
    .from(accessReviewItems)
    .where(and(eq(accessReviewItems.orgId, orgId), eq(accessReviewItems.id, itemId)));
  if (!item) throw new NotFoundError("Review item not found");
  const review = await reviewRow(db, orgId, item.reviewId);
  if (review.status !== "open") throw new ConflictError("This review is closed", "aiGov.reviewClosed");
  const [agent] = await db
    .select({ id: agents.id, name: agents.name, builtin: agents.builtin, ...ACCESS_COLUMNS })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, item.agentId)));
  if (!agent) throw new NotFoundError("Agent not found");
  if (!managesAgent(agent, actorId, membership)) {
    throw new ForbiddenError("Only who manages this agent decides its access", "aiGov.forbidden");
  }
  const own = await mailConnectionIds(db, orgId, [item.connectionId]);
  const cuttable = !isRightHand(agent) && !(item.connectionId && own.has(item.connectionId));
  if (decision === "cut" && !cuttable)
    throw new ValidationError("Change this one on the agent's page", "aiGov.cutElsewhere");
  const decidedAt = new Date();
  await db.transaction(async (tx) => {
    // The item is locked first, so two decisions on it never cross (docs/adr/doug-0152-auditable-ai-governance.md).
    const [locked] = await tx
      .select({ id: accessReviewItems.id })
      .from(accessReviewItems)
      .where(eq(accessReviewItems.id, itemId))
      .for("update");
    if (!locked) throw new NotFoundError("Review item not found");
    // Closed meanwhile: nothing changes.
    if ((await reviewRow(tx, orgId, item.reviewId)).status !== "open")
      throw new ConflictError("This review is closed", "aiGov.reviewClosed");
    let removed = 0;
    if (decision === "cut") {
      // Cut takes off exactly this grant: the agent's other grants stay as they are, never rewritten or checked
      // against today's catalog, and the decider needs only what deciding needs (doug-0152, part 2).
      const gone = await tx
        .delete(agentScopes)
        .where(
          and(
            eq(agentScopes.orgId, orgId),
            eq(agentScopes.agentId, item.agentId),
            item.connectionId ? eq(agentScopes.connectionId, item.connectionId) : isNull(agentScopes.connectionId),
            eq(agentScopes.scope, item.scope),
          ),
        )
        .returning({ id: agentScopes.id });
      removed = gone.length;
    }
    await tx
      .update(accessReviewItems)
      .set({ decision, decidedBy: actorId, decidedAt })
      .where(eq(accessReviewItems.id, itemId));
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "access_review.decided",
      target: { type: "agent", id: item.agentId },
      details: {
        name: agent.name,
        reviewId: item.reviewId,
        itemId,
        connectionId: item.connectionId,
        scope: item.scope,
        decision,
        // Whether a grant was there to take off (one already gone is recorded as cut all the same).
        ...(decision === "cut" ? { removed: removed > 0 } : {}),
      },
    });
  });
  if (decision === "cut") forgetAgentScopes(orgId, item.agentId);
  return {
    id: item.id,
    agentId: item.agentId,
    agentName: agent.name,
    connectionId: item.connectionId,
    connectionLabel: null,
    connectionKind: null,
    connector: null,
    scope: item.scope,
    decision,
    decidedBy: actorId,
    decidedAt: decidedAt.toISOString(),
    canDecide: true,
    cuttable,
  };
}

/** Closes an open review once every item is decided (owners and administrators). */
export async function closeAccessReview(
  db: Database,
  actorId: string,
  orgId: string,
  reviewId: string,
): Promise<AccessReviewSummary> {
  await requireGovernanceAdmin(db, actorId, orgId);
  const review = await reviewRow(db, orgId, reviewId);
  if (review.status !== "open") throw new ConflictError("This review is closed", "aiGov.reviewClosed");
  const counts = (await countsOf(db, [reviewId])).get(reviewId) ?? { items: 0, decided: 0, cut: 0 };
  if (counts.decided < counts.items) {
    throw new ValidationError("Decide every grant before closing", "aiGov.reviewUndecided", {
      left: counts.items - counts.decided,
    });
  }
  const closedAt = new Date();
  const [row] = await db.transaction(async (tx) => {
    const done = await tx
      .update(accessReviews)
      .set({ status: "done", closedAt, closedBy: actorId })
      .where(and(eq(accessReviews.id, reviewId), eq(accessReviews.status, "open")))
      .returning();
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "access_review.closed",
      target: { type: "access_review", id: reviewId },
      details: { period: review.period, ...counts },
    });
    return done;
  });
  if (!row) throw new ConflictError("This review is closed", "aiGov.reviewClosed");
  return summaryOf(row, counts);
}
