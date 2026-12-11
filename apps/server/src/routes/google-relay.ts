import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { RateLimiter } from "@talos/adapters";
import { and, type Database, eq, gt, like, lte, type SQL, schema, sql } from "@talos/db";
import { google, verifyGoogleIdToken } from "better-auth/social-providers";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requestLimitIp } from "../http/client-ip";
import { apiError } from "../http/errors";

/**
 * The Google sign-in relay (docs/adr/doug-0061-google-relay.md), mounted at `/api/google-relay` only on TALOS's own
 * site (`GOOGLE_RELAY_SERVE` with `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`). Other servers send a person here to
 * sign in with Google; this server talks to Google with its own client, then hands the asking server, and only it,
 * a one-time ticket it trades server to server for who signed in:
 *
 * 1. `GET start?return&state&code_challenge`: `return` is the asking server's fixed callback; a pending sign-in is
 *    kept 10 minutes and the browser goes to Google with this server's own state, nonce and PKCE.
 * 2. `GET callback?code&state`: Google's answer is traded and its ID token checked (signature, audience, issuer,
 *    expiry, nonce, a confirmed address); a ticket is kept 2 minutes, hashed, and the browser goes back to `return`.
 * 3. `POST redeem {ticket, code_verifier, origin}`: one statement takes the ticket only when it is unexpired, for that
 *    origin, and the verifier is the one whose S256 the asking server sent at the start; it answers who signed in.
 *
 * Both kinds of row live in Better Auth's short-lived `verifications` table and are deleted when used or expired.
 * Nothing here logs an address, a ticket or a token.
 */

/** The asking server's callback, the only `return` accepted (`apps/server/src/google-relay-sign-in.ts`). */
export const RELAY_CALLBACK_PATH = "/api/auth/google-relay/callback";
/** This server's own address Google returns to, under `PUBLIC_URL`. */
export const BROKER_CALLBACK_PATH = "/api/google-relay/callback";
const PENDING_TTL_MS = 10 * 60_000;
const TICKET_TTL_MS = 2 * 60_000;
const PENDING = "google-relay:pending:";
const TICKET = "google-relay:ticket:";
/** Per address: a sign-in starts once per click, and a ticket is traded once. */
const START_PER_IP = { limit: 30, windowMs: 60_000 };
const REDEEM_PER_IP = { limit: 30, windowMs: 60_000 };
/** The asking server's state: opaque, of a sane size. */
const STATE = /^[A-Za-z0-9_-]{16,128}$/;
/** An S256 challenge, a verifier or a ticket: 32 random bytes or their SHA-256, base64url. */
const KEY = /^[A-Za-z0-9_-]{43}$/;
const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

export const s256 = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");
const hashed = (value: string) => createHash("sha256").update(value).digest("hex");
const random = () => randomBytes(32).toString("base64url");

/** What Google's ID token says, as read after its signature was checked. */
export interface GoogleClaims {
  iss?: unknown;
  aud?: unknown;
  exp?: unknown;
  sub?: unknown;
  email?: unknown;
  email_verified?: unknown;
  name?: unknown;
  picture?: unknown;
  nonce?: unknown;
}

/** Google, as the relay uses it: swapped in tests for a fake that never reaches the network. */
export interface GoogleSignIn {
  authorizationUrl(input: { state: string; codeVerifier: string; nonce: string; redirectURI: string }): Promise<URL>;
  /** The code traded and the ID token's signature checked against Google's keys; null when either fails. */
  claims(input: {
    code: string;
    codeVerifier: string;
    nonce: string;
    redirectURI: string;
  }): Promise<GoogleClaims | null>;
}

/** Google through Better Auth's own provider: its authorization URL, code exchange and ID token check. */
export function betterAuthGoogle(clientId: string, clientSecret: string): GoogleSignIn {
  const provider = google({ clientId, clientSecret, prompt: "select_account" });
  return {
    authorizationUrl: ({ state, codeVerifier, nonce, redirectURI }) =>
      provider.createAuthorizationURL({ state, codeVerifier, redirectURI, additionalParams: { nonce } }),
    async claims({ code, codeVerifier, nonce, redirectURI }) {
      const tokens = await provider.validateAuthorizationCode({ code, codeVerifier, redirectURI }).catch(() => null);
      if (!tokens?.idToken) return null;
      return (await verifyGoogleIdToken({ token: tokens.idToken, audience: clientId, nonce })) as GoogleClaims | null;
    },
  };
}

export interface GoogleRelayDeps {
  db: Database;
  /** This server's `PUBLIC_URL`. */
  publicUrl: string;
  clientId: string;
  google: GoogleSignIn;
  rateLimiter: RateLimiter;
  trustedProxies?: readonly string[];
  now?: () => number;
}

/** The asking server's origin when `value` is exactly its callback over https; null otherwise. */
export function relayReturnOrigin(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2048 || value.includes("#")) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== RELAY_CALLBACK_PATH) return null;
  return url.origin;
}

interface Pending {
  origin: string;
  state: string;
  challenge: string;
  verifier: string;
  nonce: string;
}

interface Ticket {
  origin: string;
  challenge: string;
  sub: string;
  email: string;
  name: string;
  picture: string | null;
}

export function googleRelayRoutes(deps: GoogleRelayDeps) {
  const { db, rateLimiter, trustedProxies } = deps;
  const now = deps.now ?? Date.now;
  const redirectURI = `${new URL(deps.publicUrl).origin}${BROKER_CALLBACK_PATH}`;
  const app = new Hono();
  app.use("*", bodyLimit({ maxSize: 4096, onError: (c) => apiError(c, 413, "too_large", "The request is too large") }));

  const limitedBy = async (c: Context, kind: string, rule: { limit: number; windowMs: number }) => {
    const ip = requestLimitIp(c.req.raw.headers, trustedProxies);
    const taken = await rateLimiter.consume(`google-relay:${kind}:${ip}`, rule);
    if (taken.allowed) return null;
    c.header("retry-after", String(Math.max(1, Math.ceil((taken.resetAt.getTime() - now()) / 1000))));
    return apiError(c, 429, "rate_limited", "Too many requests. Try again later", { retryable: true });
  };

  /** Takes a row once: deleted and returned only while unexpired and `where` holds. */
  const take = async (identifier: string, where?: SQL) => {
    const [row] = await db
      .delete(schema.verifications)
      .where(
        and(
          eq(schema.verifications.identifier, identifier),
          gt(schema.verifications.expiresAt, new Date(now())),
          ...(where ? [where] : []),
        ),
      )
      .returning({ value: schema.verifications.value });
    return row?.value ?? null;
  };

  const keep = (identifier: string, value: object, ttlMs: number) =>
    db.insert(schema.verifications).values({
      id: randomUUID(),
      identifier,
      value: JSON.stringify(value),
      expiresAt: new Date(now() + ttlMs),
    });

  /** Rows of the relay past their minutes, gone whether or not anyone came back for them. */
  const sweep = () =>
    db
      .delete(schema.verifications)
      .where(
        and(
          like(schema.verifications.identifier, "google-relay:%"),
          lte(schema.verifications.expiresAt, new Date(now())),
        ),
      );

  const back = (c: Context, origin: string, params: Record<string, string>) =>
    c.redirect(`${origin}${RELAY_CALLBACK_PATH}?${new URLSearchParams(params)}`, 302);

  app.get("/start", async (c) => {
    const refused = await limitedBy(c, "start", START_PER_IP);
    if (refused) return refused;
    const origin = relayReturnOrigin(c.req.query("return"));
    const state = c.req.query("state") ?? "";
    const challenge = c.req.query("code_challenge") ?? "";
    const method = c.req.query("code_challenge_method") ?? "S256";
    if (!origin) return apiError(c, 400, "invalid_return", `return must be https://<server>${RELAY_CALLBACK_PATH}`);
    if (!STATE.test(state)) return apiError(c, 400, "invalid_state", "state is missing or malformed");
    if (!KEY.test(challenge) || method !== "S256") {
      return apiError(c, 400, "invalid_challenge", "code_challenge must be an S256 challenge");
    }
    await sweep();
    const relayState = random();
    const pending: Pending = { origin, state, challenge, verifier: random(), nonce: random() };
    await keep(`${PENDING}${hashed(relayState)}`, pending, PENDING_TTL_MS);
    const url = await deps.google.authorizationUrl({
      state: relayState,
      codeVerifier: pending.verifier,
      nonce: pending.nonce,
      redirectURI,
    });
    return c.redirect(url.toString(), 302);
  });

  app.get("/callback", async (c) => {
    const relayState = c.req.query("state") ?? "";
    const value = KEY.test(relayState) ? await take(`${PENDING}${hashed(relayState)}`) : null;
    const pending = parse<Pending>(value);
    // No way back to a server this request doesn't name: the person starts over from it.
    if (!pending) return c.text("This sign-in expired. Go back to the server you came from and start again.", 400);
    const fail = (error: string) => back(c, pending.origin, { error, state: pending.state });
    const error = c.req.query("error");
    if (error) return fail(error === "access_denied" ? "access_denied" : "invalid_code");
    const code = c.req.query("code");
    if (!code) return fail("no_code");
    const claims = await deps.google
      .claims({ code, codeVerifier: pending.verifier, nonce: pending.nonce, redirectURI })
      .catch(() => null);
    if (!claims) return fail("invalid_code");
    const identity = checkedClaims(claims, deps.clientId, pending.nonce, now());
    if (identity === "unverified") return fail("email_not_verified");
    if (!identity) return fail("unable_to_get_user_info");
    const ticket = random();
    const kept: Ticket = { origin: pending.origin, challenge: pending.challenge, ...identity };
    await keep(`${TICKET}${hashed(ticket)}`, kept, TICKET_TTL_MS);
    return back(c, pending.origin, { ticket, state: pending.state });
  });

  app.post("/redeem", async (c) => {
    const refused = await limitedBy(c, "redeem", REDEEM_PER_IP);
    if (refused) return refused;
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const ticket = typeof body?.ticket === "string" ? body.ticket : "";
    const verifier = typeof body?.code_verifier === "string" ? body.code_verifier : "";
    const named = typeof body?.origin === "string" ? body.origin : c.req.header("origin");
    const origin = named ? relayReturnOrigin(`${named}${RELAY_CALLBACK_PATH}`) : null;
    if (!KEY.test(ticket) || !KEY.test(verifier) || !origin || origin !== named) {
      return apiError(c, 400, "invalid_ticket", "This ticket is unknown, used, expired or not for this server");
    }
    // One statement: unused, unexpired, for this origin and this verifier, and gone once read.
    const value = await take(
      `${TICKET}${hashed(ticket)}`,
      sql`(${schema.verifications.value})::jsonb->>'origin' = ${origin} and (${schema.verifications.value})::jsonb->>'challenge' = ${s256(verifier)}`,
    );
    const kept = parse<Ticket>(value);
    if (!kept)
      return apiError(c, 400, "invalid_ticket", "This ticket is unknown, used, expired or not for this server");
    return c.json({ sub: kept.sub, email: kept.email, emailVerified: true, name: kept.name, image: kept.picture });
  });

  return app;
}

/** Who signed in, when the token is Google's, for this client, unexpired, for this sign-in and its address confirmed. */
export function checkedClaims(
  claims: GoogleClaims,
  clientId: string,
  nonce: string,
  nowMs: number,
): Omit<Ticket, "origin" | "challenge"> | "unverified" | null {
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audience.includes(clientId)) return null;
  if (typeof claims.iss !== "string" || !GOOGLE_ISSUERS.includes(claims.iss)) return null;
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= nowMs) return null;
  if (claims.nonce !== nonce) return null;
  if (typeof claims.sub !== "string" || !claims.sub || typeof claims.email !== "string" || !claims.email) return null;
  if (claims.email_verified !== true) return "unverified";
  return {
    sub: claims.sub,
    email: claims.email.toLowerCase(),
    name: typeof claims.name === "string" ? claims.name : "",
    picture: typeof claims.picture === "string" ? claims.picture : null,
  };
}

function parse<T>(value: string | null): T | null {
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}
