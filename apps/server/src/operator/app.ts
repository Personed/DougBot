import type { ComposioClient, HumanCheck, PubSub } from "@dougbot/adapters";
import type { Config } from "@dougbot/config";
import type { Database } from "@dougbot/db";
import { safeEqual } from "@dougbot/engine/crypto";
import type { MachineHub } from "@dougbot/engine/machine-hub";
import type { SessionScreening } from "@dougbot/engine/session-screening";
import { OpenAPIHono } from "@hono/zod-openapi";
import { apiError, domainErrorResponse, routeOf, validationHook } from "../http/errors";
import type { Logger } from "../logger";
import { registerOperatorAccess } from "./access";
import { registerOperatorAnalytics } from "./analytics";
import { registerOperatorBugInvites } from "./bug-invites";
import { registerOperatorClaudeAuth } from "./claude-auth";
import { registerOperatorComposioRelay } from "./composio-relay";
import { registerOperatorEvents } from "./events";
import { registerOperatorJobs } from "./jobs";
import { registerOperatorLimits } from "./limits";
import { registerOperatorLookups } from "./lookups";
import { registerOperatorMachines } from "./machines";
import { registerOperatorMarketplaceFeed } from "./marketplace-feed";
import { registerOperatorOrgs } from "./orgs";
import { registerOperatorPeople } from "./people";
import { registerOperatorRuns } from "./runs";
import { registerOperatorStanding } from "./standing";
import { registerOperatorWorkspace } from "./workspace";

/** Versioned because its caller deploys apart from this server (ADR 0056 §3). */
export const OPERATOR_API_PREFIX = "/api/operator/v1";

export interface OperatorDeps {
  db: Database;
  config: Config;
  version: string;
  log: Logger;
  /** Tells a workspace's members and admins of a change of standing (absent: nobody hears it live). */
  pubsub?: PubSub;
  /** Stops a suspended workspace's tasks on its computers. */
  hub?: MachineHub;
  /**
   * The server sends email: a workspace waiting long for its computer is told its owners will be emailed, and
   * early-access invitations can go out.
   */
  emails?: boolean;
  /** The bot check (ADR 0075), reported by `/health`; absent: `off`. */
  humanCheck?: HumanCheck | null;
  /** Screened sessions (ADR 0076), read through the review door; absent: none, so every one is a 404. */
  sessions?: Pick<SessionScreening, "segment"> | null;
  /** This server's own Composio client: a cut-off installation's accounts are deleted with it (`forget`). */
  composio?: Pick<ComposioClient, "deleteConnectedAccount"> | null;
}

/**
 * The operator API (ADR 0056): what the people who run this instance need from their own services,
 * behind a bearer token, `token` for everything or `readToken` for reads alone. Served only by its own
 * listener (`serveOperatorApi`), never by `createApp`.
 */
export function createOperatorApp(deps: OperatorDeps, token: string, readToken?: string) {
  const api = new OpenAPIHono({ defaultHook: validationHook() });
  api.openAPIRegistry.registerComponent("securitySchemes", "operator", {
    type: "http",
    scheme: "bearer",
    description:
      "This server's `OPERATOR_API_TOKEN`. Or its `OPERATOR_API_READ_TOKEN`, accepted only for `GET` and `HEAD` and never under `/review/`: anything else answers 403 `forbidden`.",
  });
  // Every path under the prefix, unknown ones and the document included, so nothing answers without it.
  api.use("*", async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!safeEqual(given, token)) {
      if (!readToken || !safeEqual(given, readToken)) {
        return apiError(c, 401, "unauthorized", "Missing or wrong operator token");
      }
      // Decided here by method and path, never per route: a GET added later is readable with this token
      // from the start, so no GET outside the review blocks may change anything or return content.
      const reads = c.req.method === "GET" || c.req.method === "HEAD";
      if (!reads || c.req.path.startsWith(`${OPERATOR_API_PREFIX}/review/`)) {
        return apiError(c, 403, "forbidden", "The read-only operator token can't do this");
      }
    }
    await next();
  });
  registerOperatorOrgs(api, deps);
  registerOperatorStanding(api, deps);
  registerOperatorLimits(api, deps);
  // Before the events' `/review/{kind}/{id}`, which its two-word paths would otherwise match.
  registerOperatorMarketplaceFeed(api, deps);
  registerOperatorEvents(api, deps);
  registerOperatorMachines(api, deps);
  registerOperatorAccess(api, deps);
  registerOperatorBugInvites(api, deps);
  registerOperatorAnalytics(api, deps);
  registerOperatorClaudeAuth(api, deps);
  registerOperatorLookups(api, deps);
  registerOperatorRuns(api, deps);
  registerOperatorJobs(api, deps);
  registerOperatorWorkspace(api, deps);
  registerOperatorPeople(api, deps);
  registerOperatorComposioRelay(api, deps);
  api.doc31("/openapi.json", {
    openapi: "3.1.0",
    info: {
      title: "DougBot operator API",
      version: deps.version,
      description:
        "Workspace and account lookups, what a run did and why a message started one or none, what a workspace connected, recorded, asked and scheduled, what a person was notified of and reaches, the messages no run answered, the job queue, the emails queued to an address and what model calls spent, workspace standing, billing holds and limits (ADR 0079), the events feed and review blocks, the workspaces' computers from an external provisioner, who may sign up (the waiting list and early-access invitations, ADR 0078), how new Claude sign-ins for all agents are made (ADR 0150), how connectors are used (ADR 0103) and which installations use DougBot's connector relay and cut one off (docs/adr/doug-0072-connectors-via-dougbot.md), the Marketplace feed's review (docs/adr/doug-0151-marketplace-feed.md), for the people who run this instance (ADR 0056).",
    },
    servers: [{ url: OPERATOR_API_PREFIX }],
    security: [{ operator: [] }],
  });

  const app = new OpenAPIHono();
  app.onError((error, c) => {
    const mapped = domainErrorResponse(error, c);
    if (mapped) return mapped;
    deps.log.error("unhandled error", {
      method: c.req.method,
      path: c.req.path,
      route: routeOf(c),
      status: 500,
      orgId: c.req.param("orgId"),
      error,
      stack: error.stack,
    });
    return apiError(c, 500, "internal_error", "Something went wrong on our side");
  });
  app.route(OPERATOR_API_PREFIX, api);
  app.notFound((c) => apiError(c, 404, "not_found", "Route not found"));
  return app;
}

/** The operator API's own listener, only when `OPERATOR_API_TOKEN` is set: without it nothing listens. */
export function serveOperatorApi(deps: OperatorDeps, port = deps.config.OPERATOR_API_PORT) {
  const token = deps.config.OPERATOR_API_TOKEN;
  if (!token) return null;
  const app = createOperatorApp(deps, token, deps.config.OPERATOR_API_READ_TOKEN);
  return Bun.serve({ hostname: deps.config.HOST, port, fetch: (req) => app.fetch(req) });
}
