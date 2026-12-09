import { connectorOAuthApps } from "@dougbot/config";
import { composioConnectorsOf, withComposio } from "@dougbot/engine/connectors/composio";
import { connectOverHttp } from "@dougbot/engine/connectors/mcp";
import { runLocalAppRpc } from "@dougbot/engine/local-apps/rpc";
import {
  getLocalApp,
  getLocalAppDocument,
  listLocalApps,
  removeLocalApp,
  restoreStarterLocalApp,
  saveLocalApp,
  updateLocalApp,
} from "@dougbot/engine/local-apps/service";
import { LOCAL_APP_NAME_MAX } from "@dougbot/engine/local-apps/types";
import { createRoute, z } from "@hono/zod-openapi";
import type { Context } from "hono";
import { apiError } from "../../http/errors";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

/**
 * Installable Mini-Apps routes (docs/adr/doug-0133-mini-apps.md, adapted from OpenMausBot Apache-2.0).
 */
const tags = ["LocalApps"];
const localAppsOff = <C extends Context>(c: C) =>
  apiError(c, 404, "local_apps.off", "Mini-apps are disabled on this server");

const AppParams = OrgParams.extend({
  appId: z
    .string()
    .regex(/^la_[A-Za-z0-9_-]{16}$/)
    .openapi({ param: { name: "appId", in: "path" } }),
});

const LocalAppVersionSummarySchema = z.object({
  rev: z.number().int(),
  sourceVersion: z.number().int().nullable(),
  uses: z.array(z.string()),
  createdAt: z.string(),
});

const LocalAppSchema = z.object({
  id: z.string(),
  name: z.string(),
  icon: z.string().nullable(),
  sample: z.boolean(),
  artifactId: z.string().nullable(),
  channelId: z.string().nullable(),
  threadId: z.string().nullable(),
  agentId: z.string().nullable(),
  agentName: z.string().nullable(),
  ownerUserId: z.string().nullable(),
  latestRev: z.number().int(),
  activeRev: z.number().int(),
  pinnedRev: z.number().int().nullable(),
  versions: z.array(LocalAppVersionSummarySchema),
  uses: z.array(z.string()),
  chatExists: z.boolean(),
  sourceExists: z.boolean(),
  canChange: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

const LocalAppDocumentSchema = z.object({
  app: LocalAppSchema,
  rev: z.number().int(),
  html: z.string(),
  uses: z.array(z.string()),
  can: z.object({
    state: z.boolean(),
    connectors: z.boolean(),
  }),
});

const RpcResponseSchema = z.union([
  z.object({ ok: z.literal(true), result: z.unknown() }),
  z.object({ ok: z.literal(false), error: z.object({ code: z.string(), message: z.string() }) }),
]);

function rpcStatusForCode(code: string): 400 | 403 | 404 | 409 | 429 {
  switch (code) {
    case "rate_limited":
      return 429;
    case "not_found":
      return 404;
    case "not_connected":
      return 409;
    case "forbidden":
    case "tool_not_declared":
    case "agent_denied":
    case "engagement_required":
    case "sensitive_tool_refused":
      return 403;
    default:
      return 400;
  }
}

export function localAppRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  const auth = requireSession(deps.auth);
  app.use("/organizations/*", auth);

  const localAppsDeps = () => ({
    db: deps.db,
    pubsub: deps.adapters.pubsub,
    artifacts: deps.extras?.artifacts,
  });

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/local-apps",
      tags,
      security,
      summary: "List installable Mini-Apps visible in this workspace",
      request: { params: OrgParams },
      responses: {
        200: json(z.object({ apps: z.array(LocalAppSchema) })),
        ...errors,
      },
    }),
    async (c) => {
      if (!deps.config.LOCAL_APPS) return localAppsOff(c);
      const { orgId } = c.req.valid("param");
      const apps = await listLocalApps(localAppsDeps(), c.get("user").id, orgId);
      return c.json({ apps }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/local-apps",
      tags,
      security,
      summary: "Save an HTML artifact or Live Block as a workspace Mini-App",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            artifactId: z.uuid(),
            name: z.string().min(1).max(LOCAL_APP_NAME_MAX).optional(),
          }),
        ),
      },
      responses: {
        200: json(z.object({ app: LocalAppSchema, created: z.literal(false) }), "Already saved"),
        201: json(z.object({ app: LocalAppSchema, created: z.literal(true) }), "Saved"),
        ...errors,
      },
    }),
    async (c) => {
      if (!deps.config.LOCAL_APPS) return localAppsOff(c);
      const { orgId } = c.req.valid("param");
      const input = c.req.valid("json");
      const result = await saveLocalApp(localAppsDeps(), c.get("user").id, orgId, input);
      if (result.created) return c.json({ app: result.app, created: true as const }, 201);
      return c.json({ app: result.app, created: false as const }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/local-apps/{appId}",
      tags,
      security,
      summary: "Get one Mini-App",
      request: { params: AppParams },
      responses: {
        200: json(z.object({ app: LocalAppSchema })),
        ...errors,
      },
    }),
    async (c) => {
      if (!deps.config.LOCAL_APPS) return localAppsOff(c);
      const { orgId, appId } = c.req.valid("param");
      const item = await getLocalApp(localAppsDeps(), c.get("user").id, orgId, appId);
      return c.json({ app: item }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/local-apps/{appId}",
      tags,
      security,
      summary: "Rename or pin/unpin a Mini-App version",
      request: {
        params: AppParams,
        body: body(
          z.object({
            name: z.string().min(1).max(LOCAL_APP_NAME_MAX).optional(),
            pinnedRev: z.number().int().min(1).nullable().optional(),
          }),
        ),
      },
      responses: {
        200: json(z.object({ app: LocalAppSchema })),
        ...errors,
      },
    }),
    async (c) => {
      if (!deps.config.LOCAL_APPS) return localAppsOff(c);
      const { orgId, appId } = c.req.valid("param");
      const item = await updateLocalApp(localAppsDeps(), c.get("user").id, orgId, appId, c.req.valid("json"));
      return c.json({ app: item }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/local-apps/{appId}",
      tags,
      security,
      summary: "Remove a Mini-App",
      request: { params: AppParams },
      responses: {
        200: json(z.object({ removed: z.literal(true) })),
        ...errors,
      },
    }),
    async (c) => {
      if (!deps.config.LOCAL_APPS) return localAppsOff(c);
      const { orgId, appId } = c.req.valid("param");
      const out = await removeLocalApp(localAppsDeps(), c.get("user").id, orgId, appId);
      return c.json(out, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/local-apps/{appId}/restore",
      tags,
      security,
      summary: "Restore a removed starter sample Mini-App",
      request: { params: AppParams },
      responses: {
        200: json(z.object({ app: LocalAppSchema })),
        ...errors,
      },
    }),
    async (c) => {
      if (!deps.config.LOCAL_APPS) return localAppsOff(c);
      const { orgId, appId } = c.req.valid("param");
      const restored = await restoreStarterLocalApp(localAppsDeps(), c.get("user").id, orgId, appId);
      return c.json({ app: restored }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/local-apps/{appId}/document",
      tags,
      security,
      summary: "Load isolated HTML document and capabilities for a Mini-App",
      request: {
        params: AppParams,
        query: z.object({ rev: z.coerce.number().int().min(1).optional() }),
      },
      responses: {
        200: json(z.object({ document: LocalAppDocumentSchema })),
        ...errors,
      },
    }),
    async (c) => {
      if (!deps.config.LOCAL_APPS) return localAppsOff(c);
      const { orgId, appId } = c.req.valid("param");
      const { rev } = c.req.valid("query");
      const document = await getLocalAppDocument(localAppsDeps(), c.get("user").id, orgId, appId, rev);
      c.header("Cache-Control", "private, no-store");
      return c.json({ document }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/local-apps/{appId}/rpc",
      tags,
      security,
      summary: "Execute a server-gated RPC call from a Mini-App iframe",
      request: {
        params: AppParams,
        body: body(
          z.object({
            method: z.string().min(1).max(120),
            params: z.record(z.string(), z.unknown()).optional(),
            engaged: z.boolean().optional(),
          }),
        ),
      },
      responses: {
        200: json(RpcResponseSchema),
        400: json(RpcResponseSchema, "Invalid request"),
        401: errors[401],
        403: json(RpcResponseSchema, "Refused"),
        404: json(RpcResponseSchema, "Not found"),
        409: json(RpcResponseSchema, "Not connected"),
        429: json(RpcResponseSchema, "Rate limited"),
      },
    }),
    async (c) => {
      if (!deps.config.LOCAL_APPS) {
        return c.json(
          { ok: false as const, error: { code: "not_found", message: "Mini-apps are disabled on this server" } },
          404,
        );
      }
      const { orgId, appId } = c.req.valid("param");
      const req = c.req.valid("json");
      const composio = composioConnectorsOf(deps.adapters.mail);
      const out = await runLocalAppRpc(
        {
          db: deps.db,
          keyWrappers: [deps.adapters.keyWrapper, ...deps.adapters.legacyKeyWrappers],
          oauthApps: connectorOAuthApps(deps.config),
          publicUrl: deps.config.PUBLIC_URL,
          http: deps.extras?.http,
          resolveHost: deps.extras?.resolveHost,
          connect: withComposio(deps.extras?.mcpConnect ?? connectOverHttp, composio),
          composio,
          rateLimiter: deps.adapters.rateLimiter,
          artifacts: deps.extras?.artifacts,
        },
        c.get("user").id,
        orgId,
        appId,
        req,
      );
      if (out.ok) return c.json(out, 200);
      return c.json(out, rpcStatusForCode(out.error.code));
    },
  );

  return app;
}
