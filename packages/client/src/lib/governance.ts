import type {
  AiSourcesPolicyConfig,
  CodeExecApprovalScope,
  DataClassification,
  DataDictionaryTerm,
  DlpDetectorId,
  DlpMode,
  DlpScope,
  DomainPolicyMode,
  GovernanceOverview,
  MandatoryApprovalCategory,
  OrgSummary,
  WorkspaceGuardrailsConfig,
} from "../api/types";
import { can } from "./permissions";

/*
 * Settings › Governance (docs/adr/doug-0136-guardrails-and-governance.md): what the web and the phone app share about
 * a workspace's guardrails. Pure: the server decides and checks every change; these only pick what shows.
 */

/**
 * Whether Governance shows in the settings: who configures, manages agents, reads the audit or decides approvals
 * (the server's `canAccessGovernance`), in simple mode and outside Modo Dev alike.
 */
export const canOpenGovernance = (org: Pick<OrgSummary, "permissions" | "role"> | null | undefined): boolean =>
  can(org, "configure") || can(org, "manage_agents") || can(org, "view_audit") || can(org, "approve_actions");

/** The built-in detectors in the order the screens list them; custom terms come after, as their own list. */
export const DLP_DETECTOR_IDS = [
  "cpf",
  "cnpj",
  "creditCard",
  "email",
  "phoneBr",
  "pixKey",
] as const satisfies readonly Exclude<DlpDetectorId, "customTerm">[];

export const DLP_MODES = ["off", "audit", "approve", "block", "redact"] as const satisfies readonly DlpMode[];
export const DLP_SCOPES = ["outbound", "all_tools"] as const satisfies readonly DlpScope[];
export const CODE_EXEC_APPROVAL_SCOPES = ["all", "host_and_risky"] as const satisfies readonly CodeExecApprovalScope[];
export const DOMAIN_POLICY_MODES = ["off", "denylist", "allowlist"] as const satisfies readonly DomainPolicyMode[];
export const MANDATORY_APPROVAL_CATEGORIES = [
  "external_send",
  "delete",
  "deploy",
  "code_exec",
  "browser_act",
  "financial",
] as const satisfies readonly MandatoryApprovalCategory[];

/**
 * A pasted list into its entries: one per line or comma, trimmed, empty ones dropped, each once (the first spelling,
 * compared without case). The server normalizes each entry again (a URL to its host, an address to its domain).
 */
export function parseListLines(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/[\n,]+/)) {
    const entry = raw.trim();
    const key = entry.toLowerCase();
    if (!entry || seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

/** A list into the text its field shows: one entry per line. */
export const formatListLines = (items: readonly string[]): string => items.join("\n");

type Config = Pick<WorkspaceGuardrailsConfig, "pause"> | null | undefined;

/** Whether the workspace's own pause holds anything: autonomous work, every agent, or chosen agents. */
export const isWorkspacePaused = (config: Config): boolean =>
  !!config && (config.pause.autonomy || config.pause.allAgents || config.pause.agentIds.length > 0);

export const DEFAULT_AI_SOURCES: AiSourcesPolicyConfig = {
  allowSubscriptions: true,
  allowFreeModels: true,
  blockPaidApis: false,
};

export function aiSourcesOf(config: WorkspaceGuardrailsConfig | null | undefined): AiSourcesPolicyConfig {
  return {
    allowSubscriptions: config?.aiSources?.allowSubscriptions ?? DEFAULT_AI_SOURCES.allowSubscriptions,
    allowFreeModels: config?.aiSources?.allowFreeModels ?? DEFAULT_AI_SOURCES.allowFreeModels,
    blockPaidApis: config?.aiSources?.blockPaidApis ?? DEFAULT_AI_SOURCES.blockPaidApis,
  };
}

/**
 * How many policies are on: domains, outbound email domains, WhatsApp numbers, mandatory approvals, DLP,
 * and AI source restrictions, each counted once. The pause is no policy.
 */
export function activeGuardrailPoliciesCount(config: WorkspaceGuardrailsConfig | null | undefined): number {
  if (!config) return 0;
  const ai = aiSourcesOf(config);
  return [
    config.domains.mode !== "off",
    config.outbound.emailDomainsMode !== "off",
    config.outbound.whatsappMode !== "off",
    config.requireApproval.categories.length > 0 || config.requireApproval.tools.length > 0,
    config.dlp.mode !== "off",
    ai.blockPaidApis || !ai.allowSubscriptions || !ai.allowFreeModels,
  ].filter(Boolean).length;
}

/** The agents that act without asking ("Nunca perguntar"), by the level that applies to them. */
export const neverAskAgentsCount = (overview: Pick<GovernanceOverview, "agentLevels"> | null | undefined): number =>
  overview?.agentLevels.filter((a) => a.effectiveLevel === "never").length ?? 0;

/** The agents whose approvals level is their own, apart from the workspace's default. */
export const overrideAgentsCount = (overview: Pick<GovernanceOverview, "agentLevels"> | null | undefined): number =>
  overview?.agentLevels.filter((a) => a.approvalsLevelOwn).length ?? 0;

// ── The data catalog (docs/adr/doug-0152-data-foundation.md) ──

/** From open to closed: the order the screens offer them. */
export const DATA_CLASSIFICATIONS = [
  "publica",
  "interna",
  "confidencial",
  "sensivel",
] as const satisfies readonly DataClassification[];

/** The server's caps on a dictionary (`DATA_CATALOG_LIMITS`, packages/engine/src/data-catalog.ts). */
const DICTIONARY = { terms: 60, term: 80, meaning: 300 } as const;

/**
 * A dictionary as typed: one term per line, `term: meaning` (or `term = meaning`), the first separator splitting it.
 * Empty lines dropped, each term once (the first), cut to what the server keeps.
 */
export function dictionaryOf(text: string): DataDictionaryTerm[] {
  const seen = new Set<string>();
  const out: DataDictionaryTerm[] = [];
  for (const line of text.split("\n")) {
    const at = line.search(/[:=]/);
    const term = (at < 0 ? line : line.slice(0, at)).trim().slice(0, DICTIONARY.term);
    const meaning = (at < 0 ? "" : line.slice(at + 1)).trim().slice(0, DICTIONARY.meaning);
    const key = term.toLowerCase();
    if (!term || seen.has(key)) continue;
    seen.add(key);
    out.push({ term, meaning });
    if (out.length === DICTIONARY.terms) break;
  }
  return out;
}

/** A dictionary back into the text its field holds. */
export const formatDictionary = (terms: DataDictionaryTerm[]) =>
  terms.map((t) => (t.meaning ? `${t.term}: ${t.meaning}` : t.term)).join("\n");

/** The retention field's days: a whole number from 1 to 3650, or none. */
export function retentionOf(text: string): number | null {
  const n = Number(text.trim());
  return text.trim() && Number.isInteger(n) && n >= 1 && n <= 3650 ? n : null;
}
