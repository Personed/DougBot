import type { ApprovalsLevel } from "../api/types";

/*
 * AI governance's views as the server sends them (docs/adr/doug-0152-auditable-ai-governance.md, part 2; the
 * server's `packages/engine/src/ai-governance/`, routes `apps/server/src/routes/app/ai-governance.ts`).
 */

export type AiDataClass =
  | "email"
  | "files"
  | "calendar"
  | "finance"
  | "customer_data"
  | "code"
  | "web"
  | "messaging"
  | "analytics"
  | "tasks"
  | "credentials"
  | "database"
  | "other";
export type AiRiskTier = "low" | "medium" | "high";
export type AiRiskTierShown = AiRiskTier | "unassessed";
export type AiBrain = "api" | "computer" | "plan";
export type AiCredentialSource = "own_key" | "platform" | "plan" | "computer_sign_in";
export type AiConnectionKind = "connector" | "mail" | "database";

export type AiConnectionGrant = {
  connectionId: string;
  kind: AiConnectionKind;
  connector: string | null;
  label: string;
  scopes: string[];
  classes: AiDataClass[];
  revoked: boolean;
};

export type AiAssessmentSummary = {
  id: string;
  riskTier: AiRiskTier;
  reviewEveryDays: number;
  assessedAt: string;
  assessedBy: string;
  reviewDueAt: string;
  overdue: boolean;
  /** Its grants reach more than when it was assessed. */
  reachGrew: boolean;
};

export type AiSystemSummary = {
  agentId: string;
  name: string;
  handle: string;
  role: string;
  model: string | null;
  provider: string | null;
  brain: AiBrain;
  brainKind: string;
  credentialSource: AiCredentialSource;
  credentialLabel: string | null;
  connections: AiConnectionGrant[];
  builtinScopes: string[];
  /** What its grants reach, never what it read. */
  dataClasses: AiDataClass[];
  owner: { userId: string; name: string } | null;
  approvals: { level: ApprovalsLevel; own: boolean; neverAskReason: string | null };
  riskTier: AiRiskTierShown;
  assessment: AiAssessmentSummary | null;
  lastReviewAt: string | null;
  reach: { hash: string; classes: AiDataClass[]; connections: string[] };
};

export type AiHistoryEntry = {
  id: string;
  at: string;
  action: string;
  actorType: string;
  actorId: string | null;
  actorName: string | null;
  details: Record<string, unknown>;
};

export type AiSystemCard = AiSystemSummary & { history: AiHistoryEntry[] };

export type AiImpactQuestionnaire = {
  questions: { id: string; weight: number }[];
  reviewEveryDays: Record<AiRiskTier, number>;
  reviewDaysMin: number;
  reviewDaysMax: number;
};

export type AiImpactAssessment = {
  id: string;
  agentId: string;
  answers: Record<string, boolean>;
  riskTier: AiRiskTier;
  score: number;
  reviewEveryDays: number;
  assessedBy: string;
  assessedAt: string;
};

export type AccessReviewStatus = "open" | "done" | "cancelled";

export type AccessReviewSummary = {
  id: string;
  period: string;
  status: AccessReviewStatus;
  openedAt: string;
  /** Null: opened by the system on its cadence. */
  openedBy: string | null;
  closedAt: string | null;
  closedBy: string | null;
  items: number;
  decided: number;
  cut: number;
};

export type AccessReviewDecision = "keep" | "cut";

export type AccessReviewItem = {
  id: string;
  agentId: string;
  agentName: string;
  connectionId: string | null;
  connectionLabel: string | null;
  connectionKind: AiConnectionKind | null;
  connector: string | null;
  scope: string;
  decision: AccessReviewDecision | null;
  decidedBy: string | null;
  decidedAt: string | null;
  canDecide: boolean;
  /** False: changed on the agent's page (the right hand, mailboxes, databases) or a restriction row. */
  cuttable: boolean;
  /** Live comparison against current effective grants: false when the permission was already revoked. */
  currentlyGranted: boolean;
};

export type AccessReviewDetail = { review: AccessReviewSummary; items: AccessReviewItem[] };
export type AccessReviewRefreshResult = AccessReviewDetail & { added: number; removed: number };
export type AccessReviewBatchResult = AccessReviewDetail & { decided: number };

export type AiHumanOversight = {
  months: string[];
  agents: { agentId: string; name: string; handle: string }[];
  rows: { agentId: string; month: string; sensitive: number; decidedByPerson: number; share: number | null }[];
  neverAsk: { agentId: string; name: string; handle: string; reason: string | null; exception: boolean }[];
};

export type AiProviderDataFlows = {
  months: string[];
  flows: { month: string; provider: string; calls: number; agentIds: string[]; reachableClasses: AiDataClass[] }[];
};

export type AiIncidentSeverity = "low" | "medium" | "high" | "critical";
export type AiIncidentStatus = "open" | "mitigated" | "closed";
export type AiIncidentLink = { auditId: string | null; operationId: string | null };

export type OperationalIncidentKind = "failed" | "stalled" | "could_not_start" | "routine_failed";
export type OperationalIncidentStatus = "reported" | "retried" | "escalated" | "muted" | "resolved";

export type OperationalIncident = {
  id: string;
  agentId: string;
  agentName: string | null;
  kind: OperationalIncidentKind;
  errorCode: string | null;
  summary: string;
  status: OperationalIncidentStatus;
  retryCount: number;
  createdAt: string;
  resolvedAt: string | null;
};

export type OperationalIncidentsSummary = {
  recentTotal: number;
  openCount: number;
  windowDays: number;
};

export type AiIncidentsResponse = {
  incidents: AiIncident[];
  /** Optional for compatibility with older servers that only return formal AI incidents. */
  operationalIncidents?: OperationalIncident[];
  operationalSummary?: OperationalIncidentsSummary;
};

export type AiIncident = {
  id: string;
  title: string;
  severity: AiIncidentSeverity;
  status: AiIncidentStatus;
  cause: string;
  fix: string;
  prevention: string;
  /** Filed by the server itself (a known incident), never by a person. */
  system: boolean;
  openedBy: string | null;
  openedAt: string;
  closedBy: string | null;
  closedAt: string | null;
  updatedAt: string;
  links: AiIncidentLink[];
};

export type AiIncidentInput = {
  title?: string;
  severity?: AiIncidentSeverity;
  status?: AiIncidentStatus;
  cause?: string;
  fix?: string;
  prevention?: string;
  /** Added to the incident's links. */
  links?: AiIncidentLink[];
};

/** `ApiClient.aiGovernance`: optional, so a client built before it has none. */
export interface AiGovernanceApi {
  inventory(orgId: string): Promise<{ systems: AiSystemSummary[] }>;
  system(orgId: string, agentId: string): Promise<AiSystemCard>;
  questionnaire(orgId: string): Promise<AiImpactQuestionnaire>;
  assessments(orgId: string, agentId: string): Promise<{ assessments: AiImpactAssessment[] }>;
  assess(
    orgId: string,
    agentId: string,
    input: { answers: Record<string, boolean>; reviewEveryDays?: number | null },
  ): Promise<AiImpactAssessment>;
  oversight(orgId: string, months?: number): Promise<AiHumanOversight>;
  dataFlows(orgId: string, months?: number): Promise<AiProviderDataFlows>;
  reviews(orgId: string): Promise<{ reviews: AccessReviewSummary[]; everyMonths: number }>;
  openReview(orgId: string): Promise<AccessReviewSummary>;
  review(orgId: string, reviewId: string): Promise<AccessReviewDetail>;
  refreshReview(orgId: string, reviewId: string): Promise<AccessReviewRefreshResult>;
  cancelReview(orgId: string, reviewId: string): Promise<AccessReviewSummary>;
  closeReview(orgId: string, reviewId: string): Promise<AccessReviewSummary>;
  decide(orgId: string, itemId: string, decision: AccessReviewDecision): Promise<AccessReviewItem>;
  decideBatch(
    orgId: string,
    reviewId: string,
    input: { itemIds: string[]; decision: AccessReviewDecision },
  ): Promise<AccessReviewBatchResult>;
  setCadence(orgId: string, everyMonths: number): Promise<{ everyMonths: number }>;
  incidents(orgId: string): Promise<AiIncidentsResponse>;
  fileIncident(
    orgId: string,
    input: AiIncidentInput & { title: string; severity: AiIncidentSeverity },
  ): Promise<AiIncident>;
  updateIncident(orgId: string, incidentId: string, input: AiIncidentInput): Promise<AiIncident>;
}
