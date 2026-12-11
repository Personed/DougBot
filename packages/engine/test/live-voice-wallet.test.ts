import { afterEach, describe, expect, test } from "bun:test";
import { createFakeZimMedia, type FakeZimMedia, type ZimMedia, ZimMediaError } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  CREDIT_NANO_USD,
  HOUSE_VOICE_NANO_USD_PER_TOKEN,
  LIVE_VOICE_MODEL,
  liveVoiceCost,
} from "@talos/providers/live-voice";
import {
  createDougWallet,
  createRelayVoice,
  createWalletCharges,
  endLiveSession,
  HOUSE_INSTRUCTIONS_MAX_CHARS,
  houseAnswerCost,
  houseFrame,
  houseSession,
  houseSessionUpdate,
  type LiveVoiceDeps,
  liveVoiceView,
  openKey,
  parseGptLiveRequest,
  RELAY_MUTE,
  RELAY_UNMUTE,
  RELAY_VOICE_LIMITS,
  type RelayVoiceDeps,
  relayMuteFrame,
  saveLiveVoiceKey,
  setLiveVoiceMonthlyCredits,
  startLiveSession,
  type WalletCharges,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/**
 * The voices through Doug Wallet (docs/adr/doug-0135-doug-wallet.md §8.2, §8.3): GPT-Live paid by the wallet on a
 * server that reaches it itself, and the wallet relay's side of both voices (its own metering, its charges, its sweep).
 */

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const tick = (ms = 20) => new Promise((done) => setTimeout(done, ms));
const until = async (check: () => Promise<boolean> | boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!(await check()) && Date.now() < end) await tick(25);
};

/**
 * A fake OpenAI: the session endpoint, what each session was asked for (body and headers), and the sessions hung up on
 * the REST route (`POST /live/sessions/{id}/hangup`, 200 with nothing).
 */
function openai() {
  const asked: { body: Record<string, unknown>; headers: Headers }[] = [];
  const hungUp: string[] = [];
  const fetch = (async (url: string | URL, init?: RequestInit) => {
    if (String(url).endsWith("/models/gpt-live-1")) return Response.json({ id: "gpt-live-1" });
    const hangup = /\/live\/sessions\/([^/]+)\/hangup$/.exec(String(url));
    if (hangup && init?.method === "POST") {
      hungUp.push(decodeURIComponent(hangup[1] ?? ""));
      return new Response(null, { status: 200 });
    }
    if (!String(url).endsWith("/live/sessions")) return new Response("?", { status: 404 });
    asked.push({ body: JSON.parse(String(init?.body)), headers: new Headers(init?.headers) });
    return Response.json(
      { session: { id: `sess_${asked.length}` }, transport: { sdp: "v=0 answer" } },
      { status: 201 },
    );
  }) as typeof globalThis.fetch;
  return { fetch, asked, hungUp };
}

/** A fake sideband: the last one opened, what was sent on it, and a way to play OpenAI's events. */
function sideband() {
  const sent: string[] = [];
  let on: { message(data: string): void; close(): void } | null = null;
  return {
    sent,
    opened: () => on !== null,
    open: ((_url: string, _key: string, handlers: NonNullable<typeof on>) => {
      on = handlers;
      return { send: (d: string) => sent.push(d), close: () => {} };
    }) as NonNullable<LiveVoiceDeps["openSideband"]>,
    emit: (event: object) => on?.message(JSON.stringify(event)),
  };
}

/** A wallet that pays GPT-Live on this server's own house key. */
function directWallet(credits: number) {
  const media = createFakeZimMedia({ credits });
  const charges = createWalletCharges({ db: f.db, media });
  const wallet = createDougWallet({
    mode: "direct",
    db: f.db,
    media,
    charges,
    served: { "gpt-live": () => true },
  });
  return { media, charges, wallet };
}

/** A minute of GPT-Live at the fake meter: 50,000,040 nano-USD × 1,000 credits a dollar × 1.15. */
const PER_MINUTE = 58;

describe("GPT-Live's payer", () => {
  test("the workspace's own key, then the owner's speech key, then the wallet, then nothing", async () => {
    f = await setup();
    const { fetch } = openai();
    const { wallet } = directWallet(1000);
    const gptLiveWallet = { wallet, apiKey: "house-openai", relay: null };
    const base = { db: f.db, keyWrapper: f.keyWrapper, keyWrappers: [f.keyWrapper], fetch };

    expect(await openKey({ ...base, gptLiveWallet }, f.org.id)).toMatchObject({
      paidBy: "wallet",
      key: "house-openai",
    });
    const shared = { ...base, gptLiveWallet, sharedOpenAiKey: async () => ({ key: "sk-shared", hint: "ared" }) };
    expect(await openKey(shared, f.org.id)).toEqual({ paidBy: "own", key: "sk-shared" });
    await saveLiveVoiceKey(shared, f.owner.id, f.org.id, "sk-proj-own-key-of-the-workspace-1234");
    expect(await openKey(shared, f.org.id)).toEqual({ paidBy: "own", key: "sk-proj-own-key-of-the-workspace-1234" });

    // No key and no wallet: off. An empty wallet: no credits.
    const f2 = f;
    f = await setup();
    await f2.close();
    await expect(
      openKey({ ...base, db: f.db, keyWrapper: f.keyWrapper, keyWrappers: [f.keyWrapper] }, f.org.id),
    ).rejects.toMatchObject({ code: "live_voice.off" });
    const empty = directWallet(0);
    await expect(
      openKey(
        { ...base, db: f.db, gptLiveWallet: { wallet: empty.wallet, apiKey: "house-openai", relay: null } },
        f.org.id,
      ),
    ).rejects.toMatchObject({ code: "live_voice.no_credits" });
  });
});

describe("GPT-Live paid by the wallet, on a server that reaches it itself", () => {
  function deps(
    w: ReturnType<typeof directWallet>,
    fetch: typeof globalThis.fetch,
    open: LiveVoiceDeps["openSideband"],
  ) {
    return {
      db: f.db,
      pubsub: f.pubsub,
      keyWrapper: f.keyWrapper,
      keyWrappers: [f.keyWrapper],
      fetch,
      openSideband: open,
      gptLiveWallet: { wallet: w.wallet, apiKey: "house-openai", relay: null },
    } satisfies LiveVoiceDeps;
  }

  async function message() {
    const [m] = await f.db
      .insert(schema.messages)
      .values({
        id: Bun.randomUUIDv7(),
        orgId: f.org.id,
        channelId: f.general.id,
        authorType: "agent",
        authorAgentId: f.agent.id,
        body: "O orçamento fechou em R$ 12 mil.",
      })
      .returning();
    if (!m) throw new Error("no message");
    return m;
  }

  test("refused without a minute's credits; bounded by them; charged once by its id; the usage is the wallet's", async () => {
    f = await setup();
    const ai = openai();
    const sb = sideband();
    // Less than a minute: refused before OpenAI is asked.
    const poor = directWallet(PER_MINUTE - 1);
    await expect(
      startLiveSession(deps(poor, ai.fetch, sb.open), f.owner.id, f.org.id, { kind: "sample", sdp: "v=0 offer" }),
    ).rejects.toMatchObject({ code: "live_voice.no_credits" });
    expect(ai.asked).toHaveLength(0);

    const w = directWallet(100);
    const d = deps(w, ai.fetch, sb.open);
    const m = await message();
    const session = await startLiveSession(d, f.owner.id, f.org.id, {
      kind: "listen",
      messageId: m.id,
      sdp: "v=0 offer",
    });
    if (session.transport !== "webrtc") throw new Error(session.transport);
    // 100 credits at 58 a minute: 103 seconds, under Ouvir's own 6 minutes.
    expect(session.maxSeconds).toBe(103);
    expect(ai.asked[0]?.headers.get("authorization")).toBe("Bearer house-openai");
    const [row] = await f.db.select().from(schema.liveVoiceSessions).where(eq(schema.liveVoiceSessions.id, session.id));
    expect(row?.paidBy).toBe("wallet");

    sb.emit({ type: "session.usage", usage: { seconds: 42 } });
    sb.emit({ type: "session.closed", reason: "close_requested" });
    await until(async () => (await f.db.select().from(schema.walletCharges)).length > 0);
    const charges = await f.db.select().from(schema.walletCharges);
    expect(charges).toHaveLength(1);
    expect(charges[0]).toMatchObject({
      wallet: f.org.id,
      service: "gpt-live",
      key: session.id,
      costNanoUsd: liveVoiceCost(42),
    });
    await until(async () => {
      const [r] = await f.db.select().from(schema.liveVoiceSessions).where(eq(schema.liveVoiceSessions.id, session.id));
      return (r?.credits ?? 0) > 0;
    });
    const [ended] = await f.db
      .select()
      .from(schema.liveVoiceSessions)
      .where(eq(schema.liveVoiceSessions.id, session.id));
    const credits = Math.ceil((liveVoiceCost(42) / 1e9) * 1000 * 1.15);
    expect(ended).toMatchObject({ seconds: 42, credits, costNanoUsd: credits * CREDIT_NANO_USD });
    const usage = await f.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.model, LIVE_VOICE_MODEL));
    expect(usage).toHaveLength(1);
    expect(usage[0]?.billedTo).toBe("wallet");
  });

  test("the month's limit for voice counts wallet-paid GPT-Live", async () => {
    f = await setup();
    const ai = openai();
    const w = directWallet(10_000);
    const d = deps(w, ai.fetch, null);
    await setLiveVoiceMonthlyCredits(d, f.owner.id, f.org.id, 100);
    await f.db.insert(schema.liveVoiceSessions).values({
      orgId: f.org.id,
      userId: f.owner.id,
      kind: "sample",
      voice: "marin",
      paidBy: "wallet",
      credits: 60,
      endedAt: new Date(),
    });
    // 40 left this month, and a minute costs 58.
    await expect(startLiveSession(d, f.owner.id, f.org.id, { kind: "sample", sdp: "v=0 offer" })).rejects.toMatchObject(
      { code: "live_voice.month_limit" },
    );
    expect(ai.asked).toHaveLength(0);
  });

  test("the view says who pays GPT-Live, and the minute's price with the wallet", async () => {
    f = await setup();
    const { fetch } = openai();
    const w = directWallet(500);
    const d = deps(w, fetch, null);
    expect((await liveVoiceView(d, f.owner.id, f.org.id)).gptLive).toEqual({
      paidBy: "wallet",
      perMinute: PER_MINUTE,
      balance: 500,
    });
    expect((await liveVoiceView(d, f.owner.id, f.org.id)).state).toBe("ok");
    await saveLiveVoiceKey(d, f.owner.id, f.org.id, "sk-proj-own-key-of-the-workspace-1234");
    expect((await liveVoiceView(d, f.owner.id, f.org.id)).gptLive.paidBy).toBe("own");
  });
});

// ─── The relay's side ────────────────────────────────────────────────────────

const INSTALLATION = "0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a";
const OTHER_INSTALLATION = "0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d";
const WALLET = "r_installation_workspace";

/** A fake house voice model at the relay: whether it was dialled, what it got, a way to play its frames. */
function model() {
  const got: string[] = [];
  let on: { open(): void; message(d: string): void; close(): void } | null = null;
  let closed = false;
  return {
    got,
    dialled: () => on !== null,
    closed: () => closed,
    open: ((_url: string, key: string, handlers: NonNullable<typeof on>) => {
      if (key !== "house-empirio") throw new Error("wrong key");
      on = handlers;
      queueMicrotask(() => on?.open());
      return { send: (d: string) => got.push(d), close: () => (closed = true) };
    }) as RelayVoiceDeps["openHouse"],
    say: (event: object) => on?.message(JSON.stringify(event)),
  };
}

function peer() {
  const got: string[] = [];
  let closed = false;
  return { got, closed: () => closed, send: (d: string) => got.push(d), close: () => (closed = true) };
}

const audioIn = JSON.stringify({ type: "input_audio_buffer.append", audio: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" });
const audioOut = { type: "response.output_audio.delta", delta: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" };

function relay(
  options: {
    credits?: number;
    media?: ZimMedia;
    clock?: { at: number };
    fetch?: typeof globalThis.fetch;
    sideband?: RelayVoiceDeps["openSideband"];
    openHouse?: RelayVoiceDeps["openHouse"];
    heartbeatMs?: number;
    /** The relay's house voice key: null where the relay doesn't serve it (`WALLET_RELAY_HOUSE_VOICE` off). */
    houseKey?: string | null;
  } = {},
) {
  const fake: FakeZimMedia = createFakeZimMedia({ credits: options.credits ?? 1000 });
  const media = options.media ?? fake;
  const charges: WalletCharges = createWalletCharges({ db: f.db, media: fake });
  const m = model();
  const clock = options.clock ?? { at: Date.now() };
  const voice = createRelayVoice({
    db: f.db,
    media,
    charges,
    houseKey: options.houseKey === undefined ? "house-empirio" : options.houseKey,
    openaiKey: "house-openai",
    openHouse: options.openHouse ?? m.open,
    openSideband: options.sideband ?? null,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    retryMs: 0,
    attachWaitMs: 200,
    ...(options.heartbeatMs ? { heartbeatMs: options.heartbeatMs } : {}),
    now: () => clock.at,
  });
  return { voice, fake, charges, model: m, clock };
}

const rowOf = async (key: string) =>
  (await f.db.select().from(schema.walletRelaySessions).where(eq(schema.walletRelaySessions.key, key)))[0];

describe("the house voice at the relay", () => {
  test("only houseSession's frames reach the model; billed the time it ran less muted spans; charged once by its key", async () => {
    f = await setup();
    const r = relay({ credits: 1000 });
    const key = crypto.randomUUID();
    const started = await r.voice.startHouse({ installationId: INSTALLATION, wallet: WALLET, key, maxSeconds: "60" });
    if (!started.ok) throw new Error(started.code);
    // The same key never opens a second session.
    expect(
      await r.voice.startHouse({ installationId: INSTALLATION, wallet: WALLET, key, maxSeconds: "60" }),
    ).toMatchObject({ ok: false, status: 409 });
    const installation = peer();
    const pipe = r.voice.openHouse(started.id, installation);
    if (!pipe) throw new Error("no pipe");
    // The session's first message, as TALOS's own `houseSession` builds it, sent before the model's socket opened:
    // held, then passed on.
    const setupFrame = JSON.stringify(
      houseSessionUpdate({
        instructions: "Você é a Ana.",
        voice: "luna",
        language: "pt-BR",
        delegate: true,
        speakFirst: true,
      }),
    );
    pipe.message(setupFrame);
    await tick();
    expect(r.model.got[0]).toBe(setupFrame);
    r.model.say({ type: "session.updated" });
    expect(installation.got).toEqual([JSON.stringify({ type: "session.updated" })]);

    // Ten seconds of a call: billed whether or not audio crossed (TALOS's own site bills the time it ran).
    for (let s = 0; s < 10; s++) {
      r.clock.at += 1000;
      pipe.message(audioIn);
    }
    // Muted for ten seconds: not billed, and its audio doesn't reach the model, but an answer made meanwhile is.
    pipe.message(JSON.stringify({ type: RELAY_MUTE }));
    r.clock.at += 5000;
    const before = r.model.got.length;
    pipe.message(audioIn);
    expect(r.model.got).toHaveLength(before);
    r.model.say({ type: "response.created" });
    r.clock.at += 3000;
    r.model.say({ type: "response.done" });
    r.clock.at += 2000;
    pipe.message(JSON.stringify({ type: RELAY_UNMUTE }));
    r.clock.at += 2000;
    pipe.message(audioIn);
    expect(r.model.got.at(-1)).toBe(audioIn);
    // Neither mute nor unmute is the model's.
    expect(r.model.got.some((g) => g.includes("relay.input_audio"))).toBe(false);
    pipe.close();
    expect(r.model.closed()).toBe(true);
    await until(async () => Boolean((await rowOf(key))?.chargedAt));
    const row = await rowOf(key);
    // 10 + 3 (answering while muted) + 2: 15 seconds at 20 a minute.
    expect(row).toMatchObject({ service: "house-voice", seconds: 15, credits: 5, wallet: WALLET });
    expect(r.fake.calls.filter((c) => c.startsWith("call qwen-live"))).toEqual([`call qwen-live ${WALLET}`]);
    // What it charged, only to the installation that opened it.
    expect(await r.voice.charged(INSTALLATION, key)).toEqual({ seconds: 15, credits: 5, unpaid: 0, ended: true });
    expect(await r.voice.charged(OTHER_INSTALLATION, key)).toBeNull();
  });

  test("driven by text and reconfigured for text answers: the frame is refused, and the time it ran is paid", async () => {
    f = await setup();
    // Was (the review's proof): every frame passed, text answers counted nothing, a session cost 0 however long.
    const r = relay({ credits: 20 });
    const key = crypto.randomUUID();
    const started = await r.voice.startHouse({ installationId: INSTALLATION, wallet: WALLET, key, maxSeconds: "3600" });
    if (!started.ok) throw new Error(started.code);
    const installation = peer();
    const pipe = r.voice.openHouse(started.id, installation);
    if (!pipe) throw new Error("no pipe");
    await tick();
    for (let s = 0; s < 30; s++) {
      r.clock.at += 1000;
      pipe.message(
        JSON.stringify({
          type: "conversation.item.create",
          item: { type: "message", role: "system", content: [{ type: "input_text", text: "Answer in text." }] },
        }),
      );
      // An answer every few seconds, as a voice answers (faster is refused: see the pace's own test).
      if (s % 4 === 0) pipe.message(JSON.stringify({ type: "response.create" }));
      r.model.say({ type: "response.output_text.delta", delta: "a long answer ".repeat(50) });
    }
    // A frame `houseSession` never sends: the session ends there, and reaches the model never.
    pipe.message(
      JSON.stringify({ type: "session.update", session: { type: "realtime", output_modalities: ["text"] } }),
    );
    expect(installation.closed()).toBe(true);
    expect(r.model.got.some((g) => g.includes("output_modalities"))).toBe(false);
    // Audio inside an item is refused the same way.
    expect(
      houseFrame(
        JSON.stringify({
          type: "conversation.item.create",
          item: { type: "message", role: "user", content: [{ type: "input_audio", audio: "AAAA" }] },
        }),
      ),
    ).toBeNull();
    expect(
      houseFrame(JSON.stringify({ type: "response.create", response: { output_modalities: ["text"] } })),
    ).toBeNull();
    await until(async () => Boolean((await rowOf(key))?.chargedAt));
    expect(await rowOf(key)).toMatchObject({ seconds: 30, credits: 10 });
    expect(r.fake.balanceOf(WALLET)).toBe(10);
  });

  test("an installation tells the relay of a call's mute, and only through the relay", () => {
    const mute = { type: "session.input_audio.mute" };
    expect(relayMuteFrame(true, "call", mute)).toBe(JSON.stringify({ type: RELAY_MUTE }));
    expect(relayMuteFrame(true, "call", { type: "session.input_audio.unmute" })).toBe(
      JSON.stringify({ type: RELAY_UNMUTE }),
    );
    // With the house key here there is no relay; Ouvir and samples are billed muted or not, as on TALOS's own site.
    expect(relayMuteFrame(false, "call", mute)).toBeNull();
    expect(relayMuteFrame(true, "sample", mute)).toBeNull();
    expect(relayMuteFrame(true, "call", { type: "session.close" })).toBeNull();
    // What it sends is a frame the relay takes, never one it refuses.
    expect(houseFrame(JSON.stringify({ type: RELAY_MUTE }))).toEqual({ kind: "mute" });
  });

  test("audio faster than real time costs its length", async () => {
    f = await setup();
    const r = relay({ credits: 1000 });
    const key = crypto.randomUUID();
    const started = await r.voice.startHouse({ installationId: INSTALLATION, wallet: WALLET, key, maxSeconds: "600" });
    if (!started.ok) throw new Error(started.code);
    const pipe = r.voice.openHouse(started.id, peer());
    await tick();
    // Two seconds of the voice's answer (24 kHz PCM16: 48,000 bytes a second) every wall-clock second, for ten.
    const twoSeconds = Buffer.alloc(96_000).toString("base64");
    for (let s = 0; s < 10; s++) {
      r.clock.at += 1000;
      r.model.say({ type: "response.output_audio.delta", delta: twoSeconds });
    }
    pipe?.close();
    await until(async () => Boolean((await rowOf(key))?.chargedAt));
    expect((await rowOf(key))?.seconds).toBe(20);
  });

  test("an empty wallet is refused before the model is dialled", async () => {
    f = await setup();
    const r = relay({ credits: 19 });
    const refused = await r.voice.startHouse({
      installationId: INSTALLATION,
      wallet: WALLET,
      key: crypto.randomUUID(),
      maxSeconds: "60",
    });
    expect(refused).toMatchObject({ ok: false, status: 402, code: "no_credit", params: { balance: 19 } });
    expect(r.model.dialled()).toBe(false);
    expect(await f.db.select().from(schema.walletRelaySessions)).toHaveLength(0);
  });

  test("it closes at what the wallet pays for", async () => {
    f = await setup();
    // 20 credits at 20 a minute: 60 seconds of audio.
    const r = relay({ credits: 20 });
    const key = crypto.randomUUID();
    const started = await r.voice.startHouse({ installationId: INSTALLATION, wallet: WALLET, key, maxSeconds: "600" });
    if (!started.ok) throw new Error(started.code);
    const installation = peer();
    const pipe = r.voice.openHouse(started.id, installation);
    await tick();
    for (let s = 0; s < 59; s++) {
      r.clock.at += 1000;
      pipe?.message(audioIn);
    }
    expect(installation.closed()).toBe(false);
    r.clock.at += 1000;
    r.model.say(audioOut);
    expect(installation.closed()).toBe(true);
    expect(r.model.closed()).toBe(true);
    await until(async () => Boolean((await rowOf(key))?.chargedAt));
    expect(await rowOf(key)).toMatchObject({ seconds: 60, credits: 20, maxSeconds: 60 });
  });

  test("a charge the wallet didn't take is tried again by the sweep, never twice", async () => {
    f = await setup();
    const fake = createFakeZimMedia({ credits: 1000 });
    let failures = 3;
    const flaky = {
      ...fake,
      catalog: () => fake.catalog(),
      chargeCall: (orgId: string, input: Parameters<ZimMedia["chargeCall"]>[1]) => {
        if (failures-- > 0) return Promise.reject(new Error("down"));
        return fake.chargeCall(orgId, input);
      },
    } as ZimMedia;
    const r = relay({ media: flaky, credits: 1000 });
    // The relay's balance reads go to its own fake wallet: give it the same credits.
    const key = crypto.randomUUID();
    const started = await r.voice.startHouse({ installationId: INSTALLATION, wallet: WALLET, key, maxSeconds: "60" });
    if (!started.ok) throw new Error(started.code);
    const pipe = r.voice.openHouse(started.id, peer());
    await tick();
    r.clock.at += 1000;
    pipe?.message(audioIn);
    pipe?.close();
    await until(() => failures < 0 || failures === 0);
    await tick(50);
    expect((await rowOf(key))?.chargedAt).toBeNull();
    expect(await r.voice.charged(INSTALLATION, key)).toMatchObject({ credits: null, ended: true });
    r.clock.at += 60_000;
    expect(await r.voice.sweep()).toBe(1);
    expect(await rowOf(key)).toMatchObject({ seconds: 1, credits: 1 });
    expect(await r.voice.sweep()).toBe(0);
    expect(fake.calls.filter((c) => c.startsWith("call qwen-live"))).toHaveLength(1);
  });

  test("a session a restart lost is ended with the seconds last written, and charged", async () => {
    f = await setup();
    const clock = { at: Date.now() };
    const before = relay({ credits: 1000, clock });
    const key = crypto.randomUUID();
    const started = await before.voice.startHouse({
      installationId: INSTALLATION,
      wallet: WALLET,
      key,
      maxSeconds: "120",
    });
    if (!started.ok) throw new Error(started.code);
    const pipe = before.voice.openHouse(started.id, peer());
    await tick();
    for (let s = 0; s < 20; s++) {
      clock.at += 1000;
      pipe?.message(audioIn);
    }
    await tick(50);
    // The process restarts: a new relay, the same database, well past the session's limit.
    const after = relay({ credits: 1000, clock });
    clock.at += 10 * 60_000;
    expect(await after.voice.sweep()).toBe(1);
    expect(await rowOf(key)).toMatchObject({ seconds: 15, credits: 5 });
    expect((await rowOf(key))?.endedAt).not.toBeNull();
  });
});

test("sixteen sessions at once on a one-minute wallet share that minute", async () => {
  f = await setup();
  // Was (the review's proof): each of the sixteen got the whole balance, 960 seconds for 20 credits.
  const r = relay({ credits: 20 });
  const made = await Promise.all(
    Array.from({ length: 16 }, () =>
      r.voice.startHouse({
        installationId: INSTALLATION,
        wallet: WALLET,
        key: crypto.randomUUID(),
        maxSeconds: "3600",
      }),
    ),
  );
  const rows = await f.db.select().from(schema.walletRelaySessions);
  expect(rows.reduce((sum, row) => sum + row.maxSeconds, 0)).toBeLessThanOrEqual(60);
  expect(made.filter((m) => m.ok)).toHaveLength(1);
  expect(made.filter((m) => !m.ok && m.code === "no_credit")).toHaveLength(15);
  // A GPT-Live session on the same wallet finds the minute taken too.
  expect(
    await r.voice.createGptLive({
      installationId: INSTALLATION,
      wallet: WALLET,
      body: {
        key: crypto.randomUUID(),
        maxSeconds: 60,
        safetyIdentifier: "0123456789abcdef0123456789abcdef",
        session: { model: LIVE_VOICE_MODEL, instructions: "x", audio: { output: { voice: "marin" } } },
        transport: { type: "webrtc", sdp: "v=0 offer" },
      },
    }),
  ).toMatchObject({ ok: false, status: 402 });
});

describe("GPT-Live at the relay", () => {
  const request = (over: Record<string, unknown> = {}) => ({
    key: crypto.randomUUID(),
    maxSeconds: 3600,
    safetyIdentifier: "0123456789abcdef0123456789abcdef",
    session: {
      model: LIVE_VOICE_MODEL,
      instructions: "Você é a Ana.",
      audio: { output: { voice: "marin" } },
      delegation: { type: "client" },
    },
    transport: { type: "webrtc", sdp: "v=0 offer" },
    ...over,
  });

  test("only the shape TALOS's apps send", () => {
    expect(parseGptLiveRequest(request())).toMatchObject({ voice: "marin", maxSeconds: 3600 });
    expect(parseGptLiveRequest(request({ maxSeconds: 99_999 }))?.maxSeconds).toBe(3600);
    expect(parseGptLiveRequest(request({ tools: [] }))).toBeNull();
    expect(parseGptLiveRequest(request({ key: "not-a-uuid" }))).toBeNull();
    const base = request();
    expect(parseGptLiveRequest({ ...base, session: { ...base.session, model: "gpt-4o" } })).toBeNull();
    expect(parseGptLiveRequest({ ...base, session: { ...base.session, tools: [{}] } })).toBeNull();
    expect(parseGptLiveRequest({ ...base, transport: { type: "websocket" } })).toBeNull();
    expect(
      parseGptLiveRequest({ ...base, session: { ...base.session, instructions: "x".repeat(100_001) } }),
    ).toBeNull();
  });

  test("created on the house key, pinned and bounded; metered on its own sideband; the attach pipe; charged once", async () => {
    f = await setup();
    const ai = openai();
    const sb = sideband();
    // 100 credits at 58 a minute: 103 seconds.
    const r = relay({ credits: 100, fetch: ai.fetch, sideband: sb.open });
    const body = request();
    const made = await r.voice.createGptLive({ installationId: INSTALLATION, wallet: WALLET, body });
    if (!made.ok) throw new Error(made.code);
    expect(made).toMatchObject({ status: 201, maxSeconds: 103 });
    expect(JSON.parse(made.body)).toMatchObject({ session: { id: "sess_1" } });
    const sent = ai.asked[0];
    expect(sent?.headers.get("authorization")).toBe("Bearer house-openai");
    expect(sent?.body).toEqual({
      session: {
        model: LIVE_VOICE_MODEL,
        instructions: "Você é a Ana.",
        audio: { output: { voice: "marin" } },
        delegation: { type: "client" },
      },
      transport: { type: "webrtc", sdp: "v=0 offer" },
    });
    // The person's id is the installation's, hashed with it: two servers' people never share one.
    const safety = sent?.headers.get("openai-safety-identifier");
    expect(safety).toMatch(/^[0-9a-f]{32}$/);
    expect(safety).not.toBe(body.safetyIdentifier);
    // Metered whether or not the installation attaches.
    expect(sb.opened()).toBe(true);

    expect(r.voice.attachGptLive(OTHER_INSTALLATION, "sess_1", peer())).toBeNull();
    const installation = peer();
    const pipe = r.voice.attachGptLive(INSTALLATION, "sess_1", installation);
    if (!pipe) throw new Error("no attach");
    sb.emit({ type: "session.delegation.created", delegation: { id: "d1" } });
    expect(installation.got).toHaveLength(1);
    pipe.message(JSON.stringify({ type: "session.commentary.append", content: "Já vejo." }));
    pipe.message(JSON.stringify({ type: "session.update", session: { model: "other" } }));
    expect(sb.sent).toEqual([JSON.stringify({ type: "session.commentary.append", content: "Já vejo." })]);

    sb.emit({ type: "session.usage", usage: { seconds: 40 } });
    sb.emit({ type: "session.closed", reason: "close_requested" });
    await until(async () => Boolean((await rowOf(body.key))?.chargedAt));
    expect(installation.closed()).toBe(true);
    const row = await rowOf(body.key);
    expect(row).toMatchObject({ service: "gpt-live", seconds: 40, providerSessionId: "sess_1", maxSeconds: 103 });
    const charges = await f.db.select().from(schema.walletCharges);
    expect(charges).toEqual([
      expect.objectContaining({ wallet: WALLET, service: "gpt-live", costNanoUsd: liveVoiceCost(40) }),
    ]);
    expect(await r.voice.charged(INSTALLATION, body.key)).toMatchObject({ seconds: 40, ended: true });
    // The same key again: refused, nothing more charged.
    expect(await r.voice.createGptLive({ installationId: INSTALLATION, wallet: WALLET, body })).toMatchObject({
      ok: false,
      status: 409,
    });
  });

  test("refused without a minute's credits, before OpenAI is asked", async () => {
    f = await setup();
    const ai = openai();
    const r = relay({ credits: PER_MINUTE - 1, fetch: ai.fetch });
    expect(
      await r.voice.createGptLive({ installationId: INSTALLATION, wallet: WALLET, body: request() }),
    ).toMatchObject({ ok: false, status: 402, code: "no_credit" });
    expect(ai.asked).toHaveLength(0);
  });

  test("a wallet service that doesn't answer: refused as an outage, even a full hour on an empty wallet", async () => {
    f = await setup();
    // Was (the review's proof): a balance that couldn't be read gave any wallet, even one nobody paid, its whole hour.
    const fake = createFakeZimMedia({ credits: 0 });
    const down = async () => {
      throw new Error("down");
    };
    const ai = openai();
    const voice = createRelayVoice({
      db: f.db,
      media: fake,
      charges: createWalletCharges({ db: f.db, media: { ...fake, balance: down } }),
      houseKey: "house-empirio",
      openaiKey: "house-openai",
      openHouse: model().open,
      openSideband: null,
      fetch: ai.fetch,
      retryMs: 0,
    });
    expect(
      await voice.createGptLive({
        installationId: INSTALLATION,
        wallet: "r_a_wallet_nobody_ever_paid",
        body: request(),
      }),
    ).toMatchObject({ ok: false, status: 503, code: "gpt_live_unavailable" });
    expect(
      await voice.startHouse({
        installationId: INSTALLATION,
        wallet: "r_other",
        key: crypto.randomUUID(),
        maxSeconds: "60",
      }),
    ).toMatchObject({ ok: false, status: 503, code: "house_voice_unavailable" });
    expect(ai.asked).toHaveLength(0);
    expect(await f.db.select().from(schema.walletRelaySessions)).toHaveLength(0);
  });

  test("the relay's line to OpenAI lost and OpenAI can't be asked: its whole limit, only once that limit has passed", async () => {
    f = await setup();
    const ai = openai();
    // OpenAI's hang-up doesn't answer: nothing is confirmed of this session.
    const unreachable = (async (url: string | URL, init?: RequestInit) =>
      /\/hangup$/.test(String(url)) ? Promise.reject(new Error("down")) : ai.fetch(url, init)) as typeof fetch;
    const opened: string[] = [];
    const sent: string[] = [];
    let lose: (() => void) | null = null;
    const open = ((url: string, _key: string, on: { message(d: string): void; close(): void }) => {
      opened.push(url);
      lose = on.close;
      return { send: (d: string) => sent.push(d), close: () => {} };
    }) as NonNullable<LiveVoiceDeps["openSideband"]>;
    const r = relay({ credits: 1000, fetch: unreachable, sideband: open });
    const body = request({ maxSeconds: 120 });
    const made = await r.voice.createGptLive({ installationId: INSTALLATION, wallet: WALLET, body });
    if (!made.ok) throw new Error(made.code);
    r.clock.at += 100_000;
    (lose as unknown as () => void)();
    await until(() => opened.length > 1, 3000);
    expect(opened.length).toBeGreaterThan(1);
    // Restarted before its limit, and OpenAI can't be reached: it waits, never charged a limit it may not have used.
    const refuse = ((url: string, _key: string, on: { message(d: string): void; close(): void }) => {
      opened.push(url);
      queueMicrotask(() => on.close());
      return { send: (d: string) => sent.push(d), close: () => {} };
    }) as NonNullable<LiveVoiceDeps["openSideband"]>;
    const after = relay({ credits: 1000, fetch: unreachable, sideband: refuse, clock: r.clock }).voice;
    expect(await after.sweep()).toBe(0);
    expect((await rowOf(body.key))?.endedAt).toBeNull();
    // Its limit passed with OpenAI still out of reach: closed there by its id (the hang-up unconfirmed, then a sideband
    // of its own) and charged the whole limit.
    r.clock.at += 10 * 60_000;
    const openedBefore = opened.length;
    expect(await after.sweep()).toBe(1);
    await until(() => opened.length > openedBefore + 1, 3000);
    expect(opened.at(-1)).toContain("/live/sessions/sess_1/attach");
    expect(await rowOf(body.key)).toMatchObject({ seconds: 120 });
    const [charge] = await f.db.select().from(schema.walletCharges);
    expect(charge?.costNanoUsd).toBe(liveVoiceCost(120));
  });

  test("a session settled by the clock is charged the time it ran, not OpenAI's last count", async () => {
    f = await setup();
    const ai = openai();
    const sb = sideband();
    const r = relay({ credits: 1000, fetch: ai.fetch, sideband: sb.open });
    const body = request({ maxSeconds: 120 });
    const made = await r.voice.createGptLive({ installationId: INSTALLATION, wallet: WALLET, body });
    if (!made.ok) throw new Error(made.code);
    sb.emit({ type: "session.usage", usage: { seconds: 10 } });
    r.clock.at += 90_000;
    sb.emit({ type: "session.closed", reason: "close_requested" });
    await until(async () => Boolean((await rowOf(body.key))?.chargedAt));
    expect(await rowOf(body.key)).toMatchObject({ seconds: 90 });
  });
});

// ─── Third review: what a session costs the house, a restart, calls at once, a refused charge ──────────────────

/** A house voice session at the relay, opened and its model's socket up. */
async function openSession(r: ReturnType<typeof relay>, maxSeconds = "3600") {
  const key = crypto.randomUUID();
  const started = await r.voice.startHouse({ installationId: INSTALLATION, wallet: WALLET, key, maxSeconds });
  if (!started.ok) throw new Error(started.code);
  const installation = peer();
  const pipe = r.voice.openHouse(started.id, installation);
  if (!pipe) throw new Error("no pipe");
  await tick();
  return { key, installation, pipe };
}

/** The model's end of an answer, with the usage it reports. */
const answerDone = (usage: { audioIn?: number; textIn?: number; audioOut?: number; textOut?: number }) => ({
  type: "response.done",
  response: {
    status: "completed",
    usage: {
      input_tokens_details: { audio_tokens: usage.audioIn ?? 0, text_tokens: usage.textIn ?? 0 },
      output_tokens_details: { audio_tokens: usage.audioOut ?? 0, text_tokens: usage.textOut ?? 0 },
    },
  },
});

describe("the house voice's meter and pace at the relay", () => {
  test("instructions past what houseSession builds are refused; the largest it builds pass", () => {
    // Was (the review's proof): 108,000 characters of instructions passed, re-read by the model on every answer.
    const update = (instructions: string) =>
      JSON.stringify({ type: "session.update", session: { type: "realtime", instructions } });
    expect(houseFrame(update("x".repeat(107_999)))).toBeNull();
    expect(houseFrame(update("x".repeat(HOUSE_INSTRUCTIONS_MAX_CHARS + 1)))).toBeNull();
    // The longest a session sends: its base cut at its own cap, the delegation line, and every instruction it adds.
    const sent: string[] = [];
    const session = houseSession(
      { instructions: "y".repeat(80_000), voice: "luna", language: "pt-BR", delegate: true, speakFirst: false },
      { upstream: (e) => sent.push(JSON.stringify(e)), event: () => {}, audio: () => {} },
    );
    session.open();
    for (let i = 0; i < 12; i++) session.command({ type: "session.instructions.append", content: "z".repeat(1800) });
    expect(sent).toHaveLength(13);
    for (const frame of sent) expect(houseFrame(frame)).toMatchObject({ kind: "command", command: "settings" });
    expect(Math.max(...sent.map((f) => f.length))).toBeGreaterThan(HOUSE_INSTRUCTIONS_MAX_CHARS - 2000);
  });

  test("lines and answers past houseSession's pace end the session", async () => {
    f = await setup();
    // Was (the review's proof): any number of 4,000-character lines and answers, with no rate or count.
    const r = relay({ credits: 1000 });
    const line = JSON.stringify({
      type: "conversation.item.create",
      item: { type: "message", role: "user", content: [{ type: "input_text", text: "y".repeat(4000) }] },
    });
    const lines = await openSession(r);
    for (let i = 0; i < RELAY_VOICE_LIMITS.items.burst; i++) lines.pipe.message(line);
    expect(lines.installation.closed()).toBe(false);
    lines.pipe.message(line);
    expect(lines.installation.closed()).toBe(true);
    expect(r.model.got.filter((g) => g === line)).toHaveLength(RELAY_VOICE_LIMITS.items.burst);

    const r2 = relay({ credits: 1000 });
    const answers = await openSession(r2);
    const ask = JSON.stringify({ type: "response.create" });
    for (let i = 0; i < RELAY_VOICE_LIMITS.answers.burst; i++) answers.pipe.message(ask);
    expect(answers.installation.closed()).toBe(false);
    answers.pipe.message(ask);
    expect(answers.installation.closed()).toBe(true);
    // At a voice's own pace, one every few seconds, the session goes on.
    const r3 = relay({ credits: 1000 });
    const calm = await openSession(r3);
    for (let i = 0; i < 40; i++) {
      r3.clock.at += 4000;
      calm.pipe.message(ask);
    }
    expect(calm.installation.closed()).toBe(false);
  });

  test("answers that cost the house more than the time are billed that cost's seconds, and closed at the hold", async () => {
    f = await setup();
    // 20 credits at 20 a minute: a session of 60 seconds held.
    const r = relay({ credits: 20 });
    const { key, installation } = await openSession(r);
    // A context filled at will: 30,000 text tokens read on an answer, at US$ 0.46 a million, is US$ 0.0138, 15.87
    // credits with the margin: 48 seconds at 20 a minute, after one second of time.
    r.clock.at += 1000;
    r.model.say(answerDone({ textIn: 30_000, audioOut: 10 }));
    expect(installation.closed()).toBe(false);
    r.clock.at += 1000;
    // The next one is past what the wallet holds: the session closes there.
    r.model.say(answerDone({ textIn: 30_000, audioOut: 10 }));
    expect(installation.closed()).toBe(true);
    expect(r.model.closed()).toBe(true);
    await until(async () => Boolean((await rowOf(key))?.chargedAt));
    const cost = 2 * (30_000 * HOUSE_VOICE_NANO_USD_PER_TOKEN.textIn + 10 * HOUSE_VOICE_NANO_USD_PER_TOKEN.audioOut);
    expect(await rowOf(key)).toMatchObject({ seconds: 60, credits: 20, maxSeconds: 60, costNanoUsd: cost });
  });

  test("one answer's cost in seconds, capped at the session's limit", async () => {
    f = await setup();
    const r = relay({ credits: 1000 });
    const { key, pipe } = await openSession(r, "600");
    r.clock.at += 1000;
    r.model.say(answerDone({ textIn: 30_000, audioOut: 10 }));
    r.clock.at += 1000;
    pipe.close();
    await until(async () => Boolean((await rowOf(key))?.chargedAt));
    const credits = ((30_000 * 460 + 10 * 3740) / 1e9) * 1000 * 1.15;
    expect((await rowOf(key))?.seconds).toBe(Math.ceil((credits / 20) * 60));
    expect(houseAnswerCost(JSON.stringify(answerDone({ textIn: 1000 })))).toBe(1000 * 460);
    expect(houseAnswerCost(JSON.stringify({ type: "response.created" }))).toBe(0);
  });

  test("a meeting's hour where the relay serves the house voice: at least its time, more by its cost, ended at the hold", async () => {
    // The third review's "R3-house-meeting" turned into what is now true. The relay serves the house voice to other
    // installations only with `WALLET_RELAY_HOUSE_VOICE=on` (§8.2), off until a long call is measured; on, this is the
    // documented rule. Its assumptions, unmeasured: a meeting's instructions (~10,000 text tokens) and the conversation
    // read again on every answer, its audio at 25 tokens a second with people talking half the time, an answer every
    // 15 seconds.
    f = await setup();
    const r = relay({ credits: 100_000 });
    const { key, installation } = await openSession(r, "3600");
    let endedAt = 0;
    let costCredits = 0;
    for (let s = 1; s <= 3600; s++) {
      r.clock.at += 1000;
      if (s % 15 === 0) {
        const usage = { textIn: 10_000, audioIn: Math.round(12.5 * s), audioOut: 60 };
        costCredits +=
          ((usage.textIn * HOUSE_VOICE_NANO_USD_PER_TOKEN.textIn +
            usage.audioIn * HOUSE_VOICE_NANO_USD_PER_TOKEN.audioIn +
            usage.audioOut * HOUSE_VOICE_NANO_USD_PER_TOKEN.audioOut) /
            1e9) *
          1000 *
          1.15;
        r.model.say(answerDone(usage));
        if (installation.closed()) {
          endedAt = s;
          break;
        }
      }
    }
    await until(async () => Boolean((await rowOf(key))?.chargedAt));
    const row = await rowOf(key);
    // Ended when what it owes (its cost plus the margin, in seconds at the minute's price) reached what it holds…
    expect(endedAt).toBeGreaterThan(0);
    expect((costCredits / 20) * 60).toBeGreaterThanOrEqual(3600);
    // …billed what it held, which is more than its time at the list price (at least that, by construction)…
    expect(row).toMatchObject({ seconds: 3600, credits: 1200 });
    expect(row?.credits).toBeGreaterThanOrEqual(Math.ceil((endedAt / 60) * 20));
    // …and never more than its cost plus the margin.
    expect(row?.credits).toBeLessThanOrEqual(Math.ceil(costCredits));
  });

  test("a relay that doesn't serve the house voice refuses it before anything is held or dialled", async () => {
    f = await setup();
    const r = relay({ credits: 1000, houseKey: null });
    expect(r.voice.houseServed()).toBe(false);
    const started = await r.voice.startHouse({
      installationId: INSTALLATION,
      wallet: WALLET,
      key: crypto.randomUUID(),
      maxSeconds: "600",
    });
    expect(started).toMatchObject({ ok: false, status: 404, code: "service_off" });
    expect(r.model.dialled()).toBe(false);
    expect(await f.db.select().from(schema.walletRelaySessions)).toHaveLength(0);
    expect(await f.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
  });

  test("a call whose answers cost less than its time is billed its time, as before", async () => {
    f = await setup();
    const r = relay({ credits: 1000 });
    const { key, pipe } = await openSession(r);
    // A minute of a call, four short answers: 2,000 text tokens of instructions, the audio heard and said.
    for (let s = 0; s < 60; s++) {
      r.clock.at += 1000;
      pipe.message(audioIn);
      if (s % 15 === 14) r.model.say(answerDone({ textIn: 2000, audioIn: 300, audioOut: 150 }));
    }
    pipe.close();
    await until(async () => Boolean((await rowOf(key))?.chargedAt));
    expect(await rowOf(key)).toMatchObject({ seconds: 60, credits: 20 });
  });
});

describe("a GPT-Live session the relay lost", () => {
  const request = (over: Record<string, unknown> = {}) => ({
    key: crypto.randomUUID(),
    maxSeconds: 600,
    safetyIdentifier: "0123456789abcdef0123456789abcdef",
    session: { model: LIVE_VOICE_MODEL, instructions: "Você é a Ana.", audio: { output: { voice: "marin" } } },
    transport: { type: "webrtc", sdp: "v=0 offer" },
    ...over,
  });

  /** A sideband that opens (OpenAI still has the session), or one OpenAI refuses (it doesn't). */
  function openingSideband() {
    const s = sideband();
    const open = ((url: string, key: string, on: Parameters<typeof s.open>[2]) => {
      const socket = s.open(url, key, on);
      queueMicrotask(() => (on as { open?: () => void }).open?.());
      return socket;
    }) as NonNullable<LiveVoiceDeps["openSideband"]>;
    return { ...s, open };
  }
  const refusingSideband = (() => {
    const opened: string[] = [];
    const open = ((url: string, _key: string, on: { close(): void }) => {
      opened.push(url);
      queueMicrotask(() => on.close());
      return { send: () => {}, close: () => {} };
    }) as NonNullable<LiveVoiceDeps["openSideband"]>;
    return { opened, open };
  })();

  test("a restart mid-call: attached again by its id, billed the time until the call ended", async () => {
    f = await setup();
    // Was (the branch's own test): a session alive at a deploy was charged its whole limit, however short the call.
    const ai = openai();
    const r = relay({ credits: 1000, fetch: ai.fetch, sideband: sideband().open });
    const body = request();
    const made = await r.voice.createGptLive({ installationId: INSTALLATION, wallet: WALLET, body });
    if (!made.ok) throw new Error(made.code);
    // The process goes; a minute and a half later another takes the session up at its next tick.
    r.clock.at += 90_000;
    const sb = openingSideband();
    const after = relay({ credits: 1000, fetch: ai.fetch, sideband: sb.open, clock: r.clock });
    expect(await after.voice.sweep()).toBe(0);
    expect(sb.opened()).toBe(true);
    expect((await rowOf(body.key))?.endedAt).toBeNull();
    // Watched again: the call ends 30 seconds later, and is billed its two minutes.
    r.clock.at += 30_000;
    sb.emit({ type: "session.closed", reason: "close_requested" });
    await until(async () => Boolean((await rowOf(body.key))?.chargedAt));
    expect(await rowOf(body.key)).toMatchObject({ seconds: 120 });
    const [charge] = await f.db.select().from(schema.walletCharges);
    expect(charge?.costNanoUsd).toBe(liveVoiceCost(120));
  });

  test("hung up at OpenAI when the relay came back: billed until OpenAI confirmed, never its limit", async () => {
    f = await setup();
    const ai = openai();
    const r = relay({ credits: 1000, fetch: ai.fetch, sideband: sideband().open });
    const body = request();
    const made = await r.voice.createGptLive({ installationId: INSTALLATION, wallet: WALLET, body });
    if (!made.ok) throw new Error(made.code);
    r.clock.at += 200_000;
    // The sideband won't open; the hang-up on OpenAI's REST route, never that sideband, confirms it is over.
    const after = relay({ credits: 1000, fetch: ai.fetch, sideband: refusingSideband.open, clock: r.clock });
    expect(await after.voice.sweep()).toBe(1);
    expect(ai.hungUp).toEqual(["sess_1"]);
    expect(await rowOf(body.key)).toMatchObject({ seconds: 200 });
    expect((await rowOf(body.key))?.maxSeconds).toBeGreaterThan(200);
  });

  test("R4: a sideband that fails after a deploy while OpenAI answers never ends the session unconfirmed", async () => {
    f = await setup();
    // Was: the API answering the key plus one failed attach read as "gone", the close sent on that same attach, and
    // a call still running went on uncharged. Now only OpenAI's hang-up settles it; until it answers, the clock runs.
    const ai = openai();
    const r = relay({ credits: 1000, fetch: ai.fetch, sideband: sideband().open });
    const body = request();
    const made = await r.voice.createGptLive({ installationId: INSTALLATION, wallet: WALLET, body });
    if (!made.ok) throw new Error(made.code);
    r.clock.at += 100_000;
    let hangupWorks = false;
    const hiccup = (async (url: string | URL, init?: RequestInit) =>
      /\/hangup$/.test(String(url)) && !hangupWorks
        ? new Response("busy", { status: 503 })
        : ai.fetch(url, init)) as typeof fetch;
    const after = relay({ credits: 1000, fetch: hiccup, sideband: refusingSideband.open, clock: r.clock });
    expect(await after.voice.sweep()).toBe(0);
    expect((await rowOf(body.key))?.endedAt).toBeNull();
    expect(await f.db.select().from(schema.walletCharges)).toHaveLength(0);
    // The next tick, three minutes on, hangs it up for real: billed until then.
    r.clock.at += 180_000;
    hangupWorks = true;
    expect(await after.voice.sweep()).toBe(1);
    expect(ai.hungUp).toEqual(["sess_1"]);
    expect(await rowOf(body.key)).toMatchObject({ seconds: 280 });
    const [charge] = await f.db.select().from(schema.walletCharges);
    expect(charge?.costNanoUsd).toBe(liveVoiceCost(280));
  });

  test("a key OpenAI refuses says nothing of a session: it waits for its limit, never billed as gone", async () => {
    f = await setup();
    const ai = openai();
    const r = relay({ credits: 1000, fetch: ai.fetch, sideband: sideband().open });
    const body = request();
    const made = await r.voice.createGptLive({ installationId: INSTALLATION, wallet: WALLET, body });
    if (!made.ok) throw new Error(made.code);
    r.clock.at += 200_000;
    // The sideband won't open and the hang-up answers 401 to the house key: the relay can't tell whether the call goes on.
    const refused = (async (url: string | URL, init?: RequestInit) =>
      /\/hangup$/.test(String(url)) ? new Response("no", { status: 401 }) : ai.fetch(url, init)) as typeof fetch;
    const after = relay({ credits: 1000, fetch: refused, sideband: refusingSideband.open, clock: r.clock });
    expect(await after.voice.sweep()).toBe(0);
    expect((await rowOf(body.key))?.endedAt).toBeNull();
  });

  test("a sideband that never opened at the relay: taken up by the sweep, billed the time it ran", async () => {
    f = await setup();
    const ai = openai();
    // The relay's own line to OpenAI never opens: the session leaves the process after its tries.
    const opened: string[] = [];
    const never = ((url: string, _key: string, on: { close(): void }) => {
      opened.push(url);
      queueMicrotask(() => on.close());
      return { send: () => {}, close: () => {} };
    }) as NonNullable<LiveVoiceDeps["openSideband"]>;
    const r = relay({ credits: 1000, fetch: ai.fetch, sideband: never });
    const body = request();
    const made = await r.voice.createGptLive({ installationId: INSTALLATION, wallet: WALLET, body });
    if (!made.ok) throw new Error(made.code);
    await until(() => opened.length >= 4, 9000);
    await tick(50);
    // Its heartbeat stopped; a minute and a half later the sweep finds OpenAI answering and no sideband to open.
    r.clock.at += 90_000;
    expect(await r.voice.sweep()).toBe(1);
    expect(await rowOf(body.key)).toMatchObject({ seconds: 90 });
  }, 20_000);

  test("a session another live process watches is left alone", async () => {
    f = await setup();
    const ai = openai();
    const r = relay({ credits: 1000, fetch: ai.fetch, sideband: sideband().open, heartbeatMs: 10 });
    const body = request();
    const made = await r.voice.createGptLive({ installationId: INSTALLATION, wallet: WALLET, body });
    if (!made.ok) throw new Error(made.code);
    r.clock.at += 5 * 60_000;
    // The watching process renews its heartbeat: another process's sweep doesn't touch it.
    await tick(60);
    const other = openingSideband();
    const second = relay({ credits: 1000, fetch: ai.fetch, sideband: other.open, clock: r.clock });
    expect(await second.voice.sweep()).toBe(0);
    expect(other.opened()).toBe(false);
    expect((await rowOf(body.key))?.endedAt).toBeNull();
  });
});

test("a house voice charge the wallet service refuses for good is parked, and holds nothing", async () => {
  f = await setup();
  // Was: tried three times and by every sweep for good, its hold counted against the workspace for good.
  const fake = createFakeZimMedia({ credits: 1000 });
  let tried = 0;
  const refusing = {
    ...fake,
    catalog: () => fake.catalog(),
    chargeCall: () => {
      tried++;
      return Promise.reject(new ZimMediaError("refused", 422, "invalid_request"));
    },
  } as ZimMedia;
  const r = relay({ media: refusing, credits: 1000 });
  const { key, pipe } = await openSession(r, "600");
  r.clock.at += 30_000;
  pipe.message(audioIn);
  pipe.close();
  await until(async () => Boolean((await rowOf(key))?.failedAt));
  expect(await rowOf(key)).toMatchObject({ heldCredits: 0, chargedAt: null });
  expect(await r.charges.available(WALLET)).toBe(1000);
  r.clock.at += 60_000;
  expect(await r.voice.sweep()).toBe(0);
  expect(tried).toBe(1);
});

test("on a server that reaches the wallet itself, GPT-Live sessions at once share the balance", async () => {
  f = await setup();
  // Was (the review's finding G): each session was sized by the plain balance, so each got all of it.
  const ai = openai();
  const w = directWallet(100);
  const d = {
    db: f.db,
    pubsub: f.pubsub,
    keyWrapper: f.keyWrapper,
    keyWrappers: [f.keyWrapper],
    fetch: ai.fetch,
    openSideband: null,
    gptLiveWallet: { wallet: w.wallet, apiKey: "house-openai", relay: null },
  } satisfies LiveVoiceDeps;
  const made = await Promise.allSettled(
    Array.from({ length: 4 }, () => startLiveSession(d, f.owner.id, f.org.id, { kind: "sample", sdp: "v=0 offer" })),
  );
  // A sample holds its 30 seconds (29 credits at 58 a minute): two fit in 100 with a minute's credits left to start.
  const ok = made.filter((m) => m.status === "fulfilled");
  expect(ok).toHaveLength(2);
  expect(made.filter((m) => m.status === "rejected")).toHaveLength(2);
  const holds = await f.db.select().from(schema.walletRelayHolds);
  expect(holds.reduce((sum, h) => sum + h.credits, 0)).toBeLessThanOrEqual(100);
  expect(holds).toHaveLength(2);
  expect(await w.charges.available(f.org.id)).toBe(100 - 58);
  // The hold is over when the charge is written: the unsent charge counts in its place.
  const first = ok[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof startLiveSession>>>;
  await endLiveSession(d, f.owner.id, f.org.id, first.value.id as string);
  await until(async () => (await f.db.select().from(schema.walletRelayHolds)).length === 1);
  expect(await f.db.select().from(schema.walletRelayHolds)).toHaveLength(1);
  expect(await f.db.select().from(schema.walletCharges)).toHaveLength(1);
});
