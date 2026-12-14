import { createHash, randomBytes } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike, Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { and, type Database, eq, gt, isNotNull, isNull, lte, or, schema, sql } from "@talos/db";
import { BRAND_NAME } from "@talos/i18n/brand";
import { recordAudit } from "../audit";
import { connectorNotYours } from "../connector-triggers";
import { NotFoundError, ValidationError } from "../errors";
import { outboundFetch } from "../net-guard";
import { queueEventRun } from "../routine-events";
import { requireRoutineManager } from "../routines";
import { listAgentScopes } from "../tools/scopes";
import { untrustedBlock } from "../untrusted";
import { CONNECTOR_CATALOG } from "./catalog";
import { type ConnectorConnection, type ConnectorDeps, connectionHeaders, noteRefusedSignIn } from "./connections";
import { classifiedTools, customScope, isCustom } from "./custom";
import { connectOverHttp, forgetMcpTools, type McpCallResult, type McpConnect, tolerantMcpFetch } from "./mcp";
import { likelyCause, mcpFailure } from "./mcp-recovery";
import { auditLabel } from "./personal";

/**
 * MCP events (docs/adr/doug-0159-mcp-events.md): a connected MCP server's notifications start the routines that
 * listen to it. Each connection with stream subscriptions keeps one session open on one replica (a Postgres lease,
 * no Redis: ADR 0005), its `GET` event stream read for `notifications/*`; a server that keeps no stream is polled
 * through a tool that only reads. What the server sends is outside text: it reaches the run inside `untrustedBlock`,
 * and a routine gets it only while its agent may read the connection and its creator may use it.
 */

const { mcpEventSubscriptions, routines, connectorConnections } = schema;

/** Which notifications a subscription takes beyond its method and resource (`schema/mcp-events.ts`). */
export type McpEventFilter = NonNullable<(typeof mcpEventSubscriptions.$inferSelect)["filter"]>;

export const MCP_EVENT = "mcp.event" as const;
/** How long a replica holds a connection's stream without renewing (renewed on every tick). */
export const MCP_EVENT_LEASE_MS = 90_000;
const RECONNECT_FIRST_MS = 5_000;
const RECONNECT_MAX_MS = 5 * 60_000;
/** What of an updated resource is read into the event. */
export const MCP_EVENT_RESOURCE_CHARS = 16_000;
const EVENT_TEXT_CHARS = 8_000;
export const MCP_POLL_MIN_SECONDS = 60;
export const MCP_POLL_MAX_SECONDS = 86_400;
/** Item identities a poll remembers in its cursor. */
const POLL_SEEN_MAX = 500;
/** New items one poll turns into events; the rest wait for the next poll. */
const POLL_EVENTS_MAX = 20;
/** Notifications without an identity of their own count as the same event within this window. */
const SAME_EVENT_MS = 60_000;
const SUBSCRIPTIONS_PER_ROUTINE = 10;

/** Protocol housekeeping: only a subscription naming one of these exactly gets it, never `*`. */
const HOUSEKEEPING = new Set([
  "notifications/tools/list_changed",
  "notifications/prompts/list_changed",
  "notifications/resources/list_changed",
  "notifications/progress",
  "notifications/cancelled",
]);

// ── Matching ────────────────────────────────────────────────────────────────

/** `*` any notification, `notifications/*` a family, else the exact method. Housekeeping only by its exact name. */
export function methodMatches(pattern: string, method: string): boolean {
  if (pattern === method) return true;
  if (HOUSEKEEPING.has(method)) return false;
  if (pattern === "*") return true;
  return pattern.endsWith("/*") && method.startsWith(pattern.slice(0, -1));
}

/** The value at a dotted path ("data.level", "items.0.id") inside `value`. */
export function valueAt(value: unknown, path: string): unknown {
  let at: unknown = value;
  for (const part of path.split(".")) {
    if (at === null || typeof at !== "object") return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  return at;
}

/** Whether a notification's `params` pass a subscription's filter: every `equals` and every `contains`. */
export function filterMatches(filter: McpEventFilter | null | undefined, params: Record<string, unknown>): boolean {
  if (!filter) return true;
  for (const [path, want] of Object.entries(filter.equals ?? {})) {
    const got = valueAt(params, path);
    if (got !== want && !(want === null && got === undefined)) return false;
  }
  for (const [path, piece] of Object.entries(filter.contains ?? {})) {
    const got = valueAt(params, path);
    const text = typeof got === "string" ? got : got === undefined ? "" : JSON.stringify(got);
    if (!text.toLowerCase().includes(piece.toLowerCase())) return false;
  }
  return true;
}

/** JSON with every object's keys sorted: the same value always writes the same text. */
export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(value ?? null);
}

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

/** A notification as the routines read it. */
export interface McpEvent {
  connectionId: string;
  method: string;
  resourceUri: string | null;
  params: Record<string, unknown>;
  receivedAt: Date;
  /** What `resources/read` gave for an updated resource (cut), when it was read. */
  content?: string | null;
}

/** The server's own identity of an event, when its params carry one. */
const ownId = (params: Record<string, unknown>) => {
  for (const key of ["eventId", "event_id", "id"]) {
    const v = params[key];
    if (typeof v === "string" || typeof v === "number") return String(v);
  }
  return null;
};

/**
 * The same event is the same key, so a stream replayed after a reconnect, or two replicas for a moment, start a
 * routine once: the server's own id when it sends one, an updated resource by its content, else the method and
 * params within a minute.
 */
export function mcpEventDedupeKey(e: McpEvent): string {
  const id = ownId(e.params);
  const identity = id
    ? `id:${id}`
    : e.method === "notifications/resources/updated" && e.content != null
      ? `resource:${e.resourceUri ?? ""}:${sha(e.content)}`
      : `at:${Math.floor(e.receivedAt.getTime() / SAME_EVENT_MS)}:${sha(stableJson(e.params))}`;
  return `mcp:${e.connectionId}:${sha(`${e.method}\n${identity}`).slice(0, 40)}`;
}

const cutWord = (text: string, max: number) => text.replace(/[\p{Cc}\p{Cf}]/gu, "").slice(0, max);

/** What a routine's run gets: our own summary, and the server's words inside the outside-content envelope. */
export function mcpEventPayload(e: McpEvent, connectionName: string) {
  const method = cutWord(e.method, 120);
  const uri = e.resourceUri ? cutWord(e.resourceUri, 300) : null;
  const outside = JSON.stringify({ params: e.params, ...(e.content != null ? { content: e.content } : {}) }, null, 2);
  return {
    summary: `${connectionName} sent ${method}${uri ? ` about ${uri}` : ""}`,
    connection: { id: e.connectionId, name: connectionName },
    method,
    resourceUri: uri,
    receivedAt: e.receivedAt.toISOString(),
    untrusted: untrustedBlock("mcp_event", outside, EVENT_TEXT_CHARS),
  };
}

// ── Who may get it ──────────────────────────────────────────────────────────

/** Whether the agent may read the connection: a server by address's read level, or a catalog scope that reads. */
export async function agentReadsConnection(db: Database, orgId: string, agentId: string, connectionId: string) {
  const read = customScope(connectionId, "read");
  return (await listAgentScopes(db, orgId, agentId)).some(
    (g) => g.connectionId === connectionId && (g.scope === read || g.scope.endsWith(".read")),
  );
}

/** Whether `tool` of the connection only reads (its level `read` and not sensitive, or a catalog read scope). */
export async function toolOnlyReads(db: Database, connection: ConnectorConnection, tool: string) {
  if (isCustom(connection)) {
    const row = (await classifiedTools(db, connection.id)).find((t) => t.name === tool);
    return !!row && row.access === "read" && !row.sensitive;
  }
  const entry = CONNECTOR_CATALOG[connection.connector]?.tools[tool];
  return !!entry && entry.scope.endsWith(".read") && !entry.sensitive && !entry.onSuccess;
}

type RoutineRow = typeof routines.$inferSelect;
type SubscriptionRow = typeof mcpEventSubscriptions.$inferSelect;

/** Why the routine may not take an event of this connection now; null: it may. */
async function refusalOf(db: Database, routine: RoutineRow, connection: ConnectorConnection) {
  if (!routine.active || routine.deletedAt || routine.triggerType !== "event" || routine.event !== MCP_EVENT)
    return "routine_off";
  if (!routine.agentId) return "no_agent";
  if (connection.revokedAt) return "connection_gone";
  if (connection.ownerUserId) {
    if (await connectorNotYours(db, routine.orgId, connection, routine.createdByUserId)) return "not_yours";
  }
  if (!(await agentReadsConnection(db, routine.orgId, routine.agentId, connection.id))) return "agent_cannot_read";
  return null;
}

/** Queues one event for one routine; `null` when it may not take it. */
async function deliver(db: Database, routine: RoutineRow, connection: ConnectorConnection, e: McpEvent) {
  if (await refusalOf(db, routine, connection)) return null;
  const payload = mcpEventPayload(e, auditLabel(connection));
  const { outcome } = await queueEventRun({ db }, routine, {
    event: { ...payload, type: MCP_EVENT },
    dedupeKey: mcpEventDedupeKey(e),
    at: e.receivedAt,
  });
  return outcome;
}

// ── The listening session ───────────────────────────────────────────────────

export interface McpListenHandlers {
  notification(method: string, params: Record<string, unknown>): void | Promise<void>;
}

/** A session held open for a server's notifications. */
export interface McpListener {
  subscribe(uri: string): Promise<void>;
  /** The resource's text (cut to `max`), null when it has none or can't be read. Never throws. */
  readResource(uri: string, max: number): Promise<string | null>;
  /** `open`: its event stream is held; `none`: the server keeps none (405); `ended`: it was lost. */
  stream(): "pending" | "open" | "none" | "ended";
  /** The last SSE event id read on its stream. */
  lastEventId(): string | null;
  close(): Promise<void>;
}

/** Opens a listening session (default: streamable HTTP; tests: in-process). */
export type McpListen = (
  connection: ConnectorConnection,
  headers: Record<string, string>,
  handlers: McpListenHandlers,
  options: { lastEventId: string | null },
) => Promise<McpListener>;

/** The stream's state, kept by the fetch that reads it (`streamWatch`) or set by a test's transport. */
export interface StreamState {
  stream: "pending" | "open" | "none" | "ended";
  lastEventId: string | null;
}

/**
 * Wraps an SDK client over `transport` with every notification sent to `handlers`. The handler for each runs one
 * after another, in the order the server sent them.
 */
export async function listenOver(
  transport: Transport,
  handlers: McpListenHandlers,
  state: StreamState = { stream: "open", lastEventId: null },
): Promise<McpListener> {
  const client = new Client({ name: BRAND_NAME, version: "1" }, { capabilities: {} });
  let chain = Promise.resolve();
  client.fallbackNotificationHandler = async (notification) => {
    const params =
      notification.params && typeof notification.params === "object"
        ? (notification.params as Record<string, unknown>)
        : {};
    chain = chain.then(() => Promise.resolve(handlers.notification(notification.method, params)).catch(() => {}));
    await chain;
  };
  await client.connect(transport);
  return {
    subscribe: async (uri) => {
      await client.subscribeResource({ uri });
    },
    readResource: async (uri, max) => {
      try {
        const res = await client.readResource({ uri });
        const text = res.contents
          .map((c) => ("text" in c && typeof c.text === "string" ? c.text : `[${c.mimeType ?? "binary"}]`))
          .join("\n");
        return text.length > max ? text.slice(0, max) : text;
      } catch {
        return null;
      }
    },
    stream: () => state.stream,
    lastEventId: () => state.lastEventId,
    close: async () => {
      const end = (transport as { terminateSession?: () => Promise<void> }).terminateSession;
      if (end) await Promise.race([end.call(transport).catch(() => {}), Bun.sleep(2000)]);
      await client.close().catch(() => {});
    },
  };
}

/**
 * The fetch the listening transport uses: the `GET` that opens the event stream says where it left off
 * (`Last-Event-ID`) and is read through a pass that notes each event id and whether the stream is open, refused
 * (405) or lost. Every other request passes as it is.
 */
export function streamWatch(base: FetchLike, state: StreamState): FetchLike {
  return async (url, init) => {
    if ((init?.method ?? "GET") !== "GET") return base(url, init);
    const headers = new Headers(init?.headers);
    if (state.lastEventId && !headers.has("last-event-id")) headers.set("last-event-id", state.lastEventId);
    let res: Response;
    try {
      res = await base(url, { ...init, headers });
    } catch (error) {
      state.stream = "ended";
      throw error;
    }
    if (res.status === 405) {
      state.stream = "none";
      return res;
    }
    if (!res.ok || !res.body) {
      state.stream = "ended";
      return res;
    }
    state.stream = "open";
    let partial = "";
    const decoder = new TextDecoder();
    const watched = res.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, out) {
          partial += decoder.decode(chunk, { stream: true });
          const lines = partial.split(/\r?\n/);
          partial = lines.pop() ?? "";
          for (const line of lines) {
            const id = /^id: ?(.+)$/.exec(line)?.[1]?.trim();
            if (id) state.lastEventId = id;
          }
          out.enqueue(chunk);
        },
        flush() {
          state.stream = "ended";
        },
      }),
    );
    // A read that fails (the connection dropped) ends the stream too.
    const [forSdk, forEnd] = watched.tee();
    forEnd
      .pipeTo(new WritableStream())
      .catch(() => {})
      .finally(() => {
        state.stream = "ended";
      });
    return new Response(forSdk, { status: res.status, statusText: res.statusText, headers: res.headers });
  };
}

/** The listening session over streamable HTTP: the SSRF guard, our tolerant reads, and no reconnect of the SDK's own. */
export const listenOverHttp: McpListen = async (connection, headers, handlers, options) => {
  const state: StreamState = { stream: "pending", lastEventId: options.lastEventId };
  const transport = new StreamableHTTPClientTransport(new URL(connection.serverUrl), {
    requestInit: { headers },
    fetch: streamWatch(tolerantMcpFetch(outboundFetch({ ownRedirects: true })), state),
    // The manager reconnects with its own backoff and a fresh session: the SDK's tries would race it.
    reconnectionOptions: {
      maxRetries: 0,
      initialReconnectionDelay: 1000,
      maxReconnectionDelay: 1000,
      reconnectionDelayGrowFactor: 1,
    },
  });
  return listenOver(transport, handlers, state);
};

// ── The manager ─────────────────────────────────────────────────────────────

export interface McpEventDeps extends ConnectorDeps {
  /** How to hold a connection's stream (tests: in-process). */
  listen?: McpListen;
  /** How a poll opens its session (tests: in-process); default `deps.connect`, then streamable HTTP. */
  connect?: McpConnect;
  log?: {
    warn(message: string, data?: Record<string, unknown>): void;
    info?(message: string, data?: Record<string, unknown>): void;
  };
  /** This replica's name for its leases; random by default. */
  owner?: string;
  leaseMs?: number;
  /** A routine run was queued (the workers' outbox is woken). */
  onEvent?: () => void;
}

interface Held {
  orgId: string;
  listener: McpListener | null;
  connecting: boolean;
  failures: number;
  retryAt: number;
  subscribed: Set<string>;
  /** Notifications of this connection, handled one after another. */
  chain: Promise<void>;
}

/** Reconnects asked for from the app, read by the managers of this process on their next tick. */
const reconnectAsked = new Set<string>();

/** "Reconectar" on a subscription: the connection's session is opened again at the next tick, its poll run then. */
export function askMcpReconnect(connectionId: string) {
  reconnectAsked.add(connectionId);
}

/** The words kept as a subscription's `last_error`: our own, never what the server said. */
function failureWords(error: unknown) {
  return likelyCause(mcpFailure(error, "open")) ?? "the server couldn't be reached";
}

export interface McpEventTick {
  listening: number;
  polled: number;
  /** Routine runs queued or joined since the last tick (from streams and polls). */
  events: number;
}

export interface McpEventManager {
  tick(now?: Date): Promise<McpEventTick>;
  /** The connections this replica holds a stream for. */
  listening(): string[];
  /** Waits for the notifications already received to be handled (tests). */
  settled(): Promise<void>;
  stop(): Promise<void>;
}

/**
 * The worker side of MCP events: `tick` (every few seconds on the workers) holds a stream for every connection with
 * stream subscriptions whose lease this replica holds or wins, lets go of the rest, and runs the polls that are due.
 */
export function createMcpEventManager(deps: McpEventDeps): McpEventManager {
  const owner = deps.owner ?? `mcp-events-${randomBytes(6).toString("hex")}`;
  const leaseMs = deps.leaseMs ?? MCP_EVENT_LEASE_MS;
  const listen = deps.listen ?? listenOverHttp;
  const held = new Map<string, Held>();
  let events = 0;

  async function liveSubscriptions(connectionId?: string) {
    return deps.db
      .select({ sub: mcpEventSubscriptions, routine: routines, connection: connectorConnections })
      .from(mcpEventSubscriptions)
      .innerJoin(routines, eq(routines.id, mcpEventSubscriptions.routineId))
      .innerJoin(connectorConnections, eq(connectorConnections.id, mcpEventSubscriptions.connectionId))
      .where(
        and(
          eq(mcpEventSubscriptions.active, true),
          eq(routines.active, true),
          isNull(routines.deletedAt),
          isNull(connectorConnections.revokedAt),
          connectionId ? eq(mcpEventSubscriptions.connectionId, connectionId) : undefined,
        ),
      );
  }

  /** Takes or renews the connection's lease for this replica; false while another holds it. */
  async function lease(connectionId: string, now: Date) {
    return deps.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`mcp-events:${connectionId}`}, 0))`);
      const [other] = await tx
        .select({ id: mcpEventSubscriptions.id })
        .from(mcpEventSubscriptions)
        .where(
          and(
            eq(mcpEventSubscriptions.connectionId, connectionId),
            eq(mcpEventSubscriptions.active, true),
            isNotNull(mcpEventSubscriptions.leaseOwner),
            sql`${mcpEventSubscriptions.leaseOwner} <> ${owner}`,
            gt(mcpEventSubscriptions.leaseUntil, now),
          ),
        )
        .limit(1);
      if (other) return false;
      await tx
        .update(mcpEventSubscriptions)
        .set({ leaseOwner: owner, leaseUntil: new Date(now.getTime() + leaseMs) })
        .where(and(eq(mcpEventSubscriptions.connectionId, connectionId), eq(mcpEventSubscriptions.active, true)));
      return true;
    });
  }

  async function release(connectionId: string) {
    await deps.db
      .update(mcpEventSubscriptions)
      .set({ leaseOwner: null, leaseUntil: null })
      .where(and(eq(mcpEventSubscriptions.connectionId, connectionId), eq(mcpEventSubscriptions.leaseOwner, owner)));
  }

  async function drop(connectionId: string) {
    const h = held.get(connectionId);
    held.delete(connectionId);
    await h?.listener?.close().catch(() => {});
    await release(connectionId);
  }

  async function note(connectionId: string, set: Partial<SubscriptionRow>) {
    await deps.db
      .update(mcpEventSubscriptions)
      .set({ ...set, updatedAt: new Date() })
      .where(and(eq(mcpEventSubscriptions.connectionId, connectionId), isNull(mcpEventSubscriptions.pollTool)));
  }

  /** One notification of a held connection: the tool list forgotten, then every subscription it matches. */
  async function receive(connection: ConnectorConnection, method: string, params: Record<string, unknown>) {
    if (method === "notifications/tools/list_changed") forgetMcpTools(connection.id);
    const receivedAt = new Date();
    const rows = (await liveSubscriptions(connection.id)).filter(
      ({ sub }) => !sub.pollTool && methodMatches(sub.method, method),
    );
    const resourceUri = typeof params.uri === "string" ? params.uri : null;
    const matched = rows.filter(
      ({ sub }) => (!sub.resourceUri || sub.resourceUri === resourceUri) && filterMatches(sub.filter, params),
    );
    if (matched.length === 0) return;
    const h = held.get(connection.id);
    let content: string | null = null;
    if (method === "notifications/resources/updated" && resourceUri && h?.listener) {
      // Read only when a routine may take it: what the server holds is read as the connection, for the agent.
      const allowed = await Promise.all(matched.map(({ routine }) => refusalOf(deps.db, routine, connection)));
      if (allowed.some((r) => r === null))
        content = await h.listener.readResource(resourceUri, MCP_EVENT_RESOURCE_CHARS);
    }
    const event: McpEvent = { connectionId: connection.id, method, resourceUri, params, receivedAt, content };
    for (const { routine } of matched) {
      const outcome = await deliver(deps.db, routine, connection, event);
      if (outcome && outcome !== "duplicate") {
        events++;
        deps.onEvent?.();
      }
    }
    await deps.db
      .update(mcpEventSubscriptions)
      .set({ lastEventAt: receivedAt, lastEventId: h?.listener?.lastEventId() ?? null, updatedAt: receivedAt })
      .where(
        sql`${mcpEventSubscriptions.id} in (${sql.join(
          matched.map(({ sub }) => sql`${sub.id}::uuid`),
          sql`, `,
        )})`,
      );
  }

  async function open(connection: ConnectorConnection, subs: SubscriptionRow[], h: Held, now: Date) {
    h.connecting = true;
    try {
      await h.listener?.close().catch(() => {});
      h.listener = null;
      h.subscribed.clear();
      const extra = isCustom(connection) ? undefined : CONNECTOR_CATALOG[connection.connector]?.headers;
      const headers = { ...extra, ...(await connectionHeaders(deps, connection)) };
      const lastEventId = subs.find((s) => s.lastEventId)?.lastEventId ?? null;
      h.listener = await listen(
        connection,
        headers,
        {
          notification: (method, params) => {
            h.chain = h.chain.then(() =>
              receive(connection, method, params).catch((error) =>
                deps.log?.warn("mcp event not delivered", { connectionId: connection.id, method, error }),
              ),
            );
            return h.chain;
          },
        },
        { lastEventId },
      );
      const problems = await subscribeAll(h, subs);
      h.failures = 0;
      await note(connection.id, { lastConnectedAt: now, lastError: problems });
    } catch (error) {
      await noteRefusedSignIn(deps.db, connection, error).catch(() => {});
      h.failures++;
      h.retryAt = now.getTime() + Math.min(RECONNECT_FIRST_MS * 2 ** (h.failures - 1), RECONNECT_MAX_MS);
      await note(connection.id, { lastError: failureWords(error) });
      deps.log?.warn("mcp event stream failed to open", { connectionId: connection.id, failures: h.failures });
    } finally {
      h.connecting = false;
    }
  }

  /** `resources/subscribe` for each resource a subscription names; the words of the first refusal, or null. */
  async function subscribeAll(h: Held, subs: SubscriptionRow[]) {
    let problem: string | null = null;
    for (const uri of new Set(subs.flatMap((s) => (s.resourceUri ? [s.resourceUri] : [])))) {
      if (h.subscribed.has(uri) || !h.listener) continue;
      try {
        await h.listener.subscribe(uri);
        h.subscribed.add(uri);
      } catch {
        problem ??= "the server refused to subscribe to the resource";
      }
    }
    return problem;
  }

  async function keep(connection: ConnectorConnection, subs: SubscriptionRow[], now: Date) {
    let h = held.get(connection.id);
    if (!h) {
      h = {
        orgId: connection.orgId,
        listener: null,
        connecting: false,
        failures: 0,
        retryAt: 0,
        subscribed: new Set(),
        chain: Promise.resolve(),
      };
      held.set(connection.id, h);
    }
    if (h.connecting) return;
    const asked = reconnectAsked.delete(connection.id);
    if (asked) h.retryAt = 0;
    const state = h.listener?.stream();
    if (h.listener && !asked && (state === "open" || state === "pending")) {
      const problem = await subscribeAll(h, subs);
      if (problem) await note(connection.id, { lastError: problem });
      return;
    }
    if (h.listener && state === "none" && !asked) {
      // A server that keeps no stream open can't push: its subscriptions need a poll tool.
      await h.listener.close().catch(() => {});
      h.listener = null;
      h.retryAt = now.getTime() + RECONNECT_MAX_MS;
      await note(connection.id, { lastError: "the server keeps no event stream open, so it can only be polled" });
      return;
    }
    if (h.listener && state === "ended" && !h.retryAt) {
      h.failures++;
      h.retryAt = now.getTime() + Math.min(RECONNECT_FIRST_MS * 2 ** (h.failures - 1), RECONNECT_MAX_MS);
      await note(connection.id, { lastError: "the server's event stream was lost; it is opened again" });
      return;
    }
    if (now.getTime() < h.retryAt) return;
    h.retryAt = 0;
    await open(connection, subs, h, now);
  }

  /** One poll: the read tool called, its items compared with the cursor, each new one an event. */
  async function poll(sub: SubscriptionRow, routine: RoutineRow, connection: ConnectorConnection, now: Date) {
    const tool = sub.pollTool as string;
    const refusal = await refusalOf(deps.db, routine, connection);
    if (refusal) return;
    if (!(await toolOnlyReads(deps.db, connection, tool))) {
      await deps.db
        .update(mcpEventSubscriptions)
        .set({ lastError: "the poll tool isn't one that only reads", updatedAt: now })
        .where(eq(mcpEventSubscriptions.id, sub.id));
      return;
    }
    let result: McpCallResult;
    try {
      const extra = isCustom(connection) ? undefined : CONNECTOR_CATALOG[connection.connector]?.headers;
      const headers = { ...extra, ...(await connectionHeaders(deps, connection)) };
      const session = await (deps.connect ?? connectOverHttp)(connection, headers);
      try {
        result = await session.callTool(tool, {});
      } finally {
        await session.close().catch(() => {});
      }
    } catch (error) {
      await noteRefusedSignIn(deps.db, connection, error).catch(() => {});
      await deps.db
        .update(mcpEventSubscriptions)
        .set({ lastError: failureWords(error), updatedAt: now })
        .where(eq(mcpEventSubscriptions.id, sub.id));
      return;
    }
    if (result.isError) {
      await deps.db
        .update(mcpEventSubscriptions)
        .set({ lastError: "the poll tool answered with an error", updatedAt: now })
        .where(eq(mcpEventSubscriptions.id, sub.id));
      return;
    }
    const items = pollItems(result);
    const seen = cursorOf(sub.pollCursor);
    const fresh = seen ? items.filter((i) => !seen.has(i.id)) : [];
    for (const item of fresh.slice(0, POLL_EVENTS_MAX)) {
      const outcome = await deliver(deps.db, routine, connection, {
        connectionId: connection.id,
        method: `poll/${tool}`,
        resourceUri: null,
        params: { id: item.id, item: item.value },
        receivedAt: now,
      });
      if (outcome && outcome !== "duplicate") {
        events++;
        deps.onEvent?.();
      }
    }
    // The first poll only notes what is there: what already existed starts nothing.
    const taken = new Set(fresh.slice(0, POLL_EVENTS_MAX).map((i) => i.id));
    const known = [
      ...items.filter((i) => !seen || seen.has(i.id) || taken.has(i.id)).map((i) => i.id),
      ...(seen ? [...seen] : []),
    ];
    await deps.db
      .update(mcpEventSubscriptions)
      .set({
        pollCursor: JSON.stringify([...new Set(known)].slice(0, POLL_SEEN_MAX)),
        lastError: null,
        lastConnectedAt: now,
        ...(taken.size > 0 ? { lastEventAt: now } : {}),
        updatedAt: now,
      })
      .where(eq(mcpEventSubscriptions.id, sub.id));
  }

  /** Claims the polls that are due (one replica each: the due time moves on in the same statement). */
  async function duePolls(now: Date) {
    return deps.db
      .update(mcpEventSubscriptions)
      .set({
        pollDueAt: sql`${now.toISOString()}::timestamptz + make_interval(secs => coalesce(${mcpEventSubscriptions.pollIntervalSeconds}, ${MCP_POLL_MIN_SECONDS}))`,
      })
      .where(
        and(
          eq(mcpEventSubscriptions.active, true),
          isNotNull(mcpEventSubscriptions.pollTool),
          or(isNull(mcpEventSubscriptions.pollDueAt), lte(mcpEventSubscriptions.pollDueAt, now)),
        ),
      )
      .returning();
  }

  return {
    async tick(now = new Date()) {
      const rows = await liveSubscriptions();
      const streams = new Map<string, { connection: ConnectorConnection; subs: SubscriptionRow[] }>();
      for (const { sub, connection } of rows) {
        if (sub.pollTool) continue;
        const entry = streams.get(connection.id) ?? { connection, subs: [] };
        entry.subs.push(sub);
        streams.set(connection.id, entry);
      }
      for (const id of [...held.keys()]) if (!streams.has(id)) await drop(id);
      for (const { connection, subs } of streams.values()) {
        if (await lease(connection.id, now)) await keep(connection, subs, now);
        else if (held.has(connection.id)) {
          const h = held.get(connection.id);
          held.delete(connection.id);
          await h?.listener?.close().catch(() => {});
        }
      }
      for (const id of reconnectAsked) {
        // A poll subscription's "Reconectar" runs its poll now.
        await deps.db
          .update(mcpEventSubscriptions)
          .set({ pollDueAt: null })
          .where(and(eq(mcpEventSubscriptions.connectionId, id), isNotNull(mcpEventSubscriptions.pollTool)));
        if (!streams.has(id)) reconnectAsked.delete(id);
      }
      let polled = 0;
      const due = await duePolls(now);
      if (due.length > 0) {
        const byId = new Map(rows.map((r) => [r.sub.id, r]));
        for (const sub of due) {
          const row = byId.get(sub.id);
          if (!row) continue;
          await poll(sub, row.routine, row.connection, now);
          polled++;
        }
      }
      const delivered = events;
      events = 0;
      return { listening: [...held.values()].filter((h) => h.listener).length, polled, events: delivered };
    },
    listening: () => [...held.entries()].filter(([, h]) => h.listener).map(([id]) => id),
    async settled() {
      // Notifications already sent may still be on their way to the handlers: wait until no chain moves.
      for (let i = 0; i < 100; i++) {
        await Bun.sleep(5);
        const chains = [...held.values()].map((h) => h.chain);
        await Promise.all(chains);
        await Bun.sleep(5);
        if ([...held.values()].every((h, j) => h.chain === chains[j])) return;
      }
    },
    async stop() {
      for (const id of [...held.keys()]) await drop(id);
    },
  };
}

/** A poll's answer as items: `items`/`events`/`results`/`data` of its structured answer or JSON text, or the answer. */
export function pollItems(result: Pick<McpCallResult, "content" | "structured">): { id: string; value: unknown }[] {
  let data: unknown = result.structured;
  if (data === undefined) {
    try {
      data = JSON.parse(result.content);
    } catch {
      data = result.content;
    }
  }
  let list: unknown[] = [data];
  if (Array.isArray(data)) list = data;
  else if (data && typeof data === "object") {
    for (const key of ["items", "events", "results", "data", "messages"]) {
      const v = (data as Record<string, unknown>)[key];
      if (Array.isArray(v)) {
        list = v;
        break;
      }
    }
  }
  return list.slice(0, POLL_SEEN_MAX).map((value) => {
    const id =
      value && typeof value === "object" && !Array.isArray(value) ? ownId(value as Record<string, unknown>) : null;
    return { id: id ?? `h:${sha(stableJson(value)).slice(0, 32)}`, value };
  });
}

function cursorOf(cursor: string | null): Set<string> | null {
  if (!cursor) return null;
  try {
    const list: unknown = JSON.parse(cursor);
    return Array.isArray(list) ? new Set(list.filter((x): x is string => typeof x === "string")) : null;
  } catch {
    return null;
  }
}

// ── Managing subscriptions ──────────────────────────────────────────────────

export interface McpEventSubscriptionInput {
  connectionId: string;
  method?: string;
  resourceUri?: string | null;
  filter?: McpEventFilter | null;
  pollTool?: string | null;
  pollIntervalSeconds?: number | null;
  active?: boolean;
}

/** A subscription as the apps show it. */
export interface McpEventSubscriptionView {
  id: string;
  routineId: string;
  connectionId: string;
  connectionName: string;
  method: string;
  resourceUri: string | null;
  filter: McpEventFilter | null;
  pollTool: string | null;
  pollIntervalSeconds: number | null;
  active: boolean;
  /** A replica holds its stream now (a stream subscription), or its poll ran in the last two intervals. */
  listening: boolean;
  lastConnectedAt: string | null;
  lastEventAt: string | null;
  lastError: string | null;
}

const METHOD = /^(\*|[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*(\/\*)?)$/;
const FILTER_ENTRIES = 20;

/** The filter as stored: paths and values checked, nothing else kept. */
export function normalizeMcpEventFilter(raw: unknown): McpEventFilter | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object" || Array.isArray(raw))
    throw new ValidationError("The filter is an object with equals and contains", "mcp_events.filter_invalid");
  const { equals, contains, ...rest } = raw as Record<string, unknown>;
  if (Object.keys(rest).length > 0)
    throw new ValidationError("The filter takes only equals and contains", "mcp_events.filter_invalid");
  const out: McpEventFilter = {};
  const path = (p: string) => {
    if (!/^[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*$/.test(p) || p.length > 200)
      throw new ValidationError("A filter path is like data.level", "mcp_events.filter_invalid");
  };
  let entries = 0;
  if (equals !== undefined) {
    if (!equals || typeof equals !== "object" || Array.isArray(equals))
      throw new ValidationError("equals maps paths to values", "mcp_events.filter_invalid");
    out.equals = {};
    for (const [k, v] of Object.entries(equals)) {
      path(k);
      if (v !== null && !["string", "number", "boolean"].includes(typeof v))
        throw new ValidationError("equals takes text, numbers, true, false or null", "mcp_events.filter_invalid");
      if (typeof v === "string" && v.length > 500)
        throw new ValidationError("A filter value is 500 characters at most", "mcp_events.filter_invalid");
      out.equals[k] = v as string | number | boolean | null;
      entries++;
    }
  }
  if (contains !== undefined) {
    if (!contains || typeof contains !== "object" || Array.isArray(contains))
      throw new ValidationError("contains maps paths to text", "mcp_events.filter_invalid");
    out.contains = {};
    for (const [k, v] of Object.entries(contains)) {
      path(k);
      if (typeof v !== "string" || !v || v.length > 500)
        throw new ValidationError("contains takes text", "mcp_events.filter_invalid");
      out.contains[k] = v;
      entries++;
    }
  }
  if (entries > FILTER_ENTRIES)
    throw new ValidationError("A filter has 20 conditions at most", "mcp_events.filter_invalid");
  return entries > 0 ? out : null;
}

async function routineFor(db: Database, actorId: string, orgId: string, routineId: string) {
  const [routine] = await db
    .select()
    .from(routines)
    .where(and(eq(routines.id, routineId), eq(routines.orgId, orgId), isNull(routines.deletedAt)));
  if (!routine) throw new NotFoundError("Routine not found");
  if (!routine.agentId) throw new ValidationError("The routine has no agent", "mcp_events.no_agent");
  await requireRoutineManager(db, actorId, orgId, routine.agentId);
  if (routine.triggerType !== "event" || routine.event !== MCP_EVENT)
    throw new ValidationError("The routine doesn't wait on MCP events", "mcp_events.not_mcp_routine");
  return routine;
}

async function connectionFor(db: Database, orgId: string, connectionId: string) {
  const [connection] = await db
    .select()
    .from(connectorConnections)
    .where(
      and(
        eq(connectorConnections.id, connectionId),
        eq(connectorConnections.orgId, orgId),
        isNull(connectorConnections.revokedAt),
      ),
    );
  if (!connection || !/^https?:\/\//.test(connection.serverUrl))
    throw new ValidationError("Pick a connected MCP server", "mcp_events.connection_not_found");
  return connection;
}

function toView(row: SubscriptionRow, connectionName: string, now = new Date()): McpEventSubscriptionView {
  const pollFresh =
    row.pollTool && row.lastConnectedAt
      ? now.getTime() - row.lastConnectedAt.getTime() < 2 * (row.pollIntervalSeconds ?? MCP_POLL_MIN_SECONDS) * 1000
      : false;
  return {
    id: row.id,
    routineId: row.routineId,
    connectionId: row.connectionId,
    connectionName,
    method: row.method,
    resourceUri: row.resourceUri,
    filter: row.filter ?? null,
    pollTool: row.pollTool,
    pollIntervalSeconds: row.pollIntervalSeconds,
    active: row.active,
    listening: row.pollTool ? pollFresh && !row.lastError : !!row.leaseUntil && row.leaseUntil > now,
    lastConnectedAt: row.lastConnectedAt?.toISOString() ?? null,
    lastEventAt: row.lastEventAt?.toISOString() ?? null,
    lastError: row.lastError,
  };
}

/** The routine's subscriptions, for who manages it. */
export async function listMcpEventSubscriptions(db: Database, actorId: string, orgId: string, routineId: string) {
  await routineFor(db, actorId, orgId, routineId);
  const rows = await db
    .select({ sub: mcpEventSubscriptions, connection: connectorConnections })
    .from(mcpEventSubscriptions)
    .innerJoin(connectorConnections, eq(connectorConnections.id, mcpEventSubscriptions.connectionId))
    .where(and(eq(mcpEventSubscriptions.orgId, orgId), eq(mcpEventSubscriptions.routineId, routineId)))
    .orderBy(mcpEventSubscriptions.createdAt);
  return rows.map(({ sub, connection }) => toView(sub, auditLabel(connection)));
}

/** What a subscription's fields come to, checked: the method, the resource, the filter and the poll. */
async function checked(
  db: Database,
  routine: RoutineRow,
  input: McpEventSubscriptionInput,
): Promise<{ connection: ConnectorConnection; values: Partial<SubscriptionRow> }> {
  const connection = await connectionFor(db, routine.orgId, input.connectionId);
  if (connection.ownerUserId) {
    const notYours = await connectorNotYours(db, routine.orgId, connection, routine.createdByUserId);
    if (notYours) throw notYours;
  }
  if (!(await agentReadsConnection(db, routine.orgId, routine.agentId as string, connection.id)))
    throw new ValidationError(
      "Let the agent read this connection before a routine can wait on it",
      "mcp_events.agent_cannot_read",
    );
  const method = (input.method ?? "*").trim() || "*";
  if (method.length > 200 || !METHOD.test(method))
    throw new ValidationError("A method is like notifications/message, notifications/* or *", "mcp_events.method");
  const resourceUri = input.resourceUri?.trim() || null;
  if (resourceUri && (resourceUri.length > 2000 || !/^[a-z][a-z0-9+.-]*:/i.test(resourceUri)))
    throw new ValidationError("A resource is an address like file:///report.md", "mcp_events.resource_invalid");
  const pollTool = input.pollTool?.trim() || null;
  let pollIntervalSeconds: number | null = null;
  if (pollTool) {
    if (pollTool.length > 200 || !(await toolOnlyReads(db, connection, pollTool)))
      throw new ValidationError("Pick a tool of this server that only reads", "mcp_events.poll_tool_not_read");
    pollIntervalSeconds = Math.round(input.pollIntervalSeconds ?? 300);
    if (
      !Number.isFinite(pollIntervalSeconds) ||
      pollIntervalSeconds < MCP_POLL_MIN_SECONDS ||
      pollIntervalSeconds > MCP_POLL_MAX_SECONDS
    )
      throw new ValidationError("Poll between every minute and once a day", "mcp_events.poll_interval");
  }
  return {
    connection,
    values: {
      connectionId: connection.id,
      method,
      resourceUri,
      filter: normalizeMcpEventFilter(input.filter),
      pollTool,
      pollIntervalSeconds,
      ...(input.active !== undefined ? { active: input.active } : {}),
    },
  };
}

export async function createMcpEventSubscription(
  db: Database,
  actorId: string,
  orgId: string,
  routineId: string,
  input: McpEventSubscriptionInput,
) {
  const routine = await routineFor(db, actorId, orgId, routineId);
  const [{ n }] = (await db
    .select({ n: sql<number>`count(*)::int` })
    .from(mcpEventSubscriptions)
    .where(eq(mcpEventSubscriptions.routineId, routineId))) as [{ n: number }];
  if (n >= SUBSCRIPTIONS_PER_ROUTINE)
    throw new ValidationError("A routine listens to 10 servers or rules at most", "mcp_events.too_many");
  const { connection, values } = await checked(db, routine, input);
  const [row] = await db
    .insert(mcpEventSubscriptions)
    .values({ ...values, orgId, routineId, connectionId: connection.id })
    .returning();
  await recordAudit(db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "routine.mcp_event_subscribed",
    target: { type: "routine", id: routineId },
    details: { connectionId: connection.id, method: values.method, poll: !!values.pollTool },
  });
  return toView(row as SubscriptionRow, auditLabel(connection));
}

async function subscriptionFor(db: Database, actorId: string, orgId: string, id: string) {
  const [row] = await db
    .select()
    .from(mcpEventSubscriptions)
    .where(and(eq(mcpEventSubscriptions.id, id), eq(mcpEventSubscriptions.orgId, orgId)));
  if (!row) throw new NotFoundError("Subscription not found");
  const routine = await routineFor(db, actorId, orgId, row.routineId);
  return { row, routine };
}

export async function updateMcpEventSubscription(
  db: Database,
  actorId: string,
  orgId: string,
  id: string,
  input: Partial<McpEventSubscriptionInput>,
) {
  const { row, routine } = await subscriptionFor(db, actorId, orgId, id);
  const { connection, values } = await checked(db, routine, {
    connectionId: input.connectionId ?? row.connectionId,
    method: input.method ?? row.method,
    resourceUri: input.resourceUri === undefined ? row.resourceUri : input.resourceUri,
    filter: input.filter === undefined ? row.filter : input.filter,
    pollTool: input.pollTool === undefined ? row.pollTool : input.pollTool,
    pollIntervalSeconds: input.pollIntervalSeconds === undefined ? row.pollIntervalSeconds : input.pollIntervalSeconds,
    active: input.active,
  });
  const changedSource =
    values.connectionId !== row.connectionId || values.pollTool !== row.pollTool || values.method !== row.method;
  const [updated] = await db
    .update(mcpEventSubscriptions)
    .set({
      ...values,
      ...(changedSource ? { pollCursor: null, pollDueAt: null, lastError: null, lastEventId: null } : {}),
      updatedAt: new Date(),
    })
    .where(eq(mcpEventSubscriptions.id, id))
    .returning();
  askMcpReconnect(connection.id);
  return toView(updated as SubscriptionRow, auditLabel(connection));
}

export async function deleteMcpEventSubscription(db: Database, actorId: string, orgId: string, id: string) {
  const { row } = await subscriptionFor(db, actorId, orgId, id);
  await db.delete(mcpEventSubscriptions).where(eq(mcpEventSubscriptions.id, id));
  await recordAudit(db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "routine.mcp_event_unsubscribed",
    target: { type: "routine", id: row.routineId },
    details: { connectionId: row.connectionId },
  });
}

/** "Reconectar": the error forgotten and the session opened again (or the poll run) at the next tick. */
export async function reconnectMcpEventSubscription(db: Database, actorId: string, orgId: string, id: string) {
  const { row } = await subscriptionFor(db, actorId, orgId, id);
  const [updated] = await db
    .update(mcpEventSubscriptions)
    .set({ lastError: null, pollDueAt: null, updatedAt: new Date() })
    .where(eq(mcpEventSubscriptions.id, id))
    .returning();
  askMcpReconnect(row.connectionId);
  const connection = await connectionFor(db, orgId, row.connectionId).catch(() => null);
  return toView(updated as SubscriptionRow, connection ? auditLabel(connection) : "");
}
