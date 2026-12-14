import { createRoute, z } from "@hono/zod-openapi";
import { listOrgApprovalRules, removeOrgApprovalRule } from "@talos/engine/approval-rules";
import { DATA_CATALOG_LIMITS, listDataSources, setDataCatalogEntry } from "@talos/engine/data-catalog";
import { getDataFoundation } from "@talos/engine/data-foundation";
import { ForbiddenError } from "@talos/engine/errors";
import {
  canAccessGovernance,
  GUARDRAIL_LIMITS,
  getGovernanceOverview,
  getGuardrailsConfig,
  setAgentPaused,
  setWorkspacePause,
  updateGuardrailPolicies,
} from "@talos/engine/guardrails";
import { scanDlpText } from "@talos/engine/guardrails-dlp";
import { requirePermission } from "@talos/engine/organizations";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";
import { ApprovalsLevel } from "./schemas";

const tags = ["Governance"];

// The words of `guardrails.ts` (docs/adr/doug-0136-guardrails-and-governance.md), spelled out for OpenAPI.
const DomainPolicyMode = z.enum(["off", "denylist", "allowlist"]).openapi("DomainPolicyMode");
const DlpMode = z.enum(["off", "audit", "approve", "block", "redact"]).openapi("DlpMode", {
  description:
    "`audit` records what was found, `approve` asks a person first, `block` refuses the call, `redact` sends it with each match replaced.",
});
const DlpScope = z.enum(["outbound", "all_tools"]).openapi("DlpScope");
const CodeExecApprovalScope = z.enum(["all", "host_and_risky"]).openapi("CodeExecApprovalScope");
const MandatoryApprovalCategory = z
  .enum(["external_send", "delete", "deploy", "code_exec", "browser_act", "financial"])
  .openapi("MandatoryApprovalCategory");
const DlpDetector = z.enum(["cpf", "cnpj", "creditCard", "email", "phoneBr", "pixKey", "customTerm"]);

const DlpDetectors = z.object({
  cpf: z.boolean(),
  cnpj: z.boolean(),
  creditCard: z.boolean(),
  email: z.boolean(),
  phoneBr: z.boolean(),
  pixKey: z.boolean(),
});

const AiSourcesPolicySchema = z
  .object({
    allowSubscriptions: z.boolean(),
    allowFreeModels: z.boolean(),
    blockPaidApis: z.boolean(),
  })
  .openapi("AiSourcesPolicy");

const WorkspaceGuardrailsConfigSchema = z
  .object({
    pause: z.object({
      autonomy: z.boolean(),
      allAgents: z.boolean(),
      agentIds: z.array(z.string()),
      reason: z.string().nullable(),
      updatedAt: z.string().nullable(),
      updatedByUserId: z.string().nullable(),
    }),
    domains: z.object({ mode: DomainPolicyMode, list: z.array(z.string()) }),
    outbound: z.object({
      emailDomainsMode: DomainPolicyMode,
      emailDomains: z.array(z.string()),
      whatsappMode: DomainPolicyMode,
      whatsappNumbers: z.array(z.string()),
    }),
    requireApproval: z.object({
      categories: z.array(MandatoryApprovalCategory),
      tools: z.array(z.string()),
      overrideNeverAsk: z.boolean(),
      codeExecScope: CodeExecApprovalScope,
    }),
    dlp: z.object({ mode: DlpMode, detectors: DlpDetectors, customTerms: z.array(z.string()), scope: DlpScope }),
    aiSources: AiSourcesPolicySchema,
  })
  .openapi("WorkspaceGuardrailsConfig");

const GovernanceStatsSchema = z.object({
  totalGuardrailEvents: z.number(),
  dlpDetections: z.number(),
  dlpBlocks: z.number(),
  dlpRedactions: z.number(),
  domainBlocks: z.number(),
  outboundBlocks: z.number(),
  promptInjections: z.number(),
  policyRefusals: z.number(),
  usageCaps: z.number(),
  approvalsDenied: z.number(),
});

const GovernanceOverviewSchema = z
  .object({
    config: WorkspaceGuardrailsConfigSchema,
    canEdit: z.boolean(),
    canPause: z.boolean(),
    canViewAudit: z.boolean(),
    canManageAgents: z.boolean(),
    canApproveActions: z.boolean(),
    approvalsDefault: ApprovalsLevel,
    agentLevels: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        handle: z.string(),
        approvalsLevel: ApprovalsLevel,
        approvalsLevelOwn: z.boolean(),
        effectiveLevel: ApprovalsLevel,
        paused: z.boolean(),
        ownerUserId: z.string().nullable(),
      }),
    ),
    approvalRulesCount: z.number(),
    isolationSummary: z.object({
      separateOperation: z.boolean(),
      keptNamesCount: z.number(),
      isolatedChannelsCount: z.number(),
      restrictedBrowserChannelsCount: z.number(),
    }),
    brakesSummary: z.array(
      z.object({
        agentId: z.string(),
        name: z.string(),
        handle: z.string(),
        costly: z.string(),
        maxUnrequested: z.number(),
        maxPrsPerHour: z.number(),
        callAgents: z.string(),
        project: z.string(),
      }),
    ),
    stats7d: GovernanceStatsSchema,
    recentEvents: z.array(
      z.object({
        id: z.string(),
        at: z.string(),
        kind: z.string(),
        action: z.string(),
        actorName: z.string().nullable(),
        actorType: z.string(),
        summary: z.string(),
        outcome: z.string().nullable(),
        refusal: z.string().nullable(),
      }),
    ),
  })
  .openapi("GovernanceOverview");

// The data catalog and the 15 Data Foundation protocols (docs/adr/doug-0152-data-foundation.md).
const DataClassification = z.enum(["publica", "interna", "confidencial", "sensivel"]).openapi("DataClassification", {
  description:
    "`confidencial`: answers masked before any model reads them. `sensivel`: masked, and every call waits for a person.",
});
const DataSourceKind = z.enum(["connection", "database"]).openapi("DataSourceKind");
const DataDictionaryTerm = z.object({
  term: z.string().max(DATA_CATALOG_LIMITS.term),
  meaning: z.string().max(DATA_CATALOG_LIMITS.meaning),
});
const DataCatalogEntrySchema = z
  .object({
    kind: DataSourceKind,
    sourceId: z.string(),
    domain: z.string(),
    ownerUserId: z.string().nullable(),
    classification: DataClassification.nullable(),
    description: z.string(),
    dictionary: z.array(DataDictionaryTerm),
    retentionDays: z.number().nullable(),
    updatedAt: z.string(),
    updatedByUserId: z.string().nullable(),
  })
  .openapi("DataCatalogEntry");
const DataSourceSchema = z
  .object({
    kind: DataSourceKind,
    sourceId: z.string(),
    label: z.string(),
    service: z.string(),
    entry: DataCatalogEntrySchema.nullable(),
  })
  .openapi("DataSource");
const DataCatalogPatchSchema = z
  .object({
    domain: z.string().max(DATA_CATALOG_LIMITS.domain).optional(),
    ownerUserId: z.string().min(1).nullable().optional(),
    classification: DataClassification.nullable().optional(),
    description: z.string().max(DATA_CATALOG_LIMITS.description).optional(),
    dictionary: z.array(DataDictionaryTerm).max(DATA_CATALOG_LIMITS.terms).optional(),
    retentionDays: z.number().int().min(1).max(DATA_CATALOG_LIMITS.retentionDays).nullable().optional(),
  })
  .strict()
  .openapi("DataCatalogPatch");
const DataFoundationSchema = z
  .object({
    items: z.array(
      z.object({
        protocol: z.string(),
        number: z.number(),
        status: z.enum(["active", "partial", "gap"]),
        facts: z.record(z.string(), z.union([z.number(), z.string()])),
      }),
    ),
    sources: z.number(),
    cataloged: z.number(),
    windowDays: z.number(),
    generatedAt: z.string(),
  })
  .openapi("DataFoundation");
const SourceParams = z.object({ orgId: z.string(), kind: DataSourceKind, sourceId: z.string() });

// Request bodies: shapes and bounds only; `updateGuardrailPolicies` normalizes the entries and holds the limits.
const entries = (max: number, length: number) => z.array(z.string().max(length)).max(max);

const DlpConfigPatchSchema = z
  .object({
    mode: DlpMode.optional(),
    detectors: DlpDetectors.partial().strict().optional(),
    customTerms: entries(GUARDRAIL_LIMITS.customTerms * 2, GUARDRAIL_LIMITS.customTermLength).optional(),
    scope: DlpScope.optional(),
  })
  .strict()
  .openapi("DlpConfigPatch");

const GuardrailsPolicyPatchSchema = z
  .object({
    domains: z
      .object({ mode: DomainPolicyMode.optional(), list: entries(GUARDRAIL_LIMITS.domains * 2, 2048).optional() })
      .strict()
      .optional(),
    outbound: z
      .object({
        emailDomainsMode: DomainPolicyMode.optional(),
        emailDomains: entries(GUARDRAIL_LIMITS.emailDomains * 2, 2048).optional(),
        whatsappMode: DomainPolicyMode.optional(),
        whatsappNumbers: entries(GUARDRAIL_LIMITS.whatsappNumbers * 2, 64).optional(),
      })
      .strict()
      .optional(),
    requireApproval: z
      .object({
        categories: z.array(MandatoryApprovalCategory).max(12).optional(),
        tools: entries(GUARDRAIL_LIMITS.tools * 2, GUARDRAIL_LIMITS.toolLength).optional(),
        overrideNeverAsk: z.boolean().optional(),
        codeExecScope: CodeExecApprovalScope.optional(),
      })
      .strict()
      .optional(),
    dlp: DlpConfigPatchSchema.optional(),
    aiSources: AiSourcesPolicySchema.partial().strict().optional(),
  })
  .strict()
  .openapi("GuardrailsPolicyPatch");

const reason = z.string().max(GUARDRAIL_LIMITS.reasonLength).nullable().optional();

const WorkspacePauseBody = z
  .object({
    autonomy: z.boolean().optional().openapi({ description: "Pauses the work nobody is behind (routines, rondas)." }),
    allAgents: z.boolean().optional().openapi({ description: "Pauses every agent." }),
    reason,
    cancelRunning: z.boolean().optional().openapi({ description: "Also stops what runs in that scope now." }),
  })
  .strict();

const AgentPauseBody = z.object({ paused: z.boolean(), reason, cancelRunning: z.boolean().optional() }).strict();

const PauseResultSchema = z
  .object({ config: WorkspaceGuardrailsConfigSchema, canceledRuns: z.number().int() })
  .openapi("GuardrailsPauseResult");

const OrgApprovalRuleSchema = z
  .object({
    id: z.string(),
    agentId: z.string(),
    agentName: z.string(),
    agentHandle: z.string(),
    connectionId: z.string().nullable().openapi({ description: "Null: a command on the agent's computer." }),
    server: z.string().nullable(),
    tool: z.string(),
    toolLabel: z.string(),
    action: z.string().openapi({ description: "The wrapped action; empty: the tool itself." }),
    createdByUserId: z.string().nullable(),
    createdByName: z.string().nullable(),
    createdAt: z.string(),
  })
  .openapi("OrgApprovalRule");

const DlpTestBody = z
  .object({
    text: z.string().max(50_000),
    dlp: DlpConfigPatchSchema.optional().openapi({ description: "Tried over the saved settings, never saved." }),
  })
  .strict();

const DlpTestResultSchema = z
  .object({
    matched: z.boolean(),
    findings: z.array(
      z.object({
        detector: DlpDetector,
        count: z.number().int(),
        samplesMasked: z.array(z.string()).openapi({ description: "Masked samples only, never the raw value." }),
      }),
    ),
    redacted: z.string(),
  })
  .openapi("DlpTestResult");

const AgentParams = OrgParams.extend({ agentId: z.uuid() });
const RuleParams = OrgParams.extend({ ruleId: z.uuid() });

/**
 * Settings › Governance (docs/adr/doug-0136-guardrails-and-governance.md): the overview, the policies, the kill switch,
 * every agent's "Aprovar sempre" rules and a DLP tester. Each check is the engine's; the tester writes nothing.
 */
export function governanceRoutes(deps: AppDeps) {
  const { db } = deps;
  const pubsub = deps.adapters.pubsub;
  const hub = deps.extras?.sandbox?.machines?.hub;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/governance",
      tags,
      security,
      summary: "The workspace's guardrails, approval levels, isolation, brakes and last week's guardrail events",
      request: { params: OrgParams },
      responses: { 200: json(GovernanceOverviewSchema), ...errors },
    }),
    async (c) => c.json(await getGovernanceOverview(db, c.get("user").id, c.req.valid("param").orgId), 200),
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/governance/policies",
      tags,
      security,
      summary: "Change the domain, recipient, mandatory approval and DLP policies (admins)",
      request: { params: OrgParams, body: body(GuardrailsPolicyPatchSchema) },
      responses: { 200: json(WorkspaceGuardrailsConfigSchema), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await updateGuardrailPolicies(db, c.get("user").id, orgId, c.req.valid("json"), { pubsub }), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/governance/pause",
      tags,
      security,
      summary: "Pause or resume autonomous work or every agent (admins)",
      request: { params: OrgParams, body: body(WorkspacePauseBody) },
      responses: { 200: json(PauseResultSchema), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await setWorkspacePause(db, c.get("user").id, orgId, c.req.valid("json"), { pubsub, hub }), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/governance/agents/{agentId}/pause",
      tags,
      security,
      summary: "Pause or resume one agent (admins, or who manages it)",
      request: { params: AgentParams, body: body(AgentPauseBody) },
      responses: { 200: json(PauseResultSchema), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      const done = await setAgentPaused(db, c.get("user").id, orgId, agentId, c.req.valid("json"), { pubsub, hub });
      return c.json(done, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/governance/approval-rules",
      tags,
      security,
      summary: 'Every "Aprovar sempre" rule of the agents whose approvals the caller decides or manages',
      request: { params: OrgParams },
      responses: { 200: json(z.object({ rules: z.array(OrgApprovalRuleSchema) })), ...errors },
    }),
    async (c) => {
      const rules = await listOrgApprovalRules(db, c.get("user").id, c.req.valid("param").orgId);
      return c.json({ rules }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/governance/approval-rules/{ruleId}",
      tags,
      security,
      summary: "Remove one rule: the next call of that kind asks again",
      request: { params: RuleParams },
      responses: {
        200: json(z.object({ ok: z.literal(true), agentId: z.string(), ruleId: z.string() })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, ruleId } = c.req.valid("param");
      const removed = await removeOrgApprovalRule(db, c.get("user").id, orgId, ruleId);
      return c.json({ ok: true as const, ...removed }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/governance/dlp/test",
      tags,
      security,
      summary: "Try the DLP detectors on a text: what they find and the text redacted (nothing is saved)",
      request: { params: OrgParams, body: body(DlpTestBody) },
      responses: { 200: json(DlpTestResultSchema), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const membership = await requirePermission(db, c.get("user").id, orgId, "read");
      if (!canAccessGovernance(membership)) {
        throw new ForbiddenError("Only administrators see the workspace's governance", "guardrails.forbidden");
      }
      const { text, dlp } = c.req.valid("json");
      const current = (await getGuardrailsConfig(db, orgId)).dlp;
      const merged = {
        mode: dlp?.mode ?? current.mode,
        detectors: { ...current.detectors, ...definedOf(dlp?.detectors) },
        customTerms: dlp?.customTerms ?? current.customTerms,
        scope: dlp?.scope ?? current.scope,
      };
      // Off still shows what it would find: the tester is how a person tries the detectors before turning them on.
      const result = scanDlpText(text, merged.mode === "off" ? { ...merged, mode: "redact" } : merged);
      return c.json(result, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/governance/data-foundation",
      tags,
      security,
      summary: "The 15 Data Foundation protocols against the workspace now: each one's status and facts",
      request: { params: OrgParams },
      responses: { 200: json(DataFoundationSchema), ...errors },
    }),
    async (c) => c.json(await getDataFoundation(db, c.get("user").id, c.req.valid("param").orgId), 200),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/governance/data-catalog",
      tags,
      security,
      summary: "The workspace's data sources (shared connections and databases), each with its catalog entry",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ sources: z.array(DataSourceSchema) })), ...errors },
    }),
    async (c) => c.json({ sources: await listDataSources(db, c.get("user").id, c.req.valid("param").orgId) }, 200),
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/governance/data-catalog/{kind}/{sourceId}",
      tags,
      security,
      summary: "Catalog one source: domain, responsible person, classification, dictionary and retention (admins)",
      request: { params: SourceParams, body: body(DataCatalogPatchSchema) },
      responses: { 200: json(DataCatalogEntrySchema), ...errors },
    }),
    async (c) => {
      const { orgId, kind, sourceId } = c.req.valid("param");
      return c.json(await setDataCatalogEntry(db, c.get("user").id, orgId, kind, sourceId, c.req.valid("json")), 200);
    },
  );

  return app;
}

/** The detectors a patch sets (an absent one keeps the saved value). */
function definedOf<T extends object>(o: T | undefined): Partial<T> {
  if (!o) return {};
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
