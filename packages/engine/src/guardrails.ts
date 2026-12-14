import { actingFor } from "./audit-chain";
/**
 * Workspace guardrails and governance (docs/adr/doug-0136-guardrails-and-governance.md): one policy object per
 * workspace in `organization_settings.guardrails` (`EXTRA_COLUMNS`), read through `getGuardrailsConfig`.
 *
 * - The kill switch (`pause`): autonomous work, every agent, or chosen agents. A workspace's own decision, apart from
 *   the operator's and the billing service's standing (`standing.ts`): nothing here reads or writes that, so an
 *   administrator can neither lift nor place a hold through it.
 * - Deterministic policies the Tool Gateway applies: web domains, outbound email domains and WhatsApp numbers,
 *   mandatory approvals by category or tool, and DLP on what leaves (`audit`, `approve`, `block`, `redact`).
 * - The Governance overview: posture, approval levels, isolation, brakes and the last week's guardrail events.
 */

import type { PubSub } from "@talos/adapters";
import { and, type Database, type Executor, eq, inArray, isNull, rowsOf, schema, sql } from "@talos/db";
import {
  customModelOf,
  isAutoModel,
  isCustomModel,
  isOpenRouterModel,
  type ModelInfo,
  modelInfo,
} from "@talos/providers";
import { isOpencodeFreeModel, planOf } from "@talos/providers/plans";
import { z } from "zod";
import { ACCESS_COLUMNS, listsAgentTo, managesAgent } from "./audience";
import { recordAudit } from "./audit";
import { type AuthorityRun, runAuthority } from "./authority";
import { autonomySettings } from "./autonomy-settings";
import { caches } from "./cache";
import { stopRun } from "./cancel";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { can, type Membership, requirePermission } from "./organizations";
import { ACTIVE_RUN_STATUSES } from "./run-inbox";
import { type ApprovalsLevel, DEFAULT_APPROVALS_LEVEL } from "./tools/run-policy";

const { agents, agentRuns, approvalRules, auditLog, channels, connectorConnections, organizationSettings, users } =
  schema;

// ── Types ────────────────────────────────────────────────────────────────────

export type DomainPolicyMode = "off" | "denylist" | "allowlist";
export type DlpMode = "off" | "audit" | "approve" | "block" | "redact";
export type DlpScope = "outbound" | "all_tools";
export type CodeExecApprovalScope = "all" | "host_and_risky";
export type MandatoryApprovalCategory =
  | "external_send"
  | "delete"
  | "deploy"
  | "code_exec"
  | "browser_act"
  | "financial";

export const DOMAIN_POLICY_MODES: readonly DomainPolicyMode[] = ["off", "denylist", "allowlist"];
export const DLP_MODES: readonly DlpMode[] = ["off", "audit", "approve", "block", "redact"];
export const DLP_SCOPES: readonly DlpScope[] = ["outbound", "all_tools"];
export const CODE_EXEC_APPROVAL_SCOPES: readonly CodeExecApprovalScope[] = ["all", "host_and_risky"];
export const MANDATORY_APPROVAL_CATEGORIES: readonly MandatoryApprovalCategory[] = [
  "external_send",
  "delete",
  "deploy",
  "code_exec",
  "browser_act",
  "financial",
];

export interface DlpDetectorsConfig {
  cpf: boolean;
  cnpj: boolean;
  creditCard: boolean;
  email: boolean;
  phoneBr: boolean;
  pixKey: boolean;
}

export interface AiSourcesPolicyConfig {
  allowSubscriptions: boolean;
  allowFreeModels: boolean;
  blockPaidApis: boolean;
}

export type AiSourceKind = "subscription" | "free_model" | "paid_api";
export type AiSourceBlockReason = "paid_api_blocked" | "subscriptions_disabled" | "free_models_disabled";

export interface WorkspaceGuardrailsConfig {
  pause: {
    autonomy: boolean;
    allAgents: boolean;
    agentIds: string[];
    reason: string | null;
    updatedAt: string | null;
    updatedByUserId: string | null;
  };
  domains: {
    mode: DomainPolicyMode;
    list: string[];
  };
  outbound: {
    emailDomainsMode: DomainPolicyMode;
    emailDomains: string[];
    whatsappMode: DomainPolicyMode;
    whatsappNumbers: string[];
  };
  requireApproval: {
    categories: MandatoryApprovalCategory[];
    tools: string[];
    overrideNeverAsk: boolean;
    codeExecScope: CodeExecApprovalScope;
  };
  dlp: {
    mode: DlpMode;
    detectors: DlpDetectorsConfig;
    customTerms: string[];
    scope: DlpScope;
  };
  aiSources: AiSourcesPolicyConfig;
}

// ── Limits & defaults ────────────────────────────────────────────────────────

export const GUARDRAIL_LIMITS = {
  domains: 100,
  emailDomains: 100,
  whatsappNumbers: 100,
  tools: 50,
  toolLength: 128,
  customTerms: 50,
  customTermLength: 80,
  reasonLength: 300,
  /** Agents paused by id: more than any workspace has. */
  pausedAgents: 1000,
} as const;

/** Off everywhere: a workspace that never opened Governance works exactly as before. */
export const DEFAULT_GUARDRAILS: WorkspaceGuardrailsConfig = {
  pause: { autonomy: false, allAgents: false, agentIds: [], reason: null, updatedAt: null, updatedByUserId: null },
  domains: { mode: "off", list: [] },
  outbound: { emailDomainsMode: "off", emailDomains: [], whatsappMode: "off", whatsappNumbers: [] },
  requireApproval: { categories: [], tools: [], overrideNeverAsk: false, codeExecScope: "all" },
  dlp: {
    mode: "off",
    detectors: { cpf: true, cnpj: true, creditCard: true, email: false, phoneBr: false, pixKey: false },
    customTerms: [],
    scope: "outbound",
  },
  aiSources: { allowSubscriptions: true, allowFreeModels: true, blockPaidApis: false },
};

/** A fresh copy of the defaults (the constant is shared, never handed out to be changed). */
const defaults = (): WorkspaceGuardrailsConfig => structuredClone(DEFAULT_GUARDRAILS);

// ── Entry normalization ──────────────────────────────────────────────────────

const HOST = /^(\*\.)?(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * A domain or wildcard (`*.example.com`) as stored: lowercase, trimmed, a pasted address's scheme, credentials, port,
 * path, query and trailing dot dropped. Null when nothing usable is left.
 */
export function normalizeDomainEntry(raw: string): string | null {
  let s = raw.trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  s = s.replace(/^[^/@]*@/, "");
  s = s.split(/[/?#]/, 1)[0] ?? "";
  s = s.replace(/:\d*$/, "").replace(/\.+$/, "");
  if (s.length === 0 || s.length > 253 || !HOST.test(s)) return null;
  return s;
}

/** An email domain as stored: a pasted address keeps its domain (`ana@acme.com` → `acme.com`). */
export function normalizeEmailDomainEntry(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  const at = s.lastIndexOf("@");
  return normalizeDomainEntry(at >= 0 ? s.slice(at + 1) : s);
}

/**
 * A WhatsApp number or prefix as stored: its digits alone (`+55 (11) 9…` → `5511 9…`), 2 to 20 of them. A group's
 * address is kept whole (`120363…@g.us`), so a rule can name one group (docs/adr/doug-0161-whatsapp-group-autopilot.md).
 */
export function normalizeWhatsappEntry(raw: string): string | null {
  const group = /^([\d-]{5,40})@g\.us$/i.exec(raw.trim());
  if (group) return `${group[1]}@g.us`;
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 2 && digits.length <= 20 ? digits : null;
}

/** Whether a host (`api.acme.com`) is covered by a stored entry (`acme.com` covers its subdomains, `*.acme.com` only them). */
export function domainMatches(host: string, entry: string): boolean {
  const h = host.trim().toLowerCase().replace(/\.+$/, "");
  if (entry.startsWith("*.")) return h.endsWith(entry.slice(1));
  return h === entry || h.endsWith(`.${entry}`);
}

const uniq = <T>(values: Iterable<T>): T[] => [...new Set(values)];

const cleanList = (raw: unknown, norm: (s: string) => string | null, max: number): string[] =>
  Array.isArray(raw)
    ? uniq(raw.flatMap((v) => (typeof v === "string" ? [norm(v)] : [])).filter((v): v is string => !!v)).slice(0, max)
    : [];

const cleanTerms = (raw: unknown, max: number, length: number): string[] => {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string") continue;
    const t = v.trim().slice(0, length);
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
    if (out.length >= max) break;
  }
  return out;
};

const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(v as T) ? (v as T) : fallback;

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);

const isoOrNull = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null);

/** What `organization_settings.guardrails` holds (null, `{}`, partial or malformed) read with the defaults. */
export function normalizeGuardrails(raw: unknown): WorkspaceGuardrailsConfig {
  const d = defaults();
  const r = obj(raw);
  const pause = obj(r.pause);
  const domains = obj(r.domains);
  const outbound = obj(r.outbound);
  const approval = obj(r.requireApproval);
  const dlp = obj(r.dlp);
  const detectors = obj(dlp.detectors);
  const aiSources = obj(r.aiSources);
  const L = GUARDRAIL_LIMITS;
  const reason = typeof pause.reason === "string" ? pause.reason.trim().slice(0, L.reasonLength) : "";
  return {
    pause: {
      autonomy: bool(pause.autonomy, false),
      allAgents: bool(pause.allAgents, false),
      agentIds: Array.isArray(pause.agentIds)
        ? uniq(pause.agentIds.filter((id): id is string => typeof id === "string" && id.length > 0)).slice(
            0,
            L.pausedAgents,
          )
        : [],
      reason: reason || null,
      updatedAt: isoOrNull(pause.updatedAt),
      updatedByUserId: typeof pause.updatedByUserId === "string" ? pause.updatedByUserId : null,
    },
    domains: {
      mode: pick(domains.mode, DOMAIN_POLICY_MODES, "off"),
      list: cleanList(domains.list, normalizeDomainEntry, L.domains),
    },
    outbound: {
      emailDomainsMode: pick(outbound.emailDomainsMode, DOMAIN_POLICY_MODES, "off"),
      emailDomains: cleanList(outbound.emailDomains, normalizeEmailDomainEntry, L.emailDomains),
      whatsappMode: pick(outbound.whatsappMode, DOMAIN_POLICY_MODES, "off"),
      whatsappNumbers: cleanList(outbound.whatsappNumbers, normalizeWhatsappEntry, L.whatsappNumbers),
    },
    requireApproval: {
      categories: Array.isArray(approval.categories)
        ? uniq(
            approval.categories.filter((c): c is MandatoryApprovalCategory =>
              MANDATORY_APPROVAL_CATEGORIES.includes(c as MandatoryApprovalCategory),
            ),
          )
        : [],
      tools: cleanTerms(approval.tools, L.tools, L.toolLength),
      overrideNeverAsk: bool(approval.overrideNeverAsk, false),
      codeExecScope: pick(approval.codeExecScope, CODE_EXEC_APPROVAL_SCOPES, "all"),
    },
    dlp: {
      mode: pick(dlp.mode, DLP_MODES, "off"),
      detectors: {
        cpf: bool(detectors.cpf, d.dlp.detectors.cpf),
        cnpj: bool(detectors.cnpj, d.dlp.detectors.cnpj),
        creditCard: bool(detectors.creditCard, d.dlp.detectors.creditCard),
        email: bool(detectors.email, d.dlp.detectors.email),
        phoneBr: bool(detectors.phoneBr, d.dlp.detectors.phoneBr),
        pixKey: bool(detectors.pixKey, d.dlp.detectors.pixKey),
      },
      customTerms: cleanTerms(dlp.customTerms, L.customTerms, L.customTermLength),
      scope: pick(dlp.scope, DLP_SCOPES, "outbound"),
    },
    aiSources: {
      allowSubscriptions: bool(aiSources.allowSubscriptions, d.aiSources.allowSubscriptions),
      allowFreeModels: bool(aiSources.allowFreeModels, d.aiSources.allowFreeModels),
      blockPaidApis: bool(aiSources.blockPaidApis, d.aiSources.blockPaidApis),
    },
  };
}

// ── Schemas ──────────────────────────────────────────────────────────────────

/** A list of entries normalized one by one: an entry that normalizes to nothing is an error naming it. */
const normalizedList = (norm: (s: string) => string | null, max: number, what: string) =>
  z
    .array(z.string().max(2048))
    .max(max * 4)
    .transform((values, ctx) => {
      const out: string[] = [];
      for (const v of values) {
        if (!v.trim()) continue;
        const n = norm(v);
        if (!n) {
          ctx.addIssue({ code: "custom", message: `"${v.slice(0, 80)}" is not a valid ${what}` });
          return z.NEVER;
        }
        out.push(n);
      }
      const unique = uniq(out);
      if (unique.length > max) {
        ctx.addIssue({ code: "custom", message: `at most ${max} entries` });
        return z.NEVER;
      }
      return unique;
    });

const termList = (max: number, length: number) =>
  z
    .array(z.string().trim().max(length))
    .transform((values) => cleanTerms(values, Number.POSITIVE_INFINITY, length))
    .refine((values) => values.length <= max, { message: `at most ${max} entries` });

const policyMode = z.enum(["off", "denylist", "allowlist"]);

/** The policies a person changes (never `pause`: that is `setWorkspacePause` and `setAgentPaused`). */
export const guardrailsPolicyPatchSchema = z
  .object({
    domains: z
      .object({
        mode: policyMode.optional(),
        list: normalizedList(normalizeDomainEntry, GUARDRAIL_LIMITS.domains, "domain").optional(),
      })
      .strict()
      .optional(),
    outbound: z
      .object({
        emailDomainsMode: policyMode.optional(),
        emailDomains: normalizedList(
          normalizeEmailDomainEntry,
          GUARDRAIL_LIMITS.emailDomains,
          "email domain",
        ).optional(),
        whatsappMode: policyMode.optional(),
        whatsappNumbers: normalizedList(
          normalizeWhatsappEntry,
          GUARDRAIL_LIMITS.whatsappNumbers,
          "WhatsApp number",
        ).optional(),
      })
      .strict()
      .optional(),
    requireApproval: z
      .object({
        categories: z
          .array(z.enum(["external_send", "delete", "deploy", "code_exec", "browser_act", "financial"]))
          .max(MANDATORY_APPROVAL_CATEGORIES.length * 2)
          .transform((v) => uniq(v))
          .optional(),
        tools: termList(GUARDRAIL_LIMITS.tools, GUARDRAIL_LIMITS.toolLength).optional(),
        overrideNeverAsk: z.boolean().optional(),
        codeExecScope: z.enum(["all", "host_and_risky"]).optional(),
      })
      .strict()
      .optional(),
    dlp: z
      .object({
        mode: z.enum(["off", "audit", "approve", "block", "redact"]).optional(),
        detectors: z
          .object({
            cpf: z.boolean().optional(),
            cnpj: z.boolean().optional(),
            creditCard: z.boolean().optional(),
            email: z.boolean().optional(),
            phoneBr: z.boolean().optional(),
            pixKey: z.boolean().optional(),
          })
          .strict()
          .optional(),
        customTerms: termList(GUARDRAIL_LIMITS.customTerms, GUARDRAIL_LIMITS.customTermLength).optional(),
        scope: z.enum(["outbound", "all_tools"]).optional(),
      })
      .strict()
      .optional(),
    aiSources: z
      .object({
        allowSubscriptions: z.boolean().optional(),
        allowFreeModels: z.boolean().optional(),
        blockPaidApis: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type GuardrailsPolicyPatch = z.input<typeof guardrailsPolicyPatchSchema>;

const pauseReason = z.string().trim().max(GUARDRAIL_LIMITS.reasonLength).nullish();

export const workspacePauseSchema = z
  .object({
    autonomy: z.boolean().optional(),
    allAgents: z.boolean().optional(),
    reason: pauseReason,
    cancelRunning: z.boolean().optional(),
  })
  .strict();

export const agentPauseSchema = z
  .object({
    paused: z.boolean(),
    reason: pauseReason,
    cancelRunning: z.boolean().optional(),
  })
  .strict();

const validationError = (error: z.ZodError) =>
  new ValidationError(
    error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join(". "),
    "guardrails.invalid",
  );

// ── Reading ──────────────────────────────────────────────────────────────────

const cacheKey = (orgId: string) => `${orgId}:guardrails`;

/** The workspace's guardrails, cached per process (`caches.orgs`) and dropped by every write here. */
export async function getGuardrailsConfig(db: Executor, orgId: string): Promise<WorkspaceGuardrailsConfig> {
  return (await caches.orgs.getOrLoad(cacheKey(orgId), async () => {
    const [row] = await db
      .select({ guardrails: organizationSettings.guardrails })
      .from(organizationSettings)
      .where(eq(organizationSettings.orgId, orgId));
    return normalizeGuardrails(row?.guardrails);
  })) as WorkspaceGuardrailsConfig;
}

// ── The kill switch ──────────────────────────────────────────────────────────

/** A run's error code when it cannot start because the workspace or its agent is paused. */
export const GUARDRAIL_PAUSED_ERROR = "guardrail_paused" as const;

/**
 * The words the Tool Gateway writes as a refusal's `data.refusal` (and the audit's `details.refusal`) when a
 * guardrail stops a call; the overview counts them.
 */
export const GUARDRAIL_REFUSALS = {
  paused: GUARDRAIL_PAUSED_ERROR,
  domain: "guardrail_domain",
  outbound: "guardrail_outbound",
  approval: "guardrail_approval",
  dlp: "guardrail_dlp",
  paidApi: "guardrail_paid_api",
  aiSource: "guardrail_ai_source",
} as const;

/**
 * Whether an API model is free/zero-cost: OpenCode free-tier models, OpenRouter `:free` models,
 * unpriced custom endpoints (e.g. local Ollama/vLLM), or catalog models priced at 0/0.
 */
export function isFreeApiModel(
  orgId: string,
  model: string | null | undefined,
  infoOverride?: Pick<ModelInfo, "prices" | "unpriced"> | null,
): boolean {
  if (!model || isAutoModel(model)) return false;
  if (isOpencodeFreeModel(model)) return true;
  if (isOpenRouterModel(model) && model.endsWith(":free")) return true;
  const info =
    infoOverride ?? (isCustomModel(model) ? (customModelOf(orgId, model) ?? modelInfo(model)) : modelInfo(model));
  if (!info) return false;
  return Boolean(info.unpriced) || (info.prices.input === 0 && info.prices.output === 0);
}

/** Whether a computer-brain turn runs on a free-tier model rather than a paid subscription. */
export function isFreeComputerBrain(
  kind: string,
  opts: { account?: { provider?: string | null } | null; model?: string | null; labFree?: boolean } = {},
): boolean {
  if (kind !== "opencode") return false;
  if (!opts.account || opts.labFree) return true;
  if (opts.model && isOpencodeFreeModel(opts.model)) return true;
  const plan = planOf(opts.account.provider);
  if (plan && opts.model) {
    const entry = plan.claudeCode.models.find((m) => m.id === opts.model || m.alias === opts.model);
    if (entry?.free) return true;
  }
  return false;
}

/** Whether `aiSources` blocks the given AI source kind; null when allowed. */
export function aiSourceBlockedReason(
  aiSources: AiSourcesPolicyConfig,
  source: AiSourceKind,
): AiSourceBlockReason | null {
  if (source === "paid_api" && aiSources.blockPaidApis) return "paid_api_blocked";
  if (source === "subscription" && !aiSources.allowSubscriptions) return "subscriptions_disabled";
  if (source === "free_model" && !aiSources.allowFreeModels) return "free_models_disabled";
  return null;
}

/** The audit actions written here, and the one a DLP detection writes (`details.dlp.action`). */
export const GUARDRAIL_AUDIT_ACTIONS = {
  policiesUpdated: "guardrails.policies_updated",
  pauseChanged: "guardrails.pause_changed",
  agentPauseChanged: "guardrails.agent_pause_changed",
  dlpDetected: "guardrails.dlp_detected",
} as const;

export type GuardrailPauseMatch = { scope: "all" | "autonomy" | "agent"; reason: string | null };

/** Whether pure config pauses this work; `checkGuardrailPause` reads the config first. */
export function guardrailPauseOf(
  config: WorkspaceGuardrailsConfig,
  opts: { agentId?: string; personWaiting: boolean },
): GuardrailPauseMatch | null {
  const { pause } = config;
  if (pause.allAgents) return { scope: "all", reason: pause.reason };
  if (opts.agentId && pause.agentIds.includes(opts.agentId)) return { scope: "agent", reason: pause.reason };
  if (pause.autonomy && !opts.personWaiting) return { scope: "autonomy", reason: pause.reason };
  return null;
}

/**
 * Whether the workspace's kill switch stops this work: every agent, this agent, or (with nobody waiting on it)
 * autonomous work. Null: it goes on. Never reads the workspace's standing (`standing.ts`).
 */
export async function checkGuardrailPause(
  db: Executor,
  orgId: string,
  opts: { agentId?: string; personWaiting: boolean },
): Promise<GuardrailPauseMatch | null> {
  return guardrailPauseOf(await getGuardrailsConfig(db, orgId), opts);
}

/** What a paused run or call says, in English for the agent and the logs; the apps say it from the scope. */
export function formatGuardrailPauseMessage(pause: GuardrailPauseMatch): string {
  const what =
    pause.scope === "all"
      ? "Every agent in this workspace is paused by its administrators"
      : pause.scope === "agent"
        ? "This agent is paused by the workspace's administrators"
        : "Autonomous work (routines, webhooks and work nobody asked for) is paused by the workspace's administrators";
  const why = pause.reason ? ` Reason: ${pause.reason}` : "";
  return `${what}, so nothing runs until they resume it.${why}`;
}

// ── Writing ──────────────────────────────────────────────────────────────────

/** Reads the row under a lock (made when missing), applies `change` and writes it back, in one transaction. */
async function writeGuardrails(
  db: Database,
  orgId: string,
  change: (current: WorkspaceGuardrailsConfig) => WorkspaceGuardrailsConfig,
): Promise<{ before: WorkspaceGuardrailsConfig; after: WorkspaceGuardrailsConfig }> {
  const done = await db.transaction(async (tx) => {
    await tx.insert(organizationSettings).values({ orgId }).onConflictDoNothing();
    const [row] = await tx
      .select({ guardrails: organizationSettings.guardrails })
      .from(organizationSettings)
      .where(eq(organizationSettings.orgId, orgId))
      .for("update");
    const before = normalizeGuardrails(row?.guardrails);
    const after = normalizeGuardrails(change(structuredClone(before)));
    await tx
      .update(organizationSettings)
      .set({ guardrails: after as unknown as Record<string, unknown>, updatedAt: new Date() })
      .where(eq(organizationSettings.orgId, orgId));
    return { before, after };
  });
  caches.orgs.delete(cacheKey(orgId));
  return done;
}

/** What the audit keeps of the policies: modes and counts, never the lists' terms (custom DLP terms are sensitive). */
const policySummary = (c: WorkspaceGuardrailsConfig) => ({
  domains: { mode: c.domains.mode, count: c.domains.list.length },
  outbound: {
    emailDomainsMode: c.outbound.emailDomainsMode,
    emailDomains: c.outbound.emailDomains.length,
    whatsappMode: c.outbound.whatsappMode,
    whatsappNumbers: c.outbound.whatsappNumbers.length,
  },
  requireApproval: {
    categories: c.requireApproval.categories,
    tools: c.requireApproval.tools.length,
    overrideNeverAsk: c.requireApproval.overrideNeverAsk,
    codeExecScope: c.requireApproval.codeExecScope,
  },
  dlp: {
    mode: c.dlp.mode,
    scope: c.dlp.scope,
    detectors: Object.entries(c.dlp.detectors)
      .filter(([, on]) => on)
      .map(([k]) => k),
    customTerms: c.dlp.customTerms.length,
  },
  aiSources: {
    allowSubscriptions: c.aiSources.allowSubscriptions,
    allowFreeModels: c.aiSources.allowFreeModels,
    blockPaidApis: c.aiSources.blockPaidApis,
  },
});

/**
 * Changes the workspace's policies (domains, recipients, mandatory approvals, DLP). `configure` (an administrator
 * holds it). The kill switch is kept as it is.
 */
export async function updateGuardrailPolicies(
  db: Database,
  actorId: string,
  orgId: string,
  patch: GuardrailsPolicyPatch,
  _deps: { pubsub?: PubSub } = {},
): Promise<WorkspaceGuardrailsConfig> {
  await requirePermission(db, actorId, orgId, "configure");
  const parsed = guardrailsPolicyPatchSchema.safeParse(patch);
  if (!parsed.success) throw validationError(parsed.error);
  const p = parsed.data;
  const { before, after } = await writeGuardrails(db, orgId, (c) => ({
    ...c,
    domains: { ...c.domains, ...defined(p.domains) },
    outbound: { ...c.outbound, ...defined(p.outbound) },
    requireApproval: { ...c.requireApproval, ...defined(p.requireApproval) },
    dlp: {
      ...c.dlp,
      ...defined({ mode: p.dlp?.mode, customTerms: p.dlp?.customTerms, scope: p.dlp?.scope }),
      detectors: { ...c.dlp.detectors, ...defined(p.dlp?.detectors) },
    },
    aiSources: { ...c.aiSources, ...defined(p.aiSources) },
  }));
  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: GUARDRAIL_AUDIT_ACTIONS.policiesUpdated,
    target: { type: "organization", id: orgId },
    details: { before: policySummary(before), after: policySummary(after) },
  });
  return after;
}

/** The fields of a patch that were sent (zod keeps an omitted optional as absent, but `undefined` may be passed). */
function defined<T extends object>(o: T | undefined): Partial<T> {
  if (!o) return {};
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

const anyPause = (p: WorkspaceGuardrailsConfig["pause"]) => p.autonomy || p.allAgents || p.agentIds.length > 0;

/**
 * Pauses or resumes autonomous work (`autonomy`) or every agent (`allAgents`). `configure`. `cancelRunning` also
 * stops what is running in that scope now. Never touches the workspace's standing (`standing.ts`): an operator's or
 * the billing service's hold is neither placed nor lifted here.
 */
export async function setWorkspacePause(
  db: Database,
  actorId: string,
  orgId: string,
  input: { autonomy?: boolean; allAgents?: boolean; reason?: string | null; cancelRunning?: boolean },
  deps: { pubsub?: PubSub; hub?: unknown } = {},
): Promise<{ config: WorkspaceGuardrailsConfig; canceledRuns: number }> {
  await requirePermission(db, actorId, orgId, "configure");
  const parsed = workspacePauseSchema.safeParse(input);
  if (!parsed.success) throw validationError(parsed.error);
  const i = parsed.data;
  const { before, after } = await writeGuardrails(db, orgId, (c) => {
    const pause = { ...c.pause };
    if (i.autonomy !== undefined) pause.autonomy = i.autonomy;
    if (i.allAgents !== undefined) pause.allAgents = i.allAgents;
    if (i.reason !== undefined) pause.reason = i.reason || null;
    else if (!anyPause(pause)) pause.reason = null;
    pause.updatedAt = new Date().toISOString();
    pause.updatedByUserId = actorId;
    return { ...c, pause };
  });
  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: GUARDRAIL_AUDIT_ACTIONS.pauseChanged,
    target: { type: "organization", id: orgId },
    details: {
      from: { autonomy: before.pause.autonomy, allAgents: before.pause.allAgents },
      to: { autonomy: after.pause.autonomy, allAgents: after.pause.allAgents },
      ...(after.pause.reason ? { reason: after.pause.reason } : {}),
      ...(i.cancelRunning ? { cancelRunning: true } : {}),
    },
  });
  let canceledRuns = 0;
  if (i.cancelRunning && (after.pause.allAgents || after.pause.autonomy)) {
    canceledRuns = await stopActiveRuns(db, deps.pubsub, actorId, orgId, {
      autonomousOnly: !after.pause.allAgents,
    });
  }
  return { config: after, canceledRuns };
}

/**
 * Pauses or resumes one agent. Owners and administrators, or who manages it (`managesAgent`, ADR 0085 addendum of
 * 2026-11-17). `cancelRunning` with `paused` also stops its running work.
 */
export async function setAgentPaused(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
  input: { paused: boolean; reason?: string | null; cancelRunning?: boolean },
  deps: { pubsub?: PubSub; hub?: unknown } = {},
): Promise<{ config: WorkspaceGuardrailsConfig; canceledRuns: number }> {
  const membership = await requirePermission(db, actorId, orgId, "read");
  const [agent] = await db
    .select({ id: agents.id, ...ACCESS_COLUMNS })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId), isNull(agents.deletedAt)));
  if (!agent) throw new NotFoundError("Agent not found");
  if (!can(membership, "administrator") && !managesAgent(agent, actorId, membership)) {
    throw new ForbiddenError("Only who manages this agent can pause it", "guardrails.agent_pause_forbidden");
  }
  const parsed = agentPauseSchema.safeParse(input);
  if (!parsed.success) throw validationError(parsed.error);
  const i = parsed.data;
  const { before, after } = await writeGuardrails(db, orgId, (c) => {
    const pause = { ...c.pause };
    const ids = new Set(pause.agentIds);
    if (i.paused) ids.add(agentId);
    else ids.delete(agentId);
    pause.agentIds = [...ids];
    if (i.reason !== undefined) pause.reason = i.reason || null;
    else if (!anyPause(pause)) pause.reason = null;
    pause.updatedAt = new Date().toISOString();
    pause.updatedByUserId = actorId;
    return { ...c, pause };
  });
  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: GUARDRAIL_AUDIT_ACTIONS.agentPauseChanged,
    target: { type: "agent", id: agentId },
    details: {
      from: before.pause.agentIds.includes(agentId),
      to: after.pause.agentIds.includes(agentId),
      ...(i.reason ? { reason: after.pause.reason } : {}),
      ...(i.cancelRunning ? { cancelRunning: true } : {}),
    },
  });
  const canceledRuns =
    i.cancelRunning && i.paused ? await stopActiveRuns(db, deps.pubsub, actorId, orgId, { agentId }) : 0;
  return { config: after, canceledRuns };
}

/**
 * Stops the workspace's active runs in a pause's scope, as the person who paused (`stopRun`, "Stopped by …"): one
 * agent's, only the ones nobody is behind (`runAuthority` other than a person), or all. A run that ended meanwhile is
 * skipped. Returns how many stopped.
 */
async function stopActiveRuns(
  db: Database,
  pubsub: PubSub | undefined,
  actorId: string,
  orgId: string,
  scope: { agentId?: string; autonomousOnly?: boolean },
): Promise<number> {
  const live = await db
    .select({ run: agentRuns, kind: channels.kind })
    .from(agentRuns)
    .leftJoin(channels, eq(channels.id, agentRuns.channelId))
    .where(
      and(
        eq(agentRuns.orgId, orgId),
        inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES]),
        ...(scope.agentId ? [eq(agentRuns.agentId, scope.agentId)] : []),
      ),
    );
  let stopped = 0;
  for (const { run, kind } of live) {
    if (scope.autonomousOnly) {
      const who = await runAuthority(db, {
        id: run.id,
        orgId: run.orgId,
        triggerMessageId: run.triggerMessageId,
        background: run.background,
        transcript: run.transcript as AuthorityRun["transcript"],
      }).catch(() => null);
      if (who?.kind === "person") continue;
    }
    const done = await stopRun({ db, pubsub }, orgId, run, kind, { type: "person", id: actorId }, { forAll: true })
      .then(() => true)
      .catch(() => false);
    if (done) stopped++;
  }
  return stopped;
}

// ── Governance overview ──────────────────────────────────────────────────────

/** Who opens Settings › Governance: who configures, manages agents, reads the audit or decides approvals. */
export const canAccessGovernance = (membership: Pick<Membership, "permissions"> | null | undefined) =>
  can(membership, "configure") ||
  can(membership, "manage_agents") ||
  can(membership, "view_audit") ||
  can(membership, "approve_actions");

export interface GovernanceStats {
  totalGuardrailEvents: number;
  dlpDetections: number;
  dlpBlocks: number;
  dlpRedactions: number;
  domainBlocks: number;
  outboundBlocks: number;
  promptInjections: number;
  policyRefusals: number;
  usageCaps: number;
  approvalsDenied: number;
}

export interface GovernanceEvent {
  id: string;
  at: string;
  kind: string;
  action: string;
  actorName: string | null;
  actorType: string;
  summary: string;
  outcome: string | null;
  refusal: string | null;
}

export interface GovernanceOverview {
  config: WorkspaceGuardrailsConfig;
  canEdit: boolean;
  canPause: boolean;
  canViewAudit: boolean;
  canManageAgents: boolean;
  canApproveActions: boolean;
  approvalsDefault: ApprovalsLevel;
  agentLevels: Array<{
    id: string;
    name: string;
    handle: string;
    approvalsLevel: ApprovalsLevel;
    approvalsLevelOwn: boolean;
    effectiveLevel: ApprovalsLevel;
    paused: boolean;
    ownerUserId: string | null;
  }>;
  approvalRulesCount: number;
  isolationSummary: {
    separateOperation: boolean;
    keptNamesCount: number;
    isolatedChannelsCount: number;
    restrictedBrowserChannelsCount: number;
  };
  brakesSummary: Array<{
    agentId: string;
    name: string;
    handle: string;
    costly: string;
    maxUnrequested: number;
    maxPrsPerHour: number;
    callAgents: string;
    project: string;
  }>;
  stats7d: GovernanceStats;
  recentEvents: GovernanceEvent[];
}

/** The Tool Gateway's own refusals of policy (`data.refusal`, `tools/gateway.ts`). */
const POLICY_REFUSALS = ["policy", "noAccess", "credential", "repo", "none"];

// Each guardrail event as a predicate on an `audit_log` row (`a`); the stats and the recent list read the same ones.
const refusalSql = sql`a.details->>'refusal'`;
const dlpActionSql = sql`a.details->'dlp'->>'action'`;
const EVENT = {
  dlp: sql`(a.action = ${GUARDRAIL_AUDIT_ACTIONS.dlpDetected} or a.details ? 'dlp' or ${refusalSql} = ${GUARDRAIL_REFUSALS.dlp})`,
  dlpBlock: sql`(${dlpActionSql} = 'block' or ${refusalSql} = ${GUARDRAIL_REFUSALS.dlp})`,
  dlpRedact: sql`(${dlpActionSql} = 'redact')`,
  domain: sql`(${refusalSql} = ${GUARDRAIL_REFUSALS.domain})`,
  outbound: sql`(${refusalSql} = ${GUARDRAIL_REFUSALS.outbound})`,
  injection: sql`(${refusalSql} = 'prompt_injection' or a.details ? 'hiddenInstructions')`,
  policy: sql`(a.action = 'tool.call' and a.outcome = 'refused' and ${refusalSql} in (${sql.join(
    [...POLICY_REFUSALS, GUARDRAIL_REFUSALS.paused, GUARDRAIL_REFUSALS.approval].map((r) => sql`${r}`),
    sql`, `,
  )}))`,
  usageCap: sql`(${refusalSql} = 'usage_cap')`,
  denied: sql`(a.action = 'approval.refused')`,
  config: sql`(a.action like 'guardrails.%' and a.action <> ${GUARDRAIL_AUDIT_ACTIONS.dlpDetected})`,
};
const ANY_EVENT = sql`(${sql.join(Object.values(EVENT), sql` or `)})`;

/** What kind of guardrail event an audit row is, first match in this order. */
function eventKind(action: string, details: Record<string, unknown>, outcome: string | null): string {
  const refusal = typeof details.refusal === "string" ? details.refusal : null;
  const dlp = details.dlp && typeof details.dlp === "object" ? (details.dlp as Record<string, unknown>) : null;
  if (action === GUARDRAIL_AUDIT_ACTIONS.dlpDetected || dlp || refusal === GUARDRAIL_REFUSALS.dlp) return "dlp";
  if (refusal === GUARDRAIL_REFUSALS.domain) return "domain";
  if (refusal === GUARDRAIL_REFUSALS.outbound) return "outbound";
  if (refusal === "prompt_injection" || "hiddenInstructions" in details) return "prompt_injection";
  if (refusal === "usage_cap") return "usage_cap";
  if (action === "approval.refused") return "approval_denied";
  if (action.startsWith("guardrails.")) return "config";
  if (refusal === GUARDRAIL_REFUSALS.paused) return "paused";
  if (refusal === GUARDRAIL_REFUSALS.approval) return "approval_required";
  if (action === "tool.call" && outcome === "refused") return "policy";
  return "other";
}

/**
 * One line about the event, built from safe fields only: never a tool's input, and nothing of a tool in someone
 * else's own connection (`personalOf`, ADR 0099 addendum) beyond that it was one.
 */
function eventSummary(kind: string, action: string, details: Record<string, unknown>, actorId: string): string {
  const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 200) : null);
  if (typeof details.personalOf === "string" && details.personalOf !== actorId) {
    return "A tool in someone's own connection";
  }
  if (action === GUARDRAIL_AUDIT_ACTIONS.pauseChanged) {
    const to = details.to as { autonomy?: boolean; allAgents?: boolean } | undefined;
    return to?.allAgents ? "Every agent paused" : to?.autonomy ? "Autonomous work paused" : "Workspace pause lifted";
  }
  if (action === GUARDRAIL_AUDIT_ACTIONS.agentPauseChanged) return details.to ? "Agent paused" : "Agent resumed";
  if (action === GUARDRAIL_AUDIT_ACTIONS.policiesUpdated) return "Guardrail policies changed";
  const title = str(details.title) ?? str(details.tool);
  const label: Record<string, string> = {
    dlp: "Sensitive data detected",
    domain: "Blocked by the domain policy",
    outbound: "Blocked by the recipient policy",
    prompt_injection: "Hidden instructions for agents found",
    usage_cap: "Stopped by a usage cap",
    approval_denied: "Approval refused",
    paused: "Stopped by a pause",
    approval_required: "Approval required by policy",
    policy: "Refused by policy",
  };
  const head = label[kind] ?? action;
  return title ? `${head}: ${title}` : head;
}

/**
 * Settings › Governance: the workspace's guardrails, who may change what, every visible agent's approval level and
 * pause, isolation, brakes and the last week's guardrail events. Anyone with `canAccessGovernance`.
 */
export async function getGovernanceOverview(
  db: Database,
  actorId: string,
  orgId: string,
  now = new Date(),
): Promise<GovernanceOverview> {
  const membership = await requirePermission(db, actorId, orgId, "read");
  if (!canAccessGovernance(membership)) {
    throw new ForbiddenError("Only administrators see the workspace's governance", "guardrails.forbidden");
  }
  const config = await getGuardrailsConfig(db, orgId);
  const [settings] = await db
    .select({
      approvalsLevel: organizationSettings.approvalsLevel,
      separateOperation: organizationSettings.separateOperation,
      keptNames: organizationSettings.keptNames,
    })
    .from(organizationSettings)
    .where(eq(organizationSettings.orgId, orgId));
  const approvalsDefault = settings?.approvalsLevel ?? DEFAULT_APPROVALS_LEVEL;

  const agentRows = await db
    .select({
      id: agents.id,
      name: agents.name,
      handle: agents.handle,
      approvalsLevel: agents.approvalsLevel,
      approvalsLevelOwn: agents.approvalsLevelOwn,
      autonomyBrakes: agents.autonomyBrakes,
      ...ACCESS_COLUMNS,
    })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), isNull(agents.deletedAt), isNull(agents.archivedAt)))
    .orderBy(agents.name);
  const visible = agentRows.filter((a) => listsAgentTo(a, actorId, membership));
  const paused = new Set(config.pause.agentIds);
  const agentLevels = visible.map((a) => ({
    id: a.id,
    name: a.name,
    handle: a.handle,
    approvalsLevel: a.approvalsLevel,
    approvalsLevelOwn: a.approvalsLevelOwn,
    effectiveLevel: a.approvalsLevelOwn ? a.approvalsLevel : approvalsDefault,
    paused: config.pause.allAgents || paused.has(a.id),
    ownerUserId: a.ownerUserId,
  }));
  const brakesSummary = visible
    .filter((a) => Object.keys(a.autonomyBrakes ?? {}).length > 0)
    .map((a) => {
      const s = autonomySettings(a.autonomyBrakes);
      return {
        agentId: a.id,
        name: a.name,
        handle: a.handle,
        costly: s.costly,
        maxUnrequested: s.maxUnrequested,
        maxPrsPerHour: s.maxPrsPerHour,
        callAgents: s.callAgents,
        project: s.project,
      };
    });

  const visibleIds = visible.map((a) => a.id);
  const rules = visibleIds.length
    ? await db
        .select({ ownerUserId: connectorConnections.ownerUserId })
        .from(approvalRules)
        .leftJoin(connectorConnections, eq(connectorConnections.id, approvalRules.connectionId))
        .where(and(eq(approvalRules.orgId, orgId), inArray(approvalRules.agentId, visibleIds)))
    : [];
  // Someone else's own connection: its tools are theirs to know of (ADR 0099 addendum), as `listApprovalRules`.
  const approvalRulesCount = rules.filter((r) => !r.ownerUserId || r.ownerUserId === actorId).length;

  const [rooms] = rowsOf<{ isolated: number; browser: number }>(
    await db.execute(sql`
      select count(*) filter (where ${channels.isolated})::int as isolated,
             count(*) filter (where ${channels.browserMode} <> 'members')::int as browser
      from ${channels}
      where ${channels.orgId} = ${orgId} and ${channels.kind} = 'channel'
        and ${channels.deletedAt} is null and ${channels.archivedAt} is null
    `),
  );

  const weekAgo = new Date(now.getTime() - 7 * 24 * 3600_000);
  const [counts] = rowsOf<Record<keyof GovernanceStats, number>>(
    await db.execute(sql`
      select count(*)::int as "totalGuardrailEvents",
             count(*) filter (where ${EVENT.dlp})::int as "dlpDetections",
             count(*) filter (where ${EVENT.dlpBlock})::int as "dlpBlocks",
             count(*) filter (where ${EVENT.dlpRedact})::int as "dlpRedactions",
             count(*) filter (where ${EVENT.domain})::int as "domainBlocks",
             count(*) filter (where ${EVENT.outbound})::int as "outboundBlocks",
             count(*) filter (where ${EVENT.injection})::int as "promptInjections",
             count(*) filter (where ${EVENT.policy})::int as "policyRefusals",
             count(*) filter (where ${EVENT.usageCap})::int as "usageCaps",
             count(*) filter (where ${EVENT.denied})::int as "approvalsDenied"
      from ${auditLog} a
      where a.org_id = ${orgId} and a.created_at >= ${weekAgo.toISOString()}::timestamptz
        and ${ANY_EVENT} and not ${EVENT.config}
    `),
  );
  const stats7d: GovernanceStats = {
    totalGuardrailEvents: Number(counts?.totalGuardrailEvents ?? 0),
    dlpDetections: Number(counts?.dlpDetections ?? 0),
    dlpBlocks: Number(counts?.dlpBlocks ?? 0),
    dlpRedactions: Number(counts?.dlpRedactions ?? 0),
    domainBlocks: Number(counts?.domainBlocks ?? 0),
    outboundBlocks: Number(counts?.outboundBlocks ?? 0),
    promptInjections: Number(counts?.promptInjections ?? 0),
    policyRefusals: Number(counts?.policyRefusals ?? 0),
    usageCaps: Number(counts?.usageCaps ?? 0),
    approvalsDenied: Number(counts?.approvalsDenied ?? 0),
  };

  const monthAgo = new Date(now.getTime() - 30 * 24 * 3600_000);
  const recent = rowsOf<{
    id: string;
    created_at: string | Date;
    action: string;
    actor_type: string;
    actor_id: string | null;
    details: Record<string, unknown>;
    outcome: string | null;
    person: string | null;
    agent: string | null;
  }>(
    await db.execute(sql`
      select a.id, a.created_at, a.action, a.actor_type, a.actor_id, a.details, a.outcome,
             u.name as person, ag.name as agent
      from ${auditLog} a
      left join ${users} u on a.actor_type = 'person' and u.id = a.actor_id
      left join ${agents} ag on a.actor_type = 'agent' and ag.org_id = a.org_id and ag.id::text = a.actor_id
      where a.org_id = ${orgId} and a.created_at >= ${monthAgo.toISOString()}::timestamptz and ${ANY_EVENT}
      order by a.id desc
      limit 20
    `),
  );
  const recentEvents: GovernanceEvent[] = recent.map((r) => {
    const details = r.details ?? {};
    const kind = eventKind(r.action, details, r.outcome);
    return {
      id: r.id,
      at: new Date(r.created_at).toISOString(),
      kind,
      action: r.action,
      actorName: r.person ?? r.agent ?? null,
      actorType: r.actor_type,
      summary: eventSummary(kind, r.action, details, actorId),
      outcome: r.outcome,
      refusal: typeof details.refusal === "string" ? details.refusal : null,
    };
  });

  return {
    config,
    canEdit: can(membership, "configure"),
    canPause: can(membership, "configure"),
    canViewAudit: can(membership, "view_audit"),
    canManageAgents: can(membership, "manage_agents"),
    canApproveActions: can(membership, "approve_actions"),
    approvalsDefault,
    agentLevels,
    approvalRulesCount,
    isolationSummary: {
      separateOperation: settings?.separateOperation ?? false,
      keptNamesCount: settings?.keptNames?.length ?? 0,
      isolatedChannelsCount: Number(rooms?.isolated ?? 0),
      restrictedBrowserChannelsCount: Number(rooms?.browser ?? 0),
    },
    brakesSummary,
    stats7d,
    recentEvents,
  };
}
