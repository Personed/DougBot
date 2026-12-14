import { beforeEach, describe, expect, test } from "bun:test";
import type { WalletRelayClient } from "@talos/adapters";
import {
  BRAVE_SEARCH_NANO_USD,
  createPlaceToolSource,
  createWebToolSource,
  createWebWallet,
  type DougWallet,
  FIRECRAWL_SCRAPE_NANO_USD,
  GOOGLE_TEXT_SEARCH_NANO_USD,
  resetAnswerIds,
  type ToolContext,
  type WalletReady,
  WEB_WALLET_QUIET_MS,
} from "../src";

// Web search, page reading and places paid by Doug Wallet, the installation's side (docs/adr/doug-0135-doug-wallet.md
// §8.7): a key of one's own first, then the wallet, then the free way; a wallet that can't pay quiets for a minute.

const ORG = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
const ctx = { orgId: ORG, agentId: "a", runId: "r" } as unknown as ToolContext;
const DDG = `<div class="result results_links"><a class="result__a" href="https://free.example/">Free</a><a class="result__snippet" href="#">snip</a></div>`;
const BRAVE = { web: { results: [{ title: "Paid", url: "https://paid.example/", description: "d" }] } };
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A relay server's wallet in memory: `ready` as set, the relay answering by path. */
function fakeWallet(o: {
  ready?: WalletReady;
  relay?: Record<string, (body: Record<string, unknown> | null, method: string) => Response>;
  down?: boolean;
}) {
  const asked: { path: string; method: string; body: Record<string, unknown> | null; org?: string }[] = [];
  let now = 1_000_000;
  const state = { ready: o.ready ?? ("ready" as WalletReady), readyAsked: 0 };
  const relay = {
    async request(path: string, init: { method?: string; org?: string; body?: string | Uint8Array } = {}) {
      if (o.down) throw new Error("unreachable");
      const body = typeof init.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      asked.push({ path, method: init.method ?? "GET", body, ...(init.org ? { org: init.org } : {}) });
      const hit = Object.entries(o.relay ?? {})
        .sort(([a], [b]) => b.length - a.length)
        .find(([prefix]) => path.startsWith(prefix));
      return hit ? hit[1](body, init.method ?? "GET") : json({ error: { code: "not_found" } }, 404);
    },
  } as unknown as WalletRelayClient;
  const wallet = {
    mode: "relay",
    relay,
    async ready() {
      state.readyAsked++;
      return state.ready;
    },
    forget() {},
  } as unknown as DougWallet;
  const web = createWebWallet(wallet, { now: () => now });
  return {
    web,
    asked,
    state,
    pass(ms: number) {
      now += ms;
    },
  };
}

function tools(deps: Parameters<typeof createWebToolSource>[0], routes: Record<string, () => Response> = {}) {
  const fetched: string[] = [];
  const usage: Record<string, unknown>[] = [];
  const source = createWebToolSource({
    fetch: async (url) => {
      fetched.push(url);
      const hit = Object.entries(routes).find(([prefix]) => url.startsWith(prefix));
      return hit ? hit[1]() : new Response("not found", { status: 404 });
    },
    resolveHost: async (host) => (host.endsWith(".internal.example") ? ["10.0.0.7"] : ["93.184.216.34"]),
    usage: { recordExternalUsage: async (u) => usage.push(u) },
    ...deps,
  });
  const run = async (name: string, input: Record<string, unknown>) => {
    const tool = (await source.tools(ctx)).find((t) => t.name === name);
    if (!tool) throw new Error(`${name} not offered`);
    return tool.execute(input, ctx);
  };
  return { source, run, fetched, usage, names: async () => (await source.tools(ctx)).map((t) => t.name) };
}

beforeEach(() => resetAnswerIds());

describe("createWebWallet", () => {
  test("only on a relay server", () => {
    expect(createWebWallet(null)).toBeNull();
    expect(createWebWallet({ mode: "direct", relay: null } as unknown as DougWallet)).toBeNull();
  });
});

describe("web_search and image_search", () => {
  test("a Brave key or SearXNG of one's own first: the wallet is never asked", async () => {
    const w = fakeWallet({ relay: { "web/search": () => json(BRAVE) } });
    const own = tools({ braveKey: "mine", wallet: w.web }, { "https://api.search.brave.com/": () => json(BRAVE) });
    expect((await own.run("web_search", { query: "q" })).data).toMatchObject({ provider: "brave" });
    expect(own.usage).toEqual([expect.objectContaining({ model: "brave", costNanoUsd: 0 })]);
    expect(own.usage[0]?.billedTo).toBeUndefined();
    const searx = tools(
      { searxngUrl: "https://searx.example", wallet: w.web },
      { "https://searx.example/": () => json({ results: [{ title: "S", url: "https://s.example/" }] }) },
    );
    expect((await searx.run("web_search", { query: "q" })).data).toMatchObject({ provider: "searxng" });
    // Even when one's own fails: the free way, never the wallet.
    const failing = tools(
      { braveKey: "mine", wallet: w.web },
      { "https://html.duckduckgo.com/": () => new Response(DDG) },
    );
    expect((await failing.run("web_search", { query: "q" })).data).toMatchObject({ provider: "duckduckgo" });
    expect(w.asked).toHaveLength(0);
  });

  test("with none of its own, the wallet's Brave before the free way, recorded as the wallet's", async () => {
    const w = fakeWallet({ relay: { "web/search": () => json(BRAVE) } });
    const t = tools({ wallet: w.web }, { "https://html.duckduckgo.com/": () => new Response(DDG) });
    const out = await t.run("web_search", { query: "doug", limit: 3 });
    expect(out.content).toContain("https://paid.example/");
    expect(out.data).toMatchObject({ provider: "brave", paidBy: "wallet" });
    expect(w.asked).toEqual([
      { path: "web/search", method: "POST", body: { query: "doug", kind: "web", count: 3 }, org: ORG },
    ]);
    expect(t.fetched).toHaveLength(0);
    expect(t.usage).toEqual([
      expect.objectContaining({
        provider: "web",
        model: "brave",
        costNanoUsd: BRAVE_SEARCH_NANO_USD,
        billedTo: "wallet",
      }),
    ]);
  });

  test("an empty wallet: the free way, and the relay isn't asked again for a minute", async () => {
    const w = fakeWallet({ relay: { "web/search": () => json({ error: { code: "no_credit" } }, 402) } });
    const t = tools({ wallet: w.web }, { "https://html.duckduckgo.com/": () => new Response(DDG) });
    expect((await t.run("web_search", { query: "a" })).data).toMatchObject({ provider: "duckduckgo" });
    expect((await t.run("web_search", { query: "b" })).data).toMatchObject({ provider: "duckduckgo" });
    expect(w.asked).toHaveLength(1);
    // Nothing paid, nothing recorded as the wallet's.
    expect(t.usage.every((u) => u.billedTo === undefined)).toBe(true);
    w.pass(WEB_WALLET_QUIET_MS + 1);
    await t.run("web_search", { query: "c" });
    expect(w.asked).toHaveLength(2);
  });

  test("a switched-off service, an empty or unanswering wallet, or a relay outage: the free way", async () => {
    for (const ready of ["off", "empty", "unserved", "unavailable"] as const) {
      const w = fakeWallet({ ready, relay: { "web/search": () => json(BRAVE) } });
      const t = tools({ wallet: w.web }, { "https://html.duckduckgo.com/": () => new Response(DDG) });
      expect((await t.run("web_search", { query: "q" })).data).toMatchObject({ provider: "duckduckgo" });
      expect(w.asked).toHaveLength(0);
    }
    const relays: Record<string, () => Response>[] = [{ "web/search": () => json({}, 503) }, {}];
    for (const relay of relays) {
      const w = fakeWallet({ relay });
      const t = tools({ wallet: w.web }, { "https://html.duckduckgo.com/": () => new Response(DDG) });
      expect((await t.run("web_search", { query: "q" })).data).toMatchObject({ provider: "duckduckgo" });
    }
    const down = fakeWallet({ down: true });
    const t = tools({ wallet: down.web }, { "https://html.duckduckgo.com/": () => new Response(DDG) });
    expect((await t.run("web_search", { query: "q" })).data).toMatchObject({ provider: "duckduckgo" });
  });

  test("image_search: the wallet's Brave images before Wikimedia Commons", async () => {
    const IMAGES = {
      results: [{ title: "Cat", url: "https://page.example/", properties: { url: "https://img.example/cat.jpg" } }],
    };
    const w = fakeWallet({ relay: { "web/search": () => json(IMAGES) } });
    const t = tools({ wallet: w.web });
    const out = await t.run("image_search", { query: "cat", limit: 4 });
    expect(out.data).toMatchObject({ provider: "brave", paidBy: "wallet", results: 1 });
    expect(w.asked[0]?.body).toEqual({ query: "cat", kind: "images", count: 8 });
    expect(t.fetched).toHaveLength(0);
    expect(t.usage).toEqual([expect.objectContaining({ model: "brave", billedTo: "wallet" })]);
  });
});

describe("web_fetch, web_map and web_crawl", () => {
  const PAGE = {
    success: true,
    data: {
      markdown: `# Rendered\n\n${"Real content. ".repeat(40)}`,
      metadata: { url: "https://shell.example/", statusCode: 200 },
    },
  };
  const SHELL = () =>
    new Response("<html><body><div id=root></div></body></html>", { headers: { "content-type": "text/html" } });

  test("a page the GET can't read: the wallet's Firecrawl, recorded as the wallet's", async () => {
    const w = fakeWallet({ relay: { "web/scrape": () => json(PAGE) } });
    const t = tools({ wallet: w.web }, { "https://shell.example/": SHELL });
    const out = await t.run("web_fetch", { url: "https://shell.example/" });
    expect(out.content).toContain("Real content.");
    expect(out.data).toMatchObject({ via: "firecrawl", paidBy: "wallet" });
    expect(w.asked[0]).toMatchObject({ path: "web/scrape", method: "POST", body: { url: "https://shell.example/" } });
    expect(t.usage.map((u) => [u.model, u.costNanoUsd, u.billedTo])).toEqual([
      ["fetch", 0, undefined],
      ["firecrawl", FIRECRAWL_SCRAPE_NANO_USD, "wallet"],
    ]);
  });

  test("a PDF the wallet's Firecrawl hands back unread falls to the next way, never shown as the page", async () => {
    // The relay scrapes with Firecrawl's parsers off, so a page costs one credit (docs/adr/doug-0135-doug-wallet.md
    // §8.7): a PDF comes back base64-encoded, not as text.
    const pdf = Buffer.from(`%PDF-1.7\n${"stream of binary ".repeat(40)}`).toString("base64");
    const unread = {
      success: true,
      data: {
        markdown: pdf,
        metadata: { url: "https://shell.example/", statusCode: 200, contentType: "application/pdf" },
      },
    };
    for (const markdown of [pdf, `data:application/pdf;base64,${pdf}`]) {
      const w = fakeWallet({ relay: { "web/scrape": () => json({ ...unread, data: { ...unread.data, markdown } }) } });
      const t = tools({ wallet: w.web }, { "https://shell.example/": SHELL });
      const out = await t.run("web_fetch", { url: "https://shell.example/" });
      expect(out.isError).toBeUndefined();
      expect(out.content).not.toContain("JVBERi0");
      expect(out.data).not.toMatchObject({ via: "firecrawl" });
      expect(w.asked).toHaveLength(1);
    }
    // Firecrawl Local first, then the wallet: the unread PDF is passed over the same way, and the tool answers with
    // the plain read.
    const w = fakeWallet({ relay: { "web/scrape": () => json(unread) } });
    const local = tools(
      { firecrawlLocal: { url: "http://127.0.0.1:3002" }, wallet: w.web },
      { "http://127.0.0.1:3002/v2/scrape": () => json({}, 500), "https://shell.example/": SHELL },
    );
    const out = await local.run("web_fetch", { url: "https://shell.example/" });
    expect(out.content).not.toContain("JVBERi0");
    expect(w.asked).toHaveLength(1);
  });

  test("a page the GET reads, or a guarded address: the wallet is never asked", async () => {
    const w = fakeWallet({ relay: { "web/scrape": () => json(PAGE) } });
    const t = tools(
      { wallet: w.web },
      { "https://ok.example/": () => new Response(`<p>${"Plenty of text here. ".repeat(30)}</p>`) },
    );
    expect((await t.run("web_fetch", { url: "https://ok.example/" })).isError).toBeUndefined();
    expect((await t.run("web_fetch", { url: "https://db.internal.example/" })).isError).toBe(true);
    expect(w.asked).toHaveLength(0);
  });

  test("a Firecrawl key of one's own wins; Firecrawl Local comes first and the wallet after it", async () => {
    const w = fakeWallet({ relay: { "web/scrape": () => json(PAGE) } });
    const own = tools(
      { firecrawl: { key: "mine" }, wallet: w.web },
      { "https://shell.example/": SHELL, "https://api.firecrawl.dev/v2/scrape": () => json(PAGE) },
    );
    expect((await own.run("web_fetch", { url: "https://shell.example/" })).data).toMatchObject({ via: "firecrawl" });
    expect(w.asked).toHaveLength(0);

    const local = tools(
      { firecrawlLocal: { url: "http://127.0.0.1:3002" }, wallet: w.web },
      { "http://127.0.0.1:3002/v2/scrape": () => json({}, 500) },
    );
    const out = await local.run("web_fetch", { url: "https://shell.example/" });
    expect(out.data).toMatchObject({ via: "firecrawl", paidBy: "wallet" });
    expect(local.fetched[0]).toBe("http://127.0.0.1:3002/v2/scrape");
    expect(w.asked).toHaveLength(1);
  });

  test("web_map and web_crawl are offered while the wallet pays, and go through it", async () => {
    expect(await tools({}).names()).toEqual(["web_search", "web_fetch", "image_search"]);
    expect(await tools({ wallet: fakeWallet({ ready: "empty" }).web }).names()).toEqual([
      "web_search",
      "web_fetch",
      "image_search",
    ]);
    const crawlId = "abc-1.signed";
    let polls = 0;
    const w = fakeWallet({
      relay: {
        "web/map": () => json({ success: true, links: [{ url: "https://site.example/a", title: "A" }] }),
        "web/crawl": (_body, method) =>
          method === "POST"
            ? json({ success: true, id: crawlId })
            : json({
                success: true,
                status: ++polls > 1 ? "completed" : "scraping",
                creditsUsed: 2,
                data: [
                  { markdown: "# A page", metadata: { url: "https://site.example/a", title: "A", statusCode: 200 } },
                  { markdown: "# B page", metadata: { url: "https://site.example/b", title: "B", statusCode: 200 } },
                ],
              }),
      },
    });
    const t = tools({ wallet: w.web, crawlMaxMs: 10_000 });
    expect(await t.names()).toEqual(["web_search", "web_fetch", "web_map", "web_crawl", "image_search"]);
    const fetchTool = (await t.source.tools(ctx)).find((x) => x.name === "web_fetch");
    expect(fetchTool?.description).toContain("read again in a browser for you");

    const mapped = await t.run("web_map", { url: "https://site.example/" });
    expect(mapped.data).toMatchObject({ count: 1, paidBy: "wallet" });
    const crawled = await t.run("web_crawl", { url: "https://site.example/", limit: 2 });
    expect(crawled.data).toMatchObject({ pages: 2, paidBy: "wallet" });
    expect(w.asked.map((a) => `${a.method} ${a.path}`)).toEqual([
      "POST web/map",
      "POST web/crawl",
      `GET web/crawl/${crawlId}`,
      `GET web/crawl/${crawlId}`,
    ]);
    expect(t.usage.map((u) => [u.model, u.costNanoUsd, u.billedTo])).toEqual([
      ["firecrawl", FIRECRAWL_SCRAPE_NANO_USD, "wallet"],
      ["firecrawl", 2 * FIRECRAWL_SCRAPE_NANO_USD, "wallet"],
    ]);
  });
});

describe("place_search", () => {
  const PLACES = { places: [{ displayName: { text: "Padaria" }, formattedAddress: "Rua A, São Paulo" }] };
  const NOMINATIM = [{ name: "Free bakery", display_name: "Free bakery, Rua B", lat: "1", lon: "2" }];

  function places(deps: Parameters<typeof createPlaceToolSource>[0]) {
    const fetched: string[] = [];
    const usage: Record<string, unknown>[] = [];
    const source = createPlaceToolSource({
      fetch: async (url) => {
        fetched.push(url);
        if (url.startsWith("https://places.googleapis.com/")) return json(PLACES);
        if (url.startsWith("https://nominatim.openstreetmap.org/")) return json(NOMINATIM);
        return new Response("", { status: 404 });
      },
      usage: { recordExternalUsage: async (u) => usage.push(u) },
      ...deps,
    });
    const run = async (input: Record<string, unknown>) => {
      const [tool] = await source.tools(ctx);
      return tool?.execute(input, ctx);
    };
    return { run, fetched, usage };
  }

  test("a key of one's own, then the wallet, then Nominatim", async () => {
    const w = fakeWallet({ relay: { "places/search": () => json(PLACES) } });
    const own = places({ googlePlacesKey: "mine", wallet: w.web });
    expect((await own.run({ query: "padaria" }))?.data).toMatchObject({ provider: "google-places" });
    expect(own.usage[0]?.billedTo).toBeUndefined();
    expect(w.asked).toHaveLength(0);

    const paid = places({ wallet: w.web });
    const out = await paid.run({ query: "padaria", limit: 3, language: "en" });
    expect(out?.content).toContain("Padaria");
    expect(out?.data).toMatchObject({ provider: "google-places", paidBy: "wallet" });
    expect(w.asked[0]).toMatchObject({ path: "places/search", body: { query: "padaria", limit: 3, language: "en" } });
    expect(paid.fetched).toHaveLength(0);
    expect(paid.usage).toEqual([
      expect.objectContaining({ model: "google-places", costNanoUsd: GOOGLE_TEXT_SEARCH_NANO_USD, billedTo: "wallet" }),
    ]);
  });

  test("an empty wallet or a switched-off service: Nominatim, quiet for a minute after a 402", async () => {
    const w = fakeWallet({ relay: { "places/search": () => json({}, 402) } });
    const t = places({ wallet: w.web });
    expect((await t.run({ query: "padaria" }))?.data).toMatchObject({ provider: "nominatim" });
    expect((await t.run({ query: "padaria" }))?.data).toMatchObject({ provider: "nominatim" });
    expect(w.asked).toHaveLength(1);
    const off = fakeWallet({ ready: "off", relay: { "places/search": () => json(PLACES) } });
    expect((await places({ wallet: off.web }).run({ query: "padaria" }))?.data).toMatchObject({
      provider: "nominatim",
    });
    expect(off.asked).toHaveLength(0);
  });
});
