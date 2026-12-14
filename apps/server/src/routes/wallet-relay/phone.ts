import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { and, asc, eq, gt, isNull, lt, or, schema, sql } from "@talos/db";
import {
  CALL_HOLD_SLACK_SECONDS,
  HOUSE_GPT_LIVE_NANO_USD_PER_MINUTE,
  issuePhoneRelayTicket,
  PHONE_BRIEF_MAX,
  PHONE_MIN_SECONDS,
  PHONE_PAID_MAX_SECONDS,
  PHONE_RECORDING_MAX_BYTES,
  phoneNumberOf,
  RECORDING_MIME_EXT,
  resolvePhoneRelayWsUrl,
} from "@talos/engine";
import type { Context } from "hono";
import {
  payable,
  relayError,
  requireOrg,
  type WalletRelayDeps,
  type WalletRelayEnv,
  walletRelayRouter,
  walletUnknown,
} from "./kit";

/**
 * DougBot's house phone line at the wallet relay (docs/adr/doug-0135-doug-wallet.md, addendum 2026-12-11), for an
 * installation without `PHONE_SERVICE_URL`: the relay places each call on its own calling service, sized by what the
 * workspace's wallet can pay and held against it until the call's charge is written, the same rules a call on this
 * server's own line has (docs/adr/doug-0035-phone-calls.md). The calling service reports to the relay at one-use
 * addresses (`phone-hooks`, `phone-verify-hooks`, mounted before the relay's bearer check: the address's secret is the
 * credential), and the installation reads what came of its calls with `GET phone/calls/:id/events`, so it needs no
 * public address of its own. The calling service's address and token never leave this server: its recordings are read
 * here, and a live take over goes through the relay's own audio socket (`phone/audio`, a ticket for one use).
 */
export interface WalletRelayPhoneDeps {
  /** The house calling service (`PHONE_SERVICE_URL`, `PHONE_SERVICE_SECRET`). */
  houseLine: { url: string; token: string };
  /** This server's public address (`PUBLIC_URL`), where the calling service reports. */
  publicUrl: string;
}

/** Verifications a minute and an hour per installation: each one is a call the house line places. */
export const WALLET_RELAY_PHONE_VERIFY_LIMIT = { limit: 10, windowMs: 60 * 60_000 };
/** Calls placed a minute per installation (each is also bounded by its wallet). */
export const WALLET_RELAY_PHONE_CALL_LIMIT = { limit: 20, windowMs: 60_000 };
/** The relay's audio socket for a live take over: `Authorization: Bearer <ticket>`, the ticket of `takeover`. */
export const WALLET_RELAY_PHONE_AUDIO_PATH = "/api/wallet-relay/v1/phone/audio";

const HOOKS = "/api/wallet-relay/v1";
const EVENTS_PAGE = 200;
/** What one call's events may hold: a long call's spoken lines, never without end. */
const EVENTS_MAX = 5000;
const EVENT_BYTES_MAX = 64 * 1024;
const LINES_MAX = 400;
const LINE_MAX = 2000;
/** What the relay keeps of an ended call or a verification, for the installation to read it. */
const KEEP_MS = 30 * 24 * 3600_000;
const LINE_CACHE_MS = 5 * 60_000;
const EVENT_TYPES = new Set(["answered", "line", "taken_over", "wrapping_up"]);

const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");
/** Whether `secret` is the one a row keeps the hash of, compared in constant time. */
function sameSecret(stored: string, secret: string) {
  const a = Buffer.from(stored, "hex");
  const b = createHash("sha256").update(secret).digest();
  return a.length === b.length && timingSafeEqual(a, b);
}
const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** A spoken line as the installation reads it (`who`, `text`, `at`), or null. */
function lineOf(raw: unknown) {
  const l = (raw ?? {}) as { who?: unknown; text?: unknown; at?: unknown };
  if (l.who !== "agent" && l.who !== "person" && l.who !== "owner") return null;
  const said = text(l.text, LINE_MAX);
  if (!said) return null;
  const at = text(l.at, 40);
  return { who: l.who, text: said, ...(at ? { at } : {}) };
}
const linesOf = (raw: unknown) =>
  (Array.isArray(raw) ? raw : [])
    .slice(-LINES_MAX)
    .map(lineOf)
    .filter((l): l is NonNullable<typeof l> => l !== null);

/** A live event from the calling service, reduced to what the installation reads; null for anything else. */
function eventOf(body: unknown) {
  const e = (body ?? {}) as { type?: unknown; answeredAt?: unknown; line?: unknown; lines?: unknown };
  if (typeof e.type !== "string" || !EVENT_TYPES.has(e.type)) return null;
  const answeredAt = text(e.answeredAt, 40);
  return {
    type: e.type,
    ...(answeredAt ? { answeredAt } : {}),
    ...(e.line !== undefined ? { line: lineOf(e.line) } : {}),
    ...(e.lines !== undefined ? { lines: linesOf(e.lines) } : {}),
  };
}

/** A recording's address at the calling service, as its report names it: a path on its own origin, never another. */
function recordingPathOf(recording: unknown, providerCallId: string | null) {
  if (!recording) return null;
  const path = (recording as { path?: unknown }).path;
  if (typeof path === "string") {
    const p = path.trim();
    return p.startsWith("/") && !p.startsWith("//") && p.length <= 500 ? p : null;
  }
  return providerCallId ? `/call/${encodeURIComponent(providerCallId)}/recording` : null;
}

function limited(c: Context<WalletRelayEnv>, resetAt: Date) {
  c.header("retry-after", String(Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000))));
  return relayError(c, 429, "rate_limited", "Too many requests. Try again later", { retryable: true });
}

/** The calling service's own words for a refusal, short: never its address or anything of its token. */
async function houseWords(res: Response | null) {
  const answer = (await res?.json().catch(() => null)) as { error?: unknown } | null;
  return typeof answer?.error === "string" ? answer.error.slice(0, 200) : "";
}

/** One call to the house calling service, with its token; null when it couldn't be reached. */
function house(deps: WalletRelayDeps, phone: WalletRelayPhoneDeps) {
  return (path: string, init: { method?: string; body?: unknown; timeoutMs: number }) =>
    (deps.fetch ?? fetch)(`${phone.houseLine.url}${path}`, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${phone.houseLine.token}`,
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(init.timeoutMs),
    }).catch(() => null);
}

const { walletRelayPhoneCalls: calls, walletRelayPhoneEvents: events, walletRelayPhoneVerifications: checks } = schema;

/** Appends one event to a call, numbered after the last under the call's row lock. False past `EVENTS_MAX`. */
async function appendEvent(
  deps: WalletRelayDeps,
  callId: string,
  kind: "event" | "report",
  payload: Record<string, unknown>,
) {
  return deps.db.transaction(async (tx) => {
    const [row] = await tx.select({ id: calls.id }).from(calls).where(eq(calls.id, callId)).for("update");
    if (!row) return false;
    const [last] = await tx
      .select({ seq: sql<number>`coalesce(max(${events.seq}), 0)::int` })
      .from(events)
      .where(eq(events.callId, callId));
    const seq = Number(last?.seq ?? 0) + 1;
    if (kind === "event" && seq > EVENTS_MAX) return false;
    await tx.insert(events).values({ id: randomUUID(), callId, seq, kind, payload });
    return true;
  });
}

/**
 * How long past what a call was sized for (`maxSeconds`) the relay waits for the calling service's report before the
 * call reads as over: a report lost on its way never leaves a call open at the relay or at the installation, whose
 * worker reads a bounded batch of open calls each pass.
 */
export const WALLET_RELAY_PHONE_ORPHAN_SECONDS = 1800;
/** A report claimed (`charged_at`) this long ago that never ended its call: its process died before writing it. */
const STUCK_CLAIM_MS = 10 * 60_000;
/** Stale calls closed in one prune. */
const STALE_BATCH = 200;

/** Whether an open call is past its size and the grace for its report. */
const staleCall = (call: { createdAt: Date; maxSeconds: number; endedAt: Date | null }, at = Date.now()) =>
  !call.endedAt && at > call.createdAt.getTime() + (call.maxSeconds + WALLET_RELAY_PHONE_ORPHAN_SECONDS) * 1000;

/**
 * Closes a call whose report never came: ended at the relay, its hold let go when nothing charged it, and a report
 * event for the installation (no credits: it was charged nothing). A report that still comes later is charged as any
 * other (`charged_at` stays empty) and read as a second report, which the installation ignores.
 */
async function closeStaleCall(deps: WalletRelayDeps, call: typeof calls.$inferSelect) {
  const status = call.status === "live" || call.status === "taken_over" ? "ended" : "failed";
  const [closed] = await deps.db
    .update(calls)
    .set({ status, endedAt: new Date() })
    .where(and(eq(calls.id, call.id), isNull(calls.endedAt)))
    .returning();
  if (!closed) return false;
  if (!closed.chargedAt) await deps.charges.release(closed.id).catch(() => undefined);
  await appendEvent(deps, closed.id, "report", { status, seconds: null, lines: [], recording: false, stale: true });
  return true;
}

/** Calls past their size and grace (`staleCall`), as one condition. */
const staleSql = (at: Date) =>
  and(
    isNull(calls.endedAt),
    sql`${calls.createdAt} + make_interval(secs => ${calls.maxSeconds} + ${WALLET_RELAY_PHONE_ORPHAN_SECONDS}) < ${at}`,
  );

/**
 * The relay's own clean-up of its phone line: claims a dead process left (`charged_at` with no end) let go so the
 * calling service's next report is charged, calls whose report never came closed (`closeStaleCall`), and ended calls
 * and verifications past `KEEP_MS` forgotten. Returns the calls closed.
 */
export async function pruneWalletRelayPhone(deps: WalletRelayDeps, at = new Date()) {
  await deps.db
    .update(calls)
    .set({ chargedAt: null })
    .where(and(isNull(calls.endedAt), lt(calls.chargedAt, new Date(at.getTime() - STUCK_CLAIM_MS))))
    .catch(() => undefined);
  let closed = 0;
  const stale = await deps.db.select().from(calls).where(staleSql(at)).limit(STALE_BATCH);
  for (const call of stale) if (await closeStaleCall(deps, call).catch(() => false)) closed++;
  const before = new Date(at.getTime() - KEEP_MS);
  await deps.db
    .delete(calls)
    .where(or(lt(calls.endedAt, before), and(isNull(calls.endedAt), lt(calls.createdAt, before))))
    .catch(() => undefined);
  await deps.db
    .delete(checks)
    .where(lt(checks.createdAt, before))
    .catch(() => undefined);
  return closed;
}

let prunedAt = 0;
/** `pruneWalletRelayPhone`, at most once an hour per process. */
async function prune(deps: WalletRelayDeps) {
  const at = Date.now();
  if (at - prunedAt < 3600_000) return;
  prunedAt = at;
  await pruneWalletRelayPhone(deps, new Date(at));
}

/**
 * The calling service's reports at their one-use addresses, mounted before the relay's bearer check (the address's
 * secret is the credential, compared in constant time with the hash its row keeps). Nothing of a report is logged.
 */
export function walletRelayPhoneHookRoutes(deps: WalletRelayDeps) {
  const app = walletRelayRouter();
  const phone = () => deps.services?.phone ?? null;

  const callFor = async (id: string, secret: string) => {
    if (!isUuid(id) || !secret || secret.length > 128) return null;
    const [row] = await deps.db.select().from(calls).where(eq(calls.id, id));
    return row && sameSecret(row.hookHash, secret) ? row : null;
  };
  const unknown = (c: Context<WalletRelayEnv>) => relayError(c, 404, "not_found", "Unknown call");
  const bodyOf = async (c: Context<WalletRelayEnv>) => {
    const raw = await c.req.text().catch(() => "");
    if (!raw || raw.length > 1024 * 1024) return null;
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  };

  app.post("/phone-hooks/:id/:secret/event", async (c) => {
    if (!phone()) return unknown(c);
    const call = await callFor(c.req.param("id"), c.req.param("secret"));
    if (!call) return unknown(c);
    if (call.endedAt) return c.json({ ok: true }, 200);
    const event = eventOf(await bodyOf(c));
    if (!event) return relayError(c, 400, "invalid_input", "Unknown event");
    if (JSON.stringify(event).length > EVENT_BYTES_MAX)
      return relayError(c, 413, "too_large", "The event is too large");
    await appendEvent(deps, call.id, "event", event);
    if (event.type !== "wrapping_up" && call.status === "calling")
      await deps.db
        .update(calls)
        .set({ status: event.type === "taken_over" ? "taken_over" : "live" })
        .where(and(eq(calls.id, call.id), eq(calls.status, "calling")));
    return c.json({ ok: true }, 200);
  });

  app.post("/phone-hooks/:id/:secret", async (c) => {
    if (!phone()) return unknown(c);
    const call = await callFor(c.req.param("id"), c.req.param("secret"));
    if (!call) return unknown(c);
    if (call.chargedAt) return c.json({ ok: true }, 200);
    const report = ((await bodyOf(c)) ?? {}) as {
      status?: unknown;
      seconds?: unknown;
      lines?: unknown;
      recording?: unknown;
    };
    const seconds =
      typeof report.seconds === "number" && Number.isFinite(report.seconds)
        ? Math.max(0, Math.min(Math.round(report.seconds), 24 * 3600))
        : null;
    // The report is taken once: whoever claims the charge settles it; a charge the wallet refused lets the claim go
    // and answers 503, so the calling service reports again.
    const [claimed] = await deps.db
      .update(calls)
      .set({ chargedAt: new Date() })
      .where(and(eq(calls.id, call.id), isNull(calls.chargedAt)))
      .returning();
    if (!claimed) return c.json({ ok: true }, 200);
    // Never past what the call was sized for (its limit is what its hold covers).
    const billed = seconds === null ? null : Math.min(seconds, claimed.maxSeconds + CALL_HOLD_SLACK_SECONDS);
    let credits: number | null = null;
    try {
      if (billed && billed > 0 && claimed.engine === "qwen") {
        const asked = Date.now();
        const charged = await deps.media.chargeCall(claimed.wallet, {
          idempotencyKey: `relay-phone:${claimed.id}`,
          engine: "qwen",
          seconds: billed,
        });
        credits = charged.credits;
        await deps.charges.takeHold(claimed.id, charged.credits).catch(() => undefined);
        deps.charges.noteBalance(claimed.wallet, charged.balance, { asked, includes: [claimed.id] });
      } else if (billed && billed > 0) {
        const costNanoUsd = Math.round((billed / 60) * HOUSE_GPT_LIVE_NANO_USD_PER_MINUTE);
        await deps.charges.charge({
          wallet: claimed.wallet,
          service: "gpt-live",
          costNanoUsd,
          key: `relay-phone:${claimed.id}`,
        });
        credits = Math.ceil(await deps.charges.creditsFor(costNanoUsd));
        await deps.charges.release(claimed.id).catch(() => undefined);
      } else {
        credits = 0;
        await deps.charges.release(claimed.id).catch(() => undefined);
      }
    } catch (error) {
      deps.log?.warn("wallet relay: phone call not charged", { callId: claimed.id, error: String(error) });
      await deps.db.update(calls).set({ chargedAt: null }).where(eq(calls.id, claimed.id));
      return relayError(c, 503, "phone_call_unavailable", "The call couldn't be charged yet. Report it again", {
        retryable: true,
      });
    }
    const lines = linesOf(report.lines);
    const recordingPath = recordingPathOf(report.recording, claimed.providerCallId);
    const status = report.status === "failed" ? "failed" : "ended";
    await deps.db
      .update(calls)
      .set({ status, billedSeconds: billed, credits, recordingPath, endedAt: new Date() })
      .where(eq(calls.id, claimed.id));
    await appendEvent(deps, claimed.id, "report", {
      status,
      seconds,
      lines,
      recording: Boolean(recordingPath),
      credits,
    });
    return c.json({ ok: true }, 200);
  });

  app.post("/phone-verify-hooks/:id/:secret", async (c) => {
    const id = c.req.param("id");
    const secret = c.req.param("secret");
    if (!phone() || !isUuid(id) || !secret || secret.length > 128) return unknown(c);
    const [row] = await deps.db.select().from(checks).where(eq(checks.id, id));
    if (!row || !sameSecret(row.hookHash, secret)) return unknown(c);
    if (row.status !== "pending") return c.json({ ok: true }, 200);
    const body = ((await bodyOf(c)) ?? {}) as { status?: unknown };
    await deps.db
      .update(checks)
      .set({
        status: body.status === "verified" ? "verified" : "failed",
        payload: { status: body.status === "verified" ? "verified" : "failed" },
      })
      .where(and(eq(checks.id, id), eq(checks.status, "pending")));
    return c.json({ ok: true }, 200);
  });

  return app;
}

/** What the calling service's `/line` said, a while, per address. */
const lineCache = new Map<string, { at: number; body: { from: string; engines: string[]; capabilities: string[] } }>();

/**
 * The house line for an installation's workspaces (`/api/wallet-relay/v1/phone/*`), behind the relay's bearer check
 * and `x-dougbot-org`: `GET line`, `POST calls`, a call's `events`, `end`, `takeover` and `recording`, and the person's
 * own number's verification (`POST caller-id/verify`, `GET caller-id/verify/:id`).
 */
export function walletRelayPhoneRoutes(deps: WalletRelayDeps) {
  const app = walletRelayRouter();
  app.use("/phone/*", requireOrg);
  const phone = () => deps.services?.phone ?? null;
  const off = (c: Context<WalletRelayEnv>) =>
    relayError(c, 404, "phone_call_unavailable", "This relay has no phone line");
  const failed = (c: Context<WalletRelayEnv>, words = "") =>
    relayError(
      c,
      502,
      "phone_call_failed",
      words ? `The calling service refused: ${words}` : "The calling service didn't answer",
      {
        ...(words ? { reason: words } : {}),
      },
    );

  /** The installation's call, of the workspace it names; null for anyone else's. */
  const ownCall = async (c: Context<WalletRelayEnv>) => {
    const id = c.req.param("id") ?? "";
    if (!isUuid(id)) return null;
    const [row] = await deps.db
      .select()
      .from(calls)
      .where(
        and(
          eq(calls.id, id),
          eq(calls.installationId, c.get("installation").id),
          eq(calls.remoteOrgId, c.get("orgId")),
        ),
      );
    return row ?? null;
  };

  app.get("/phone/line", async (c) => {
    const line = phone();
    if (!line) return off(c);
    const cached = lineCache.get(line.houseLine.url);
    if (cached && Date.now() - cached.at < LINE_CACHE_MS) return c.json(cached.body, 200);
    const res = await house(deps, line)("/line", { timeoutMs: 10_000 });
    const body = res?.ok
      ? ((await res.json().catch(() => null)) as { from?: unknown; engines?: unknown; capabilities?: unknown } | null)
      : null;
    if (!body)
      return relayError(c, 503, "phone_call_unavailable", "The calling service didn't answer", { retryable: true });
    const strings = (v: unknown) =>
      Array.isArray(v) ? v.filter((s): s is string => typeof s === "string").slice(0, 20) : [];
    const answer = {
      from: text(body.from, 20),
      engines: strings(body.engines),
      capabilities: strings(body.capabilities),
    };
    lineCache.set(line.houseLine.url, { at: Date.now(), body: answer });
    return c.json(answer, 200);
  });

  app.post("/phone/calls", async (c) => {
    const line = phone();
    if (!line) return off(c);
    const installation = c.get("installation");
    const taken = await deps.rateLimiter.consume(
      `wallet-relay:phone:call:${installation.id}`,
      WALLET_RELAY_PHONE_CALL_LIMIT,
    );
    if (!taken.allowed) return limited(c, taken.resetAt);
    const body = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const to = phoneNumberOf(text(body.to, 40));
    const about = text(body.about, PHONE_BRIEF_MAX + 1);
    const engine = body.engine === "qwen" ? "qwen" : body.engine === "gpt-live" ? "gpt-live" : null;
    const agent = (body.agent ?? {}) as { name?: unknown; role?: unknown };
    if (!to || !about || about.length > PHONE_BRIEF_MAX || !engine)
      return relayError(c, 400, "invalid_input", "A call needs `to` (E.164), `about` and `engine`");
    const name = text(body.name, 120);
    const asked = typeof body.from === "string" ? phoneNumberOf(body.from) : null;
    // A person's own number shows only once it was verified through this relay, by this installation's same workspace.
    let from: string | null = null;
    if (asked) {
      const [verified] = await deps.db
        .select({ id: checks.id })
        .from(checks)
        .where(
          and(
            eq(checks.installationId, installation.id),
            eq(checks.remoteOrgId, c.get("orgId")),
            eq(checks.number, asked),
            eq(checks.status, "verified"),
          ),
        )
        .limit(1);
      from = verified ? asked : null;
    }

    // A minute of the house voice at its own price; GPT-Live on the house's key at the wallet's usage price.
    let perMinute = 0;
    try {
      perMinute =
        engine === "qwen"
          ? ((await deps.media.catalog()).calls?.qwen?.creditsPerMinute ?? 0)
          : Math.ceil(await deps.charges.creditsFor(HOUSE_GPT_LIVE_NANO_USD_PER_MINUTE));
    } catch {
      perMinute = 0;
    }
    if (!(perMinute > 0))
      return relayError(c, 503, "phone_call_unavailable", "The call's price couldn't be read", { retryable: true });

    // Sized and held as a call on this server's own line is (docs/adr/doug-0135-doug-wallet.md §6), its row written
    // with its hold under the wallet's lock.
    const id = randomUUID();
    const secret = randomBytes(24).toString("hex");
    const wallet = c.get("wallet");
    const reserved = await deps.charges.reserve(wallet, async (available, tx) => {
      const seconds = Math.min(PHONE_PAID_MAX_SECONDS, Math.floor((available / perMinute) * 60));
      if (seconds < PHONE_MIN_SECONDS) return { seconds, available };
      const heldCredits = Math.ceil((seconds * perMinute) / 60);
      await tx.insert(schema.walletRelayHolds).values({
        id,
        wallet,
        credits: heldCredits,
        expiresAt: new Date(Date.now() + (seconds + CALL_HOLD_SLACK_SECONDS) * 1000),
      });
      await tx.insert(calls).values({
        id,
        installationId: installation.id,
        remoteOrgId: c.get("orgId"),
        wallet,
        engine,
        hookHash: hashOf(secret),
        maxSeconds: seconds,
        heldCredits,
      });
      return { seconds, available };
    });
    if (!reserved) return walletUnknown(c);
    if (reserved.seconds < PHONE_MIN_SECONDS)
      return relayError(c, 402, "no_credit", "The workspace's Doug Wallet has no credits for a call", {
        balance: Math.max(0, Math.floor(reserved.available)),
        perMinute,
      });
    void prune(deps);

    const hook = `${line.publicUrl.replace(/\/+$/, "")}${HOOKS}/phone-hooks/${id}/${secret}`;
    const res = await house(deps, line)("/call", {
      method: "POST",
      body: {
        to,
        ...(from ? { from } : {}),
        about,
        ...(name ? { name } : {}),
        agent: { name: text(agent.name, 120), role: text(agent.role, 200) },
        engine,
        maxSeconds: reserved.seconds,
        events: `${hook}/event`,
        report: hook,
      },
      timeoutMs: 20_000,
    });
    const answer = res?.ok ? ((await res.json().catch(() => null)) as { sid?: unknown; from?: unknown } | null) : null;
    if (!res?.ok || typeof answer?.sid !== "string") {
      const words = await houseWords(res);
      await deps.charges.release(id).catch(() => undefined);
      await deps.db
        .update(calls)
        .set({ status: "failed", endedAt: new Date(), chargedAt: new Date(), credits: 0 })
        .where(eq(calls.id, id));
      return failed(c, words);
    }
    await deps.db
      .update(calls)
      .set({ providerCallId: answer.sid.slice(0, 80) })
      .where(eq(calls.id, id));
    const shown = text(answer.from, 20) || from;
    return c.json({ sid: id, ...(shown ? { from: shown } : {}), maxSeconds: reserved.seconds }, 201);
  });

  app.get("/phone/calls/:id/events", async (c) => {
    if (!phone()) return off(c);
    const call = await ownCall(c);
    if (!call) return relayError(c, 404, "not_found", "Unknown call");
    // A call past its size and the grace for its report is over: closed here, so it ends at the installation too.
    let ended = Boolean(call.endedAt);
    if (!ended && staleCall(call)) {
      await closeStaleCall(deps, call);
      ended = true;
    }
    const after = Math.max(0, Math.floor(Number(c.req.query("after") ?? "0")) || 0);
    const rows = await deps.db
      .select({ seq: events.seq, kind: events.kind, payload: events.payload })
      .from(events)
      .where(and(eq(events.callId, call.id), gt(events.seq, after)))
      .orderBy(asc(events.seq))
      .limit(EVENTS_PAGE);
    return c.json({ events: rows, ended }, 200);
  });

  app.post("/phone/calls/:id/end", async (c) => {
    const line = phone();
    if (!line) return off(c);
    const call = await ownCall(c);
    if (!call) return relayError(c, 404, "not_found", "Unknown call");
    if (call.endedAt || !call.providerCallId) return c.json({ ended: true }, 200);
    const res = await house(deps, line)(`/call/${encodeURIComponent(call.providerCallId)}/end`, {
      method: "POST",
      timeoutMs: 10_000,
    });
    if (!res?.ok) return failed(c, await houseWords(res));
    const answer = (await res.json().catch(() => null)) as { ended?: unknown } | null;
    return c.json({ ended: answer?.ended === true }, 200);
  });

  app.post("/phone/calls/:id/takeover", async (c) => {
    const line = phone();
    if (!line) return off(c);
    const call = await ownCall(c);
    if (!call) return relayError(c, 404, "not_found", "Unknown call");
    if (call.endedAt || !call.providerCallId) return relayError(c, 409, "call_ended", "This call has already ended");
    const body = ((await c.req.json().catch(() => null)) ?? {}) as {
      mode?: unknown;
      sampleRate?: unknown;
      to?: unknown;
    };
    const sampleRate =
      typeof body.sampleRate === "number" && body.sampleRate >= 8000 && body.sampleRate <= 48000
        ? Math.round(body.sampleRate)
        : 24000;
    const bridgeTo = body.mode === "phone" ? phoneNumberOf(text(body.to, 40)) : null;
    if (body.mode === "phone" && !bridgeTo)
      return relayError(c, 400, "invalid_input", "`to` must be a number in E.164");
    const res = await house(deps, line)(`/call/${encodeURIComponent(call.providerCallId)}/takeover`, {
      method: "POST",
      body: bridgeTo ? { mode: "phone", to: bridgeTo } : { mode: "relay", sampleRate },
      timeoutMs: 15_000,
    });
    if (!res?.ok) return failed(c, await houseWords(res));
    const answer = (await res.json().catch(() => null)) as {
      wsUrl?: unknown;
      sampleRate?: unknown;
      token?: unknown;
    } | null;
    if (bridgeTo) return c.json({ ok: true }, 200);
    // The calling service's audio socket stays here: the installation gets the relay's own, for one use.
    const upstreamUrl =
      typeof answer?.wsUrl === "string" ? resolvePhoneRelayWsUrl(line.houseLine.url, answer.wsUrl) : null;
    if (!upstreamUrl) return failed(c);
    const rate =
      typeof answer?.sampleRate === "number" && answer.sampleRate >= 8000 && answer.sampleRate <= 48000
        ? Math.round(answer.sampleRate)
        : sampleRate;
    const ticket = issuePhoneRelayTicket({
      callId: call.id,
      orgId: call.remoteOrgId,
      userId: call.installationId,
      upstreamUrl,
      upstreamToken:
        typeof answer?.token === "string" && answer.token.trim() ? answer.token.trim() : line.houseLine.token,
      sampleRate: rate,
    });
    return c.json({ wsUrl: WALLET_RELAY_PHONE_AUDIO_PATH, token: ticket.ticket, sampleRate: rate }, 200);
  });

  app.get("/phone/calls/:id/recording", async (c) => {
    const line = phone();
    if (!line) return off(c);
    const call = await ownCall(c);
    if (!call?.recordingPath) return relayError(c, 404, "not_found", "No recording for this call");
    const origin = new URL(line.houseLine.url).origin;
    const target = new URL(call.recordingPath, origin);
    if (target.origin !== origin) return relayError(c, 404, "not_found", "No recording for this call");
    const res = await (deps.fetch ?? fetch)(target.toString(), {
      headers: { Authorization: `Bearer ${line.houseLine.token}` },
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    }).catch(() => null);
    if (!res?.ok) return failed(c);
    const declared = Number(res.headers.get("content-length") ?? "0");
    const type = (res.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
    if (!RECORDING_MIME_EXT[type] || (Number.isFinite(declared) && declared > PHONE_RECORDING_MAX_BYTES)) {
      await res.body?.cancel().catch(() => undefined);
      return relayError(c, 404, "not_found", "No recording for this call");
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > PHONE_RECORDING_MAX_BYTES)
      return relayError(c, 404, "not_found", "No recording for this call");
    return new Response(bytes, { status: 200, headers: { "content-type": type, "cache-control": "no-store" } });
  });

  app.post("/phone/caller-id/verify", async (c) => {
    const line = phone();
    if (!line) return off(c);
    const installation = c.get("installation");
    const taken = await deps.rateLimiter.consume(
      `wallet-relay:phone:verify:${installation.id}`,
      WALLET_RELAY_PHONE_VERIFY_LIMIT,
    );
    if (!taken.allowed) return limited(c, taken.resetAt);
    // Verifying a number serves calls paid in credits: a wallet with none has nothing to verify it for.
    const unpaid = await payable(c);
    if (unpaid) return unpaid;
    const body = ((await c.req.json().catch(() => null)) ?? {}) as { number?: unknown };
    const number = phoneNumberOf(text(body.number, 40));
    if (!number) return relayError(c, 400, "invalid_input", "`number` must be in E.164");
    const id = randomUUID();
    const secret = randomBytes(24).toString("hex");
    await deps.db.insert(checks).values({
      id,
      installationId: installation.id,
      remoteOrgId: c.get("orgId"),
      number,
      hookHash: hashOf(secret),
    });
    void prune(deps);
    const res = await house(deps, line)("/caller-id/verify", {
      method: "POST",
      body: { number, report: `${line.publicUrl.replace(/\/+$/, "")}${HOOKS}/phone-verify-hooks/${id}/${secret}` },
      timeoutMs: 15_000,
    });
    const answer = res?.ok
      ? ((await res.json().catch(() => null)) as { code?: unknown; expiresInSeconds?: unknown } | null)
      : null;
    const code = text(answer?.code, 16);
    if (!code) {
      const words = await houseWords(res);
      await deps.db.update(checks).set({ status: "failed" }).where(eq(checks.id, id));
      return failed(c, words);
    }
    const expiresInSeconds =
      typeof answer?.expiresInSeconds === "number" && Number.isFinite(answer.expiresInSeconds)
        ? Math.max(60, Math.min(Math.round(answer.expiresInSeconds), 3600))
        : 600;
    return c.json({ id, code, expiresInSeconds }, 201);
  });

  app.get("/phone/caller-id/verify/:id", async (c) => {
    if (!phone()) return off(c);
    const id = c.req.param("id");
    if (!isUuid(id)) return relayError(c, 404, "not_found", "Unknown verification");
    const [row] = await deps.db
      .select({ status: checks.status, number: checks.number })
      .from(checks)
      .where(
        and(
          eq(checks.id, id),
          eq(checks.installationId, c.get("installation").id),
          eq(checks.remoteOrgId, c.get("orgId")),
        ),
      );
    if (!row) return relayError(c, 404, "not_found", "Unknown verification");
    return c.json({ status: row.status, number: row.number }, 200);
  });

  return app;
}
