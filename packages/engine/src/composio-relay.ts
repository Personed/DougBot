import { createHmac } from "node:crypto";
import {
  type ComposioAccount,
  ComposioActionError,
  type ComposioClient,
  type ComposioMailToolkit,
  type ComposioWebhookEvent,
  type KeyWrapper,
  type RateLimiter,
} from "@talos/adapters";
import { and, type Database, desc, eq, gte, isNull, lte, or, schema, sql } from "@talos/db";
import { forgetComposioAccount } from "./connectors/composio";
import { MCP_PRESETS } from "./connectors/presets";
import { openSecret, randomToken, type SealedSecret, safeEqual, sealSecret, sha256 } from "./crypto";
import { NotFoundError, ValidationError } from "./errors";
import { enqueue, type JobHandler, PermanentJobError } from "./outbox";

const {
  composioRelayInstallations: installations,
  composioRelayAccounts: relayAccounts,
  composioRelayTriggers: relayTriggers,
  composioRelayUsageDays: usageDays,
} = schema;

/**
 * TALOS's connector relay, the relay's side (docs/adr/doug-0072-connectors-via-talos.md), on the server that has
 * TALOS's Composio key (`COMPOSIO_RELAY_SERVE`, talos.app). A self-hosted installation without a key of its own
 * registers here on its own (no account), then asks for what it would ask Composio. Each installation's Composio users
 * are its own users' ids under its id (`relayUserId`), every account and trigger it makes is kept against it, and every
 * call on one is checked against that list: an installation never reads, runs or deletes another's. Its tool runs are
 * limited per hour and per month, counted per day and toolkit (TALOS's cost of it), and its operator can cut it off.
 * Tool arguments and answers pass through, never stored or logged.
 */

export type RelayInstallation = typeof installations.$inferSelect;

export const COMPOSIO_RELAY_LIMITS = {
  /** Tool runs (and address reads) per installation per hour. */
  perHour: { limit: 2000, windowMs: 3600_000 },
  /** Connect Links per installation per hour. */
  connectsPerHour: { limit: 60, windowMs: 3600_000 },
  /** Any request per installation per minute (tool lists, account reads, triggers included). */
  perMinute: { limit: 600, windowMs: 60_000 },
} as const;

/** `lastSeenAt` (and the public address) move at most this often. */
const SEEN_EVERY_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** An installation's own Composio user ids, as `composioUserId` makes them: a workspace, or a person in it. */
const INSTALLATION_USER =
  /^org_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:_u_[A-Za-z0-9_-]{1,80})?$/;
const WEBHOOK_SECRET_AAD = "composio_relay_installations:webhook_secret";

/** The job that hands a Composio event on to the installation whose account it is. */
export const COMPOSIO_RELAY_FORWARD_JOB = "composio_relay.forward";

/** The toolkits the relay serves: the ones TALOS's catalog offers through Composio, and the mailboxes. */
export const RELAY_TOOLKITS: ReadonlySet<string> = new Set([
  ...MCP_PRESETS.flatMap((p) => (p.composio ? [p.composio.toolkit] : [])),
  "gmail",
  "outlook",
]);

/** The action prefixes of a toolkit (`INSTAGRAM_`, a preset's own `prefix` too). */
const PREFIXES = new Map<string, string[]>();
for (const toolkit of RELAY_TOOLKITS) PREFIXES.set(toolkit, [`${toolkit.toUpperCase()}_`]);
for (const p of MCP_PRESETS) {
  if (p.composio?.prefix) PREFIXES.get(p.composio.toolkit)?.push(p.composio.prefix.toUpperCase());
}

/** The Composio user id an installation's user id is at TALOS's project: its own, under the installation's id. */
export function relayUserId(installationId: string, userId: string): string {
  if (!INSTALLATION_USER.test(userId)) throw new ValidationError("userId is not a workspace's Composio user");
  return `relay_${installationId}_${userId}`;
}

export interface ComposioRelayDeps {
  db: Database;
  /** TALOS's own Composio client (its key). */
  client: ComposioClient;
  rateLimiter: RateLimiter;
  /** Seals and opens the webhook secrets: the first seals. */
  keyWrappers: () => KeyWrapper[];
  /** Billed calls an installation may make per calendar month (UTC); 0: no cap. */
  monthlyCap: number;
  now?: () => Date;
}

/** The installation is over one of its limits: the route answers 429 (or `monthly_limit`). */
export class RelayLimitError extends Error {
  constructor(
    readonly code: "rate_limited" | "monthly_limit",
    message: string,
    readonly resetAt: Date,
  ) {
    super(message);
    this.name = "RelayLimitError";
  }
}

/** An address an installation gives as its own: http(s), no user or password, at most 300 characters. */
export function installationUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 300) return null;
  try {
    const url = new URL(raw.trim());
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** A new installation: its id, its secret and its webhook secret, shown only now (the relay keeps the secret's hash). */
export async function registerComposioRelay(
  deps: Pick<ComposioRelayDeps, "db" | "keyWrappers">,
  input: { publicUrl?: unknown; version?: unknown },
): Promise<{ instanceId: string; secret: string; webhookSecret: string }> {
  const [sealer] = deps.keyWrappers();
  if (!sealer) throw new Error("no key wrapper to seal the webhook secret");
  const secret = randomToken(32);
  const webhookSecret = `whsec_${Buffer.from(randomToken(32)).toString("base64")}`;
  const id = Bun.randomUUIDv7();
  await deps.db.insert(installations).values({
    id,
    secretHash: sha256(secret),
    webhookSecret: JSON.stringify(await sealSecret(sealer, webhookSecret, `${WEBHOOK_SECRET_AAD}:${id}`)),
    publicUrl: installationUrl(input.publicUrl),
    version: typeof input.version === "string" ? input.version.slice(0, 40) : null,
  });
  return { instanceId: id, secret, webhookSecret };
}

/**
 * Who is calling, from `Authorization: Bearer <instanceId>.<secret>`. Unknown id or wrong secret: `unauthorized` (the
 * client registers again). Cut off by the operator: `blocked`. `publicUrl`: the address it says it has now, kept.
 */
export async function authenticateComposioRelay(
  db: Database,
  bearer: string | null | undefined,
  publicUrl?: string | null,
  now = new Date(),
): Promise<RelayInstallation | "unauthorized" | "blocked"> {
  const token = (bearer ?? "").replace(/^Bearer\s+/i, "").trim();
  const dot = token.indexOf(".");
  if (dot <= 0) return "unauthorized";
  const id = token.slice(0, dot);
  const secret = token.slice(dot + 1);
  if (!UUID.test(id) || !secret || secret.length > 200) return "unauthorized";
  const [row] = await db.select().from(installations).where(eq(installations.id, id)).limit(1);
  const hash = sha256(secret);
  if (!row || !safeEqual(hash, row.secretHash)) return "unauthorized";
  if (row.blockedAt) return "blocked";
  const address = installationUrl(publicUrl);
  const moved = address !== null && address !== row.publicUrl;
  if (moved || now.getTime() - row.lastSeenAt.getTime() >= SEEN_EVERY_MS) {
    const set = { lastSeenAt: now, ...(moved ? { publicUrl: address } : {}) };
    await db.update(installations).set(set).where(eq(installations.id, row.id));
    Object.assign(row, set);
  }
  return row;
}

const dayOf = (at: Date) => at.toISOString().slice(0, 10);
const monthOf = (at: Date) => at.toISOString().slice(0, 7);

async function countUsage(
  db: Database,
  installationId: string,
  toolkit: string,
  at: Date,
  add: { executions?: number; failures?: number; connections?: number; events?: number },
) {
  const values = {
    executions: add.executions ?? 0,
    failures: add.failures ?? 0,
    connections: add.connections ?? 0,
    events: add.events ?? 0,
  };
  await db
    .insert(usageDays)
    .values({ day: dayOf(at), installationId, toolkit, ...values })
    .onConflictDoUpdate({
      target: [usageDays.day, usageDays.installationId, usageDays.toolkit],
      set: {
        executions: sql`${usageDays.executions} + ${values.executions}`,
        failures: sql`${usageDays.failures} + ${values.failures}`,
        connections: sql`${usageDays.connections} + ${values.connections}`,
        events: sql`${usageDays.events} + ${values.events}`,
      },
    });
}

/** One request's share of the per-minute limit. */
export async function relayRequestAllowed(
  deps: Pick<ComposioRelayDeps, "rateLimiter">,
  installation: RelayInstallation,
) {
  const r = await deps.rateLimiter.consume(`composio-relay:m:${installation.id}`, COMPOSIO_RELAY_LIMITS.perMinute);
  if (!r.allowed) throw new RelayLimitError("rate_limited", "Too many requests from this installation", r.resetAt);
}

/**
 * One billed call (a tool run or an address read): the hour's share, then the month's, counted in one statement that
 * adds one only under the cap.
 */
async function meterCall(deps: ComposioRelayDeps, installation: RelayInstallation) {
  const hour = await deps.rateLimiter.consume(`composio-relay:h:${installation.id}`, COMPOSIO_RELAY_LIMITS.perHour);
  if (!hour.allowed) {
    throw new RelayLimitError("rate_limited", "This installation made too many Composio calls this hour", hour.resetAt);
  }
  const now = deps.now?.() ?? new Date();
  const month = monthOf(now);
  const cap = deps.monthlyCap;
  const [counted] = await deps.db
    .update(installations)
    .set({
      month,
      monthCalls: sql`CASE WHEN ${installations.month} = ${month} THEN ${installations.monthCalls} + 1 ELSE 1 END`,
      calls: sql`${installations.calls} + 1`,
    })
    .where(
      and(
        eq(installations.id, installation.id),
        cap > 0
          ? or(
              isNull(installations.month),
              sql`${installations.month} <> ${month}`,
              sql`${installations.monthCalls} < ${cap}`,
            )
          : undefined,
      ),
    )
    .returning({ id: installations.id });
  if (!counted) {
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    throw new RelayLimitError(
      "monthly_limit",
      `This installation used its ${cap.toLocaleString("en")} calls to apps through TALOS this month. They come back on ${next.toISOString().slice(0, 10)}; a Composio key of its own (COMPOSIO_API_KEY) has no such limit.`,
      next,
    );
  }
}

/** The account if it is this installation's, else null. */
async function ownAccount(db: Database, installation: RelayInstallation, accountId: unknown) {
  if (typeof accountId !== "string" || !accountId || accountId.length > 200) return null;
  const [row] = await db
    .select()
    .from(relayAccounts)
    .where(and(eq(relayAccounts.connectedAccountId, accountId), eq(relayAccounts.installationId, installation.id)))
    .limit(1);
  return row ?? null;
}

const str = (v: unknown, max = 500) => (typeof v === "string" && v.length > 0 && v.length <= max ? v : null);

function toolkitOf(raw: unknown): string {
  const toolkit = typeof raw === "string" ? raw.toLowerCase() : "";
  if (!RELAY_TOOLKITS.has(toolkit)) throw new ValidationError("toolkit is not one TALOS offers", "relay.toolkit");
  return toolkit;
}

/** A Connect Link for one of the installation's users, kept against it. */
export async function relayConnectLink(
  deps: ComposioRelayDeps,
  installation: RelayInstallation,
  input: Record<string, unknown>,
) {
  const toolkit = toolkitOf(input.toolkit);
  const userId = relayUserId(installation.id, str(input.userId, 200) ?? "");
  const callbackUrl = str(input.callbackUrl, 2000);
  if (!callbackUrl || !installationUrl(callbackUrl))
    throw new ValidationError("callbackUrl must be an http(s) address");
  const r = await deps.rateLimiter.consume(
    `composio-relay:c:${installation.id}`,
    COMPOSIO_RELAY_LIMITS.connectsPerHour,
  );
  if (!r.allowed) throw new RelayLimitError("rate_limited", "Too many connections started this hour", r.resetAt);
  const link = await deps.client.createConnectLink({ toolkit, userId, callbackUrl });
  const now = deps.now?.() ?? new Date();
  await deps.db
    .insert(relayAccounts)
    .values({ connectedAccountId: link.connectedAccountId, installationId: installation.id, toolkit, userId })
    .onConflictDoNothing();
  await deps.db
    .update(installations)
    .set({ connections: sql`${installations.connections} + 1` })
    .where(eq(installations.id, installation.id));
  await countUsage(deps.db, installation.id, toolkit, now, { connections: 1 });
  return link;
}

/** An account's state, only if it is the installation's: any other reads as `failed`, as Composio's unknown one does. */
export async function relayGetAccount(
  deps: ComposioRelayDeps,
  installation: RelayInstallation,
  input: Record<string, unknown>,
) {
  const own = await ownAccount(deps.db, installation, input.id);
  if (!own) return { status: "failed" as const, address: null };
  const readAddress = input.readAddress !== false;
  if (readAddress) await meterCall(deps, installation);
  return deps.client.getConnectedAccount(own.connectedAccountId, own.userId, { readAddress });
}

/**
 * Deletes one of the installation's accounts. Never revoked at the provider: Composio's Google and Microsoft apps share
 * a grant across every account of the same person in TALOS's project, other installations' included.
 */
export async function relayDeleteAccount(
  deps: ComposioRelayDeps,
  installation: RelayInstallation,
  input: Record<string, unknown>,
) {
  const own = await ownAccount(deps.db, installation, input.id);
  if (!own) return;
  await deps.client.deleteConnectedAccount(own.connectedAccountId, { revoke: false });
  await deps.db.delete(relayAccounts).where(eq(relayAccounts.connectedAccountId, own.connectedAccountId));
}

export async function relayListTools(deps: ComposioRelayDeps, input: Record<string, unknown>) {
  const toolkit = toolkitOf(input.toolkit);
  const version = str(input.version, 40);
  if (!version) throw new ValidationError("version: Required");
  return deps.client.listTools(toolkit, version);
}

/** A place for a file an action of a toolkit takes (an email's attachment); the bytes never pass through the relay. */
export async function relayCreateUpload(deps: ComposioRelayDeps, input: Record<string, unknown>) {
  const toolkit = toolkitOf(input.toolkit);
  const slug = str(input.slug, 120)?.toUpperCase();
  const filename = str(input.filename, 300);
  const contentType = str(input.contentType, 200);
  const md5 = str(input.md5, 32);
  if (!slug || !filename || !contentType || !md5 || !/^[0-9a-f]{32}$/.test(md5)) {
    throw new ValidationError("slug, filename, contentType and md5: Required");
  }
  return deps.client.createUpload({ toolkit, slug, filename, contentType, md5 });
}

/** Runs one of a toolkit's actions on one of the installation's accounts of that toolkit. */
export async function relayExecute(
  deps: ComposioRelayDeps,
  installation: RelayInstallation,
  input: Record<string, unknown>,
) {
  const slug = str(input.slug, 120)?.toUpperCase();
  const account = (input.account ?? {}) as Partial<ComposioAccount>;
  const own = await ownAccount(deps.db, installation, account.connectedAccountId);
  if (!own) throw new NotFoundError("Not one of this installation's accounts", "relay.not_yours");
  if (!slug || !(PREFIXES.get(own.toolkit) ?? []).some((p) => slug.startsWith(p))) {
    throw new ValidationError(`${slug ?? "The action"} is not an action of ${own.toolkit}`, "relay.action");
  }
  const args = input.args && typeof input.args === "object" && !Array.isArray(input.args) ? input.args : {};
  const version = str(input.version, 40) ?? undefined;
  await meterCall(deps, installation);
  const now = deps.now?.() ?? new Date();
  try {
    const data = await deps.client.executeTool(
      slug,
      { connectedAccountId: own.connectedAccountId, userId: own.userId, toolkit: own.toolkit },
      args as Record<string, unknown>,
      version,
    );
    await countUsage(deps.db, installation.id, own.toolkit, now, { executions: 1 });
    return data;
  } catch (error) {
    if (error instanceof ComposioActionError) {
      await countUsage(deps.db, installation.id, own.toolkit, now, { executions: 1, failures: 1 });
    }
    throw error;
  }
}

export async function relayCreateMailTrigger(
  deps: ComposioRelayDeps,
  installation: RelayInstallation,
  input: Record<string, unknown>,
) {
  const own = await ownAccount(deps.db, installation, input.connectedAccountId);
  if (!own || (own.toolkit !== "gmail" && own.toolkit !== "outlook")) {
    throw new NotFoundError("Not one of this installation's mailboxes", "relay.not_yours");
  }
  const query = typeof input.query === "string" ? input.query.slice(0, 500) : null;
  const created = await deps.client.createMailTrigger({
    toolkit: own.toolkit as ComposioMailToolkit,
    connectedAccountId: own.connectedAccountId,
    userId: own.userId,
    query,
  });
  await deps.db
    .insert(relayTriggers)
    .values({
      triggerId: created.triggerId,
      installationId: installation.id,
      connectedAccountId: own.connectedAccountId,
    })
    .onConflictDoNothing();
  return created;
}

export async function relayDeleteTrigger(
  deps: ComposioRelayDeps,
  installation: RelayInstallation,
  input: Record<string, unknown>,
) {
  const triggerId = str(input.triggerId, 200);
  if (!triggerId) return;
  const [own] = await deps.db
    .select({ id: relayTriggers.triggerId })
    .from(relayTriggers)
    .where(and(eq(relayTriggers.triggerId, triggerId), eq(relayTriggers.installationId, installation.id)));
  if (!own) return;
  await deps.client.deleteTrigger(triggerId);
  await deps.db.delete(relayTriggers).where(eq(relayTriggers.triggerId, triggerId));
}

// ── Composio's events, handed on ────────────────────────────────────────────

/**
 * On the relay's own webhook: an event about another installation's account or trigger is queued for it (true), with
 * the body as Composio sent it; one of a cut-off installation is dropped (true too: it is nobody's here). Anything
 * else is this server's own (false).
 */
export async function forwardRelayEvent(db: Database, event: ComposioWebhookEvent, rawBody: string): Promise<boolean> {
  let installationId: string | null = null;
  let toolkit = "";
  if (event.type === "mail.received" || event.type === "account.expired") {
    const [row] = await db
      .select({ installationId: relayAccounts.installationId, toolkit: relayAccounts.toolkit })
      .from(relayAccounts)
      .where(eq(relayAccounts.connectedAccountId, event.connectedAccountId));
    installationId = row?.installationId ?? null;
    toolkit = row?.toolkit ?? "";
  } else if (event.type === "trigger.disabled") {
    const [row] = await db
      .select({ installationId: relayTriggers.installationId })
      .from(relayTriggers)
      .where(eq(relayTriggers.triggerId, event.triggerId));
    installationId = row?.installationId ?? null;
  }
  if (!installationId) return false;
  const [installation] = await db
    .select({ blockedAt: installations.blockedAt, publicUrl: installations.publicUrl })
    .from(installations)
    .where(eq(installations.id, installationId));
  if (!installation || installation.blockedAt || !installation.publicUrl) return true;
  if (event.type === "mail.received") await countUsage(db, installationId, toolkit, new Date(), { events: 1 });
  await enqueue(db, {
    orgId: null,
    kind: COMPOSIO_RELAY_FORWARD_JOB,
    payload: { installationId, body: rawBody },
    maxAttempts: 6,
  });
  return true;
}

/** Signs a body the way Standard Webhooks (and Composio) do: `v1,<base64 HMAC-SHA256 of id.timestamp.body>`. */
export function signStandardWebhook(secret: string, id: string, timestampSeconds: number, body: string): string {
  const key = secret.startsWith("whsec_") ? Buffer.from(secret.slice(6), "base64") : secret;
  return `v1,${createHmac("sha256", key).update(`${id}.${timestampSeconds}.${body}`).digest("base64")}`;
}

/**
 * Hands one event on to its installation's `/api/webhooks/composio`, signed with its webhook secret. `fetch` is the
 * public-address one in production: an installation's address never reaches this server's own network.
 */
export function composioRelayForwardHandler(deps: {
  db: Database;
  keyWrappers: () => KeyWrapper[];
  fetch?: typeof fetch;
}): JobHandler {
  return async (job) => {
    const installationId = String(job.payload.installationId ?? "");
    const body = String(job.payload.body ?? "");
    if (!UUID.test(installationId) || !body) return;
    const [row] = await deps.db.select().from(installations).where(eq(installations.id, installationId));
    if (!row || row.blockedAt || !row.publicUrl) return;
    const secret = await openSecret(
      deps.keyWrappers(),
      JSON.parse(row.webhookSecret) as SealedSecret,
      `${WEBHOOK_SECRET_AAD}:${row.id}`,
    );
    const id = `relay_${job.id}`;
    const ts = Math.floor(Date.now() / 1000);
    const res = await (deps.fetch ?? fetch)(`${row.publicUrl}/api/webhooks/composio`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "webhook-id": id,
        "webhook-timestamp": String(ts),
        "webhook-signature": signStandardWebhook(secret, id, ts, body),
      },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    // Gone or never set up there: nothing a retry fixes.
    if (res.status === 404 || res.status === 401)
      throw new PermanentJobError(`installation answered ${res.status}`, res.status);
    if (!res.ok) throw new Error(`installation answered ${res.status}`);
  };
}

// ── The operator's view and switch ──────────────────────────────────────────

const hostOf = (url: string | null) => {
  try {
    return url ? new URL(url).host : null;
  } catch {
    return null;
  }
};

/** The relay's installations, with their use over `[from, to]` (UTC days): TALOS's cost per installation. */
export async function listRelayInstallations(db: Database, input: { from: string; to: string; limit?: number }) {
  const rows = await db
    .select()
    .from(installations)
    .orderBy(desc(installations.lastSeenAt))
    .limit(Math.min(Math.max(input.limit ?? 200, 1), 500));
  const usage = await db
    .select({
      installationId: usageDays.installationId,
      toolkit: usageDays.toolkit,
      executions: sql<number>`sum(${usageDays.executions})::int`,
      failures: sql<number>`sum(${usageDays.failures})::int`,
      connections: sql<number>`sum(${usageDays.connections})::int`,
      events: sql<number>`sum(${usageDays.events})::int`,
    })
    .from(usageDays)
    .where(and(gte(usageDays.day, input.from), lte(usageDays.day, input.to)))
    .groupBy(usageDays.installationId, usageDays.toolkit);
  const accounts = await db
    .select({ installationId: relayAccounts.installationId, n: sql<number>`count(*)::int` })
    .from(relayAccounts)
    .groupBy(relayAccounts.installationId);
  return rows.map((r) => ({
    id: r.id,
    host: hostOf(r.publicUrl),
    version: r.version,
    createdAt: r.createdAt.toISOString(),
    lastSeenAt: r.lastSeenAt.toISOString(),
    blocked: r.blockedAt !== null,
    month: r.month,
    monthCalls: r.monthCalls,
    calls: r.calls,
    connections: r.connections,
    accounts: accounts.find((a) => a.installationId === r.id)?.n ?? 0,
    toolkits: usage
      .filter((u) => u.installationId === r.id)
      .map(({ installationId: _, ...u }) => u)
      .sort((a, b) => b.executions - a.executions),
  }));
}

/**
 * Cuts an installation off (or lets it back). Cut off, its requests are refused and its events dropped; `forget` also
 * deletes its Composio accounts at TALOS's project, so nothing of it keeps a token there.
 */
export async function setRelayInstallationBlocked(
  deps: { db: Database; client?: Pick<ComposioClient, "deleteConnectedAccount"> | null },
  id: string,
  blocked: boolean,
  options: { forget?: boolean } = {},
) {
  if (!UUID.test(id)) throw new NotFoundError("No such installation");
  const [row] = await deps.db
    .update(installations)
    .set({ blockedAt: blocked ? new Date() : null })
    .where(eq(installations.id, id))
    .returning({ id: installations.id });
  if (!row) throw new NotFoundError("No such installation");
  let forgotten = 0;
  if (blocked && options.forget && deps.client) {
    const accounts = await deps.db
      .select({ id: relayAccounts.connectedAccountId })
      .from(relayAccounts)
      .where(eq(relayAccounts.installationId, id));
    for (const a of accounts) {
      await forgetComposioAccount(deps.client, a.id);
      forgotten++;
    }
    await deps.db.delete(relayAccounts).where(eq(relayAccounts.installationId, id));
  }
  return { id, blocked, forgotten };
}
