import { createHash, randomBytes } from "node:crypto";
import { safeRedirect } from "@dougbot/client/lib/guards";
import type { Config } from "@dougbot/config";
import { aesGcmDecrypt, aesGcmEncrypt, deriveSecret } from "@dougbot/engine/crypto";
import { EARLY_ACCESS_TOKEN } from "@dougbot/engine/early-access";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, isAPIError } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { handleOAuthUserInfo } from "better-auth/oauth2";
import { z } from "zod";
import { isAppLink, issuePhoneCode, REFUSAL_CODE } from "./phone-browser-sign-in";
import { RELAY_CALLBACK_PATH } from "./routes/google-relay";

/**
 * "Continue with Google" on a server with no Google client of its own, through DougBot's site
 * (docs/adr/doug-0061-google-relay.md; the site's side is `routes/google-relay.ts`):
 *
 * 1. `GET /api/auth/google-relay/start?redirect=<app path>` makes a state and a PKCE verifier, keeps both sealed in a
 *    short-lived HttpOnly cookie on this browser, and sends the browser to the relay with the S256 challenge.
 * 2. `GET /api/auth/google-relay/callback?ticket&state` checks the state against that cookie, trades the ticket for
 *    who signed in (server to server, with the verifier), and goes on exactly as a Google sign-in with this server's
 *    own client would: the account with that confirmed address signs in, and a new one is made only where the
 *    sign-up rules let a Google sign-up in (the same database hook, so an invite-only server or one that waits for its
 *    owner's link refuses it with the same code on the sign-in page).
 *
 * Accounts are recorded as `google` with Google's subject, as Google's own sign-in records them, so a server that
 * later gets its own Google client keeps every one of them.
 */

export const RELAY_COOKIE = "dougbot_google_relay";
const RELAY_COOKIE_PATH = "/api/auth/google-relay";
/** As long as the relay keeps its side of the sign-in. */
const RELAY_STATE_MS = 10 * 60_000;
const REDEEM_TIMEOUT_MS = 10_000;
const SEAL_AAD = "google-relay-state";
const KEY = /^[A-Za-z0-9_-]{43}$/;

/**
 * The relay's origin when this server signs in with Google through it: no Google client of its own, the relay not
 * turned off, and an https `PUBLIC_URL` the relay can send the person back to. Null otherwise.
 */
export function googleRelayOrigin(config: Config): string | null {
  if (config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET) return null;
  if (config.GOOGLE_RELAY_URL === "off") return null;
  if (!config.PUBLIC_URL.startsWith("https://")) return null;
  const relay = new URL(config.GOOGLE_RELAY_URL).origin;
  return relay === new URL(config.PUBLIC_URL).origin ? null : relay;
}

interface RelayState {
  state: string;
  verifier: string;
  redirect: string;
  access: string | null;
  expiresAt: number;
  /**
   * A phone app's sign-in: its challenge, with `redirect` a link into the app. The callback then leaves no session in
   * the browser and goes back to the app with a one-time code (`issuePhoneCode`), as the phone's own provider
   * sign-ins do (phone-browser-sign-in.ts; addendum 2026-12-07 of docs/adr/doug-0061-google-relay.md).
   */
  challenge?: string | null;
}

const sealKey = (config: Config) => Buffer.from(deriveSecret(config.AGENTES_SECRET, "google-relay"), "hex");

function seal(config: Config, value: RelayState) {
  return aesGcmEncrypt(sealKey(config), Buffer.from(JSON.stringify(value)), SEAL_AAD);
}

function unseal(config: Config, sealed: string | null | undefined): RelayState | null {
  if (!sealed) return null;
  try {
    const value = JSON.parse(aesGcmDecrypt(sealKey(config), sealed, SEAL_AAD).toString("utf8")) as RelayState;
    return typeof value.state === "string" && typeof value.verifier === "string" ? value : null;
  } catch {
    return null;
  }
}

/** What the relay answers for a ticket. */
const Identity = z.object({
  sub: z.string().min(1).max(255),
  email: z.email().max(254),
  emailVerified: z.boolean(),
  name: z.string().max(200).catch(""),
  image: z.string().max(2048).nullish(),
});

export interface GoogleRelaySignInDeps {
  config: Config;
  /** Outbound HTTP to the relay (tests: a fake that answers as the relay). */
  http?: typeof fetch;
  /** Where a refusal lands: the sign-in page with `?error=`. */
  errorPage: (code: string) => string;
  /** Tells the sign-up hook this request's address and early-access token (auth.ts `noteRelaySignIn`). */
  note: (input: { email: string; access: string | null }) => void;
}

export function googleRelaySignIn(deps: GoogleRelaySignInDeps) {
  const { config } = deps;
  const http = deps.http ?? fetch;
  const secure = config.PUBLIC_URL.startsWith("https://");
  const cookie = { httpOnly: true, secure, sameSite: "lax" as const, path: RELAY_COOKIE_PATH };
  const ownOrigin = new URL(config.PUBLIC_URL).origin;

  return {
    id: "google-relay-sign-in",
    endpoints: {
      googleRelayStart: createAuthEndpoint(
        "/google-relay/start",
        {
          method: "GET",
          query: z.object({
            redirect: z.string().max(2048).optional(),
            access: z.string().max(100).optional(),
            challenge: z.string().max(100).optional(),
          }),
        },
        async (ctx) => {
          const relay = googleRelayOrigin(config);
          if (!relay) throw new APIError("NOT_FOUND", { message: "Google sign-in through the relay is off here" });
          const state = randomBytes(32).toString("base64url");
          const verifier = randomBytes(32).toString("base64url");
          const access = ctx.query.access && EARLY_ACCESS_TOKEN.test(ctx.query.access) ? ctx.query.access : null;
          // The phone app's: its challenge and a link back into it, both or neither.
          const challenge = ctx.query.challenge && KEY.test(ctx.query.challenge) ? ctx.query.challenge : null;
          const toApp = challenge !== null && isAppLink(ctx.context, ctx.query.redirect);
          const sealed = seal(config, {
            state,
            verifier,
            redirect: toApp ? (ctx.query.redirect as string) : (safeRedirect(ctx.query.redirect) ?? "/"),
            access,
            expiresAt: Date.now() + RELAY_STATE_MS,
            challenge: toApp ? challenge : null,
          });
          ctx.setCookie(RELAY_COOKIE, sealed, { ...cookie, maxAge: RELAY_STATE_MS / 1000 });
          const params = new URLSearchParams({
            return: `${ownOrigin}${RELAY_CALLBACK_PATH}`,
            state,
            code_challenge: createHash("sha256").update(verifier).digest("base64url"),
            code_challenge_method: "S256",
          });
          throw ctx.redirect(`${relay}/api/google-relay/start?${params}`);
        },
      ),
      googleRelayCallback: createAuthEndpoint(
        "/google-relay/callback",
        {
          method: "GET",
          query: z.object({
            ticket: z.string().max(100).optional(),
            state: z.string().max(200).optional(),
            error: z.string().max(100).optional(),
          }),
        },
        async (ctx) => {
          const refuse = (code: string): never => {
            throw ctx.redirect(deps.errorPage(code));
          };
          const relay = googleRelayOrigin(config);
          if (!relay) throw new APIError("NOT_FOUND", { message: "Google sign-in through the relay is off here" });
          const kept = unseal(config, ctx.getCookie(RELAY_COOKIE));
          // Single use: whatever happens next, this browser's sign-in is spent.
          ctx.setCookie(RELAY_COOKIE, "", { ...cookie, maxAge: 0 });
          if (!kept || kept.expiresAt <= Date.now() || !ctx.query.state || ctx.query.state !== kept.state) {
            return refuse("state_mismatch");
          }
          // A phone app's sign-in goes back to the app with a code for what it ended in, never a session here.
          const phone = kept.challenge && isAppLink(ctx.context, kept.redirect) ? kept.challenge : null;
          const toApp = async (challenge: string, record: { token: string } | { error: string }): Promise<never> => {
            const back = new URL(kept.redirect);
            back.searchParams.set("phone_code", await issuePhoneCode(ctx.context, { challenge, ...record }));
            throw ctx.redirect(back.toString());
          };
          /** A refusal where the sign-in started: the phone app (which says why) or the sign-in page. */
          const refuseThere = async (code: string): Promise<never> =>
            phone ? toApp(phone, { error: REFUSAL_CODE.test(code) ? code : "server_error" }) : refuse(code);
          if (ctx.query.error)
            return await refuseThere(/^[a-z_]{1,60}$/.test(ctx.query.error) ? ctx.query.error : "invalid_code");
          const ticket = ctx.query.ticket;
          if (!ticket || !KEY.test(ticket)) return await refuseThere("no_code");

          const res = await http(`${relay}/api/google-relay/redeem`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: ownOrigin },
            body: JSON.stringify({ ticket, code_verifier: kept.verifier, origin: ownOrigin }),
            signal: AbortSignal.timeout(REDEEM_TIMEOUT_MS),
          }).catch(() => null);
          if (!res) return await refuseThere("server_error");
          if (res.status >= 400 && res.status < 500) return await refuseThere("invalid_code");
          if (!res.ok) return await refuseThere("server_error");
          const parsed = Identity.safeParse(await res.json().catch(() => null));
          if (!parsed.success) return await refuseThere("unable_to_get_user_info");
          const who = parsed.data;
          // Never an address Google didn't confirm: it would let anyone take the account that holds it.
          if (who.emailVerified !== true) return await refuseThere("email_not_verified");

          deps.note({ email: who.email, access: kept.access });
          let result: Awaited<ReturnType<typeof handleOAuthUserInfo>>;
          try {
            result = await handleOAuthUserInfo(ctx, {
              userInfo: {
                id: who.sub,
                email: who.email,
                emailVerified: true,
                name: who.name,
                image: who.image ?? undefined,
              },
              account: { providerId: "google", accountId: who.sub },
              callbackURL: kept.redirect,
              disableSignUp: false,
              source: { method: "oauth", oauth: { providerId: "google" } },
            });
          } catch (error) {
            // The sign-up hook's refusals (`SIGNUP_CLOSED`, `OWNER_CLAIM_REQUIRED`, a blocked account) by their code,
            // as Better Auth's own callback sends them.
            if (isAPIError(error) && typeof error.body?.code === "string") return await refuseThere(error.body.code);
            throw error;
          }
          if (result.error || !result.data)
            return await refuseThere((result.error ?? "unable to create user").split(" ").join("_"));
          if (phone) return await toApp(phone, { token: result.data.session.token });
          await setSessionCookie(ctx, result.data);
          throw ctx.redirect(kept.redirect);
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
