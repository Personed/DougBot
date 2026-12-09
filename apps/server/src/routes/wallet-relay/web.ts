import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { assertPublicHttpsUrl, privateServerAllowed, type ResolveHost } from "@dougbot/engine/net-guard";
import { GOOGLE_FIELDS, GOOGLE_TEXT_SEARCH_NANO_USD } from "@dougbot/engine/places";
import type { WalletServiceId } from "@dougbot/engine/wallet/services";
import { BRAVE_SEARCH_NANO_USD, FIRECRAWL_SCRAPE_NANO_USD } from "@dougbot/engine/web-tools";
import type { Context } from "hono";
import {
  relayError,
  requireOrg,
  type WalletRelayDeps,
  type WalletRelayEnv,
  type WalletRelayHints,
  walletRelayRouter,
  walletUnknown,
} from "./kit";

/**
 * Web search, page reading and places at the wallet relay (docs/adr/doug-0135-doug-wallet.md §8.7): `POST web/search`
 * (Brave), `POST web/scrape`, `web/map`, `web/crawl`, `GET` and `DELETE web/crawl/:id` (the hosted Firecrawl) and
 * `POST places/search` (Google Places Text Search), each served only where this server has that house key.
 *
 * Every route: the workspace in `x-dougbot-org`, the call's price held against its wallet before anything is sent (§6:
 * 402 `no_credit` when the wallet can't cover it, so calls at once never spend the same credits), the call made with
 * the house key in the shape DougBot's own tools make it, the answer in the provider's own shape (so the installation
 * reads it with the parser it uses for a key of its own), the provider's cost charged beside it by `charges.charge`
 * under the call's own key, and the hold let go once that charge is written. An address is checked here against the
 * same public-address guard the tools use, never trusting the installation's; options are capped and pinned; a
 * provider that fails is a 503 and costs nothing. A crawl holds every page it may read and the relay follows it to its
 * end itself, so its pages are charged whether or not the installation comes back for them; at most
 * `WALLET_RELAY_CRAWLS_AT_ONCE` at once, each asked less often as it gets older. Nothing of a query, an
 * address or an answer is logged or kept.
 */
export interface WalletRelayWebDeps {
  /** `BRAVE_SEARCH_API_KEY`: serves `web-search`. */
  braveKey?: string | null;
  /** `FIRECRAWL_API_KEY`: serves `web-scrape` on the hosted Firecrawl. */
  firecrawlKey?: string | null;
  /** `GOOGLE_PLACES_API_KEY`: serves `places`. */
  googlePlacesKey?: string | null;
  /** How a host name is resolved for the guard (tests). */
  resolveHost?: ResolveHost;
  /**
   * How the relay keeps asking a crawl it started how far it got: `step` runs again for as long as it answers true.
   * Unset: every few seconds on a timer. Tests run the steps themselves.
   */
  follow?: (step: () => Promise<boolean>) => void;
}

/** What one installation may ask of each service per minute, past the relay's own limit on any request. */
export const WALLET_WEB_LIMITS = {
  "web-search": { limit: 120, windowMs: 60_000 },
  "web-scrape": { limit: 60, windowMs: 60_000 },
  places: { limit: 60, windowMs: 60_000 },
  /** A crawl's polls: asked every half second while it runs. */
  crawlReads: { limit: 600, windowMs: 60_000 },
} as const;

/** The shapes the tools send, and the most the relay takes of each (`web-tools.ts`, `places.ts`). */
const CAPS = {
  query: 400,
  url: 2048,
  webCount: 10,
  imageCount: 40,
  mapLimit: 100,
  mapSearch: 200,
  crawlLimit: 15,
  crawlDepth: 3,
  paths: 10,
  path: 200,
  placesLimit: 10,
} as const;

const BRAVE_API = "https://api.search.brave.com/res/v1";
const FIRECRAWL_API = "https://api.firecrawl.dev";
const PLACES_API = "https://places.googleapis.com/v1/places:searchText";
/**
 * Pinned as the tools pin them (the page's main content as Markdown, with its HTML to screen what it hid), and with no
 * file parsers, so no call costs more than its page (docs/adr/doug-0135-doug-wallet.md §8.7): Firecrawl adds a credit
 * per PDF page parsed, and its parsers (`pdf`, `image`) are on unless a list names others; with an empty list a PDF
 * comes back unparsed at one credit and an image fails as unsupported (no document, nothing billed). Nothing else here
 * adds credits on Firecrawl's price list (2026-12-05): two plain formats, no JSON, question, highlights, audio or video
 * format, no PII redaction, lockdown, prompt injection check or zero data retention; its enhanced proxy costs nothing
 * more. The installation sends only an address and a crawl's bounds: nothing of what it sends reaches these options.
 */
const SCRAPE_OPTIONS = { formats: ["markdown", "rawHtml"], onlyMainContent: true, parsers: [] as string[] };
/**
 * Sites Firecrawl answers through another provider at that provider's price instead of a page's credit (X through
 * Grok, 30 credits a request; LinkedIn profiles and company pages through data providers, up to 40): never sent from
 * here, so a page read through the wallet costs one credit by construction. A crawl keeps to its start's site.
 */
const PRICED_APART = /(^|\.)(x\.com|twitter\.com|linkedin\.com)$/i;
const SCRAPE_TIMEOUT_MS = 45_000;
const CALL_MS = 15_000;
/** How long a call's hold lasts when nothing lets it go (the process died mid-call): past any call's own deadline. */
const HOLD_MS = 2 * 60_000;
/** How long the relay follows a crawl before stopping it at Firecrawl: a crawl of a few pages ends well inside it. */
const CRAWL_MS = 10 * 60_000;
/**
 * How long the relay waits before asking a crawl it follows how far it got, by the crawl's age: a quarter of it, from
 * five seconds (a crawl of a few pages is over in well under a minute) to a minute (one still running after four
 * minutes is a slow one). About twenty reads over a crawl's ten minutes, where a fixed five seconds made 120.
 */
export function crawlFollowDelay(ageMs: number): number {
  return Math.min(60_000, Math.max(5_000, Math.round(ageMs / 4)));
}
/**
 * The most crawls the relay follows at once, for every installation together (per relay process, like Jev's budget):
 * each is up to 15 pages on the account DougBot's own workspaces scrape with, which Firecrawl serves on a plan's few
 * concurrent browsers (25 on its Standard plan), so ten keep at most 150 of the installations' pages queued ahead of
 * DougBot's own scrapes and at most two status reads a second on the key. A crawl past it is refused before anything
 * is held or sent (503, retryable): the installation's tools then read the pages another way.
 */
export const WALLET_RELAY_CRAWLS_AT_ONCE = 10;
/**
 * The most of those one installation may hold at once (addendum 2026-12-05): a few crawls of a slow site can't keep
 * every other installation's crawls out. Past it, the same 503 as the relay's own cap.
 */
export const WALLET_RELAY_CRAWLS_PER_INSTALLATION = 3;
/** Firecrawl's words for a crawl that reads no more pages. */
const CRAWL_OVER = new Set(["completed", "failed", "cancelled"]);
/**
 * Google's fields without the photo: a photo's address needs the key, which an installation never gets, so a place's
 * picture there is its site's own.
 */
const PLACES_FIELDS = GOOGLE_FIELDS.split(",")
  .filter((f) => f !== "places.photos")
  .join(",");

export function walletRelayWebHints(deps: WalletRelayDeps): WalletRelayHints {
  const web = deps.services?.web;
  return {
    ...(web?.braveKey ? { "web-search": { costNanoUsd: BRAVE_SEARCH_NANO_USD, unit: "query", model: "brave" } } : {}),
    ...(web?.firecrawlKey
      ? { "web-scrape": { costNanoUsd: FIRECRAWL_SCRAPE_NANO_USD, unit: "page", model: "firecrawl" } }
      : {}),
    ...(web?.googlePlacesKey
      ? { places: { costNanoUsd: GOOGLE_TEXT_SEARCH_NANO_USD, unit: "query", model: "google-places" } }
      : {}),
  };
}

type Ctx = Context<WalletRelayEnv>;
type Json = Record<string, unknown>;
/** A call's price held against its wallet: let go once its charge is written, or when there was nothing to charge. */
type Held = { id: string; release: () => Promise<void> };

/**
 * Asks again while the step says there is more, less often as the crawl gets older (`crawlFollowDelay`); a step that
 * throws ends it (its hold then expires).
 */
function followOnTimer(step: () => Promise<boolean>) {
  const started = Date.now();
  const again = () => {
    const timer = setTimeout(
      () => {
        step().then(
          (more) => {
            if (more) again();
          },
          () => undefined,
        );
      },
      crawlFollowDelay(Date.now() - started),
    );
    timer.unref?.();
  };
  again();
}

export function walletRelayWebRoutes(deps: WalletRelayDeps) {
  const app = walletRelayRouter();
  const web = deps.services?.web;
  const http = deps.fetch ?? fetch;
  const follow = web?.follow ?? followOnTimer;
  // Pages already charged per crawl, so a poll inserts only the new ones (their keys keep a retry from charging twice).
  const crawlCharged = new Map<string, { pages: number; at: number }>();
  // The crawls this process follows now (`WALLET_RELAY_CRAWLS_AT_ONCE`), checked and taken with no await between.
  let crawlsFollowed = 0;
  // The same, per installation.
  const crawlsOf = new Map<string, number>();
  const crawlDone = (installation: string) => {
    crawlsFollowed--;
    const left = (crawlsOf.get(installation) ?? 1) - 1;
    if (left > 0) crawlsOf.set(installation, left);
    else crawlsOf.delete(installation);
  };

  app.use("/web/*", requireOrg);
  app.use("/places/*", requireOrg);

  /**
   * The house key for a service, the per-installation limit, and `costNanoUsd` held against the wallet before the
   * provider is asked (§6), so calls at once never spend the same credits: the refusal, or the hold to let go once the
   * call's charge is written (or there was nothing to charge).
   */
  async function gate(
    c: Ctx,
    service: WalletServiceId,
    key: string | null | undefined,
    costNanoUsd: number,
    ttlMs = HOLD_MS,
  ): Promise<Response | Held> {
    if (!key) return relayError(c, 404, "service_off", "This relay doesn't serve this service");
    const limit = await deps.rateLimiter.consume(
      `wallet-relay:${service}:${c.get("installation").id}`,
      WALLET_WEB_LIMITS[service as keyof typeof WALLET_WEB_LIMITS],
    );
    if (!limit.allowed) return limited(c, limit.resetAt);
    const wallet = c.get("wallet");
    const id = randomUUID();
    const credits = Math.max(1, Math.ceil(await deps.charges.creditsFor(costNanoUsd)));
    const held = await deps.charges.hold({ id, wallet, credits, ttlMs });
    if (held === "unknown") return walletUnknown(c);
    if (held === "short") {
      const left = await deps.charges.available(wallet);
      return relayError(c, 402, "no_credit", "The workspace's Doug Wallet has no credits for this", {
        balance: Math.max(0, Math.floor(left ?? 0)),
      });
    }
    return { id, release: () => deps.charges.release(id).catch(() => undefined) };
  }

  /** The provider's JSON answer, or null when it failed (an outage, a refused key): never charged. */
  async function ask(url: string, init: RequestInit & { timeoutMs: number }): Promise<Json | null> {
    try {
      const res = await http(url, { ...init, signal: AbortSignal.timeout(init.timeoutMs) });
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return null;
      }
      const body = (await res.json().catch(() => null)) as unknown;
      if (!body || typeof body !== "object" || Array.isArray(body)) return null;
      return (body as Json).success === false ? null : (body as Json);
    } catch {
      return null;
    }
  }

  const unavailable = (c: Ctx, service: string) =>
    relayError(c, 503, `${service.replace("-", "_")}_unavailable`, "The provider didn't answer. Try another way", {
      retryable: true,
    });

  const charge = (
    wallet: string,
    service: WalletServiceId,
    costNanoUsd: number,
    key: string = randomUUID(),
    calls = 1,
  ) => deps.charges.charge({ wallet, service, costNanoUsd, key: `${service}:${key}`, calls });

  /**
   * Why an address is never sent to the provider, or null for a public one: the tools' own guard, run here again (an
   * installation's check is never believed), an internal server this one's admin allowed included.
   */
  async function guarded(raw: string): Promise<string | null> {
    try {
      const url = await assertPublicHttpsUrl(raw, web?.resolveHost);
      return privateServerAllowed(url) ? "This address points to an internal network" : null;
    } catch (error) {
      return error instanceof Error ? error.message : "Invalid address";
    }
  }

  /** The body's `url`, guarded; or the refusal to answer. */
  async function siteOf(c: Ctx, body: Json): Promise<string | Response> {
    const url = typeof body.url === "string" ? body.url.trim() : "";
    if (!url || url.length > CAPS.url) return relayError(c, 400, "invalid_request", "url is required");
    const problem = await guarded(url);
    if (problem) return relayError(c, 400, "url_refused", problem);
    if (PRICED_APART.test(new URL(url).hostname.replace(/\.+$/, "")))
      return relayError(c, 400, "url_refused", "This site isn't read through Doug Wallet");
    return url;
  }

  const firecrawl = (path: string, init: { method?: string; body?: unknown; timeoutMs?: number } = {}) =>
    ask(`${FIRECRAWL_API}${path}`, {
      method: init.method ?? "POST",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${web?.firecrawlKey}`,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      timeoutMs: init.timeoutMs ?? CALL_MS,
    });

  app.post("/web/search", async (c) => {
    const body = await jsonOf(c);
    const query = typeof body.query === "string" ? body.query.trim() : "";
    const kind = body.kind === "images" ? "images" : body.kind === "web" ? "web" : null;
    if (!query || query.length > CAPS.query || !kind) {
      return relayError(c, 400, "invalid_request", "query (at most 400 characters) and kind (web or images)");
    }
    const held = await gate(c, "web-search", web?.braveKey, BRAVE_SEARCH_NANO_USD);
    if (held instanceof Response) return held;
    try {
      const count = bounded(body.count, kind === "web" ? CAPS.webCount : CAPS.imageCount, 8);
      const url =
        kind === "web"
          ? `${BRAVE_API}/web/search?q=${encodeURIComponent(query)}&count=${count}`
          : `${BRAVE_API}/images/search?q=${encodeURIComponent(query)}&count=${count}&safesearch=strict`;
      const answer = await ask(url, {
        headers: { accept: "application/json", "x-subscription-token": web?.braveKey as string },
        timeoutMs: CALL_MS,
      });
      if (!answer) return unavailable(c, "web-search");
      await charge(c.get("wallet"), "web-search", BRAVE_SEARCH_NANO_USD);
      return c.json(answer, 200);
    } finally {
      await held.release();
    }
  });

  app.post("/web/scrape", async (c) => {
    const body = await jsonOf(c);
    const url = await siteOf(c, body);
    if (typeof url !== "string") return url;
    const held = await gate(c, "web-scrape", web?.firecrawlKey, FIRECRAWL_SCRAPE_NANO_USD);
    if (held instanceof Response) return held;
    try {
      const answer = await firecrawl("/v2/scrape", {
        body: { url, ...SCRAPE_OPTIONS, timeout: SCRAPE_TIMEOUT_MS - 5000 },
        timeoutMs: SCRAPE_TIMEOUT_MS,
      });
      if (!answer) return unavailable(c, "web-scrape");
      await charge(c.get("wallet"), "web-scrape", FIRECRAWL_SCRAPE_NANO_USD);
      return c.json(answer, 200);
    } finally {
      await held.release();
    }
  });

  app.post("/web/map", async (c) => {
    const body = await jsonOf(c);
    const url = await siteOf(c, body);
    if (typeof url !== "string") return url;
    const search = typeof body.search === "string" ? body.search.trim().slice(0, CAPS.mapSearch) : "";
    const held = await gate(c, "web-scrape", web?.firecrawlKey, FIRECRAWL_SCRAPE_NANO_USD);
    if (held instanceof Response) return held;
    try {
      const answer = await firecrawl("/v2/map", {
        body: { url, limit: bounded(body.limit, CAPS.mapLimit, 40), ...(search ? { search } : {}) },
        timeoutMs: SCRAPE_TIMEOUT_MS,
      });
      if (!answer) return unavailable(c, "web-scrape");
      await charge(c.get("wallet"), "web-scrape", FIRECRAWL_SCRAPE_NANO_USD);
      return c.json(answer, 200);
    } finally {
      await held.release();
    }
  });

  app.post("/web/crawl", async (c) => {
    const body = await jsonOf(c);
    const url = await siteOf(c, body);
    if (typeof url !== "string") return url;
    const limit = bounded(body.limit, CAPS.crawlLimit, 5);
    if (!web?.firecrawlKey) return relayError(c, 404, "service_off", "This relay doesn't serve this service");
    // A slot among the crawls followed at once, taken before anything else: past the cap nothing is held or sent.
    const installation = c.get("installation").id;
    if (
      crawlsFollowed >= WALLET_RELAY_CRAWLS_AT_ONCE ||
      (crawlsOf.get(installation) ?? 0) >= WALLET_RELAY_CRAWLS_PER_INSTALLATION
    ) {
      c.header("retry-after", "60");
      return relayError(c, 503, "web_scrape_unavailable", "Too many crawls at once here. Read the pages another way", {
        retryable: true,
      });
    }
    crawlsFollowed++;
    crawlsOf.set(installation, (crawlsOf.get(installation) ?? 0) + 1);
    let followed = false;
    try {
      // Every page the crawl may read is held from before it starts until the relay has charged what it read.
      const held = await gate(c, "web-scrape", web.firecrawlKey, FIRECRAWL_SCRAPE_NANO_USD * limit, CRAWL_MS + HOLD_MS);
      if (held instanceof Response) return held;
      const includePaths = pathsOf(body.includePaths);
      const excludePaths = pathsOf(body.excludePaths);
      const answer = await firecrawl("/v2/crawl", {
        body: {
          url,
          limit,
          maxDiscoveryDepth: bounded(body.maxDiscoveryDepth, CAPS.crawlDepth, 2),
          ...(includePaths.length > 0 ? { includePaths } : {}),
          ...(excludePaths.length > 0 ? { excludePaths } : {}),
          scrapeOptions: SCRAPE_OPTIONS,
        },
      });
      const id = typeof answer?.id === "string" ? answer.id : "";
      if (!answer || !CRAWL_ID.test(id)) {
        await held.release();
        return unavailable(c, "web-scrape");
      }
      // Starting costs nothing: its pages are charged as it reads them, by the installation's reads and the relay's own.
      followCrawl(c.get("wallet"), id, limit, held, () => crawlDone(installation));
      followed = true;
      return c.json({ success: true, id: signCrawl(c, id) }, 200);
    } finally {
      if (!followed) crawlDone(installation);
    }
  });

  /**
   * The relay follows a crawl it started to its end, so its pages are charged whatever the installation does (asks for
   * them, stops it, or never comes back): every few seconds it asks Firecrawl how far the crawl got, charges the pages
   * read so far (by the keys the installation's own reads charge by, so never twice) and keeps held only the pages
   * still to read. Once the crawl is over the hold is let go. A crawl still running past its time is stopped at
   * Firecrawl, so it never reads pages nothing holds.
   */
  function followCrawl(wallet: string, id: string, limit: number, held: Held, done: () => void) {
    const until = Date.now() + CRAWL_MS;
    const at = `/v2/crawl/${encodeURIComponent(id)}`;
    const look = async () => {
      const answer = await firecrawl(at, { method: "GET" });
      if (!answer) return false;
      const pages = Array.isArray(answer.data) ? answer.data.length : 0;
      const read = Math.min(limit, Math.max(wholeOf(answer.creditsUsed), pages));
      await chargePages(wallet, id, read);
      const left = Math.ceil(await deps.charges.creditsFor(FIRECRAWL_SCRAPE_NANO_USD * (limit - read)));
      await deps.charges.setHold(held.id, left);
      return CRAWL_OVER.has(String(answer.status));
    };
    let over = false;
    // Its slot among the crawls followed at once is given back once, however the following ends.
    const end = () => {
      if (over) return;
      over = true;
      done();
    };
    follow(async () => {
      try {
        if (await look()) {
          await held.release();
          end();
          return false;
        }
        if (Date.now() < until) return true;
        await firecrawl(at, { method: "DELETE", timeoutMs: 5000 });
        // What it read before it was stopped is still charged.
        await look();
        await held.release();
        end();
        return false;
      } catch (error) {
        end();
        throw error;
      }
    });
  }

  /** One read of a crawl this installation and workspace started: its pages so far, charged by the page. */
  app.get("/web/crawl/:id", async (c) => {
    const id = crawlOf(c);
    if (!id) return relayError(c, 404, "not_found", "No such crawl");
    if (!web?.firecrawlKey) return relayError(c, 404, "service_off", "This relay doesn't serve this service");
    const limit = await deps.rateLimiter.consume(
      `wallet-relay:crawl-reads:${c.get("installation").id}`,
      WALLET_WEB_LIMITS.crawlReads,
    );
    if (!limit.allowed) return limited(c, limit.resetAt);
    const skip = c.req.query("skip");
    if (skip !== undefined && !/^\d{1,6}$/.test(skip)) return relayError(c, 400, "invalid_request", "skip");
    const answer = await firecrawl(`/v2/crawl/${encodeURIComponent(id)}${skip ? `?skip=${skip}` : ""}`, {
      method: "GET",
    });
    if (!answer) return unavailable(c, "web-scrape");
    const pages = Array.isArray(answer.data) ? answer.data : [];
    const read = Math.min(CAPS.crawlLimit, Math.max(wholeOf(answer.creditsUsed), skip ? 0 : pages.length));
    await chargePages(c.get("wallet"), id, read);
    // The pages Firecrawl read past a redirect to an address the guard refuses are left out, as the tools leave them.
    const kept = [];
    for (const page of pages) {
      const meta = (page && typeof page === "object" ? (page as Json).metadata : null) as Json | null;
      const at = typeof meta?.url === "string" ? meta.url : typeof meta?.sourceURL === "string" ? meta.sourceURL : "";
      if (!at || !(await guarded(at.replace(/^http:\/\//i, "https://")))) kept.push(page);
    }
    const next = typeof answer.next === "string" ? nextOf(c, answer.next) : null;
    const { next: _next, ...rest } = answer;
    return c.json({ ...rest, data: kept, ...(next ? { next } : {}) }, 200);
  });

  app.delete("/web/crawl/:id", async (c) => {
    const id = crawlOf(c);
    if (!id) return relayError(c, 404, "not_found", "No such crawl");
    if (!web?.firecrawlKey) return relayError(c, 404, "service_off", "This relay doesn't serve this service");
    await firecrawl(`/v2/crawl/${encodeURIComponent(id)}`, { method: "DELETE", timeoutMs: 5000 });
    return c.json({ success: true }, 200);
  });

  app.post("/places/search", async (c) => {
    const body = await jsonOf(c);
    const query = typeof body.query === "string" ? body.query.trim() : "";
    if (query.length < 2 || query.length > 300) {
      return relayError(c, 400, "invalid_request", "query (2 to 300 characters)");
    }
    const language = /^[a-z]{2}(-[A-Z]{2})?$/.test(String(body.language ?? "")) ? String(body.language) : "pt-BR";
    const held = await gate(c, "places", web?.googlePlacesKey, GOOGLE_TEXT_SEARCH_NANO_USD);
    if (held instanceof Response) return held;
    try {
      const answer = await ask(PLACES_API, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": web?.googlePlacesKey as string,
          "x-goog-fieldmask": PLACES_FIELDS,
        },
        body: JSON.stringify({
          textQuery: query,
          pageSize: bounded(body.limit, CAPS.placesLimit, 6),
          languageCode: language,
        }),
        timeoutMs: CALL_MS,
      });
      if (!answer) return unavailable(c, "places");
      await charge(c.get("wallet"), "places", GOOGLE_TEXT_SEARCH_NANO_USD);
      return c.json(answer, 200);
    } finally {
      await held.release();
    }
  });

  /**
   * A crawl's pages, each charged once under the crawl's id and its number, from the first not yet charged up to what
   * Firecrawl says it read: whenever it ends or is last asked, its whole is what it read.
   */
  async function chargePages(wallet: string, id: string, read: number) {
    const seen = crawlCharged.get(id);
    const from = seen?.pages ?? 0;
    for (let page = from + 1; page <= read; page++) {
      await charge(wallet, "web-scrape", FIRECRAWL_SCRAPE_NANO_USD, `crawl:${id}:${page}`);
    }
    crawlCharged.set(id, { pages: Math.max(from, read), at: Date.now() });
    if (crawlCharged.size > 5000) {
      const old = Date.now() - 3600_000;
      for (const [k, v] of crawlCharged) if (v.at < old) crawlCharged.delete(k);
    }
  }

  /**
   * A crawl's id as the installation holds it: Firecrawl's, signed for this installation and workspace, so another
   * installation (or another workspace) can never read or stop it, and no table needs to remember who started it.
   */
  function signCrawl(c: Ctx, id: string) {
    return `${id}.${crawlMac(c, id)}`;
  }

  function crawlMac(c: Ctx, id: string) {
    return createHmac("sha256", deps.config.DOUGBOT_SECRET)
      .update(`wallet-relay:crawl:${c.get("installation").id}:${c.get("wallet")}:${id}`)
      .digest("base64url")
      .slice(0, 32);
  }

  /** Firecrawl's id from a signed one, or null when it isn't this installation's and workspace's. */
  function crawlOf(c: Ctx): string | null {
    const [id, mac, extra] = (c.req.param("id") ?? "").split(".");
    if (!id || !mac || extra !== undefined || !CRAWL_ID.test(id)) return null;
    const want = Buffer.from(crawlMac(c, id));
    const got = Buffer.from(mac);
    return got.length === want.length && timingSafeEqual(got, want) ? id : null;
  }

  /** Firecrawl's address of a big answer's next part, as this relay's: only its `skip`. */
  function nextOf(c: Ctx, raw: string): string | null {
    let skip: string | null;
    try {
      skip = new URL(raw).searchParams.get("skip");
    } catch {
      return null;
    }
    const id = crawlOf(c);
    return id && skip && /^\d{1,6}$/.test(skip) ? `/v2/crawl/${signCrawl(c, id)}?skip=${skip}` : null;
  }

  return app;
}

const CRAWL_ID = /^[A-Za-z0-9-]{1,64}$/;

async function jsonOf(c: Ctx): Promise<Json> {
  const body = (await c.req.json().catch(() => null)) as unknown;
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Json) : {};
}

/** An integer option within 1 and `max`, or its usual value. */
const bounded = (v: unknown, max: number, usual: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(1, Math.round(v))) : Math.min(max, usual);

const wholeOf = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};

/** A crawl's path filters: at most ten, each at most 200 characters. */
const pathsOf = (v: unknown) =>
  (Array.isArray(v) ? v : [])
    .filter((p): p is string => typeof p === "string")
    .map((p) => p.trim())
    .filter((p) => p.length > 0 && p.length <= CAPS.path)
    .slice(0, CAPS.paths);

function limited(c: Ctx, resetAt: Date) {
  c.header("retry-after", String(Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000))));
  return relayError(c, 429, "rate_limited", "Too many requests. Try again later", { retryable: true });
}
