import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createFakeVoiceOut,
  createMemoryBlobStore,
  createMemoryPubSub,
  DEFAULT_VOICE_OUT,
  type SpeechEngine,
  SpeechError,
  VOICE_OUT_FAST_MODEL,
  VOICE_OUT_MODEL,
  VOICE_OUT_NANO_USD_PER_CHAR,
  WalletRelayError,
} from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  acceptVoiceClip,
  createBlobStoreResolver,
  createDougWallet,
  createLocalKeyWrapper,
  createOrganization,
  createSpeechSettings,
  createWalletSpeechEngine,
  createWalletVoiceOut,
  type DougWallet,
  relayWalletKey,
  transcribeVoiceClip,
  VOICE_MAX_BYTES,
  voiceOn,
} from "@talos/engine";
import { whatsappVoiceOut } from "../src/routes/app/context";
import type { WalletRelaySpeechDeps } from "../src/routes/wallet-relay/speech";
import { createWalletRelayPair, type WalletRelayPair } from "./wallet-relay-harness";

// Speech paid by Doug Wallet (docs/adr/doug-0135-doug-wallet.md §8.6): the relay transcribes with its own engines and
// makes voice notes with its own key, charging the workspace's wallet by what it measured; an installation with no
// engine of its own hears through it while its wallet pays.

let pair: WalletRelayPair | null = null;
const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await pair?.close();
  pair = null;
  while (closers.length > 0) await closers.pop()?.();
});

const ORG = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
const OTHER_ORG = "0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c";
/** US$ 3.60 an hour: a million nano-USD a second. */
const PER_HOUR = 3_600_000_000;

/** A relay engine: each call takes the next answer; an Error is thrown. */
function relayEngine(
  ...answers: (string | Error)[]
): SpeechEngine & { calls: number; terms: string[][]; heard: { audio: Uint8Array; contentType: string }[] } {
  const terms: string[][] = [];
  const heard: { audio: Uint8Array; contentType: string }[] = [];
  const engine = {
    id: "groq" as const,
    model: "whisper-fake",
    nanoUsdPerHour: PER_HOUR,
    minBilledSeconds: 10,
    calls: 0,
    terms,
    heard,
    async file(input: { terms: string[]; audio: Uint8Array; contentType: string }) {
      engine.calls++;
      terms.push(input.terms);
      heard.push({ audio: input.audio, contentType: input.contentType });
      const next = answers.shift() ?? "";
      if (next instanceof Error) throw next;
      return { text: next };
    },
  };
  return engine;
}

async function relayPair(
  o: {
    engines?: SpeechEngine[];
    seconds?: number;
    credits?: number;
    voice?: boolean;
    slot?: boolean;
    /** ffmpeg's own decoding, in place of the fake's fixed length. */
    ffmpeg?: boolean;
    prepare?: WalletRelaySpeechDeps["prepare"];
    decodes?: WalletRelaySpeechDeps["decodes"];
  } = {},
) {
  const voiceOut = createFakeVoiceOut();
  const speech: WalletRelaySpeechDeps = {
    engines: () => o.engines ?? [relayEngine("olá")],
    voiceOut: o.voice === false ? null : voiceOut,
    ...(o.decodes ? { decodes: o.decodes } : {}),
    ...(o.ffmpeg
      ? {}
      : o.prepare
        ? { prepare: o.prepare }
        : {
            prepare: async (audio: Uint8Array) => ({
              ok: true as const,
              seconds: o.seconds ?? 30,
              audio,
              contentType: "audio/ogg" as const,
            }),
          }),
  };
  pair = await createWalletRelayPair({
    served: { speech: () => (o.engines ?? [1]).length > 0, tts: () => o.voice !== false },
    ...(o.slot === false ? {} : { services: { speech } }),
  });
  // Register, then give the workspace's relayed wallet its credits.
  await pair.installation.client.services();
  const [row] = await pair.relay.db.select().from(schema.walletRelayInstallations);
  const installationId = row?.id ?? "";
  if (o.credits) pair.relay.media.credit(relayWalletKey(installationId, ORG), o.credits);
  const wallet = createDougWallet({
    mode: "relay",
    db: pair.installation.db,
    media: pair.installation.media,
    relay: pair.installation.client,
    served: {},
  });
  return { pair, voiceOut, wallet, installationId };
}

/** A transcription request as the wallet's engine sends it. */
async function transcribeBody(o: { bytes?: Uint8Array; type?: string; terms?: unknown; language?: string } = {}) {
  const form = new FormData();
  form.set(
    "audio",
    new Blob([(o.bytes ?? new Uint8Array(32 * 1024).fill(1)) as Uint8Array<ArrayBuffer>], {
      type: o.type ?? "audio/ogg",
    }),
    "audio",
  );
  form.set("type", o.type ?? "audio/ogg");
  if (o.terms !== undefined) form.set("terms", JSON.stringify(o.terms));
  if (o.language) form.set("language", o.language);
  const encoded = new Request("http://form.local/", { method: "POST", body: form });
  const contentType = encoded.headers.get("content-type") ?? "";
  return { body: new Uint8Array(await encoded.arrayBuffer()), contentType };
}

const charges = (p: WalletRelayPair) => p.relay.db.select().from(schema.walletCharges);

describe("POST speech/transcribe", () => {
  test("transcribes with the relay's engine and charges by the length it measured", async () => {
    const { pair: p } = await relayPair({ credits: 100, seconds: 30 });
    const res = await p.installation.client.request("speech/transcribe", {
      method: "POST",
      org: ORG,
      ...(await transcribeBody({ terms: ["Ada", "Marina"], language: "pt" })),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ text: "olá", engine: "groq", model: "whisper-fake", seconds: 30 });
    const rows = await charges(p);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.service).toBe("speech");
    expect(rows[0]?.costNanoUsd).toBe(30_000_000);
  });

  test("a short recording is charged the engine's minimum seconds", async () => {
    const { pair: p } = await relayPair({ credits: 100, seconds: 3 });
    const res = await p.installation.client.request("speech/transcribe", {
      method: "POST",
      org: ORG,
      ...(await transcribeBody()),
    });
    expect(res.status).toBe(200);
    expect((await charges(p))[0]?.costNanoUsd).toBe(10_000_000);
  });

  test("402 with nothing transcribed when the wallet can't pay", async () => {
    const engine = relayEngine("olá");
    const { pair: p } = await relayPair({ engines: [engine] });
    const res = await p.installation.client.request("speech/transcribe", {
      method: "POST",
      org: ORG,
      ...(await transcribeBody()),
    });
    expect(res.status).toBe(402);
    expect((await WalletRelayError.from(res)).code).toBe("no_credit");
    expect(engine.calls).toBe(0);
    expect(await charges(p)).toHaveLength(0);
  });

  test("a recording the wallet can't cover is refused before any engine hears it", async () => {
    // An hour at US$ 3.60 is 4,140 credits with the margin: a wallet with one credit for the first check, and no more.
    const engine = relayEngine("olá");
    const { pair: p } = await relayPair({ engines: [engine], credits: 50, seconds: 3600 });
    const res = await p.installation.client.request("speech/transcribe", {
      method: "POST",
      org: ORG,
      ...(await transcribeBody()),
    });
    expect(res.status).toBe(402);
    const refusal = await WalletRelayError.from(res);
    expect(refusal.code).toBe("no_credit");
    expect(refusal.balance).toBe(50);
    expect(engine.calls).toBe(0);
    expect(await charges(p)).toHaveLength(0);
    expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
  });

  test("what a recording can cost is held while it is heard, and let go once its charge is written", async () => {
    let heldMeanwhile = -1;
    let relay: WalletRelayPair | null = null;
    const engine = relayEngine("olá");
    const file = engine.file.bind(engine);
    engine.file = async (input) => {
      const rows = relay ? await relay.relay.db.select().from(schema.walletRelayHolds) : [];
      heldMeanwhile = rows.reduce((sum, row) => sum + row.credits, 0);
      return file(input);
    };
    const { pair: p } = await relayPair({ engines: [engine], credits: 100, seconds: 30 });
    relay = p;
    const res = await p.installation.client.request("speech/transcribe", {
      method: "POST",
      org: ORG,
      ...(await transcribeBody()),
    });
    expect(res.status).toBe(200);
    // Held before the decode, by the longest 32 KB can be (`maxSecondsOfBytes`: 44 s): 44 credits of cost, 51 with
    // the margin (50.6 rounded up). Charged later by the 30 s measured.
    expect(heldMeanwhile).toBe(51);
    expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
    expect(await charges(p)).toHaveLength(1);
  });

  test("a recording every engine refused answers no words and charges nothing; an outage is a 503", async () => {
    const { pair: p } = await relayPair({
      credits: 100,
      engines: [relayEngine(new SpeechError("refused", "no"), new SpeechError("busy", "down"))],
    });
    const refused = await p.installation.client.request("speech/transcribe", {
      method: "POST",
      org: ORG,
      ...(await transcribeBody()),
    });
    expect(refused.status).toBe(200);
    expect(await refused.json()).toEqual({ text: null });
    const down = await p.installation.client.request("speech/transcribe", {
      method: "POST",
      org: ORG,
      ...(await transcribeBody()),
    });
    expect(down.status).toBe(503);
    expect((await WalletRelayError.from(down)).code).toBe("speech_unavailable");
    expect(await charges(p)).toHaveLength(0);
  });

  const ffmpeg = Bun.which("ffmpeg");
  const ffprobe = Bun.which("ffprobe");

  /** A file made with this machine's ffmpeg in `dir`. */
  async function made(dir: string, name: string, args: string[]): Promise<Uint8Array> {
    const path = join(dir, name);
    const run = Bun.spawnSync([ffmpeg as string, "-hide_banner", "-loglevel", "error", "-y", ...args, path]);
    if (run.exitCode !== 0) throw new Error(`this ffmpeg can't make ${name}: ${run.stderr.toString().slice(0, 200)}`);
    return new Uint8Array(await readFile(path));
  }

  /** What a file holds, by ffprobe: its audio streams and the samples of its only one. */
  async function probe(dir: string, bytes: Uint8Array) {
    const path = join(dir, `probe-${crypto.randomUUID()}`);
    await Bun.write(path, bytes);
    const run = Bun.spawnSync([
      ffprobe as string,
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type,codec_name,channels,duration_ts,time_base",
      "-of",
      "json",
      path,
    ]);
    return (JSON.parse(run.stdout.toString()) as { streams: Record<string, unknown>[] }).streams;
  }

  test.skipIf(!ffmpeg || !ffprobe)(
    "two audio streams and a container that understates: billed and heard as the same samples",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "relay-speech-"));
      try {
        // The review's file: the first audio stream holds 120 s, the second (marked default) 2 s, and the segment's
        // Duration element is rewritten to 2,000 ms.
        const path = join(dir, "two.mkv");
        const two = Bun.spawnSync([
          ffmpeg as string,
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-f",
          "lavfi",
          "-i",
          "sine=f=300:d=120:r=16000",
          "-f",
          "lavfi",
          "-i",
          "sine=f=500:d=2:r=48000",
          "-filter_complex",
          "[1:a]pan=stereo|c0=c0|c1=c0[s]",
          "-map",
          "0:a",
          "-map",
          "[s]",
          "-c:a",
          "libopus",
          "-b:a:0",
          "8k",
          "-b:a:1",
          "64k",
          "-disposition:a:0",
          "0",
          "-disposition:a:1",
          "default",
          path,
        ]);
        expect(two.exitCode).toBe(0);
        const view = Buffer.from(await readFile(path));
        const at = view.indexOf(Buffer.from([0x44, 0x89, 0x88]));
        expect(at).toBeGreaterThan(0);
        view.writeDoubleBE(2000, at + 3);
        const engine = relayEngine("trezentos hertz");
        const { pair: p } = await relayPair({ credits: 1000, engines: [engine], ffmpeg: true });
        const res = await p.installation.client.request("speech/transcribe", {
          method: "POST",
          org: ORG,
          ...(await transcribeBody({ bytes: new Uint8Array(view), type: "video/webm" })),
        });
        expect(res.status).toBe(200);
        const body = (await res.json()) as { seconds: number };
        // Billed by the first stream's samples, chosen explicitly: never ffmpeg's pick by disposition.
        expect(body.seconds).toBeGreaterThan(119.9);
        expect(body.seconds).toBeLessThan(120.1);
        expect((await charges(p))[0]?.costNanoUsd).toBe(Math.round(PER_HOUR * (body.seconds / 3600)));
        // The engine got the measured sound, encoded: Ogg/Opus, one mono stream, the same length.
        expect(engine.heard).toHaveLength(1);
        expect(engine.heard[0]?.contentType).toBe("audio/ogg");
        const streams = await probe(dir, engine.heard[0]?.audio as Uint8Array);
        expect(streams).toHaveLength(1);
        expect(streams[0]).toMatchObject({ codec_type: "audio", codec_name: "opus", channels: 1 });
        // Opus counts at 48 kHz.
        const heardSeconds = Number(streams[0]?.duration_ts) / 48_000;
        expect(Math.abs(heardSeconds - body.seconds)).toBeLessThan(0.1);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(!ffmpeg)("an ordinary voice note still transcribes, with the same answer's shape", async () => {
    const dir = await mkdtemp(join(tmpdir(), "relay-speech-"));
    try {
      const note = await made(dir, "note.m4a", ["-f", "lavfi", "-i", "sine=d=12:r=48000", "-c:a", "aac"]);
      const engine = relayEngine("olá");
      // Its size, not its length, is held first: about 200 KB of AAC is ~270 s at the floor's bitrate.
      const { pair: p } = await relayPair({ credits: 1000, engines: [engine], ffmpeg: true });
      const res = await p.installation.client.request("speech/transcribe", {
        method: "POST",
        org: ORG,
        ...(await transcribeBody({ bytes: note, type: "audio/mp4" })),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(["engine", "model", "seconds", "text"]);
      expect(body.text).toBe("olá");
      expect(Math.abs((body.seconds as number) - 12)).toBeLessThan(0.1);
      expect(await charges(p)).toHaveLength(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a recording that can't be read in time is refused, heard by no engine and charged nothing", async () => {
    const engine = relayEngine("olá");
    const { pair: p } = await relayPair({
      credits: 100,
      engines: [engine],
      prepare: async () => ({ ok: false, why: "late" }),
    });
    const res = await p.installation.client.request("speech/transcribe", {
      method: "POST",
      org: ORG,
      ...(await transcribeBody()),
    });
    expect(res.status).toBe(400);
    expect((await WalletRelayError.from(res)).code).toBe("unreadable_recording");
    expect(engine.calls).toBe(0);
    expect(await charges(p)).toHaveLength(0);
    expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
  });

  test("decodes at once are capped for every installation together; past them a short wait, then a 503", async () => {
    // Decoding is the relay host's own work before anything is paid (third review): bounded before it starts.
    const gates: (() => void)[] = [];
    let decoding = 0;
    const { pair: p } = await relayPair({
      credits: 1000,
      decodes: { decodes: 2, perInstallation: 4, waitMs: 300 },
      prepare: async (audio) => {
        decoding++;
        await new Promise<void>((done) => gates.push(done));
        decoding--;
        return { ok: true, seconds: 30, audio, contentType: "audio/ogg" };
      },
    });
    const send = async () =>
      p.installation.client.request("speech/transcribe", { method: "POST", org: ORG, ...(await transcribeBody()) });
    const first = send();
    const second = send();
    while (gates.length < 2) await Bun.sleep(10);
    // A third waits its 300 ms for a place, gets none and is refused, retryable; nothing was decoded or held for it.
    const third = await send();
    expect(third.status).toBe(503);
    expect(await third.json()).toMatchObject({
      error: { code: "speech_unavailable", params: { retryable: true } },
    });
    expect(decoding).toBe(2);
    // A fourth waiting while one finishes gets its place.
    const fourth = send();
    await Bun.sleep(50);
    gates.shift()?.();
    while (gates.length < 2) await Bun.sleep(10);
    expect(decoding).toBe(2);
    for (const gate of gates.splice(0)) gate();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    expect((await fourth).status).toBe(200);
  });

  test("recordings that end refused are counted per installation; past its budget its uploads are 429", async () => {
    let decodes = 0;
    const engine = relayEngine("olá");
    const { pair: p } = await relayPair({
      credits: 1000,
      engines: [engine],
      decodes: { refused: 3 },
      prepare: async () => {
        decodes++;
        return { ok: false, why: decodes % 2 === 0 ? "late" : "unreadable" };
      },
    });
    const send = async () =>
      p.installation.client.request("speech/transcribe", { method: "POST", org: ORG, ...(await transcribeBody()) });
    for (let i = 0; i < 3; i++) expect((await send()).status).toBe(400);
    const stopped = await send();
    expect(stopped.status).toBe(429);
    expect(Number(stopped.headers.get("retry-after"))).toBeGreaterThan(0);
    // Refused before any decode, any hold or any engine.
    expect(decodes).toBe(3);
    expect(engine.calls).toBe(0);
    expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
  });

  test("two engines are asked one at a time: the next only when one failed or refused the recording", async () => {
    // Was: the second engine started beside a slow first (`hedgeAfterMs`), so TALOS paid two and charged one.
    let finish: ((text: string) => void) | null = null;
    const slow = {
      ...relayEngine(),
      id: "groq" as const,
      async file() {
        slow.calls++;
        return { text: await new Promise<string>((done) => (finish = done)) };
      },
    };
    const second = relayEngine("dois");
    const { pair: p } = await relayPair({ credits: 1000, engines: [slow, second] });
    const pending = p.installation.client.request("speech/transcribe", {
      method: "POST",
      org: ORG,
      ...(await transcribeBody()),
    });
    while (!finish) await Bun.sleep(10);
    // The relay asks with no hedge at all (an infinite one, which a plain timer would fire at once): still alone.
    await Bun.sleep(200);
    expect(second.calls).toBe(0);
    (finish as (text: string) => void)("um");
    expect(await (await pending).json()).toMatchObject({ text: "um" });
    expect(second.calls).toBe(0);
    // A first engine that fails hands the recording to the next.
    await p.close();
    pair = null;
    const { pair: q } = await relayPair({
      credits: 1000,
      engines: [relayEngine(new SpeechError("busy", "down")), relayEngine("dois")],
    });
    const res = await q.installation.client.request("speech/transcribe", {
      method: "POST",
      org: ORG,
      ...(await transcribeBody()),
    });
    expect(await res.json()).toMatchObject({ text: "dois" });
  });

  test("refuses an oversized body, too many or too long terms, a non-recording and a bad language", async () => {
    const { pair: p } = await relayPair({ credits: 100 });
    const ask = async (o: Parameters<typeof transcribeBody>[0]) =>
      p.installation.client.request("speech/transcribe", { method: "POST", org: ORG, ...(await transcribeBody(o)) });
    expect((await ask({ bytes: new Uint8Array(VOICE_MAX_BYTES + 1) })).status).toBe(413);
    expect((await ask({ terms: Array.from({ length: 101 }, (_, i) => `name ${i}`) })).status).toBe(400);
    expect((await ask({ terms: ["x".repeat(80)] })).status).toBe(400);
    expect((await ask({ terms: "Ada" })).status).toBe(400);
    expect((await ask({ type: "application/pdf" })).status).toBe(400);
    expect((await ask({ language: "pt; drop" })).status).toBe(400);
    expect(await charges(p)).toHaveLength(0);
  });

  test("a relay without speech serves none (404 service_off), and names its hint in GET services", async () => {
    const { pair: p } = await relayPair({ credits: 100, slot: false });
    const off = await p.installation.client.request("speech/transcribe", {
      method: "POST",
      org: ORG,
      ...(await transcribeBody()),
    });
    expect(off.status).toBe(404);
    await p.close();
    pair = null;
    const { pair: on } = await relayPair({ credits: 100 });
    const listed = await on.installation.client.services();
    expect(listed?.services.find((s) => s.id === "speech")).toEqual({
      id: "speech",
      costNanoUsd: PER_HOUR,
      unit: "hour",
      model: "whisper-fake",
    });
    expect(listed?.services.find((s) => s.id === "tts")?.unit).toBe("character");
  });
});

describe("POST speech/speak", () => {
  test("passes the audio back and charges its characters at the model's price", async () => {
    const { pair: p, voiceOut } = await relayPair({ credits: 100 });
    const res = await p.installation.client.request("speech/speak", {
      method: "POST",
      org: ORG,
      body: JSON.stringify({ text: "Bom dia!", model: VOICE_OUT_FAST_MODEL }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(new TextDecoder().decode(await res.arrayBuffer())).toBe("mp3:Bom dia!");
    expect(voiceOut.spoken).toEqual([{ voice: DEFAULT_VOICE_OUT, text: "Bom dia!", model: VOICE_OUT_FAST_MODEL }]);
    const [row] = await charges(p);
    expect(row?.service).toBe("tts");
    expect(row?.costNanoUsd).toBe(8 * VOICE_OUT_NANO_USD_PER_CHAR[VOICE_OUT_FAST_MODEL]);
  });

  test("refuses an unknown voice or model, a text too long, and a wallet that can't pay", async () => {
    const { pair: p, voiceOut } = await relayPair({ credits: 100 });
    const say = (body: unknown, org = ORG) =>
      p.installation.client.request("speech/speak", { method: "POST", org, body: JSON.stringify(body) });
    const unknown = await say({ text: "oi", voice: "ZZZZZZZZZZZZZZZZZZZZ" });
    expect(unknown.status).toBe(400);
    expect((await WalletRelayError.from(unknown)).code).toBe("unknown_voice");
    expect((await say({ text: "oi", model: "eleven_v3" })).status).toBe(400);
    expect((await say({ text: "a".repeat(1201) })).status).toBe(400);
    expect((await say({ text: "oi" }, OTHER_ORG)).status).toBe(402);
    expect(voiceOut.spoken).toHaveLength(0);
    expect(await charges(p)).toHaveLength(0);
  });

  test("a voice note is checked against its own price before it is made", async () => {
    // 1,000 characters at the default model's price cost more than the 20 credits here.
    const { pair: p, voiceOut } = await relayPair({ credits: 20 });
    const price = 1000 * VOICE_OUT_NANO_USD_PER_CHAR[VOICE_OUT_MODEL];
    expect(await p.relay.charges.creditsFor(price)).toBeGreaterThan(20);
    const res = await p.installation.client.request("speech/speak", {
      method: "POST",
      org: ORG,
      body: JSON.stringify({ text: "a".repeat(1000) }),
    });
    expect(res.status).toBe(402);
    expect(voiceOut.spoken).toHaveLength(0);
    expect(await charges(p)).toHaveLength(0);
  });

  test("voice notes at once never spend the same credits: each holds its price before the voice is asked", async () => {
    // Enough for two notes of 200 characters, not for a third.
    const { pair: p, voiceOut, installationId } = await relayPair();
    const one = Math.max(
      1,
      Math.ceil(await p.relay.charges.creditsFor(200 * VOICE_OUT_NANO_USD_PER_CHAR[VOICE_OUT_MODEL])),
    );
    p.relay.media.credit(relayWalletKey(installationId, ORG), 2 * one);
    let open: () => void = () => undefined;
    const waiting = new Promise<void>((resolve) => {
      open = resolve;
    });
    const speak = voiceOut.speak.bind(voiceOut);
    voiceOut.speak = async (input) => {
      await waiting;
      return speak(input);
    };
    const asked = Array.from({ length: 5 }, () =>
      p.installation.client.request("speech/speak", {
        method: "POST",
        org: ORG,
        body: JSON.stringify({ text: "a".repeat(200) }),
      }),
    );
    const holds = () => p.relay.db.select().from(schema.walletRelayHolds);
    // The three the wallet can't cover are refused while the two it can are still being spoken.
    for (let i = 0; i < 400 && (await holds()).length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await holds()).toHaveLength(2);
    open();
    const statuses = (await Promise.all(asked)).map((res) => res.status).sort();
    expect(statuses).toEqual([200, 200, 402, 402, 402]);
    expect(voiceOut.spoken).toHaveLength(2);
    expect(await charges(p)).toHaveLength(2);
    expect(await holds()).toHaveLength(0);
  });

  test("a voice that doesn't answer lets the note's hold go", async () => {
    const { pair: p, voiceOut } = await relayPair({ credits: 100 });
    voiceOut.speak = async () => {
      throw new Error("the voice is down");
    };
    const res = await p.installation.client.request("speech/speak", {
      method: "POST",
      org: ORG,
      body: JSON.stringify({ text: "Bom dia!" }),
    });
    expect(res.status).toBe(503);
    expect(await charges(p)).toHaveLength(0);
    expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
  });
});

describe("the wallet's speech engine", () => {
  test("last in the chain; refuses as unavailable while the wallet isn't ready; its cost from the relay's hints", async () => {
    const { wallet, pair: p } = await relayPair({ credits: 100, seconds: 12 });
    const own: SpeechEngine = { ...relayEngine("mine"), id: "local", nanoUsdPerHour: 0, minBilledSeconds: 0 };
    const engine = createWalletSpeechEngine(wallet);
    const settings = await speechSettings(p, [own], engine);
    expect(settings.chain().map((e) => e.id)).toEqual(["local", "wallet"]);

    expect(await engine.availableFor?.(OTHER_ORG)).toBe(false);
    const refused = await engine
      .file({ audio: new Uint8Array([1]), contentType: "audio/ogg", language: null, terms: [], orgId: OTHER_ORG })
      .catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(SpeechError);
    expect((refused as SpeechError).reason).toBe("unavailable");

    const heard = await engine.file({
      audio: new Uint8Array(32 * 1024).fill(1),
      contentType: "audio/ogg",
      language: "pt",
      terms: ["Ada", "x".repeat(80)],
      orgId: ORG,
    });
    expect(heard.text).toBe("olá");
    expect(engine.nanoUsdPerHour).toBe(PER_HOUR);
    expect(engine.model).toBe("whisper-fake");
  });

  test("a workspace with credits has the microphone, one without hasn't; an engine of one's own keeps it on", async () => {
    const { wallet, pair: p } = await relayPair({ credits: 100 });
    const walletOnly = await speechSettings(p, [], createWalletSpeechEngine(wallet));
    expect(walletOnly.available()).toBe(false);
    expect(await walletOnly.availableFor(ORG)).toBe(true);
    expect(await walletOnly.availableFor(OTHER_ORG)).toBe(false);
    const db = p.installation.db;
    expect(await voiceOn({ db, engines: walletOnly.chain }, ORG)).toBe(true);
    expect(await voiceOn({ db, engines: walletOnly.chain }, OTHER_ORG)).toBe(false);
    // The one without is without for want of credits, which the apps say.
    expect(await walletOnly.needsCredits(ORG)).toBe(false);
    expect(await walletOnly.needsCredits(OTHER_ORG)).toBe(true);

    // TALOS's own servers: the environment's engines, no wallet engine, the same answer for everyone.
    const own = await speechSettings(p, [relayEngine("x")], null);
    expect(own.chain().map((e) => e.id)).toEqual(["groq"]);
    expect(await own.availableFor(OTHER_ORG)).toBe(true);
    expect(await own.needsCredits(OTHER_ORG)).toBe(false);
    const none = await speechSettings(p, [], null);
    expect(await none.availableFor(ORG)).toBe(false);
    expect(await none.needsCredits(ORG)).toBe(false);
  });
});

describe("voice notes through the relay", () => {
  test("with no key of one's own the wallet speaks for a workspace that pays, and only for it", async () => {
    const { wallet, pair: p, voiceOut } = await relayPair({ credits: 100 });
    expect(whatsappVoiceOut(undefined, null)).toBeNull();
    const out = whatsappVoiceOut(undefined, wallet);
    expect(out).toBe(whatsappVoiceOut(undefined, wallet));
    if (!out) throw new Error("no voice");
    expect(await out.availableFor?.(ORG)).toBe(true);
    expect(await out.availableFor?.(OTHER_ORG)).toBe(false);
    const note = await out.speak({ voice: DEFAULT_VOICE_OUT, text: "Pronto, enviei.", orgId: ORG });
    expect(new TextDecoder().decode(note.bytes)).toBe("mp3:Pronto, enviei.");
    expect(voiceOut.spoken[0]?.model).toBe(VOICE_OUT_MODEL);
    expect((await charges(p))[0]?.costNanoUsd).toBe(15 * VOICE_OUT_NANO_USD_PER_CHAR[VOICE_OUT_MODEL]);
    await expect(out.speak({ voice: DEFAULT_VOICE_OUT, text: "oi", orgId: OTHER_ORG })).rejects.toThrow();
    // A direct server's wallet never makes this voice: its key is its own.
    expect(whatsappVoiceOut(undefined, { ...wallet, mode: "direct" } as DougWallet)).toBeNull();
    expect(createWalletVoiceOut(wallet).id).toBe("elevenlabs");
  });
});

describe("end to end", () => {
  test("an installation's voice message is heard by the relay's engine and one charge waits for its wallet", async () => {
    const engine = relayEngine("Ada, puxa as vendas");
    const { wallet, pair: p, installationId } = await relayPair({ engines: [engine], seconds: 20 });
    const db = p.installation.db;
    const owner = { id: `user_owner_${crypto.randomUUID().slice(0, 8)}` };
    await db.insert(schema.users).values({ id: owner.id, name: "Ana", email: `${owner.id}@example.com` });
    const { organization: org, general } = await createOrganization(db, owner.id, { name: "Acme" });
    p.relay.media.credit(relayWalletKey(installationId, org.id), 100);
    const settings = await speechSettings(p, [], createWalletSpeechEngine(wallet));
    const deps = {
      db,
      pubsub: createMemoryPubSub(),
      blobs: createBlobStoreResolver({ db, keyWrappers: [], platform: createMemoryBlobStore() }),
      engines: settings.chain,
      limits: null,
      retentionDays: 90,
    };
    const { clipId } = await acceptVoiceClip(deps, owner.id, org.id, general.id, {
      audio: new Uint8Array(32 * 1024).fill(1),
      contentType: "audio/mp4",
      durationMs: 20_000,
      peaks: [],
      clientId: crypto.randomUUID(),
    });
    await transcribeVoiceClip(deps, clipId, { finalAttempt: false });
    const [clip] = await db.select().from(schema.voiceClips).where(eq(schema.voiceClips.id, clipId));
    expect(clip?.status).toBe("sent");
    expect(clip?.engine).toBe("wallet");
    // The provider's cost, as with any engine: the relay's hourly price for the recording.
    expect(clip?.costNanoUsd).toBe(20_000_000);
    const [message] = await db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, clip?.messageId ?? ""));
    expect(message?.body).toBe("Ada, puxa as vendas");
    const rows = await charges(p);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.wallet).toBe(relayWalletKey(installationId, org.id));
    expect(rows[0]?.sentAt).toBeNull();
    expect(rows[0]?.costNanoUsd).toBe(20_000_000);
  });
});

async function speechSettings(p: WalletRelayPair, envEngines: SpeechEngine[], walletEngine: SpeechEngine | null) {
  const keyWrapper = createLocalKeyWrapper("speech-wallet-test-".padEnd(48, "x"));
  const settings = createSpeechSettings({
    db: p.installation.db,
    keyWrapper,
    keyWrappers: [keyWrapper],
    envEngines,
    walletEngine,
  });
  await settings.ready();
  return settings;
}

describe("decoding is never free (R4, addendum 2026-12-05)", () => {
  test("R4: a recording the wallet can't cover by its size is refused before ffmpeg, and the 402s are counted", async () => {
    // Was: one credit passed `payable`, the whole recording was decoded on TALOS's host, then refused 402 uncounted,
    // twenty times over, never a 429.
    let decodes = 0;
    const engine = relayEngine("olá");
    const { pair: p } = await relayPair({
      credits: 1,
      engines: [engine],
      decodes: { refused: 3 },
      prepare: async (audio) => {
        decodes++;
        return { ok: true, seconds: 3 * 3600, audio, contentType: "audio/ogg" };
      },
    });
    const send = async () =>
      p.installation.client.request("speech/transcribe", { method: "POST", org: ORG, ...(await transcribeBody()) });
    const statuses: number[] = [];
    for (let i = 0; i < 20; i++) statuses.push((await send()).status);
    expect(statuses.slice(0, 3)).toEqual([402, 402, 402]);
    expect(statuses.slice(3).every((s) => s === 429)).toBe(true);
    expect(decodes).toBe(0);
    expect(engine.calls).toBe(0);
    expect(await charges(p)).toHaveLength(0);
    expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
  });

  test("a recording that decodes longer than its size can hold is refused, heard by no engine, and counted", async () => {
    let asked: number | undefined;
    const engine = relayEngine("olá");
    const { pair: p } = await relayPair({
      credits: 1000,
      engines: [engine],
      prepare: async (audio, o) => {
        asked = o?.maxSeconds;
        return { ok: true, seconds: 3 * 3600, audio, contentType: "audio/ogg" };
      },
    });
    const res = await p.installation.client.request("speech/transcribe", {
      method: "POST",
      org: ORG,
      ...(await transcribeBody()),
    });
    expect(res.status).toBe(400);
    expect((await WalletRelayError.from(res)).code).toBe("unreadable_recording");
    // The decoder was told where to stop: 32 KB at the floor's 750 bytes a second.
    expect(asked).toBe(44);
    expect(engine.calls).toBe(0);
    expect(await charges(p)).toHaveLength(0);
    expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
  });

  test("one installation never holds every decode: past its share it is refused 429 at once", async () => {
    const gates: (() => void)[] = [];
    const { pair: p } = await relayPair({
      credits: 1000,
      decodes: { decodes: 4, perInstallation: 2, waitMs: 300 },
      prepare: async (audio) => {
        await new Promise<void>((done) => gates.push(done));
        return { ok: true, seconds: 30, audio, contentType: "audio/ogg" };
      },
    });
    const send = async () =>
      p.installation.client.request("speech/transcribe", { method: "POST", org: ORG, ...(await transcribeBody()) });
    const first = send();
    const second = send();
    while (gates.length < 2) await Bun.sleep(10);
    const third = await send();
    expect(third.status).toBe(429);
    // Its share's place freed nothing held: the hold of the refused one is gone.
    for (const gate of gates.splice(0)) gate();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    expect(await p.relay.db.select().from(schema.walletRelayHolds)).toHaveLength(0);
  });
});
