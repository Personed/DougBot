import { afterEach, describe, expect, test } from "bun:test";
import { testConfig } from "@talos/config";
import { eq, schema } from "@talos/db";
import {
  bunDialSocket,
  createDougWallet,
  createRelayVoice,
  createRelayVoiceClient,
  type DialSocket,
  endLiveSession,
  type LiveVoiceDeps,
  openHouseRelay,
  type RelayVoiceDeps,
  relayWalletKey,
  startLiveSession,
} from "@talos/engine";
import {
  HOUSE_VOICE_MODEL,
  LIVE_VOICE_MODEL,
  LIVE_VOICE_NANO_USD_PER_SECOND,
  liveVoiceCost,
} from "@talos/providers/live-voice";
import { type Fixture, setup } from "../../../packages/engine/test/fixtures";
import type { WalletRelayServiceDeps } from "../src/routes/wallet-relay/kit";
import {
  relayHouseVoiceKey,
  type WalletVoiceSocketData,
  walletRelayVoiceSockets,
} from "../src/routes/wallet-relay/voice";
import { createWalletRelayPair, RELAY_URL, type WalletRelayPair } from "./wallet-relay-harness";

// The voices through TALOS's wallet relay (docs/adr/doug-0135-doug-wallet.md §8.2, §8.3), end to end: an installation's
// live voice opens its sessions at the relay over real sockets, the relay meters and charges them, and the installation
// records what the relay charged.

let pair: WalletRelayPair | null = null;
let f: Fixture | null = null;
let server: ReturnType<typeof Bun.serve> | null = null;
afterEach(async () => {
  server?.stop(true);
  server = null;
  await pair?.close();
  pair = null;
  await f?.close();
  f = null;
});

const tick = (ms = 20) => new Promise((done) => setTimeout(done, ms));
const until = async (check: () => Promise<boolean> | boolean, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!(await check()) && Date.now() < end) await tick(25);
};

/** The house voice's model at the relay, faked: what it got, and a way to play its events. */
function model() {
  const got: Record<string, unknown>[] = [];
  let on: { open(): void; message(d: string): void; close(): void } | null = null;
  return {
    got,
    dialled: () => on !== null,
    open: ((_url: string, key: string, handlers: NonNullable<typeof on>) => {
      if (key !== "house-empirio") throw new Error("wrong key");
      on = handlers;
      queueMicrotask(() => on?.open());
      return { send: (d: string) => got.push(JSON.parse(d)), close: () => queueMicrotask(() => on?.close()) };
    }) as RelayVoiceDeps["openHouse"],
    say: (event: object) => on?.message(JSON.stringify(event)),
  };
}

/** OpenAI at the relay, faked: the session endpoint and the relay's own sideband. */
function openai() {
  const asked: Record<string, unknown>[] = [];
  const sent: Record<string, unknown>[] = [];
  let on: { message(d: string): void; close(): void } | null = null;
  return {
    asked,
    sent,
    fetch: (async (url: string | URL, init?: RequestInit) => {
      if (!String(url).endsWith("/live/sessions")) return new Response("?", { status: 404 });
      asked.push(JSON.parse(String(init?.body)));
      return Response.json({ session: { id: "sess_relay" }, transport: { sdp: "v=0 answer" } }, { status: 201 });
    }) as typeof fetch,
    sideband: ((_url: string, key: string, handlers: NonNullable<typeof on>) => {
      if (key !== "house-openai") throw new Error("wrong key");
      on = handlers;
      return { send: (d: string) => sent.push(JSON.parse(d)), close: () => {} };
    }) as NonNullable<RelayVoiceDeps["openSideband"]>,
    emit: (event: object) => on?.message(JSON.stringify(event)),
  };
}

async function world(o: { houseVoice?: "on" | "off" } = {}) {
  f = await setup();
  const services: WalletRelayServiceDeps = {};
  pair = await createWalletRelayPair({
    credits: 1000,
    served: { "house-voice": () => true, "gpt-live": () => true },
    services,
  });
  const { relay, installation } = pair;
  const m = model();
  const ai = openai();
  const voice = createRelayVoice({
    db: relay.db,
    media: relay.media,
    charges: relay.charges,
    houseKey: relayHouseVoiceKey(
      testConfig({ WALLET_RELAY_HOUSE_VOICE: o.houseVoice ?? "on", EMPIRIO_API_KEY: "house-empirio" }),
    ),
    openaiKey: "house-openai",
    openHouse: m.open,
    openSideband: ai.sideband,
    fetch: ai.fetch,
    retryMs: 0,
  });
  services.voice = voice;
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
  const local = `http://127.0.0.1:${s.port}`;
  // The installation dials the relay's address; here that is this process's server.
  const dial: DialSocket = (url, headers, on) =>
    bunDialSocket(
      url.replace(new URL(RELAY_URL).origin.replace("https", "wss"), local.replace("http", "ws")),
      headers,
      on,
    );
  const client = createRelayVoiceClient(installation.client, dial);
  const wallet = createDougWallet({
    mode: "relay",
    db: f.db,
    media: installation.media,
    relay: installation.client,
    served: {},
  });
  const deps: LiveVoiceDeps = {
    db: f.db,
    pubsub: f.pubsub,
    keyWrapper: f.keyWrapper,
    keyWrappers: [f.keyWrapper],
    house: {
      apiKey: "",
      media: installation.media,
      open: client.openHouse,
      charge: async (session) => {
        const charged = await client.charged(session.orgId, session.id);
        if (charged?.credits == null) throw new Error("not yet");
        return { credits: charged.credits };
      },
      served: () => wallet.served("house-voice"),
    },
    gptLiveWallet: { wallet, apiKey: null, relay: client },
  };
  return { deps, m, ai, voice, client, local, relay, installation, fixture: f };
}

const relayRows = async (db: WalletRelayPair["relay"]["db"]) => db.select().from(schema.walletRelaySessions);

describe("the house voice through the relay", () => {
  test("frames pass both ways, the relay meters and charges, the installation records what it charged", async () => {
    const w = await world();
    const fx = w.fixture;
    const session = await startLiveSession(w.deps, fx.owner.id, fx.org.id, { kind: "sample", transports: ["relay"] });
    if (session.transport !== "relay") throw new Error(session.transport);
    const events: string[] = [];
    const audio: Uint8Array[] = [];
    const app = openHouseRelay(w.deps, session.ticket, {
      text: (t) => events.push(JSON.parse(t).type),
      binary: (pcm) => audio.push(pcm),
      close: () => {},
    });
    if (!app) throw new Error("no relay");
    await until(() => w.m.got.some((e) => e.type === "session.update"));
    expect(w.m.got[0]).toMatchObject({ type: "session.update" });
    w.m.say({ type: "session.created", session: { id: "sess_q" } });
    w.m.say({ type: "session.updated" });
    await until(() => events.includes("session.started"));
    // The person speaks, the voice answers: across two seconds.
    app.message(new Uint8Array([1, 2, 3, 4]));
    w.m.say({ type: "response.output_audio.delta", delta: Buffer.from([7, 7]).toString("base64") });
    await until(() => w.m.got.some((e) => e.type === "input_audio_buffer.append") && audio.length > 0);
    await tick(1100);
    app.message(new Uint8Array([5, 6, 7, 8]));
    await until(() => w.m.got.filter((e) => e.type === "input_audio_buffer.append").length === 2);
    app.message(JSON.stringify({ type: "session.close" }));

    await until(async () => (await relayRows(w.relay.db))[0]?.chargedAt != null);
    const [row] = await relayRows(w.relay.db);
    // Two seconds apart (three if the voice's answer crossed into the next second): never the installation's count.
    expect(row).toMatchObject({ service: "house-voice", key: session.id, credits: 1 });
    expect(row?.seconds).toBeGreaterThanOrEqual(2);
    expect(row?.seconds).toBeLessThanOrEqual(3);
    expect(w.relay.media.calls.filter((c) => c.startsWith("call qwen-live"))).toHaveLength(1);
    await until(async () => {
      const [r] = await fx.db
        .select()
        .from(schema.liveVoiceSessions)
        .where(eq(schema.liveVoiceSessions.id, session.id));
      return (r?.credits ?? 0) > 0;
    });
    const [mine] = await fx.db
      .select()
      .from(schema.liveVoiceSessions)
      .where(eq(schema.liveVoiceSessions.id, session.id));
    expect(mine).toMatchObject({ engine: "house", paidBy: "wallet", credits: 1 });

    // Another installation can't read it.
    const other = await w.relay.app.request("/instances", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ publicUrl: "https://other.example", version: "test" }),
    });
    const { id, secret } = (await other.json()) as { id: string; secret: string };
    const read = await w.relay.app.request(`/voice/sessions/${session.id}`, {
      headers: { authorization: `Bearer ${id}.${secret}`, "x-talos-org": fx.org.id },
    });
    expect(read.status).toBe(404);
  }, 60_000);

  test("off by default: other installations aren't offered the house voice, and its socket answers service_off", async () => {
    // The third review's meeting proof: the relay's meter would cut and bill a long call by an unmeasured cost, so the
    // relay serves the house voice only with `WALLET_RELAY_HOUSE_VOICE=on` (§8.2).
    expect(relayHouseVoiceKey(testConfig({ EMPIRIO_API_KEY: "house-empirio" }))).toBeNull();
    expect(relayHouseVoiceKey(testConfig({ WALLET_RELAY_HOUSE_VOICE: "on", EMPIRIO_API_KEY: "k" }))).toBe("k");
    expect(relayHouseVoiceKey(testConfig({ WALLET_RELAY_HOUSE_VOICE: "on" }))).toBeNull();
    const w = await world({ houseVoice: "off" });
    const fx = w.fixture;
    // This server still offers the house voice to its own workspaces (its key is set): the relay lists it not.
    expect(await w.relay.wallet.served("house-voice")).toBe(true);
    const listed = (await w.installation.client.services())?.services.map((x) => x.id);
    expect(listed).toContain("gpt-live");
    expect(listed).not.toContain("house-voice");
    const who = await w.installation.client.socket("voice/house", {
      org: fx.org.id,
      query: { key: crypto.randomUUID(), maxSeconds: "60" },
    });
    const res = await fetch(who.url.replace(/^wss?:\/\/[^/]+/, w.local), { headers: who.headers });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: "service_off" } });
    expect(w.m.dialled()).toBe(false);
    expect(await relayRows(w.relay.db)).toHaveLength(0);
  }, 60_000);

  test("an empty wallet is refused before the model is dialled", async () => {
    const w = await world();
    const fx = w.fixture;
    // What the relay says of its voices.
    expect((await w.installation.client.services())?.services).toEqual(
      expect.arrayContaining([
        { id: "house-voice", unit: "minute", model: HOUSE_VOICE_MODEL },
        { id: "gpt-live", costNanoUsd: 60 * LIVE_VOICE_NANO_USD_PER_SECOND, unit: "minute", model: LIVE_VOICE_MODEL },
      ]),
    );
    const who = await w.installation.client.socket("voice/house", {
      org: fx.org.id,
      query: { key: crypto.randomUUID(), maxSeconds: "60" },
    });
    const instanceId = who.headers.authorization?.replace("Bearer ", "").split(".")[0] ?? "";
    w.relay.media.credit(relayWalletKey(instanceId, fx.org.id), -1000);
    const res = await fetch(who.url.replace(/^wss?:\/\/[^/]+/, w.local), { headers: who.headers });
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ error: { code: "no_credit", params: { balance: 0 } } });
    expect(w.m.dialled()).toBe(false);
    // Without the installation's credentials, nothing.
    const anon = await fetch(who.url.replace(/^wss?:\/\/[^/]+/, w.local));
    expect(anon.status).toBe(401);
  }, 60_000);
});

describe("GPT-Live through the relay", () => {
  test("created at the relay, its sideband piped, metered and charged there, read back by the installation", async () => {
    const w = await world();
    const fx = w.fixture;
    const session = await startLiveSession(w.deps, fx.owner.id, fx.org.id, { kind: "sample", sdp: "v=0 offer" });
    if (session.transport !== "webrtc") throw new Error(session.transport);
    expect(session).toMatchObject({ sdp: "v=0 answer", maxSeconds: 30 });
    expect(w.ai.asked[0]).toMatchObject({
      session: { model: LIVE_VOICE_MODEL, delegation: { type: "client" } },
      transport: { type: "webrtc", sdp: "v=0 offer" },
    });
    const [mine] = await fx.db
      .select()
      .from(schema.liveVoiceSessions)
      .where(eq(schema.liveVoiceSessions.id, session.id));
    expect(mine).toMatchObject({ paidBy: "wallet", providerSessionId: "sess_relay" });

    // The installation's sideband reaches OpenAI's through the relay: its close goes there.
    await tick(300);
    await endLiveSession(w.deps, fx.owner.id, fx.org.id, session.id);
    await until(() => w.ai.sent.some((e) => e.type === "session.close"));
    expect(w.ai.sent).toEqual([{ type: "session.close" }]);
    w.ai.emit({ type: "session.usage", usage: { seconds: 20 } });
    w.ai.emit({ type: "session.closed", reason: "close_requested" });

    await until(async () => (await relayRows(w.relay.db))[0]?.chargedAt != null);
    const charges = await w.relay.db.select().from(schema.walletCharges);
    expect(charges).toEqual([expect.objectContaining({ service: "gpt-live", costNanoUsd: liveVoiceCost(20) })]);
    const credits = Math.ceil((liveVoiceCost(20) / 1e9) * 1000 * 1.15);
    await until(async () => {
      const [r] = await fx.db
        .select()
        .from(schema.liveVoiceSessions)
        .where(eq(schema.liveVoiceSessions.id, session.id));
      return (r?.credits ?? 0) > 0;
    });
    const [ended] = await fx.db
      .select()
      .from(schema.liveVoiceSessions)
      .where(eq(schema.liveVoiceSessions.id, session.id));
    expect(ended).toMatchObject({ seconds: 20, credits });
    const usage = await fx.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.model, LIVE_VOICE_MODEL));
    expect(usage.map((u) => u.billedTo)).toEqual(["wallet"]);
    // Nothing charged at the installation: a relay server never charges.
    expect(await fx.db.select().from(schema.walletCharges)).toHaveLength(0);
  }, 60_000);
});
