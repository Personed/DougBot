import type { RateLimiter } from "@dougbot/adapters";
import type { Database } from "@dougbot/db";
import { TooManyError, ValidationError } from "@dougbot/engine/errors";
import { FEED_LIMITS, type SignedMarketplaceFeed, signFeed } from "@dougbot/engine/marketplace/feed";
import {
  buildFeedBody,
  type FeedReview,
  feedSubmissionStatus,
  receiveFeedSubmission,
} from "@dougbot/engine/marketplace/feed-serve";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { requestLimitIp } from "../http/client-ip";
import { apiError } from "../http/errors";
import type { Logger } from "../logger";

/** Submissions a sending address may make: a listing is sent once, then once per version. */
const SUBMISSIONS_PER_IP_DAY = { limit: 30, windowMs: 24 * 3600_000 };
const SUBMISSIONS_PER_IP_MINUTE = { limit: 5, windowMs: 60_000 };
/** Status asks: a server asks once an hour per listing waiting for review. */
const STATUS_PER_IP_MINUTE = { limit: 120, windowMs: 60_000 };
/** The signed feed is built at most this often; every server reads it once an hour. */
const FEED_CACHE_MS = 60_000;

export interface MarketplaceFeedRouteDeps {
  db: Database;
  /** `MARKETPLACE_FEED_SIGNING_KEY`; absent: the feed answers 503 `feed_unsigned`. */
  signingKey: string | undefined;
  rateLimiter: RateLimiter;
  /** `MARKETPLACE_FEED_REVIEW`: `auto` puts a submission that passes its checks live at once. */
  review?: FeedReview;
  trustedProxies?: readonly string[];
  log?: Logger;
}

/**
 * The Marketplace feed for every other server (docs/adr/doug-0151-marketplace-feed.md), mounted at
 * `/api/marketplace-feed/v1` only with `MARKETPLACE_FEED_SERVE=on`: DougBot's own site. Public, JSON, no session:
 *
 * - `GET feed`: the approved items, signed (`{body, signature, keyId}`; the signature covers the body's bytes).
 * - `POST submissions {key, content, fromUrl?}`: a listing into the feed (live at once with `review: "auto"`) or the
 *   review queue; 202 with where it stands.
 * - `POST submissions/status {key}`: where a key's last submission stands; 404 when it sent none.
 *
 * Review, and withdrawing a live item, happen in the operator API (`/api/operator/v1/review/marketplace-feed/*`).
 */
export function marketplaceFeedRoutes(deps: MarketplaceFeedRouteDeps) {
  const app = new Hono();
  const { db, rateLimiter, trustedProxies, log } = deps;
  let cached: { at: number; feed: SignedMarketplaceFeed } | null = null;

  app.use("*", async (c, next) => {
    await next();
    c.res.headers.set("access-control-allow-origin", "*");
  });
  app.use(
    "*",
    bodyLimit({
      maxSize: FEED_LIMITS.submissionBytes + 4096,
      onError: (c) =>
        apiError(c, 413, "too_large", `The request is too large (max ${FEED_LIMITS.submissionBytes} bytes)`),
    }),
  );

  const limited = async (c: Context, name: string, rule: { limit: number; windowMs: number }) => {
    const ip = requestLimitIp(c.req.raw.headers, trustedProxies);
    const result = await rateLimiter.consume(`marketplace-feed:${name}:${ip}`, rule);
    return !result.allowed;
  };

  app.get("/feed", async (c) => {
    if (!deps.signingKey) return apiError(c, 503, "feed_unsigned", "This server has no key to sign the feed with");
    const now = Date.now();
    if (!cached || now - cached.at > FEED_CACHE_MS) {
      cached = { at: now, feed: signFeed(await buildFeedBody(db, new Date(now)), deps.signingKey) };
    }
    c.header("cache-control", "public, max-age=60");
    return c.json(cached.feed, 200);
  });

  const readJson = async (c: Context): Promise<Record<string, unknown> | null> => {
    const raw = await c.req.json().catch(() => null);
    return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  };

  app.post("/submissions", async (c) => {
    if ((await limited(c, "minute", SUBMISSIONS_PER_IP_MINUTE)) || (await limited(c, "day", SUBMISSIONS_PER_IP_DAY))) {
      return apiError(c, 429, "rate_limited", "Too many submissions from this address: try again later");
    }
    const input = await readJson(c);
    if (!input) return apiError(c, 400, "invalid_request", "Send JSON");
    try {
      const status = await receiveFeedSubmission(db, {
        key: input.key as string,
        content: input.content,
        fromUrl: typeof input.fromUrl === "string" ? input.fromUrl : null,
        review: deps.review,
      });
      // Live now: the next read gets it, not the copy signed before.
      if (status.state === "approved") cached = null;
      log?.info("marketplace feed submission", { id: status.id, state: status.state });
      return c.json(status, 202);
    } catch (error) {
      if (error instanceof ValidationError) return apiError(c, 400, error.code, error.message);
      if (error instanceof TooManyError) return apiError(c, 503, error.code, error.message);
      throw error;
    }
  });

  app.post("/submissions/status", async (c) => {
    if (await limited(c, "status", STATUS_PER_IP_MINUTE)) {
      return apiError(c, 429, "rate_limited", "Too many requests from this address: try again later");
    }
    const input = await readJson(c);
    if (!input) return apiError(c, 400, "invalid_request", "Send JSON");
    try {
      const status = await feedSubmissionStatus(db, input.key);
      if (!status) return apiError(c, 404, "not_found", "This key sent nothing");
      return c.json(status, 200);
    } catch (error) {
      if (error instanceof ValidationError) return apiError(c, 400, error.code, error.message);
      throw error;
    }
  });

  return app;
}
