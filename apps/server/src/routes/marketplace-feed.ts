import type { RateLimiter } from "@talos/adapters";
import type { Database } from "@talos/db";
import { reportFeedItem, SHARE_ID_PATTERN, signFeedLink, withdrawOwnFeedItem } from "@talos/engine";
import { TooManyError, ValidationError } from "@talos/engine/errors";
import { FEED_LIMITS, type SignedMarketplaceFeed, signFeed } from "@talos/engine/marketplace/feed";
import {
  buildFeedBody,
  type FeedReview,
  feedLinkBody,
  feedSubmissionStatus,
  receiveFeedSubmission,
} from "@talos/engine/marketplace/feed-serve";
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
/** Links read, per address: each server reads a link it keeps once an hour, a person's page once per visit. */
const LINKS_PER_IP_MINUTE = { limit: 300, windowMs: 60_000 };
/** Reports from one address, an hour. */
const REPORTS_PER_IP_HOUR = { limit: 10, windowMs: 60 * 60_000 };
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
 * `/api/marketplace-feed/v1` only with `MARKETPLACE_FEED_SERVE=on`: TALOS's own site. Public, JSON, no session:
 *
 * - `GET feed`: the approved items, signed (`{body, signature, keyId}`; the signature covers the body's bytes).
 * - `POST submissions {key, content, fromUrl?}`: a listing into the feed (live at once with `review: "auto"`) or the
 *   review queue; 202 with where it stands.
 * - `POST submissions/status {key}`: where a key's last submission stands; 404 when it sent none.
 * - `POST submissions/withdraw {key}`: the publisher ends its link (an unlisted item); 204 either way.
 * - `GET links/{shareId}`: one live item through its public link, listed or not, signed like the feed (addendum
 *   2026-12-10); 404 when the link is wrong or withdrawn.
 * - `POST links/{shareId}/report`: somebody reported it from its page; counted for the operator.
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
        unlisted: input.unlisted === true,
        shareId: typeof input.shareId === "string" ? input.shareId : null,
      });
      // Live now: the next read gets it, not the copy signed before.
      if (status.state === "approved" && input.unlisted !== true) cached = null;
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

  app.post("/submissions/withdraw", async (c) => {
    if (await limited(c, "status", STATUS_PER_IP_MINUTE)) {
      return apiError(c, 429, "rate_limited", "Too many requests from this address: try again later");
    }
    const input = await readJson(c);
    if (!input) return apiError(c, 400, "invalid_request", "Send JSON");
    try {
      if (await withdrawOwnFeedItem(db, input.key)) log?.info("marketplace feed link ended by its publisher");
      return c.body(null, 204);
    } catch (error) {
      if (error instanceof ValidationError) return apiError(c, 400, error.code, error.message);
      throw error;
    }
  });

  app.get("/links/:shareId", async (c) => {
    if (!deps.signingKey) return apiError(c, 503, "feed_unsigned", "This server has no key to sign the feed with");
    if (await limited(c, "links", LINKS_PER_IP_MINUTE)) {
      return apiError(c, 429, "rate_limited", "Too many requests from this address: try again later");
    }
    const shareId = c.req.param("shareId");
    const body = SHARE_ID_PATTERN.test(shareId) ? await feedLinkBody(db, shareId) : null;
    if (!body) return apiError(c, 404, "marketplace.share_gone", "This link no longer works");
    c.header("cache-control", "no-store");
    return c.json(signFeedLink(body, deps.signingKey), 200);
  });

  app.post("/links/:shareId/report", async (c) => {
    if (await limited(c, "report", REPORTS_PER_IP_HOUR)) {
      return apiError(c, 429, "rate_limited", "Too many reports from this address: try again later");
    }
    if (!(await reportFeedItem(db, c.req.param("shareId")))) {
      return apiError(c, 404, "marketplace.share_gone", "This link no longer works");
    }
    log?.info("marketplace feed link reported", { shareId: c.req.param("shareId") });
    return c.body(null, 204);
  });

  return app;
}
