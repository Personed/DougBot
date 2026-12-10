import type { RateLimiter } from "@dougbot/adapters";
import type { Database } from "@dougbot/db";
import { ValidationError } from "@dougbot/engine/errors";
import { callJev, type JevKey, JevOffError } from "@dougbot/engine/jev-key";
import {
  authenticateJevTrial,
  countJevTrialCall,
  JEV_RELAY_LIMITS,
  type JevRelayTrial,
  jevRelayRequest,
  redeemJevTrialTicket,
} from "@dougbot/engine/jev-relay";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requestLimitIp } from "../http/client-ip";
import { apiError } from "../http/errors";
import type { Logger } from "../logger";

/** Tickets traded per address a minute: an installation trades one per click. */
const REDEEM_PER_IP = { limit: 30, windowMs: 60_000 };
/** TypeSafe's own header for images Jev looks at: the only one passed on. */
const PASSED_HEADERS = ["typesafe-danger-zone-images"];

export interface JevRelayDeps {
  db: Database;
  /** This server's own Jev key, which every relayed call is made and paid with. */
  jevKey: JevKey;
  rateLimiter: RateLimiter;
  trustedProxies?: readonly string[];
  /** Tests: TypeSafe answered by a fake. */
  fetch?: typeof fetch;
  log?: Logger;
}

type Vars = { Variables: { trial: JevRelayTrial } };

/**
 * The Jev relay's API (docs/adr/doug-0105-jev-courtesy-relay.md), mounted at `/api/jev-relay/v1` only on DougBot's own
 * site (`JEV_RELAY_SERVE` with a Jev key of its own). Server to server, JSON only, no session or CSRF:
 *
 * - `POST redeem {ticket, code_verifier, origin}`: an installation trades the ticket its owner's consent gave for the
 *   week's credentials (`<trialId>.<secret>`) and its end.
 * - `POST systemone`: Jev's request, as TypeSafe takes it, with `Authorization: Bearer <trialId>.<secret>`; the answer
 *   comes back as TypeSafe gave it. 402 `jev_trial_ended` once the week is over, 403 `blocked`, 429 past a limit.
 *
 * Jev's requests and answers are never stored or logged here: only a count per trial.
 */
export function jevRelayRoutes(deps: JevRelayDeps) {
  const app = new Hono<Vars>();
  const { db, rateLimiter, trustedProxies, log } = deps;

  app.use(
    "*",
    bodyLimit({
      maxSize: JEV_RELAY_LIMITS.bodyBytes,
      onError: (c) =>
        apiError(c, 413, "too_large", `The request is too large (max ${JEV_RELAY_LIMITS.bodyBytes} bytes)`),
    }),
  );

  app.post("/redeem", async (c) => {
    const ip = requestLimitIp(c.req.raw.headers, trustedProxies);
    const taken = await rateLimiter.consume(`jev-relay:redeem:${ip}`, REDEEM_PER_IP);
    if (!taken.allowed) return limited(c, taken.resetAt);
    const body = await readJson(c);
    const redeemed = await redeemJevTrialTicket(db, {
      ticket: body?.ticket,
      verifier: body?.code_verifier,
      origin: body?.origin,
    });
    if (!redeemed) {
      return apiError(c, 400, "invalid_ticket", "This ticket is unknown, used, expired or not for this server");
    }
    log?.info("jev relay: a courtesy week was handed to an installation", { endsAt: redeemed.endsAt });
    return c.json(redeemed, 200);
  });

  app.use("/systemone", async (c, next) => {
    const who = await authenticateJevTrial(db, c.req.header("authorization"));
    if (who === "unauthorized") return apiError(c, 401, "unauthorized", "Unknown courtesy week or wrong secret");
    if (who === "blocked") return apiError(c, 403, "blocked", "This courtesy week was cut off at the Jev relay");
    if (who === "ended") {
      return apiError(c, 402, "jev_trial_ended", "The courtesy week of Jev is over: connect a Jev key of your own");
    }
    c.set("trial", who);
    await next();
  });

  app.post("/systemone", async (c) => {
    const trial = c.get("trial");
    for (const [kind, rule] of [
      ["m", JEV_RELAY_LIMITS.perMinute],
      ["d", JEV_RELAY_LIMITS.perDay],
    ] as const) {
      const taken = await rateLimiter.consume(`jev-relay:${kind}:${trial.id}`, rule);
      if (!taken.allowed) return limited(c, taken.resetAt);
    }
    let request: ReturnType<typeof jevRelayRequest>;
    try {
      request = jevRelayRequest(await c.req.json().catch(() => null));
    } catch (error) {
      if (error instanceof ValidationError) return apiError(c, 400, error.code, error.message);
      throw error;
    }
    const headers: Record<string, string> = {};
    for (const name of PASSED_HEADERS) {
      const value = c.req.header(name);
      if (value) headers[name] = value.slice(0, 200);
    }
    try {
      const answer = await callJev<unknown>(deps.jevKey, {
        body: request,
        headers,
        timeoutMs: JEV_RELAY_LIMITS.timeoutMs,
        fetch: deps.fetch,
      });
      await countJevTrialCall(db, trial);
      return c.json(answer as object, 200);
    } catch (error) {
      // The request's own fault (an image of the wrong size, a malformed question) goes back as its own, so it
      // never reads as an outage on the installation.
      const status = Number(/answered (\d{3})$/.exec(error instanceof Error ? error.message : "")?.[1]);
      if ([400, 413, 415, 422].includes(status)) {
        return apiError(c, 400, "jev_rejected", `Jev refused the request (${status})`);
      }
      // Our own key's trouble, never the installation's: it reads as an outage and its next step decides.
      const off = error instanceof JevOffError;
      log?.warn("jev relay: Jev didn't answer", { off, error: off ? undefined : String(error) });
      return apiError(c, 503, "jev_unavailable", "Jev isn't answering through DougBot right now", { retryable: true });
    }
  });

  app.notFound((c) => apiError(c, 404, "not_found", "Route not found"));
  app.onError((error, c) => {
    log?.error("jev relay: unhandled error", { path: c.req.path, error: String(error) });
    return apiError(c, 500, "internal_error", "Something went wrong on our side", { retryable: true });
  });

  return app;
}

function limited(c: Context, resetAt: Date) {
  c.header("retry-after", String(Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000))));
  return apiError(c, 429, "rate_limited", "Too many requests. Try again later", { retryable: true });
}

async function readJson(c: Context): Promise<Record<string, unknown> | null> {
  const parsed = (await c.req.json().catch(() => null)) as unknown;
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
}
