import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiClient } from "../api/client";
import { useApi } from "../api/context";
import { ApiError } from "../api/http";
import { keys } from "../api/keys";
import type { AuditRow } from "../api/types";
import type {
  AccessReviewDecision,
  AccessReviewDetail,
  AccessReviewSummary,
  AiHistoryEntry,
  AiIncidentInput,
  AiIncidentSeverity,
  AiRiskTierShown,
  AiSystemSummary,
  OperationalIncidentStatus,
} from "./ai-governance-types";

export type * from "./ai-governance-types";

/*
 * Settings › Governance's Inventário, Revisões and Incidentes (docs/adr/doug-0152-auditable-ai-governance.md, part 2):
 * the queries both apps share and the few rules that pick what shows. The server decides and checks every change.
 */

export const aiGovKeys = {
  all: (orgId: string) => ["org", orgId, "ai-governance"] as const,
  inventory: (orgId: string) => ["org", orgId, "ai-governance", "inventory"] as const,
  system: (orgId: string, agentId: string) => ["org", orgId, "ai-governance", "system", agentId] as const,
  questionnaire: (orgId: string) => ["org", orgId, "ai-governance", "questionnaire"] as const,
  assessments: (orgId: string, agentId: string) => ["org", orgId, "ai-governance", "assessments", agentId] as const,
  oversight: (orgId: string, months: number) => ["org", orgId, "ai-governance", "oversight", months] as const,
  dataFlows: (orgId: string, months: number) => ["org", orgId, "ai-governance", "data-flows", months] as const,
  reviews: (orgId: string) => ["org", orgId, "ai-governance", "reviews"] as const,
  review: (orgId: string, reviewId: string) => ["org", orgId, "ai-governance", "reviews", reviewId] as const,
  incidents: (orgId: string) => ["org", orgId, "ai-governance", "incidents"] as const,
};

/** The cadences a workspace may pick for its access reviews, in months; 0 opens none on its own. */
export const ACCESS_REVIEW_CADENCES = [0, 1, 3, 6, 12] as const;
export const INCIDENT_SEVERITIES = [
  "low",
  "medium",
  "high",
  "critical",
] as const satisfies readonly AiIncidentSeverity[];
export const INCIDENT_STATUSES = ["open", "mitigated", "closed"] as const;
/** How many months the oversight and data views read by default. */
export const AI_GOV_MONTHS = 6;

const TIER_RANK: Record<AiRiskTierShown, number> = { high: 0, unassessed: 1, medium: 2, low: 3 };

/** The inventory in the order a reviewer reads it: high risk, then never assessed, then overdue first, then by name. */
export function sortedSystems(systems: readonly AiSystemSummary[]): AiSystemSummary[] {
  return [...systems].sort(
    (a, b) =>
      TIER_RANK[a.riskTier] - TIER_RANK[b.riskTier] ||
      Number(!!b.assessment?.overdue) - Number(!!a.assessment?.overdue) ||
      a.name.localeCompare(b.name),
  );
}

/** Whether an agent's assessment wants attention: none yet, overdue, or its reach grew since. */
export const needsAssessment = (s: Pick<AiSystemSummary, "assessment">): boolean =>
  !s.assessment || s.assessment.overdue || s.assessment.reachGrew;

/** A share 0..1 as a whole percent, or null when there was nothing to decide. */
export const sharePercent = (share: number | null): number | null => (share === null ? null : Math.round(share * 100));

/** Groups an operational incident's status into the three states shown in Governance › Incidents and counted in Data Foundation. */
export function operationalStatusGroup(status: OperationalIncidentStatus): "open" | "resolved" | "muted" {
  if (status === "resolved") return "resolved";
  if (status === "muted") return "muted";
  return "open";
}

/** What is left to decide in a review. */
export const reviewLeft = (r: Pick<AccessReviewSummary, "items" | "decided">): number =>
  Math.max(0, r.items - r.decided);

export type AccessScopeLevel = "read" | "write" | "admin" | "tool";

export interface ScopePresentation {
  /** Key under `aiGov.reviews.scopes` when this is a known built-in or standard scope; null for connector-specific scopes. */
  scopeKey: string | null;
  /** Tool name when `scope` is `tool:<name>`. */
  toolName: string | null;
  /** Access level badge: read | write | admin | tool. */
  level: AccessScopeLevel;
}

const KNOWN_SCOPES: Readonly<Record<string, { scopeKey: string; level: AccessScopeLevel }>> = {
  "*": { scopeKey: "all", level: "admin" },
  "connector:*": { scopeKey: "connector_all", level: "write" },
  "context:read": { scopeKey: "context_read", level: "read" },
  "memory:write": { scopeKey: "memory_write", level: "write" },
  "drive:read": { scopeKey: "drive_read", level: "read" },
  "drive:write": { scopeKey: "drive_write", level: "write" },
  "issues:read": { scopeKey: "issues_read", level: "read" },
  "issues:write": { scopeKey: "issues_write", level: "write" },
  "tasks:read": { scopeKey: "issues_read", level: "read" },
  "tasks:write": { scopeKey: "issues_write", level: "write" },
  "calendar:read": { scopeKey: "calendar_read", level: "read" },
  "calendar:write": { scopeKey: "calendar_write", level: "write" },
  "skills:read": { scopeKey: "skills_read", level: "read" },
  "wiki:read": { scopeKey: "wiki_read", level: "read" },
  "wiki:write": { scopeKey: "wiki_write", level: "write" },
  "schedule:write": { scopeKey: "schedule_write", level: "write" },
  "sandbox:run": { scopeKey: "sandbox_run", level: "admin" },
  "browser:use": { scopeKey: "browser_use", level: "tool" },
  "desktop:use": { scopeKey: "desktop_use", level: "admin" },
  "setup:write": { scopeKey: "setup_write", level: "admin" },
  "vault:read": { scopeKey: "vault_read", level: "read" },
  "vault:write": { scopeKey: "vault_write", level: "write" },
  "mail:read": { scopeKey: "mail_read", level: "read" },
  "mail:send": { scopeKey: "mail_write", level: "write" },
  "mail:write": { scopeKey: "mail_write", level: "write" },
  "database:read": { scopeKey: "database_read", level: "read" },
  "database:write": { scopeKey: "database_write", level: "write" },
};

/** Maps a raw scope string to its human-readable i18n key (if known) and access-level badge. */
export function describeReviewScope(scope: string): ScopePresentation {
  const known = KNOWN_SCOPES[scope];
  if (known) return { scopeKey: known.scopeKey, toolName: null, level: known.level };
  if (scope.startsWith("tool:")) return { scopeKey: null, toolName: scope.slice(5), level: "tool" };
  if (/[.:](admin|manage|delete)$/.test(scope)) return { scopeKey: null, toolName: null, level: "admin" };
  if (/[.:]read$/.test(scope)) return { scopeKey: null, toolName: null, level: "read" };
  if (/[.:](write|send|create|update|edit|post|publish)$/.test(scope)) {
    return { scopeKey: null, toolName: null, level: "write" };
  }
  return { scopeKey: null, toolName: null, level: "tool" };
}

const gov = (api: ApiClient) => {
  if (!api.aiGovernance) throw new ApiError(404, "aiGov.off", "This server has no AI governance");
  return api.aiGovernance;
};

export const useAiInventory = (orgId: string, enabled = true) => {
  const api = useApi();
  return useQuery({ queryKey: aiGovKeys.inventory(orgId), queryFn: () => gov(api).inventory(orgId), enabled });
};

export const useAiSystem = (orgId: string, agentId: string | null) => {
  const api = useApi();
  return useQuery({
    queryKey: aiGovKeys.system(orgId, agentId ?? ""),
    queryFn: () => gov(api).system(orgId, agentId ?? ""),
    enabled: !!agentId,
  });
};

export const useAiQuestionnaire = (orgId: string, enabled = true) => {
  const api = useApi();
  return useQuery({
    queryKey: aiGovKeys.questionnaire(orgId),
    queryFn: () => gov(api).questionnaire(orgId),
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
  });
};

export const useAssessAgent = (orgId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { agentId: string; answers: Record<string, boolean>; reviewEveryDays?: number | null }) =>
      gov(api).assess(orgId, input.agentId, { answers: input.answers, reviewEveryDays: input.reviewEveryDays }),
    onSettled: () => qc.invalidateQueries({ queryKey: aiGovKeys.all(orgId) }),
  });
};

export const useAiOversight = (orgId: string, months = AI_GOV_MONTHS, enabled = true) => {
  const api = useApi();
  return useQuery({
    queryKey: aiGovKeys.oversight(orgId, months),
    queryFn: () => gov(api).oversight(orgId, months),
    enabled,
  });
};

export const useAiDataFlows = (orgId: string, months = AI_GOV_MONTHS, enabled = true) => {
  const api = useApi();
  return useQuery({
    queryKey: aiGovKeys.dataFlows(orgId, months),
    queryFn: () => gov(api).dataFlows(orgId, months),
    enabled,
  });
};

export const useAccessReviews = (orgId: string, enabled = true) => {
  const api = useApi();
  return useQuery({ queryKey: aiGovKeys.reviews(orgId), queryFn: () => gov(api).reviews(orgId), enabled });
};

export const useAccessReview = (orgId: string, reviewId: string | null) => {
  const api = useApi();
  return useQuery({
    queryKey: aiGovKeys.review(orgId, reviewId ?? ""),
    queryFn: () => gov(api).review(orgId, reviewId ?? ""),
    enabled: !!reviewId,
  });
};

export const useOpenAccessReview = (orgId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => gov(api).openReview(orgId),
    onSettled: () => qc.invalidateQueries({ queryKey: aiGovKeys.reviews(orgId) }),
  });
};

export const useCloseAccessReview = (orgId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (reviewId: string) => gov(api).closeReview(orgId, reviewId),
    onSettled: (_data, _error, reviewId) => {
      void qc.invalidateQueries({ queryKey: aiGovKeys.reviews(orgId) });
      if (reviewId) void qc.invalidateQueries({ queryKey: aiGovKeys.review(orgId, reviewId) });
    },
  });
};

export const useRefreshAccessReview = (orgId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (reviewId: string) => gov(api).refreshReview(orgId, reviewId),
    onSuccess: (result, reviewId) => {
      qc.setQueryData<AccessReviewDetail>(aiGovKeys.review(orgId, reviewId), {
        review: result.review,
        items: result.items,
      });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: aiGovKeys.reviews(orgId) }),
  });
};

export const useCancelAccessReview = (orgId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (reviewId: string) => gov(api).cancelReview(orgId, reviewId),
    onSettled: (_data, _error, reviewId) => {
      void qc.invalidateQueries({ queryKey: aiGovKeys.reviews(orgId) });
      if (reviewId) void qc.invalidateQueries({ queryKey: aiGovKeys.review(orgId, reviewId) });
    },
  });
};

/** Keep or cut one grant: the review's line changes at once; a cut also changes the agent's reach. */
export const useDecideAccessReviewItem = (orgId: string, reviewId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ itemId, decision }: { itemId: string; decision: AccessReviewDecision }) =>
      gov(api).decide(orgId, itemId, decision),
    onSuccess: (item) =>
      qc.setQueryData<AccessReviewDetail>(aiGovKeys.review(orgId, reviewId), (prev) => {
        if (!prev) return prev;
        const items = prev.items.map((i) =>
          i.id === item.id
            ? {
                ...i,
                ...item,
                connectionLabel: item.connectionLabel ?? i.connectionLabel,
                connectionKind: item.connectionKind ?? i.connectionKind,
                connector: item.connector ?? i.connector,
              }
            : i,
        );
        const decided = items.filter((i) => i.decision !== null).length;
        const cut = items.filter((i) => i.decision === "cut").length;
        return { review: { ...prev.review, decided, cut }, items };
      }),
    onSettled: (_item, _error, input) => {
      void qc.invalidateQueries({ queryKey: aiGovKeys.reviews(orgId) });
      if (input?.decision === "cut") void qc.invalidateQueries({ queryKey: aiGovKeys.inventory(orgId) });
    },
  });
};

/** Keep or cut several grants of an open review in one atomic batch. */
export const useDecideAccessReviewBatch = (orgId: string, reviewId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { itemIds: string[]; decision: AccessReviewDecision }) =>
      gov(api).decideBatch(orgId, reviewId, input),
    onSuccess: (result) => {
      qc.setQueryData<AccessReviewDetail>(aiGovKeys.review(orgId, reviewId), {
        review: result.review,
        items: result.items,
      });
    },
    onSettled: (_result, _error, input) => {
      void qc.invalidateQueries({ queryKey: aiGovKeys.reviews(orgId) });
      if (input?.decision === "cut") void qc.invalidateQueries({ queryKey: aiGovKeys.inventory(orgId) });
    },
  });
};

export const useSetAccessReviewCadence = (orgId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (everyMonths: number) => gov(api).setCadence(orgId, everyMonths),
    onSettled: () => qc.invalidateQueries({ queryKey: aiGovKeys.reviews(orgId) }),
  });
};

export const useAiIncidents = (orgId: string, enabled = true) => {
  const api = useApi();
  return useQuery({ queryKey: aiGovKeys.incidents(orgId), queryFn: () => gov(api).incidents(orgId), enabled });
};

export const useFileAiIncident = (orgId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: AiIncidentInput & { title: string; severity: AiIncidentSeverity }) =>
      gov(api).fileIncident(orgId, input),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: aiGovKeys.incidents(orgId) });
      void qc.invalidateQueries({ queryKey: keys.dataFoundation(orgId) });
    },
  });
};

export const useUpdateAiIncident = (orgId: string) => {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...input }: AiIncidentInput & { id: string }) => gov(api).updateIncident(orgId, id, input),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: aiGovKeys.incidents(orgId) });
      void qc.invalidateQueries({ queryKey: keys.dataFoundation(orgId) });
    },
  });
};

/** A history line as the audit's row, so the card says it in the audit's own words (`auditSentence`). */
export function historyRow(entry: AiHistoryEntry, agentId: string): AuditRow {
  const type =
    entry.actorType === "agent" || entry.actorType === "system" || entry.actorType === "routine"
      ? entry.actorType
      : "person";
  return {
    id: entry.id,
    at: entry.at,
    actor: { type, id: entry.actorId, name: entry.actorName },
    action: entry.action,
    target: { type: "agent", id: agentId },
    details: entry.details,
    runId: null,
    channelId: null,
    channel: null,
    onBehalfOf: null,
    outcome: null,
    approval: null,
    secret: null,
    seq: null,
    hash: null,
    operationId: null,
    operation: null,
    cause: null,
    annotations: [],
  };
}
