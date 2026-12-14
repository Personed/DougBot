import type { RateLimiter } from "@talos/adapters";
import { and, type Database, eq, isNotNull, isNull, lt, ne, schema, sql } from "@talos/db";
import { randomToken, safeEqual, sha256 } from "../crypto";

const { walletRelayInstallations: installations } = schema;

/**
 * TALOS's wallet relay, the relay's side (docs/adr/doug-0135-doug-wallet.md §5), on a server that reaches the wallet
 * service itself and runs the relay (`WALLET_RELAY_SERVE`, talos.app). A self-hosted installation registers here on
 * its own (no account) and then reaches, for each of its workspaces, a wallet of its own at the wallet service, under a
 * key only the relay builds (`relayWalletKey`): it can never name another installation's wallet, nor one of the
 * relay's own workspaces. The wallet's own routes pass through an allowlist (`relayPassthrough`); charging is the
 * relay's alone. Nothing of a request or an answer is kept or logged.
 */

export type WalletRelayInstallation = typeof installations.$inferSelect;

export const WALLET_RELAY_LIMITS = {
  /** Any request per installation per minute. */
  perMinute: { limit: 1200, windowMs: 60_000 },
  /**
   * Registrations per source address per hour (an installation registers once). No ceiling for everyone together:
   * one would let a hundred addresses keep every new installation out for an hour (addendum 2026-12-05).
   */
  registerPerIp: { limit: 10, windowMs: 3600_000 },
} as const;

/**
 * A registration no workspace ever used (`usedAt` null) is forgotten once it is this old and hasn't called in as long:
 * registrations cost nothing, so they can't pile up, while a new server that keeps calling before its first workspace
 * keeps its identity (addendum 2026-12-05).
 */
export const WALLET_RELAY_UNUSED_MS = 24 * 3600_000;
/** How long an unused registration may stay quiet before it is forgotten. */
export const WALLET_RELAY_UNUSED_QUIET_MS = 30 * 24 * 3600_000;

/** `lastSeenAt` (and the public address) move at most this often. */
const SEEN_EVERY_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);

/** An address an installation gives as its own: http(s), no user or password, at most 300 characters. */
function installationUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 300) return null;
  try {
    const url = new URL(raw.trim());
    if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

const b64url = (uuid: string) => Buffer.from(uuid.replaceAll("-", ""), "hex").toString("base64url");

/**
 * The wallet service's key for an installation's workspace: `r_<installation>_<workspace>`, each uuid's 16 bytes as 22
 * characters of base64url. Never a uuid, so it never names one of the relay's own workspaces, whose key is their id.
 */
export function relayWalletKey(installationId: string, orgId: string): string {
  if (!isUuid(installationId) || !isUuid(orgId)) throw new Error("relayWalletKey takes two uuids");
  return `r_${b64url(installationId)}_${b64url(orgId)}`;
}

/**
 * A new installation: its id and its secret, shown only now (the relay keeps the secret's hash). `known` is always
 * false (addendum 2026-12-05): an address is anyone's to claim, so telling whether one had an installation answered
 * that question for anyone who asked. Whether it had one (`usedEarlierAt`) goes to the relay's log, for the operator,
 * who re-attaches a restored server by hand (§5); the field stays for installations that read it.
 */
export async function registerWalletRelay(
  db: Database,
  input: { publicUrl?: unknown; version?: unknown },
): Promise<{ id: string; secret: string; known: false; usedBefore?: true }> {
  const secret = randomToken(32);
  const id = Bun.randomUUIDv7();
  const publicUrl = installationUrl(input.publicUrl);
  const known = await usedEarlierAt(db, publicUrl, id);
  await db.insert(installations).values({
    id,
    secretHash: sha256(secret),
    publicUrl,
    version: typeof input.version === "string" ? input.version.slice(0, 40) : null,
  });
  return { id, secret, known: false, ...(known ? { usedBefore: true } : {}) };
}

/**
 * Whether an `https` address has another installation that was used and registered before `id` (uuid v7: ordered by
 * time): what `known` says, at registration and in `GET services` while it holds. An identity the operator attached
 * again is the older one, so it is never told about the newer one it replaced.
 */
export async function usedEarlierAt(db: Database, publicUrl: string | null, id: string): Promise<boolean> {
  if (!publicUrl?.startsWith("https://")) return false;
  const [row] = await db
    .select({ id: installations.id })
    .from(installations)
    .where(
      and(
        eq(installations.publicUrl, publicUrl),
        isNotNull(installations.usedAt),
        ne(installations.id, id),
        lt(installations.id, id),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/**
 * Registrations no workspace ever used are deleted (the workers' tick on the relay) once a day old and quiet for
 * `WALLET_RELAY_UNUSED_QUIET_MS`: anyone can register, and a call that names no workspace (`GET services`) never makes
 * one used, so unused rows can't pile up. A used one stays: its workspaces' wallets hang on its id.
 */
export async function forgetUnusedWalletRelayRegistrations(db: Database, now = new Date()): Promise<number> {
  const gone = await db
    .delete(installations)
    .where(
      and(
        isNull(installations.usedAt),
        lt(installations.createdAt, new Date(now.getTime() - WALLET_RELAY_UNUSED_MS)),
        lt(installations.lastSeenAt, new Date(now.getTime() - WALLET_RELAY_UNUSED_QUIET_MS)),
      ),
    )
    .returning({ id: installations.id });
  return gone.length;
}

/**
 * One unlock of the house craft, kept on the installation's row (docs/adr/doug-0136, addendum 2026-12-05 of
 * docs/adr/doug-0135-doug-wallet.md): how many it was handed and the last time, which the operator reads with its
 * facts (`walletRelayInstallationFacts`) and can cut it off by.
 */
export async function noteCraftUnlock(db: Database, installationId: string, now = new Date()): Promise<void> {
  await db
    .update(installations)
    .set({ craftUnlocks: sql`${installations.craftUnlocks} + 1`, craftUnlockedAt: now })
    .where(eq(installations.id, installationId));
}

/**
 * Who is calling, from `Authorization: Bearer <id>.<secret>`. Unknown id or wrong secret: `unauthorized` (the client
 * reports it and registers nothing over its identity). Cut off by the operator: `blocked`. `publicUrl`: the address
 * it says it has now, kept, so only an authenticated installation ever moves its own address (a top-up's return
 * address is checked against it, §5). `workspace`: the call names one of its workspaces (`x-talos-org`, a uuid);
 * only such a call marks the installation used (addendum 2026-12-05), so a registration that only reads `services`
 * is still forgotten.
 */
export async function authenticateWalletRelay(
  db: Database,
  bearer: string | null | undefined,
  publicUrl?: string | null,
  now = new Date(),
  workspace = false,
): Promise<WalletRelayInstallation | "unauthorized" | "blocked"> {
  const token = (bearer ?? "").replace(/^Bearer\s+/i, "").trim();
  const dot = token.indexOf(".");
  if (dot <= 0) return "unauthorized";
  const id = token.slice(0, dot);
  const secret = token.slice(dot + 1);
  if (!isUuid(id) || !secret || secret.length > 200) return "unauthorized";
  const [row] = await db.select().from(installations).where(eq(installations.id, id)).limit(1);
  if (!row || !safeEqual(sha256(secret), row.secretHash)) return "unauthorized";
  if (row.blockedAt) return "blocked";
  const address = installationUrl(publicUrl);
  const moved = address !== null && address !== row.publicUrl;
  const first = row.usedAt === null && workspace;
  if (moved || first || now.getTime() - row.lastSeenAt.getTime() >= SEEN_EVERY_MS) {
    const set = { lastSeenAt: now, ...(moved ? { publicUrl: address } : {}), ...(first ? { usedAt: now } : {}) };
    await db.update(installations).set(set).where(eq(installations.id, row.id));
    Object.assign(row, set);
  }
  return row;
}

/** One request's share of an installation's per-minute limit. */
export async function walletRelayRequestAllowed(rateLimiter: RateLimiter, installationId: string) {
  return rateLimiter.consume(`wallet-relay:m:${installationId}`, WALLET_RELAY_LIMITS.perMinute);
}

/** Cuts an installation off, or lets it back. */
export async function setWalletRelayBlocked(db: Database, id: string, blocked: boolean): Promise<boolean> {
  if (!isUuid(id)) return false;
  const rows = await db
    .update(installations)
    .set({ blockedAt: blocked ? new Date() : null })
    .where(eq(installations.id, id))
    .returning({ id: installations.id });
  return rows.length > 0;
}

/** What the operator checks a re-attach against (§5): the facts the relay has of an installation. */
export interface WalletRelayInstallationFacts {
  id: string;
  publicUrl: string | null;
  createdAt: Date;
  /** First authenticated; null: never used. */
  usedAt: Date | null;
  lastSeenAt: Date;
  blockedAt: Date | null;
  /** How many of its workspaces' wallets were ever charged here. */
  walletsCharged: number;
  /** How many times it was handed the house craft's key, and the last time. */
  craftUnlocks: number;
  craftUnlockedAt: Date | null;
}

export async function walletRelayInstallationFacts(
  db: Database,
  id: string,
): Promise<WalletRelayInstallationFacts | null> {
  if (!isUuid(id)) return null;
  const [row] = await db.select().from(installations).where(eq(installations.id, id)).limit(1);
  if (!row) return null;
  const prefix = `r_${b64url(id)}_`;
  const [charged] = await db
    .select({ n: sql<number>`count(distinct ${schema.walletCharges.wallet})::int` })
    .from(schema.walletCharges)
    .where(sql`starts_with(${schema.walletCharges.wallet}, ${prefix})`);
  return {
    id: row.id,
    publicUrl: row.publicUrl,
    createdAt: row.createdAt,
    usedAt: row.usedAt,
    lastSeenAt: row.lastSeenAt,
    blockedAt: row.blockedAt,
    walletsCharged: charged?.n ?? 0,
    craftUnlocks: row.craftUnlocks,
    craftUnlockedAt: row.craftUnlockedAt,
  };
}

/**
 * Attaches an installation to its identity again (docs/adr/doug-0135-doug-wallet.md §5, "Identity"): a new secret for
 * an existing installation, printed once (only its hash is kept), which the installation's owner stores with
 * `main.ts wallet-relay-attach <id>.<secret>`. For an installation that lost its stored identity (a restore without
 * the `instance_wallet_relay` row or the key that seals it) and so can no longer reach the wallets its workspaces paid
 * for. Only TALOS's operator runs it (`main.ts wallet-relay-reattach <id> <address>`). The id alone is never enough:
 * the installation's registered address must be given too and match (`address`, compared in the same normal form), so
 * a mistyped or guessed id re-attaches nothing. That proves only what the asker knows; who the asker is, the operator
 * checks against the facts this returns (§5 says how). The old secret stops working.
 */
export async function reattachWalletRelay(
  db: Database,
  id: string,
  address: string,
): Promise<
  | { ok: true; id: string; secret: string; facts: WalletRelayInstallationFacts }
  | { ok: false; why: "unknown" }
  | { ok: false; why: "address"; facts: WalletRelayInstallationFacts }
> {
  const facts = await walletRelayInstallationFacts(db, id);
  if (!facts) return { ok: false, why: "unknown" };
  const given = installationUrl(address);
  if (!given || facts.publicUrl === null || given !== facts.publicUrl) return { ok: false, why: "address", facts };
  const secret = randomToken(32);
  const rows = await db
    .update(installations)
    .set({ secretHash: sha256(secret) })
    .where(and(eq(installations.id, id), eq(installations.publicUrl, given)))
    .returning({ id: installations.id });
  return rows[0] ? { ok: true, id: rows[0].id, secret, facts } : { ok: false, why: "unknown" };
}

/** What the passthrough forwards to the wallet service, or why not. */
export type RelayPassthrough =
  | {
      ok: true;
      method: string;
      /** The wallet service's own path, with the wallet's key in place of the workspace's id, and the query kept. */
      path: string;
      /** The workspace the path named; null for the catalog and a quote. */
      orgId: string | null;
      wallet: string | null;
      /** Only with at least a credit in the wallet (a reference upload). */
      needsCredit: boolean;
      /**
       * A write that spends the wallet's credits at the wallet service, which knows nothing of the relay's holds: the
       * relay prices it itself and holds that price before it is forwarded (§5). `generation`: a generation's
       * `POST`, priced by the wallet service's quote of its request; `fixed-ip`: turning the fixed IP on (`PUT proxy`),
       * which charges its first month when it was off. Null for every other route (reads, top-ups, references, turning
       * the IP off, and swapping it, which the wallet service does for free).
       */
      spends: "generation" | "fixed-ip" | null;
      /** A top-up: its `returnUrl` must be the installation's own address. */
      topup: boolean;
    }
  | { ok: false; status: 400 | 403 | 404; code: string; message: string };

/** The wallet's routes an installation may reach, by method and the path after `/v1/wallets/:org`. */
const WALLET_ROUTES: [method: string, rest: RegExp][] = [
  ["GET", /^\/balance$/],
  ["GET", /^\/usage$/],
  ["POST", /^\/refs$/],
  ["POST", /^\/generations$/],
  ["GET", /^\/generations$/],
  ["GET", /^\/generations\/[A-Za-z0-9_-]{1,80}$/],
  ["GET", /^\/generations\/[A-Za-z0-9_-]{1,80}\/file$/],
  ["POST", /^\/topups$/],
  ["GET", /^\/topups$/],
  ["GET", /^\/topups\/[A-Za-z0-9_-]{1,80}$/],
  ["GET", /^\/proxy$/],
  ["PUT", /^\/proxy$/],
  ["DELETE", /^\/proxy$/],
  ["POST", /^\/proxy\/replace$/],
];
/** Charging is the relay's own (§3): an installation never reports a cost. */
const CHARGES: [method: string, rest: RegExp][] = [
  ["POST", /^\/calls$/],
  ["POST", /^\/ai$/],
  ["POST", /^\/usage$/],
];

/**
 * The passthrough's allowlist (docs/adr/doug-0135-doug-wallet.md §5), a pure function: `path` is the wallet service's
 * own (`/v1/wallets/<workspace uuid>/balance?ledger=1`), as the installation's `createZimMediaOver` sends it.
 */
export function relayPassthrough(method: string, path: string, installationId: string): RelayPassthrough {
  const m = method.toUpperCase();
  const q = path.indexOf("?");
  const pathname = q < 0 ? path : path.slice(0, q);
  const query = q < 0 ? "" : path.slice(q);
  const off = { ok: false as const, status: 404 as const, code: "not_found", message: "Not a route of the wallet" };
  if (pathname.includes("..") || pathname.includes("//") || pathname.includes("%")) return off;
  const plain = { orgId: null, wallet: null, needsCredit: false, topup: false, spends: null };
  // The catalog's version is the only query it keeps (docs/adr/doug-0168-media-catalog-in-the-cloud.md): an
  // installation that reads v2 gets the models only v2 can draw.
  if (m === "GET" && pathname === "/v1/catalog") {
    const version = /^\?v=\d{1,2}$/.test(query) ? query : "";
    return { ok: true, method: m, path: `${pathname}${version}`, ...plain };
  }
  if (m === "POST" && pathname === "/v1/quote") return { ok: true, method: m, path: pathname, ...plain };
  const wallet = /^\/v1\/wallets\/([^/]+)(\/.*)$/.exec(pathname);
  if (!wallet) return off;
  const [, orgId = "", rest = ""] = wallet;
  if (CHARGES.some(([cm, re]) => cm === m && re.test(rest))) {
    return { ok: false, status: 403, code: "relay_charges", message: "Charging is TALOS's relay's own" };
  }
  if (!WALLET_ROUTES.some(([wm, re]) => wm === m && re.test(rest))) return off;
  if (!isUuid(orgId)) return { ok: false, status: 400, code: "invalid_org", message: "The workspace is not a uuid" };
  const key = relayWalletKey(installationId, orgId);
  return {
    ok: true,
    method: m,
    path: `/v1/wallets/${key}${rest}${query}`,
    orgId,
    wallet: key,
    needsCredit: m === "POST" && rest === "/refs",
    topup: m === "POST" && rest === "/topups",
    spends:
      m === "POST" && rest === "/generations" ? "generation" : m === "PUT" && rest === "/proxy" ? "fixed-ip" : null,
  };
}
