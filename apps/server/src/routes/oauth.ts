import { retryInSeconds } from "@dougbot/adapters";
import { type FetchAppDocument, registerApp } from "@dougbot/engine/apps/clients";
import { appPrincipal, authenticateAppBearer, touchGrant } from "@dougbot/engine/apps/grants";
import {
  closeMcpSession,
  createMcpEventStream,
  mayOpenStream,
  mcpPostShape,
  mcpSessionFor,
  openMcpSession,
} from "@dougbot/engine/apps/mcp-sessions";
import {
  exchangeCode,
  type OauthDeps,
  refreshTokens,
  revokeToken,
  startAuthorization,
} from "@dougbot/engine/apps/oauth";
import { APP_SCOPES, appsUrls } from "@dougbot/engine/apps/urls";
import { TooManyError } from "@dougbot/engine/errors";
import { authenticateIntegrationApp, isIntegrationBearer } from "@dougbot/engine/integrations/apps";
import { consumeIntegrationCall, INTEGRATION_RATE } from "@dougbot/engine/integrations/traffic";
import { BRAND_NAME } from "@dougbot/i18n/brand";
import type { OpenAPIHono } from "@hono/zod-openapi";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { requestLimitIp } from "../http/client-ip";
import type { AppDeps } from "./app/context";

/**
 * DougBot as a remote MCP server for AI apps (ADR 0119): the discovery documents, this server's own OAuth 2.1
 * authorization server (`/api/oauth/*`) and the MCP endpoint (`/mcp`). One origin for all of them: Claude drops
 * `Authorization` on a cross-host redirect.
 */

/** The largest MCP request body. */
export const MCP_MAX_BODY = 128 * 1024;
const REGISTER_MAX_BODY = 16 * 1024;
/** A token or revocation form: a few short fields, read before anything says who is asking. */
const FORM_MAX_BODY = 64 * 1024;
const formLimit = bodyLimit({
  maxSize: FORM_MAX_BODY,
  onError: (c) => oauthError(c, 413, "invalid_request", "Body too large"),
});

const LIMITS = {
  authorize: { limit: 30, windowMs: 60_000 },
  registerIp: { limit: 60, windowMs: 3600_000 },
  registerTotal: { limit: 2000, windowMs: 3600_000 },
  tokenFailures: { limit: 30, windowMs: 60_000 },
  refreshes: { limit: 60, windowMs: 3600_000 },
  mcpMinute: { limit: 120, windowMs: 60_000 },
  mcpDay: { limit: 5000, windowMs: 86_400_000 },
};

/** Open to any origin, without credentials: MCP Inspector and vscode.dev call from a browser. `x-agentes-client` is never allowed. */
const publicCors = cors({
  origin: "*",
  allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
  allowHeaders: [
    "Authorization",
    "Content-Type",
    "Mcp-Protocol-Version",
    "Mcp-Session-Id",
    "Mcp-Method",
    "Mcp-Name",
    "Last-Event-ID",
  ],
  exposeHeaders: ["WWW-Authenticate", "Retry-After", "Mcp-Session-Id"],
  maxAge: 600,
});

export interface AppsRouteOptions {
  version: string;
  /** Fetches an app's metadata document (CIMD); swapped in tests. */
  fetchDocument?: FetchAppDocument;
}

const oauthDeps = (deps: AppDeps, options: AppsRouteOptions): OauthDeps => ({
  db: deps.db,
  publicUrl: deps.config.PUBLIC_URL,
  fetchDocument: options.fetchDocument,
  admitRefresh: async (grantId) =>
    (await deps.adapters.rateLimiter.consume(`oauth:refresh:${grantId}`, LIMITS.refreshes)).allowed,
});

const noStore = { "cache-control": "no-store", pragma: "no-cache" };

const oauthError = (c: Context, status: 400 | 401 | 413 | 415 | 429 | 500, error: string, description?: string) =>
  c.json({ error, ...(description ? { error_description: description } : {}) }, status, noStore);

// The MCP server package's reserved `_meta` key; naming it here keeps that package out of an idle API process.
const PROTOCOL_VERSION_META_KEY = "io.modelcontextprotocol/protocolVersion";

/** Headers the MCP handler expects, normalized without loading the MCP server implementation. */
function mcpRequestHeaders(headers: Headers, body: unknown): Headers {
  const out = new Headers(headers);
  const message = body && typeof body === "object" ? (body as { method?: unknown; params?: { _meta?: unknown } }) : {};
  const meta = message.params?._meta;
  if (message.method === "initialize" && !(meta && typeof meta === "object" && PROTOCOL_VERSION_META_KEY in meta))
    for (const name of ["mcp-protocol-version", "mcp-method", "mcp-name"]) out.delete(name);
  const accept = out.get("accept") ?? "";
  if (!accept.includes("application/json") || !accept.includes("text/event-stream"))
    out.set("accept", "application/json, text/event-stream");
  return out;
}

/** The discovery documents and the MCP endpoint, on the root app (before the web app's fallback). */
export function registerAppsRoot(app: OpenAPIHono, deps: AppDeps, options: AppsRouteOptions) {
  const urls = appsUrls(deps.config.PUBLIC_URL);
  const protectedResource = {
    resource: urls.resource,
    authorization_servers: [urls.issuer],
    scopes_supported: [...APP_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: BRAND_NAME,
    resource_documentation: urls.docs,
  };
  const authorizationServer = {
    issuer: urls.issuer,
    authorization_endpoint: urls.authorize,
    token_endpoint: urls.token,
    registration_endpoint: urls.register,
    revocation_endpoint: urls.revoke,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [...APP_SCOPES],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
  const cached = { "cache-control": "public, max-age=3600" };
  for (const path of [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-authorization-server",
    "/.well-known/openid-configuration",
  ]) {
    app.use(path, publicCors);
    const body = path.includes("protected-resource") ? protectedResource : authorizationServer;
    app.get(path, (c) => c.json(body, 200, cached));
  }

  const challenge = `Bearer resource_metadata="${urls.resourceMetadata}", scope="${APP_SCOPES.join(" ")}"`;
  const serve = mcpHandler(deps, options.version);

  const notAllowed = (c: Context) =>
    c.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Method not allowed." } }, 405, {
      allow: "POST",
    });
  const noSession = (c: Context, id: unknown = null) =>
    c.json({ jsonrpc: "2.0", id, error: { code: -32001, message: "Session not found" } }, 404);
  /** The person's app behind a bearer, or the answer that refuses it (GET and DELETE with a session, doug-0159). */
  const sessionPrincipal = async (c: Context) => {
    const row = await authenticateAppBearer(deps.db, c.req.header("authorization"));
    const principal = row ? await appPrincipal(deps.db, row) : null;
    if (!principal)
      return c.json({ jsonrpc: "2.0", id: null, error: { code: -32010, message: "Authorization required" } }, 401, {
        "www-authenticate": challenge,
      });
    return principal;
  };

  // With and without the trailing slash people paste: the resource matching accepts both.
  for (const path of ["/mcp", "/mcp/"]) {
    app.use(path, publicCors);
    app.on(["PUT", "PATCH"], path, notAllowed);
    // An app's session (doug-0159): GET is its event stream, DELETE ends it. Without a session both stay 405, and
    // an integration app keeps no session.
    app.get(path, async (c) => {
      const sessionId = c.req.header("mcp-session-id");
      if (!sessionId || isIntegrationBearer(c.req.header("authorization"))) return notAllowed(c);
      const principal = await sessionPrincipal(c);
      if (principal instanceof Response) return principal;
      const limit = await deps.adapters.rateLimiter.consume(`mcp:m:${principal.grantId}`, LIMITS.mcpMinute);
      if (!limit.allowed) {
        const retry = retryInSeconds(limit.resetAt);
        return c.json(
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32013, message: "Too many requests", data: { retry_after: retry } },
          },
          429,
          { "retry-after": String(retry) },
        );
      }
      const session = await mcpSessionFor(deps.db, sessionId, principal);
      if (!session) return noSession(c);
      if (!mayOpenStream(principal.grantId))
        return c.json(
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32013, message: "Too many open streams", data: { retry_after: 60 } },
          },
          429,
          { "retry-after": "60" },
        );
      const stream = await createMcpEventStream(
        { db: deps.db, pubsub: deps.adapters.pubsub, publicUrl: deps.config.PUBLIC_URL },
        principal,
        session,
        c.req.raw.signal,
      );
      await touchGrant(deps.db, principal.grantId);
      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/event-stream",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-accel-buffering": "no",
          "mcp-session-id": session.id,
        },
      });
    });
    app.delete(path, async (c) => {
      const sessionId = c.req.header("mcp-session-id");
      if (!sessionId || isIntegrationBearer(c.req.header("authorization"))) return notAllowed(c);
      const principal = await sessionPrincipal(c);
      if (principal instanceof Response) return principal;
      if (!(await closeMcpSession(deps.db, sessionId, principal))) return noSession(c);
      return c.body(null, 204);
    });
    app.post(
      path,
      bodyLimit({
        maxSize: MCP_MAX_BODY,
        onError: (c) =>
          c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request body too large" } }, 413),
      }),
      async (c) => {
        const text = await c.req.text();
        let parsed: unknown = null;
        try {
          parsed = JSON.parse(text);
        } catch {}
        // MCP dropped JSON-RPC batches in 2025-06-18, and one request has to be one call for the rate limits.
        if (Array.isArray(parsed))
          return c.json(
            { jsonrpc: "2.0", id: null, error: { code: -32600, message: "JSON-RPC batches are not supported" } },
            400,
          );
        const id = parsed && typeof parsed === "object" ? ((parsed as { id?: unknown }).id ?? null) : null;
        const tooMany = (retry: number) =>
          c.json(
            { jsonrpc: "2.0", id, error: { code: -32013, message: "Too many requests", data: { retry_after: retry } } },
            429,
            { "retry-after": String(retry) },
          );
        // An integration app's token (ADR 0251): its own three tools as itself, never a person's grant.
        if (isIntegrationBearer(c.req.header("authorization"))) {
          const app = await authenticateIntegrationApp(deps.db, c.req.header("authorization"));
          if (!app) {
            const bad = await deps.adapters.rateLimiter.consume(
              `integration:bad-token:${requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES)}`,
              INTEGRATION_RATE.badTokenMinute,
            );
            if (!bad.allowed) return tooMany(retryInSeconds(bad.resetAt));
            return c.json({ jsonrpc: "2.0", id, error: { code: -32010, message: "Invalid app token" } }, 401, {
              "www-authenticate": 'Bearer error="invalid_token"',
            });
          }
          try {
            await consumeIntegrationCall(deps.adapters.rateLimiter, app.appId);
          } catch (error) {
            if (error instanceof TooManyError) return tooMany(Number(error.params?.retryAfter ?? 60));
            throw error;
          }
          const request = new Request(c.req.url, {
            method: "POST",
            headers: mcpRequestHeaders(c.req.raw.headers, parsed),
            body: text,
            signal: c.req.raw.signal,
          });
          const res = await serve(request, app);
          const out = await res.arrayBuffer();
          const headers = new Headers(res.headers);
          headers.delete("transfer-encoding");
          headers.set("content-length", String(out.byteLength));
          return new Response(out, { status: res.status, headers });
        }
        const row = await authenticateAppBearer(deps.db, c.req.header("authorization"));
        const unauthorized = () =>
          c.json(
            {
              jsonrpc: "2.0",
              id,
              error: {
                code: -32010,
                message: "Authorization required",
                data: { www_authenticate: challenge },
                _meta: { "mcp/www_authenticate": challenge },
              },
            },
            401,
            { "www-authenticate": challenge },
          );
        if (!row) return unauthorized();
        for (const [suffix, rule] of [
          ["m", LIMITS.mcpMinute],
          ["d", LIMITS.mcpDay],
        ] as const) {
          const r = await deps.adapters.rateLimiter.consume(`mcp:${suffix}:${row.grant.id}`, rule);
          if (!r.allowed) {
            const retry = Math.max(1, Math.ceil((r.resetAt.getTime() - Date.now()) / 1000));
            return c.json(
              {
                jsonrpc: "2.0",
                id,
                error: { code: -32013, message: "Too many requests", data: { retry_after: retry } },
              },
              429,
              { "retry-after": String(retry) },
            );
          }
        }
        const principal = await appPrincipal(deps.db, row);
        if (!principal) return unauthorized();
        // Sessions and streams (doug-0159): only for an app that takes event streams; everything else is the
        // stateless JSON exchange as before. A session id that is not (or no longer) this connection's is a 404,
        // which tells the app to start again with `initialize`.
        const shape = mcpPostShape(parsed, c.req.header("accept"));
        const sessionId = c.req.header("mcp-session-id");
        let session = sessionId ? await mcpSessionFor(deps.db, sessionId, principal) : null;
        if (sessionId && !session && !shape.initialize) return noSession(c, id);
        if (shape.opens && !principal.refusal) session = await openMcpSession(deps.db, principal);
        const request = new Request(c.req.url, {
          method: "POST",
          headers: mcpRequestHeaders(c.req.raw.headers, parsed),
          body: text,
          signal: c.req.raw.signal,
        });
        const res = await serve(request, principal, { session, stream: shape.streams });
        await touchGrant(deps.db, principal.grantId);
        if (shape.streams && (res.headers.get("content-type") ?? "").includes("text/event-stream")) {
          const headers = new Headers(res.headers);
          headers.set("cache-control", "no-cache, no-transform");
          headers.set("x-accel-buffering", "no");
          if (session) headers.set("mcp-session-id", session.id);
          return new Response(res.body, { status: res.status, headers });
        }
        // Buffered: ChatGPT refuses a chunked JSON answer, so it goes with a Content-Length.
        const body = await res.arrayBuffer();
        const headers = new Headers(res.headers);
        headers.delete("transfer-encoding");
        headers.set("content-length", String(body.byteLength));
        if (session && shape.opens && res.ok) headers.set("mcp-session-id", session.id);
        return new Response(body, { status: res.status, headers });
      },
    );
  }
}

/** The MCP handler's dependencies, from the app's. */
function mcpHandler(deps: AppDeps, version: string) {
  type Handler = ReturnType<typeof import("@dougbot/engine/apps/tools").createAppsMcpHandler>;
  let loading: Promise<Handler> | null = null;
  const load = () => {
    loading ??= import("@dougbot/engine/apps/tools").then((m) =>
      m.createAppsMcpHandler(
        {
          db: deps.db,
          pubsub: deps.adapters.pubsub,
          rateLimiter: deps.adapters.rateLimiter,
          publicUrl: deps.config.PUBLIC_URL,
          judge: deps.extras?.context?.judge,
          gifs: deps.adapters.gifs,
          context: deps.extras?.context,
          blobs: deps.extras?.artifacts?.blobs,
          wakeWorkers: deps.wakeWorkers,
          report: (error, context) => deps.log?.error("mcp tool failed", { ...context, error }),
          onRefused: (error) => deps.log?.warn("mcp request refused", { error }),
        },
        { version, maxBodyBytes: MCP_MAX_BODY },
      ),
    );
    return loading;
  };
  return async (request: Request, principal: Parameters<Handler>[1], extra?: Parameters<Handler>[2]) =>
    (await load())(request, principal, extra);
}

/** `/api/oauth/*`: authorize, token, register, revoke. Errors are always OAuth JSON, never an HTML 500. */
export function registerOauthRoutes(api: OpenAPIHono, deps: AppDeps, options: AppsRouteOptions) {
  const { rateLimiter } = deps.adapters;
  const ipOf = (c: Context) => requestLimitIp(c.req.raw.headers, deps.config.TRUSTED_PROXIES);
  const consentPage = appsUrls(deps.config.PUBLIC_URL).consentPage;
  for (const path of ["/oauth/token", "/oauth/register", "/oauth/revoke"]) api.use(path, publicCors);
  api.use("/oauth/*", async (c, next) => {
    try {
      await next();
    } catch (error) {
      deps.log?.error("oauth request failed", { path: c.req.path, error });
      c.res = oauthError(c, 500, "server_error");
    }
    if (c.error) {
      deps.log?.error("oauth request failed", { path: c.req.path, error: c.error });
      c.error = undefined;
      c.res = oauthError(c, 500, "server_error");
    }
  });

  api.get("/oauth/authorize", async (c) => {
    const limit = await rateLimiter.consume(`oauth:authorize:${ipOf(c)}`, LIMITS.authorize);
    if (!limit.allowed) return c.redirect(`${consentPage}?erro=muitas_tentativas`, 302);
    return c.redirect(await startAuthorization(oauthDeps(deps, options), c.req.query()), 302);
  });

  api.post("/oauth/token", formLimit, async (c) => {
    if (!(c.req.header("content-type") ?? "").startsWith("application/x-www-form-urlencoded"))
      return oauthError(c, 400, "invalid_request", "Send application/x-www-form-urlencoded");
    const form = Object.fromEntries(new URLSearchParams(await c.req.text()));
    const grantType = form.grant_type;
    const result =
      grantType === "authorization_code"
        ? await exchangeCode(oauthDeps(deps, options), form)
        : grantType === "refresh_token"
          ? await refreshTokens(oauthDeps(deps, options), form)
          : ({ ok: false, status: 400, error: "unsupported_grant_type", description: undefined } as const);
    if (result.ok) return c.json(result.body, 200, noStore);
    if (result.status !== 429) {
      const failures = await rateLimiter.consume(`oauth:token-fail:${ipOf(c)}`, LIMITS.tokenFailures);
      if (!failures.allowed) return oauthError(c, 429, "temporarily_unavailable", "Too many failed requests");
    }
    return oauthError(c, result.status, result.error, result.description);
  });

  api.post(
    "/oauth/register",
    bodyLimit({
      maxSize: REGISTER_MAX_BODY,
      onError: (c) => oauthError(c, 413, "invalid_client_metadata", "Body too large"),
    }),
    async (c) => {
      if (!(c.req.header("content-type") ?? "").startsWith("application/json"))
        return oauthError(c, 400, "invalid_client_metadata", "Send JSON");
      const limit = await rateLimiter.consume(`oauth:register:${ipOf(c)}`, LIMITS.registerIp);
      if (!limit.allowed) return oauthError(c, 429, "temporarily_unavailable", "Too many registrations");
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return oauthError(c, 400, "invalid_client_metadata", "Send a JSON object");
      }
      const result = await registerApp(
        deps.db,
        body,
        async () => (await rateLimiter.consume("oauth:register:total", LIMITS.registerTotal)).allowed,
      );
      if (result.ok) return c.json(result.client, 201, noStore);
      if (result.error === "rate_limited") return oauthError(c, 429, "temporarily_unavailable", result.description);
      return oauthError(c, 400, result.error, result.description);
    },
  );

  api.post("/oauth/revoke", formLimit, async (c) => {
    const type = c.req.header("content-type") ?? "";
    const form = type.startsWith("application/json")
      ? ((await c.req.json().catch(() => ({}))) as Record<string, string>)
      : Object.fromEntries(new URLSearchParams(await c.req.text()));
    await revokeToken(deps.db, typeof form.token === "string" ? form.token : "");
    return c.body(null, 200, noStore);
  });
}
