import { createMemoryRateLimiter, type KeyWrapper, type RateLimiter, redactCommon } from "@talos/adapters";
import { and, type Database, eq, schema } from "@talos/db";
import { type ArtifactDeps, fileBytesOf } from "../artifacts";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { CONNECTOR_CATALOG, connectorScope } from "../connectors/catalog";
import { actionLevel, classifyByRules, openEnded } from "../connectors/classify";
import type { ComposioConnectors } from "../connectors/composio";
import {
  activeConnections,
  type ConnectionSecret,
  type ConnectorConnection,
  type ConnectorDeps,
  connectionSecret,
  type OAuthApps,
  openConnectionSecret,
  secretHeaders,
  toolPrefixOfConnection,
} from "../connectors/connections";
import { COMPOSIO_ANY_ACTION, COMPOSIO_EXECUTOR, customScope, isCustom } from "../connectors/custom";
import { connectOverHttp, type McpConnect, type McpSession } from "../connectors/mcp";
import { NATIVE_SERVICES } from "../connectors/native/services";
import { type NativeCall, NativeError } from "../connectors/native/types";
import type { ResolveHost } from "../net-guard";
import { carriesCredential, maskValues, redactCredentials } from "../tool-detail";
import { ALL_TOOLS, CONNECTOR_ALL, grantedScopeKeys, grantKey, isAllowed, toolAccess } from "../tools/scopes";
import type { ToolContext } from "../tools/types";
import { getLocalApp } from "./service";
import {
  LOCAL_APP_STATE_BYTES,
  LOCAL_APP_STATE_KEYS_MAX,
  type LocalAppRpcRequest,
  type LocalAppRpcResult,
  type LocalAppView,
  parseDeclaredConnectorUses,
} from "./types";

const { customTools, localAppStates } = schema;

/**
 * Secure server-side RPC bridge for installed Mini-Apps (docs/adr/doug-0133-mini-apps.md).
 * Adapted from OpenMausBot (`server/routes/bot-page-rpc.ts` & `server/connector-gate.ts`,
 * Copyright 2026 Milind Soni and OpenMausBot contributors, Apache-2.0).
 */

export const RPC_ARGS_MAX_BYTES = 16 * 1024;
export const RPC_RESULT_MAX_BYTES = 64 * 1024;
export const RPC_TIMEOUT_MS = 20_000;
export const RPC_PER_APP_PER_MIN = 60;
export const RPC_PER_CONNECTOR_PER_MIN = 30;
const RPC_WINDOW_MS = 60_000;
const STATE_KEY = /^[A-Za-z0-9_.:-]{1,64}$/;
const SECRET_NAME =
  /password|passwd|senha|contrase|secret|api[_-]?key|(access|auth)[_-]?token|cvv|cvc|card[_-]?number|cart[aã]o|tarjeta/i;
const MASK_MIN = 8;

const fallbackLimiter = createMemoryRateLimiter();

function textsOf(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) textsOf(item, out);
  else if (value && typeof value === "object") for (const item of Object.values(value)) textsOf(item, out);
  return out;
}

function holdsSecret(key: string, value: unknown): boolean {
  if (SECRET_NAME.test(key) && textsOf(value).some((t) => t.trim() !== "")) return true;
  if (carriesCredential(value)) return true;
  return textsOf(value).some((t) => redactCommon(t) !== t || redactCredentials(t) !== t);
}

function cleanText(text: string, secrets: readonly string[]): string {
  return maskValues(redactCredentials(redactCommon(text)), secrets);
}

/** Strips credential shapes/values and caps serialized result payloads to `maxBytes`. */
export function fitResult(value: unknown, secrets: readonly string[] = [], maxBytes = RPC_RESULT_MAX_BYTES): unknown {
  const sanitize = (v: unknown): unknown => {
    if (typeof v === "string") return cleanText(v, secrets);
    if (Array.isArray(v)) return v.map(sanitize);
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v)) out[k] = sanitize(val);
      return out;
    }
    return v;
  };

  let sanitized = sanitize(value);
  const encoded = JSON.stringify(sanitized) ?? "null";
  if (Buffer.byteLength(encoded, "utf8") <= maxBytes) return sanitized;

  if (typeof sanitized === "string") {
    const budget = Math.max(256, maxBytes - 64);
    return { text: sanitized.slice(0, budget), truncated: true };
  }
  if (Array.isArray(sanitized)) {
    const kept: unknown[] = [];
    for (const item of sanitized) {
      kept.push(item);
      if (Buffer.byteLength(JSON.stringify({ items: kept, truncated: true }), "utf8") > maxBytes) {
        kept.pop();
        break;
      }
    }
    return { items: kept, truncated: true, total: sanitized.length };
  }
  sanitized = { preview: cleanText(encoded.slice(0, Math.max(512, maxBytes - 128)), secrets), truncated: true };
  return sanitized;
}

function collectSecrets(secret: ConnectionSecret | null, headers: Record<string, string>): string[] {
  const list = new Set<string>();
  const add = (val: string | undefined) => {
    if (!val || val.length < MASK_MIN) return;
    list.add(val);
    const json = JSON.stringify(val).slice(1, -1);
    list.add(json);
    list.add(json.replaceAll("/", "\\/"));
  };
  if (secret) {
    add(secret.apiKey);
    add(secret.accessToken);
    add(secret.refreshToken);
    add(secret.webhookSecret);
    for (const v of Object.values(secret.headers ?? {})) add(v);
  }
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === "authorization" && v.includes(" ")) {
      add(v);
      add(v.slice(v.indexOf(" ") + 1));
    } else {
      add(v);
    }
  }
  return [...list];
}

export interface LocalAppRpcDeps {
  db: Database;
  keyWrappers: KeyWrapper[];
  oauthApps?: OAuthApps;
  publicUrl: string;
  http?: typeof fetch;
  resolveHost?: ResolveHost;
  connect?: McpConnect;
  composio?: ComposioConnectors | null;
  rateLimiter?: RateLimiter;
  artifacts?: ArtifactDeps;
}

const err = (code: Extract<LocalAppRpcResult, { ok: false }>["error"]["code"], message: string): LocalAppRpcResult => ({
  ok: false,
  error: { code, message },
});

function visibleConnections(all: ConnectorConnection[], userId: string): ConnectorConnection[] {
  // Never reveal or use another user's personal connection.
  return all.filter((c) => c.ownerUserId === null || c.ownerUserId === userId);
}

function matchConnection(connections: ConnectorConnection[], ref: string): ConnectorConnection | null {
  const needle = ref.toLowerCase();
  // Prefer an exact connection id match, then exact catalog/connector slug, then toolPrefix.
  const active = connections.filter((c) => c.status !== "needs_reconnect");
  return (
    active.find((c) => c.id.toLowerCase() === needle) ??
    active.find((c) => c.connector.toLowerCase() === needle) ??
    active.find((c) => toolPrefixOfConnection(c).toLowerCase() === needle) ??
    null
  );
}

function hasRequiredOAuthScope(connection: ConnectorConnection, required?: readonly string[]): boolean {
  if (!required || required.length === 0 || connection.oauthScopes === null) return true;
  const granted = new Set(connection.oauthScopes.split(/[\s,]+/).filter(Boolean));
  return required.some((s) => granted.has(s));
}

async function classifyToolForRpc(
  db: Database,
  connection: ConnectorConnection,
  toolName: string,
): Promise<{ level: "read" | "write" | "sensitive" }> {
  if (toolName === COMPOSIO_EXECUTOR || COMPOSIO_ANY_ACTION.has(toolName)) {
    return { level: "sensitive" };
  }
  if (openEnded(toolName)) {
    return { level: "sensitive" };
  }

  const def = CONNECTOR_CATALOG[connection.connector];
  if (def?.tools[toolName]) {
    const t = def.tools[toolName];
    if (t.sensitive === true) return { level: "sensitive" };
    if (t.scope.endsWith(".read") || t.scope.endsWith(":read")) return { level: "read" };
    return { level: "write" };
  }

  const [stored] = await db
    .select({ access: customTools.access, sensitive: customTools.sensitive })
    .from(customTools)
    .where(and(eq(customTools.connectionId, connection.id), eq(customTools.name, toolName)));
  if (stored) {
    if (stored.sensitive || stored.access === "approval" || stored.access === "off") return { level: "sensitive" };
    return { level: stored.access === "read" ? "read" : "write" };
  }

  if (connection.composioAccountId || /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(toolName)) {
    return { level: actionLevel(toolName) };
  }

  const byRules = classifyByRules({ name: toolName });
  if (!byRules || byRules.sensitive || byRules.level === "approval") {
    return { level: "sensitive" };
  }
  return { level: byRules.level };
}

async function agentAllowsConnectorTool(
  db: Database,
  orgId: string,
  agentId: string,
  connection: ConnectorConnection,
  toolName: string,
  level: "read" | "write",
): Promise<boolean> {
  const granted = await grantedScopeKeys(db, orgId, agentId);
  const def = CONNECTOR_CATALOG[connection.connector];
  const scope = def?.tools[toolName]
    ? connectorScope(def.id, def.tools[toolName].scope)
    : customScope(connection.id, level);

  if (connection.ownerUserId) {
    // Personal connections never inherit workspace `*`; the originating agent must hold an explicit non-denied grant
    // covering that tool/scope on this specific personal connection.
    const ownGrants = new Set([...granted].filter((k) => k !== grantKey(null, ALL_TOOLS)));
    return isAllowed(toolAccess(ownGrants, { name: toolName, scope, connectionId: connection.id }));
  }

  if (granted.has(grantKey(connection.id, `deny:${toolName}`))) return false;
  if (isAllowed(toolAccess(granted, { name: toolName, scope, connectionId: connection.id }))) return true;
  return !isCustom(connection)
    ? false
    : granted.has(grantKey(connection.id, CONNECTOR_ALL)) || granted.has(grantKey(null, ALL_TOOLS));
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("RPC call timed out")), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function syntheticToolContext(deps: LocalAppRpcDeps, orgId: string, app: LocalAppView): ToolContext {
  return {
    db: deps.db,
    orgId,
    agentId: app.agentId ?? "00000000-0000-0000-0000-000000000000",
    runId: "00000000-0000-0000-0000-000000000000",
    channelId: app.channelId ?? "00000000-0000-0000-0000-000000000000",
    threadRootId: app.threadId ?? "00000000-0000-0000-0000-000000000000",
    triggerMessageId: "00000000-0000-0000-0000-000000000000",
  };
}

/**
 * Executes a sandboxed Mini-App RPC request safely on the server.
 * Credentials/tokens never leave the server; writes require frame engagement; sensitive tools are refused.
 */
export async function runLocalAppRpc(
  deps: LocalAppRpcDeps,
  userId: string,
  orgId: string,
  appId: string,
  req: LocalAppRpcRequest,
): Promise<LocalAppRpcResult> {
  const app = await getLocalApp({ db: deps.db, artifacts: deps.artifacts }, userId, orgId, appId);
  if (app.sample) {
    return err("forbidden", "Starter sample apps cannot access workspace data or connectors");
  }

  const limiter = deps.rateLimiter ?? fallbackLimiter;
  const appLimit = await limiter.consume(`local_app_rpc:${orgId}:${userId}:${appId}`, {
    limit: RPC_PER_APP_PER_MIN,
    windowMs: RPC_WINDOW_MS,
  });
  if (!appLimit.allowed) {
    return err("rate_limited", "Too many requests from this mini-app. Wait a moment and try again.");
  }

  const params = req.params ?? {};
  if (typeof params !== "object" || params === null || Array.isArray(params)) {
    return err("invalid_request", "RPC params must be a JSON object");
  }
  if (Buffer.byteLength(JSON.stringify(params), "utf8") > RPC_ARGS_MAX_BYTES) {
    return err("invalid_request", "RPC arguments exceed size limit");
  }

  switch (req.method) {
    case "talos/state/get": {
      const key = typeof params.key === "string" ? params.key : "";
      if (!STATE_KEY.test(key)) return err("invalid_request", "Invalid state key");
      const [row] = await deps.db
        .select({ value: localAppStates.value })
        .from(localAppStates)
        .where(
          and(
            eq(localAppStates.orgId, orgId),
            eq(localAppStates.appId, appId),
            eq(localAppStates.userId, userId),
            eq(localAppStates.key, key),
          ),
        );
      return { ok: true, result: { value: row?.value ?? null } };
    }

    case "talos/state/keys": {
      const rows = await deps.db
        .select({ key: localAppStates.key })
        .from(localAppStates)
        .where(
          and(eq(localAppStates.orgId, orgId), eq(localAppStates.appId, appId), eq(localAppStates.userId, userId)),
        );
      return { ok: true, result: { keys: rows.map((r) => r.key).sort() } };
    }

    case "talos/state/set": {
      const key = typeof params.key === "string" ? params.key : "";
      if (!STATE_KEY.test(key)) return err("invalid_request", "Invalid state key");
      const value = params.value;
      if (value === undefined || value === null) {
        await deps.db
          .delete(localAppStates)
          .where(
            and(
              eq(localAppStates.orgId, orgId),
              eq(localAppStates.appId, appId),
              eq(localAppStates.userId, userId),
              eq(localAppStates.key, key),
            ),
          );
        return { ok: true, result: { key, removed: true } };
      }
      if (holdsSecret(key, value)) {
        return err("secret_refused", "Mini-app state cannot store passwords, API keys, or tokens");
      }
      const existing = await deps.db
        .select({ key: localAppStates.key, value: localAppStates.value })
        .from(localAppStates)
        .where(
          and(eq(localAppStates.orgId, orgId), eq(localAppStates.appId, appId), eq(localAppStates.userId, userId)),
        );
      const nextMap: Record<string, unknown> = Object.fromEntries(existing.map((r) => [r.key, r.value]));
      nextMap[key] = value;
      if (Object.keys(nextMap).length > LOCAL_APP_STATE_KEYS_MAX) {
        return err("invalid_request", `Mini-app state is limited to ${LOCAL_APP_STATE_KEYS_MAX} keys`);
      }
      if (Buffer.byteLength(JSON.stringify(nextMap), "utf8") > LOCAL_APP_STATE_BYTES) {
        return err("invalid_request", "Mini-app state storage limit exceeded");
      }
      await deps.db
        .insert(localAppStates)
        .values({ orgId, appId, userId, key, value, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: [localAppStates.orgId, localAppStates.appId, localAppStates.userId, localAppStates.key],
          set: { value, updatedAt: new Date() },
        });
      return { ok: true, result: { key, saved: true } };
    }

    case "talos/connectors/list": {
      const declared = parseDeclaredConnectorUses(app.uses);
      const byRef = new Map<string, string[]>();
      for (const d of declared) {
        const list = byRef.get(d.connectorRef);
        if (list) list.push(d.toolName);
        else byRef.set(d.connectorRef, [d.toolName]);
      }
      const all = visibleConnections(await activeConnections(deps.db, orgId), userId);
      const connectors = [...byRef.entries()].map(([ref, tools]) => {
        const match = matchConnection(all, ref);
        const def = match ? CONNECTOR_CATALOG[match.connector] : CONNECTOR_CATALOG[ref];
        return {
          ref,
          label: match?.label ?? def?.label ?? ref,
          connector: match?.connector ?? ref,
          connected: Boolean(match),
          personal: Boolean(match?.ownerUserId),
          status: match ? match.status : "not_connected",
          tools,
        };
      });
      return { ok: true, result: { connectors } };
    }

    case "talos/connectors/call": {
      const connectorRef = typeof params.connector === "string" ? params.connector.trim().toLowerCase() : "";
      const toolName = typeof params.tool === "string" ? params.tool.trim() : "";
      const args =
        params.args === undefined
          ? {}
          : typeof params.args === "object" && params.args !== null && !Array.isArray(params.args)
            ? (params.args as Record<string, unknown>)
            : null;
      if (!connectorRef || !toolName || !args) {
        return err("invalid_request", "Provide connector, tool, and optional object args");
      }

      const declared = parseDeclaredConnectorUses(app.uses);
      const isDeclared = declared.some((d) => d.connectorRef === connectorRef && d.toolName === toolName);
      if (!isDeclared) {
        return err("tool_not_declared", `Tool ${connectorRef}:${toolName} is not declared by this mini-app`);
      }

      const all = visibleConnections(await activeConnections(deps.db, orgId), userId);
      const connection = matchConnection(all, connectorRef);
      if (!connection) {
        return err("not_connected", `No active connection available for ${connectorRef}`);
      }

      const classification = await classifyToolForRpc(deps.db, connection, toolName);
      if (classification.level === "sensitive") {
        return err(
          "sensitive_tool_refused",
          `Sensitive or approval-gated tool ${toolName} cannot be executed directly by a mini-app`,
        );
      }

      if (app.agentId) {
        const allowed = await agentAllowsConnectorTool(
          deps.db,
          orgId,
          app.agentId,
          connection,
          toolName,
          classification.level,
        );
        if (!allowed) {
          return err("agent_denied", "The originating agent no longer has access to this connector tool");
        }
      }

      if (classification.level === "write" && req.engaged !== true) {
        return err("engagement_required", `Click inside the mini-app before running write action ${toolName}`);
      }

      const connLimit = await limiter.consume(`local_app_conn:${orgId}:${userId}:${connection.id}`, {
        limit: RPC_PER_CONNECTOR_PER_MIN,
        windowMs: RPC_WINDOW_MS,
      });
      if (!connLimit.allowed) {
        return err("rate_limited", "Connector call rate limit reached for this mini-app");
      }

      const connectorDeps: ConnectorDeps = {
        db: deps.db,
        keyWrappers: deps.keyWrappers,
        oauthApps: deps.oauthApps,
        publicUrl: deps.publicUrl,
        http: deps.http,
        resolveHost: deps.resolveHost,
        connect: deps.connect,
        composio: deps.composio,
      };

      const rawSecret = await openConnectionSecret(deps.keyWrappers, connection).catch(() => null);
      let secrets = collectSecrets(rawSecret, {});
      let result: LocalAppRpcResult;

      const def = CONNECTOR_CATALOG[connection.connector];
      const nativeTool = def?.native ? NATIVE_SERVICES[connection.connector]?.tools[toolName] : undefined;

      if (nativeTool) {
        if (!hasRequiredOAuthScope(connection, nativeTool.requiredOAuthScopes)) {
          result = err("forbidden", `${connection.label} is missing the required permission scope for ${toolName}`);
        } else {
          try {
            const secret = await connectionSecret(connectorDeps, connection);
            if (!secret) {
              result = err("not_connected", `${connection.label} needs reconnection`);
            } else {
              secrets = collectSecrets(secret, secretHeaders(secret, connection.serverUrl));
              const toolCtx = syntheticToolContext(deps, orgId, app);
              const call: NativeCall = {
                secret,
                connection: {
                  id: connection.id,
                  orgId: connection.orgId,
                  label: connection.label,
                  accountLabel: connection.accountLabel,
                  accountId: connection.accountId,
                  oauthScopes: connection.oauthScopes,
                },
                http: deps.http ?? fetch,
                db: deps.db,
                ctx: toolCtx,
                file: async (id) => {
                  if (!deps.artifacts) throw new NativeError("connector.failed", "Drive unavailable");
                  return fileBytesOf({ ...deps.artifacts, db: deps.db }, { type: "person", userId }, orgId, id);
                },
              };
              const output = await withTimeout(nativeTool.run(args, call), RPC_TIMEOUT_MS);
              result = output.isError
                ? err("upstream_error", cleanText(output.content, secrets))
                : { ok: true, result: fitResult(output.data ?? output.content, secrets) };
            }
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            result = err("upstream_error", cleanText(msg, secrets));
          }
        }
      } else {
        let session: McpSession | null = null;
        try {
          const freshSecret = await connectionSecret(connectorDeps, connection);
          const headers = freshSecret ? secretHeaders(freshSecret, connection.serverUrl) : {};
          secrets = collectSecrets(freshSecret, headers);
          const connect = deps.connect ?? connectOverHttp;
          session = await withTimeout(connect(connection, headers), RPC_TIMEOUT_MS);
          const callRes = await withTimeout(session.callTool(toolName, args), RPC_TIMEOUT_MS);
          if (callRes.isError) {
            result = err("upstream_error", cleanText(callRes.content, secrets));
          } else {
            let parsed: unknown = callRes.data ?? callRes.content;
            if (callRes.data === undefined && typeof callRes.content === "string") {
              try {
                parsed = JSON.parse(callRes.content);
              } catch {
                parsed = callRes.content;
              }
            }
            result = { ok: true, result: fitResult(parsed, secrets) };
          }
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          result = err("upstream_error", cleanText(msg, secrets));
        } finally {
          await session?.close().catch(() => {});
        }
      }

      await recordAudit(deps.db, {
        orgId,
        ...actingFor(userId),
        action: "local_app.rpc",
        target: { type: "local_app", id: appId },
        details: {
          connector: connection.connector,
          connectionId: connection.id,
          tool: toolName,
          ok: result.ok,
          ...(result.ok ? {} : { errorCode: result.error.code }),
        },
      }).catch(() => {});

      return result;
    }

    default:
      return err("unknown_method", `Unknown RPC method: ${req.method}`);
  }
}
