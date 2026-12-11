import { createHash, randomUUID } from "node:crypto";
import { and, type Database, eq, gt, isNull, like, lte, or, schema, sql } from "@talos/db";
import { randomToken, safeEqual, sha256 } from "./crypto";
import { ConflictError, ValidationError } from "./errors";

const { jevRelayTrials, verifications } = schema;

/**
 * The Jev relay's side (docs/adr/doug-0105-jev-courtesy-relay.md), on TALOS's own site (`JEV_RELAY_SERVE`): a
 * TALOS account starts its one courtesy week of Jev for a self-hosted installation, which then calls Jev through
 * this server's own key until the week ends. The week is counted here, from the moment it starts, so an installation
 * that changes its copy of the code can't stretch it, and an account (or its address) never gets a second one.
 *
 * 1. The installation's owner is sent to TALOS's consent page (`/jev-cortesia`) with its callback, a state and an S256
 *    challenge. Signed in there, `grantJevTrial` starts the week (or finds it) and keeps a ticket two minutes.
 * 2. The installation trades the ticket server to server (`redeemJevTrialTicket`) with the verifier: one statement takes
 *    it, and the trial gets a new secret, so only the last installation that redeemed one calls with it.
 * 3. Every call carries `Authorization: Bearer <trialId>.<secret>` (`authenticateJevTrial`); Jev's request and answer
 *    pass through and are never stored or logged, only counted.
 */

/** How long the courtesy lasts, from the moment its account starts it. */
export const JEV_TRIAL_DAYS = 7;
const DAY_MS = 86_400_000;

/** The installation's callback, the only `return` accepted. */
export const JEV_TRIAL_CALLBACK_PATH = "/api/app/jev/trial/callback";

export const JEV_RELAY_LIMITS = {
  /** Calls per trial: a busy workspace routes a few messages a second at its peaks. */
  perMinute: { limit: 240, windowMs: 60_000 },
  perDay: { limit: 20_000, windowMs: DAY_MS },
  /** A request's body: a vision call carries a screenshot. */
  bodyBytes: 8 * 1024 * 1024,
  /** The longest a relayed call may take, whatever the installation asked. */
  timeoutMs: 30_000,
} as const;

const TICKET = "jev-relay:ticket:";
const TICKET_TTL_MS = 2 * 60_000;
/** `lastSeenAt` moves at most this often. */
const SEEN_EVERY_MS = 60_000;
/** A state, a verifier, a challenge or a ticket: 32 random bytes or their SHA-256, base64url. */
export const JEV_TRIAL_KEY = /^[A-Za-z0-9_-]{43}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Jev's model names (`jev-latest`, `jev-preview`, `jev-1.14`): nothing else is relayed. */
export const JEV_MODEL = /^jev-[a-z0-9][a-z0-9._-]{0,40}$/;

export type JevRelayTrial = typeof jevRelayTrials.$inferSelect;

/** An account's week as the consent page shows it. */
export interface JevTrialView {
  startedAt: string;
  endsAt: string;
  ended: boolean;
  /** The installation using it now, as its owner saw it here. */
  origin: string | null;
}

const s256 = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");
const hashed = (value: string) => createHash("sha256").update(value).digest("hex");

/**
 * The installation's origin when `value` is exactly its callback. Plain http is taken (a server on a home network
 * often has no certificate): the ticket alone is worth nothing without the verifier only that server holds.
 */
export function jevTrialReturnOrigin(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048 || value.includes("#")) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== JEV_TRIAL_CALLBACK_PATH) return null;
  return url.origin;
}

function viewOf(row: JevRelayTrial, now: Date): JevTrialView {
  return {
    startedAt: row.startedAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    ended: row.endsAt.getTime() <= now.getTime(),
    origin: row.origin,
  };
}

/** The account's week, by its id or its address: null when it never started one. */
async function trialRow(db: Database, userId: string, email: string) {
  const [row] = await db
    .select()
    .from(jevRelayTrials)
    .where(or(eq(jevRelayTrials.userId, userId), eq(jevRelayTrials.email, email.toLowerCase())))
    .limit(1);
  return row ?? null;
}

export async function jevTrialOf(
  db: Database,
  who: { userId: string; email: string },
  now = new Date(),
): Promise<JevTrialView | null> {
  const row = await trialRow(db, who.userId, who.email);
  return row ? viewOf(row, now) : null;
}

/**
 * Starts the account's week, or finds it, and keeps a ticket for the installation that asked. Refused for an address
 * nobody confirmed (`email_not_verified`), and once the week is over (`jev_trial_ended`): it never starts again.
 */
export async function grantJevTrial(
  db: Database,
  input: {
    userId: string;
    email: string;
    emailVerified: boolean;
    returnUrl: unknown;
    state: unknown;
    challenge: unknown;
  },
  now = new Date(),
): Promise<{ redirect: string; trial: JevTrialView }> {
  const origin = jevTrialReturnOrigin(input.returnUrl);
  if (!origin) throw new ValidationError(`return must be <server>${JEV_TRIAL_CALLBACK_PATH}`, "invalid_return");
  if (typeof input.state !== "string" || !JEV_TRIAL_KEY.test(input.state)) {
    throw new ValidationError("state is missing or malformed", "invalid_state");
  }
  if (typeof input.challenge !== "string" || !JEV_TRIAL_KEY.test(input.challenge)) {
    throw new ValidationError("code_challenge must be an S256 challenge", "invalid_challenge");
  }
  if (!input.emailVerified) {
    throw new ConflictError("Confirm your email address first.", "email_not_verified");
  }
  const email = input.email.toLowerCase();
  let row = await trialRow(db, input.userId, email);
  if (!row) {
    // Two tabs at once: the unique address keeps one, and the other reads it back.
    await db
      .insert(jevRelayTrials)
      .values({
        userId: input.userId,
        email,
        origin,
        startedAt: now,
        endsAt: new Date(now.getTime() + JEV_TRIAL_DAYS * DAY_MS),
      })
      .onConflictDoNothing();
    row = await trialRow(db, input.userId, email);
    if (!row) throw new Error("the Jev trial was not created");
  }
  if (row.endsAt.getTime() <= now.getTime()) {
    throw new ConflictError("This account's courtesy week of Jev is over.", "jev_trial_ended", {
      endsAt: row.endsAt.toISOString(),
    });
  }
  // A trial whose account was deleted and remade with the same address follows the new account.
  if (row.userId !== input.userId) {
    await db.update(jevRelayTrials).set({ userId: input.userId }).where(eq(jevRelayTrials.id, row.id));
  }
  await db
    .delete(verifications)
    .where(and(like(verifications.identifier, `${TICKET}%`), lte(verifications.expiresAt, now)));
  const ticket = randomToken(32);
  const value = { trialId: row.id, origin, challenge: input.challenge };
  await db.insert(verifications).values({
    id: randomUUID(),
    identifier: `${TICKET}${hashed(ticket)}`,
    value: JSON.stringify(value),
    expiresAt: new Date(now.getTime() + TICKET_TTL_MS),
  });
  const params = new URLSearchParams({ ticket, state: input.state });
  return { redirect: `${origin}${JEV_TRIAL_CALLBACK_PATH}?${params}`, trial: viewOf(row, now) };
}

/**
 * The installation trades its ticket for the trial's credentials: one statement takes the ticket only while it is
 * unexpired, for that origin and that verifier. The trial gets a new secret, so the installation before it (if any)
 * stops calling with it. Null: unknown, used, expired, not for this server, or the week ended meanwhile.
 */
export async function redeemJevTrialTicket(
  db: Database,
  input: { ticket: unknown; verifier: unknown; origin: unknown },
  now = new Date(),
): Promise<{ token: string; endsAt: string; email: string } | null> {
  const { ticket, verifier, origin } = input;
  if (typeof ticket !== "string" || !JEV_TRIAL_KEY.test(ticket)) return null;
  if (typeof verifier !== "string" || !JEV_TRIAL_KEY.test(verifier)) return null;
  if (typeof origin !== "string" || jevTrialReturnOrigin(`${origin}${JEV_TRIAL_CALLBACK_PATH}`) !== origin) return null;
  const [taken] = await db
    .delete(verifications)
    .where(
      and(
        eq(verifications.identifier, `${TICKET}${hashed(ticket)}`),
        gt(verifications.expiresAt, now),
        sql`(${verifications.value})::jsonb->>'origin' = ${origin}`,
        sql`(${verifications.value})::jsonb->>'challenge' = ${s256(verifier)}`,
      ),
    )
    .returning({ value: verifications.value });
  if (!taken) return null;
  let trialId: unknown;
  try {
    trialId = (JSON.parse(taken.value) as { trialId?: unknown }).trialId;
  } catch {
    return null;
  }
  if (typeof trialId !== "string") return null;
  const secret = randomToken(32);
  const [row] = await db
    .update(jevRelayTrials)
    .set({ secretHash: sha256(secret), origin })
    .where(and(eq(jevRelayTrials.id, trialId), gt(jevRelayTrials.endsAt, now), isNull(jevRelayTrials.blockedAt)))
    .returning();
  if (!row) return null;
  return { token: `${row.id}.${secret}`, endsAt: row.endsAt.toISOString(), email: row.email };
}

/**
 * Who is calling, from `Authorization: Bearer <trialId>.<secret>`. `ended`: the week is over (the installation stops
 * calling and its next step decides). `blocked`: cut off by the relay's operator.
 */
export async function authenticateJevTrial(
  db: Database,
  bearer: string | null | undefined,
  now = new Date(),
): Promise<JevRelayTrial | "unauthorized" | "blocked" | "ended"> {
  const token = (bearer ?? "").replace(/^Bearer\s+/i, "").trim();
  const dot = token.indexOf(".");
  if (dot <= 0) return "unauthorized";
  const id = token.slice(0, dot);
  const secret = token.slice(dot + 1);
  if (!UUID.test(id) || !secret || secret.length > 200) return "unauthorized";
  const [row] = await db.select().from(jevRelayTrials).where(eq(jevRelayTrials.id, id)).limit(1);
  // Hash either way, so a wrong id and a wrong secret take the same work.
  const hash = sha256(secret);
  if (!row?.secretHash || !safeEqual(hash, row.secretHash)) return "unauthorized";
  if (row.blockedAt) return "blocked";
  if (row.endsAt.getTime() <= now.getTime()) return "ended";
  return row;
}

/** One relayed call counted on its trial, and when it was last seen (at most once a minute). */
export async function countJevTrialCall(db: Database, trial: JevRelayTrial, now = new Date()) {
  const seen = !trial.lastSeenAt || now.getTime() - trial.lastSeenAt.getTime() >= SEEN_EVERY_MS;
  await db
    .update(jevRelayTrials)
    .set({ calls: sql`${jevRelayTrials.calls} + 1`, ...(seen ? { lastSeenAt: now } : {}) })
    .where(eq(jevRelayTrials.id, trial.id));
}

/**
 * Jev's request as the relay passes it on: TypeSafe's `systemone` body with a Jev model, nothing else. Its content is
 * never read past its shape.
 */
export function jevRelayRequest(input: unknown): { model: string } & Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new ValidationError("The body must be Jev's request", "invalid_request");
  }
  const body = input as Record<string, unknown>;
  if (typeof body.model !== "string" || !JEV_MODEL.test(body.model)) {
    throw new ValidationError("model must be one of Jev's", "invalid_request");
  }
  if (!body.questions || typeof body.questions !== "object" || Array.isArray(body.questions)) {
    throw new ValidationError("questions: Required", "invalid_request");
  }
  return body as { model: string } & Record<string, unknown>;
}
