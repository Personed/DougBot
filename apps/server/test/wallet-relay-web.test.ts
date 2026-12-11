import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { WalletRelayError } from "@talos/adapters";
import { schema } from "@talos/db";
import {
  BRAVE_SEARCH_NANO_USD,
  createDougWallet,
  createWebToolSource,
  createWebWallet,
  FIRECRAWL_SCRAPE_NANO_USD,
  GOOGLE_TEXT_SEARCH_NANO_USD,
  relayWalletKey,
  resetAnswerIds,
  type ToolContext,
} from "@talos/engine";
import {
  crawlFollowDelay,
  WALLET_RELAY_CRAWLS_AT_ONCE,
  WALLET_RELAY_CRAWLS_PER_INSTALLATION,
  WALLET_WEB_LIMITS,
  type WalletRelayWebDeps,
} from "../src/routes/wallet-relay/web";
import { createWalletRelayPair, type WalletRelayPair } from "./wallet-relay-harness";

// Web search, page reading and places at TALOS's wallet relay (docs/adr/doug-0135-doug-wallet.md §8.7): each made with
// the house key in the provider's own shape, charged to the installation's workspace once, never for an internal
// address, a failed provider or an empty wallet.

let pair: WalletRelayPair | null = null;
// The relay's own reads of the crawls it follows: a test runs them itself, so none is left on a timer.
let followed: (() => Promise<boolean>)[] = [];
afterEach(async () => {
  setSystemTime();
  await pair?.close();
  pair = null;
  followed = [];
});

const ORG = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
const OTHER_ORG = "0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c";
const BRAVE = { web: { results: [{ title: "Doug", url: "https://doug.example/", description: "The bot" }] } };
const CRAWL_ID = "11111111-2222-4333-8444-555555555555";

type Call = { url: string; method: string; body: Record<string, unknown> | null; headers: Headers };

/** A provider in memory: answers by address prefix, keeps every call. */
function providers(routes: Record<string, (call: Call) => Response | Promise<Response>>) {
  const calls: Call[] = [];
  const fake = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const call: Call = {
      url,
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      headers: new Headers(init?.headers),
    };
    calls.push(call);
    const hit = Object.entries(routes)
      .sort(([a], [b]) => b.length - a.length)
      .find(([prefix]) => url.startsWith(prefix));
    return hit ? hit[1](call) : new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { calls, fetch: fake };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const HOUSE: WalletRelayWebDeps = {
  braveKey: "brave-house",
  firecrawlKey: "fc-house",
  googlePlacesKey: "g-house",
  resolveHost: async (host) => (host.endsWith(".internal.example") ? ["10.0.0.7"] : ["93.184.216.34"]),
  follow: (step) => {
    followed.push(step);
  },
};

async function relayWith(
  routes: Record<string, (call: Call) => Response | Promise<Response>>,
  o: { credits?: number; web?: WalletRelayWebDeps } = {},
) {
  const provider = providers(routes);
  pair = await createWalletRelayPair({
    credits: o.credits ?? 1000,
    served: { "web-search": () => true, "web-scrape": () => true, places: () => true },
    services: { web: o.web ?? HOUSE },
    fetch: provider.fetch,
  });
  const { relay, installation } = pair;
  const ask = (path: string, body?: unknown, o2: { method?: string; org?: string } = {}) =>
    installation.client.request(path, {
      method: o2.method ?? (body === undefined ? "GET" : "POST"),
      org: o2.org ?? ORG,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const charges = async () => relay.db.select().from(schema.walletCharges);
  const holds = async () => relay.db.select().from(schema.walletRelayHolds);
  const installationId = async () => {
    await installation.client.request("services");
    const [row] = await relay.db.select().from(schema.walletRelayInstallations);
    return row?.id ?? "";
  };
  return { ...provider, relay, installation, ask, charges, holds, installationId };
}

describe("POST web/search", () => {
  test("Brave with the house key, its own JSON back, charged once to the workspace's relayed wallet", async () => {
    const r = await relayWith({ "https://api.search.brave.com/": () => json(BRAVE) });
    const res = await r.ask("web/search", { query: "doug bot", kind: "web", count: 99 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(BRAVE);
    expect(r.calls).toHaveLength(1);
    // The count is capped, the key is the house's.
    expect(r.calls[0]?.url).toBe("https://api.search.brave.com/res/v1/web/search?q=doug%20bot&count=10");
    expect(r.calls[0]?.headers.get("x-subscription-token")).toBe("brave-house");
    const rows = await r.charges();
    expect(rows).toEqual([
      expect.objectContaining({
        wallet: relayWalletKey(await r.installationId(), ORG),
        service: "web-search",
        costNanoUsd: BRAVE_SEARCH_NANO_USD,
        calls: 1,
      }),
    ]);
  });

  test("images: Brave's image search, safe search pinned, count capped", async () => {
    const r = await relayWith({ "https://api.search.brave.com/": () => json({ results: [] }) });
    expect((await r.ask("web/search", { query: "cats", kind: "images", count: 500, safesearch: "off" })).status).toBe(
      200,
    );
    expect(r.calls[0]?.url).toBe("https://api.search.brave.com/res/v1/images/search?q=cats&count=40&safesearch=strict");
  });

  test("an empty wallet is 402 no_credit, and Brave is never asked", async () => {
    const r = await relayWith({ "https://api.search.brave.com/": () => json(BRAVE) }, { credits: 0 });
    const res = await r.ask("web/search", { query: "doug", kind: "web" });
    expect(res.status).toBe(402);
    expect((await WalletRelayError.from(res)).code).toBe("no_credit");
    expect(r.calls).toHaveLength(0);
    expect(await r.charges()).toHaveLength(0);
  });

  test("shapes and sizes are checked before anything is sent", async () => {
    const r = await relayWith({ "https://api.search.brave.com/": () => json(BRAVE) });
    for (const body of [
      { query: "x".repeat(401), kind: "web" },
      { query: "", kind: "web" },
      { query: "doug", kind: "news" },
      { query: 42, kind: "web" },
    ]) {
      expect((await r.ask("web/search", body)).status).toBe(400);
    }
    expect((await r.ask("web/search", { query: "doug", kind: "web" }, { org: "not-a-uuid" })).status).toBe(400);
    expect(r.calls).toHaveLength(0);
  });

  test("Brave down or refusing the key is a 503 that charges nothing", async () => {
    let answer: () => Response = () => json({ error: "x" }, 500);
    const r = await relayWith({ "https://api.search.brave.com/": () => answer() });
    const res = await r.ask("web/search", { query: "doug", kind: "web" });
    expect(res.status).toBe(503);
    expect((await WalletRelayError.from(res)).code).toBe("web_search_unavailable");
    answer = () => json({}, 401);
    expect((await r.ask("web/search", { query: "doug", kind: "web" })).status).toBe(503);
    answer = () => {
      throw new Error("network down");
    };
    expect((await r.ask("web/search", { query: "doug", kind: "web" })).status).toBe(503);
    expect(await r.charges()).toHaveLength(0);
  });

  test("searches at once never spend the same credits: each holds its price before Brave is asked", async () => {
    // A search is 5.75 credits with the margin, held as 6: thirteen credits pay for two.
    let open: () => void = () => undefined;
    const waiting = new Promise<void>((resolve) => {
      open = resolve;
    });
    const r = await relayWith(
      {
        "https://api.search.brave.com/": async () => {
          await waiting;
          return json(BRAVE);
        },
      },
      { credits: 13 },
    );
    const asked = Array.from({ length: 5 }, () => r.ask("web/search", { query: "doug", kind: "web" }));
    // The three the wallet can't cover are refused while the two it can are still at Brave.
    const first = await Promise.race([
      Promise.all(asked).then(() => "all"),
      (async () => {
        while (r.calls.length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
        return "two";
      })(),
    ]);
    expect(first).toBe("two");
    expect(await r.holds()).toHaveLength(2);
    open();
    const statuses = (await Promise.all(asked)).map((res) => res.status).sort();
    expect(statuses).toEqual([200, 200, 402, 402, 402]);
    expect(r.calls).toHaveLength(2);
    expect(await r.charges()).toHaveLength(2);
    // Each hold is let go once its charge is written: the charge is what counts from then on.
    expect(await r.holds()).toHaveLength(0);
    expect((await r.ask("web/search", { query: "doug", kind: "web" })).status).toBe(402);
  });

  test("a provider that fails lets the call's hold go", async () => {
    let answer: () => Response = () => json({ error: "x" }, 500);
    const r = await relayWith({ "https://api.search.brave.com/": () => answer() }, { credits: 6 });
    expect((await r.ask("web/search", { query: "doug", kind: "web" })).status).toBe(503);
    expect(await r.holds()).toHaveLength(0);
    answer = () => json(BRAVE);
    expect((await r.ask("web/search", { query: "doug", kind: "web" })).status).toBe(200);
  });

  test("a relay without the key serves nothing; past the service's own limit, 429", async () => {
    const off = await relayWith({}, { web: { firecrawlKey: "fc" } });
    const res = await off.ask("web/search", { query: "doug", kind: "web" });
    expect(res.status).toBe(404);
    expect((await WalletRelayError.from(res)).code).toBe("service_off");
    await pair?.close();

    const r = await relayWith({ "https://api.search.brave.com/": () => json(BRAVE) });
    const id = await r.installationId();
    for (let i = 0; i < WALLET_WEB_LIMITS["web-search"].limit; i++) {
      await r.relay.rateLimiter.consume(`wallet-relay:web-search:${id}`, WALLET_WEB_LIMITS["web-search"]);
    }
    expect((await r.ask("web/search", { query: "doug", kind: "web" })).status).toBe(429);
    expect(r.calls).toHaveLength(0);
  });
});

describe("POST web/scrape and web/map", () => {
  const PAGE = {
    success: true,
    data: { markdown: "# Hi", metadata: { url: "https://site.example/", statusCode: 200 } },
  };

  test("the hosted Firecrawl with the house key, options pinned, a page charged once", async () => {
    const r = await relayWith({ "https://api.firecrawl.dev/v2/scrape": () => json(PAGE) });
    const res = await r.ask("web/scrape", { url: "https://site.example/", formats: ["screenshot"], actions: [{}] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(PAGE);
    expect(r.calls[0]?.headers.get("authorization")).toBe("Bearer fc-house");
    expect(r.calls[0]?.body).toEqual({
      url: "https://site.example/",
      formats: ["markdown", "rawHtml"],
      onlyMainContent: true,
      // No file parsers (added by the third review): a PDF's pages would each add a credit the wallet never paid.
      parsers: [],
      timeout: 40_000,
    });
    expect((await r.charges()).map((c) => [c.service, c.costNanoUsd])).toEqual([
      ["web-scrape", FIRECRAWL_SCRAPE_NANO_USD],
    ]);
  });

  test("an internal address is refused before Firecrawl is called, whatever its shape", async () => {
    const r = await relayWith({ "https://api.firecrawl.dev/": () => json(PAGE) });
    for (const url of [
      "https://10.0.0.1/",
      "https://127.0.0.1/admin",
      "https://localhost/",
      "https://[::1]/",
      "https://169.254.169.254/latest/meta-data",
      "https://db.internal.example/",
      "https://service.internal/",
      "http://site.example/",
      "https://user:pw@site.example/",
      "not a url",
    ]) {
      for (const path of ["web/scrape", "web/map", "web/crawl"]) {
        const res = await r.ask(path, { url });
        expect(res.status).toBe(400);
      }
    }
    expect(r.calls).toHaveLength(0);
    expect(await r.charges()).toHaveLength(0);
  });

  test("a page read costs one credit by construction: no parsers, no options of the installation's, no site priced apart", async () => {
    const r = await relayWith({
      "https://api.firecrawl.dev/": () => json(PAGE),
      [`https://api.firecrawl.dev/v2/crawl`]: () => json({ success: true, id: CRAWL_ID }),
    });
    // Whatever the installation adds, Firecrawl is sent the pinned options with every file parser off.
    const res = await r.ask("web/scrape", {
      url: "https://site.example/report.pdf",
      parsers: ["pdf"],
      maxPages: 10_000,
      formats: ["json"],
      zeroDataRetention: true,
      proxy: "stealth",
    });
    expect(res.status).toBe(200);
    expect(r.calls[0]?.body).toEqual({
      url: "https://site.example/report.pdf",
      formats: ["markdown", "rawHtml"],
      onlyMainContent: true,
      parsers: [],
      timeout: 40_000,
    });
    // Sites Firecrawl answers through another provider at that provider's price are never sent.
    for (const url of [
      "https://x.com/someone/status/1",
      "https://twitter.com/someone",
      "https://mobile.twitter.com/someone",
      "https://www.linkedin.com/in/someone",
      "https://linkedin.com./company/acme",
    ]) {
      for (const path of ["web/scrape", "web/crawl"]) {
        const refused = await r.ask(path, { url });
        expect(refused.status).toBe(400);
        expect(await refused.json()).toMatchObject({ error: { code: "url_refused" } });
      }
    }
    expect(r.calls).toHaveLength(1);
    expect(await r.charges()).toHaveLength(1);
    expect(await r.holds()).toHaveLength(0);
  });

  test("a map: its limit capped, one page's price", async () => {
    const r = await relayWith({
      "https://api.firecrawl.dev/v2/map": () => json({ success: true, links: [{ url: "https://site.example/a" }] }),
    });
    expect((await r.ask("web/map", { url: "https://site.example/", limit: 5000, search: "a" })).status).toBe(200);
    expect(r.calls[0]?.body).toEqual({ url: "https://site.example/", limit: 100, search: "a" });
    expect(await r.charges()).toHaveLength(1);
  });

  test("Firecrawl failing (an error or success: false) is a 503 that charges nothing", async () => {
    const r = await relayWith({
      "https://api.firecrawl.dev/v2/scrape": () => json({}, 502),
      "https://api.firecrawl.dev/v2/map": () => json({ success: false }),
    });
    expect((await r.ask("web/scrape", { url: "https://site.example/" })).status).toBe(503);
    expect((await r.ask("web/map", { url: "https://site.example/" })).status).toBe(503);
    expect(await r.charges()).toHaveLength(0);
  });
});

describe("web/crawl", () => {
  const page = (url: string) => ({ markdown: `# ${url}`, metadata: { url, statusCode: 200 } });

  test("read only by the installation and workspace that started it, charged once by the pages it read", async () => {
    let status = { status: "scraping", creditsUsed: 2, data: [page("https://site.example/a")] } as Record<
      string,
      unknown
    >;
    const r = await relayWith({
      "https://api.firecrawl.dev/v2/crawl": (call) =>
        call.method === "POST" ? json({ success: true, id: CRAWL_ID }) : json({ success: true }),
      [`https://api.firecrawl.dev/v2/crawl/${CRAWL_ID}`]: (call) =>
        call.method === "DELETE" ? json({ success: true }) : json({ success: true, ...status }),
    });
    const started = await r.ask("web/crawl", {
      url: "https://site.example/",
      limit: 99,
      maxDiscoveryDepth: 9,
      includePaths: Array.from({ length: 20 }, (_, i) => `^/p${i}`),
      excludePaths: ["x".repeat(500)],
      scrapeOptions: { formats: ["screenshot"] },
    });
    expect(started.status).toBe(200);
    expect(r.calls[0]?.body).toEqual({
      url: "https://site.example/",
      limit: 15,
      maxDiscoveryDepth: 3,
      includePaths: Array.from({ length: 10 }, (_, i) => `^/p${i}`),
      // No file parsers (added by the third review): each PDF page a crawl parsed would add a credit.
      scrapeOptions: { formats: ["markdown", "rawHtml"], onlyMainContent: true, parsers: [] },
    });
    const { id } = (await started.json()) as { id: string };
    // Firecrawl's id never travels alone: it is signed for this installation and workspace.
    expect(id.startsWith(`${CRAWL_ID}.`)).toBe(true);
    // Starting costs nothing.
    expect(await r.charges()).toHaveLength(0);

    const read = await r.ask(`web/crawl/${id}`);
    expect(read.status).toBe(200);
    expect(((await read.json()) as { data: unknown[] }).data).toHaveLength(1);
    await r.ask(`web/crawl/${id}`);
    expect(await r.charges()).toHaveLength(2);

    // It ends with four pages, one of which ended at an internal address: left out, still charged (Firecrawl read it).
    status = {
      status: "completed",
      creditsUsed: 4,
      data: [
        page("https://site.example/a"),
        page("https://site.example/b"),
        page("https://site.example/c"),
        page("https://db.internal.example/"),
      ],
      next: `https://api.firecrawl.dev/v2/crawl/${CRAWL_ID}?skip=4`,
    };
    const done = (await (await r.ask(`web/crawl/${id}`)).json()) as { data: unknown[]; next: string };
    expect(done.data).toHaveLength(3);
    // The next part is this relay's, signed the same way.
    expect(done.next).toBe(`/v2/crawl/${id}?skip=4`);
    await r.ask(`web/crawl/${id}`);
    const rows = await r.charges();
    expect(rows).toHaveLength(4);
    expect(rows.every((c) => c.service === "web-scrape" && c.costNanoUsd === FIRECRAWL_SCRAPE_NANO_USD)).toBe(true);
    expect(new Set(rows.map((c) => c.key)).size).toBe(4);

    // Another workspace of the same installation, a forged id, or another installation: none reads it.
    const before = r.calls.length;
    expect((await r.ask(`web/crawl/${id}`, undefined, { org: OTHER_ORG })).status).toBe(404);
    expect((await r.ask(`web/crawl/${CRAWL_ID}.${"A".repeat(32)}`)).status).toBe(404);
    expect((await r.ask(`web/crawl/${CRAWL_ID}`)).status).toBe(404);
    const other = (await (
      await r.relay.app.request("/instances", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ publicUrl: "https://other.example", version: "test" }),
      })
    ).json()) as { id: string; secret: string };
    const theirs = await r.relay.app.request(`/web/crawl/${id}`, {
      headers: { authorization: `Bearer ${other.id}.${other.secret}`, "x-talos-org": ORG },
    });
    expect(theirs.status).toBe(404);
    expect(
      (
        await r.relay.app.request(`/web/crawl/${id}`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${other.id}.${other.secret}`, "x-talos-org": ORG },
        })
      ).status,
    ).toBe(404);
    expect(r.calls.length).toBe(before);

    // Its starter may stop it.
    expect((await r.ask(`web/crawl/${id}`, undefined, { method: "DELETE" })).status).toBe(200);
    expect(r.calls.at(-1)?.method).toBe("DELETE");
  });

  test("a crawl needs the wallet to pay for every page it may read", async () => {
    // Fifteen pages at a millionth of a dollar each, plus the margin, is over 17 credits.
    const r = await relayWith(
      { "https://api.firecrawl.dev/": () => json({ success: true, id: CRAWL_ID }) },
      { credits: 10 },
    );
    expect((await r.ask("web/crawl", { url: "https://site.example/", limit: 15 })).status).toBe(402);
    expect(await r.holds()).toHaveLength(0);
    expect((await r.ask("web/scrape", { url: "https://site.example/" })).status).toBe(200);
  });

  test("a crawl nobody comes back for is charged what it read: the relay follows it to its end", async () => {
    let status: Record<string, unknown> = { status: "scraping", creditsUsed: 0, data: [] };
    const r = await relayWith(
      {
        "https://api.firecrawl.dev/v2/crawl": (call) =>
          call.method === "POST" ? json({ success: true, id: CRAWL_ID }) : json({ success: true }),
        [`https://api.firecrawl.dev/v2/crawl/${CRAWL_ID}`]: () => json({ success: true, ...status }),
        "https://api.firecrawl.dev/v2/scrape": () => json({ success: true, data: { markdown: "# a" } }),
      },
      { credits: 10 },
    );
    // Five pages are 5.75 credits, held as 6 from before the crawl starts.
    expect((await r.ask("web/crawl", { url: "https://site.example/", limit: 5 })).status).toBe(200);
    expect(await r.holds()).toEqual([expect.objectContaining({ credits: 6 })]);
    expect(followed).toHaveLength(1);
    // What the crawl holds is not there for another one: four credits are left, a second crawl of five pages needs six.
    expect((await r.ask("web/crawl", { url: "https://other.example/", limit: 5 })).status).toBe(402);
    expect(followed).toHaveLength(1);

    // The installation never asks for its pages. The relay does: two read so far.
    status = { status: "scraping", creditsUsed: 2, data: [] };
    expect(await followed[0]?.()).toBe(true);
    expect(await r.charges()).toHaveLength(2);
    // Held now: only the three pages still to read (3.45 credits, as 4).
    expect(await r.holds()).toEqual([expect.objectContaining({ credits: 4 })]);

    // It ends having read three: each charged once, and nothing is held any more.
    status = { status: "completed", creditsUsed: 3, data: [] };
    expect(await followed[0]?.()).toBe(false);
    const rows = await r.charges();
    expect(rows).toHaveLength(3);
    expect(rows.every((c) => c.service === "web-scrape" && c.costNanoUsd === FIRECRAWL_SCRAPE_NANO_USD)).toBe(true);
    expect(new Set(rows.map((c) => c.key)).size).toBe(3);
    expect(await r.holds()).toHaveLength(0);
  });

  test("the installation's own reads and the relay's charge a page once between them", async () => {
    const status = { status: "completed", creditsUsed: 2, data: [page("https://site.example/a")] };
    const r = await relayWith({
      "https://api.firecrawl.dev/v2/crawl": (call) =>
        call.method === "POST" ? json({ success: true, id: CRAWL_ID }) : json({ success: true }),
      [`https://api.firecrawl.dev/v2/crawl/${CRAWL_ID}`]: () => json({ success: true, ...status }),
    });
    const { id } = (await (await r.ask("web/crawl", { url: "https://site.example/", limit: 5 })).json()) as {
      id: string;
    };
    expect((await r.ask(`web/crawl/${id}`)).status).toBe(200);
    expect(await followed[0]?.()).toBe(false);
    expect((await r.ask(`web/crawl/${id}`)).status).toBe(200);
    expect(await r.charges()).toHaveLength(2);
    expect(await r.holds()).toHaveLength(0);
  });

  test("a crawl stopped by its starter is still charged what it had read", async () => {
    let status: Record<string, unknown> = { status: "scraping", creditsUsed: 1, data: [] };
    const r = await relayWith({
      "https://api.firecrawl.dev/v2/crawl": (call) =>
        call.method === "POST" ? json({ success: true, id: CRAWL_ID }) : json({ success: true }),
      [`https://api.firecrawl.dev/v2/crawl/${CRAWL_ID}`]: (call) => {
        if (call.method === "DELETE") status = { status: "cancelled", creditsUsed: 4, data: [] };
        return json({ success: true, ...status });
      },
    });
    const { id } = (await (await r.ask("web/crawl", { url: "https://site.example/", limit: 5 })).json()) as {
      id: string;
    };
    expect((await r.ask(`web/crawl/${id}`, undefined, { method: "DELETE" })).status).toBe(200);
    expect(await r.charges()).toHaveLength(0);
    expect(await followed[0]?.()).toBe(false);
    expect(await r.charges()).toHaveLength(4);
    expect(await r.holds()).toHaveLength(0);
  });

  test("a crawl still running past its time is stopped at Firecrawl and charged what it read", async () => {
    let status: Record<string, unknown> = { status: "scraping", creditsUsed: 1, data: [] };
    const r = await relayWith({
      "https://api.firecrawl.dev/v2/crawl": (call) =>
        call.method === "POST" ? json({ success: true, id: CRAWL_ID }) : json({ success: true }),
      [`https://api.firecrawl.dev/v2/crawl/${CRAWL_ID}`]: (call) => {
        if (call.method === "DELETE") status = { status: "cancelled", creditsUsed: 2, data: [] };
        return json({ success: true, ...status });
      },
    });
    expect((await r.ask("web/crawl", { url: "https://site.example/", limit: 5 })).status).toBe(200);
    expect(await followed[0]?.()).toBe(true);
    expect(await r.charges()).toHaveLength(1);
    setSystemTime(new Date(Date.now() + 11 * 60_000));
    expect(await followed[0]?.()).toBe(false);
    expect(r.calls.some((call) => call.method === "DELETE")).toBe(true);
    expect(await r.charges()).toHaveLength(2);
    expect(await r.holds()).toHaveLength(0);
  });

  test("the crawls followed at once are capped per installation and for every one together; past it nothing is held or sent", async () => {
    let n = 0;
    const r = await relayWith({
      "https://api.firecrawl.dev/v2/crawl": (call) =>
        call.method === "POST"
          ? json({ success: true, id: `${CRAWL_ID.slice(0, -2)}${String(n++).padStart(2, "0")}` })
          : json({ success: true, status: "completed", creditsUsed: 0, data: [] }),
    });
    const crawl = { url: "https://site.example/", limit: 1 };
    // One installation holds at most its share (R4: one wallet with ten credits held every slot against a tarpit).
    for (let i = 0; i < WALLET_RELAY_CRAWLS_PER_INSTALLATION; i++)
      expect((await r.ask("web/crawl", crawl)).status).toBe(200);
    const mine = await r.ask("web/crawl", crawl);
    expect(mine.status).toBe(503);
    expect(await mine.json()).toMatchObject({ error: { code: "web_scrape_unavailable", params: { retryable: true } } });
    // Other installations fill the rest of the relay's slots.
    let open = WALLET_RELAY_CRAWLS_PER_INSTALLATION;
    while (open < WALLET_RELAY_CRAWLS_AT_ONCE) {
      const reg = await r.relay.app.request("/instances", { method: "POST", body: "{}" });
      const { id, secret } = (await reg.json()) as { id: string; secret: string };
      const askAs = (path: string, body: unknown) =>
        r.relay.app.request(`/${path}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${id}.${secret}`,
            "x-talos-org": ORG,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
      for (let i = 0; i < WALLET_RELAY_CRAWLS_PER_INSTALLATION && open < WALLET_RELAY_CRAWLS_AT_ONCE; i++, open++)
        expect((await askAs("web/crawl", crawl)).status).toBe(200);
    }
    const reg = await r.relay.app.request("/instances", { method: "POST", body: "{}" });
    const fresh = (await reg.json()) as { id: string; secret: string };
    const holds = (await r.holds()).length;
    const sent = r.calls.length;
    const refused = await r.relay.app.request("/web/crawl", {
      method: "POST",
      headers: {
        authorization: `Bearer ${fresh.id}.${fresh.secret}`,
        "x-talos-org": ORG,
        "content-type": "application/json",
      },
      body: JSON.stringify(crawl),
    });
    expect(refused.status).toBe(503);
    expect(await r.holds()).toHaveLength(holds);
    expect(r.calls).toHaveLength(sent);
    // One of this installation's ends: its slot is free again, for it.
    expect(await followed[0]?.()).toBe(false);
    expect((await r.ask("web/crawl", crawl)).status).toBe(200);
    expect((await r.ask("web/crawl", crawl)).status).toBe(503);
  });

  test("a crawl is asked less often as it gets older", () => {
    expect(crawlFollowDelay(0)).toBe(5_000);
    expect(crawlFollowDelay(20_000)).toBe(5_000);
    expect(crawlFollowDelay(120_000)).toBe(30_000);
    expect(crawlFollowDelay(10 * 60_000)).toBe(60_000);
    // Over a crawl's ten minutes: about twenty reads, where every five seconds made 120.
    let at = 0;
    let reads = 0;
    while (at < 10 * 60_000) {
      at += crawlFollowDelay(at);
      reads++;
    }
    expect(reads).toBeLessThanOrEqual(25);
  });

  test("a crawl Firecrawl refuses to start holds nothing", async () => {
    const r = await relayWith({ "https://api.firecrawl.dev/": () => json({ success: false }) });
    expect((await r.ask("web/crawl", { url: "https://site.example/", limit: 5 })).status).toBe(503);
    expect(await r.holds()).toHaveLength(0);
    expect(followed).toHaveLength(0);
  });
});

describe("POST places/search", () => {
  test("Google's Text Search with the house key, no photo asked, a query charged once", async () => {
    const PLACES = { places: [{ displayName: { text: "Padaria" }, formattedAddress: "Rua A" }] };
    const r = await relayWith({ "https://places.googleapis.com/": () => json(PLACES) });
    const res = await r.ask("places/search", { query: "padaria vila mariana", limit: 50, language: "en" });
    expect(await res.json()).toEqual(PLACES);
    expect(r.calls[0]?.headers.get("x-goog-api-key")).toBe("g-house");
    expect(r.calls[0]?.headers.get("x-goog-fieldmask")).not.toContain("photos");
    expect(r.calls[0]?.body).toEqual({ textQuery: "padaria vila mariana", pageSize: 10, languageCode: "en" });
    expect((await r.charges()).map((c) => [c.service, c.costNanoUsd])).toEqual([
      ["places", GOOGLE_TEXT_SEARCH_NANO_USD],
    ]);
    expect((await r.ask("places/search", { query: "x" })).status).toBe(400);
  });
});

describe("GET services", () => {
  test("lists the web services with what each costs the provider", async () => {
    const r = await relayWith({});
    const services = await r.installation.client.services();
    expect(services?.services).toEqual(
      expect.arrayContaining([
        { id: "web-search", costNanoUsd: BRAVE_SEARCH_NANO_USD, unit: "query", model: "brave" },
        { id: "web-scrape", costNanoUsd: FIRECRAWL_SCRAPE_NANO_USD, unit: "page", model: "firecrawl" },
        { id: "places", costNanoUsd: GOOGLE_TEXT_SEARCH_NANO_USD, unit: "query", model: "google-places" },
      ]),
    );
  });
});

describe("end to end: an installation's agent searches the web through the relay", () => {
  test("web_search reaches the house Brave, the results parse, one charge waits for that wallet", async () => {
    resetAnswerIds();
    const r = await relayWith({ "https://api.search.brave.com/": () => json(BRAVE) });
    const wallet = createDougWallet({
      mode: "relay",
      db: r.installation.db,
      media: r.installation.media,
      relay: r.installation.client,
      served: {},
    });
    const usage: Record<string, unknown>[] = [];
    const source = createWebToolSource({
      wallet: createWebWallet(wallet),
      fetch: async () => new Response("never the free way", { status: 500 }),
      usage: { recordExternalUsage: async (u) => usage.push(u) },
    });
    const ctx = { orgId: ORG, agentId: "a", runId: crypto.randomUUID() } as unknown as ToolContext;
    const tool = (await source.tools(ctx)).find((t) => t.name === "web_search");
    const out = await tool?.execute({ query: "doug" }, ctx);
    expect(out?.content).toContain("https://doug.example/");
    expect(out?.data).toMatchObject({ provider: "brave", paidBy: "wallet", results: 1 });
    expect(usage).toEqual([
      expect.objectContaining({
        provider: "web",
        model: "brave",
        costNanoUsd: BRAVE_SEARCH_NANO_USD,
        billedTo: "wallet",
      }),
    ]);
    const rows = await r.charges();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.wallet).toBe(relayWalletKey(await r.installationId(), ORG));
    expect(rows[0]?.sentAt).toBeNull();
    // With a wallet the relay serves, web_map and web_crawl are offered too.
    expect((await source.tools(ctx)).map((t) => t.name)).toContain("web_crawl");
  });
});
