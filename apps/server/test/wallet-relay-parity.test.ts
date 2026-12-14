import { afterEach, describe, expect, test } from "bun:test";
import { createFakeGifs, createKeyedGifs, createMemoryBlobStore, createRelayedGifs } from "@talos/adapters";
import { eq, isNull, schema } from "@talos/db";
import {
  bunDialSocket,
  clearHouseLineCache,
  createBlobStoreResolver,
  createRelayVoice,
  createRelayVoiceClient,
  type DialSocket,
  openPhoneRelay,
  type PhoneDeps,
  type PhoneRelay,
  phoneLineView,
  phoneRelayWaiting,
  pollRelayPhoneCalls,
  relayWalletKey,
  requestPhoneCall,
  startPhoneCallerIdVerification,
  takeOverPhoneCall,
  walletRelayModelAccess,
} from "@talos/engine";
import { costNanoUsd } from "@talos/providers/catalog";
import { GEMINI_LIVE_MODEL } from "@talos/providers/live-voice";
import { type Fixture, setup } from "../../../packages/engine/test/fixtures";
import { walletRelayAiSettled } from "../src/routes/wallet-relay/ai";
import { WALLET_RELAY_GIFS_SEARCH_LIMIT } from "../src/routes/wallet-relay/gifs";
import type { WalletRelayDeps, WalletRelayServiceDeps } from "../src/routes/wallet-relay/kit";
import { pruneWalletRelayPhone, WALLET_RELAY_PHONE_ORPHAN_SECONDS } from "../src/routes/wallet-relay/phone";
import { type WalletVoiceSocketData, walletRelayVoiceSockets } from "../src/routes/wallet-relay/voice";
import { createWalletRelayPair, RELAY_URL, type WalletRelayPair } from "./wallet-relay-harness";

// The house services a self-hosted server gets from DougBot's wallet relay as DougBot's own server has them
// (docs/adr/doug-0135-doug-wallet.md, addendum 2026-12-11): GIFs, Mercury as the navigator, Gemini Live and the house
// phone line, each end to end between an installation's client and the relay's routes.

let pair: WalletRelayPair | null = null;
let f: Fixture | null = null;
let server: ReturnType<typeof Bun.serve> | null = null;
afterEach(async () => {
  clearHouseLineCache();
  server?.stop(true);
  server = null;
  await pair?.close();
  pair = null;
  await f?.close();
  f = null;
});

const ORG = "0193eeee-0000-4000-8000-00000000b2b2";
const tick = (ms = 20) => new Promise((done) => setTimeout(done, ms));
const until = async (check: () => Promise<boolean> | boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!(await check()) && Date.now() < end) await tick(25);
};

describe("GIFs through the relay", () => {
  test("free and bounded, only what the app sees of a GIF, never GIPHY's key or addresses; an own key wins", async () => {
    const giphy = createFakeGifs();
    pair = await createWalletRelayPair({ services: { gifs: { gifs: giphy } } });
    const { installation, relay } = pair;

    const services = await installation.client.services();
    expect(services?.capabilities?.gifs).toBe(true);

    const gifs = createRelayedGifs({ relay: installation.client, orgIdProvider: () => ORG });
    await until(() => gifs.available());
    expect(gifs.available()).toBe(true);
    const page = await gifs.search({ query: "party", rating: "pg", limit: 10, offset: 0 });
    expect(page.gifs.map((g) => g.id)).toEqual(["fakeFriday1", "fakeParty1"]);
    expect(JSON.stringify(page)).not.toMatch(/giphy|api_key|https?:/i);
    const file = await gifs.media("fakeParty1", "preview", "pg");
    expect(file?.contentType).toBe("image/gif");
    expect((await gifs.video?.("fakeParty1", "pg"))?.contentType).toBe("video/mp4");
    expect(await gifs.get("fakeWild1", "g")).toBeNull();

    // Nothing charged: no wallet row, no hold.
    expect(await relay.db.select().from(schema.walletCharges)).toHaveLength(0);

    // An installation's own key (or the one its owner added in Settings) answers first; the relay only stands in.
    const rendition = { url: "https://media0.giphy.com/media/mine1/200w.gif", width: "200", height: "113", size: "9" };
    const ownGiphy = (async () =>
      Response.json({
        data: [
          {
            type: "gif",
            id: "mine1",
            title: "Mine",
            rating: "g",
            images: {
              fixed_width: rendition,
              fixed_width_still: rendition,
              downsized: rendition,
              downsized_still: rendition,
            },
          },
        ],
        pagination: { total_count: 1, count: 1, offset: 0 },
        meta: { status: 200 },
      })) as unknown as typeof fetch;
    const keyed = createKeyedGifs({ key: () => "own-key", fetch: ownGiphy, fallback: gifs });
    expect((await keyed.search({ query: "party", rating: "g", limit: 5, offset: 0 })).gifs[0]?.id).toBe("mine1");
    const withoutKey = createKeyedGifs({ key: () => null, fetch: ownGiphy, fallback: gifs });
    expect((await withoutKey.search({ query: "party", rating: "g", limit: 5, offset: 0 })).gifs[0]?.id).toBe(
      "fakeFriday1",
    );

    // Searches past the minute's limit are refused (the relay's limit, per installation).
    const access = walletRelayModelAccess(installation.client);
    const key = await access.key();
    let refused = 0;
    for (let i = 0; i < WALLET_RELAY_GIFS_SEARCH_LIMIT.limit + 2; i++) {
      const res = await relay.app.request("/gifs/trending?limit=1", {
        headers: { authorization: `Bearer ${key}`, "x-dougbot-org": ORG },
      });
      await res.body?.cancel();
      if (res.status === 429) refused++;
    }
    expect(refused).toBeGreaterThan(0);
  });

  test("a relay without GIPHY says so, and the installation's GIFs read as off", async () => {
    pair = await createWalletRelayPair();
    expect((await pair.installation.client.services())?.capabilities?.gifs).toBe(false);
    const gifs = createRelayedGifs({ relay: pair.installation.client, orgIdProvider: () => ORG });
    await tick(50);
    expect(gifs.available()).toBe(false);
  });
});

describe("Mercury as the navigator through the relay", () => {
  test("advertised, sent to Inception on the house key without OpenRouter's fields, priced from the catalog", async () => {
    const calls: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
    const chunks = [
      { id: "m1", model: "mercury-3", choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] },
      { id: "m1", model: "mercury-3", choices: [], usage: { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 } },
    ];
    const providerFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(input instanceof Request ? input.url : input),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return new Response(`${chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("")}data: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    }) as typeof fetch;
    pair = await createWalletRelayPair({
      credits: 100_000,
      fetch: providerFetch,
      served: { navigator: () => true },
      services: { ai: { navigatorInceptionKey: "inception-house", navigatorModels: ["mercury-3"] } },
    });
    const services = await pair.installation.client.services();
    expect(services?.services.find((s) => s.id === "navigator")?.models).toEqual(["mercury-3"]);

    const access = walletRelayModelAccess(pair.installation.client);
    const key = await access.key();
    const res = await pair.relay.app.request(`/ai/navigator/${ORG}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        model: "mercury-3",
        stream: true,
        max_tokens: 500,
        usage: { include: true },
        provider: { sort: "throughput" },
        messages: [{ role: "user", content: "page" }],
      }),
    });
    expect(res.status).toBe(200);
    await res.text();
    await walletRelayAiSettled();
    const [call] = calls;
    expect(call?.url).toBe("https://api.inceptionlabs.ai/v1/chat/completions");
    expect(call?.headers.get("authorization")).toBe("Bearer inception-house");
    expect(call?.body.usage).toBeUndefined();
    expect(call?.body.provider).toBeUndefined();
    expect(call?.body.stream_options).toEqual({ include_usage: true });
    const wallet = relayWalletKey(key.split(".")[0] as string, ORG);
    const rows = await pair.relay.db.select().from(schema.walletCharges);
    // A million tokens in and a million out at Mercury 3's price in the catalog.
    const priced = costNanoUsd("mercury-3", {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
    expect(priced).toBeGreaterThan(0);
    expect(rows).toEqual([expect.objectContaining({ wallet, service: "navigator", costNanoUsd: priced })]);
  });
});

/** Gemini Live at the relay, faked: what it got, and a way to play its messages. */
function gemini() {
  const got: Record<string, unknown>[] = [];
  let on: { open(): void; message(d: string): void; close(): void } | null = null;
  return {
    got,
    open: ((_url: string, key: string, handlers: NonNullable<typeof on>) => {
      if (key !== "house-gemini") throw new Error("wrong key");
      on = handlers;
      queueMicrotask(() => on?.open());
      return { send: (d: string) => got.push(JSON.parse(d)), close: () => queueMicrotask(() => on?.close()) };
    }) as NonNullable<Parameters<typeof createRelayVoice>[0]["openGemini"]>,
    say: (event: object) => on?.message(JSON.stringify(event)),
  };
}

describe("Gemini Live through the relay", () => {
  test("the installation's socket reaches the house key's model, the relay pins its model and charges what it cost", async () => {
    const services: WalletRelayServiceDeps = {};
    pair = await createWalletRelayPair({ credits: 10_000, served: { "gemini-live": () => true }, services });
    const { relay, installation } = pair;
    const model = gemini();
    const voice = createRelayVoice({
      db: relay.db,
      media: relay.media,
      charges: relay.charges,
      houseKey: null,
      openaiKey: null,
      geminiKey: "house-gemini",
      openGemini: model.open,
      openHouse: (() => {
        throw new Error("no house voice here");
      }) as Parameters<typeof createRelayVoice>[0]["openHouse"],
      openSideband: null,
      retryMs: 0,
    });
    services.voice = voice;
    const listed = (await (
      await relay.app.request("/services", {
        headers: { authorization: `Bearer ${await walletRelayModelAccess(installation.client).key()}` },
      })
    ).json()) as { services: { id: string; model?: string }[] };
    expect(listed.services.find((s) => s.id === "gemini-live")?.model).toBe(GEMINI_LIVE_MODEL);
    expect(listed.services.some((s) => s.id === "house-voice")).toBe(false);

    const sockets = walletRelayVoiceSockets({
      db: relay.db,
      config: relay.config,
      charges: relay.charges,
      media: relay.media,
      wallet: relay.wallet,
      rateLimiter: relay.rateLimiter,
      services,
    });
    const s = Bun.serve<WalletVoiceSocketData>({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req, srv) {
        const path = new URL(req.url).pathname;
        if (sockets.matches(path)) return sockets.upgrade(req, srv);
        return new Response("not here", { status: 404 });
      },
      websocket: {
        open: (ws) => sockets.open(ws),
        message: (ws, raw) => sockets.message(ws, raw),
        close: (ws) => sockets.close(ws),
      },
    });
    server = s;
    const local = `ws://127.0.0.1:${s.port}`;
    const dial: DialSocket = (url, headers, on) =>
      bunDialSocket(url.replace(new URL(RELAY_URL).origin.replace("https", "wss"), local), headers, on);
    const client = createRelayVoiceClient(installation.client, dial);

    const heard: string[] = [];
    let closed = false;
    let opened = false;
    const socket = client.openGemini(
      "ignored",
      "ignored",
      {
        open: () => {
          opened = true;
        },
        message: (d) => heard.push(d),
        close: () => {
          closed = true;
        },
      },
      { orgId: ORG, sessionId: crypto.randomUUID(), maxSeconds: 600 },
    );
    await until(() => opened);
    socket.send(
      JSON.stringify({
        setup: {
          model: "models/anything-the-installation-wants",
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Puck" } } },
          },
          systemInstruction: { parts: [{ text: "Be brief." }] },
        },
      }),
    );
    await until(() => model.got.length > 0);
    // The relay's model, whatever the installation asked for.
    expect(model.got[0]).toMatchObject({ setup: { model: `models/${GEMINI_LIVE_MODEL}` } });
    model.say({ setupComplete: {} });
    await until(() => heard.length > 0);
    socket.send(JSON.stringify({ realtimeInput: { audio: { mimeType: "audio/pcm;rate=16000", data: "AAAA" } } }));
    // Something the installation's own session never sends ends it.
    model.say({
      serverContent: { turnComplete: true },
      usageMetadata: { promptTokenCount: 32_000, responseTokenCount: 32_000 },
    });
    await until(() => heard.length > 1);
    socket.send(JSON.stringify({ somethingElse: true }));
    await until(() => closed);

    const rows = () => relay.db.select().from(schema.walletRelaySessions);
    await until(async () => (await rows())[0]?.chargedAt != null);
    const [row] = await rows();
    expect(row).toMatchObject({ service: "gemini-live" });
    const charges = await relay.db.select().from(schema.walletCharges);
    expect(charges).toEqual([expect.objectContaining({ service: "gemini-live" })]);
    expect(charges[0]?.costNanoUsd).toBeGreaterThan(0);
  }, 30_000);
});

const HOUSE = "https://calls.house.test";
const HOUSE_TOKEN = "house-phone-secret-0123456789";

/** The house calling service, faked: what it was asked, and its recording. */
function callingService() {
  const asked: { path: string; body: Record<string, unknown> }[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.origin !== HOUSE) return new Response("?", { status: 404 });
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${HOUSE_TOKEN}`)
      return Response.json({ error: "no" }, { status: 401 });
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    asked.push({ path: url.pathname, body });
    if (url.pathname === "/line")
      return Response.json({
        from: "+15555550100",
        engines: ["gpt-live", "qwen"],
        capabilities: ["caller_id", "takeover_relay", "recording"],
      });
    if (url.pathname === "/call") return Response.json({ sid: "CA-house-1", from: "+15555550100" });
    if (url.pathname === "/caller-id/verify") return Response.json({ code: "123456", expiresInSeconds: 600 });
    if (url.pathname.endsWith("/takeover"))
      return Response.json({ wsUrl: "/call/CA-house-1/audio", token: "per-call-token", sampleRate: 16000 });
    if (url.pathname.endsWith("/end")) return Response.json({ ended: false });
    if (url.pathname === "/rec/CA-house-1.mp3")
      return new Response(new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3]), { headers: { "content-type": "audio/mpeg" } });
    return new Response("?", { status: 404 });
  }) as typeof globalThis.fetch;
  return { asked, fetch };
}

async function phoneWorld(credits = 5_000) {
  f = await setup({ rightHand: true });
  const house = callingService();
  pair = await createWalletRelayPair({
    credits,
    fetch: house.fetch,
    served: { "phone-call": () => true, "gpt-live": () => true },
    services: { phone: { houseLine: { url: HOUSE, token: HOUSE_TOKEN }, publicUrl: "https://relay.example" } },
  });
  const { installation } = pair;
  // Everything the installation got from the relay, to prove the house's address and token never reach it.
  const seen: string[] = [];
  let requests = 0;
  const relay: PhoneRelay = {
    url: RELAY_URL,
    served: async () => true,
    ready: async () => "ready",
    request: async (orgId, path, init) => {
      requests++;
      const res = await installation.client.request(path, {
        org: orgId,
        method: init.method,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        timeoutMs: init.timeoutMs,
      });
      const copy = res.clone();
      if ((res.headers.get("content-type") ?? "").includes("json")) seen.push(await copy.text());
      return res;
    },
  };
  const fx = f;
  const d: PhoneDeps = {
    db: fx.db,
    pubsub: fx.pubsub,
    keyWrapper: fx.keyWrapper,
    keyWrappers: [fx.keyWrapper],
    publicUrl: "https://self.example",
    media: null,
    charges: null,
    houseLine: null,
    relay,
    blobs: createBlobStoreResolver({ db: fx.db, keyWrappers: [fx.keyWrapper], platform: createMemoryBlobStore() }),
  };
  return { d, house, seen, requests: () => requests, fx, pair };
}

/** The calling service's hook at the relay, as it calls it: no bearer, the address's secret alone. */
const hook = (p: WalletRelayPair, url: unknown, body: object) => {
  const path = new URL(String(url)).pathname.replace("/api/wallet-relay/v1", "");
  return p.relay.app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
};

describe("the house phone line through the relay", () => {
  test("placed, held, reported to the relay, read back, charged once there; the house's address and token stay there", async () => {
    const w = await phoneWorld();
    const { fx, d, house } = w;
    const p = w.pair;
    const view = await phoneLineView(d, fx.owner.id, fx.org.id);
    expect(view).toMatchObject({ state: "ok", source: "house", hasHouseLine: true, fromNumber: "+15555550100" });
    expect(view.engines).toEqual(["gpt-live", "qwen"]);

    const placed = await requestPhoneCall(d, fx.owner.id, fx.org.id, {
      target: "other",
      to: "+55 11 99999-0101",
      name: "Sam",
      about: "a reunião de amanhã",
    });
    const asked = house.asked.find((a) => a.path === "/call");
    expect(asked?.body).toMatchObject({ to: "+5511999990101", engine: "gpt-live" });
    // The relay sized it by the wallet and reports go to the relay, never to the installation.
    expect(Number(asked?.body.maxSeconds)).toBeGreaterThanOrEqual(60);
    expect(String(asked?.body.report)).toMatch(/^https:\/\/relay\.example\/api\/wallet-relay\/v1\/phone-hooks\//);
    expect(JSON.stringify(asked?.body)).not.toContain("self.example");
    const [relayCall] = await p.relay.db.select().from(schema.walletRelayPhoneCalls);
    expect(relayCall).toMatchObject({ providerCallId: "CA-house-1", remoteOrgId: fx.org.id, engine: "gpt-live" });
    const holds = await p.relay.db.select().from(schema.walletRelayHolds);
    expect(holds).toEqual([expect.objectContaining({ id: relayCall?.id })]);
    const [mine] = await fx.db.select().from(schema.phoneCalls).where(eq(schema.phoneCalls.id, placed.call.id));
    expect(mine).toMatchObject({ providerCallId: relayCall?.id, relayEventSeq: 0, status: "calling" });

    // A wrong secret is refused; the right one needs no bearer (mounted before the relay's check).
    const wrong = String(asked?.body.events).replace(/\/[a-f0-9]{48}\/event$/, `/${"0".repeat(48)}/event`);
    expect((await hook(p, wrong, { type: "answered" })).status).toBe(404);
    expect((await hook(p, asked?.body.events, { type: "answered" })).status).toBe(200);
    expect((await hook(p, asked?.body.events, { type: "line", line: { who: "person", text: "Alô?" } })).status).toBe(
      200,
    );
    expect(await pollRelayPhoneCalls(d)).toBe(2);
    const [live] = await fx.db.select().from(schema.phoneCalls).where(eq(schema.phoneCalls.id, placed.call.id));
    expect(live).toMatchObject({ status: "live", relayEventSeq: 2, lines: [{ who: "person", text: "Alô?" }] });
    // Read again: nothing new, nothing applied twice.
    expect(await pollRelayPhoneCalls(d)).toBe(0);

    const report = {
      status: "ended",
      seconds: 125,
      lines: [
        { who: "agent", text: "Oi Sam, é sobre amanhã." },
        { who: "person", text: "Combinado." },
      ],
      recording: { path: "/rec/CA-house-1.mp3" },
    };
    expect((await hook(p, asked?.body.report, report)).status).toBe(200);
    // The calling service reporting again charges nothing more.
    expect((await hook(p, asked?.body.report, report)).status).toBe(200);
    const charges = await p.relay.db.select().from(schema.walletCharges);
    expect(charges).toEqual([
      expect.objectContaining({ wallet: relayCall?.wallet, service: "gpt-live", costNanoUsd: 241_666_667 }),
    ]);
    expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);

    expect(await pollRelayPhoneCalls(d)).toBe(1);
    const [ended] = await fx.db.select().from(schema.phoneCalls).where(eq(schema.phoneCalls.id, placed.call.id));
    expect(ended).toMatchObject({ status: "ended", seconds: 125, recordingMime: "audio/mpeg" });
    expect(ended?.credits).toBeGreaterThan(0);
    expect(ended?.lines).toHaveLength(2);

    // Idle: one query, no request to the relay.
    const before = w.requests();
    expect(await pollRelayPhoneCalls(d)).toBe(0);
    expect(w.requests()).toBe(before);

    // Never the house's address or token in anything the installation got.
    for (const text of w.seen) {
      expect(text).not.toContain(HOUSE_TOKEN);
      expect(text).not.toContain("calls.house.test");
    }
    // Another installation can't read this call.
    const other = await p.relay.app.request("/instances", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ publicUrl: "https://other.example", version: "test" }),
    });
    const { id, secret } = (await other.json()) as { id: string; secret: string };
    const read = await p.relay.app.request(`/phone/calls/${relayCall?.id}/events`, {
      headers: { authorization: `Bearer ${id}.${secret}`, "x-dougbot-org": fx.org.id },
    });
    expect(read.status).toBe(404);
  }, 30_000);

  test("an empty wallet: refused at the relay before the calling service is asked", async () => {
    const w = await phoneWorld(0);
    await expect(
      requestPhoneCall(w.d, w.fx.owner.id, w.fx.org.id, { target: "other", to: "+5511999990101", about: "oi" }),
    ).rejects.toMatchObject({ code: "phone.no_credits" });
    expect(w.house.asked.some((a) => a.path === "/call")).toBe(false);
    expect(await w.pair.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
  });

  test("the house voice: charged by the second from the wallet at the relay", async () => {
    const w = await phoneWorld();
    await w.fx.db
      .insert(schema.organizationSettings)
      .values({ orgId: w.fx.org.id, phoneEngine: "qwen" })
      .onConflictDoUpdate({ target: schema.organizationSettings.orgId, set: { phoneEngine: "qwen" } });
    await requestPhoneCall(w.d, w.fx.owner.id, w.fx.org.id, { target: "other", to: "+5511999990101", about: "oi" });
    const asked = w.house.asked.find((a) => a.path === "/call");
    expect(asked?.body.engine).toBe("qwen");
    expect((await hook(w.pair, asked?.body.report, { status: "ended", seconds: 90 })).status).toBe(200);
    expect(w.pair.relay.media.calls.filter((c) => c.startsWith("call qwen"))).toHaveLength(1);
    expect(await w.pair.relay.db.select().from(schema.walletCharges)).toHaveLength(0);
  });

  test("a call whose report never comes ends at the relay and here, and open calls never starve newer ones", async () => {
    const w = await phoneWorld();
    const { fx, d, house } = w;
    const p = w.pair;
    const placed = await requestPhoneCall(d, fx.owner.id, fx.org.id, {
      target: "other",
      to: "+5511999990101",
      about: "oi",
    });
    const asked = house.asked.find((a) => a.path === "/call");
    expect((await hook(p, asked?.body.events, { type: "answered" })).status).toBe(200);
    expect((await hook(p, asked?.body.events, { type: "line", line: { who: "person", text: "Alô?" } })).status).toBe(
      200,
    );
    const [relayCall] = await p.relay.db.select().from(schema.walletRelayPhoneCalls);
    const [mine] = await fx.db.select().from(schema.phoneCalls).where(eq(schema.phoneCalls.id, placed.call.id));
    if (!relayCall || !mine) throw new Error("no call");

    // Twenty calls from long ago that the relay answers with nothing new (200, no events, not ended): each ends here
    // past the give-up time on the first pass, and the newer call is read on the next.
    const hours = 3600_000;
    await fx.db.insert(schema.phoneCalls).values(
      Array.from({ length: 20 }, () => ({
        ...mine,
        id: crypto.randomUUID(),
        createdAt: new Date(Date.now() - 3 * hours),
        relayEventSeq: 2,
      })),
    );
    expect(await pollRelayPhoneCalls(d)).toBe(0);
    const open = await fx.db.select().from(schema.phoneCalls).where(isNull(schema.phoneCalls.endedAt));
    expect(open.map((c) => c.id)).toEqual([placed.call.id]);
    expect(await pollRelayPhoneCalls(d)).toBe(2);
    const [live] = await fx.db.select().from(schema.phoneCalls).where(eq(schema.phoneCalls.id, placed.call.id));
    expect(live).toMatchObject({ status: "live", relayEventSeq: 2, endedAt: null });
    expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(1);

    // The calling service's report never comes: past its size and half an hour, the relay closes it, lets its hold go
    // and says it's over, and it ends here as a call someone answered.
    await p.relay.db
      .update(schema.walletRelayPhoneCalls)
      .set({ createdAt: new Date(Date.now() - (relayCall.maxSeconds + WALLET_RELAY_PHONE_ORPHAN_SECONDS + 5) * 1000) })
      .where(eq(schema.walletRelayPhoneCalls.id, relayCall.id));
    expect(await pollRelayPhoneCalls(d)).toBe(1);
    const [ended] = await fx.db.select().from(schema.phoneCalls).where(eq(schema.phoneCalls.id, placed.call.id));
    expect(ended?.endedAt).not.toBeNull();
    expect(ended).toMatchObject({ status: "ended", lines: [{ who: "person", text: "Alô?" }] });
    const [closed] = await p.relay.db
      .select()
      .from(schema.walletRelayPhoneCalls)
      .where(eq(schema.walletRelayPhoneCalls.id, relayCall.id));
    expect(closed?.endedAt).not.toBeNull();
    expect(closed?.chargedAt).toBeNull();
    expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
    // A report that still comes late is charged, once.
    expect((await hook(p, asked?.body.report, { status: "ended", seconds: 60 })).status).toBe(200);
    expect(await p.relay.db.select().from(schema.walletCharges)).toHaveLength(1);
    expect(await fx.db.select().from(schema.phoneCalls).where(isNull(schema.phoneCalls.endedAt))).toHaveLength(0);
  }, 30_000);

  test("the relay saying a call ended closes it here even with no report; the relay's prune closes forgotten ones", async () => {
    const w = await phoneWorld();
    const { fx, d } = w;
    const p = w.pair;
    const first = await requestPhoneCall(d, fx.owner.id, fx.org.id, {
      target: "other",
      to: "+5511999990101",
      about: "a",
    });
    const [relayCall] = await p.relay.db.select().from(schema.walletRelayPhoneCalls);
    if (!relayCall) throw new Error("no call");
    // Ended at the relay with nothing reported (as a call the calling service refused late).
    await p.relay.db
      .update(schema.walletRelayPhoneCalls)
      .set({ endedAt: new Date(), status: "failed", chargedAt: new Date(), credits: 0 })
      .where(eq(schema.walletRelayPhoneCalls.id, relayCall.id));
    await p.relay.charges.release(relayCall.id);
    expect(await pollRelayPhoneCalls(d)).toBe(0);
    const [done] = await fx.db.select().from(schema.phoneCalls).where(eq(schema.phoneCalls.id, first.call.id));
    expect(done?.endedAt).not.toBeNull();
    expect(done?.status).toBe("failed");

    // The relay's own prune: a call past its size and grace closed with its hold let go, and a claim a dead process
    // left behind let go so the next report is charged.
    const second = await requestPhoneCall(d, fx.owner.id, fx.org.id, {
      target: "other",
      to: "+5511999990102",
      about: "b",
    });
    const [, other] = await p.relay.db
      .select()
      .from(schema.walletRelayPhoneCalls)
      .orderBy(schema.walletRelayPhoneCalls.createdAt);
    if (!other) throw new Error("no second call");
    const long = (other.maxSeconds + WALLET_RELAY_PHONE_ORPHAN_SECONDS + 5) * 1000;
    await p.relay.db
      .update(schema.walletRelayPhoneCalls)
      .set({ createdAt: new Date(Date.now() - long), chargedAt: new Date(Date.now() - 3600_000) })
      .where(eq(schema.walletRelayPhoneCalls.id, other.id));
    expect(await pruneWalletRelayPhone(p.relay as unknown as WalletRelayDeps)).toBe(1);
    const [pruned] = await p.relay.db
      .select()
      .from(schema.walletRelayPhoneCalls)
      .where(eq(schema.walletRelayPhoneCalls.id, other.id));
    expect(pruned?.endedAt).not.toBeNull();
    expect(pruned?.chargedAt).toBeNull();
    expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
    expect(await pollRelayPhoneCalls(d)).toBe(1);
    const [here] = await fx.db.select().from(schema.phoneCalls).where(eq(schema.phoneCalls.id, second.call.id));
    expect(here?.endedAt).not.toBeNull();
  }, 30_000);

  test("a number one workspace verified shows only on that workspace's calls, not another's on the same server", async () => {
    const w = await phoneWorld();
    const { fx, d, house } = w;
    await startPhoneCallerIdVerification(d, fx.owner.id, fx.org.id, "+55 11 98888-0000");
    const verify = house.asked.find((a) => a.path === "/caller-id/verify");
    expect((await hook(w.pair, verify?.body.report, { status: "verified" })).status).toBe(200);
    const place = async (org: string) => {
      const res = await w.pair.installation.client.request("phone/calls", {
        org,
        method: "POST",
        body: JSON.stringify({ to: "+12025550123", about: "oi", engine: "gpt-live", from: "+5511988880000" }),
        timeoutMs: 10_000,
      });
      expect(res.status).toBe(201);
      return house.asked.filter((a) => a.path === "/call").at(-1)?.body;
    };
    expect((await place(ORG))?.from).toBeUndefined();
    expect((await place(fx.org.id))?.from).toBe("+5511988880000");
  }, 30_000);

  test("caller ID verified through the relay, and a live take over through the relay's own audio socket", async () => {
    const w = await phoneWorld();
    const { fx, d, house } = w;
    const started = await startPhoneCallerIdVerification(d, fx.owner.id, fx.org.id, "+55 11 98888-0000");
    expect(started.code).toBe("123456");
    const verify = house.asked.find((a) => a.path === "/caller-id/verify");
    expect(String(verify?.body.report)).toMatch(
      /^https:\/\/relay\.example\/api\/wallet-relay\/v1\/phone-verify-hooks\//,
    );
    expect((await hook(w.pair, verify?.body.report, { status: "verified" })).status).toBe(200);
    expect(await pollRelayPhoneCalls(d)).toBe(1);
    const [phone] = await fx.db.select().from(schema.personPhones).where(eq(schema.personPhones.userId, fx.owner.id));
    expect(phone).toMatchObject({ number: "+5511988880000", verifyRelayId: null, verifyLineUrl: `${RELAY_URL}/phone` });
    expect(phone?.verifiedAt).not.toBeNull();

    // The verified number shows on the next call (to a destination outside Brazil, where it may).
    const placed = await requestPhoneCall(d, fx.owner.id, fx.org.id, {
      target: "other",
      to: "+12025550123",
      about: "oi",
    });
    expect(house.asked.find((a) => a.path === "/call")?.body.from).toBe("+5511988880000");

    // Take over: the installation's audio goes to the relay's socket, which alone knows the calling service's.
    const taken = await takeOverPhoneCall(d, fx.owner.id, fx.org.id, placed.call.id, { mode: "relay" });
    if (taken.transport !== "relay") throw new Error(taken.transport);
    let upstream: { url: string; token: string } | null = null;
    const bridge = openPhoneRelay(
      taken.ticket,
      { text() {}, binary() {}, close() {} },
      {
        openSocket: (url, token) => {
          upstream = { url, token };
          return { send() {}, close() {} };
        },
      },
    );
    expect(bridge).not.toBeNull();
    const relayed = upstream as { url: string; token: string } | null;
    expect(relayed?.url).toBe("wss://relay.example/api/wallet-relay/v1/phone/audio");
    expect(relayed?.token).toMatch(/^[a-f0-9]{48}$/);
    expect(phoneRelayWaiting(relayed?.token ?? "")).toBe(true);
    const houseSide: { url: string; token: string }[] = [];
    openPhoneRelay(
      relayed?.token ?? "",
      { text() {}, binary() {}, close() {} },
      {
        openSocket: (url, token) => {
          houseSide.push({ url, token });
          return { send() {}, close() {} };
        },
      },
    );
    expect(houseSide).toEqual([{ url: "wss://calls.house.test/call/CA-house-1/audio", token: "per-call-token" }]);
    bridge?.close();
  }, 30_000);
});
