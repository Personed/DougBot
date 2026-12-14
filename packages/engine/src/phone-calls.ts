import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { BlobStoreResolver, KeyWrapper, PubSub, ZimMedia } from "@talos/adapters";
import { and, asc, type Database, eq, inArray, isNotNull, isNull, schema } from "@talos/db";
import { getAgent } from "./agents";
import { recordAudit } from "./audit";
import { actingFor } from "./audit-chain";
import { runPerson } from "./authority";
import { channelHasAgent, requireChannelAccess } from "./channels";
import { openSecret, sealSecret } from "./crypto";
import { deliverNotice, publishDelivery } from "./delivery";
import { openPersonAgentDm } from "./dms";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishMessageCreated, publishPhoneCall, publishPhoneCallerId } from "./events";
import { insertMessage, messageView } from "./messages";
import { can, getMembership } from "./organizations";
import { issuePhoneRelayTicket, resolvePhoneRelayWsUrl } from "./phone-call-relay";
import { rightHandId } from "./right-hand";
import { bodyCode } from "./run-tools";
import { replyThreadOf } from "./runs";
import type { ToolDefinition, ToolSource } from "./tools/types";
import { untrustedBlock } from "./untrusted";
import { creditsAt, WALLET_DEFAULT_PRICING, type WalletCharges } from "./wallet/charges";

/**
 * Phone calls (docs/adr/doug-0035-phone-calls.md): an agent calls a person's phone, with a person's approval, and talks
 * with them in its own voice. Calls go out on an owner's calling service (`phone_lines`) when connected, or
 * plug-and-play through the server's built-in calling service (`PHONE_SERVICE_URL` / `PHONE_SERVICE_SECRET`).
 * Supports streaming live transcripts, ending or taking over an active call (in-app PCM relay or phone bridge),
 * recording storage, and 1-step Verified Caller ID for eligible destinations.
 */
export interface PhoneDeps {
  db: Database;
  pubsub?: PubSub;
  keyWrapper: KeyWrapper;
  keyWrappers: KeyWrapper[];
  /** This server's public address: the service reports to `<publicUrl>/api/webhooks/phone-call/…`. */
  publicUrl: string;
  fetch?: typeof fetch;
  now?: () => Date;
  /** The credit wallet (Zim Mídia, ADR doug-0011) that pays the house voice; null: only GPT-Live calls. */
  media?: ZimMedia | null;
  /**
   * The wallet's reservations, where this server reaches the wallet itself (docs/adr/doug-0135-doug-wallet.md §6): a
   * call paid in credits holds its limit at its price, by its own id, until its charge is written, so calls placed at
   * once never each get the whole balance. Absent: a call is sized by the wallet's plain balance.
   */
  charges?: WalletCharges | null;
  /** Built-in calling service configured by env vars (`PHONE_SERVICE_URL` + `PHONE_SERVICE_SECRET`). */
  houseLine?: { url: string; token: string } | null;
  /** Blob storage for call recordings; absent in minimal setups. */
  blobs?: BlobStoreResolver | null;
  /**
   * DougBot's house line through its wallet relay, on a server without `PHONE_SERVICE_URL` that reaches the wallet
   * through it (docs/adr/doug-0135-doug-wallet.md, addendum 2026-12-11): the relay places and meters the call, and the
   * workers read what the calling service reported from it (`pollRelayPhoneCalls`). An owner's own line still wins.
   */
  relay?: PhoneRelay | null;
  log?: { warn(message: string, extra?: Record<string, unknown>): void };
}

/** The house line at DougBot's wallet relay, as an installation reaches it. */
export interface PhoneRelay {
  /** The relay's base (`WalletRelayClient.url`): the line is known here as `<url>/phone`. */
  url: string;
  /** Whether the relay serves its house line now (`DougWallet.served("phone-call")`). */
  served(): Promise<boolean>;
  /** Whether the workspace's wallet pays a call now (`DougWallet.ready(orgId, "phone-call")`). */
  ready(orgId: string): Promise<"ready" | "off" | "empty" | "unserved" | "unavailable">;
  /** One call to the relay's phone routes (`phone/…`) for a workspace; throws when the relay can't be reached. */
  request(orgId: string, path: string, init: { method: string; body?: unknown; timeoutMs: number }): Promise<Response>;
}

/** The voices a call can go out with: GPT-Live 1 on the calling service's own key, or the house Qwen paid in credits. */
export const PHONE_ENGINES = ["gpt-live", "qwen"] as const;
export type PhoneEngine = (typeof PHONE_ENGINES)[number];
const isEngine = (v: unknown): v is PhoneEngine => PHONE_ENGINES.includes(v as PhoneEngine);

export const PHONE_CAPABILITIES = [
  "live",
  "end",
  "takeover_relay",
  "takeover_phone",
  "recording",
  "caller_id",
] as const;
export type PhoneCapability = (typeof PHONE_CAPABILITIES)[number];
const isCapability = (v: unknown): v is PhoneCapability => PHONE_CAPABILITIES.includes(v as PhoneCapability);

export type PhoneLineSource = "none" | "house" | "owner";
export type PhoneCallStatus = "calling" | "live" | "taken_over" | "wrapping_up" | "ended" | "failed";

export const isPhoneCallActiveStatus = (s: string): s is "calling" | "live" | "taken_over" | "wrapping_up" =>
  s === "calling" || s === "live" || s === "taken_over" || s === "wrapping_up";

/** A house-voice call needs credits for at least this long to go out. */
export const PHONE_MIN_SECONDS = 60;
/**
 * The longest a call paid in credits may run: an hour. Its limit is what the wallet holds for it while it runs
 * (docs/adr/doug-0135-doug-wallet.md §6), so it is bounded: a call sized by a large balance alone would keep all of it
 * from every other service for as long as it lasts.
 */
export const PHONE_PAID_MAX_SECONDS = 3600;
/** How long a call's hold outlives its limit, for the service's report to come and its charge to be written. */
export const CALL_HOLD_SLACK_SECONDS = 10 * 60;
export const PHONE_RECORDING_MAX_BYTES = 25 * 1024 * 1024;
export const PHONE_BRIEF_MAX = 4000;

const AAD = (userId: string) => `phone-line|${userId}`;
const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");
const now = (deps: Pick<PhoneDeps, "now">) => deps.now?.() ?? new Date();
const E164 = /^\+[1-9]\d{7,14}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LINES_MAX = 400;
const LINE_MAX = 2000;
const HOUSE_CACHE_OK_MS = 5 * 60_000;
const HOUSE_CACHE_ERR_MS = 15_000;

/** The recordings a calling service may hand over, by type, with the extension each is kept under. */
export const RECORDING_MIME_EXT: Record<string, string> = {
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/ogg": ".ogg",
  "audio/webm": ".webm",
  "audio/mp4": ".m4a",
  "audio/m4a": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/aac": ".aac",
};

/** A number as people type it ("+55 (11) 99999-8888") in E.164, or null. */
export function phoneNumberOf(raw: string) {
  const digits = raw.trim().replace(/[\s().-]/g, "");
  return E164.test(digits) ? digits : null;
}

// ─── House line probe cache ──────────────────────────────────────────────────

interface HouseProbe {
  fromNumber: string;
  engines: PhoneEngine[];
  capabilities: PhoneCapability[];
  unreachable: boolean;
  expiresAt: number;
}

let houseProbeCache = new WeakMap<typeof fetch, Map<string, HouseProbe>>();
let relayProbeCache = new WeakMap<PhoneRelay, HouseProbe>();

/** Clears the cached `/line` probes for the built-in calling service and the relay's (useful in tests). */
export function clearHouseLineCache() {
  houseProbeCache = new WeakMap();
  relayProbeCache = new WeakMap();
}

/** What a line's `/line` answer says: its number, voices and capabilities (the calling service's or the relay's). */
function lineInfoOf(body: { from?: unknown; engines?: unknown; capabilities?: unknown }) {
  const engines = Array.isArray(body.engines) ? body.engines.filter(isEngine) : [];
  const capabilities = Array.isArray(body.capabilities) ? body.capabilities.filter(isCapability) : [];
  return {
    fromNumber: typeof body.from === "string" ? body.from.slice(0, 20) : "",
    engines: engines.length ? engines : (["gpt-live"] as PhoneEngine[]),
    capabilities,
  };
}

/** The relay's house line as it answers `phone/line`, kept five minutes (a moment when it didn't answer). */
async function probeRelayLine(deps: PhoneDeps, orgId: string): Promise<HouseProbe | null> {
  const relay = deps.relay;
  if (!relay) return null;
  const currentMs = now(deps).getTime();
  const cached = relayProbeCache.get(relay);
  if (cached && cached.expiresAt > currentMs) return cached;
  const res = await relay.request(orgId, "phone/line", { method: "GET", timeoutMs: 10_000 }).catch(() => null);
  const body = res?.ok
    ? ((await res.json().catch(() => null)) as { from?: unknown; engines?: unknown; capabilities?: unknown } | null)
    : null;
  if (res && !res.ok) await res.body?.cancel().catch(() => undefined);
  const probe: HouseProbe = body
    ? { ...lineInfoOf(body), unreachable: false, expiresAt: currentMs + HOUSE_CACHE_OK_MS }
    : {
        fromNumber: "",
        engines: ["gpt-live"],
        capabilities: [],
        unreachable: true,
        expiresAt: currentMs + HOUSE_CACHE_ERR_MS,
      };
  relayProbeCache.set(relay, probe);
  return probe;
}

/** The relay's line as this server knows it (a person's verified number is tied to it). */
const relayLineUrl = (relay: PhoneRelay) => `${relay.url.replace(/\/+$/, "")}/phone`;

/**
 * DougBot's house line through the wallet relay, for a server with no house line of its own: while the relay serves
 * it, or (`evenIfOff`) for a call already placed on it.
 */
async function relayLine(deps: PhoneDeps, orgId: string, evenIfOff = false): Promise<ResolvedLine | null> {
  const relay = deps.relay;
  if (!relay || deps.houseLine) return null;
  if (!evenIfOff && !(await relay.served().catch(() => false))) return null;
  const probe = await probeRelayLine(deps, orgId);
  return {
    source: "house",
    via: "relay",
    orgId,
    userId: null,
    url: relayLineUrl(relay),
    token: "",
    fromNumber: probe?.fromNumber ?? "",
    engines: probe?.engines.length ? probe.engines : ["gpt-live"],
    capabilities: probe?.capabilities ?? [],
  };
}

/** A refusal's words: the calling service's `error`, or the relay's (`error.params.reason`). */
function refusalWords(answer: unknown) {
  const error = (answer as { error?: unknown } | null)?.error;
  if (typeof error === "string") return error.slice(0, 200);
  const relayed = (error ?? {}) as { params?: { reason?: unknown } };
  return typeof relayed.params?.reason === "string" ? relayed.params.reason.slice(0, 200) : "";
}

/**
 * One call to a line: the calling service's own address with its token, or, for the relay's line, the relay's route
 * of the same name (`/call…` is `phone/calls…`). Null when it couldn't be reached.
 */
async function lineFetch(
  deps: PhoneDeps,
  line: ResolvedLine,
  path: string,
  init: { method?: string; body?: unknown; timeoutMs: number; redirect?: "error" },
): Promise<Response | null> {
  const method = init.method ?? "GET";
  if (line.via === "relay") {
    if (!deps.relay || !line.orgId) return null;
    const relayed = `phone${path.replace(/^\/call(?=\/|$)/, "/calls")}`;
    return deps.relay
      .request(line.orgId, relayed, {
        method,
        ...(init.body !== undefined ? { body: init.body } : {}),
        timeoutMs: init.timeoutMs,
      })
      .catch(() => null);
  }
  return (deps.fetch ?? fetch)(`${line.url}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${line.token}`,
      ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    ...(init.redirect ? { redirect: init.redirect } : {}),
    signal: AbortSignal.timeout(init.timeoutMs),
  }).catch(() => null);
}

async function probeHouseLine(deps: PhoneDeps): Promise<HouseProbe | null> {
  if (!deps.houseLine) return null;
  const fetcher = deps.fetch ?? fetch;
  const base = deps.houseLine.url.replace(/\/+$/, "");
  const byUrl = houseProbeCache.get(fetcher) ?? new Map<string, HouseProbe>();
  houseProbeCache.set(fetcher, byUrl);
  const cached = byUrl.get(base);
  const currentMs = now(deps).getTime();
  if (cached && cached.expiresAt > currentMs) return cached;
  try {
    const info = await checkLine(deps, base, deps.houseLine.token);
    const fresh: HouseProbe = {
      ...info,
      unreachable: false,
      expiresAt: currentMs + HOUSE_CACHE_OK_MS,
    };
    byUrl.set(base, fresh);
    return fresh;
  } catch {
    const degraded: HouseProbe = {
      fromNumber: "",
      engines: deps.media ? ["qwen", "gpt-live"] : ["gpt-live"],
      capabilities: [],
      unreachable: true,
      expiresAt: currentMs + HOUSE_CACHE_ERR_MS,
    };
    byUrl.set(base, degraded);
    return degraded;
  }
}

// ─── The line ────────────────────────────────────────────────────────────────

/**
 * A line is a person's (`phone_lines`, owner override) or the built-in house line (`PHONE_SERVICE_URL`).
 */
export interface PhoneLineView {
  /** `ok`: the Doug here may call (via an owner's line or the built-in house line). `off`: none configured. */
  state: "off" | "ok";
  /** Which line is active here (`owner` overrides `house`). */
  source: PhoneLineSource;
  /** Whether the server has a built-in house calling service configured. */
  hasHouseLine: boolean;
  /** Capabilities advertised by the active calling service. */
  capabilities: PhoneCapability[];
  /** The number calls go out from here. */
  fromNumber: string;
  /** This person's own line, shown only to them: its address, its number and its token's last 4 characters. */
  mine: { url: string; fromNumber: string; hint: string } | null;
  /** Only an owner connects a custom line, and only their own. */
  editable: boolean;
  /** The voice calls here go out with, and the ones the line can use. */
  engine: PhoneEngine;
  engines: PhoneEngine[];
  /** Whether this person may change the voice (`configure`). */
  canChoose: boolean;
  /** The house voice's price and the workspace's credits, when the wallet answers. */
  credits: { perMinute: number; balance: number } | null;
}

interface ResolvedLine {
  source: "owner" | "house";
  /** `relay`: DougBot's house line through its wallet relay, for the workspace `orgId` (addendum 2026-12-11). */
  via?: "relay";
  orgId?: string;
  userId: string | null;
  url: string;
  token: string;
  fromNumber: string;
  engines: PhoneEngine[];
  capabilities: PhoneCapability[];
}

/** The owners of a workspace with a line, the given person's own first. */
async function linesFor(deps: Pick<PhoneDeps, "db">, orgId: string, preferUserId: string | null) {
  const rows = await deps.db
    .select({ line: schema.phoneLines })
    .from(schema.phoneLines)
    .innerJoin(
      schema.organizationMembers,
      and(
        eq(schema.organizationMembers.userId, schema.phoneLines.userId),
        eq(schema.organizationMembers.orgId, orgId),
        eq(schema.organizationMembers.role, "owner"),
      ),
    );
  return rows.map((r) => r.line).sort((a, b) => Number(b.userId === preferUserId) - Number(a.userId === preferUserId));
}

function lineFromRow(row: typeof schema.phoneLines.$inferSelect, token: string): ResolvedLine {
  const engines = row.engines.filter(isEngine);
  return {
    source: "owner",
    userId: row.userId,
    url: row.url.replace(/\/+$/, ""),
    token,
    fromNumber: row.fromNumber,
    engines: engines.length ? engines : ["gpt-live"],
    capabilities: (row.capabilities ?? []).filter(isCapability),
  };
}

/** Opens the line a call here goes out on: an owner's custom line first, else the built-in house line. */
async function openLine(deps: PhoneDeps, orgId: string, preferUserId: string | null): Promise<ResolvedLine | null> {
  for (const row of await linesFor(deps, orgId, preferUserId)) {
    const token = await openSecret(deps.keyWrappers, row, AAD(row.userId)).catch(() => null);
    if (token) return lineFromRow(row, token);
  }
  if (deps.houseLine) {
    const probe = await probeHouseLine(deps);
    return {
      source: "house",
      userId: null,
      url: deps.houseLine.url.replace(/\/+$/, ""),
      token: deps.houseLine.token,
      fromNumber: probe?.fromNumber ?? "",
      engines: probe?.engines.length ? probe.engines : ["gpt-live"],
      capabilities: probe?.capabilities ?? [],
    };
  }
  return relayLine(deps, orgId);
}

/** Resolves the specific line that originated an existing call (for end / takeover / recording download). */
async function openCallLine(
  deps: PhoneDeps,
  call: { orgId: string; lineUserId: string | null; requestedBy: string | null },
): Promise<ResolvedLine | null> {
  if (call.lineUserId) {
    const [row] = await deps.db.select().from(schema.phoneLines).where(eq(schema.phoneLines.userId, call.lineUserId));
    if (row) {
      const token = await openSecret(deps.keyWrappers, row, AAD(row.userId)).catch(() => null);
      if (token) return lineFromRow(row, token);
    }
  }
  if (!call.lineUserId && deps.houseLine) {
    const probe = await probeHouseLine(deps);
    return {
      source: "house",
      userId: null,
      url: deps.houseLine.url.replace(/\/+$/, ""),
      token: deps.houseLine.token,
      fromNumber: probe?.fromNumber ?? "",
      engines: probe?.engines.length ? probe.engines : ["gpt-live"],
      capabilities: probe?.capabilities ?? [],
    };
  }
  // A call on DougBot's house line through the relay goes on there, served now or not.
  if (!call.lineUserId && !deps.houseLine && deps.relay) return relayLine(deps, call.orgId, true);
  return openLine(deps, call.orgId, call.requestedBy);
}

async function capabilitiesForCall(
  deps: PhoneDeps,
  call: { orgId: string; lineUserId: string | null },
): Promise<PhoneCapability[]> {
  if (call.lineUserId) {
    const [row] = await deps.db
      .select({ capabilities: schema.phoneLines.capabilities })
      .from(schema.phoneLines)
      .where(eq(schema.phoneLines.userId, call.lineUserId));
    if (row) return row.capabilities.filter(isCapability);
  }
  if (deps.houseLine) {
    const probe = await probeHouseLine(deps);
    if (probe) return probe.capabilities;
  }
  if (!call.lineUserId && deps.relay) return (await probeRelayLine(deps, call.orgId))?.capabilities ?? [];
  return [];
}

/** Picks the call engine: workspace choice when supported by the line, else Qwen on the house line if available. */
async function resolveCallEngine(deps: PhoneDeps, orgId: string, line: ResolvedLine): Promise<PhoneEngine> {
  const chosen = await phoneEngineOf(deps, orgId);
  if (line.engines.includes(chosen)) return chosen;
  if (line.source === "house" && line.engines.includes("qwen") && (deps.media || line.via === "relay")) return "qwen";
  return chosen;
}

export async function phoneLineView(deps: PhoneDeps, userId: string, orgId: string): Promise<PhoneLineView> {
  const membership = await getMembership(deps.db, userId, orgId);
  if (!membership) throw new ForbiddenError();
  const [ownerLine] = await linesFor(deps, orgId, userId);
  const [mine] = await deps.db.select().from(schema.phoneLines).where(eq(schema.phoneLines.userId, userId));
  const relayed = !ownerLine && !deps.houseLine ? await relayLine(deps, orgId) : null;
  const house = !ownerLine && deps.houseLine ? await probeHouseLine(deps) : relayed;
  const source: PhoneLineSource = ownerLine ? "owner" : house ? "house" : "none";
  const rawEngines = ownerLine ? ownerLine.engines : house ? house.engines : ["gpt-live"];
  const engines = rawEngines.filter(isEngine);
  const capabilities = ownerLine ? ownerLine.capabilities.filter(isCapability) : house ? house.capabilities : [];
  const chosenEngine = await phoneEngineOf(deps, orgId);
  const engine =
    source === "house" && !engines.includes(chosenEngine) && engines.includes("qwen") && (deps.media || relayed)
      ? "qwen"
      : chosenEngine;
  return {
    state: source === "none" ? "off" : "ok",
    source,
    hasHouseLine: Boolean(deps.houseLine || relayed),
    capabilities,
    fromNumber: ownerLine?.fromNumber ?? house?.fromNumber ?? "",
    mine: mine ? { url: mine.url, fromNumber: mine.fromNumber, hint: mine.tokenHint } : null,
    editable: membership.role === "owner",
    engine,
    engines: engines.length ? engines : ["gpt-live"],
    canChoose: can(membership, "configure"),
    credits: await houseCredits(deps, orgId),
  };
}

async function requireOwner(deps: Pick<PhoneDeps, "db">, userId: string, orgId: string) {
  const membership = await getMembership(deps.db, userId, orgId);
  if (membership?.role !== "owner")
    throw new ForbiddenError("Only a workspace's owner connects a phone line", "phone.not_owner");
}

/** The service's own answer to its token: the number it calls from and capabilities. */
async function checkLine(deps: PhoneDeps, url: string, token: string) {
  const res = await (deps.fetch ?? fetch)(`${url}/line`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (res && (res.status === 401 || res.status === 403))
    throw new ValidationError("The calling service refused this token", "phone.token_invalid");
  const body = res?.ok
    ? ((await res.json().catch(() => null)) as { from?: unknown; engines?: unknown; capabilities?: unknown } | null)
    : null;
  if (!body) throw new ValidationError("Couldn't reach the calling service at that address", "phone.unreachable");
  return lineInfoOf(body);
}

/** The voice the workspace's calls go out with. */
export async function phoneEngineOf(deps: Pick<PhoneDeps, "db">, orgId: string): Promise<PhoneEngine> {
  const [row] = await deps.db
    .select({ engine: schema.organizationSettings.phoneEngine })
    .from(schema.organizationSettings)
    .where(eq(schema.organizationSettings.orgId, orgId));
  return isEngine(row?.engine) ? row.engine : "gpt-live";
}

/** The house voice's price per minute and the workspace's credits; null when there is no wallet or it doesn't answer. */
async function houseCredits(deps: Pick<PhoneDeps, "media">, orgId: string) {
  if (!deps.media) return null;
  try {
    const [catalog, wallet] = await Promise.all([deps.media.catalog(), deps.media.balance(orgId)]);
    const perMinute = catalog.calls?.qwen?.creditsPerMinute;
    return typeof perMinute === "number" && perMinute > 0 ? { perMinute, balance: wallet.balance } : null;
  } catch {
    return null;
  }
}

/**
 * What a minute of GPT-Live on the server's own line costs the server: the voice and the line to a Brazilian mobile,
 * the dearest destination the ADR measured (US$ 0.05 + US$ 0.066, docs/adr/doug-0035-phone-calls.md).
 */
export const HOUSE_GPT_LIVE_NANO_USD_PER_MINUTE = 116_000_000;

/**
 * The credits a minute of this call costs the workspace, and its balance; null when nobody can pay: no wallet, a wallet
 * that didn't answer, or one reached through the relay, which never charges a metered service
 * (docs/adr/doug-0135-doug-wallet.md §2). The house voice has its own price; GPT-Live on the server's line is a metered
 * `gpt-live` charge at the wallet's usage price.
 */
async function callCredits(deps: Pick<PhoneDeps, "media">, orgId: string, engine: PhoneEngine) {
  if (engine === "qwen") return houseCredits(deps, orgId);
  if (!deps.media || deps.media.mode === "relay") return null;
  try {
    const [catalog, wallet] = await Promise.all([deps.media.catalog(), deps.media.balance(orgId)]);
    const perMinute = Math.ceil(creditsAt(HOUSE_GPT_LIVE_NANO_USD_PER_MINUTE, catalog.usage ?? WALLET_DEFAULT_PRICING));
    return perMinute > 0 ? { perMinute, balance: wallet.balance } : null;
  } catch {
    return null;
  }
}

/** Picks the voice of the workspace's calls (`configure`). The house voice needs the wallet. */
export async function setPhoneEngine(deps: PhoneDeps, userId: string, orgId: string, engine: string) {
  const membership = await getMembership(deps.db, userId, orgId);
  if (!can(membership, "configure")) throw new ForbiddenError();
  if (!isEngine(engine)) throw new ValidationError("Unknown voice", "phone.engine_unknown");
  if (
    engine === "qwen" &&
    !deps.media &&
    !(deps.relay && !deps.houseLine && (await deps.relay.served().catch(() => false)))
  )
    throw new ValidationError("The house voice needs credits, which this server doesn't have", "phone.no_credits");
  await deps.db
    .insert(schema.organizationSettings)
    .values({ orgId, phoneEngine: engine })
    .onConflictDoUpdate({ target: schema.organizationSettings.orgId, set: { phoneEngine: engine } });
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(userId),
    action: "phone.engine_changed",
    target: { type: "phone_line", id: orgId },
    details: { engine },
  });
  return phoneLineView(deps, userId, orgId);
}

/** Connects or replaces the person's own line (an owner of this workspace): it serves every workspace they own. */
export async function savePhoneLine(
  deps: PhoneDeps,
  userId: string,
  orgId: string,
  input: { url: string; token: string },
) {
  await requireOwner(deps, userId, orgId);
  let url: URL;
  try {
    url = new URL(input.url.trim());
  } catch {
    throw new ValidationError("That isn't an address", "phone.url_invalid");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    throw new ValidationError("The address starts with https:// and has no login or query", "phone.url_invalid");
  const base = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  const token = input.token.trim();
  if (!/^[\x21-\x7e]{16,300}$/.test(token)) throw new ValidationError("That isn't a token", "phone.token_invalid");
  const { fromNumber, engines, capabilities } = await checkLine(deps, base, token);
  const sealed = await sealSecret(deps.keyWrapper, token, AAD(userId));
  const values = {
    url: base,
    fromNumber,
    engines,
    capabilities,
    ...sealed,
    tokenHint: token.slice(-4),
    updatedAt: now(deps),
  };
  await deps.db
    .insert(schema.phoneLines)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: schema.phoneLines.userId, set: values });
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(userId),
    action: "phone.line_saved",
    target: { type: "phone_line", id: userId },
    details: { hint: values.tokenHint },
  });
  return phoneLineView(deps, userId, orgId);
}

/** Removes the person's own line: the Doug of the workspaces they own falls back to the house line if present. */
export async function removePhoneLine(deps: PhoneDeps, userId: string, orgId: string) {
  await requireOwner(deps, userId, orgId);
  await deps.db.delete(schema.phoneLines).where(eq(schema.phoneLines.userId, userId));
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(userId),
    action: "phone.line_removed",
    target: { type: "phone_line", id: userId },
  });
  return phoneLineView(deps, userId, orgId);
}

/** Who may ask for a call: the workspace's owners and administrators (docs/adr/doug-0035-phone-calls.md). */
async function mayAskForCalls(deps: Pick<PhoneDeps, "db">, orgId: string, userId: string | null) {
  if (!userId) return false;
  return can(await getMembership(deps.db, userId, orgId), "administrator");
}

// ─── Verified Caller ID ──────────────────────────────────────────────────────

/**
 * Whether an outbound call to `to` may display the user's verified number `from` as Caller ID.
 * Brazil (`+55`) carriers block external/transit caller IDs, so calls to `+55` always go out from the line's own number.
 */
export function callerIdEligibility(
  from: string,
  to: string,
): { allowed: boolean; reason: "ok" | "same_number" | "brazil_blocked" } {
  if (from === to) return { allowed: false, reason: "same_number" };
  if (to.startsWith("+55")) return { allowed: false, reason: "brazil_blocked" };
  return { allowed: true, reason: "ok" };
}

export interface PhoneCallerIdProfile {
  number: string | null;
  verified: boolean;
  useAsCallerId: boolean;
  pending: { number: string; code: string; expiresAt: string } | null;
}

/** Reads the person's own phone number and its Verified Caller ID status for the active workspace line. */
export async function myPhoneProfile(deps: PhoneDeps, userId: string, orgId?: string): Promise<PhoneCallerIdProfile> {
  const [row] = await deps.db.select().from(schema.personPhones).where(eq(schema.personPhones.userId, userId));
  if (!row) return { number: null, verified: false, useAsCallerId: true, pending: null };
  const line = orgId ? await openLine(deps, orgId, userId).catch(() => null) : null;
  const sameLine = !line || row.verifyLineUrl === line.url;
  const verified = Boolean(row.verifiedAt && sameLine);
  const currentMs = now(deps).getTime();
  const pending =
    sameLine && row.verifyNumber && row.verifyCode && row.verifyExpiresAt && row.verifyExpiresAt.getTime() > currentMs
      ? { number: row.verifyNumber, code: row.verifyCode, expiresAt: row.verifyExpiresAt.toISOString() }
      : null;
  return {
    number: row.number,
    verified,
    useAsCallerId: row.useAsCallerId,
    pending,
  };
}

/** Toggles whether calls placed on eligible destinations should display the user's verified number. */
export async function setUseMyCallerId(deps: Pick<PhoneDeps, "db" | "now">, userId: string, enabled: boolean) {
  await deps.db
    .update(schema.personPhones)
    .set({ useAsCallerId: enabled, updatedAt: now(deps) })
    .where(eq(schema.personPhones.userId, userId));
  return { useAsCallerId: enabled };
}

/** Starts 1-step Twilio-style Caller ID verification: the calling service dials `rawNumber` and awaits the code. */
export async function startPhoneCallerIdVerification(
  deps: PhoneDeps,
  userId: string,
  orgId: string,
  rawNumber: string,
) {
  const membership = await getMembership(deps.db, userId, orgId);
  if (!membership) throw new ForbiddenError();
  if (!can(membership, "administrator"))
    throw new ForbiddenError("Only the workspace's owners and administrators ask for a call", "phone.not_allowed");
  const number = phoneNumberOf(rawNumber);
  if (!number) throw new ValidationError("Write the number with its country code", "phone.number_invalid");
  const line = await openLine(deps, orgId, userId);
  if (!line) throw new ValidationError("This workspace has no phone line now", "phone.no_line");
  if (!line.capabilities.includes("caller_id"))
    throw new ValidationError(
      "This calling line doesn't support verifying your own number",
      "phone.verify_unsupported",
    );

  const secret = randomBytes(24).toString("hex");
  const relayed = line.via === "relay";
  // Through the relay, the calling service reports there and the workers read it (`pollRelayPhoneCalls`).
  const report = `${deps.publicUrl.replace(/\/+$/, "")}/api/webhooks/phone-verify/${userId}/${secret}`;
  const res = await lineFetch(deps, line, "/caller-id/verify", {
    method: "POST",
    body: relayed ? { number } : { number, report },
    timeoutMs: 15_000,
  });
  const answer = (await res?.json().catch(() => null)) as {
    id?: unknown;
    code?: unknown;
    expiresInSeconds?: unknown;
    error?: unknown;
  } | null;
  const relayId = relayed && typeof answer?.id === "string" && UUID.test(answer.id) ? answer.id : null;
  if (!res?.ok || typeof answer?.code !== "string" || !answer.code.trim() || (relayed && !relayId)) {
    const words = refusalWords(answer);
    throw new ValidationError(`Couldn't start phone verification${words ? `: ${words}` : ""}`, "phone.verify_failed");
  }

  const code = answer.code.trim().slice(0, 16);
  const ttlSec =
    typeof answer.expiresInSeconds === "number" && Number.isFinite(answer.expiresInSeconds)
      ? Math.max(60, Math.min(Math.round(answer.expiresInSeconds), 3600))
      : 600;
  const current = now(deps);
  const expiresAt = new Date(current.getTime() + ttlSec * 1000);

  // A check under way lives only in the `verify*` columns: the number already verified on this line keeps serving as
  // Caller ID until the new check succeeds, and a failed or abandoned one leaves it as it was. `verifyLineUrl` is the
  // line of the verified number, and of the pending check while nothing is verified; a check on another line than the
  // verified one replaces it, since the row holds one line and that verification doesn't serve this line anyway.
  const [existing] = await deps.db
    .select({ verifiedAt: schema.personPhones.verifiedAt, verifyLineUrl: schema.personPhones.verifyLineUrl })
    .from(schema.personPhones)
    .where(eq(schema.personPhones.userId, userId));
  const keepsVerified = Boolean(existing?.verifiedAt && existing.verifyLineUrl === line.url);
  const pending = {
    verifyNumber: number,
    verifyCode: code,
    verifyHookHash: hash(secret),
    verifyExpiresAt: expiresAt,
    verifyRelayId: relayId,
    verifyRelayOrg: relayId ? orgId : null,
    updatedAt: current,
  };
  await deps.db
    .insert(schema.personPhones)
    .values({ userId, number, verifiedAt: null, verifyLineUrl: line.url, useAsCallerId: true, ...pending })
    .onConflictDoUpdate({
      target: schema.personPhones.userId,
      set: keepsVerified ? pending : { ...pending, verifiedAt: null, verifyLineUrl: line.url },
    });

  await recordAudit(deps.db, {
    orgId,
    ...actingFor(userId),
    action: "phone.caller_id_started",
    target: { type: "person_phone", id: userId },
    details: { number },
  });

  return { number, code, expiresAt: expiresAt.toISOString() };
}

/** Webhook called by the calling service once the user enters (or misses) the verification code on their phone. */
export async function handlePhoneVerifyReport(
  deps: Pick<PhoneDeps, "db" | "pubsub" | "now">,
  userId: string,
  secret: string,
  payload: { status?: unknown },
) {
  const [row] = await deps.db.select().from(schema.personPhones).where(eq(schema.personPhones.userId, userId));
  const current = now(deps);
  if (
    !row?.verifyHookHash ||
    row.verifyHookHash !== hash(secret) ||
    !row.verifyExpiresAt ||
    row.verifyExpiresAt.getTime() <= current.getTime()
  ) {
    return false;
  }
  return applyPhoneVerifyReport(deps, row, payload);
}

/** A pending check's outcome, from the calling service's report or the relay's answer (`pollRelayPhoneCalls`). */
async function applyPhoneVerifyReport(
  deps: Pick<PhoneDeps, "db" | "pubsub" | "now">,
  row: typeof schema.personPhones.$inferSelect,
  payload: { status?: unknown },
) {
  const userId = row.userId;
  const current = now(deps);
  if (!row.verifyHookHash) return false;
  // Success replaces the verified number; a failure clears only the pending check, keeping what was verified before.
  const verified = payload.status === "verified";
  const [updated] = await deps.db
    .update(schema.personPhones)
    .set({
      ...(verified ? { number: row.verifyNumber ?? row.number, verifiedAt: current, useAsCallerId: true } : {}),
      verifyNumber: null,
      verifyCode: null,
      verifyHookHash: null,
      verifyExpiresAt: null,
      verifyRelayId: null,
      verifyRelayOrg: null,
      updatedAt: current,
    })
    .where(and(eq(schema.personPhones.userId, userId), eq(schema.personPhones.verifyHookHash, row.verifyHookHash)))
    .returning({ number: schema.personPhones.number, verifiedAt: schema.personPhones.verifiedAt });
  if (!updated) return false;

  if (deps.pubsub) {
    const memberships = await deps.db
      .select({ orgId: schema.organizationMembers.orgId })
      .from(schema.organizationMembers)
      .where(eq(schema.organizationMembers.userId, userId));
    await Promise.all(
      memberships.map((m) =>
        publishPhoneCallerId(deps.pubsub, m.orgId, userId, {
          number: updated.number,
          verified: Boolean(updated.verifiedAt),
        }),
      ),
    );
  }
  return true;
}

// ─── Placing a call ──────────────────────────────────────────────────────────

/** Why a call didn't go out, in a word the apps say in people's words (`errors.phone.*`) and a line for the agent. */
export type PhoneRefusal = "no_line" | "engine" | "no_wallet" | "no_credits" | "agent" | "failed";

/**
 * Dials one call through the workspace's line, with every rule the agent's tool has (the line, the voice, the house
 * voice's credits), and keeps it so live events and the final report reach `channelId`.
 */
export async function placePhoneCall(
  deps: PhoneDeps,
  input: {
    orgId: string;
    agentId: string;
    runId: string | null;
    channelId: string;
    threadId: string | null;
    triggerMessageId: string | null;
    requestedBy: string | null;
    to: string;
    name: string;
    brief: string;
  },
): Promise<{ ok: true; id: string } | { ok: false; reason: PhoneRefusal; message: string }> {
  const line = await openLine(deps, input.orgId, input.requestedBy);
  if (!line) return { ok: false, reason: "no_line", message: "This workspace has no phone line now." };
  const agent = await getAgent(deps.db, input.orgId, input.agentId);
  if (!agent) return { ok: false, reason: "agent", message: "Agent not found." };
  const engine = await resolveCallEngine(deps, input.orgId, line);
  if (!line.engines.includes(engine))
    return {
      ok: false,
      reason: "engine",
      message: `The phone line can't call with the voice chosen here (${engine}) now.`,
    };
  // The house voice is paid in credits, and so is every call on the server's own line, whose GPT-Live runs on the
  // server's key: the call goes out only with a minute of them, and lasts what they pay for. Only an owner's own line
  // with GPT-Live is paid by that owner's service.
  let maxSeconds: number | null = null;
  // The call's own id, known before its row is written: what the wallet holds for it goes by it.
  const id = randomUUID();
  let held = false;
  if (line.via === "relay") {
    // The relay sizes, holds and charges the call against the workspace's wallet; here only whether it can pay now.
    const ready = deps.relay ? await deps.relay.ready(input.orgId).catch(() => "unavailable" as const) : "unavailable";
    if (ready === "empty")
      return {
        ok: false,
        reason: "no_credits",
        message:
          "Not enough credits for a call in the workspace's Doug Wallet. Tell the person to add credits in the Doug Wallet.",
      };
    if (ready !== "ready")
      return {
        ok: false,
        reason: "no_wallet",
        message: "The credits wallet didn't answer: the call can't go out now.",
      };
  } else if (engine === "qwen" || line.source === "house") {
    const credits = await callCredits(deps, input.orgId, engine);
    const noWallet = {
      ok: false as const,
      reason: "no_wallet" as const,
      message: "The credits wallet didn't answer: the call can't go out now.",
    };
    if (!credits) return noWallet;
    const secondsOf = (available: number) =>
      Math.min(PHONE_PAID_MAX_SECONDS, Math.floor((available / credits.perMinute) * 60));
    let balance = credits.balance;
    if (deps.charges) {
      // Reserved as a voice session is (docs/adr/doug-0135-doug-wallet.md §6): sized against what the wallet can still
      // spend beyond everything owed and held, one call at a time under its lock, and its limit at its price held until
      // its charge is written, so calls placed at once never each get the whole balance.
      const reserved = await deps.charges.reserve(input.orgId, async (available, tx) => {
        const seconds = secondsOf(available);
        if (seconds >= PHONE_MIN_SECONDS)
          await tx.insert(schema.walletRelayHolds).values({
            id,
            wallet: input.orgId,
            credits: Math.ceil((seconds * credits.perMinute) / 60),
            expiresAt: new Date(now(deps).getTime() + (seconds + CALL_HOLD_SLACK_SECONDS) * 1000),
          });
        return { seconds, available };
      });
      if (!reserved) return noWallet;
      maxSeconds = reserved.seconds;
      balance = Math.max(0, Math.floor(reserved.available));
      held = maxSeconds >= PHONE_MIN_SECONDS;
    } else maxSeconds = secondsOf(credits.balance);
    if (maxSeconds < PHONE_MIN_SECONDS)
      return {
        ok: false,
        reason: "no_credits",
        message:
          engine === "qwen"
            ? `Not enough credits for a call: a minute costs ${credits.perMinute} credits and the workspace has ${balance}. Tell the person to add credits in Mídia, or to switch the calls' voice to GPT-Live in Settings › Voice.`
            : `Not enough credits for a call: a minute costs ${credits.perMinute} credits and the workspace has ${balance}. Tell the person to add credits in Mídia, or to connect their own phone line in Settings › Voice.`,
      };
  }
  // A call that never goes out holds nothing.
  const letGo = async () => {
    if (held) await deps.charges?.release(id).catch(() => {});
  };
  const letGoAndThrow = async (error: unknown): Promise<never> => {
    await letGo();
    throw error;
  };

  // Use the requester's Verified Caller ID when enabled, verified for this service, and eligible for the target.
  let customFrom: string | null = null;
  if (input.requestedBy && line.capabilities.includes("caller_id")) {
    const [personPhone] = await deps.db
      .select()
      .from(schema.personPhones)
      .where(eq(schema.personPhones.userId, input.requestedBy))
      .catch(letGoAndThrow);
    if (
      personPhone?.verifiedAt &&
      personPhone.useAsCallerId &&
      personPhone.verifyLineUrl === line.url &&
      callerIdEligibility(personPhone.number, input.to).allowed
    ) {
      customFrom = personPhone.number;
    }
  }

  const secret = randomBytes(24).toString("hex");
  const basePublic = deps.publicUrl.replace(/\/+$/, "");
  const initialFrom = customFrom ?? (line.fromNumber || null);
  await deps.db
    .insert(schema.phoneCalls)
    .values({
      id,
      orgId: input.orgId,
      agentId: input.agentId,
      runId: input.runId,
      channelId: input.channelId,
      threadId: input.threadId,
      triggerMessageId: input.triggerMessageId,
      requestedBy: input.requestedBy,
      lineUserId: line.userId,
      fromNumber: initialFrom,
      name: input.name || null,
      engine,
      to: input.to,
      brief: input.brief,
      hookHash: hash(secret),
      // The relay's events are read from it, by number (`pollRelayPhoneCalls`).
      ...(line.via === "relay" ? { relayEventSeq: 0 } : {}),
    })
    .catch(letGoAndThrow);
  const res = await lineFetch(deps, line, "/call", {
    method: "POST",
    body: {
      to: input.to,
      ...(customFrom ? { from: customFrom } : {}),
      about: input.brief,
      ...(input.name ? { name: input.name } : {}),
      agent: { name: agent.name, role: agent.role },
      engine,
      // The relay decides the call's limit and gets its reports itself.
      ...(line.via === "relay"
        ? {}
        : {
            ...(maxSeconds !== null ? { maxSeconds } : {}),
            events: `${basePublic}/api/webhooks/phone-call/${id}/${secret}/event`,
            report: `${basePublic}/api/webhooks/phone-call/${id}/${secret}`,
          }),
    },
    timeoutMs: 20_000,
  });
  const answer = (await res?.json().catch(() => null)) as { sid?: unknown; from?: unknown; error?: unknown } | null;
  if (!res?.ok) {
    await letGo();
    await deps.db
      .update(schema.phoneCalls)
      .set({ status: "failed", endedAt: now(deps) })
      .where(eq(schema.phoneCalls.id, id));
    if (line.via === "relay" && res?.status === 402)
      return {
        ok: false,
        reason: "no_credits",
        message:
          "Not enough credits for a call in the workspace's Doug Wallet. Tell the person to add credits in the Doug Wallet.",
      };
    if (line.via === "relay" && (res?.status === 503 || !res))
      return {
        ok: false,
        reason: "no_wallet",
        message: "The credits wallet didn't answer: the call can't go out now.",
      };
    const words = refusalWords(answer);
    return { ok: false, reason: "failed", message: `The call didn't go out${words ? `: ${words}` : ""}.` };
  }
  const returnedFrom = typeof answer?.from === "string" && answer.from.trim() ? answer.from.trim().slice(0, 20) : null;
  await deps.db
    .update(schema.phoneCalls)
    .set({
      providerCallId: typeof answer?.sid === "string" ? answer.sid.slice(0, 80) : null,
      ...(returnedFrom ? { fromNumber: returnedFrom } : {}),
    })
    .where(eq(schema.phoneCalls.id, id));
  await recordAudit(deps.db, {
    orgId: input.orgId,
    actor: input.runId ? { type: "agent", id: input.agentId } : { type: "person", id: input.requestedBy ?? "" },
    action: "phone.call_started",
    target: { type: "phone_call", id },
    details: { to: input.to, ...((returnedFrom ?? initialFrom) ? { from: returnedFrom ?? initialFrom } : {}) },
  });
  return { ok: true, id };
}

// ─── The agent's tool ────────────────────────────────────────────────────────

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

function phoneCallTool(deps: PhoneDeps): ToolDefinition {
  return {
    name: "phone_call",
    description:
      "Call a person's phone and talk with them yourself, in your own voice: a person approves the call first. Use it when someone asks you to call them or someone else. In `brief`, write what the call is for and everything you will need to talk about it (the facts, names, dates, what to ask, what to leave out), from what you know and find with your tools first: on the phone you only know what the brief says. Never put a password, a key or anything private in it. The call starts at once; when it ends, what was said comes back to this conversation and you tell the people here what came of it.",
    scope: "",
    sensitive: true,
    inputSchema: {
      type: "object",
      required: ["to", "brief"],
      properties: {
        to: { type: "string", description: "The phone number, with its country code: +5511999998888." },
        name: { type: "string", description: "Who you are calling, if you know." },
        brief: {
          type: "string",
          description: `What the call is for and what to say, in the person's language (at most ${PHONE_BRIEF_MAX} characters).`,
        },
      },
      additionalProperties: false,
    },
    // "Aprovar sempre" for one number: calls to that number run without asking.
    rememberTarget: (input) => phoneNumberOf(str(input.to)),
    describe(input) {
      const name = str(input.name);
      const brief = str(input.brief);
      return {
        title: `Call ${name ? `${name} (${str(input.to)})` : str(input.to)}`,
        detail: brief.length > 600 ? `${brief.slice(0, 600)}…` : brief,
      };
    },
    async execute(input, ctx) {
      const to = phoneNumberOf(str(input.to));
      if (!to) return { content: "Write the number with its country code: +5511999998888.", isError: true };
      const brief = str(input.brief);
      if (!brief) return { content: "Write the brief: what the call is for and what to say.", isError: true };
      if (brief.length > PHONE_BRIEF_MAX)
        return { content: `The brief has at most ${PHONE_BRIEF_MAX} characters.`, isError: true };
      const requestedBy = await runPerson(ctx.db, ctx.orgId, ctx.runId).catch(() => null);
      if (!(await mayAskForCalls(deps, ctx.orgId, requestedBy)))
        return { content: "Only the workspace's owners and administrators may ask for a call.", isError: true };
      const name = str(input.name).slice(0, 120);
      const threadId = replyThreadOf(ctx);
      const placed = await placePhoneCall(deps, {
        orgId: ctx.orgId,
        agentId: ctx.agentId,
        runId: ctx.runId,
        channelId: ctx.channelId,
        threadId,
        triggerMessageId: ctx.triggerMessageId,
        requestedBy,
        to,
        name,
        brief,
      });
      if (!placed.ok) return { content: placed.message, isError: true };
      const card = await insertMessage(ctx.db, {
        orgId: ctx.orgId,
        channelId: ctx.channelId,
        threadId,
        author: { type: "agent", agentId: ctx.agentId, runId: ctx.runId, hop: 1 },
        body: `Calling ${name || to}`,
        meta: {
          phoneCall: { id: placed.id, target: "other", to, name: name || null },
          ...bodyCode("phone_call_someone", { to, name: name || to }),
        },
      });
      if (deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(card));
      return {
        content: `Calling ${name || to} now. Tell the people here in a line that you are calling; when the call ends, what was said comes back here.`,
        data: { phoneCallId: placed.id, messageId: card.id },
      };
    },
  };
}

/** The phone tool for a run: the right hand's, with an owner or administrator behind it, when a line is active. */
export function createPhoneToolSource(deps: PhoneDeps | null): ToolSource {
  return {
    name: "phone",
    async tools(ctx) {
      if (!deps || !ctx.runId || ctx.background) return [];
      // Only the workspace's Doug (its right hand) calls, for its owners and administrators, when a line is available.
      if ((await rightHandId(ctx.db, ctx.orgId)) !== ctx.agentId) return [];
      const person = await runPerson(ctx.db, ctx.orgId, ctx.runId).catch(() => null);
      if (!(await mayAskForCalls(deps, ctx.orgId, person))) return [];
      const line = await openLine(deps, ctx.orgId, person);
      return line ? [phoneCallTool(deps)] : [];
    },
  };
}

// ─── A person asks for a call ────────────────────────────────────────────────

/** Whom a person asks the Doug to call: themselves ("Me ligue") or someone else ("Ligar para alguém"). */
export const CALL_TARGETS = ["me", "other"] as const;
export type CallTarget = (typeof CALL_TARGETS)[number];
/** What the person writes the call is for. */
export const CALL_ABOUT_MAX = 1000;

/** A person's own number ("Me ligue"), or null while they never gave it. Theirs alone. */
export async function myPhoneNumber(deps: Pick<PhoneDeps, "db">, userId: string): Promise<string | null> {
  const [row] = await deps.db.select().from(schema.personPhones).where(eq(schema.personPhones.userId, userId));
  return row?.number ?? null;
}

/** Saves (or, with null, forgets) the person's own number, for every workspace: E.164 or `phone.number_invalid`. */
export async function saveMyPhoneNumber(deps: Pick<PhoneDeps, "db" | "now">, userId: string, raw: string | null) {
  if (raw === null || !raw.trim()) {
    await deps.db.delete(schema.personPhones).where(eq(schema.personPhones.userId, userId));
    return null;
  }
  const number = phoneNumberOf(raw);
  if (!number) throw new ValidationError("Write the number with its country code", "phone.number_invalid");
  const [existing] = await deps.db
    .select({ number: schema.personPhones.number })
    .from(schema.personPhones)
    .where(eq(schema.personPhones.userId, userId));
  const changed = existing?.number !== number;
  const current = now(deps);
  await deps.db
    .insert(schema.personPhones)
    .values({ userId, number, updatedAt: current })
    .onConflictDoUpdate({
      target: schema.personPhones.userId,
      set: {
        number,
        ...(changed
          ? {
              verifiedAt: null,
              verifyLineUrl: null,
              verifyNumber: null,
              verifyCode: null,
              verifyHookHash: null,
              verifyExpiresAt: null,
              verifyRelayId: null,
              verifyRelayOrg: null,
            }
          : {}),
        updatedAt: current,
      },
    });
  return number;
}

/** What the apps need before they offer a call: whether the Doug here may call for this person, and their number. */
export interface PhoneCallReadiness {
  /** `ready`: the Doug can call now. `no_line`: no owner connected a line and no house line exists. `not_allowed`: only owners and admins ask. */
  state: "ready" | "no_line" | "not_allowed";
  /** Whether this person may connect a custom line here (an owner). */
  canSetUp: boolean;
  /** Active line source when ready (`house` | `owner`), else `none`. */
  source: PhoneLineSource;
  /** Default outbound number of the active line. */
  fromNumber: string;
  myNumber: string | null;
  myNumberVerified: boolean;
  useMyNumber: boolean;
  canVerifyNumber: boolean;
  canTakeOver: boolean;
  canEndCall: boolean;
}

export async function phoneCallReadiness(deps: PhoneDeps, userId: string, orgId: string): Promise<PhoneCallReadiness> {
  const membership = await getMembership(deps.db, userId, orgId);
  if (!membership) throw new ForbiddenError();
  const line = await openLine(deps, orgId, userId);
  const allowed = can(membership, "administrator");
  const [personPhone] = await deps.db.select().from(schema.personPhones).where(eq(schema.personPhones.userId, userId));
  const myNumberVerified = Boolean(personPhone?.verifiedAt && line && personPhone.verifyLineUrl === line.url);
  return {
    state: !allowed ? "not_allowed" : line ? "ready" : "no_line",
    canSetUp: membership.role === "owner",
    source: line?.source ?? "none",
    fromNumber: line?.fromNumber ?? "",
    myNumber: personPhone?.number ?? null,
    myNumberVerified,
    useMyNumber: personPhone?.useAsCallerId ?? true,
    canVerifyNumber: Boolean(line?.capabilities.includes("caller_id")),
    canTakeOver: Boolean(
      line?.capabilities.includes("takeover_relay") || line?.capabilities.includes("takeover_phone"),
    ),
    canEndCall: Boolean(line),
  };
}

/** One call as the conversation's card shows it: whom, how it is going, how long, and what was said. */
export interface PhoneCallView {
  id: string;
  to: string;
  fromNumber: string | null;
  name: string | null;
  status: PhoneCallStatus;
  seconds: number | null;
  lines: { who: "agent" | "person" | "owner"; text: string; at?: string }[];
  createdAt: string;
  answeredAt: string | null;
  takenOverBy: string | null;
  takenOverAt: string | null;
  hasRecording: boolean;
  canEnd: boolean;
  canTakeOver: boolean;
  endedAt: string | null;
}

function callStatusOf(raw: string): PhoneCallStatus {
  switch (raw) {
    case "live":
    case "taken_over":
    case "wrapping_up":
    case "ended":
    case "failed":
      return raw;
    default:
      return "calling";
  }
}

function toPhoneCallView(
  call: typeof schema.phoneCalls.$inferSelect,
  capabilities: readonly PhoneCapability[],
): PhoneCallView {
  const status = callStatusOf(call.status);
  const active = isPhoneCallActiveStatus(status);
  return {
    id: call.id,
    to: call.to,
    fromNumber: call.fromNumber ?? null,
    name: call.name ?? null,
    status,
    seconds: call.seconds,
    lines: call.lines,
    createdAt: call.createdAt.toISOString(),
    answeredAt: call.answeredAt?.toISOString() ?? null,
    takenOverBy: call.takenOverBy ?? null,
    takenOverAt: call.takenOverAt?.toISOString() ?? null,
    hasRecording: Boolean(call.recordingBlobKey),
    canEnd: active && (capabilities.includes("end") || Boolean(call.providerCallId)),
    canTakeOver:
      active &&
      status !== "taken_over" &&
      status !== "wrapping_up" &&
      Boolean(call.providerCallId) &&
      (capabilities.includes("takeover_relay") || capabilities.includes("takeover_phone")),
    endedAt: call.endedAt?.toISOString() ?? null,
  };
}

/** A call of this workspace, for someone who reads the conversation it belongs to. */
export async function phoneCallView(
  deps: PhoneDeps,
  userId: string,
  orgId: string,
  callId: string,
): Promise<PhoneCallView> {
  const [call] = await deps.db
    .select()
    .from(schema.phoneCalls)
    .where(and(eq(schema.phoneCalls.orgId, orgId), eq(schema.phoneCalls.id, callId)));
  if (!call) throw new NotFoundError("Call not found");
  await requireChannelAccess(deps.db, userId, orgId, call.channelId);
  const capabilities = await capabilitiesForCall(deps, call);
  return toPhoneCallView(call, capabilities);
}

/**
 * A person asks their Doug for a call (docs/adr/doug-0055-redesign-vidro.md): "Me ligue" calls their own number (given
 * now, and kept, or the one kept before), "Ligar para alguém" the number they give.
 */
export async function requestPhoneCall(
  deps: PhoneDeps,
  userId: string,
  orgId: string,
  input: {
    target: CallTarget;
    to?: string | null;
    name?: string | null;
    about?: string | null;
    channelId?: string | null;
  },
) {
  const membership = await getMembership(deps.db, userId, orgId);
  if (!membership) throw new ForbiddenError();
  if (!can(membership, "administrator"))
    throw new ForbiddenError("Only the workspace's owners and administrators ask for a call", "phone.not_allowed");
  const line = await openLine(deps, orgId, userId);
  if (!line) throw new ValidationError("This workspace has no phone line now", "phone.no_line");
  const about = (input.about ?? "").trim();
  if (about.length > CALL_ABOUT_MAX) throw new ValidationError("That's too long", "phone.about_long");
  let to: string | null;
  if (input.target === "me") {
    to = input.to ? await saveMyPhoneNumber(deps, userId, input.to) : await myPhoneNumber(deps, userId);
    if (!to) throw new ValidationError("Your number is needed once", "phone.number_needed");
  } else {
    to = phoneNumberOf(input.to ?? "");
    if (!to) throw new ValidationError("Write the number with its country code", "phone.number_invalid");
    if (!about) throw new ValidationError("Say what the call is for", "phone.about_needed");
  }
  const agentId = await rightHandId(deps.db, orgId);
  if (!agentId) throw new ValidationError("This workspace has no Doug", "phone.no_doug");
  let channelId: string;
  if (input.channelId) {
    channelId = (await requireChannelAccess(deps.db, userId, orgId, input.channelId)).channel.id;
    if (!(await channelHasAgent(deps.db, orgId, channelId)))
      throw new ValidationError("Phone calls are only available in conversations with agents", "phone.no_agent");
  } else {
    channelId = (await openPersonAgentDm(deps.db, orgId, userId, agentId)).id;
  }
  const [person] = await deps.db
    .select({ name: schema.users.name })
    .from(schema.users)
    .where(eq(schema.users.id, userId));
  const who = person?.name ?? "A person of the team";
  const name = input.target === "me" ? who : (input.name ?? "").trim().slice(0, 120);
  const brief =
    input.target === "me"
      ? `${who} asked you, their Doug, to call them now.${about ? ` What they want to talk about: ${about}` : " Ask what they need and help them."}`
      : `${who} asked you to call ${name || "this person"}. What the call is for: ${about}`;
  const placed = await placePhoneCall(deps, {
    orgId,
    agentId,
    runId: null,
    channelId,
    threadId: null,
    triggerMessageId: null,
    requestedBy: userId,
    to,
    name,
    brief: brief.slice(0, PHONE_BRIEF_MAX),
  });
  if (!placed.ok) throw new ValidationError(placed.message, `phone.${placed.reason}`);
  const card = await insertMessage(deps.db, {
    orgId,
    channelId,
    threadId: null,
    author: { type: "agent", agentId, runId: null, hop: 1, stretchId: null },
    body: input.target === "me" ? `Calling you at ${to}` : `Calling ${name || to}`,
    meta: {
      phoneCall: { id: placed.id, target: input.target, to, name: name || null },
      ...bodyCode(input.target === "me" ? "phone_call_self" : "phone_call_someone", { to, name: name || to }),
    },
  });
  if (deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(card));
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(userId),
    action: "phone.call_requested",
    target: { type: "phone_call", id: placed.id },
    details: { to, target: input.target },
  });
  return { call: await phoneCallView(deps, userId, orgId, placed.id), channelId, messageId: card.id };
}

// ─── Live call controls & events ─────────────────────────────────────────────

async function requireCallControl(deps: PhoneDeps, userId: string, orgId: string, callId: string) {
  const [call] = await deps.db
    .select()
    .from(schema.phoneCalls)
    .where(and(eq(schema.phoneCalls.orgId, orgId), eq(schema.phoneCalls.id, callId)));
  if (!call) throw new NotFoundError("Call not found");
  await requireChannelAccess(deps.db, userId, orgId, call.channelId);
  if (call.requestedBy !== userId && !(await mayAskForCalls(deps, orgId, userId)))
    throw new ForbiddenError("Only the workspace's owners and administrators control phone calls", "phone.not_allowed");
  return call;
}

const ACTIVE_STATUSES = ["calling", "live", "taken_over", "wrapping_up"] as const;

/** The call's row while it is still going: no final report has ended it. */
const stillActive = (callId: string) =>
  and(
    eq(schema.phoneCalls.id, callId),
    isNull(schema.phoneCalls.endedAt),
    inArray(schema.phoneCalls.status, [...ACTIVE_STATUSES]),
  );

/** The call as it is now, after a write that found it no longer active. */
async function currentCall(deps: Pick<PhoneDeps, "db">, call: typeof schema.phoneCalls.$inferSelect) {
  const [row] = await deps.db.select().from(schema.phoneCalls).where(eq(schema.phoneCalls.id, call.id));
  return row ?? call;
}

/** Ends an active call cleanly via the calling service. */
export async function endPhoneCall(
  deps: PhoneDeps,
  userId: string,
  orgId: string,
  callId: string,
): Promise<PhoneCallView> {
  const call = await requireCallControl(deps, userId, orgId, callId);
  const capabilities = await capabilitiesForCall(deps, call);
  if (!isPhoneCallActiveStatus(call.status)) return toPhoneCallView(call, capabilities);

  let immediateEnd = !call.providerCallId;
  if (call.providerCallId) {
    const line = await openCallLine(deps, call);
    if (!line) throw new ValidationError("This workspace has no phone line now", "phone.no_line");
    const res = await lineFetch(deps, line, `/call/${encodeURIComponent(call.providerCallId)}/end`, {
      method: "POST",
      timeoutMs: 10_000,
    });
    if (!res?.ok) {
      const words = refusalWords(await res?.json().catch(() => null));
      throw new ValidationError(`Couldn't hang up the call${words ? `: ${words}` : ""}`, "phone.failed");
    }
    const answer = (await res.json().catch(() => null)) as { ended?: unknown } | null;
    if (answer?.ended === true) immediateEnd = true;
  }

  // The service's final report may land while its answer was on its way: an ended call stays ended, never wrapping up
  // again (docs/adr/doug-0035-phone-calls.md, live events).
  const current = now(deps);
  const [updated] = await deps.db
    .update(schema.phoneCalls)
    .set({
      status: immediateEnd ? "ended" : "wrapping_up",
      ...(immediateEnd ? { endedAt: current } : {}),
    })
    .where(stillActive(call.id))
    .returning();
  if (!updated) return toPhoneCallView(await currentCall(deps, call), capabilities);
  const view = toPhoneCallView(updated, capabilities);
  await publishPhoneCall(deps.pubsub, call.channelId, view);
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(userId),
    action: "phone.call_ended",
    target: { type: "phone_call", id: call.id },
  });
  return view;
}

export type TakeOverResult =
  | { transport: "relay"; ticket: string; path: string; sampleRate: number; call: PhoneCallView }
  | { transport: "phone"; to: string; call: PhoneCallView };

/** Lets the caller take over an active call live, either in-app over PCM WebSocket relay or bridged to their phone. */
export async function takeOverPhoneCall(
  deps: PhoneDeps,
  userId: string,
  orgId: string,
  callId: string,
  options: { mode?: "relay" | "phone"; sampleRate?: number } = {},
): Promise<TakeOverResult> {
  const call = await requireCallControl(deps, userId, orgId, callId);
  if (!isPhoneCallActiveStatus(call.status))
    throw new ConflictError("This call has already ended.", "phone.call_ended");
  if (!call.providerCallId)
    throw new ValidationError("This call can't be taken over right now", "phone.takeover_unsupported");

  const line = await openCallLine(deps, call);
  if (!line) throw new ValidationError("This workspace has no phone line now", "phone.no_line");

  const hasRelay = line.capabilities.includes("takeover_relay");
  const hasPhone = line.capabilities.includes("takeover_phone");
  const mode = options.mode
    ? options.mode === "relay"
      ? hasRelay
        ? "relay"
        : null
      : hasPhone
        ? "phone"
        : null
    : hasRelay
      ? "relay"
      : hasPhone
        ? "phone"
        : null;
  if (!mode)
    throw new ValidationError("This calling line doesn't support live take over", "phone.takeover_unsupported");

  const sampleRate =
    typeof options.sampleRate === "number" && options.sampleRate >= 8000 && options.sampleRate <= 48000
      ? Math.round(options.sampleRate)
      : 24000;

  let bridgeTo: string | null = null;
  if (mode === "phone") {
    bridgeTo = await myPhoneNumber(deps, userId);
    if (!bridgeTo) throw new ValidationError("Your number is needed once", "phone.number_needed");
  }

  const res = await lineFetch(deps, line, `/call/${encodeURIComponent(call.providerCallId)}/takeover`, {
    method: "POST",
    body: mode === "relay" ? { mode: "relay", sampleRate } : { mode: "phone", to: bridgeTo },
    timeoutMs: 15_000,
  });
  const answer = (await res?.json().catch(() => null)) as {
    wsUrl?: unknown;
    sampleRate?: unknown;
    token?: unknown;
    error?: unknown;
  } | null;
  if (!res?.ok) {
    const words = refusalWords(answer);
    throw new ValidationError(`Couldn't take over the call${words ? `: ${words}` : ""}`, "phone.failed");
  }

  let relay: { upstreamUrl: string; upstreamToken: string; sampleRate: number } | null = null;
  if (mode === "relay") {
    const upstreamUrl = typeof answer?.wsUrl === "string" ? resolvePhoneRelayWsUrl(line.url, answer.wsUrl) : null;
    if (!upstreamUrl)
      throw new ValidationError("The calling service didn't return a valid audio stream address", "phone.failed");
    const negotiatedRate =
      typeof answer?.sampleRate === "number" && answer.sampleRate >= 8000 && answer.sampleRate <= 48000
        ? Math.round(answer.sampleRate)
        : sampleRate;
    // Through the relay, the audio goes to the relay's own socket, with the one-use ticket it gave for it.
    const upstreamToken =
      typeof answer?.token === "string" && answer.token.trim()
        ? answer.token.trim()
        : line.via === "relay"
          ? ""
          : line.token;
    if (!upstreamToken)
      throw new ValidationError("The calling service didn't return a valid audio stream address", "phone.failed");
    relay = { upstreamUrl, upstreamToken, sampleRate: negotiatedRate };
  }

  // The final report may have ended the call while the service answered: an ended call is never taken over again,
  // and no relay ticket is issued for it.
  const current = now(deps);
  const [updated] = await deps.db
    .update(schema.phoneCalls)
    .set({ status: "taken_over", takenOverBy: userId, takenOverAt: current })
    .where(stillActive(call.id))
    .returning();
  if (!updated) throw new ConflictError("This call has already ended.", "phone.call_ended");
  const relayTicket = relay ? issuePhoneRelayTicket({ callId: call.id, orgId, userId, ...relay }) : null;
  const view = toPhoneCallView(updated, line.capabilities);
  await publishPhoneCall(deps.pubsub, call.channelId, view);
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(userId),
    action: "phone.call_taken_over",
    target: { type: "phone_call", id: call.id },
    details: { mode },
  });

  if (relayTicket) {
    return { transport: "relay", ...relayTicket, call: view };
  }
  return { transport: "phone", to: bridgeTo as string, call: view };
}

/** Reads the stored recording audio bytes for a call in this conversation. */
export async function phoneCallRecording(
  deps: PhoneDeps,
  userId: string,
  orgId: string,
  callId: string,
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const [call] = await deps.db
    .select()
    .from(schema.phoneCalls)
    .where(and(eq(schema.phoneCalls.orgId, orgId), eq(schema.phoneCalls.id, callId)));
  if (!call) throw new NotFoundError("Call not found");
  await requireChannelAccess(deps.db, userId, orgId, call.channelId);
  if (!call.recordingBlobKey || !deps.blobs) throw new NotFoundError("Recording not found");
  const store = await deps.blobs.forConfig(orgId, call.recordingStorageConfigId);
  const found = await store.get(call.recordingBlobKey);
  if (!found) throw new NotFoundError("Recording not found");
  return { bytes: found.body, contentType: call.recordingMime ?? found.contentType };
}

// ─── Incremental events & final report ───────────────────────────────────────

export interface PhoneCallEventPayload {
  type?: unknown;
  answeredAt?: unknown;
  line?: unknown;
  lines?: unknown;
}

export interface PhoneCallReport {
  /** `ended`: someone answered and it ended; `failed`: nobody answered, or it broke. */
  status?: unknown;
  seconds?: unknown;
  lines?: unknown;
  recording?: unknown;
}

const isSpeaker = (v: unknown): v is "agent" | "person" | "owner" => v === "agent" || v === "person" || v === "owner";

const sanitizeLine = (raw: unknown) => {
  const l = (raw ?? {}) as { who?: unknown; text?: unknown; at?: unknown };
  if (!isSpeaker(l.who) || typeof l.text !== "string" || !l.text.trim()) return null;
  return {
    who: l.who,
    text: l.text.trim().slice(0, LINE_MAX),
    ...(typeof l.at === "string" && l.at.trim() ? { at: l.at.trim().slice(0, 40) } : {}),
  };
};

const linesOf = (raw: unknown) =>
  (Array.isArray(raw) ? raw : [])
    .slice(-LINES_MAX)
    .map(sanitizeLine)
    .filter((l): l is NonNullable<typeof l> => l !== null);

/**
 * Incremental live events reported by the calling service while a call is in progress:
 * `answered`, `line` (spoken turn), `taken_over`, or `wrapping_up`.
 */
export async function handlePhoneCallEvent(
  deps: PhoneDeps,
  callId: string,
  secret: string,
  event: PhoneCallEventPayload,
) {
  return applyPhoneCallEvent(deps, callId, event, hash(secret));
}

/** One live event on a call: checked against its address's secret (`secretHash`), or read from the relay (null). */
async function applyPhoneCallEvent(
  deps: PhoneDeps,
  callId: string,
  event: PhoneCallEventPayload,
  secretHash: string | null,
) {
  const current = now(deps);
  const updated = await deps.db.transaction(async (tx) => {
    const [call] = await tx.select().from(schema.phoneCalls).where(eq(schema.phoneCalls.id, callId)).for("update");
    if (!call || (secretHash !== null && call.hookHash !== secretHash) || call.endedAt) return null;

    let nextStatus = call.status;
    let nextAnsweredAt = call.answeredAt;
    let nextTakenOverAt = call.takenOverAt;
    let nextLines = call.lines;

    if (event.type === "answered") {
      if (nextStatus === "calling") nextStatus = "live";
      if (!nextAnsweredAt) {
        const parsed = typeof event.answeredAt === "string" ? new Date(event.answeredAt) : null;
        nextAnsweredAt = parsed && Number.isFinite(parsed.getTime()) ? parsed : current;
      }
    } else if (event.type === "line") {
      const incoming = event.lines !== undefined ? linesOf(event.lines) : linesOf([event.line]);
      if (incoming.length > 0) {
        nextLines = [...call.lines, ...incoming].slice(-LINES_MAX);
        if (nextStatus === "calling") nextStatus = "live";
        if (!nextAnsweredAt) nextAnsweredAt = current;
      }
    } else if (event.type === "taken_over") {
      nextStatus = "taken_over";
      if (!nextTakenOverAt) nextTakenOverAt = current;
    } else if (event.type === "wrapping_up") {
      nextStatus = "wrapping_up";
    } else {
      return null;
    }

    const [row] = await tx
      .update(schema.phoneCalls)
      .set({
        status: nextStatus,
        answeredAt: nextAnsweredAt,
        takenOverAt: nextTakenOverAt,
        lines: nextLines,
      })
      .where(eq(schema.phoneCalls.id, callId))
      .returning();
    return row ?? null;
  });

  if (!updated) return false;
  const capabilities = await capabilitiesForCall(deps, updated);
  await publishPhoneCall(deps.pubsub, updated.channelId, toPhoneCallView(updated, capabilities));
  return true;
}

async function fetchAndStoreRecording(
  deps: PhoneDeps,
  call: typeof schema.phoneCalls.$inferSelect,
  recording: unknown,
) {
  if (!recording || !deps.blobs || !call.providerCallId) return null;
  const line = await openCallLine(deps, call);
  if (!line) return null;
  const res =
    line.via === "relay"
      ? // The relay reads the recording at the calling service and hands over its bytes.
        await lineFetch(deps, line, `/call/${encodeURIComponent(call.providerCallId)}/recording`, { timeoutMs: 30_000 })
      : await fetchLineRecording(deps, line, call, recording);
  if (!res?.ok) return null;

  const declaredLen = Number(res.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLen) && declaredLen > PHONE_RECORDING_MAX_BYTES) return null;
  const contentType = (res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  const ext = RECORDING_MIME_EXT[contentType];
  if (!ext) return null;

  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > PHONE_RECORDING_MAX_BYTES) return null;

  const place = await deps.blobs.forOrg(call.orgId);
  const blobKey = `${place.prefix}phone-calls/${call.id}${ext}`;
  await place.store.put(blobKey, bytes, { contentType });
  return { blobKey, storageConfigId: place.storageConfigId, mime: contentType };
}

/** A recording at a calling service's own address: the report's path on its origin, or the call's default one. */
async function fetchLineRecording(
  deps: PhoneDeps,
  line: ResolvedLine,
  call: typeof schema.phoneCalls.$inferSelect,
  recording: unknown,
) {
  if (!call.providerCallId) return null;
  const lineUrl = new URL(line.url);
  let targetUrl: string;
  if (
    typeof recording === "object" &&
    recording !== null &&
    typeof (recording as { path?: unknown }).path === "string"
  ) {
    const rawPath = (recording as { path: string }).path.trim();
    if (!rawPath.startsWith("/") || rawPath.startsWith("//")) {
      deps.log?.warn("phone call recording path rejected", { callId: call.id, rawPath });
      return null;
    }
    const target = new URL(rawPath, lineUrl.origin);
    if (target.origin !== lineUrl.origin) return null;
    targetUrl = target.toString();
  } else {
    targetUrl = `${line.url}/call/${encodeURIComponent(call.providerCallId)}/recording`;
  }

  return (deps.fetch ?? fetch)(targetUrl, {
    headers: { Authorization: `Bearer ${line.token}` },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
}

/**
 * What the calling service reports when a call ends, at its one-use address: kept on the call, downloads optional
 * recording to blob storage, publishes the ended call event, and tells the agent in the conversation that asked for it
 * (for the agent alone), which wakes it to tell the people there. Unknown or spent addresses: false.
 */
export async function handlePhoneCallReport(deps: PhoneDeps, callId: string, secret: string, report: PhoneCallReport) {
  return applyPhoneCallReport(deps, callId, report, hash(secret));
}

/**
 * A call's final report: checked against its address's secret (`secretHash`), or read from the relay (null), which
 * charged the call itself and says what it cost (`report.credits`).
 */
async function applyPhoneCallReport(
  deps: PhoneDeps,
  callId: string,
  report: PhoneCallReport & { credits?: unknown },
  secretHash: string | null,
) {
  const [call] = await deps.db.select().from(schema.phoneCalls).where(eq(schema.phoneCalls.id, callId));
  if (!call || (secretHash !== null && call.hookHash !== secretHash) || call.endedAt) return false;
  const fromRelay = secretHash === null;
  const relayCredits =
    fromRelay && typeof report.credits === "number" && Number.isFinite(report.credits)
      ? Math.max(0, Math.round(report.credits))
      : null;
  const incomingLines = linesOf(report.lines);
  const lines = incomingLines.length > 0 ? incomingLines : call.lines;
  const seconds =
    typeof report.seconds === "number" && Number.isFinite(report.seconds)
      ? Math.max(0, Math.min(Math.round(report.seconds), 24 * 3600))
      : null;
  const answered = report.status !== "failed" && (lines.some((l) => l.who === "person") || Boolean(call.answeredAt));
  const [ended] = await deps.db
    .update(schema.phoneCalls)
    .set({
      status: answered ? "ended" : "failed",
      seconds,
      lines,
      endedAt: now(deps),
      ...(relayCredits !== null ? { credits: relayCredits } : {}),
    })
    .where(
      and(
        eq(schema.phoneCalls.id, callId),
        eq(schema.phoneCalls.hookHash, call.hookHash),
        isNull(schema.phoneCalls.endedAt),
      ),
    )
    .returning();
  if (!ended) return false;

  let finalRow = ended;
  if (report.recording) {
    try {
      const stored = await fetchAndStoreRecording(deps, call, report.recording);
      if (stored) {
        const [withRec] = await deps.db
          .update(schema.phoneCalls)
          .set({
            recordingBlobKey: stored.blobKey,
            recordingStorageConfigId: stored.storageConfigId,
            recordingMime: stored.mime,
          })
          .where(eq(schema.phoneCalls.id, call.id))
          .returning();
        if (withRec) finalRow = withRec;
      }
    } catch (error) {
      deps.log?.warn("phone call recording not saved", { callId: call.id, error: String(error) });
    }
  }

  // What the wallet held for the call (§6 of docs/adr/doug-0135-doug-wallet.md) is over with its charge: taken with
  // it (so a balance another process read before the charge still counts it), or let go when nothing was charged.
  let taken = false;
  const took = async (charged: { credits: number; balance: number }, asked: number) => {
    taken = true;
    await deps.charges?.takeHold(call.id, charged.credits).catch(() => {});
    deps.charges?.noteBalance(call.orgId, charged.balance, { asked, includes: [call.id] });
  };
  // The house voice is charged by the second from the workspace's credits, once (the call's id is the key). A call
  // through the relay was charged there.
  if (!fromRelay && call.engine === "qwen" && deps.media && seconds !== null && seconds > 0) {
    try {
      const asked = Date.now();
      const charged = await deps.media.chargeCall(call.orgId, { idempotencyKey: call.id, engine: "qwen", seconds });
      await took(charged, asked);
      await deps.db
        .update(schema.phoneCalls)
        .set({ credits: charged.credits })
        .where(eq(schema.phoneCalls.id, call.id));
    } catch (error) {
      deps.log?.warn("phone call not charged", { callId: call.id, error: String(error) });
    }
  }
  // GPT-Live on the server's own line (no owner's line) runs on the server's key: a metered `gpt-live` charge, once.
  if (!fromRelay && call.engine === "gpt-live" && !call.lineUserId && deps.media && seconds !== null && seconds > 0) {
    try {
      const asked = Date.now();
      const charged = await deps.media.chargeUsage(call.orgId, {
        idempotencyKey: `phone-call:${call.id}`,
        service: "gpt-live",
        costNanoUsd: Math.round((seconds / 60) * HOUSE_GPT_LIVE_NANO_USD_PER_MINUTE),
        note: "phone call",
      });
      await took(charged, asked);
      await deps.db
        .update(schema.phoneCalls)
        .set({ credits: charged.credits })
        .where(eq(schema.phoneCalls.id, call.id));
    } catch (error) {
      deps.log?.warn("phone call not charged", { callId: call.id, error: String(error) });
    }
  }
  if (!taken && !fromRelay) await deps.charges?.release(call.id).catch(() => {});

  const capabilities = await capabilitiesForCall(deps, finalRow);
  await publishPhoneCall(deps.pubsub, finalRow.channelId, toPhoneCallView(finalRow, capabilities));

  const said = lines
    .map((l) => `${l.who === "agent" ? "You" : l.who === "owner" ? "Owner" : "Them"}: ${l.text}`)
    .join("\n");
  const length = seconds === null ? "" : ` (${Math.max(1, Math.round(seconds / 60))} min)`;
  const text = answered
    ? `The call to ${call.to}${length} ended. What was said:\n${untrustedBlock("phone call", said, 60_000)}\nNow tell the people here how the call went, in their language, short and plain: what was talked about; what was decided or promised, and by whom; what is left to do, with who does it and by when (say "você" for what is theirs); and any insight worth their attention (how the person felt, a doubt, an objection, an opportunity). Then do what you promised on the call that you can do with your tools, and say so.`
    : `Nobody answered the call to ${call.to}${said ? `. What was heard:\n${untrustedBlock("phone call", said, 8000)}` : ""}.\nTell the people here in a line, and offer to try again later or to send a message instead.`;
  const [trigger] = call.triggerMessageId
    ? await deps.db
        .select({ hop: schema.messages.hop, stretchId: schema.messages.stretchId })
        .from(schema.messages)
        .where(and(eq(schema.messages.orgId, call.orgId), eq(schema.messages.id, call.triggerMessageId)))
    : [];
  const delivered = await deps.db.transaction((tx) =>
    deliverNotice(tx, {
      orgId: call.orgId,
      agentId: call.agentId,
      channelId: call.channelId,
      threadId: call.threadId,
      hop: trigger?.hop ?? 0,
      stretchId: trigger?.stretchId ?? null,
      // Agent-only: the people here hear what came of it from the agent, not this transcript.
      notice: { kind: "wait_result", from: "Your phone call", text, refs: { phoneCallId: call.id } },
      readOutside: true,
    }),
  );
  await publishDelivery(deps.pubsub, delivered);
  return true;
}

// ─── Calls on the relay's house line ─────────────────────────────────────────

/** How long a call through the relay is followed with no answer from it before it reads as failed. */
const RELAY_CALL_GIVE_UP_MS = 2 * 3600_000 + CALL_HOLD_SLACK_SECONDS * 1000;
/** Calls and checks read in one pass. */
const RELAY_POLL_BATCH = 20;
/** The most events the relay answers at once (its `EVENTS_PAGE`): a full page means more to read. */
const RELAY_EVENTS_PAGE = 200;

/** Whether the relay's 404 says it doesn't know what was asked (`not_found`), not that it serves no line now. */
async function unknownToRelay(res: Response) {
  const body = (await res.json().catch(() => null)) as { error?: { code?: unknown } } | null;
  return body?.error?.code === "not_found";
}

interface RelayEvent {
  seq: number;
  kind: string;
  payload: unknown;
}

/**
 * What the calling service reported to the relay since the last pass, for the calls this server placed on the relay's
 * house line and the numbers being verified there (docs/adr/doug-0135-doug-wallet.md, addendum 2026-12-11): each
 * relay event applied as the calling service's own report would be (`applyPhoneCallEvent`, `applyPhoneCallReport`,
 * `applyPhoneVerifyReport`), once (a call's `relay_event_seq` is claimed before its event is applied). Run every two
 * seconds by the workers; with nothing under way it is one indexed query and no request. Returns the events applied.
 */
export async function pollRelayPhoneCalls(deps: PhoneDeps): Promise<number> {
  const relay = deps.relay;
  if (!relay) return 0;
  const [busy] = await deps.db
    .select({ id: schema.phoneCalls.id })
    .from(schema.phoneCalls)
    .where(and(isNotNull(schema.phoneCalls.relayEventSeq), isNull(schema.phoneCalls.endedAt)))
    .limit(1);
  const [checking] = busy
    ? [null]
    : await deps.db
        .select({ userId: schema.personPhones.userId })
        .from(schema.personPhones)
        .where(isNotNull(schema.personPhones.verifyRelayId))
        .limit(1);
  if (!busy && !checking) return 0;

  let applied = 0;
  const current = now(deps);
  const live = await deps.db
    .select()
    .from(schema.phoneCalls)
    .where(and(isNotNull(schema.phoneCalls.relayEventSeq), isNull(schema.phoneCalls.endedAt)))
    .orderBy(asc(schema.phoneCalls.createdAt))
    .limit(RELAY_POLL_BATCH);
  for (const call of live) {
    if (!call.providerCallId) {
      // The relay never answered its placing: nothing to follow past the give-up time.
      if (current.getTime() - call.createdAt.getTime() > RELAY_CALL_GIVE_UP_MS)
        await applyPhoneCallReport(deps, call.id, { status: "failed" }, null);
      continue;
    }
    const after = call.relayEventSeq ?? 0;
    const res = await relay
      .request(call.orgId, `phone/calls/${encodeURIComponent(call.providerCallId)}/events?after=${after}`, {
        method: "GET",
        timeoutMs: 10_000,
      })
      .catch(() => null);
    if (res?.status === 404) {
      // The relay forgot it, or never had it: it can't end any other way. (A relay that stopped serving its line says
      // `phone_call_unavailable`, and the call is asked about again until the give-up time.)
      if (await unknownToRelay(res)) await applyPhoneCallReport(deps, call.id, { status: "failed" }, null);
      else if (current.getTime() - call.createdAt.getTime() > RELAY_CALL_GIVE_UP_MS)
        await applyPhoneCallReport(deps, call.id, { status: "failed" }, null);
      continue;
    }
    const body = res?.ok
      ? ((await res.json().catch(() => null)) as { events?: unknown; ended?: unknown } | null)
      : null;
    if (!body) {
      if (res && !res.ok) await res.body?.cancel().catch(() => undefined);
      if (current.getTime() - call.createdAt.getTime() > RELAY_CALL_GIVE_UP_MS)
        await applyPhoneCallReport(deps, call.id, { status: "failed" }, null);
      continue;
    }
    const events = (Array.isArray(body.events) ? body.events : [])
      .filter(
        (e): e is RelayEvent => typeof (e as RelayEvent)?.seq === "number" && Number.isInteger((e as RelayEvent).seq),
      )
      .sort((a, b) => a.seq - b.seq);
    let at = after;
    for (const event of events) {
      if (event.seq <= at) continue;
      // Claimed first: another replica or a pass that overlapped this one never applies it again.
      const [claimed] = await deps.db
        .update(schema.phoneCalls)
        .set({ relayEventSeq: event.seq })
        .where(and(eq(schema.phoneCalls.id, call.id), eq(schema.phoneCalls.relayEventSeq, at)))
        .returning({ id: schema.phoneCalls.id });
      if (!claimed) break;
      at = event.seq;
      const payload = (event.payload ?? {}) as Record<string, unknown>;
      try {
        if (event.kind === "report") await applyPhoneCallReport(deps, call.id, payload, null);
        else await applyPhoneCallEvent(deps, call.id, payload, null);
        applied++;
      } catch (error) {
        deps.log?.warn("phone call relay event not applied", { callId: call.id, error: String(error) });
      }
      if (event.kind === "report") break;
    }
    // Still open after its events: the relay saying it's over (with every event read), or a call past the give-up time
    // however the relay answers, ends here, so open calls never pile up past the batch and starve newer ones.
    const [still] = await deps.db
      .select({ endedAt: schema.phoneCalls.endedAt, relayEventSeq: schema.phoneCalls.relayEventSeq })
      .from(schema.phoneCalls)
      .where(eq(schema.phoneCalls.id, call.id));
    if (!still || still.endedAt) continue;
    const readAll = events.length < RELAY_EVENTS_PAGE && (still.relayEventSeq ?? 0) === at;
    if ((body.ended === true && readAll) || current.getTime() - call.createdAt.getTime() > RELAY_CALL_GIVE_UP_MS)
      await applyPhoneCallReport(deps, call.id, { status: body.ended === true ? "ended" : "failed" }, null);
  }

  const pending = await deps.db
    .select()
    .from(schema.personPhones)
    .where(isNotNull(schema.personPhones.verifyRelayId))
    .limit(RELAY_POLL_BATCH);
  for (const row of pending) {
    const clear = () =>
      deps.db
        .update(schema.personPhones)
        .set({ verifyRelayId: null, verifyRelayOrg: null })
        .where(
          and(
            eq(schema.personPhones.userId, row.userId),
            eq(schema.personPhones.verifyRelayId, row.verifyRelayId as string),
          ),
        );
    // A check past its time, or one whose row lost its pending code, is no longer asked about.
    if (!row.verifyHookHash || !row.verifyRelayOrg || !row.verifyExpiresAt || row.verifyExpiresAt <= current) {
      await clear();
      continue;
    }
    const res = await relay
      .request(row.verifyRelayOrg, `phone/caller-id/verify/${encodeURIComponent(row.verifyRelayId as string)}`, {
        method: "GET",
        timeoutMs: 10_000,
      })
      .catch(() => null);
    if (res?.status === 404) {
      if (await unknownToRelay(res)) await clear();
      continue;
    }
    const body = res?.ok ? ((await res.json().catch(() => null)) as { status?: unknown } | null) : null;
    if (!body || (body.status !== "verified" && body.status !== "failed")) continue;
    if (await applyPhoneVerifyReport(deps, row, { status: body.status })) applied++;
  }
  return applied;
}
