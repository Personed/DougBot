import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { channelTopic } from "@talos/adapters";
import { schema } from "@talos/db";
import type { ModelRequest } from "@talos/providers";
import {
  type AnswerCard,
  answerCardsAsText,
  answerRefs,
  parseAnswerDirective,
  shownWhileWriting,
  withoutAnswerDirectives,
} from "@talos/ui/answer/cards";
import { parseMarkdown } from "@talos/ui/markdown";
import {
  addRunStep,
  answerMetaOf,
  answerPicture,
  createPlaceToolSource,
  drainOutbox,
  forgetAnswerPictures,
  forgetMapTiles,
  listMessages,
  mapTile,
  nextAnswerIds,
  pagePictureOf,
  parseGooglePlaces,
  parseNominatim,
  postPersonMessage,
  readableBody,
  resetAnswerIds,
  type ToolContext,
  tileOf,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/** Rich answers (docs/adr/doug-0054-rich-answers.md): numbered results, card lines, the reply as it is written. */

let f: Fixture | undefined;
beforeEach(() => resetAnswerIds());
afterEach(async () => {
  const current = f;
  f = undefined;
  await current?.close();
});

const place = (id: string, extra: Partial<AnswerCard> = {}): AnswerCard => ({
  id,
  kind: "place",
  title: `Padaria ${id}`,
  url: `https://maps.google.com/?cid=${id}`,
  address: "R. Domingos de Morais, 800",
  rating: 4.6,
  reviews: 2830,
  price: "$$",
  lat: -23.59,
  lng: -46.64,
  website: `https://padaria-${id}.example.com`,
  ...extra,
});

describe("card lines", () => {
  test("a line of its own names cards; anything else is text", () => {
    expect(parseAnswerDirective("::card[p1]")).toEqual({ kind: "card", refs: ["p1"] });
    expect(parseAnswerDirective("  ::map[p1, p3,p1]  ")).toEqual({ kind: "map", refs: ["p1", "p3"] });
    expect(parseAnswerDirective("::images[i1,i2]")).toEqual({ kind: "images", refs: ["i1", "i2"] });
    // Not an id, not alone on its line, not a kind we draw.
    expect(parseAnswerDirective("::card[foo]")).toBeNull();
    expect(parseAnswerDirective("veja ::card[p1]")).toBeNull();
    expect(parseAnswerDirective("::video[w1]")).toBeNull();
    expect(answerRefs("Intro\n::card[p2]\nporque\n::map[p2,p5]\n")).toEqual(["p2", "p5"]);
  });

  test("Markdown with `answers` makes them blocks between paragraphs; without, they stay text", () => {
    const text = "Encontrei estas:\n::card[p1]\nÓtima para café.\n::map[p1,p2]";
    expect(parseMarkdown(text, { breaks: true, answers: true })).toEqual([
      { type: "paragraph", text: "Encontrei estas:" },
      { type: "answer", kind: "card", refs: ["p1"] },
      { type: "paragraph", text: "Ótima para café." },
      { type: "answer", kind: "map", refs: ["p1", "p2"] },
    ]);
    expect(parseMarkdown(text, { breaks: true }).every((b) => b.type === "paragraph")).toBe(true);
  });

  test("a line still being written waits; a whole one shows", () => {
    expect(shownWhileWriting("Intro\n::car")).toBe("Intro\n");
    expect(shownWhileWriting("Intro\n::card[p")).toBe("Intro\n");
    expect(shownWhileWriting("Intro\n:")).toBe("Intro\n");
    expect(shownWhileWriting("Intro\n::card[p1]")).toBe("Intro\n::card[p1]");
    expect(shownWhileWriting("Intro: isso")).toBe("Intro: isso");
  });

  test("where no card is drawn: left out, or said in words on WhatsApp", () => {
    const body = "Achei duas:\n::card[p1]\nBoa.\n::map[p1,p2]\n::images[i1]";
    expect(withoutAnswerDirectives(body)).toBe("Achei duas:\nBoa.");
    expect(readableBody(body, {})).toBe("Achei duas:\nBoa.");
    expect(answerCardsAsText(body, [place("p1")])).toBe(
      "Achei duas:\n**Padaria p1** · R. Domingos de Morais, 800 · ★ 4.6 (2830) · $$\nhttps://maps.google.com/?cid=p1\nBoa.",
    );
  });
});

describe("a reply's cards and sources", () => {
  test("the cards its lines name, in order, and the sites of those and of the found pages it links to", () => {
    const found = new Map<string, AnswerCard>([
      ["p1", place("p1")],
      ["p2", place("p2")],
      ["w1", { id: "w1", kind: "page", title: "Guia", url: "https://guia.example.com/vila", site: "guia.example.com" }],
      ["w2", { id: "w2", kind: "page", title: "Outro", url: "https://outro.example.com/", site: "outro.example.com" }],
    ]);
    const meta = answerMetaOf(
      "::card[p2]\n::card[p1]\nVeja o [guia](https://guia.example.com/vila).\n::card[p9]",
      found,
    );
    expect(meta?.cards.map((c) => c.id)).toEqual(["p2", "p1"]);
    expect(meta?.sources).toEqual([
      { site: "padaria-p2.example.com", url: "https://padaria-p2.example.com", title: "Padaria p2" },
      { site: "padaria-p1.example.com", url: "https://padaria-p1.example.com", title: "Padaria p1" },
      { site: "guia.example.com", url: "https://guia.example.com/vila", title: "Guia" },
    ]);
    expect(answerMetaOf("Nada a ver.", found)).toBeNull();
    expect(answerMetaOf("::card[p1]", new Map())).toBeNull();
  });
});

describe("place_search", () => {
  const ctx = { orgId: "o", agentId: "a", runId: "r1" } as unknown as ToolContext;
  const GOOGLE = {
    places: [
      {
        displayName: { text: "La Boulange" },
        formattedAddress: "R. Domingos de Morais, 800 - Vila Mariana, São Paulo",
        location: { latitude: -23.587, longitude: -46.637 },
        rating: 4.6,
        userRatingCount: 2830,
        priceLevel: "PRICE_LEVEL_MODERATE",
        googleMapsUri: "https://maps.google.com/?cid=1",
        websiteUri: "https://laboulange.example.com/",
        photos: [{ name: "places/abc/photos/def" }],
        currentOpeningHours: { openNow: true },
      },
    ],
  };

  test("Google Places with its key: rating, price, photo by name, numbered p1; its cost is recorded", async () => {
    const asked: { url: string; headers: Record<string, string> }[] = [];
    const usage: Record<string, unknown>[] = [];
    const source = createPlaceToolSource({
      googlePlacesKey: "k",
      fetch: async (url, init) => {
        asked.push({ url, headers: init?.headers as Record<string, string> });
        return Response.json(GOOGLE);
      },
      usage: { recordExternalUsage: async (u) => usage.push(u) },
    });
    const [tool] = await source.tools(ctx);
    const out = await tool?.execute({ query: "padaria Vila Mariana" }, ctx);
    expect(asked[0]?.url).toBe("https://places.googleapis.com/v1/places:searchText");
    expect(asked[0]?.headers["x-goog-api-key"]).toBe("k");
    expect(out?.content).toContain("[p1] La Boulange");
    expect(out?.content).toContain("rating 4.6 (2830 reviews) · price $$ · open now · has a photo");
    expect(out?.data?.cards).toEqual([
      expect.objectContaining({
        id: "p1",
        kind: "place",
        title: "La Boulange",
        image: "gplaces:places/abc/photos/def",
        rating: 4.6,
        reviews: 2830,
        price: "$$",
        lat: -23.587,
        lng: -46.637,
        open: true,
        site: "laboulange.example.com",
      }),
    ]);
    expect(usage).toEqual([
      expect.objectContaining({ provider: "web", model: "google-places", costNanoUsd: 35_000_000 }),
    ]);
  });

  test("without a key, or when Google fails: OpenStreetMap, numbered after what the run was given", async () => {
    const source = createPlaceToolSource({
      googlePlacesKey: "k",
      fetch: async (url) =>
        url.startsWith("https://places.googleapis.com")
          ? new Response("quota", { status: 429 })
          : Response.json([
              {
                name: "Padaria Fiorella",
                display_name: "Padaria Fiorella, Rua Rodrigo Vieira, São Paulo",
                lat: "-23.59",
                lon: "-46.62",
                osm_type: "node",
                osm_id: 42,
                extratags: { website: "https://fiorella.example.com" },
              },
            ]),
    });
    const [tool] = await source.tools(ctx);
    await tool?.execute({ query: "x" }, ctx);
    const out = await tool?.execute({ query: "padaria" }, ctx);
    expect(out?.data).toMatchObject({ provider: "nominatim" });
    const [first] = (out?.data?.cards ?? []) as AnswerCard[];
    expect(first).toMatchObject({
      id: "p2",
      title: "Padaria Fiorella",
      url: "https://www.openstreetmap.org/node/42",
      website: "https://fiorella.example.com",
      lat: -23.59,
      lng: -46.62,
      rating: null,
    });
  });

  test("parsers keep only what is there", () => {
    expect(parseGooglePlaces({ places: [{ photos: [{ name: "../evil" }] }] })[0]).toMatchObject({
      title: "—",
      image: null,
      url: null,
    });
    expect(parseNominatim("nope")).toEqual([]);
  });
});

describe("numbering", () => {
  test("a run's ids go on from the cards its steps hold (a run that went on after a restart)", async () => {
    f = await setup();
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, f.handlers);
    const [run] = await f.db.select().from(schema.agentRuns);
    if (!run) throw new Error("no run");
    await addRunStep(f.db, run, "tool_result", { name: "place_search", data: { cards: [place("p1"), place("p7")] } });
    resetAnswerIds();
    expect(await nextAnswerIds(f.db, { orgId: f.org.id, runId: run.id }, "p", 2)).toEqual(["p8", "p9"]);
    expect(await nextAnswerIds(f.db, { orgId: f.org.id, runId: run.id }, "w", 1)).toEqual(["w1"]);
  });
});

describe("the reply", () => {
  const last = (req: ModelRequest) => JSON.stringify(req.messages.at(-1));
  const intro = "Encontrei boas padarias na Vila Mariana, tanto tradicionais quanto artesanais. ".repeat(4);

  test("is written live once it reads as the answer, and its message keeps the cards it names", async () => {
    const places = createPlaceToolSource({ fetch: async () => Response.json([]) });
    f = await setup({
      toolSources: [
        {
          name: "places-test",
          tools: async () => [
            {
              ...(await places.tools({} as ToolContext))[0],
              name: "place_search",
              execute: async (_input: Record<string, unknown>, ctx: ToolContext) => ({
                content: "[p1] La Boulange",
                data: { cards: [{ ...place("p1"), id: (await nextAnswerIds(ctx.db, ctx, "p", 1))[0] as string }] },
              }),
            } as never,
          ],
        },
      ],
      reply: (req) => {
        if (last(req).includes("tool_result"))
          return { chunks: [intro, "\n::card[p1]\n", "Ótima para croissants.\n::map[p1]\n::ca", "rd[p9]"] };
        return { chunks: [], toolUses: [{ name: "place_search", input: { query: "padaria Vila Mariana" } }] };
      },
    });
    const events: Record<string, unknown>[] = [];
    f.pubsub.subscribe(channelTopic(f.general.id), (e) => events.push(e as Record<string, unknown>));
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev padoca na vila mariana",
    });
    await drainOutbox(f.db, f.handlers);

    const drafts = events.filter((e) => e.type === "agent.draft");
    expect(drafts.length).toBeGreaterThan(0);
    // Put back together as the app does: each cut at `at`, then its words.
    let shown = "";
    const cards: string[] = [];
    for (const d of drafts) {
      for (const c of (d.cards as AnswerCard[] | undefined) ?? []) cards.push(c.id);
      if ((d.at as number) >= 0) shown = shown.slice(0, d.at as number) + (d.text as string);
    }
    const reply = (await listMessages(f.db, f.owner.id, f.org.id, f.general.id)).at(-1);
    expect(shown.trim()).toBe(reply?.body.trim() ?? "x");
    expect(cards).toEqual(["p1"]);
    expect(reply?.meta.cards).toEqual([expect.objectContaining({ id: "p1", title: "Padaria p1" })]);
    expect(reply?.meta.sources).toEqual([
      { site: "padaria-p1.example.com", url: "https://padaria-p1.example.com", title: "Padaria p1" },
    ]);
    // The no-card id is left out; the text keeps its line (the apps draw nothing for it).
    expect(reply?.body).toContain("::card[p9]");
  });

  test("a short line before a call never goes out live", async () => {
    f = await setup({
      reply: (req) =>
        last(req).includes("tool_result")
          ? { chunks: ["Pronto."] }
          : { chunks: ["Vou procurar."], toolUses: [{ name: "list_issues", input: {} }] },
    });
    const events: Record<string, unknown>[] = [];
    f.pubsub.subscribe(channelTopic(f.general.id), (e) => events.push(e as Record<string, unknown>));
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, f.handlers);
    expect(events.filter((e) => e.type === "agent.draft")).toEqual([]);
  });
});

describe("pictures and tiles", () => {
  afterEach(() => {
    forgetAnswerPictures();
    forgetMapTiles();
  });
  const PNG = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 64, 0, 0, 0, 64, 8, 6,
    0, 0, 0, 0, 0, 0, 0,
  ]);

  test("a page's own picture, read from its head", () => {
    expect(
      pagePictureOf(
        '<head><meta property="og:image" content="/img/a.jpg?x=1&amp;y=2"></head>',
        "https://a.example.com/p",
      ),
    ).toBe("https://a.example.com/img/a.jpg?x=1&y=2");
    expect(
      pagePictureOf('<meta name="twitter:image" content="http://b.example.com/i.png">', "https://a.example.com"),
    ).toBe("https://b.example.com/i.png");
    expect(pagePictureOf("<head></head>", "https://a.example.com")).toBeNull();
  });

  test("a place with no photo shows its site's picture; fetched once, kept", async () => {
    const asked: string[] = [];
    const deps = {
      resolveHost: async () => ["93.184.216.34"],
      fetch: async (url: string) => {
        asked.push(url);
        if (url.startsWith("https://padaria-p1.example.com"))
          return new Response('<html><head><meta property="og:image" content="https://cdn.example.com/f.png"></head>', {
            headers: { "content-type": "text/html" },
          });
        return new Response(PNG, { headers: { "content-type": "image/png" } });
      },
    };
    const card = place("p1");
    const got = await answerPicture("run:p1", card, deps);
    expect(got?.contentType).toBe("image/png");
    await answerPicture("run:p1", card, deps);
    expect(asked).toEqual(["https://padaria-p1.example.com/", "https://cdn.example.com/f.png"]);
    // A Google photo needs the key: none, no picture.
    expect(
      await answerPicture("run:p2", place("p2", { image: "gplaces:places/a/photos/b", website: null }), deps),
    ).toBeNull();
  });

  test("tiles: only real ones, from the service's address, kept; `off` turns maps off", async () => {
    expect(tileOf("3", "7", "7")).toEqual({ z: 3, x: 7, y: 7 });
    expect(tileOf("3", "8", "0")).toBeNull();
    expect(tileOf("3", "-1", "1")).toBeNull();
    expect(tileOf("20", "1", "1")).toBeNull();
    const asked: string[] = [];
    const deps = {
      fetch: async (url: string) => {
        asked.push(url);
        return new Response(PNG, { headers: { "content-type": "image/png" } });
      },
    };
    const tile = { z: 3, x: 1, y: 2 };
    expect(await mapTile(tile, deps)).not.toBeNull();
    await mapTile(tile, deps);
    expect(asked).toEqual(["https://tile.openstreetmap.org/3/1/2.png"]);
    expect(await mapTile(tile, { ...deps, template: "off" })).toBeNull();
  });
});
