import {
  ComposioActionError,
  type ComposioClient,
  ComposioKeyError,
  ComposioLimitError,
  type KeyWrapper,
  MailAuthError,
  MailError,
  type RateLimiter,
} from "@dougbot/adapters";
import type { Database } from "@dougbot/db";
import {
  authenticateComposioRelay,
  type ComposioRelayDeps,
  type RelayInstallation,
  RelayLimitError,
  registerComposioRelay,
  relayConnectLink,
  relayCreateMailTrigger,
  relayCreateUpload,
  relayDeleteAccount,
  relayDeleteTrigger,
  relayExecute,
  relayGetAccount,
  relayListTools,
  relayRequestAllowed,
} from "@dougbot/engine/composio-relay";
import { NotFoundError, ValidationError } from "@dougbot/engine/errors";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requestLimitIp } from "../http/client-ip";
import { apiError } from "../http/errors";
import type { Logger } from "../logger";

/** Registrations per address per hour, and in total per hour (an installation registers once). */
const REGISTER_PER_IP = { limit: 10, windowMs: 3600_000 };
const REGISTER_TOTAL = { limit: 1000, windowMs: 3600_000 };
/** A tool's arguments (a post's caption, an email with its text) fit well under this. */
const MAX_BODY_BYTES = 2 * 1024 * 1024;

export interface ComposioRelayRouteDeps {
  db: Database;
  /** DougBot's own Composio client (`COMPOSIO_API_KEY`). */
  client: ComposioClient;
  rateLimiter: RateLimiter;
  keyWrappers: () => KeyWrapper[];
  monthlyCap: number;
  trustedProxies?: readonly string[];
  log?: Logger;
}

type Vars = { Variables: { installation: RelayInstallation } };

/**
 * DougBot's connector relay (docs/adr/doug-0072-connectors-via-dougbot.md), mounted at `/api/composio-relay/v1` only
 * on a server with `COMPOSIO_RELAY_SERVE` and its own `COMPOSIO_API_KEY`. Server to server, JSON only, no session or
 * CSRF: installations register on their own and then call with `Authorization: Bearer <instanceId>.<secret>`. Each
 * route is one method of the Composio client, answered with the same shape; refusals use the API's error shape, whose
 * `code` the client reads back as the error the direct client throws. Arguments and answers are never logged.
 */
export function composioRelayRoutes(deps: ComposioRelayRouteDeps) {
  const app = new Hono<Vars>();
  const { db, rateLimiter, trustedProxies, log } = deps;
  const relay: ComposioRelayDeps = {
    db,
    client: deps.client,
    rateLimiter,
    keyWrappers: deps.keyWrappers,
    monthlyCap: deps.monthlyCap,
  };

  app.use(
    "*",
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => apiError(c, 413, "too_large", `The request is too large (max ${MAX_BODY_BYTES} bytes)`),
    }),
  );

  app.post("/instances", async (c) => {
    const ip = requestLimitIp(c.req.raw.headers, trustedProxies);
    const perIp = await rateLimiter.consume(`composio-relay:register:${ip}`, REGISTER_PER_IP);
    if (!perIp.allowed) return limited(c, perIp.resetAt);
    const total = await rateLimiter.consume("composio-relay:register", REGISTER_TOTAL);
    if (!total.allowed) return limited(c, total.resetAt);
    const body = (await readJson(c)) ?? {};
    const created = await registerComposioRelay(relay, { publicUrl: body.publicUrl, version: body.version });
    log?.info("connector relay: installation registered", { instanceId: created.instanceId });
    return c.json(created, 201);
  });

  app.use("*", async (c, next) => {
    const who = await authenticateComposioRelay(
      db,
      c.req.header("authorization"),
      c.req.header("x-dougbot-public-url"),
    );
    if (who === "unauthorized") return apiError(c, 401, "unauthorized", "Unknown installation or wrong secret");
    if (who === "blocked")
      return apiError(c, 403, "blocked", "This installation is cut off from DougBot's connector relay");
    c.set("installation", who);
    try {
      await relayRequestAllowed(relay, who);
    } catch (error) {
      if (error instanceof RelayLimitError) return limited(c, error.resetAt);
      throw error;
    }
    await next();
  });

  const route = (
    path: string,
    run: (installation: RelayInstallation, body: Record<string, unknown>) => Promise<unknown>,
  ) =>
    app.post(path, async (c) => {
      const body = await readJson(c);
      if (!body) return apiError(c, 400, "invalid_request", "The body must be a JSON object");
      const installation = c.get("installation");
      try {
        return c.json((await run(installation, body)) ?? {}, 200);
      } catch (error) {
        return refusal(c, error, installation, log);
      }
    });

  route("/connect-links", (i, body) => relayConnectLink(relay, i, body));
  route("/accounts/get", (i, body) => relayGetAccount(relay, i, body));
  route("/accounts/delete", async (i, body) => {
    await relayDeleteAccount(relay, i, body);
    return { ok: true };
  });
  route("/tools/list", async (_i, body) => ({ tools: await relayListTools(relay, body) }));
  route("/files/upload", (_i, body) => relayCreateUpload(relay, body));
  route("/tools/execute", async (i, body) => ({ data: await relayExecute(relay, i, body) }));
  route("/triggers/mail", (i, body) => relayCreateMailTrigger(relay, i, body));
  route("/triggers/delete", async (i, body) => {
    await relayDeleteTrigger(relay, i, body);
    return { ok: true };
  });

  app.notFound((c) => apiError(c, 404, "not_found", "Route not found"));
  app.onError((error, c) => {
    log?.error("connector relay: unhandled error", { path: c.req.path, error: String(error) });
    return apiError(c, 500, "internal_error", "Something went wrong on our side", { retryable: true });
  });
  return app;
}

/** A failure as the code the relay client turns back into the direct client's error. */
function refusal(c: Context, error: unknown, installation: RelayInstallation, log?: Logger) {
  if (error instanceof RelayLimitError) {
    if (error.code === "monthly_limit") return apiError(c, 429, "monthly_limit", error.message);
    return limited(c, error.resetAt);
  }
  if (error instanceof ValidationError) return apiError(c, 400, error.code, error.message);
  if (error instanceof NotFoundError) return apiError(c, 404, error.code, error.message);
  // The person's account, as Composio told us: the installation marks its connection to reconnect.
  if (error instanceof MailAuthError) return apiError(c, 409, "auth_broken", error.message);
  if (error instanceof ComposioActionError) {
    return apiError(c, 422, "action_failed", error.message, { retryable: error.retryable });
  }
  // DougBot's own project: a key refused or a cap of ours is never the installation's to fix.
  if (error instanceof ComposioKeyError || error instanceof ComposioLimitError) {
    log?.error("connector relay: Composio refused DougBot's project", {
      instanceId: installation.id,
      error: error.message,
    });
    return apiError(c, 503, "upstream_failed", "DougBot's connector relay can't reach its apps right now", {
      retryable: true,
    });
  }
  if (error instanceof MailError) {
    return apiError(c, 502, "upstream_failed", error.message, { retryable: error.retryable });
  }
  throw error;
}

function limited(c: Context, resetAt: Date) {
  c.header("retry-after", String(Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000))));
  return apiError(c, 429, "rate_limited", "Too many requests. Try again later", { retryable: true });
}

async function readJson(c: Context): Promise<Record<string, unknown> | null> {
  const parsed = (await c.req.json().catch(() => null)) as unknown;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
}
