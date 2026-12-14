import { createRoute, z } from "@hono/zod-openapi";
import {
  getAgentUsageCapsView,
  getUsageCapsView,
  MAX_CAP_TOKENS,
  MAX_CAP_USD,
  MAX_USAGE_CAP_ALERT_PERCENTS,
  setAgentUsageCaps,
  setUsageCaps,
} from "@talos/engine/usage-caps";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Usage"];

const CapLimitsSchema = z
  .object({
    dailyUsd: z.number().finite().min(0).max(MAX_CAP_USD).nullish(),
    monthlyUsd: z.number().finite().min(0).max(MAX_CAP_USD).nullish(),
    dailyTokens: z.number().int().min(0).max(MAX_CAP_TOKENS).nullish(),
    monthlyTokens: z.number().int().min(0).max(MAX_CAP_TOKENS).nullish(),
  })
  .strict()
  .openapi("UsageCapLimits");

const CapLimitsOutput = z.object({
  dailyUsd: z.number().optional(),
  monthlyUsd: z.number().optional(),
  dailyTokens: z.number().optional(),
  monthlyTokens: z.number().optional(),
});

const CapStateSchema = z
  .object({
    id: z.string(),
    scope: z.enum(["workspace", "agent"]),
    agentId: z.string().nullable(),
    period: z.enum(["day", "month"]),
    periodKey: z.string(),
    unit: z.enum(["usd", "tokens"]),
    used: z.number(),
    limit: z.number(),
    percent: z.number(),
    warn: z.boolean(),
    reached: z.boolean(),
    resetsAt: z.string(),
  })
  .openapi("UsageCapState");

const BucketSchema = z.object({
  today: z.object({ usd: z.number().optional(), tokens: z.number() }),
  month: z.object({ usd: z.number().optional(), tokens: z.number() }),
});

const AlertPercentsSchema = z
  .array(z.number().int().min(1).max(99))
  .max(MAX_USAGE_CAP_ALERT_PERCENTS)
  .openapi({ description: "Sorted unique alert percentage thresholds in 1..99 (max 5)." });

const UsageCapsViewSchema = z
  .object({
    stops: z.enum(["unattended", "everything"]),
    money: z.boolean(),
    canEdit: z.boolean(),
    alertPercents: z.array(z.number().int().min(1).max(99)),
    workspace: CapLimitsOutput,
    agents: z.record(z.string(), CapLimitsOutput),
    totals: BucketSchema,
    agentTotals: z.record(z.string(), BucketSchema),
    states: z.array(CapStateSchema),
    blockedUnattended: CapStateSchema.nullable(),
    blockedEverything: CapStateSchema.nullable(),
  })
  .openapi("UsageCapsView");

const AgentUsageCapsViewSchema = z
  .object({
    agentId: z.uuid(),
    stops: z.enum(["unattended", "everything"]),
    money: z.boolean(),
    canEdit: z.boolean(),
    alertPercents: z.array(z.number().int().min(1).max(99)),
    limits: CapLimitsOutput,
    totals: BucketSchema,
    states: z.array(CapStateSchema),
    workspaceBlocking: CapStateSchema.nullable(),
    blockedUnattended: CapStateSchema.nullable(),
    blockedEverything: CapStateSchema.nullable(),
  })
  .openapi("AgentUsageCapsView");

const SetUsageCapsBody = z
  .object({
    stops: z.enum(["unattended", "everything"]).optional(),
    workspace: CapLimitsSchema.optional(),
    agents: z.record(z.string(), CapLimitsSchema).optional(),
    alertPercents: AlertPercentsSchema.nullish(),
  })
  .strict();

const AgentParams = OrgParams.extend({ agentId: z.uuid() });

/**
 * Daily and monthly usage caps in USD or tokens, per workspace and per agent (docs/adr/doug-0134-usage-caps.md).
 * Any member may read non-monetary token caps; USD values and editing require `configure` + `view_usage`.
 */
export function usageCapsRoutes(deps: AppDeps) {
  const { db } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/usage/caps",
      tags,
      security,
      summary: "Workspace and agent daily/monthly usage caps and current UTC progress",
      request: { params: OrgParams },
      responses: { 200: json(UsageCapsViewSchema), ...errors },
    }),
    async (c) => c.json(await getUsageCapsView(db, c.get("user").id, c.req.valid("param").orgId), 200),
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/usage/caps",
      tags,
      security,
      summary: "Configure workspace daily/monthly usage caps and enforcement mode",
      request: { params: OrgParams, body: body(SetUsageCapsBody) },
      responses: { 200: json(UsageCapsViewSchema), ...errors },
    }),
    async (c) => c.json(await setUsageCaps(db, c.get("user").id, c.req.valid("param").orgId, c.req.valid("json")), 200),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/agents/{agentId}/usage/caps",
      tags,
      security,
      summary: "One agent's daily/monthly usage caps and current UTC progress",
      request: { params: AgentParams },
      responses: { 200: json(AgentUsageCapsViewSchema), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await getAgentUsageCapsView(db, c.get("user").id, orgId, agentId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/agents/{agentId}/usage/caps",
      tags,
      security,
      summary: "Configure an agent's daily/monthly usage caps",
      request: { params: AgentParams, body: body(CapLimitsSchema) },
      responses: { 200: json(AgentUsageCapsViewSchema), ...errors },
    }),
    async (c) => {
      const { orgId, agentId } = c.req.valid("param");
      return c.json(await setAgentUsageCaps(db, c.get("user").id, orgId, agentId, c.req.valid("json")), 200);
    },
  );

  return app;
}
