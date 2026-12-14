import { randomUUID } from "node:crypto";
import type { KeyWrapper } from "@talos/adapters";
import { and, type Database, type Executor, eq, gte, ne, schema, sql } from "@talos/db";
import { type AuditEntry, auditEveryOrg } from "./audit";
import { openSecret, type SealedSecret, sealSecret } from "./crypto";
import { ConflictError, ValidationError } from "./errors";
import { monthStartUtc } from "./usage";
import type { DougWallet, WalletReady } from "./wallet/doug-wallet";

const { instanceJevTrial, instanceSecrets, usageRecords } = schema;

/**
 * The installation's key for Jev (ADR 0073): `TYPESAFE_API_KEY`, else the one its owner adds in Settings. A
 * TypeSafe key calls TypeSafe's API; an OpenRouter key calls the same Jev through OpenRouter's Decisions route,
 * which takes TypeSafe's request as written (§9). Read on every call, so a saved key works without a restart. Live
 * calls report how they went, and a broken key is skipped for a while, so the next step decides at once instead of
 * waiting on it.
 */

/** How a call with the key went. `unchecked`: a key nobody has called with yet. */
export type JevState = "off" | "unchecked" | "ok" | "invalid" | "no_credit" | "rate_limited" | "down";
/** What screens show: the two states the key's owner can fix. A limit, an outage or a slow answer reads `ok`. */
export type JevShownState = "off" | "ok" | "invalid" | "no_credit";

/**
 * Where Jev is called and paid: TypeSafe's own API, OpenRouter with an OpenRouter key (ADR 0073 §9), or TALOS's
 * relay during the courtesy week (docs/adr/doug-0105-jev-courtesy-relay.md), paid by TALOS.
 */
export type JevVia = "typesafe" | "openrouter" | "relay";

/** The courtesy week's credentials as a key: `jevr_<trialId>.<secret>`, sent to the relay without the prefix. */
export const JEV_RELAY_KEY_PREFIX = "jevr_";

/** OpenRouter's keys start with `sk-or-` (`sk-or-v1-…`), the relay's with `jevr_`; any other key is TypeSafe's. */
export const jevViaOf = (key: string): JevVia =>
  key.startsWith(JEV_RELAY_KEY_PREFIX) ? "relay" : key.startsWith("sk-or-") ? "openrouter" : "typesafe";

/** Who answered, in an error's words. */
const whoOf = (via: JevVia) =>
  via === "openrouter" ? "OpenRouter" : via === "relay" ? "TALOS's Jev relay" : "TypeSafe";

/**
 * Jev's name on OpenRouter: the aliases go to `~typesafe/jev-latest`, which also answers images and boxes there
 * (OpenRouter has no preview alias); a release such as `jev-1.14` to `typesafe/jev-1.14`.
 */
export const openRouterJevModel = (model: string) =>
  model === "jev-latest" || model === "jev-preview" ? "~typesafe/jev-latest" : `typesafe/${model}`;

const OPENROUTER_URL = "https://openrouter.ai";
/** OpenRouter's attribution: the product, never a self-hosted server's own address (as for its models, ADR 0087 §5). */
const OPENROUTER_HEADERS = { "HTTP-Referer": "https://talos.app", "X-OpenRouter-Title": "TALOS" };

/** The courtesy week this installation holds: the TALOS account it is tied to and when it ends. */
export interface JevTrialHold {
  email: string;
  endsAt: string;
  ended: boolean;
}

export interface JevKeyView {
  /** `trial`: the courtesy week, while no key of its own is set and it hasn't ended. */
  source: "env" | "settings" | "trial" | null;
  /** Who the key is from. Null: no key, or a saved one this server can't open. */
  via: JevVia | null;
  /** The key's last 4 characters. The key itself never leaves the server. */
  hint: string | null;
  state: JevShownState;
  /** The courtesy week, whether or not it is the one in use; null when none was started here. */
  trial: JevTrialHold | null;
  /** Whether the owner may start one: the relay is on (`JEV_RELAY_URL`), no key is in the environment, none started. */
  trialOffered: boolean;
  /**
   * Nothing of the installation's is set and Doug Wallet is what answers Jev here, each workspace paying its own calls
   * (docs/adr/doug-0135-doug-wallet.md §8.4).
   */
  wallet: boolean;
}

export interface JevKey {
  /** Resolves once the saved key was read (no TypeSafe call), so `usable()` is right from the first call. */
  ready(): Promise<void>;
  /** The key for a call now. Null: none, or skipped for now. */
  key(): Promise<string | null>;
  /** Whether a call now would get a key. */
  usable(): boolean;
  /** How a call went. `key`: the one it was made with, so an answer for a key replaced since is dropped. */
  report(state: JevState, retryAfterMs?: number, key?: string): void;
  view(): Promise<JevKeyView>;
  /** Checked with TypeSafe or OpenRouter first: a refused key is never stored (`jev_key_invalid`). */
  /** `from`: a workspace's own key it was copied from (§9), named in the audit rows. */
  save(apiKey: string, userId: string, from?: { orgId: string; credentialId: string }): Promise<JevKeyView>;
  remove(userId: string): Promise<JevKeyView>;
  /** The relay Jev's courtesy week calls (`JEV_RELAY_URL`); null when it is off. */
  relayUrl: string | null;
  /** Keeps the credentials the relay gave for the week, sealed (`instance_jev_trial`). */
  saveTrial(trial: { token: string; email: string; endsAt: string }, userId: string): Promise<JevKeyView>;
  /** Forgets the week here (the relay still counts it as started). */
  removeTrial(userId: string): Promise<JevKeyView>;
  /** Asks again. An answer that says nothing about the key leaves its state as it was. */
  check(): Promise<JevKeyView>;
  /**
   * Whether the installation's key is one of its own (the environment's or a saved one), never the courtesy week's:
   * what lets this server serve Jev to others through the wallet relay (docs/adr/doug-0135-doug-wallet.md §8.4).
   */
  own(): boolean;
  /** Where one workspace's calls go and who pays them (§8.4): the installation's key or week, else its wallet. */
  forOrg(orgId: string): JevOrgSource;
  /**
   * Whether a call for the workspace past its platform cap (ADR 0079 §5) is still made: paid by its wallet. With a key
   * of the installation's own that is only a `direct` server whose wallet is ready; with none, the wallet's own way
   * decides (its usage is never the platform's).
   */
  paysPastCap(orgId: string): Promise<boolean>;
}

/**
 * One call's way to Jev and who pays it (docs/adr/doug-0135-doug-wallet.md §8.4): the installation's key or week
 * (`platform`, as before the wallet), or the workspace's Doug Wallet, with the server's own key on a `direct` server or
 * through TALOS's wallet relay.
 */
export interface JevWay {
  billedTo: "platform" | "wallet";
  /** The call, its outcome reported where its key's memory is. Throws as `callJev` does. */
  call<T>(call: JevCall): Promise<T>;
  /** After an answer: what it cost, charged where this server charges (a `direct` server's wallet). Never throws. */
  paid(costNanoUsd: number): Promise<void>;
}

/** One workspace's Jev (`JevKey.forOrg`). */
export interface JevOrgSource {
  /** Whether a call now would likely go: read from memory, never waits (a stale answer is asked again behind it). */
  usable(): boolean;
  /** The way a call goes now; null when none (no key, the wallet empty, off or unserved, or skipped for now). */
  way(): Promise<JevWay | null>;
}

/** A fixed key (evals, tests), or the installation's. */
export type JevKeySource =
  | string
  | (Pick<JevKey, "key" | "report" | "usable"> & {
      relayUrl?: string | null;
      /** Per-workspace ways (`JevKey.forOrg`); absent: the installation's key for every workspace. */
      forOrg?: (orgId: string) => JevOrgSource;
    });

/** Whether Jev would likely answer for the workspace now (a predicate's question about one workspace). */
export function jevUsableFor(source: JevKeySource, orgId: string): boolean {
  if (typeof source === "string") return true;
  return source.forOrg ? source.forOrg(orgId).usable() : source.usable();
}

/** The way one workspace's call goes: `JevOffError` when there is none now. */
export async function jevWayFor(source: JevKeySource, orgId: string): Promise<JevWay> {
  if (typeof source !== "string" && source.forOrg) {
    const way = await source.forOrg(orgId).way();
    if (!way) throw new JevOffError();
    return way;
  }
  return {
    billedTo: "platform",
    call: (call) => callJev(source, call),
    paid: async () => {},
  };
}

/** No Jev key to call with now: the next step decides. */
export class JevOffError extends Error {
  constructor() {
    super("Jev has no key now");
    this.name = "JevOffError";
  }
}

const NAME = "typesafe";
const AAD = `instance-secret|${NAME}`;
const BAD_KEY_SKIP_MS = 30 * 60_000;
// TypeSafe's errors page says only "retry after a short delay" when `retry-after` is absent.
const RATE_LIMIT_SKIP_MS = 10_000;
const DOWN_SKIP_MS = 60_000;
const DOWNS_TO_SKIP = 3;
const REREAD_MS = 60_000;
const CHECK_TIMEOUT_MS = 5000;
/** How often a workspace's wallet is asked whether it can pay for Jev (docs/adr/doug-0135-doug-wallet.md §8.4). */
const WALLET_READY_MS = 15_000;
/** A workspace whose wallet ran out waits this long before it is asked again. */
const WALLET_EMPTY_SKIP_MS = 60_000;
/** The extra wait a call through TALOS's wallet relay gets: one more hop. */
const RELAY_HOP_MS = 1500;
const CREDIT_WORDS = /credit|balance|billing|payment|funds/i;
// A key is printable ASCII. Anything else, like a pasted curly quote or zero-width space, fails in fetch before the
// request leaves, which would read as an outage and keep a key TypeSafe never saw.
const KEY_SHAPE = /^[\x21-\x7E]+$/;

/**
 * What an answer says about the key, first match first. Null: the request's own fault (400, 404, 413, 415, 422,
 * such as an image outside 280 to 1568 px a side), which says nothing about the key. TypeSafe documents no status
 * for an account out of credit, so both 402 and credit words in the body count: TypeSafe's `detail`, OpenRouter's
 * `error.message`. Through OpenRouter (`via`), a 403 is also a key past its own spending limit (out of credit) or input
 * its moderation flagged (the request's fault), and a 404 an outage: its alpha route or Jev's name there moved, and
 * every call would fail the same way.
 */
export function jevStateOf(status: number, body?: unknown, via: JevVia = "typesafe"): JevState | null {
  if (status >= 200 && status < 300) return "ok";
  const b = body as
    | { detail?: { error_type?: unknown; message?: unknown } | string; error?: { message?: unknown } }
    | null
    | undefined;
  const detail = b?.detail;
  const words = `${typeof detail === "string" ? detail : `${detail?.error_type ?? ""} ${detail?.message ?? ""}`} ${
    typeof b?.error?.message === "string" ? b.error.message : ""
  }`;
  if (status === 402 || CREDIT_WORDS.test(words)) return "no_credit";
  if (via === "openrouter") {
    if (status === 403 && /key limit/i.test(words)) return "no_credit";
    if (status === 403 && /flagged|moderation/i.test(words)) return null;
    if (status === 404) return "down";
  }
  // 403 is TypeSafe's answer to a request without a key (probed 2026-10-26), and OpenRouter's to a key it won't serve.
  if (status === 401 || status === 403) return "invalid";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "down";
  return null;
}

export interface JevCall {
  /** TypeSafe's request: `model` is TypeSafe's name (`jev-latest`), renamed for OpenRouter. */
  body: { model: string } & Record<string, unknown>;
  timeoutMs: number;
  /** TypeSafe's own headers (`TypeSafe-Danger-Zone-Images`): OpenRouter sets what Jev needs itself. */
  headers?: Record<string, string>;
  fetch?: typeof fetch;
  baseURL?: string;
  /** Where a relay key calls (`JevKey.relayUrl`). */
  relayUrl?: string | null;
}

/**
 * One `POST /v1/systemone` to TypeSafe, or `POST /api/alpha/decisions` to OpenRouter with an OpenRouter key: the
 * same request and the same answer (`answers`, `usage`), with OpenRouter's model name. `state` is null when our own
 * deadline passed or the answer is the request's fault.
 */
async function systemOne(apiKey: string, call: JevCall) {
  const via = jevViaOf(apiKey);
  const openRouter = via === "openrouter";
  if (via === "relay" && !call.relayUrl) return { state: "invalid" as const, status: 0, body: null };
  const url = openRouter
    ? `${OPENROUTER_URL}/api/alpha/decisions`
    : via === "relay"
      ? `${call.relayUrl}/api/jev-relay/v1/systemone`
      : `${(call.baseURL ?? "https://api.typesafe.ai").replace(/\/$/, "")}/v1/systemone`;
  const bearer = via === "relay" ? apiKey.slice(JEV_RELAY_KEY_PREFIX.length) : apiKey;
  const auth = { authorization: `Bearer ${bearer}`, "content-type": "application/json" };
  let res: Response;
  try {
    res = await (call.fetch ?? fetch)(url, {
      method: "POST",
      headers: openRouter ? { ...auth, ...OPENROUTER_HEADERS } : { ...auth, ...call.headers },
      body: JSON.stringify(openRouter ? { ...call.body, model: openRouterJevModel(call.body.model) } : call.body),
      signal: AbortSignal.timeout(call.timeoutMs),
    });
  } catch (error) {
    // A deadline we set says the request was slow, not that TypeSafe is down: one server calls for every workspace.
    const late = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return { state: late ? null : ("down" as const), status: 0, body: null };
  }
  const body: unknown = await res.json().catch(() => null);
  // Usage rows keep TypeSafe's name for the release that answered (`jev-1.14-…`), never OpenRouter's slash id.
  const named = body as { model?: unknown } | null;
  if (openRouter && typeof named?.model === "string") named.model = named.model.replace(/^~?typesafe\//, "");
  const seconds = Number(res.headers.get("retry-after"));
  return {
    state: jevStateOf(res.status, body, via),
    status: res.status,
    body,
    retryAfterMs: seconds > 0 ? seconds * 1000 : undefined,
  };
}

/** A live call with the installation's key: its outcome reported, its answer returned. Any failure throws. */
export async function callJev<T>(source: JevKeySource, call: JevCall): Promise<T> {
  const jev =
    typeof source === "string" ? { key: async () => source, report: () => {}, relayUrl: call.relayUrl } : source;
  const apiKey = await jev.key();
  if (!apiKey) throw new JevOffError();
  const r = await systemOne(apiKey, { ...call, relayUrl: jev.relayUrl ?? call.relayUrl });
  if (r.state) jev.report(r.state, r.retryAfterMs, apiKey);
  if (r.state !== "ok" || r.body === null) {
    const who = whoOf(jevViaOf(apiKey));
    throw new Error(r.status ? `${who} answered ${r.status}` : `${who} didn't answer`);
  }
  return r.body as T;
}

/** A tiny real call (about 50 tokens): only a real call can say that a key has no credit. */
export async function checkJevKey(
  apiKey: string,
  o: { fetch?: typeof fetch; baseURL?: string } = {},
): Promise<JevState> {
  const question = {
    type: "noul",
    instructions: "Is the state the word ok?",
    criteria: { true: "The state is the word ok.", false: "The state is something else." },
  };
  const r = await systemOne(apiKey, {
    ...o,
    timeoutMs: CHECK_TIMEOUT_MS,
    body: { model: "jev-latest", state: "ok", questions: { ok: question } },
  });
  return r.state ?? "unchecked";
}

/** Jev's calls this month (UTC), every workspace together: what the installation's key paid for. */
export async function jevMonth(db: Database, now = new Date()) {
  // ponytail: scans the month's usage rows. Only a self-hosted server's owner asks (404 on the Cloud).
  const [row] = await db
    .select({ decisions: sql<number>`count(*)::int`, cost: sql<string>`coalesce(sum(${usageRecords.costNanoUsd}), 0)` })
    .from(usageRecords)
    .where(
      and(
        eq(usageRecords.provider, "typesafe"),
        // What a workspace's Doug Wallet paid isn't the key's account's (docs/adr/doug-0135-doug-wallet.md §8.4).
        ne(usageRecords.billedTo, "wallet"),
        gte(usageRecords.createdAt, monthStartUtc(now)),
      ),
    );
  return { decisions: row?.decisions ?? 0, costNanoUsd: Number(row?.cost ?? 0) };
}

/** Deletes the saved key, with a `jev.key_removed` row in each organization. Processes drop it at their next read. */
export async function deleteJevKey(tx: Executor, actor: AuditEntry["actor"]) {
  const [gone] = await tx
    .delete(instanceSecrets)
    .where(eq(instanceSecrets.name, NAME))
    .returning({ hint: instanceSecrets.keyHint });
  if (gone) await auditEveryOrg(tx, NAME, actor, "jev.key_removed", { hint: gone.hint });
}

const envError = () =>
  new ConflictError("The Jev key is set in this server's settings (TYPESAFE_API_KEY).", "jev_key_env");
const invalidError = (key: string) =>
  new ValidationError(`${whoOf(jevViaOf(key))} didn't accept this key.`, "jev_key_invalid");
const TRIAL_AAD = "instance-jev-trial";

/**
 * The key and how its calls went, in memory: the saved row is read when built and again every 60 s (a second
 * replica sees a change within that), and the state isn't stored (after a restart it is `unchecked`, shown On).
 */
export function createJevKey(deps: {
  db: Database;
  keyWrapper: KeyWrapper;
  keyWrappers: KeyWrapper[];
  envKey?: string;
  fetch?: typeof fetch;
  baseURL?: string;
  /** `JEV_RELAY_URL`: where the courtesy week calls; null or undefined when it is off (or this server is the relay). */
  relayUrl?: string | null;
  /** Doug Wallet (docs/adr/doug-0135-doug-wallet.md §8.4): what answers a workspace where the installation has no key. */
  wallet?: DougWallet | null;
  /** A `direct` server: whether the workspace used up its platform AI this month (`platformCapReached`). */
  platformCap?: (orgId: string) => Promise<boolean>;
  now?: () => number;
}): JevKey {
  const now = deps.now ?? Date.now;
  const env = deps.envKey?.trim() || null;
  // An env key that can't be sent reads as not accepted, and nothing calls with it.
  const envKey = env && KEY_SHAPE.test(env) ? env : null;
  const tsa = { fetch: deps.fetch, baseURL: deps.baseURL };
  /** The saved row as last read. `key` is null when it doesn't open (another `AGENTES_SECRET`). */
  let saved: { key: string | null; hint: string; at: number } | null = null;
  const relayUrl = deps.relayUrl ?? null;
  /** The courtesy week as last read: `key` is null when it doesn't open or is for another relay. */
  let trial: { key: string | null; email: string; endsAt: number; at: number } | null = null;
  let readAt = Number.NEGATIVE_INFINITY;
  let reading: Promise<void> | null = null;
  let state: JevState = env ? (envKey ? "unchecked" : "invalid") : "off";
  let skipUntil = 0;
  let downs = 0;

  const restart = (s: JevState) => {
    state = s;
    skipUntil = 0;
    downs = 0;
  };
  const trialKey = () => (trial?.key && now() < trial.endsAt ? trial.key : null);
  const current = () => (env ? envKey : (saved?.key ?? trialKey()));
  const trialHold = (): JevTrialHold | null =>
    trial ? { email: trial.email, endsAt: new Date(trial.endsAt).toISOString(), ended: now() >= trial.endsAt } : null;

  async function readTrial() {
    const [row] = await deps.db.select().from(instanceJevTrial).where(eq(instanceJevTrial.id, 1));
    if (!row) {
      trial = null;
      return;
    }
    const at = row.updatedAt.getTime();
    if (trial?.at === at) return;
    let key: string | null = null;
    if (relayUrl && row.relayUrl === relayUrl) {
      const token = await openSecret(deps.keyWrappers, JSON.parse(row.token) as SealedSecret, TRIAL_AAD).catch(
        () => null,
      );
      key = token ? `${JEV_RELAY_KEY_PREFIX}${token}` : null;
    }
    trial = { key, email: row.email, endsAt: row.endsAt.getTime(), at };
    // A new week starts with a clean slate, as a new key does.
    if (!saved && !env) restart("unchecked");
  }

  async function read() {
    await readTrial().catch(() => {
      trial = null;
    });
    const [row] = await deps.db.select().from(instanceSecrets).where(eq(instanceSecrets.name, NAME));
    readAt = now();
    if (!row) {
      if (saved) restart("off");
      saved = null;
      return;
    }
    const at = row.updatedAt.getTime();
    if (saved?.at === at) return;
    const key = await openSecret(deps.keyWrappers, row, AAD).catch(() => null);
    saved = { key, hint: row.keyHint, at };
    restart(key ? "unchecked" : "invalid");
  }
  const refresh = () => {
    if (env || now() - readAt < REREAD_MS) return Promise.resolve();
    reading ??= read().finally(() => {
      reading = null;
    });
    return reading;
  };
  const initial = refresh();
  // Awaited by `ready()`; nobody else has to.
  initial.catch(() => {});

  const snapshot = (): JevKeyView => {
    const onTrial = !env && !saved && trialKey() !== null;
    return {
      source: env ? "env" : saved ? "settings" : onTrial ? "trial" : null,
      via: env ? jevViaOf(env) : saved?.key ? jevViaOf(saved.key) : onTrial ? "relay" : null,
      hint: env ? env.slice(-4) : (saved?.hint ?? null),
      state: !env && !saved && !onTrial ? "off" : state === "invalid" || state === "no_credit" ? state : "ok",
      trial: trialHold(),
      trialOffered: Boolean(relayUrl) && !env && !trial,
      wallet: false,
    };
  };
  /** The view, with whether the wallet answers where nothing of the installation's is set. */
  const fullView = async (): Promise<JevKeyView> => {
    const view = snapshot();
    if (view.source !== null || !deps.wallet) return view;
    return { ...view, wallet: await deps.wallet.served("jev").catch(() => false) };
  };

  function report(s: JevState, retryAfterMs?: number, key?: string) {
    if (key !== undefined && key !== current()) return;
    const t = now();
    if (s === "ok") restart("ok");
    else if (s === "invalid" || s === "no_credit") {
      state = s;
      skipUntil = t + BAD_KEY_SKIP_MS;
    } else if (s === "rate_limited") skipUntil = t + (retryAfterMs ?? RATE_LIMIT_SKIP_MS);
    // One bad answer never turns Jev off for everyone: only a run of them.
    else if (s === "down" && ++downs >= DOWNS_TO_SKIP) skipUntil = t + DOWN_SKIP_MS;
  }

  // ── Doug Wallet, per workspace (docs/adr/doug-0135-doug-wallet.md §8.4) ──────────────────────────────────────
  const wallet = deps.wallet ?? null;
  /** Each workspace's last `ready` answer, and when an empty wallet skips it until. */
  const orgs = new Map<
    string,
    { ready: WalletReady | null; at: number; asking: Promise<WalletReady> | null; skip: number }
  >();
  /** The relay's outages and limits, as a key's: three outages in a row skip it a minute, for every workspace. */
  let relayDowns = 0;
  let relaySkipUntil = 0;
  const memoOf = (orgId: string) => {
    let memo = orgs.get(orgId);
    if (!memo) {
      memo = { ready: null, at: Number.NEGATIVE_INFINITY, asking: null, skip: 0 };
      orgs.set(orgId, memo);
    }
    return memo;
  };
  const walletReady = (orgId: string): Promise<WalletReady> => {
    const memo = memoOf(orgId);
    if (!wallet) return Promise.resolve("unserved");
    if (now() - memo.at < WALLET_READY_MS && memo.ready) return Promise.resolve(memo.ready);
    memo.asking ??= wallet
      .ready(orgId, "jev")
      .catch((): WalletReady => "unavailable")
      .then((ready) => {
        memo.ready = ready;
        memo.at = now();
        return ready;
      })
      .finally(() => {
        memo.asking = null;
      });
    return memo.asking;
  };
  const walletSkipped = (orgId: string) => now() < memoOf(orgId).skip || now() < relaySkipUntil;
  /** An empty wallet: that workspace waits a minute, never the others, never the installation's key. */
  const walletEmpty = (orgId: string) => {
    const memo = memoOf(orgId);
    memo.ready = "empty";
    memo.at = now();
    memo.skip = now() + WALLET_EMPTY_SKIP_MS;
    wallet?.forget(orgId);
  };
  const relayReport = (s: "ok" | "down" | "rate_limited", retryAfterMs?: number) => {
    if (s === "ok") relayDowns = 0;
    else if (s === "rate_limited") relaySkipUntil = now() + (retryAfterMs ?? RATE_LIMIT_SKIP_MS);
    else if (++relayDowns >= DOWNS_TO_SKIP) relaySkipUntil = now() + DOWN_SKIP_MS;
  };
  const isOwn = () => Boolean(envKey) || Boolean(!env && saved?.key);
  const directWallet = wallet?.mode === "direct" ? wallet : null;

  /** The installation's key or week: as before the wallet, `billedTo` the platform unless `wallet` says otherwise. */
  const keyWay = (apiKey: string, orgId: string, billedTo: JevWay["billedTo"]): JevWay => ({
    billedTo,
    call: (call) => callJev({ key: async () => apiKey, report, usable: () => true, relayUrl }, call),
    async paid(costNanoUsd) {
      if (billedTo !== "wallet" || !directWallet?.charges) return;
      await directWallet.charges
        .charge({ wallet: orgId, service: "jev", costNanoUsd, key: randomUUID() })
        .catch(() => {});
    },
  });

  /** A `relay` server's way: TypeSafe's request through TALOS's wallet relay, which calls and charges. */
  const relayWay = (orgId: string): JevWay | null => {
    const relay = wallet?.relay;
    if (!relay) return null;
    return {
      billedTo: "wallet",
      async call<T>(call: JevCall): Promise<T> {
        let res: Response;
        try {
          res = await relay.request("jev/systemone", {
            method: "POST",
            org: orgId,
            body: JSON.stringify(call.body),
            ...(call.headers ? { headers: call.headers } : {}),
            // One hop more than a direct call: the relay's own wait to Jev comes on top.
            timeoutMs: call.timeoutMs + RELAY_HOP_MS,
          });
        } catch (error) {
          // A deadline we set says the request was slow, not that the relay is down.
          if (!/TimeoutError|AbortError/.test(String(error))) relayReport("down");
          throw new Error("TALOS's wallet relay didn't answer");
        }
        if (res.ok) {
          relayReport("ok");
          return (await res.json()) as T;
        }
        await res.body?.cancel().catch(() => undefined);
        if (res.status === 402) walletEmpty(orgId);
        else if (res.status === 404) {
          // The relay doesn't serve Jev (any longer): asked again with the wallet's next answer.
          const memo = memoOf(orgId);
          memo.ready = "unserved";
          memo.at = now();
        } else if (res.status === 429) {
          const seconds = Number(res.headers.get("retry-after"));
          relayReport("rate_limited", seconds > 0 ? seconds * 1000 : undefined);
        } else if (res.status >= 500 || res.status === 401 || res.status === 403) relayReport("down");
        // A 400 is the request's own fault: it says nothing about the relay or the wallet.
        throw new Error(`TALOS's wallet relay answered ${res.status}`);
      },
      paid: async () => {},
    };
  };

  const forOrg = (orgId: string): JevOrgSource => ({
    usable() {
      if (current() !== null) return now() >= skipUntil;
      if (!wallet || walletSkipped(orgId)) return false;
      const memo = memoOf(orgId);
      if (now() - memo.at >= WALLET_READY_MS) walletReady(orgId).catch(() => {});
      return memo.ready === "ready";
    },
    async way() {
      await refresh();
      const own = current();
      if (own) {
        if (now() < skipUntil) return null;
        // A `direct` server past the workspace's platform cap: the wallet pays its Jev instead of turning it off.
        if (directWallet && deps.platformCap && (await deps.platformCap(orgId).catch(() => false))) {
          if (!walletSkipped(orgId) && (await walletReady(orgId)) === "ready") return keyWay(own, orgId, "wallet");
        }
        return keyWay(own, orgId, "platform");
      }
      if (!wallet || walletSkipped(orgId) || (await walletReady(orgId)) !== "ready") return null;
      return wallet.mode === "relay" ? relayWay(orgId) : null;
    },
  });

  return {
    ready: () => initial,
    async key() {
      await refresh();
      return now() < skipUntil ? null : current();
    },
    usable: () => current() !== null && now() >= skipUntil,
    report,
    relayUrl,
    own: isOwn,
    forOrg,
    async paysPastCap(orgId) {
      await refresh();
      if (current() === null) return true;
      return Boolean(directWallet) && !walletSkipped(orgId) && (await walletReady(orgId)) === "ready";
    },
    async view() {
      await refresh();
      return fullView();
    },
    async save(apiKey, userId, from) {
      if (env) throw envError();
      const key = apiKey.trim();
      if (!KEY_SHAPE.test(key)) throw invalidError(key);
      const checked = await checkJevKey(key, tsa);
      if (checked === "invalid") throw invalidError(key);
      const values = {
        ...(await sealSecret(deps.keyWrapper, key, AAD)),
        keyHint: key.slice(-4),
        updatedBy: userId,
        updatedAt: new Date(),
      };
      await deps.db.transaction(async (tx) => {
        await tx
          .insert(instanceSecrets)
          .values({ name: NAME, ...values })
          .onConflictDoUpdate({ target: instanceSecrets.name, set: values });
        await auditEveryOrg(tx, NAME, { type: "person", id: userId }, "jev.key_saved", {
          hint: values.keyHint,
          via: jevViaOf(key),
          ...(from ? { fromOrgId: from.orgId, fromCredentialId: from.credentialId } : {}),
        });
      });
      saved = { key, hint: values.keyHint, at: values.updatedAt.getTime() };
      readAt = now();
      restart("unchecked");
      if (checked === "ok" || checked === "no_credit") report(checked);
      return fullView();
    },
    async remove(userId) {
      if (env) throw envError();
      await deps.db.transaction((tx) => deleteJevKey(tx, { type: "person", id: userId }));
      saved = null;
      readAt = now();
      restart("off");
      return fullView();
    },
    async saveTrial(input, userId) {
      if (!relayUrl) throw new ConflictError("Jev's courtesy week is off on this server.", "jev_trial_off");
      const endsAt = new Date(input.endsAt);
      const values = {
        relayUrl,
        token: JSON.stringify(await sealSecret(deps.keyWrapper, input.token, TRIAL_AAD)),
        email: input.email,
        endsAt,
        updatedBy: userId,
        updatedAt: new Date(),
      };
      await deps.db.transaction(async (tx) => {
        await tx
          .insert(instanceJevTrial)
          .values({ id: 1, ...values })
          .onConflictDoUpdate({ target: instanceJevTrial.id, set: values });
        await auditEveryOrg(tx, NAME, { type: "person", id: userId }, "jev.trial_started", {
          endsAt: values.endsAt.toISOString(),
        });
      });
      trial = {
        key: `${JEV_RELAY_KEY_PREFIX}${input.token}`,
        email: input.email,
        endsAt: endsAt.getTime(),
        at: values.updatedAt.getTime(),
      };
      if (!saved && !env) restart("unchecked");
      return fullView();
    },
    async removeTrial(userId) {
      await deps.db.transaction(async (tx) => {
        const gone = await tx
          .delete(instanceJevTrial)
          .where(eq(instanceJevTrial.id, 1))
          .returning({ id: instanceJevTrial.id });
        if (gone.length) await auditEveryOrg(tx, NAME, { type: "person", id: userId }, "jev.trial_removed", {});
      });
      trial = null;
      if (!saved && !env) restart("off");
      return fullView();
    },
    async check() {
      await refresh();
      const key = current();
      if (key) {
        const checked = await checkJevKey(key, tsa);
        if (checked === "ok" || checked === "invalid" || checked === "no_credit") report(checked, undefined, key);
      }
      return fullView();
    },
  };
}
