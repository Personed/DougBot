import { and, asc, type Database, eq, gte, inArray, isNotNull, lt, ne, or, schema, sql } from "@talos/db";
import { auditChannelsShown, auditCsv, auditRowsShown, collectAudit } from "../agent-audit";
import type {
  AccessReviewItemView,
  AccessReviewSummary,
  AiIncidentView,
  AiSystemSummary,
  HumanOversight,
  ImpactAssessmentView,
  ProviderDataFlow,
} from "../ai-governance";
import type { AuditIntegrity } from "../audit-chain";
import { GUARDRAIL_AUDIT_ACTIONS } from "../guardrails";
import { requirePermission } from "../organizations";

/*
 * Where the evidence pack reads from (docs/adr/doug-0152-auditable-ai-governance.md, part 3). Every method returns
 * plain JSON-able data, so the pack is built and tested against fakes. What another part of the ADR provides (the
 * chain's proof and the signing key of part 1; inventory, assessments, reviews, oversight, data flows and incidents
 * of part 2) is plugged in through `createEvidenceSources`'s `overrides` (`governanceEvidenceSources` in
 * `governance.ts`); a stand-in left in `NOT_AVAILABLE` makes the pack say so in its own words, never an empty file.
 */

/** A period, `from` inclusive and `to` exclusive. */
export interface EvidenceRange {
  from: Date;
  to: Date;
}

/** What a source answers when this server has no such record. */
export interface Unavailable {
  available: false;
  /** A word or short sentence for the README; none when it simply isn't part of this server yet. */
  reason?: string;
}

/** `verifyAuditChain`'s answer (part 1), checked with this server's checkpoint key. */
export type EvidenceIntegrity = { available: true } & AuditIntegrity;

/** One agent's summary in the AI inventory (part 2, `aiInventory`). */
export type EvidenceAiSystem = AiSystemSummary;
export interface AiInventory {
  available: true;
  agents: EvidenceAiSystem[];
}

/** An agent's impact assessment made in the period (part 2), with when its review falls due. */
export type ImpactAssessment = ImpactAssessmentView & { reviewDueAt: string };
export interface ImpactAssessments {
  available: true;
  assessments: ImpactAssessment[];
}

/** An access review open during the period and each of its decisions (part 2). */
export interface AccessReview {
  review: AccessReviewSummary;
  items: Omit<AccessReviewItemView, "canDecide" | "cuttable" | "currentlyGranted">[];
}
export interface AccessReviews {
  available: true;
  reviews: AccessReview[];
}

/** Human oversight measured (part 2), the months of the period: sensitive actions a person decided, and exceptions. */
export type Oversight = { available: true } & HumanOversight;

/** Which provider served which agents each month of the period, and the data classes they can reach (part 2). */
export interface ProviderDataFlows {
  available: true;
  /** What the classes mean: reachable by the agents that used the provider, never a reading of what was sent. */
  note: string;
  months: string[];
  flows: ProviderDataFlow[];
}

/** The incident register (part 2), whole: it is short, and an incident filed later can be about the period. */
export interface AiIncidents {
  available: true;
  incidents: AiIncidentView[];
}

/** A row of the trail kept as a change's history (guardrails, approval rules). */
export interface HistoryRow {
  id: string;
  at: string;
  action: string;
  actor: { type: string; id: string | null };
  target: { type: string; id: string | null };
  details: Record<string, unknown>;
}

/** An approval that was decided (or ran out) in the period. */
export interface ApprovalDecision {
  id: string;
  askedAt: string;
  decidedAt: string | null;
  status: string;
  agentId: string;
  agentName: string | null;
  tool: string;
  title: string;
  decidedByUserId: string | null;
  decidedByName: string | null;
  reason: string | null;
  /** `routine` or `unattended` when nobody was behind the run that asked; null when a person was. */
  origin: string | null;
  executedAt: string | null;
}

/** The trail as the export's CSV, as the reader is shown it. */
export interface AuditTrailFile {
  csv: string;
  rows: number;
  truncated: boolean;
}

/** A signature over the pack's manifest (part 1's checkpoint key, Ed25519). Nulls: unsigned. */
export interface EvidenceSignature {
  algorithm: "ed25519" | null;
  /** Base64. */
  signature: string | null;
  keyId: string | null;
  /** The public key as PEM (SPKI), to verify with. */
  publicKey: string | null;
}

export interface EvidenceSources {
  integrity(orgId: string): Promise<EvidenceIntegrity | Unavailable>;
  inventory(orgId: string): Promise<AiInventory | Unavailable>;
  impactAssessments(orgId: string, range: EvidenceRange): Promise<ImpactAssessments | Unavailable>;
  accessReviews(orgId: string, range: EvidenceRange): Promise<AccessReviews | Unavailable>;
  oversight(orgId: string, range: EvidenceRange): Promise<Oversight | Unavailable>;
  providerDataFlows(orgId: string, range: EvidenceRange): Promise<ProviderDataFlows | Unavailable>;
  incidents(orgId: string, range: EvidenceRange): Promise<AiIncidents | Unavailable>;
  guardrailHistory(orgId: string, range: EvidenceRange): Promise<HistoryRow[]>;
  approvalRulesHistory(orgId: string, range: EvidenceRange): Promise<HistoryRow[]>;
  approvals(orgId: string, range: EvidenceRange): Promise<ApprovalDecision[]>;
  auditTrail(orgId: string, range: EvidenceRange): Promise<AuditTrailFile>;
  sign(bytes: Uint8Array): Promise<EvidenceSignature>;
}

/** The sources another part of the ADR provides; each one this server lacks says so. */
export type PluggableSource =
  | "integrity"
  | "inventory"
  | "impactAssessments"
  | "accessReviews"
  | "oversight"
  | "providerDataFlows"
  | "incidents";

const unavailable = async (): Promise<Unavailable> => ({ available: false });

/** The stand-ins until a part plugs its function in: one shared function each, so `availableSources` can tell. */
export const NOT_AVAILABLE: Readonly<Record<PluggableSource, () => Promise<Unavailable>>> = {
  integrity: unavailable,
  inventory: unavailable,
  impactAssessments: unavailable,
  accessReviews: unavailable,
  oversight: unavailable,
  providerDataFlows: unavailable,
  incidents: unavailable,
};

/** Unsigned, until the checkpoint key of part 1 signs. */
export const UNSIGNED: EvidenceSignature = { algorithm: null, signature: null, keyId: null, publicKey: null };

/** Which pluggable sources this server has (not a stand-in). */
export function availableSources(sources: EvidenceSources): Record<PluggableSource, boolean> {
  const keys = Object.keys(NOT_AVAILABLE) as PluggableSource[];
  return Object.fromEntries(keys.map((k) => [k, sources[k] !== NOT_AVAILABLE[k]])) as Record<PluggableSource, boolean>;
}

/** Guardrail configuration changes (doug-0136): the policies and the brakes, not the detections. */
export const GUARDRAIL_HISTORY_ACTIONS: readonly string[] = [
  GUARDRAIL_AUDIT_ACTIONS.policiesUpdated,
  GUARDRAIL_AUDIT_ACTIONS.pauseChanged,
  GUARDRAIL_AUDIT_ACTIONS.agentPauseChanged,
];

/**
 * What changes when an agent asks (ADR 0173): the workspace's level, a rule removed, an action a routine may take
 * on its own, repositories merged without asking. A rule made ("Aprovar sempre") is an approval with `always`, and an
 * agent's own level is an `agent.updated` naming `approvalsLevel`: both are picked by their details.
 */
export const APPROVAL_RULE_ACTIONS: readonly string[] = [
  "organization.approvals_level",
  "agent.approval_rule_removed",
  "routine.own_actions_added",
  "agent.merge_repositories_changed",
];

/** The most trail rows a pack carries; a longer period says it was cut and asks for a shorter one. */
export const EVIDENCE_TRAIL_MAX = 20_000;
/** The most rows of a history or of the approvals a pack carries. */
export const EVIDENCE_LIST_MAX = 20_000;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/**
 * The sources this server reads today, for one reader (`actorId`, who needs `view_audit`): guardrail and approval
 * rule history from the trail, the approvals decided, the trail itself. `overrides` plugs in what other parts
 * provide.
 */
export function createEvidenceSources(
  db: Database,
  ctx: { actorId: string },
  overrides: Partial<EvidenceSources> = {},
): EvidenceSources {
  const { auditLog, approvals, agents, users, connectorConnections } = schema;
  const inRange = (column: typeof auditLog.createdAt, range: EvidenceRange) =>
    and(gte(column, range.from), lt(column, range.to));
  const history = async (orgId: string, range: EvidenceRange, where: ReturnType<typeof or>) => {
    const membership = await requirePermission(db, ctx.actorId, orgId, "view_audit");
    const rows = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.orgId, orgId), inRange(auditLog.createdAt, range), where))
      .orderBy(asc(auditLog.id))
      .limit(EVIDENCE_LIST_MAX);
    // Shaped as the audit reader shows them to this reader: one set of rules for every way out of the trail.
    const shown = await auditRowsShown(db, membership, ctx.actorId, orgId, rows);
    return shown.map(
      (r): HistoryRow => ({
        id: r.id,
        at: r.at,
        action: r.action,
        actor: { type: r.actor.type, id: r.actor.id },
        target: r.target,
        details: r.details,
      }),
    );
  };

  return {
    ...NOT_AVAILABLE,
    guardrailHistory: (orgId, range) => history(orgId, range, inArray(auditLog.action, [...GUARDRAIL_HISTORY_ACTIONS])),
    approvalRulesHistory: (orgId, range) =>
      history(
        orgId,
        range,
        or(
          inArray(auditLog.action, [...APPROVAL_RULE_ACTIONS]),
          and(eq(auditLog.action, "approval.approved"), sql`${auditLog.details} ? 'always'`),
          and(eq(auditLog.action, "agent.updated"), sql`${auditLog.details}->'changed' ? 'approvalsLevel'`),
        ),
      ),
    approvals: async (orgId, range) => {
      const membership = await requirePermission(db, ctx.actorId, orgId, "view_audit");
      const rows = await db
        .select({
          a: approvals,
          agentName: agents.name,
          deciderName: users.name,
          connectionOwner: connectorConnections.ownerUserId,
        })
        .from(approvals)
        .leftJoin(agents, eq(agents.id, approvals.agentId))
        .leftJoin(users, eq(users.id, approvals.decidedByUserId))
        .leftJoin(connectorConnections, eq(connectorConnections.id, approvals.connectionId))
        .where(
          and(
            eq(approvals.orgId, orgId),
            ne(approvals.status, "pending"),
            or(
              and(
                isNotNull(approvals.decidedAt),
                gte(approvals.decidedAt, range.from),
                lt(approvals.decidedAt, range.to),
              ),
              and(
                sql`${approvals.decidedAt} is null`,
                gte(approvals.createdAt, range.from),
                lt(approvals.createdAt, range.to),
              ),
            ),
          ),
        )
        .orderBy(asc(approvals.createdAt))
        .limit(EVIDENCE_LIST_MAX);
      // Where the reader isn't shown a conversation's words in the trail, its approvals' words stay there too.
      const seen = await auditChannelsShown(
        db,
        membership,
        orgId,
        ctx.actorId,
        rows.map((r) => r.a.channelId),
      );
      return rows.map(({ a, agentName, deciderName, connectionOwner }) => {
        // Someone else's own connection keeps its words to itself, as in the audit reader (`othersOwn` keeps
        // neither title nor reason): the tool stands for them.
        const kept = (connectionOwner && connectionOwner !== ctx.actorId) || (seen && !seen.has(a.channelId));
        return {
          id: a.id,
          askedAt: a.createdAt.toISOString(),
          decidedAt: iso(a.decidedAt),
          status: a.status,
          agentId: a.agentId,
          agentName,
          tool: a.tool,
          title: kept ? a.tool : a.title,
          decidedByUserId: a.decidedByUserId,
          decidedByName: deciderName,
          reason: kept ? null : a.reason,
          origin: typeof a.origin?.kind === "string" ? a.origin.kind : null,
          executedAt: iso(a.executedAt),
        };
      });
    },
    auditTrail: async (orgId, range) => {
      const { rows, truncated } = await collectAudit(
        db,
        ctx.actorId,
        orgId,
        // `to` is exclusive here; the reader's is inclusive, so a millisecond back.
        { from: range.from.toISOString(), to: new Date(range.to.getTime() - 1).toISOString() },
        EVIDENCE_TRAIL_MAX,
      );
      return { csv: auditCsv(rows), rows: rows.length, truncated };
    },
    sign: async () => UNSIGNED,
    ...overrides,
  };
}
