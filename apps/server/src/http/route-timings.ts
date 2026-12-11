import type { Context, MiddlewareHandler } from "hono";
import { routeOf } from "./errors";

/**
 * How long each API route takes, kept in memory and written to the log every few minutes: the route as registered
 * (`/api/app/organizations/:orgId/channels`, never a path with ids), its method, how many answers of each status
 * class and the p50/p95/max of the time to the answer's headers. Numbers only, never a body, a query or an id, so it
 * may also go to the operator (ADR 0056). A route keeps its last `SAMPLES_PER_ROUTE` durations; a dump empties it.
 */

/** The durations each route keeps between dumps: enough for a stable p95, bounded however busy the route is. */
export const SAMPLES_PER_ROUTE = 512;
/** Routes kept between dumps; past it a new route counts under `OTHER_ROUTE` (a scan of random paths can't grow it). */
export const MAX_ROUTES = 600;
export const OTHER_ROUTE = "(other)";

export interface RouteTiming {
  method: string;
  route: string;
  count: number;
  /** Answers by status class: `2xx`, `3xx`, `4xx`, `5xx`. */
  statuses: Record<string, number>;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

interface Bucket {
  count: number;
  statuses: Record<string, number>;
  samples: number[];
  /** Where the next sample goes once `samples` is full (a ring). */
  next: number;
  maxMs: number;
}

export interface RouteTimings {
  record(method: string, route: string, status: number, ms: number): void;
  /** The routes as they stand, slowest p95 first; `take` also empties them. */
  snapshot(): RouteTiming[];
  take(): RouteTiming[];
  middleware: MiddlewareHandler;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index] ?? 0;
}

const round = (ms: number) => Math.round(ms * 10) / 10;

export function createRouteTimings(options: { now?: () => number } = {}): RouteTimings {
  const now = options.now ?? (() => performance.now());
  let buckets = new Map<string, Bucket>();

  function record(method: string, route: string, status: number, ms: number) {
    let key = `${method} ${route}`;
    if (!buckets.has(key) && buckets.size >= MAX_ROUTES) key = `${method} ${OTHER_ROUTE}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { count: 0, statuses: {}, samples: [], next: 0, maxMs: 0 };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    const statusClass = `${Math.floor(status / 100)}xx`;
    bucket.statuses[statusClass] = (bucket.statuses[statusClass] ?? 0) + 1;
    if (bucket.samples.length < SAMPLES_PER_ROUTE) bucket.samples.push(ms);
    else {
      bucket.samples[bucket.next] = ms;
      bucket.next = (bucket.next + 1) % SAMPLES_PER_ROUTE;
    }
    if (ms > bucket.maxMs) bucket.maxMs = ms;
  }

  function summarize(from: Map<string, Bucket>): RouteTiming[] {
    const out: RouteTiming[] = [];
    for (const [key, bucket] of from) {
      const space = key.indexOf(" ");
      const sorted = [...bucket.samples].sort((a, b) => a - b);
      out.push({
        method: key.slice(0, space),
        route: key.slice(space + 1),
        count: bucket.count,
        statuses: { ...bucket.statuses },
        p50Ms: round(percentile(sorted, 0.5)),
        p95Ms: round(percentile(sorted, 0.95)),
        maxMs: round(bucket.maxMs),
      });
    }
    return out.sort((a, b) => b.p95Ms - a.p95Ms || b.count - a.count);
  }

  const middleware: MiddlewareHandler = async (c: Context, next) => {
    const started = now();
    try {
      await next();
    } finally {
      // A thrown error is answered by `onError` after this; it reads as the 500 it becomes.
      const status = c.error && c.res.status < 500 ? 500 : c.res.status;
      record(c.req.method, routeOf(c), status, now() - started);
    }
  };

  return {
    record,
    middleware,
    snapshot: () => summarize(buckets),
    take: () => {
      const taken = buckets;
      buckets = new Map();
      return summarize(taken);
    },
  };
}
