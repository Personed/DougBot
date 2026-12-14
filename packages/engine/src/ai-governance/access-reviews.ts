/**
 * Access reviews (docs/adr/doug-0152-auditable-ai-governance.md, part 2): every so many months (quarterly unless the
 * workspace says otherwise, `organization_settings.access_review_every_months`) a review opens with one item per grant
 * an agent holds; a person keeps or cuts each one. Cut deletes exactly that grant, under the item's row lock, with
 * the permission deciding needs; every decision is an audit row with the person as actor.
 */

import { and, asc, type Database, desc, type Executor, eq, inArray, isNull, schema, sql } from "@talos/db";
import { isFullyDeniedBuiltinScope } from "../access";
import { ACCESS_COLUMNS, listsAgentTo, managesAgent } from "../audience";
import { recordAudit } from "../audit";
import { withAuditOperation } from "../audit-chain";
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
export const ACCESS_REVIEW_BATCH_MAX = 500;
export type AccessReviewStatus = schema.AccessReviewStatus;

const DENY_PREFIX = "deny:";
const TOOL_PREFIX = "tool:";
const isDenyScope = (scope: string) => scope.startsWith(DENY_PREFIX);
const itemKey = (agentId: string, connectionId: string | null, scope: string) =>
  `${agentId}|${connectionId ?? ""}|${scope}`;

interface EffectiveGrant {
  agentId: string;
  connectionId: string | null;
  scope: string;
}

/**
 * Active reviewable grants of live (non-deleted, non-archived) agents.
 * Excludes tool restrictions (`deny:*`), individual tool allows overridden by a denial, and built-in scopes whose
 * listed tools are all explicitly denied (so a right-hand agent with Vault turned off never shows phantom vault grants).
 */
async function effectiveReviewGrants(db: Executor, orgId: string, agentIds?: string[]): Promise<EffectiveGrant[]> {
  if (agentIds && agentIds.length === 0) return [];
  const raw = await db
    .select({ agentId: agentScopes.agentId, connectionId: agentScopes.connectionId, scope: agentScopes.scope })
    .from(agentScopes)
    .innerJoin(agents, and(eq(agents.orgId, agentScopes.orgId), eq(agents.id, agentScopes.agentId)))
    .where(
      and(
        eq(agentScopes.orgId, orgId),
        isNull(agents.deletedAt),
        isNull(agents.archivedAt),
        agentIds ? inArray(agentScopes.agentId, agentIds) : undefined,
      ),
    )
    .orderBy(asc(agentScopes.agentId), asc(agentScopes.createdAt));

  const byAgent = new Map<string, EffectiveGrant[]>();
  for (const row of raw) {
    const list = byAgent.get(row.agentId);
    if (list) list.push(row);
    else byAgent.set(row.agentId, [row]);
  }

  const out: EffectiveGrant[] = [];
  for (const rows of byAgent.values()) {
    const deniedBuiltins = new Set<string>();
    const deniedTools = new Set<string>();
    for (const r of rows) {
      if (!isDenyScope(r.scope)) continue;
      const toolName = r.scope.slice(DENY_PREFIX.length);
      deniedTools.add(`${r.connectionId ?? ""}|${toolName}`);
      if (r.connectionId === null) deniedBuiltins.add(toolName);
    }
    for (const r of rows) {
      if (isDenyScope(r.scope)) continue;
      if (r.scope.startsWith(TOOL_PREFIX)) {
        const toolName = r.scope.slice(TOOL_PREFIX.length);
        if (deniedTools.has(`${r.connectionId ?? ""}|${toolName}`)) continue;
      }
      if (r.connectionId === null && isFullyDeniedBuiltinScope(r.scope, deniedBuiltins)) continue;
      out.push(r);
    }
  }
  return out;
}

const isItemCuttable = (
  scope: string,
  connectionId: string | null,
  agent: { builtin?: string | null },
  own: ReadonlySet<string>,
  currentlyGranted: boolean,
) => !isDenyScope(scope) && (!currentlyGranted || (!isRightHand(agent) && !(connectionId && own.has(connectionId))));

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
  status: AccessReviewStatus;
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
  /** Live comparison against current effective grants: false when the permission was already revoked or fully denied. */
  currentlyGranted: boolean;
}

export interface AccessReviewDetail {
  review: AccessReviewSummary;
  items: AccessReviewItemView[];
}

export interface AccessReviewRefreshResult extends AccessReviewDetail {
  added: number;
  removed: number;
}

export interface AccessReviewBatchResult extends AccessReviewDetail {
  decided: number;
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
 * Opens a review with one item per effective grant of every live agent. `actorId` null: opened by the system on its
 * cadence. One open review at a time per workspace (refused with `aiGov.reviewOpen`).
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
    const grants = await effectiveReviewGrants(tx, orgId);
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
 * Opens the review each workspace is due: its cadence isn't 0, it has an agent with an effective grant, and no review
 * opened in the current period. For the workers' tick; returns how many opened.
 */
export async function openDueAccessReviews(deps: NotificationDeps, now = new Date()): Promise<number> {
  const { db } = deps;
  const orgs = await db
    .selectDistinct({ orgId: agentScopes.orgId })
    .from(agentScopes)
    .innerJoin(agents, and(eq(agents.orgId, agentScopes.orgId), eq(agents.id, agentScopes.agentId)))
    // A workspace closed for deletion, held or suspended is asked nothing (docs/adr/doug-0152-auditable-ai-governance.md).
    .innerJoin(schema.organizations, eq(schema.organizations.id, agentScopes.orgId))
    .where(
      and(isNull(agents.deletedAt), isNull(agents.archivedAt), openOrg, sql`${agentScopes.scope} not like 'deny:%'`),
    );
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
    if ((await effectiveReviewGrants(db, orgId)).length === 0) continue;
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

/** One review with the items of the agents the caller sees in the hub, enriched with live effective access. */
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
  const shownIds = [...shown.keys()];
  const [reach, own, currentGrants, counts] = await Promise.all([
    loadAgentReach(db, orgId, shownIds),
    mailConnectionIds(
      db,
      orgId,
      items.map((i) => i.connectionId),
    ),
    effectiveReviewGrants(db, orgId, shownIds),
    countsOf(db, [reviewId]),
  ]);
  const connection = new Map<string, AiConnectionGrant>();
  for (const r of reach.values()) for (const c of r.connections) connection.set(c.connectionId, c);
  const currentKeys = new Set(currentGrants.map((g) => itemKey(g.agentId, g.connectionId, g.scope)));
  return {
    review: summaryOf(review, counts.get(reviewId)),
    items: items.flatMap((i) => {
      const agent = shown.get(i.agentId);
      if (!agent) return [];
      const c = i.connectionId ? connection.get(i.connectionId) : undefined;
      const currentlyGranted = currentKeys.has(itemKey(i.agentId, i.connectionId, i.scope));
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
          cuttable: isItemCuttable(i.scope, i.connectionId, agent, own, currentlyGranted),
          currentlyGranted,
        },
      ];
    }),
  };
}

/**
 * Keeps or cuts one grant of an open review: who manages its agent. Cut deletes that one grant and no other
 * (a grant already gone is recorded as cut); tool restrictions (`deny:*`) are never cut; active right-hand grants
 * and mailboxes/databases are changed on the agent's page (`aiGov.cutElsewhere`), while already-revoked items can
 * always be acknowledged cleanly. One audit row per decision.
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
  if (decision === "cut" && isDenyScope(item.scope)) {
    throw new ValidationError("Restrictions cannot be cut in an access review", "aiGov.denyNotCuttable");
  }
  const [own, currentGrants, reach] = await Promise.all([
    mailConnectionIds(db, orgId, [item.connectionId]),
    effectiveReviewGrants(db, orgId, [item.agentId]),
    item.connectionId
      ? loadAgentReach(db, orgId, [item.agentId])
      : Promise.resolve<Awaited<ReturnType<typeof loadAgentReach>>>(new Map()),
  ]);
  const currentlyGranted = currentGrants.some(
    (g) => itemKey(g.agentId, g.connectionId, g.scope) === itemKey(item.agentId, item.connectionId, item.scope),
  );
  const cuttable = isItemCuttable(item.scope, item.connectionId, agent, own, currentlyGranted);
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
    // Never delete `deny:` restrictions or mailbox/database rows (mail/db grants are managed by their own APIs).
    if (decision === "cut" && !isDenyScope(item.scope) && !(item.connectionId && own.has(item.connectionId))) {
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
  const c = item.connectionId
    ? reach.get(item.agentId)?.connections.find((conn) => conn.connectionId === item.connectionId)
    : undefined;
  const stillGranted = decision === "cut" ? false : currentlyGranted;
  return {
    id: item.id,
    agentId: item.agentId,
    agentName: agent.name,
    connectionId: item.connectionId,
    connectionLabel: c?.label ?? null,
    connectionKind: c?.kind ?? null,
    connector: c?.connector ?? null,
    scope: item.scope,
    decision,
    decidedBy: actorId,
    decidedAt: decidedAt.toISOString(),
    canDecide: true,
    cuttable: isItemCuttable(item.scope, item.connectionId, agent, own, stillGranted),
    currentlyGranted: stillGranted,
  };
}

/**
 * Keeps or cuts several items of an open review in one atomic transaction (folded into one audit operation).
 * Every item must belong to the review, the caller must manage every referenced agent, and cuts refuse `deny:*`
 * restrictions as well as active grants managed on the agent's page.
 */
export async function decideAccessReviewItems(
  db: Database,
  actorId: string,
  orgId: string,
  reviewId: string,
  input: { itemIds: string[]; decision: "keep" | "cut" },
): Promise<AccessReviewBatchResult> {
  const membership = await requireGovernanceReader(db, actorId, orgId);
  const uniqueIds = [...new Set(input.itemIds)];
  if (uniqueIds.length === 0) throw new ValidationError("Select at least one item");
  if (uniqueIds.length > ACCESS_REVIEW_BATCH_MAX) {
    throw new ValidationError(`At most ${ACCESS_REVIEW_BATCH_MAX} items per batch`);
  }
  const review = await reviewRow(db, orgId, reviewId);
  if (review.status !== "open") throw new ConflictError("This review is closed", "aiGov.reviewClosed");
  const items = await db
    .select()
    .from(accessReviewItems)
    .where(
      and(
        eq(accessReviewItems.orgId, orgId),
        eq(accessReviewItems.reviewId, reviewId),
        inArray(accessReviewItems.id, uniqueIds),
      ),
    )
    .orderBy(asc(accessReviewItems.id));
  if (items.length !== uniqueIds.length) throw new NotFoundError("Review item not found");
  const agentIds = [...new Set(items.map((i) => i.agentId))];
  const agentRows = await db
    .select({ id: agents.id, name: agents.name, builtin: agents.builtin, ...ACCESS_COLUMNS })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), inArray(agents.id, agentIds)));
  const agentMap = new Map(agentRows.map((a) => [a.id, a]));
  for (const agentId of agentIds) {
    const agent = agentMap.get(agentId);
    if (!agent) throw new NotFoundError("Agent not found");
    if (!managesAgent(agent, actorId, membership)) {
      throw new ForbiddenError("Only who manages this agent decides its access", "aiGov.forbidden");
    }
  }
  const [own, currentGrants] = await Promise.all([
    mailConnectionIds(
      db,
      orgId,
      items.map((i) => i.connectionId),
    ),
    effectiveReviewGrants(db, orgId, agentIds),
  ]);
  const currentKeys = new Set(currentGrants.map((g) => itemKey(g.agentId, g.connectionId, g.scope)));
  if (input.decision === "cut") {
    for (const item of items) {
      if (isDenyScope(item.scope)) {
        throw new ValidationError("Restrictions cannot be cut in an access review", "aiGov.denyNotCuttable");
      }
      const agent = agentMap.get(item.agentId);
      const currentlyGranted = currentKeys.has(itemKey(item.agentId, item.connectionId, item.scope));
      if (!agent || !isItemCuttable(item.scope, item.connectionId, agent, own, currentlyGranted)) {
        throw new ValidationError("Change this one on the agent's page", "aiGov.cutElsewhere");
      }
    }
  }
  const decidedAt = new Date();
  await db.transaction(async (tx) => {
    const [lockedReview] = await tx
      .select({ id: accessReviews.id, status: accessReviews.status })
      .from(accessReviews)
      .where(and(eq(accessReviews.orgId, orgId), eq(accessReviews.id, reviewId)))
      .for("update");
    if (!lockedReview) throw new NotFoundError("Review not found");
    if (lockedReview.status !== "open") throw new ConflictError("This review is closed", "aiGov.reviewClosed");
    const lockedItems = await tx
      .select()
      .from(accessReviewItems)
      .where(
        and(
          eq(accessReviewItems.orgId, orgId),
          eq(accessReviewItems.reviewId, reviewId),
          inArray(accessReviewItems.id, uniqueIds),
        ),
      )
      .orderBy(asc(accessReviewItems.id))
      .for("update");
    if (lockedItems.length !== uniqueIds.length) throw new NotFoundError("Review item not found");
    await withAuditOperation(
      tx,
      {
        orgId,
        kind: "bulk_change",
        summary: `Access review ${review.period}: ${input.decision} ${lockedItems.length} grants`,
        actor: { type: "person", id: actorId },
      },
      async () => {
        for (const item of lockedItems) {
          const agent = agentMap.get(item.agentId);
          let removed = 0;
          if (
            input.decision === "cut" &&
            !isDenyScope(item.scope) &&
            !(item.connectionId && own.has(item.connectionId))
          ) {
            const gone = await tx
              .delete(agentScopes)
              .where(
                and(
                  eq(agentScopes.orgId, orgId),
                  eq(agentScopes.agentId, item.agentId),
                  item.connectionId
                    ? eq(agentScopes.connectionId, item.connectionId)
                    : isNull(agentScopes.connectionId),
                  eq(agentScopes.scope, item.scope),
                ),
              )
              .returning({ id: agentScopes.id });
            removed = gone.length;
          }
          await tx
            .update(accessReviewItems)
            .set({ decision: input.decision, decidedBy: actorId, decidedAt })
            .where(eq(accessReviewItems.id, item.id));
          await recordAudit(tx, {
            orgId,
            actor: { type: "person", id: actorId },
            action: "access_review.decided",
            target: { type: "agent", id: item.agentId },
            details: {
              name: agent?.name ?? "",
              reviewId,
              itemId: item.id,
              connectionId: item.connectionId,
              scope: item.scope,
              decision: input.decision,
              ...(input.decision === "cut" ? { removed: removed > 0 } : {}),
            },
          });
        }
      },
    );
  });
  if (input.decision === "cut") {
    for (const agentId of agentIds) forgetAgentScopes(orgId, agentId);
  }
  const detail = await getAccessReview(db, actorId, orgId, reviewId);
  return { ...detail, decided: uniqueIds.length };
}

/**
 * Re-syncs an open review against current effective `agent_scopes` (owners and administrators):
 * removes legacy `deny:*` rows and undecided items whose grant was already revoked or fully denied,
 * preserves already-decided items as audit history, and adds newly granted scopes as fresh undecided items.
 */
export async function refreshAccessReview(
  db: Database,
  actorId: string,
  orgId: string,
  reviewId: string,
): Promise<AccessReviewRefreshResult> {
  await requireGovernanceAdmin(db, actorId, orgId);
  const diff = await db.transaction(async (tx) => {
    const [review] = await tx
      .select()
      .from(accessReviews)
      .where(and(eq(accessReviews.orgId, orgId), eq(accessReviews.id, reviewId)))
      .for("update");
    if (!review) throw new NotFoundError("Review not found");
    if (review.status !== "open") throw new ConflictError("This review is closed", "aiGov.reviewClosed");
    const existing = await tx
      .select()
      .from(accessReviewItems)
      .where(eq(accessReviewItems.reviewId, reviewId))
      .orderBy(asc(accessReviewItems.id));
    const currentGrants = await effectiveReviewGrants(tx, orgId);
    const currentKeys = new Set(currentGrants.map((g) => itemKey(g.agentId, g.connectionId, g.scope)));

    const denyIds: string[] = [];
    const revokedIds: string[] = [];
    for (const item of existing) {
      if (isDenyScope(item.scope)) {
        denyIds.push(item.id);
      } else if (item.decision === null && !currentKeys.has(itemKey(item.agentId, item.connectionId, item.scope))) {
        revokedIds.push(item.id);
      }
    }
    const removeIds = [...denyIds, ...revokedIds];
    const removeSet = new Set(removeIds);
    const keptKeys = new Set(
      existing.filter((i) => !removeSet.has(i.id)).map((i) => itemKey(i.agentId, i.connectionId, i.scope)),
    );
    const toAdd = currentGrants.filter((g) => !keptKeys.has(itemKey(g.agentId, g.connectionId, g.scope)));

    if (removeIds.length > 0) {
      await tx.delete(accessReviewItems).where(inArray(accessReviewItems.id, removeIds));
    }
    if (toAdd.length > 0) {
      await tx.insert(accessReviewItems).values(toAdd.map((g) => ({ ...g, reviewId, orgId })));
    }
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "access_review.refreshed",
      target: { type: "access_review", id: reviewId },
      details: {
        period: review.period,
        added: toAdd.length,
        removed: removeIds.length,
        removedDeny: denyIds.length,
        removedRevoked: revokedIds.length,
      },
    });
    return { added: toAdd.length, removed: removeIds.length };
  });
  const detail = await getAccessReview(db, actorId, orgId, reviewId);
  return { ...detail, ...diff };
}

/** Cancels/discards an open review so a fresh one can be opened afterward (owners and administrators). */
export async function cancelAccessReview(
  db: Database,
  actorId: string,
  orgId: string,
  reviewId: string,
): Promise<AccessReviewSummary> {
  await requireGovernanceAdmin(db, actorId, orgId);
  const review = await reviewRow(db, orgId, reviewId);
  if (review.status !== "open") throw new ConflictError("This review is closed", "aiGov.reviewClosed");
  const counts = (await countsOf(db, [reviewId])).get(reviewId) ?? { items: 0, decided: 0, cut: 0 };
  const closedAt = new Date();
  const [row] = await db.transaction(async (tx) => {
    const cancelled = await tx
      .update(accessReviews)
      .set({ status: "cancelled", closedAt, closedBy: actorId })
      .where(and(eq(accessReviews.id, reviewId), eq(accessReviews.status, "open")))
      .returning();
    await recordAudit(tx, {
      orgId,
      actor: { type: "person", id: actorId },
      action: "access_review.cancelled",
      target: { type: "access_review", id: reviewId },
      details: { period: review.period, ...counts },
    });
    return cancelled;
  });
  if (!row) throw new ConflictError("This review is closed", "aiGov.reviewClosed");
  return summaryOf(row, counts);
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
