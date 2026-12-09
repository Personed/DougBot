import {
  cleanTerms,
  createFfmpegSpeechAudio,
  DEFAULT_VOICE_OUT,
  firstWords,
  isVoiceOutId,
  isVoiceOutModel,
  maxSecondsOfBytes,
  type SpeechAudio,
  type SpeechEngine,
  VOICE_OUT_MAX_CHARS,
  VOICE_OUT_MODEL,
  VOICE_OUT_NANO_USD_PER_CHAR,
  type VoiceOut,
  type VoiceOutModel,
} from "@dougbot/adapters";
import { WALLET_SPEECH_MAX_TERMS } from "@dougbot/engine/speech-settings";
import { VOICE_MAX_BYTES } from "@dougbot/engine/voice";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import {
  payable,
  relayError,
  requireOrg,
  type WalletRelayDeps,
  type WalletRelayEnv,
  type WalletRelayHints,
  walletRelayRouter,
  walletUnknown,
} from "./kit";

/**
 * Speech at the wallet relay (docs/adr/doug-0135-doug-wallet.md §8.6): `POST speech/transcribe` and the WhatsApp agent's voice notes, `POST speech/speak`.
 * Each route declares `requireOrg` on its own paths, holds what the call can cost against the wallet before the provider
 * is called (§6), calls it with the house key, charges what it cost with `deps.charges.charge`, lets the hold go and
 * answers what the provider answered. A recording is
 * decoded here once (`createFfmpegSpeechAudio`): its samples are what the wallet pays by and, encoded, what the engine
 * hears; the original never reaches an engine.
 */
/** What this router needs beyond `WalletRelayDeps`: this server's own engines and voice, filled where speech is wired. */
export interface WalletRelaySpeechDeps {
  /** The environment's speech engines, in order (never an owner-saved key); empty: `speech` isn't served. */
  engines: () => SpeechEngine[];
  /** ElevenLabs on this server's `ELEVENLABS_API_KEY`; null: `tts` isn't served. */
  voiceOut: VoiceOut | null;
  /** A recording measured and made into what the engine hears (tests fake it); default: ffmpeg's decode. */
  prepare?: SpeechAudio;
  /** The decode bounds (tests shorten them); default `WALLET_SPEECH_DECODES`. */
  decodes?: Partial<Record<keyof typeof WALLET_SPEECH_DECODES, number>>;
}

/** A recording at most: what a voice clip takes, and its form around it. */
export const WALLET_SPEECH_BODY_BYTES = VOICE_MAX_BYTES + 64 * 1024;
/**
 * How long a recording's hold lasts when nothing releases it (the process died mid-transcription): past any engine's
 * own deadline for the longest recording.
 */
const SPEECH_HOLD_MS = 15 * 60_000;
/** How long a voice note's hold lasts when nothing releases it: past the voice's own deadline. */
const SPEAK_HOLD_MS = 2 * 60_000;
/** A voice note's request: its text and two short fields. */
const SPEAK_BODY_BYTES = 16 * 1024;
/** A term the engines take: under 50 characters. */
const TERM_MAX_CHARS = 49;
/** Per installation, beside the relay's own limit: a transcription and a voice note are the expensive calls. */
export const WALLET_SPEECH_LIMITS = {
  transcribe: { limit: 60, windowMs: 60_000 },
  speak: { limit: 30, windowMs: 60_000 },
} as const;
/**
 * Decoding a recording is the relay host's own work, so it is bounded here (docs/adr/doug-0135-doug-wallet.md §8.6,
 * addendum 2026-12-05). Before any decode the price of the longest the file can be (`maxSecondsOfBytes`) is held
 * against the wallet: a wallet that can't cover it is refused 402 and ffmpeg never runs, and the decode stops a second
 * past that length. At most `decodes` at once for every installation together (per relay process), and at most
 * `perInstallation` of them for one installation, so none ever holds them all: one decode is one ffmpeg on one thread
 * (`-threads 1`) for at most its one-minute deadline, while an honest clip of a few minutes takes about a second. A
 * recording past them waits at most `waitMs` for one to finish, then is refused 503 `speech_unavailable` (retryable);
 * one past its installation's own share is refused 429 at once. Recordings that end refused (unreadable, too slow,
 * longer than their size allows, or a 402) are what cost the host without being paid: each installation has `refused`
 * of them per `refusedWindowMs`, past which its uploads are refused 429 until the oldest is out of the window.
 */
export const WALLET_SPEECH_DECODES = {
  decodes: 4,
  perInstallation: 2,
  waitMs: 15_000,
  refused: 6,
  refusedWindowMs: 10 * 60_000,
} as const;
/** What a recording is taken as: sound, or a video whose sound is heard. */
const RECORDING_TYPE = /^(audio\/[a-z0-9.+-]+|video\/(mp4|webm|quicktime|ogg)|application\/ogg)$/;
const LANGUAGE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/;

/** What `GET services` says of this router's services, by id (their cost per unit, their model). */
export function walletRelaySpeechHints(deps: WalletRelayDeps): WalletRelayHints {
  const slot = deps.services?.speech;
  const first = slot?.engines()[0];
  return {
    ...(first ? { speech: { costNanoUsd: first.nanoUsdPerHour, unit: "hour", model: first.model } } : {}),
    ...(slot?.voiceOut
      ? {
          tts: {
            costNanoUsd: VOICE_OUT_NANO_USD_PER_CHAR[VOICE_OUT_MODEL],
            unit: "character",
            model: VOICE_OUT_MODEL,
          },
        }
      : {}),
  };
}

export function walletRelaySpeechRoutes(deps: WalletRelayDeps) {
  const app = walletRelayRouter();
  const slot = deps.services?.speech;
  const prepare = slot?.prepare ?? createFfmpegSpeechAudio();
  const bounds = { ...WALLET_SPEECH_DECODES, ...slot?.decodes };
  const decoding = decodeSlots(bounds.decodes);
  // Each installation's decodes running or waiting now (this process's memory).
  const decodingFor = new Map<string, number>();
  // Each installation's refused recordings, by when they were refused (this process's memory).
  const refusedAt = new Map<string, number[]>();
  const refusedLately = (installation: string, now: number) => {
    const kept = (refusedAt.get(installation) ?? []).filter((t) => t > now - bounds.refusedWindowMs);
    if (kept.length > 0) refusedAt.set(installation, kept);
    else refusedAt.delete(installation);
    return kept;
  };
  const noteRefused = (installation: string) => {
    const now = Date.now();
    refusedAt.set(installation, [...refusedLately(installation, now), now]);
    if (refusedAt.size > 10_000) for (const id of [...refusedAt.keys()]) refusedLately(id, now);
  };
  app.use("/speech/*", requireOrg);
  app.use(
    "/speech/transcribe",
    bodyLimit({
      maxSize: WALLET_SPEECH_BODY_BYTES,
      onError: (c) => relayError(c, 413, "too_large", "The recording is too large"),
    }),
  );
  app.use(
    "/speech/speak",
    bodyLimit({
      maxSize: SPEAK_BODY_BYTES,
      onError: (c) => relayError(c, 413, "too_large", "The text is too long"),
    }),
  );

  const limited = async (c: Context<WalletRelayEnv>, what: keyof typeof WALLET_SPEECH_LIMITS) => {
    const key = `wallet-relay:speech:${what}:${c.get("installation").id}`;
    const allowed = await deps.rateLimiter.consume(key, WALLET_SPEECH_LIMITS[what]);
    if (allowed.allowed) return null;
    c.header("retry-after", String(Math.max(1, Math.ceil((allowed.resetAt.getTime() - Date.now()) / 1000))));
    return relayError(c, 429, "rate_limited", "Too many requests. Try again later", { retryable: true });
  };

  app.post("/speech/transcribe", async (c) => {
    const engines = slot?.engines() ?? [];
    if (engines.length === 0) return relayError(c, 404, "service_off", "This relay doesn't transcribe");
    const form = await c.req.formData().catch(() => null);
    const audio = form?.get("audio");
    if (!(audio instanceof Blob) || audio.size === 0) {
      return relayError(c, 400, "invalid_request", "Send the recording as `audio`");
    }
    if (audio.size > VOICE_MAX_BYTES) return relayError(c, 413, "too_large", "The recording is too large");
    // The type goes as its own field: a part's own `Content-Type` doesn't survive every multipart reader (Bun's).
    const typed = form?.get("type");
    const declared = typeof typed === "string" && typed ? typed : audio.type;
    const contentType = (declared.split(";")[0] ?? "").trim().toLowerCase();
    if (!RECORDING_TYPE.test(contentType)) return relayError(c, 400, "bad_type", "Not a recording");
    const language = form?.get("language");
    if (language !== null && language !== undefined && (typeof language !== "string" || !LANGUAGE.test(language))) {
      return relayError(c, 400, "invalid_request", "`language` is a language code");
    }
    const terms = termsOf(form?.get("terms"));
    if (!terms) {
      return relayError(
        c,
        400,
        "invalid_request",
        `\`terms\` is a JSON list of at most ${WALLET_SPEECH_MAX_TERMS} names`,
      );
    }
    const tooMany = await limited(c, "transcribe");
    if (tooMany) return tooMany;
    const installation = c.get("installation").id;
    const lately = refusedLately(installation, Date.now());
    if (lately.length >= bounds.refused) {
      const until = (lately[0] ?? Date.now()) + bounds.refusedWindowMs;
      c.header("retry-after", String(Math.max(1, Math.ceil((until - Date.now()) / 1000))));
      return relayError(c, 429, "rate_limited", "Too many recordings that couldn't be read. Try again later", {
        retryable: true,
      });
    }
    const unpaid = await payable(c);
    if (unpaid) {
      if (unpaid.status === 402) noteRefused(installation);
      return unpaid;
    }
    // The most this recording can cost, on whichever engine answers, is held before it is decoded: by the longest its
    // size allows (`maxSecondsOfBytes`), never what the installation says. A wallet that can't cover it is refused
    // before ffmpeg runs, and recordings at once never spend the same credits (§6).
    const maxSeconds = maxSecondsOfBytes(audio.size);
    const wallet = c.get("wallet");
    const most = Math.max(...engines.map((e) => (e.nanoUsdPerHour * Math.max(maxSeconds, e.minBilledSeconds)) / 3600));
    const holdId = crypto.randomUUID();
    const held = await deps.charges.hold({
      id: holdId,
      wallet,
      credits: Math.max(1, Math.ceil(await deps.charges.creditsFor(Math.ceil(most)))),
      ttlMs: SPEECH_HOLD_MS,
    });
    if (held === "unknown") return walletUnknown(c);
    if (held === "short") {
      noteRefused(installation);
      const left = await deps.charges.available(wallet);
      return relayError(c, 402, "no_credit", "The workspace's Doug Wallet has no credits for this recording", {
        balance: Math.max(0, Math.floor(left ?? 0)),
      });
    }
    try {
      // One installation never takes more than its share of the decodes.
      const mine = decodingFor.get(installation) ?? 0;
      if (mine >= bounds.perInstallation) {
        c.header("retry-after", "5");
        return relayError(c, 429, "rate_limited", "This installation is reading recordings already. Try again later", {
          retryable: true,
        });
      }
      decodingFor.set(installation, mine + 1);
      // The length the wallet pays by is measured here, never what the installation says, and the engine hears exactly
      // the samples measured (§8.6): nothing unmeasured is ever sent.
      let prepared: Awaited<ReturnType<SpeechAudio>>;
      try {
        // One of the decodes at once, waited for a short while: the host's work is bounded before it starts.
        const release = await decoding.take(bounds.waitMs);
        if (!release) {
          return relayError(c, 503, "speech_unavailable", "This relay is reading many recordings now", {
            retryable: true,
          });
        }
        try {
          prepared = await prepare(new Uint8Array(await audio.arrayBuffer()), { maxSeconds });
        } finally {
          release();
        }
      } finally {
        const left = (decodingFor.get(installation) ?? 1) - 1;
        if (left > 0) decodingFor.set(installation, left);
        else decodingFor.delete(installation);
      }
      if (!prepared.ok) {
        if (prepared.why === "unavailable") {
          return relayError(c, 503, "speech_unavailable", "This relay can't read recordings now", { retryable: true });
        }
        noteRefused(installation);
        return relayError(
          c,
          400,
          "unreadable_recording",
          prepared.why === "late" ? "The recording took too long to read" : "The recording couldn't be read",
        );
      }
      const { seconds } = prepared;
      // Longer than its size can hold: a file made to unpack, never what a recorder writes. Refused, and counted.
      if (seconds > maxSeconds) {
        noteRefused(installation);
        return relayError(c, 400, "unreadable_recording", "The recording couldn't be read");
      }
      let words: Awaited<ReturnType<typeof firstWords>>;
      try {
        words = await firstWords(
          engines,
          {
            audio: prepared.audio,
            contentType: prepared.contentType,
            language: typeof language === "string" ? language : null,
            terms,
            durationMs: Math.round(seconds * 1000),
          },
          // One engine at a time: the next only when one failed or refused the recording. Never two at once, which
          // DougBot would pay both of while the wallet pays the one that answered.
          Number.POSITIVE_INFINITY,
        );
      } catch {
        return relayError(c, 503, "speech_unavailable", "No speech engine could answer now", { retryable: true });
      }
      // Every engine refused the recording: nothing was heard, and nothing is charged.
      if (!words) return c.json({ text: null }, 200);
      const engine = words.engine;
      const billed = Math.max(seconds, engine.minBilledSeconds);
      const costNanoUsd = Math.round((engine.nanoUsdPerHour * billed) / 3600);
      if (costNanoUsd > 0) {
        await deps.charges.charge({
          wallet,
          service: "speech",
          costNanoUsd,
          key: `speech:${crypto.randomUUID()}`,
        });
      }
      return c.json({ text: words.text, engine: engine.id, model: engine.model, seconds }, 200);
    } finally {
      // Its charge is written (or there was nothing to charge): the unsent charge now counts against the wallet.
      await deps.charges.release(holdId).catch(() => {});
    }
  });

  app.post("/speech/speak", async (c) => {
    const voiceOut = slot?.voiceOut ?? null;
    if (!voiceOut) return relayError(c, 404, "service_off", "This relay has no voice");
    const body = (await c.req.json().catch(() => null)) as { text?: unknown; voice?: unknown; model?: unknown } | null;
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (!text) return relayError(c, 400, "invalid_request", "Send the `text` to say");
    if (text.length > VOICE_OUT_MAX_CHARS) {
      return relayError(c, 400, "too_long", `A voice note says at most ${VOICE_OUT_MAX_CHARS} characters`);
    }
    if (body?.model !== undefined && !isVoiceOutModel(body.model)) {
      return relayError(c, 400, "unknown_model", "Not a model this relay speaks with");
    }
    const model: VoiceOutModel = (body?.model as VoiceOutModel | undefined) ?? VOICE_OUT_MODEL;
    const voice = body?.voice === undefined || body.voice === null ? DEFAULT_VOICE_OUT : body.voice;
    if (!isVoiceOutId(voice) || !(await voiceKnown(voiceOut, voice))) {
      return relayError(c, 400, "unknown_voice", "Not a voice of this relay");
    }
    const tooMany = await limited(c, "speak");
    if (tooMany) return tooMany;
    // A voice note's price is known before it is made (its characters at the model's price): it is held from before
    // the voice is asked until its charge is written, so notes at once never spend the same credits (§6).
    const wallet = c.get("wallet");
    const price = text.length * VOICE_OUT_NANO_USD_PER_CHAR[model];
    const holdId = crypto.randomUUID();
    const held = await deps.charges.hold({
      id: holdId,
      wallet,
      credits: Math.max(1, Math.ceil(await deps.charges.creditsFor(price))),
      ttlMs: SPEAK_HOLD_MS,
    });
    if (held === "unknown") return walletUnknown(c);
    if (held === "short") {
      const left = await deps.charges.available(wallet);
      return relayError(c, 402, "no_credit", "The workspace's Doug Wallet has no credits for this voice note", {
        balance: Math.max(0, Math.floor(left ?? 0)),
      });
    }
    try {
      let audio: { bytes: Uint8Array; mimeType: string };
      try {
        audio = await voiceOut.speak({ voice, text, model });
      } catch {
        return relayError(c, 503, "tts_unavailable", "The voice isn't answering now", { retryable: true });
      }
      await deps.charges.charge({ wallet, service: "tts", costNanoUsd: price, key: `tts:${crypto.randomUUID()}` });
      return new Response(audio.bytes as Uint8Array<ArrayBuffer>, {
        status: 200,
        headers: { "content-type": audio.mimeType, "content-length": String(audio.bytes.byteLength) },
      });
    } finally {
      await deps.charges.release(holdId).catch(() => {});
    }
  });

  return app;
}

/** The terms of a request: a JSON list of short strings, at most the engines' own limit; null when it isn't one. */
function termsOf(raw: string | Blob | null | undefined): string[] | null {
  if (raw === null || raw === undefined) return [];
  if (typeof raw !== "string" || raw.length > WALLET_SPEECH_MAX_TERMS * (TERM_MAX_CHARS + 8)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length > WALLET_SPEECH_MAX_TERMS) return null;
  if (!parsed.every((t) => typeof t === "string" && t.length <= TERM_MAX_CHARS)) return null;
  return cleanTerms(parsed as string[], WALLET_SPEECH_MAX_TERMS, 6);
}

/** Only the voices this relay's account has, and the default one. */
async function voiceKnown(voiceOut: VoiceOut, voice: string): Promise<boolean> {
  if (voice === DEFAULT_VOICE_OUT) return true;
  const voices = await voiceOut.voices().catch(() => []);
  return voices.some((v) => v.id === voice);
}

/**
 * At most `size` holders at once; `take(waitMs)` waits that long for a place and answers how to give it back, or null
 * when none came free in time.
 */
function decodeSlots(size: number) {
  let busy = 0;
  const waiting: (() => void)[] = [];
  const giveBack = () => {
    const next = waiting.shift();
    if (next) next();
    else busy--;
  };
  const once = () => {
    let given = false;
    return () => {
      if (given) return;
      given = true;
      giveBack();
    };
  };
  return {
    take(waitMs: number): Promise<(() => void) | null> {
      if (busy < size) {
        busy++;
        return Promise.resolve(once());
      }
      return new Promise((resolve) => {
        const turn = () => {
          clearTimeout(timer);
          resolve(once());
        };
        const timer = setTimeout(() => {
          const at = waiting.indexOf(turn);
          if (at >= 0) waiting.splice(at, 1);
          resolve(null);
        }, waitMs);
        waiting.push(turn);
      });
    },
  };
}
