import { createRoute, z } from "@hono/zod-openapi";
import {
  cancelAccessReview,
  listOperationalIncidents,
  OPERATIONAL_INCIDENT_KINDS,
  OPERATIONAL_INCIDENT_STATUSES,
  refreshAccessReview,
} from "@talos/engine";
import { requireGovernanceReader } from "@talos/engine/ai-governance/access";
import {
  ACCESS_REVIEW_BATCH_MAX,
  ACCESS_REVIEW_CADENCES,
  accessReviewCadence,
  closeAccessReview,
  decideAccessReviewItem,
  decideAccessReviewItems,
  getAccessReview,
  listAccessReviews,
  openAccessReview,
  setAccessReviewCadence,
} from "@talos/engine/ai-governance/access-reviews";
import {
  IMPACT_QUESTIONS,
  listImpactAssessments,
  REVIEW_DAYS_MAX,
  REVIEW_DAYS_MIN,
  REVIEW_EVERY_DAYS,
  saveImpactAssessment,
} from "@talos/engine/ai-governance/assessments";
import { DATA_CLASSES } from "@talos/engine/ai-governance/data-classes";
import { providerDataFlows } from "@talos/engine/ai-governance/data-flows";
import {
  createAiIncident,
  INCIDENT_LIMITS,
  INCIDENT_SEVERITIES,
  INCIDENT_STATUSES,
  listAiIncidents,
  updateAiIncident,
} from "@talos/engine/ai-governance/incidents";
import { aiInventory, aiSystemCard } from "@talos/engine/ai-governance/inventory";
import { humanOversight, OVERSIGHT_MONTHS_MAX } from "@talos/engine/ai-governance/oversight";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";
import { ApprovalsLevel } from "./schemas";

const tags = ["AI governance"];

// The words of `packages/engine/src/ai-governance/` (docs/adr/doug-0152-auditable-ai-governance.md, part 2).
const DataClass = z.enum(DATA_CLASSES).openapi("AiDataClass");
const RiskTier = z.enum(["low", "medium", "high"]).openapi("AiRiskTier");
const Severity = z.enum(INCIDENT_SEVERITIES).openapi("AiIncidentSeverity");
const IncidentStatus = z.enum(INCIDENT_STATUSES).openapi("AiIncidentStatus");
const OperationalIncidentKind = z.enum(OPERATIONAL_INCIDENT_KINDS).openapi("OperationalIncidentKind");
const OperationalIncidentStatus = z.enum(OPERATIONAL_INCIDENT_STATUSES).openapi("OperationalIncidentStatus");

const Reach = z.object({
  hash: z.string(),
  classes: z.array(DataClass),
  connections: z
    .array(z.string())
    .openapi({ description: "Connection ids and `scope:<name>` of sensitive built-ins." }),
});

const ConnectionGrant = z.object({
  connectionId: z.string(),
  kind: z.enum(["connector", "mail", "database"]),
  connector: z.string().nullable(),
  label: z.string(),
  scopes: z.array(z.string()),
  classes: z.array(DataClass),
  revoked: z.boolean(),
});

const AssessmentSummary = z.object({
  id: z.string(),
  riskTier: RiskTier,
  reviewEveryDays: z.number().int(),
  assessedAt: z.string(),
  assessedBy: z.string(),
  reviewDueAt: z.string(),
  overdue: z.boolean(),
  reachGrew: z.boolean(),
});

const AiSystemSummarySchema = z
  .object({
    agentId: z.string(),
    name: z.string(),
    handle: z.string(),
    role: z.string(),
    model: z.string().nullable(),
    provider: z.string().nullable(),
    brain: z.enum(["api", "computer", "plan"]),
    brainKind: z.string(),
    credentialSource: z.enum(["own_key", "platform", "plan", "computer_sign_in"]),
    credentialLabel: z.string().nullable(),
    connections: z.array(ConnectionGrant),
    builtinScopes: z.array(z.string()),
    dataClasses: z.array(DataClass).openapi({ description: "What its grants reach, not what it read." }),
    owner: z.object({ userId: z.string(), name: z.string() }).nullable(),
    approvals: z.object({ level: ApprovalsLevel, own: z.boolean(), neverAskReason: z.string().nullable() }),
    riskTier: z.enum(["low", "medium", "high", "unassessed"]),
    assessment: AssessmentSummary.nullable(),
    lastReviewAt: z.string().nullable(),
    reach: Reach,
  })
  .openapi("AiSystemSummary");

const AiSystemCardSchema = AiSystemSummarySchema.extend({
  history: z.array(
    z.object({
      id: z.string(),
      at: z.string(),
      action: z.string(),
      actorType: z.string(),
      actorId: z.string().nullable(),
      actorName: z.string().nullable(),
      details: z.record(z.string(), z.unknown()),
    }),
  ),
}).openapi("AiSystemCard");

const Assessment = z
  .object({
    id: z.string(),
    agentId: z.string(),
    answers: z.record(z.string(), z.boolean()),
    riskTier: RiskTier,
    score: z.number().int(),
    reviewEveryDays: z.number().int(),
    assessedBy: z.string(),
    assessedAt: z.string(),
  })
  .openapi("AiImpactAssessment");

const Questionnaire = z
  .object({
    questions: z.array(z.object({ id: z.string(), weight: z.number().int() })),
    reviewEveryDays: z.object({ low: z.number().int(), medium: z.number().int(), high: z.number().int() }),
    reviewDaysMin: z.number().int(),
    reviewDaysMax: z.number().int(),
  })
  .openapi("AiImpactQuestionnaire");

const ReviewSummary = z
  .object({
    id: z.string(),
    period: z.string(),
    status: z.enum(["open", "done", "cancelled"]),
    openedAt: z.string(),
    openedBy: z.string().nullable().openapi({ description: "Null: opened by the system on its cadence." }),
    closedAt: z.string().nullable(),
    closedBy: z.string().nullable(),
    items: z.number().int(),
    decided: z.number().int(),
    cut: z.number().int(),
  })
  .openapi("AccessReviewSummary");

const ReviewItem = z
  .object({
    id: z.string(),
    agentId: z.string(),
    agentName: z.string(),
    connectionId: z.string().nullable(),
    connectionLabel: z.string().nullable(),
    connectionKind: z.enum(["connector", "mail", "database"]).nullable(),
    connector: z.string().nullable(),
    scope: z.string(),
    decision: z.enum(["keep", "cut"]).nullable(),
    decidedBy: z.string().nullable(),
    decidedAt: z.string().nullable(),
    canDecide: z.boolean(),
    cuttable: z.boolean().openapi({ description: "False: changed on the agent's page (the right hand, mailboxes)." }),
    currentlyGranted: z.boolean().openapi({ description: "Whether the agent still effectively holds this grant now." }),
  })
  .openapi("AccessReviewItem");

const OversightSchema = z
  .object({
    months: z.array(z.string()),
    agents: z.array(z.object({ agentId: z.string(), name: z.string(), handle: z.string() })),
    rows: z.array(
      z.object({
        agentId: z.string(),
        month: z.string(),
        sensitive: z.number().int(),
        decidedByPerson: z.number().int(),
        share: z.number().nullable(),
      }),
    ),
    neverAsk: z.array(
      z.object({
        agentId: z.string(),
        name: z.string(),
        handle: z.string(),
        reason: z.string().nullable(),
        exception: z.boolean(),
      }),
    ),
  })
  .openapi("AiHumanOversight");

const DataFlows = z
  .object({
    months: z.array(z.string()),
    flows: z.array(
      z.object({
        month: z.string(),
        provider: z.string(),
        calls: z.number().int(),
        agentIds: z.array(z.string()),
        reachableClasses: z.array(DataClass).openapi({
          description: "Data the agents that used this provider can reach today: never a reading of what was sent.",
        }),
      }),
    ),
  })
  .openapi("AiProviderDataFlows");

const IncidentLink = z.object({ auditId: z.uuid().nullable(), operationId: z.uuid().nullable() });

const Incident = z
  .object({
    id: z.string(),
    title: z.string(),
    severity: Severity,
    status: IncidentStatus,
    cause: z.string(),
    fix: z.string(),
    prevention: z.string(),
    system: z.boolean(),
    openedBy: z.string().nullable(),
    openedAt: z.string(),
    closedBy: z.string().nullable(),
    closedAt: z.string().nullable(),
    updatedAt: z.string(),
    links: z.array(IncidentLink),
  })
  .openapi("AiIncident");

const OperationalIncident = z
  .object({
    id: z.string(),
    agentId: z.string(),
    agentName: z.string().nullable(),
    kind: OperationalIncidentKind,
    errorCode: z.string().nullable(),
    summary: z.string(),
    status: OperationalIncidentStatus,
    retryCount: z.number().int(),
    createdAt: z.string(),
    resolvedAt: z.string().nullable(),
  })
  .openapi("OperationalIncident");

const OperationalIncidentsSummary = z
  .object({
    recentTotal: z.number().int(),
    openCount: z.number().int(),
    windowDays: z.number().int(),
  })
  .openapi("OperationalIncidentsSummary");

const text = z.string().max(INCIDENT_LIMITS.text);
const IncidentPatch = z
  .object({
    title: z.string().max(INCIDENT_LIMITS.title).optional(),
    severity: Severity.optional(),
    status: IncidentStatus.optional(),
    cause: text.optional(),
    fix: text.optional(),
    prevention: text.optional(),
    links: z.array(IncidentLink).max(INCIDENT_LIMITS.links).optional(),
  })
  .strict();
const IncidentBody = IncidentPatch.extend({ title: z.string().min(1).max(INCIDENT_LIMITS.title), severity: Severity });

const MonthsQuery = z.object({ months: z.coerce.number().int().min(1).max(OVERSIGHT_MONTHS_MAX).optional() });
const AgentParams = OrgParams.extend({ agentId: z.uuid() });
const ReviewParams = OrgParams.extend({ reviewId: z.uuid() });
const ItemParams = OrgParams.extend({ itemId: z.uuid() });
const IncidentParams = OrgParams.extend({ incidentId: z.uuid() });
const path = (rest: string) => `/organizations/{orgId}/ai-governance${rest}`;

/**
 * Settings › Governance's Inventário, Revisões and Incidentes (docs/adr/doug-0152-auditable-ai-governance.md, part 2).
 * Reads are the governance hub's (`canAccessGovernance`); what touches one agent asks the agent-rights helpers; the
 * register, opening and closing reviews and the cadence are owners' and administrators'.
 */
export function aiGovernanceRoutes(deps: AppDeps) {
  const { db } = deps;
  const pubsub = deps.adapters.pubsub;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: path("/inventory"),
      tags,
      security,
      summary: "Every agent as an AI system: model, provider, key, reach, owner, approvals, risk and last review",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ systems: z.array(AiSystemSummarySchema) })), ...errors },
    }),
    async (c) => c.json({ systems: await aiInventory(db, c.get("user").id, c.req.valid("param").orgId) }, 200),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: path("/agents/{agentId}"),
      tags,
      security,
      summary: "One agent's AI system card, with its change history from the audit trail",
      request: { params: AgentParams },
      responses: { 200: json(AiSystemCardSchema), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await aiSystemCard(db, c.get("user").id, orgId, agentId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: path("/questionnaire"),
      tags,
      security,
      summary: "The impact assessment's questions and the review cadence each tier starts with",
      request: { params: OrgParams },
      responses: { 200: json(Questionnaire), ...errors },
    }),
    async (c) => {
      await requireGovernanceReader(db, c.get("user").id, c.req.valid("param").orgId);
      return c.json(
        {
          questions: IMPACT_QUESTIONS.map((q) => ({ id: q.id, weight: q.weight })),
          reviewEveryDays: REVIEW_EVERY_DAYS,
          reviewDaysMin: REVIEW_DAYS_MIN,
          reviewDaysMax: REVIEW_DAYS_MAX,
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: path("/agents/{agentId}/assessments"),
      tags,
      security,
      summary: "One agent's impact assessments, newest first",
      request: { params: AgentParams },
      responses: { 200: json(z.object({ assessments: z.array(Assessment) })), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json({ assessments: await listImpactAssessments(db, c.get("user").id, orgId, agentId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: path("/agents/{agentId}/assessments"),
      tags,
      security,
      summary: "Assess an agent (who manages it): every question answered; the tier is scored by the server",
      request: {
        params: AgentParams,
        body: body(
          z
            .object({
              answers: z.record(z.string(), z.boolean()),
              reviewEveryDays: z.number().int().min(REVIEW_DAYS_MIN).max(REVIEW_DAYS_MAX).nullable().optional(),
            })
            .strict(),
        ),
      },
      responses: { 201: json(Assessment, "Saved"), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await saveImpactAssessment(db, c.get("user").id, orgId, agentId, c.req.valid("json")), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: path("/oversight"),
      tags,
      security,
      summary: 'Share of sensitive actions a person decided, by agent and month, and the agents on "Nunca perguntar"',
      request: { params: OrgParams, query: MonthsQuery },
      responses: { 200: json(OversightSchema), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await humanOversight(db, c.get("user").id, orgId, c.req.valid("query")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: path("/data-flows"),
      tags,
      security,
      summary: "Which provider served which agents each month, and the data those agents can reach",
      request: { params: OrgParams, query: MonthsQuery },
      responses: { 200: json(DataFlows), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await providerDataFlows(db, c.get("user").id, orgId, c.req.valid("query")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: path("/access-reviews"),
      tags,
      security,
      summary: "The workspace's access reviews, newest first, and how many months apart they open",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            reviews: z.array(ReviewSummary),
            everyMonths: z.number().int().openapi({ description: "0: none opens on its own." }),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const reviews = await listAccessReviews(db, c.get("user").id, orgId);
      return c.json({ reviews, everyMonths: await accessReviewCadence(db, orgId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: path("/access-reviews"),
      tags,
      security,
      summary: "Open an access review now (owners and administrators): one item per agent grant",
      request: { params: OrgParams },
      responses: { 201: json(ReviewSummary, "Opened"), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await openAccessReview({ db, pubsub }, c.get("user").id, orgId), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: path("/access-review-cadence"),
      tags,
      security,
      summary: "How many months apart access reviews open (owners and administrators); 0 opens none on its own",
      request: {
        params: OrgParams,
        body: body(
          z
            .object({
              everyMonths: z
                .number()
                .int()
                .refine((n) => (ACCESS_REVIEW_CADENCES as readonly number[]).includes(n)),
            })
            .strict(),
        ),
      },
      responses: { 200: json(z.object({ everyMonths: z.number().int() })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const everyMonths = await setAccessReviewCadence(db, c.get("user").id, orgId, c.req.valid("json").everyMonths);
      return c.json({ everyMonths }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: path("/access-reviews/{reviewId}"),
      tags,
      security,
      summary: "One access review with the grants of the agents the caller sees",
      request: { params: ReviewParams },
      responses: { 200: json(z.object({ review: ReviewSummary, items: z.array(ReviewItem) })), ...errors },
    }),
    async (c) => {
      const { orgId, reviewId } = c.req.valid("param");
      return c.json(await getAccessReview(db, c.get("user").id, orgId, reviewId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: path("/access-reviews/{reviewId}/refresh"),
      tags,
      security,
      summary: "Sync an open access review with current effective grants (owners and administrators)",
      request: { params: ReviewParams },
      responses: {
        200: json(
          z.object({
            review: ReviewSummary,
            items: z.array(ReviewItem),
            added: z.number().int(),
            removed: z.number().int(),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, reviewId } = c.req.valid("param");
      return c.json(await refreshAccessReview(db, c.get("user").id, orgId, reviewId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: path("/access-reviews/{reviewId}/cancel"),
      tags,
      security,
      summary: "Cancel an open access review so a fresh one can be opened (owners and administrators)",
      request: { params: ReviewParams },
      responses: { 200: json(ReviewSummary), ...errors },
    }),
    async (c) => {
      const { orgId, reviewId } = c.req.valid("param");
      return c.json(await cancelAccessReview(db, c.get("user").id, orgId, reviewId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: path("/access-reviews/{reviewId}/decide-batch"),
      tags,
      security,
      summary: "Keep or cut several grants of an open review at once (who manages their agents)",
      request: {
        params: ReviewParams,
        body: body(
          z
            .object({
              itemIds: z.array(z.uuid()).min(1).max(ACCESS_REVIEW_BATCH_MAX),
              decision: z.enum(["keep", "cut"]),
            })
            .strict(),
        ),
      },
      responses: {
        200: json(
          z.object({
            review: ReviewSummary,
            items: z.array(ReviewItem),
            decided: z.number().int(),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, reviewId } = c.req.valid("param");
      return c.json(await decideAccessReviewItems(db, c.get("user").id, orgId, reviewId, c.req.valid("json")), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: path("/access-reviews/{reviewId}/close"),
      tags,
      security,
      summary: "Close an access review once every grant is decided (owners and administrators)",
      request: { params: ReviewParams },
      responses: { 200: json(ReviewSummary), ...errors },
    }),
    async (c) => {
      const { orgId, reviewId } = c.req.valid("param");
      return c.json(await closeAccessReview(db, c.get("user").id, orgId, reviewId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: path("/access-review-items/{itemId}"),
      tags,
      security,
      summary: "Keep or cut one grant (who manages its agent): cut takes the grant off the agent",
      request: { params: ItemParams, body: body(z.object({ decision: z.enum(["keep", "cut"]) }).strict()) },
      responses: { 200: json(ReviewItem), ...errors },
    }),
    async (c) => {
      const { orgId, itemId } = c.req.valid("param");
      const { decision } = c.req.valid("json");
      return c.json(await decideAccessReviewItem(db, c.get("user").id, orgId, itemId, decision), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: path("/incidents"),
      tags,
      security,
      summary: "The workspace's formal AI incident register and automatic operational incidents",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            incidents: z.array(Incident),
            operationalIncidents: z.array(OperationalIncident),
            operationalSummary: OperationalIncidentsSummary,
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const userId = c.get("user").id;
      const { orgId } = c.req.valid("param");
      const [incidents, operational] = await Promise.all([
        listAiIncidents(db, userId, orgId),
        listOperationalIncidents(db, userId, orgId),
      ]);
      return c.json({ incidents, ...operational }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: path("/incidents"),
      tags,
      security,
      summary: "File an AI incident (owners and administrators)",
      request: { params: OrgParams, body: body(IncidentBody) },
      responses: { 201: json(Incident, "Filed"), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await createAiIncident(db, c.get("user").id, orgId, c.req.valid("json")), 201);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: path("/incidents/{incidentId}"),
      tags,
      security,
      summary: "Change an AI incident (owners and administrators): links given are added",
      request: { params: IncidentParams, body: body(IncidentPatch) },
      responses: { 200: json(Incident), ...errors },
    }),
    async (c) => {
      const { orgId, incidentId } = c.req.valid("param");
      return c.json(await updateAiIncident(db, c.get("user").id, orgId, incidentId, c.req.valid("json")), 200);
    },
  );

  return app;
}
