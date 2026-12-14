import type { WalletRelayClient, ZimMedia } from "@talos/adapters";
import { and, type Database, type Executor, eq, isNotNull, isNull, lt, schema, sql } from "@talos/db";
import {
  GEMINI_LIVE_MODEL,
  GEMINI_LIVE_URL,
  geminiVoiceCost,
  geminiVoiceCostForSeconds,
  HOUSE_VOICE_ENGINE,
  HOUSE_VOICE_SAMPLE_RATE,
  HOUSE_VOICE_URL,
  houseVoiceCost,
  LIVE_VOICE_API,
  LIVE_VOICE_MODEL,
  LIVE_VOICE_NANO_USD_PER_SECOND,
  liveVoiceCost,
} from "@talos/providers/live-voice";
import type { OpenHouseSocket, OpenSideband, SidebandSocket } from "./live-voice";
import { GEMINI_INPUT_MIME, geminiUsageTokens } from "./live-voice-gemini";
import { HOUSE_INSTRUCTIONS_MAX_CHARS, WORK_TOOL } from "./live-voice-house";
import { refusedForGood, type WalletCharges } from "./wallet/charges";
import { isUuid } from "./wallet/relay";

/**
 * The voices through Doug Wallet (docs/adr/doug-0135-doug-wallet.md §8.2, §8.3).
 *
 * The relay's side (`createRelayVoice`, on TALOS's own server with `WALLET_RELAY_SERVE=on`): the house voice's socket,
 * which passes to the model only the frames TALOS's own `houseSession` sends, in its shapes and at its pace, and
 * bills the larger of the time the session ran (less the spans the installation said it was muted, while the voice
 * wasn't answering) and what its answers cost the house; and GPT-Live sessions on the house's OpenAI key, which it
 * creates and watches on its own sideband, billed at least the wall-clock time they ran, and watched again after a
 * restart. It never takes a count from the installation, holds each session's limit against the wallet while it runs
 * (so sessions at once never share the same credits), closes it at what the wallet pays for, and charges once when it
 * ends, by a key of its own (`wallet_relay_sessions`).
 *
 * The installation's side (`createRelayVoiceClient`): the same sessions opened through the relay, and what the relay
 * charged for one, read back when the installation settles it.
 */

const { walletRelaySessions: sessions } = schema;

/** The relay's bounds: it serves only the shapes TALOS's own apps send. */
export const RELAY_VOICE_LIMITS = {
  /** The longest session of any kind (a call's own limit). */
  maxSeconds: 60 * 60,
  /** Sessions one workspace's wallet may have open at once. */
  openPerWallet: 16,
  /** A GPT-Live session's request. */
  bodyBytes: 256_000,
  instructionsChars: 100_000,
  sdpChars: 64_000,
  /** One frame from the installation to the house voice's model (a few hundred ms of PCM16 in base64, or a command). */
  frameBytes: 256_000,
  /** One command on GPT-Live's sideband. */
  commandBytes: 16_384,
  /** Frames held while the model's socket opens. */
  queuedFrames: 64,
  /** A house voice session started at the relay waits this long for its socket. */
  pendingMs: 30_000,
  /**
   * What `houseSession` adds to the model's context, at most: lines of text and delegated work's answers (a meeting's
   * notes reach a voice as lines, a few a minute), so a session can't fill the model's context at will.
   */
  items: { total: 3000, perMinute: 40, burst: 40 },
  /** Answers asked for: one per turn of the voice, a few a minute. */
  answers: { perMinute: 20, burst: 6 },
  /** Settings sent again: an instruction added during a call. */
  updates: { perMinute: 10, burst: 10 },
} as const;

/** The house voice's price when the wallet's catalog doesn't say (the wallet service's own default for `qwen-live`). */
const HOUSE_DEFAULT_PER_MINUTE = 20;
/** How often a running session's seconds and heartbeat are written down, so a restart loses little. */
const PERSIST_EVERY_MS = 15_000;
/** A session whose heartbeat is older than this was lost by its process: the sweep takes it up (§8.2, §8.3). */
const LOST_AFTER_MS = 60_000;
/** How long the sweep waits for a lost GPT-Live session's sideband to open before asking whether OpenAI answers. */
const ATTACH_WAIT_MS = 10_000;
/** What GPT-Live's sideband may carry from the installation: the server's side of a call (ADR doug-0006). */
const SIDEBAND_COMMANDS = new Set([
  "session.close",
  "session.instructions.append",
  "session.thinking.append",
  "session.commentary.append",
  "session.input_audio.mute",
  "session.input_audio.unmute",
]);
/** The voice's audio from the model: what it says, counted by its length. */
const OUTPUT_AUDIO_EVENTS = new Set(["response.output_audio.delta", "response.audio.delta"]);
/** Bytes of a second of the house voice's PCM16 mono, either way. */
const PCM_BYTES_PER_SECOND = HOUSE_VOICE_SAMPLE_RATE * 2;
/**
 * The installation's word that its microphone is muted or not (a call, ADR doug-0006): never sent to the model. While
 * muted and the voice isn't answering, the time isn't billed, as on TALOS's own site, and its audio isn't passed.
 */
export const RELAY_MUTE = "relay.input_audio.mute";
export const RELAY_UNMUTE = "relay.input_audio.unmute";

type Log = {
  info?(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
};

/** A refusal in the relay's API shape (`{ error: { code, message, params } }`). */
export interface RelayVoiceRefusal {
  ok: false;
  status: 400 | 402 | 404 | 409 | 429 | 503;
  code: string;
  message: string;
  params?: Record<string, unknown>;
}

/** What `GET voice/sessions/:key` answers: what a session was charged. `credits` is null until the charge is taken. */
export interface RelayVoiceCharge {
  seconds: number;
  credits: number | null;
  unpaid: number;
  ended: boolean;
}

/** One side of a socket the relay pipes: what it sends there. */
export interface RelayPeer {
  send(data: string): void;
  close(): void;
}

/** The other side's frames, handed to the relay. */
export interface RelayPipe {
  message(data: string): void;
  close(): void;
}

export interface RelayVoiceDeps {
  db: Database;
  /** The wallet service, signed straight: the house voice's list price and its charge. */
  media: Pick<ZimMedia, "catalog" | "chargeCall">;
  /**
   * The relay's charges: GPT-Live's metered calls, and what every session reserves against its wallet beside the
   * relay's other calls (`reserve`).
   */
  charges: WalletCharges;
  /** `EMPIRIO_API_KEY`: the house voice. */
  houseKey: string | null;
  /** `LIVE_VOICE_OPENAI_KEY`: GPT-Live. */
  openaiKey: string | null;
  /** `LIVE_VOICE_GEMINI_KEY`: Gemini Live for other installations (addendum 2026-12-11); absent: none. */
  geminiKey?: string | null;
  /** The model a relayed Gemini Live session runs (`GEMINI_LIVE_MODEL`), whatever the installation asked. */
  geminiModel?: string | null;
  /** A socket to Gemini's Live API with the house key (`bunGeminiSocket`); absent: no Gemini Live. */
  openGemini?: OpenHouseSocket | null;
  openHouse: OpenHouseSocket;
  /** GPT-Live's sideband; null: the clock alone meters a session (tests). */
  openSideband: OpenSideband | null;
  fetch?: typeof fetch;
  log?: Log;
  /** Waits between a charge's tries (tests: 0). */
  retryMs?: number;
  /** How often a GPT-Live watch renews its heartbeat, in ms (tests: small). */
  heartbeatMs?: number;
  /** How long the sweep waits for a lost session's sideband (tests: small). */
  attachWaitMs?: number;
  now?: () => number;
}

interface HouseLive {
  id: string;
  wallet: string;
  /** Seconds the wallet pays for (held for it), under the kind's own limit. */
  maxSeconds: number;
  /** Its price in credits a minute, when it started. */
  perMinute: number;
  /** Credits a dollar of the house's cost turns into, margin included: the meter of what its answers cost. */
  creditsPerUsd: number;
  timer: ReturnType<typeof setTimeout>;
}

interface GptLiveWatch {
  id: string;
  providerSessionId: string;
  installationId: string;
  wallet: string;
  startedAt: number;
  maxSeconds: number;
  perMinute: number;
  seconds: number | null;
  upstream: SidebandSocket | null;
  clients: Set<RelayPeer>;
  timers: ReturnType<typeof setTimeout>[];
  persistedAt: number;
  /** Tries to open the sideband again since it last opened. */
  tries: number;
  /** The sweep taking up a lost session: told whether its sideband opened. */
  onAttach?: () => void;
  onFail?: () => void;
}

const unref = <T>(t: T) => {
  (t as { unref?: () => void }).unref?.();
  return t;
};

const refusal = (
  status: RelayVoiceRefusal["status"],
  code: string,
  message: string,
  params?: Record<string, unknown>,
): RelayVoiceRefusal => ({ ok: false, status, code, message, ...(params ? { params } : {}) });

/** Bytes of PCM in a base64 string. */
const base64Bytes = (b64: string) =>
  Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const isObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const only = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).every((k) => keys.includes(k));
const shortText = (v: unknown, max: number) => typeof v === "string" && v.length <= max;
/** The house voice's PCM format, as `houseSessionUpdate` pins it both ways. */
const pcmFormat = (v: unknown) =>
  isObject(v) && only(v, ["type", "rate"]) && v.type === "audio/pcm" && v.rate === HOUSE_VOICE_SAMPLE_RATE;

/** A `session.update` in the shapes `houseSessionUpdate` and `houseSession` send: never another output or model. */
function houseSessionUpdateAllowed(session: unknown): boolean {
  if (!isObject(session) || session.type !== "realtime") return false;
  if (!only(session, ["type", "instructions", "audio", "input_language", "output_language", "tools", "tool_choice"]))
    return false;
  if (session.instructions !== undefined && !shortText(session.instructions, HOUSE_INSTRUCTIONS_MAX_CHARS))
    return false;
  for (const lang of [session.input_language, session.output_language])
    if (lang !== undefined && !(typeof lang === "string" && /^(auto|[a-z]{2})$/.test(lang))) return false;
  if (session.tool_choice !== undefined && session.tool_choice !== "auto") return false;
  if (session.tools !== undefined) {
    const tools = session.tools;
    if (!Array.isArray(tools) || tools.length !== 1) return false;
    const tool = tools[0] as unknown;
    if (!isObject(tool) || !only(tool, ["type", "name", "description", "parameters"])) return false;
    if (tool.type !== "function" || tool.name !== WORK_TOOL || !shortText(tool.description, 2000)) return false;
    if (!isObject(tool.parameters) || JSON.stringify(tool.parameters).length > 4000) return false;
  }
  if (session.audio !== undefined) {
    const audio = session.audio;
    if (!isObject(audio) || !only(audio, ["input", "output"])) return false;
    const input = audio.input;
    if (input !== undefined) {
      if (!isObject(input) || !only(input, ["format", "transcription", "turn_detection"])) return false;
      if (input.format !== undefined && !pcmFormat(input.format)) return false;
      for (const part of [input.transcription, input.turn_detection])
        if (part !== undefined && (!isObject(part) || JSON.stringify(part).length > 400)) return false;
    }
    const output = audio.output;
    if (output !== undefined) {
      if (!isObject(output) || !only(output, ["format", "voice"])) return false;
      if (output.format !== undefined && !pcmFormat(output.format)) return false;
      if (
        output.voice !== undefined &&
        !(typeof output.voice === "string" && /^[A-Za-z0-9_.-]{1,40}$/.test(output.voice))
      )
        return false;
    }
  }
  return true;
}

/** A conversation item `houseSession` adds: a system or user line of text, or a delegated work's answer. */
function houseItemAllowed(item: unknown): boolean {
  if (!isObject(item)) return false;
  if (item.type === "function_call_output")
    return only(item, ["type", "call_id", "output"]) && shortText(item.call_id, 128) && shortText(item.output, 4000);
  if (item.type !== "message" || !only(item, ["type", "role", "content"])) return false;
  if (item.role !== "system" && item.role !== "user") return false;
  const content = item.content;
  if (!Array.isArray(content) || content.length !== 1) return false;
  const part = content[0] as unknown;
  return isObject(part) && only(part, ["type", "text"]) && part.type === "input_text" && shortText(part.text, 4000);
}

/** One frame from the installation to the house voice's model, read: what it is, or null when it isn't allowed. */
export type HouseFrame =
  | { kind: "audio"; bytes: number }
  | { kind: "mute" }
  | { kind: "unmute" }
  | { kind: "command"; command: "answer" | "settings" | "item" };

/**
 * Only what TALOS's own `houseSession` sends the model (docs/adr/doug-0135-doug-wallet.md §8.2): the microphone
 * (`input_audio_buffer.append`), the session's settings (`session.update`, its own fields only: no text output, no
 * other model), a line of text or a delegated work's answer (`conversation.item.create`), an answer asked for
 * (`response.create`, nothing in it), and the installation's mute and unmute. Anything else is refused: no honest
 * installation sends it.
 */
export function houseFrame(data: string): HouseFrame | null {
  let frame: unknown;
  try {
    frame = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isObject(frame) || typeof frame.type !== "string") return null;
  switch (frame.type) {
    case "input_audio_buffer.append":
      if (!only(frame, ["type", "audio"]) || typeof frame.audio !== "string" || !BASE64.test(frame.audio)) return null;
      return { kind: "audio", bytes: base64Bytes(frame.audio) };
    case RELAY_MUTE:
      return only(frame, ["type"]) ? { kind: "mute" } : null;
    case RELAY_UNMUTE:
      return only(frame, ["type"]) ? { kind: "unmute" } : null;
    case "response.create":
      return only(frame, ["type"]) ? { kind: "command", command: "answer" } : null;
    case "session.update":
      return only(frame, ["type", "session"]) && houseSessionUpdateAllowed(frame.session)
        ? { kind: "command", command: "settings" }
        : null;
    case "conversation.item.create":
      return only(frame, ["type", "item"]) && houseItemAllowed(frame.item)
        ? { kind: "command", command: "item" }
        : null;
    default:
      return null;
  }
}

/** One frame from the installation to Gemini Live's model, read: what it is, or null when it isn't allowed. */
export type GeminiFrame =
  | { kind: "setup"; frame: string }
  | { kind: "audio"; bytes: number }
  | { kind: "end" }
  | { kind: "command"; command: "turn" | "tool" };

const GEMINI_SETUP_KEYS = [
  "model",
  "generationConfig",
  "systemInstruction",
  "tools",
  "inputAudioTranscription",
  "outputAudioTranscription",
  "contextWindowCompression",
  "sessionResumption",
] as const;

/** A setup in the shape `geminiSetupMessage` sends: audio answers in one prebuilt voice, the work tool alone. */
function geminiSetupAllowed(setup: Record<string, unknown>): boolean {
  if (!only(setup, GEMINI_SETUP_KEYS)) return false;
  const config = setup.generationConfig;
  if (!isObject(config) || !only(config, ["responseModalities", "speechConfig"])) return false;
  const modalities = config.responseModalities;
  if (!Array.isArray(modalities) || modalities.length !== 1 || modalities[0] !== "AUDIO") return false;
  const voice = (config.speechConfig as { voiceConfig?: { prebuiltVoiceConfig?: { voiceName?: unknown } } } | undefined)
    ?.voiceConfig?.prebuiltVoiceConfig?.voiceName;
  if (typeof voice !== "string" || !/^[A-Za-z0-9_-]{1,40}$/.test(voice)) return false;
  if (JSON.stringify(config.speechConfig).length > 200) return false;
  const system = setup.systemInstruction;
  if (!isObject(system) || !only(system, ["parts"]) || !Array.isArray(system.parts) || system.parts.length !== 1)
    return false;
  const part = system.parts[0] as unknown;
  if (!isObject(part) || !only(part, ["text"]) || !shortText(part.text, RELAY_VOICE_LIMITS.instructionsChars))
    return false;
  if (setup.tools !== undefined) {
    const tools = setup.tools;
    if (!Array.isArray(tools) || tools.length !== 1) return false;
    const tool = tools[0] as unknown;
    if (!isObject(tool) || !only(tool, ["functionDeclarations"])) return false;
    const declared = tool.functionDeclarations;
    if (!Array.isArray(declared) || declared.length !== 1) return false;
    const fn = declared[0] as unknown;
    if (!isObject(fn) || !only(fn, ["name", "description", "parameters"]) || fn.name !== WORK_TOOL) return false;
    if (JSON.stringify(fn).length > 4000) return false;
  }
  for (const key of ["inputAudioTranscription", "outputAudioTranscription"] as const)
    if (setup[key] !== undefined && !(isObject(setup[key]) && Object.keys(setup[key]).length === 0)) return false;
  const compression = setup.contextWindowCompression;
  if (compression !== undefined && (!isObject(compression) || JSON.stringify(compression).length > 200)) return false;
  const resumption = setup.sessionResumption;
  if (resumption !== undefined) {
    if (!isObject(resumption) || !only(resumption, ["handle"])) return false;
    if (resumption.handle !== undefined && !shortText(resumption.handle, 1024)) return false;
  }
  return true;
}

/**
 * Only what DougBot's own `geminiSession` sends Gemini Live (docs/adr/doug-0135-doug-wallet.md, addendum 2026-12-11):
 * the setup, first and once (audio answers in one prebuilt voice, the work tool alone; the relay pins the model), the
 * microphone at 16 kHz or its end, a user's text turn, and a tool's answer. Anything else is refused: no honest
 * installation sends it. `setup` comes back with the relay's model in it.
 */
export function geminiFrame(data: string, model: string): GeminiFrame | null {
  let frame: unknown;
  try {
    frame = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isObject(frame)) return null;
  const keys = Object.keys(frame);
  if (keys.length !== 1) return null;
  if (isObject(frame.setup)) {
    if (!geminiSetupAllowed(frame.setup)) return null;
    const pinned = model.startsWith("models/") ? model : `models/${model}`;
    return { kind: "setup", frame: JSON.stringify({ setup: { ...frame.setup, model: pinned } }) };
  }
  if (isObject(frame.realtimeInput)) {
    const input = frame.realtimeInput;
    if (only(input, ["audioStreamEnd"]) && input.audioStreamEnd === true) return { kind: "end" };
    const audio = input.audio;
    if (!only(input, ["audio"]) || !isObject(audio) || !only(audio, ["mimeType", "data"])) return null;
    if (audio.mimeType !== GEMINI_INPUT_MIME || typeof audio.data !== "string" || !BASE64.test(audio.data)) return null;
    return { kind: "audio", bytes: base64Bytes(audio.data) };
  }
  if (isObject(frame.clientContent)) {
    const content = frame.clientContent;
    if (!only(content, ["turns", "turnComplete"]) || typeof content.turnComplete !== "boolean") return null;
    const turns = content.turns;
    if (!Array.isArray(turns) || turns.length !== 1) return null;
    const turn = turns[0] as unknown;
    if (!isObject(turn) || !only(turn, ["role", "parts"]) || turn.role !== "user") return null;
    if (!Array.isArray(turn.parts) || turn.parts.length !== 1) return null;
    const part = turn.parts[0] as unknown;
    if (!isObject(part) || !only(part, ["text"]) || !shortText(part.text, 4000)) return null;
    return { kind: "command", command: "turn" };
  }
  if (isObject(frame.toolResponse)) {
    const response = frame.toolResponse;
    if (!only(response, ["functionResponses"]) || !Array.isArray(response.functionResponses)) return null;
    if (response.functionResponses.length !== 1) return null;
    const answer = response.functionResponses[0] as unknown;
    if (!isObject(answer) || !only(answer, ["id", "name", "response"]) || !shortText(answer.id, 128)) return null;
    if (!shortText(answer.name, 64) || !isObject(answer.response)) return null;
    const said = answer.response;
    const ok = only(said, ["result"])
      ? shortText(said.result, 4000)
      : only(said, ["error"]) && shortText(said.error, 200);
    return ok ? { kind: "command", command: "tool" } : null;
  }
  return null;
}

/** What one message from Gemini Live's model cost, from its `usageMetadata` (0 for one without). */
function geminiMessageCost(data: string): number {
  if (!data.includes("usageMetadata")) return 0;
  try {
    const usage = (JSON.parse(data) as { usageMetadata?: Parameters<typeof geminiUsageTokens>[0] }).usageMetadata;
    return usage && typeof usage === "object" ? geminiVoiceCost(geminiUsageTokens(usage)) : 0;
  } catch {
    return 0;
  }
}

/** The voice's audio in a frame from the model, in bytes of PCM (0 for any other frame). */
function outputAudioBytes(data: string): number {
  if (data.length < 32 || !data.includes("audio")) return 0;
  try {
    const event = JSON.parse(data) as { type?: unknown; delta?: unknown };
    return typeof event.type === "string" && OUTPUT_AUDIO_EVENTS.has(event.type) && typeof event.delta === "string"
      ? base64Bytes(event.delta)
      : 0;
  } catch {
    return 0;
  }
}

const tokens = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * What one answer of the house voice cost the house, in nano-USD, from the usage the model reports in its
 * `response.done` (priced as `houseVoiceCost` prices it on TALOS's own site); 0 for any other frame or one without.
 */
export function houseAnswerCost(data: string): number {
  if (!data.includes('"response.done"')) return 0;
  type Detail = { text_tokens?: unknown; audio_tokens?: unknown };
  type Usage = {
    input_tokens?: unknown;
    output_tokens?: unknown;
    input_tokens_details?: Detail;
    output_tokens_details?: Detail;
  };
  let event: { type?: unknown; response?: { usage?: Usage } };
  try {
    event = JSON.parse(data);
  } catch {
    return 0;
  }
  const u = event?.type === "response.done" ? event.response?.usage : undefined;
  if (!u || typeof u !== "object") return 0;
  // Without the split, what isn't said to be audio is counted as text.
  const audioIn = tokens(u.input_tokens_details?.audio_tokens);
  const audioOut = tokens(u.output_tokens_details?.audio_tokens);
  const textIn =
    u.input_tokens_details?.text_tokens !== undefined
      ? tokens(u.input_tokens_details.text_tokens)
      : Math.max(0, tokens(u.input_tokens) - audioIn);
  const textOut =
    u.output_tokens_details?.text_tokens !== undefined
      ? tokens(u.output_tokens_details.text_tokens)
      : Math.max(0, tokens(u.output_tokens) - audioOut);
  return houseVoiceCost({ audioIn, textIn, audioOut, textOut });
}

/** At most `burst` at once and `perMinute` on average: whether one more may pass now. */
function pace(limit: { perMinute: number; burst: number }, now: () => number) {
  let left: number = limit.burst;
  let at = now();
  return () => {
    const t = now();
    left = Math.min(limit.burst, left + ((t - at) / 60_000) * limit.perMinute);
    at = t;
    if (left < 1) return false;
    left -= 1;
    return true;
  };
}

/** The person's id as OpenAI sees it from the relay: the installation's own id, hashed with this installation. */
function relaySafetyId(installationId: string, safetyIdentifier: string) {
  return new Bun.CryptoHasher("sha256")
    .update(`wallet-relay|${installationId}|${safetyIdentifier}`)
    .digest("hex")
    .slice(0, 32);
}

export interface GptLiveRelayRequest {
  key: string;
  maxSeconds: number;
  safetyIdentifier: string;
  instructions: string;
  voice: string;
  sdp: string;
}

/**
 * A GPT-Live session's request at the relay: OpenAI's body as the installation builds it (`session`, `transport`),
 * with the session's `key`, its `maxSeconds` and the person's `safetyIdentifier`. Anything else is refused: the model
 * is GPT-Live's, the delegation the client's, the transport WebRTC.
 */
export function parseGptLiveRequest(body: unknown): GptLiveRelayRequest | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const allowed = new Set(["key", "maxSeconds", "safetyIdentifier", "session", "transport"]);
  if (Object.keys(b).some((k) => !allowed.has(k))) return null;
  const session = b.session as Record<string, unknown> | undefined;
  const transport = b.transport as Record<string, unknown> | undefined;
  if (!session || typeof session !== "object" || !transport || typeof transport !== "object") return null;
  const sessionKeys = new Set(["model", "instructions", "audio", "delegation"]);
  if (Object.keys(session).some((k) => !sessionKeys.has(k))) return null;
  if (session.model !== undefined && session.model !== LIVE_VOICE_MODEL) return null;
  const delegation = session.delegation as { type?: unknown } | undefined;
  if (delegation !== undefined && (typeof delegation !== "object" || delegation?.type !== "client")) return null;
  const voice = (session.audio as { output?: { voice?: unknown } } | undefined)?.output?.voice;
  const { instructions } = session;
  if (typeof instructions !== "string" || !instructions.trim()) return null;
  if (instructions.length > RELAY_VOICE_LIMITS.instructionsChars) return null;
  if (typeof voice !== "string" || !/^[a-z0-9_.-]{1,40}$/i.test(voice)) return null;
  if (Object.keys(transport).some((k) => k !== "type" && k !== "sdp")) return null;
  if (transport.type !== "webrtc" || typeof transport.sdp !== "string") return null;
  if (!transport.sdp.startsWith("v=0") || transport.sdp.length > RELAY_VOICE_LIMITS.sdpChars) return null;
  if (!isUuid(b.key)) return null;
  const maxSeconds = b.maxSeconds;
  if (typeof maxSeconds !== "number" || !Number.isInteger(maxSeconds) || maxSeconds < 1) return null;
  if (typeof b.safetyIdentifier !== "string" || !/^[0-9a-f]{16,64}$/.test(b.safetyIdentifier)) return null;
  return {
    key: b.key,
    maxSeconds: Math.min(maxSeconds, RELAY_VOICE_LIMITS.maxSeconds),
    safetyIdentifier: b.safetyIdentifier,
    instructions,
    voice,
    sdp: transport.sdp,
  };
}

/** A sideband command from the installation, checked: one of the server's own, small. */
function sidebandCommand(data: string): boolean {
  if (data.length > RELAY_VOICE_LIMITS.commandBytes) return false;
  try {
    const parsed = JSON.parse(data) as { type?: unknown };
    return typeof parsed?.type === "string" && SIDEBAND_COMMANDS.has(parsed.type);
  } catch {
    return false;
  }
}

export type RelayVoice = ReturnType<typeof createRelayVoice>;

export function createRelayVoice(deps: RelayVoiceDeps) {
  const { db } = deps;
  const now = deps.now ?? Date.now;
  const retryMs = deps.retryMs ?? 2000;
  const heartbeatMs = deps.heartbeatMs ?? PERSIST_EVERY_MS;
  const attachWaitMs = deps.attachWaitMs ?? ATTACH_WAIT_MS;
  const pendingHouse = new Map<string, HouseLive>();
  const liveIds = new Set<string>();
  const gptLive = new Map<string, GptLiveWatch>();
  const charging = new Set<string>();
  let housePrice: { perMinute: number; at: number } | null = null;

  async function perMinuteOfHouse(): Promise<number> {
    if (housePrice && now() - housePrice.at < 10 * 60_000) return housePrice.perMinute;
    const catalog = await deps.media.catalog().catch(() => null);
    const listed = catalog?.calls?.[HOUSE_VOICE_ENGINE]?.creditsPerMinute;
    const perMinute = typeof listed === "number" && listed > 0 ? listed : HOUSE_DEFAULT_PER_MINUTE;
    if (catalog) housePrice = { perMinute, at: now() };
    return perMinute;
  }

  /** GPT-Live's minute in credits, at the meter's price (cost plus the margin). */
  const perMinuteOfGptLive = async () =>
    Math.max(1, Math.ceil(await deps.charges.creditsFor(60 * LIVE_VOICE_NANO_USD_PER_SECOND)));

  /** Credits `seconds` of a service hold. */
  const heldFor = (seconds: number, perMinute: number) => Math.ceil((Math.max(0, seconds) * perMinute) / 60);

  async function openFor(ex: Executor, wallet: string): Promise<number> {
    const [row] = await ex
      .select({ open: sql<number>`count(*)::int` })
      .from(sessions)
      .where(and(eq(sessions.wallet, wallet), isNull(sessions.endedAt)));
    return Number(row?.open ?? 0);
  }

  /**
   * A new session, decided against what the wallet can spend with every other reservation counted, one at a time per
   * wallet (`charges.reserve`): at most `openPerWallet` open, a minute's credits to start, and the time it may run is
   * what is left beyond the other open sessions' limits, held on its row until it is charged. 503 when the wallet's
   * balance can't be read.
   */
  async function reserveSession(input: {
    installationId: string;
    wallet: string;
    key: string;
    service: "house-voice" | "gpt-live" | "gemini-live";
    cap: number;
    perMinute: number;
  }): Promise<RelayVoiceRefusal | { ok: true; id: string; maxSeconds: number }> {
    const decided = await deps.charges.reserve(input.wallet, async (available, tx) => {
      if ((await openFor(tx, input.wallet)) >= RELAY_VOICE_LIMITS.openPerWallet)
        return refusal(429, "too_many", "Too many voice sessions open for this workspace");
      if (available < input.perMinute)
        return refusal(402, "no_credit", "The workspace's Doug Wallet has no credits for a minute", {
          balance: Math.max(0, Math.floor(available)),
        });
      const maxSeconds = Math.max(1, Math.min(input.cap, Math.floor((available / input.perMinute) * 60)));
      const [row] = await tx
        .insert(sessions)
        .values({
          installationId: input.installationId,
          wallet: input.wallet,
          key: input.key,
          service: input.service,
          maxSeconds,
          heldCredits: heldFor(maxSeconds, input.perMinute),
          startedAt: new Date(now()),
        })
        .onConflictDoNothing({ target: [sessions.installationId, sessions.key] })
        .returning();
      if (!row) return refusal(409, "key_used", "That session's key was used already");
      return { ok: true as const, id: row.id, maxSeconds };
    });
    if (decided === null) {
      const code =
        input.service === "house-voice"
          ? "house_voice_unavailable"
          : input.service === "gemini-live"
            ? "gemini_live_unavailable"
            : "gpt_live_unavailable";
      return refusal(503, code, "The wallet didn't answer");
    }
    return decided;
  }

  /**
   * Ends a row once, with its seconds (and, for the house voice, what its answers cost the house, for the record),
   * holding what they cost until the charge; null when it had ended already.
   */
  async function endRow(id: string, seconds: number, perMinute: number, costNanoUsd?: number) {
    const billed = Math.max(0, Math.round(seconds));
    const [row] = await db
      .update(sessions)
      .set({
        endedAt: new Date(now()),
        seconds: billed,
        heldCredits: heldFor(billed, perMinute),
        ...(costNanoUsd !== undefined ? { costNanoUsd: Math.round(costNanoUsd) } : {}),
      })
      .where(and(eq(sessions.id, id), isNull(sessions.endedAt)))
      .returning();
    return row ?? null;
  }

  /**
   * Charges an ended row once: the house voice at its list price (`chargeCall`, by the row's own id, so the same
   * session is never charged twice whatever the installation sends), GPT-Live as a metered call (`charges.charge`,
   * whose unsent row then counts against the wallet in place of the session's hold; a batch refused for good is parked
   * there). Tried three times; one the wallet service didn't take keeps its hold and waits for the sweep, and one it
   * refused for good (a 4xx but 404, 408 and 429) is parked: never tried again, holding nothing (§6).
   */
  async function charge(id: string) {
    if (charging.has(id)) return;
    charging.add(id);
    try {
      const [row] = await db.select().from(sessions).where(eq(sessions.id, id));
      if (!row?.endedAt || row.chargedAt || row.failedAt) return;
      if (row.service === "gemini-live") {
        // What the model reported it cost (kept on the row when the session ended), else its seconds' estimate.
        const cost =
          row.costNanoUsd > 0 ? row.costNanoUsd : row.seconds > 0 ? geminiVoiceCostForSeconds(row.seconds) : 0;
        if (cost > 0)
          await deps.charges.charge({
            wallet: row.wallet,
            service: "gemini-live",
            costNanoUsd: cost,
            key: `gemini-live:${id}`,
          });
        const credits = cost > 0 ? Math.ceil(await deps.charges.creditsFor(cost)) : 0;
        await db
          .update(sessions)
          .set({ costNanoUsd: cost, credits, chargedAt: new Date(now()) })
          .where(eq(sessions.id, id));
        return;
      }
      if (row.service === "gpt-live") {
        const cost = row.providerSessionId ? liveVoiceCost(row.seconds) : 0;
        if (cost > 0)
          await deps.charges.charge({
            wallet: row.wallet,
            service: "gpt-live",
            costNanoUsd: cost,
            key: `gpt-live:${id}`,
          });
        const credits = cost > 0 ? Math.ceil(await deps.charges.creditsFor(cost)) : 0;
        await db
          .update(sessions)
          .set({ costNanoUsd: cost, credits, chargedAt: new Date(now()) })
          .where(eq(sessions.id, id));
        return;
      }
      if (row.seconds === 0) {
        await db
          .update(sessions)
          .set({ credits: 0, chargedAt: new Date(now()) })
          .where(eq(sessions.id, id));
        return;
      }
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt && retryMs) await new Promise((done) => setTimeout(done, attempt * retryMs));
        try {
          const asked = now();
          const charged = await deps.media.chargeCall(row.wallet, {
            idempotencyKey: `relay-voice:${row.id}`,
            engine: HOUSE_VOICE_ENGINE,
            seconds: row.seconds,
          });
          // The balance the wallet just gave first, then the hold goes: never a moment counted neither way. That
          // balance already holds this session's charge, so the session is named: it is never counted against it again.
          deps.charges.noteBalance(row.wallet, charged.balance, { asked, includes: [row.id] });
          await db
            .update(sessions)
            .set({ credits: charged.credits, unpaid: charged.unpaid, chargedAt: new Date(now()) })
            .where(eq(sessions.id, id));
          return;
        } catch (error) {
          if (refusedForGood(error)) {
            // Sent again it would be refused again: parked, and what it held no longer counts against the wallet.
            await db
              .update(sessions)
              .set({ failedAt: new Date(now()), heldCredits: 0 })
              .where(eq(sessions.id, id));
            deps.log?.warn("wallet relay: the wallet refused a house voice session's charge; it is parked", {
              status: error.status,
              error: error.message,
            });
            return;
          }
          deps.log?.warn("wallet relay: the wallet didn't take a house voice session", {
            attempt,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } finally {
      charging.delete(id);
    }
  }

  /** A running session's seconds so far (when known) and its heartbeat: no other process takes it as lost. */
  const persist = (id: string, seconds: number | null) =>
    db
      .update(sessions)
      .set({ watchedAt: new Date(now()), ...(seconds !== null ? { seconds } : {}) })
      .where(and(eq(sessions.id, id), isNull(sessions.endedAt)))
      .catch(() => {});

  // ─── The house voice ───────────────────────────────────────────────────────

  /**
   * `GET voice/house`, before the socket opens: the wallet must pay a minute at the `qwen-live` price beyond what the
   * workspace's other sessions hold. The session is written now (its key used, its limit held), and waits for its
   * socket a little while.
   */
  async function startHouse(input: {
    installationId: string;
    wallet: string;
    key: unknown;
    maxSeconds?: unknown;
  }): Promise<RelayVoiceRefusal | { ok: true; id: string }> {
    if (!deps.houseKey) return refusal(404, "service_off", "This relay has no house voice");
    if (!isUuid(input.key)) return refusal(400, "invalid_key", "A session's key is its uuid");
    const asked = Number(input.maxSeconds);
    const cap = Number.isInteger(asked) && asked > 0 ? Math.min(asked, RELAY_VOICE_LIMITS.maxSeconds) : 0;
    if (!cap) return refusal(400, "invalid_request", "maxSeconds is a whole number of seconds");
    const perMinute = await perMinuteOfHouse();
    const creditsPerUsd = await deps.charges.creditsFor(1e9);
    const made = await reserveSession({
      installationId: input.installationId,
      wallet: input.wallet,
      key: input.key,
      service: "house-voice",
      cap,
      perMinute,
    });
    if (!made.ok) return made;
    const id = made.id;
    const timer = unref(
      setTimeout(() => {
        if (!pendingHouse.delete(id)) return;
        void endRow(id, 0, perMinute)
          .then(() => charge(id))
          .catch(() => {});
      }, RELAY_VOICE_LIMITS.pendingMs),
    );
    pendingHouse.set(id, { id, wallet: input.wallet, maxSeconds: made.maxSeconds, perMinute, creditsPerUsd, timer });
    return { ok: true, id };
  }

  /** A house voice session's socket couldn't open: nothing to pay. */
  function dropHouse(id: string) {
    const pending = pendingHouse.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingHouse.delete(id);
    void endRow(id, 0, pending.perMinute)
      .then(() => charge(id))
      .catch(() => {});
  }

  /**
   * The installation's socket opened: the model's opens with the house key, the installation's frames pass only in the
   * shapes and at the pace `houseSession` sends them (anything else ends the session), the model's pass as they are.
   * It is billed at least as TALOS's own site bills it (`openHouseRelay`): every second from the model's socket
   * opening to the end, less the spans the installation said it was muted while the voice wasn't answering, and never
   * less than the audio that crossed either way (sent faster than real time, it still costs its length). And never less
   * than what its answers cost the house: the provider bills by token, the context it reads included, so each
   * `response.done`'s usage at the house's price plus the margin is turned into the seconds it is worth at the
   * minute's price, and the session is billed the larger. It ends at what the wallet pays for, at its limit, or when a
   * side closes, and is charged once. Null: no such session waiting.
   */
  function openHouse(id: string, installation: RelayPeer): RelayPipe | null {
    const pending = pendingHouse.get(id);
    pendingHouse.delete(id);
    if (!pending || !deps.houseKey) return null;
    clearTimeout(pending.timer);
    const { maxSeconds, perMinute, creditsPerUsd } = pending;
    liveIds.add(id);
    let model: SidebandSocket | null = null;
    let modelOpen = false;
    let ended = false;
    let muted = false;
    let answering = false;
    let activeMs = 0;
    let lastTick = now();
    let inBytes = 0;
    let outBytes = 0;
    let persistedAt = now();
    /** What its answers cost the house so far (the model's own usage), in nano-USD. */
    let costNanoUsd = 0;
    let items = 0;
    const itemPace = pace(RELAY_VOICE_LIMITS.items, now);
    const answerPace = pace(RELAY_VOICE_LIMITS.answers, now);
    const updatePace = pace(RELAY_VOICE_LIMITS.updates, now);
    const queue: string[] = [];

    /**
     * The seconds billed so far: the time it ran unmuted, the audio that crossed, or what its answers cost at the
     * minute's price, whichever is more.
     */
    const billed = () =>
      Math.min(
        maxSeconds,
        Math.max(
          Math.ceil(activeMs / 1000),
          Math.ceil(inBytes / PCM_BYTES_PER_SECOND),
          Math.ceil(outBytes / PCM_BYTES_PER_SECOND),
          Math.ceil((((costNanoUsd / 1e9) * creditsPerUsd) / perMinute) * 60),
        ),
      );

    /** The time since the last look, billed unless muted while the voice wasn't answering. */
    const accrue = () => {
      const at = now();
      if (modelOpen && (!muted || answering)) activeMs += Math.max(0, at - lastTick);
      lastTick = at;
      return at;
    };
    const tick = () => {
      const at = accrue();
      if (ended) return;
      if (at - persistedAt >= PERSIST_EVERY_MS) {
        persistedAt = at;
        void persist(id, billed());
      }
      if (billed() >= maxSeconds) end("wallet_limit");
    };

    function end(_reason: string) {
      if (ended) return;
      accrue();
      ended = true;
      clearInterval(ticker);
      clearTimeout(limit);
      liveIds.delete(id);
      try {
        model?.close();
      } catch {}
      try {
        installation.close();
      } catch {}
      void endRow(id, billed(), perMinute, costNanoUsd)
        .then(() => charge(id))
        .catch((error) =>
          deps.log?.warn("wallet relay: a house voice session didn't settle", {
            error: error instanceof Error ? error.message : String(error),
          }),
        );
    }

    const ticker = unref(setInterval(tick, 1000));
    const limit = unref(setTimeout(() => end("limit"), maxSeconds * 1000));
    try {
      model = deps.openHouse(HOUSE_VOICE_URL, deps.houseKey, {
        open: () => {
          lastTick = now();
          modelOpen = true;
          for (const frame of queue.splice(0)) model?.send(frame);
        },
        message: (data) => {
          if (ended) return;
          // What the voice is doing, as the model says it: an answer being made is billed even while muted.
          const created = data.includes('"response.created"');
          const done = data.includes('"response.done"');
          if (created || done) {
            accrue();
            answering = created;
          }
          // What the answer cost the house: billed when it is worth more than the time.
          if (done) costNanoUsd += houseAnswerCost(data);
          const audio = outputAudioBytes(data);
          if (audio) {
            tick();
            outBytes += audio;
          }
          installation.send(data);
          if (audio || done) tick();
        },
        close: () => end("model_closed"),
      });
    } catch {
      end("unavailable");
      return null;
    }
    return {
      message(data) {
        if (ended) return;
        const frame = data.length > RELAY_VOICE_LIMITS.frameBytes ? null : houseFrame(data);
        if (!frame) return end("refused");
        tick();
        if (frame.kind === "mute" || frame.kind === "unmute") {
          muted = frame.kind === "mute";
          return;
        }
        if (frame.kind === "command") {
          // At the pace `houseSession` keeps: a session that goes past it is driven by something else.
          const allowed =
            frame.command === "answer"
              ? answerPace()
              : frame.command === "settings"
                ? updatePace()
                : ++items <= RELAY_VOICE_LIMITS.items.total && itemPace();
          if (!allowed) return end("too_fast");
        }
        if (frame.kind === "audio") {
          // A muted microphone sends nothing: what comes anyway doesn't reach the model.
          if (muted) return;
          inBytes += frame.bytes;
          tick();
          if (ended) return;
        }
        if (modelOpen) model?.send(data);
        else if (queue.length < RELAY_VOICE_LIMITS.queuedFrames) queue.push(data);
      },
      close() {
        end("ended");
      },
    };
  }

  // ─── Gemini Live (addendum 2026-12-11) ─────────────────────────────────────

  const geminiModel = deps.geminiModel || GEMINI_LIVE_MODEL;
  const pendingGemini = new Map<string, HouseLive>();
  /** Gemini Live's minute in credits, at the meter's price (its estimate by the second, plus the margin). */
  const perMinuteOfGemini = async () =>
    Math.max(1, Math.ceil(await deps.charges.creditsFor(geminiVoiceCostForSeconds(60))));

  /**
   * `GET voice/gemini`, before the socket opens: the wallet must pay a minute of Gemini Live beyond what the
   * workspace's other sessions hold. Each socket is a session of its own (an installation that resumes a session on a
   * new socket opens a new one, by a new key), written now and waiting for its socket a little while.
   */
  async function startGemini(input: {
    installationId: string;
    wallet: string;
    key: unknown;
    maxSeconds?: unknown;
  }): Promise<RelayVoiceRefusal | { ok: true; id: string }> {
    if (!deps.geminiKey || !deps.openGemini) return refusal(404, "service_off", "This relay has no Gemini Live");
    if (!isUuid(input.key)) return refusal(400, "invalid_key", "A session's key is its uuid");
    const asked = Number(input.maxSeconds);
    const cap = Number.isInteger(asked) && asked > 0 ? Math.min(asked, RELAY_VOICE_LIMITS.maxSeconds) : 0;
    if (!cap) return refusal(400, "invalid_request", "maxSeconds is a whole number of seconds");
    const perMinute = await perMinuteOfGemini();
    const creditsPerUsd = await deps.charges.creditsFor(1e9);
    const made = await reserveSession({
      installationId: input.installationId,
      wallet: input.wallet,
      key: input.key,
      service: "gemini-live",
      cap,
      perMinute,
    });
    if (!made.ok) return made;
    const id = made.id;
    const timer = unref(
      setTimeout(() => {
        if (!pendingGemini.delete(id)) return;
        void endRow(id, 0, perMinute, 0)
          .then(() => charge(id))
          .catch(() => {});
      }, RELAY_VOICE_LIMITS.pendingMs),
    );
    pendingGemini.set(id, { id, wallet: input.wallet, maxSeconds: made.maxSeconds, perMinute, creditsPerUsd, timer });
    return { ok: true, id };
  }

  /** A Gemini Live session's socket couldn't open: nothing to pay. */
  function dropGemini(id: string) {
    const pending = pendingGemini.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingGemini.delete(id);
    void endRow(id, 0, pending.perMinute, 0)
      .then(() => charge(id))
      .catch(() => {});
  }

  /**
   * The installation's socket opened: the model's opens with the house key; the installation's frames pass only in the
   * shapes and at the pace `geminiSession` sends them (the setup first, with the relay's model in it; anything else
   * ends the session), the model's pass as they are. It is billed what the model reported it cost (each message's
   * `usageMetadata`, as this server bills its own sessions), else, for a session that reported nothing, its seconds
   * from the model's setup on at Gemini's estimate; it ends at what the wallet pays for, at its limit, or when a side
   * closes, and is charged once. Null: no such session waiting.
   */
  function openGemini(id: string, installation: RelayPeer): RelayPipe | null {
    const pending = pendingGemini.get(id);
    pendingGemini.delete(id);
    const open = deps.openGemini;
    if (!pending || !deps.geminiKey || !open) return null;
    clearTimeout(pending.timer);
    const { maxSeconds, perMinute, creditsPerUsd } = pending;
    liveIds.add(id);
    let model: SidebandSocket | null = null;
    let modelOpen = false;
    let setUp = false;
    let started = false;
    let ended = false;
    let startedAt = 0;
    let inBytes = 0;
    let costNanoUsd = 0;
    let persistedAt = now();
    let items = 0;
    const itemPace = pace(RELAY_VOICE_LIMITS.items, now);
    const queue: string[] = [];

    /** The seconds it is worth: the time since the model set up, the audio sent, or what it cost at a minute's price. */
    const worth = () =>
      Math.min(
        maxSeconds,
        Math.max(
          started ? Math.ceil((now() - startedAt) / 1000) : 0,
          Math.ceil(inBytes / (2 * 16_000)),
          Math.ceil((((costNanoUsd / 1e9) * creditsPerUsd) / perMinute) * 60),
        ),
      );
    const tick = () => {
      if (ended) return;
      const at = now();
      if (at - persistedAt >= PERSIST_EVERY_MS) {
        persistedAt = at;
        void db
          .update(sessions)
          .set({ watchedAt: new Date(at), seconds: worth(), costNanoUsd: Math.round(costNanoUsd) })
          .where(and(eq(sessions.id, id), isNull(sessions.endedAt)))
          .catch(() => {});
      }
      if (worth() >= maxSeconds) end("wallet_limit");
    };

    function end(_reason: string) {
      if (ended) return;
      ended = true;
      clearInterval(ticker);
      clearTimeout(limit);
      liveIds.delete(id);
      try {
        model?.close();
      } catch {}
      try {
        installation.close();
      } catch {}
      // A session the model never set up costs nothing.
      const seconds = started || costNanoUsd > 0 ? worth() : 0;
      void endRow(id, seconds, perMinute, costNanoUsd)
        .then(() => charge(id))
        .catch((error) =>
          deps.log?.warn("wallet relay: a Gemini Live session didn't settle", {
            error: error instanceof Error ? error.message : String(error),
          }),
        );
    }

    const ticker = unref(setInterval(tick, 1000));
    const limit = unref(setTimeout(() => end("limit"), maxSeconds * 1000));
    try {
      model = open(GEMINI_LIVE_URL, deps.geminiKey, {
        open: () => {
          modelOpen = true;
          for (const frame of queue.splice(0)) model?.send(frame);
        },
        message: (data) => {
          if (ended) return;
          if (!started && data.includes("setupComplete")) {
            started = true;
            startedAt = now();
          }
          const cost = geminiMessageCost(data);
          if (cost > 0) costNanoUsd += cost;
          installation.send(data);
          if (cost > 0) tick();
        },
        close: () => end("model_closed"),
      });
    } catch {
      end("unavailable");
      return null;
    }
    return {
      message(data) {
        if (ended) return;
        const frame = data.length > RELAY_VOICE_LIMITS.frameBytes ? null : geminiFrame(data, geminiModel);
        // The setup first and once: anything before it, or a second one, isn't `geminiSession`'s.
        if (!frame || (frame.kind === "setup") === setUp) return end("refused");
        let out = data;
        if (frame.kind === "setup") {
          setUp = true;
          out = frame.frame;
        } else if (frame.kind === "command") {
          if (++items > RELAY_VOICE_LIMITS.items.total || !itemPace()) return end("too_fast");
        } else if (frame.kind === "audio") {
          inBytes += frame.bytes;
          tick();
          if (ended) return;
        }
        if (modelOpen) model?.send(out);
        else if (queue.length < RELAY_VOICE_LIMITS.queuedFrames) queue.push(out);
      },
      close() {
        end("ended");
      },
    };
  }

  // ─── GPT-Live ──────────────────────────────────────────────────────────────

  /**
   * Hangs a session up at OpenAI by its id, on its documented REST route (`POST /live/sessions/{id}/hangup`), never on
   * the sideband that may just have failed (addendum 2026-12-05). True when OpenAI confirmed: it hung up (2xx), or
   * has no such session (404). False when it couldn't be asked or didn't confirm (no answer, a 5xx, the key refused,
   * too many requests): nothing is known.
   */
  async function hangUp(providerSessionId: string): Promise<boolean> {
    if (!deps.openaiKey) return false;
    const res = await (deps.fetch ?? fetch)(
      `${LIVE_VOICE_API}/live/sessions/${encodeURIComponent(providerSessionId)}/hangup`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${deps.openaiKey}` },
        signal: AbortSignal.timeout(10_000),
      },
    ).catch(() => null);
    await res?.body?.cancel().catch(() => undefined);
    return res !== null && (res.ok || res.status === 404);
  }

  /**
   * Asks OpenAI to close a session by its id (the installation talks to it straight over WebRTC, so only OpenAI can end
   * it): hung up on the REST route, and when that isn't confirmed, the session's close sent on a sideband of its own.
   */
  function closeAtProvider(providerSessionId: string) {
    void hangUp(providerSessionId).then((done) => {
      if (!done) closeOnSideband(providerSessionId);
    });
  }

  /** The session's close sent on a sideband opened for it alone, until the socket opens, then the socket closed. */
  function closeOnSideband(providerSessionId: string) {
    const open = deps.openSideband;
    const key = deps.openaiKey;
    if (!open || !key) return;
    let socket: SidebandSocket | null = null;
    let tries = 0;
    const close = JSON.stringify({ type: "session.close" });
    const done = () => {
      clearInterval(again);
      clearTimeout(stop);
      try {
        socket?.close();
      } catch {}
    };
    const again = unref(
      setInterval(() => {
        if (++tries > 10) return done();
        socket?.send(close);
      }, 1000),
    );
    const stop = unref(setTimeout(done, 12_000));
    try {
      socket = open(`${LIVE_VOICE_API.replace(/^http/, "ws")}/live/sessions/${providerSessionId}/attach`, key, {
        message(data) {
          if (data.includes('"session.closed"')) done();
          else socket?.send(close);
        },
        close: done,
      });
      socket.send(close);
    } catch {
      done();
    }
  }

  async function settleGptLive(watch: GptLiveWatch) {
    if (gptLive.get(watch.providerSessionId) !== watch) return;
    gptLive.delete(watch.providerSessionId);
    liveIds.delete(watch.id);
    for (const t of watch.timers) clearTimeout(t);
    try {
      watch.upstream?.close();
    } catch {}
    for (const client of watch.clients) {
      try {
        client.close();
      } catch {}
    }
    // At least the time it ran (OpenAI's count may stop when the relay's line does), never past what was paid for.
    const clock = Math.max(0, Math.round((now() - watch.startedAt) / 1000));
    const seconds = Math.min(watch.maxSeconds, Math.max(watch.seconds ?? 0, clock));
    await endRow(watch.id, seconds, watch.perMinute);
    await charge(watch.id);
  }

  /**
   * Watches a GPT-Live session in this process: its heartbeat renewed on its row, at `remainingMs` OpenAI asked to close
   * it (on a sideband of its own if the relay's was lost), and if nothing answers by 30 seconds later the clock settles
   * it. Its sideband is opened at once.
   */
  function watchGptLive(watch: GptLiveWatch, remainingMs: number) {
    const sessionId = watch.providerSessionId;
    gptLive.set(sessionId, watch);
    liveIds.add(watch.id);
    void persist(watch.id, watch.seconds);
    watch.timers.push(
      unref(
        setTimeout(() => {
          if (watch.upstream) watch.upstream.send(JSON.stringify({ type: "session.close" }));
          else closeAtProvider(sessionId);
        }, remainingMs),
      ),
    );
    watch.timers.push(unref(setTimeout(() => void settleGptLive(watch).catch(() => {}), remainingMs + 30_000)));
    watch.timers.push(unref(setInterval(() => void persist(watch.id, watch.seconds), heartbeatMs)));
    connect(watch);
  }

  /**
   * The relay's own sideband on a session, by its id. When it drops it is opened again (three tries since it last
   * opened); past them the session leaves this process (`orphan`) and the sweep takes it up.
   */
  function connect(watch: GptLiveWatch) {
    const sessionId = watch.providerSessionId;
    if (!deps.openSideband || !deps.openaiKey || gptLive.get(sessionId) !== watch) return;
    let opened = false;
    const attached = () => {
      if (opened) return;
      opened = true;
      watch.tries = 0;
      watch.onAttach?.();
    };
    const lost = () => {
      watch.upstream = null;
      if (gptLive.get(sessionId) !== watch) return;
      // The sweep taking it up asks next whether OpenAI answers, never again here.
      if (!opened && watch.onFail) return watch.onFail();
      if (watch.tries++ < 3) watch.timers.push(unref(setTimeout(() => connect(watch), 1000 * watch.tries)));
      else orphan(watch);
    };
    try {
      watch.upstream = deps.openSideband(
        `${LIVE_VOICE_API.replace(/^http/, "ws")}/live/sessions/${sessionId}/attach`,
        deps.openaiKey,
        {
          open: attached,
          message(data) {
            attached();
            let event: { type?: string; usage?: { seconds?: number } } = {};
            try {
              event = JSON.parse(data);
            } catch {}
            if (typeof event.usage?.seconds === "number") {
              watch.seconds = Math.max(watch.seconds ?? 0, event.usage.seconds);
              if (now() - watch.persistedAt >= PERSIST_EVERY_MS) {
                watch.persistedAt = now();
                void persist(watch.id, watch.seconds);
              }
            }
            for (const client of watch.clients) client.send(data);
            if (event.type === "session.closed") void settleGptLive(watch).catch(() => {});
          },
          close: lost,
        },
      );
    } catch {
      lost();
    }
  }

  /**
   * The relay's line to OpenAI can't be kept: the session leaves this process, its heartbeat stops, and the sweep takes
   * it up at its next tick (watched again by its id, or settled by what it learns there). Never charged here.
   */
  function orphan(watch: GptLiveWatch) {
    if (gptLive.get(watch.providerSessionId) !== watch) return;
    gptLive.delete(watch.providerSessionId);
    liveIds.delete(watch.id);
    for (const t of watch.timers) clearTimeout(t);
    try {
      watch.upstream?.close();
    } catch {}
    for (const client of watch.clients) {
      try {
        client.close();
      } catch {}
    }
  }

  /**
   * A GPT-Live session no process watches (a restart, or a sideband that never opened), taken up by the sweep
   * (docs/adr/doug-0135-doug-wallet.md §8.3). Its sideband opened again: watched here as if it had never been lost,
   * metered by the clock from its start until it ends or reaches its limit. Its sideband won't open: it is hung up on
   * OpenAI's REST route (`hangUp`), never judged over from the sideband that failed (addendum 2026-12-05). OpenAI
   * confirmed: billed from its start until now, never past its limit. Not confirmed: left open for the next tick, which
   * attaches and hangs up again, its clock still running, and billed its whole limit once that limit has passed. True
   * when it was settled.
   */
  async function adoptGptLive(row: typeof sessions.$inferSelect): Promise<boolean> {
    const providerSessionId = row.providerSessionId as string;
    const startedAt = row.startedAt.getTime();
    const perMinute = await perMinuteOfGptLive();
    const remainingMs = Math.max(0, row.maxSeconds * 1000 - (now() - startedAt));
    const watch: GptLiveWatch = {
      id: row.id,
      providerSessionId,
      installationId: row.installationId,
      wallet: row.wallet,
      startedAt,
      maxSeconds: row.maxSeconds,
      perMinute,
      seconds: row.seconds > 0 ? row.seconds : null,
      upstream: null,
      clients: new Set(),
      timers: [],
      persistedAt: now(),
      tries: 0,
    };
    const attached = await new Promise<boolean>((done) => {
      const timer = unref(setTimeout(() => done(false), attachWaitMs));
      watch.onAttach = () => {
        clearTimeout(timer);
        done(true);
      };
      watch.onFail = () => {
        clearTimeout(timer);
        done(false);
      };
      watchGptLive(watch, remainingMs);
    });
    watch.onAttach = undefined;
    watch.onFail = undefined;
    if (attached) return false;
    orphan(watch);
    const clock = Math.round((now() - startedAt) / 1000);
    if (await hangUp(providerSessionId)) {
      // OpenAI's own word that it isn't running now: billed until now, never past its limit.
      await endRow(row.id, Math.min(row.maxSeconds, Math.max(row.seconds, clock)), perMinute);
    } else if (clock >= row.maxSeconds) {
      closeAtProvider(providerSessionId);
      await endRow(row.id, row.maxSeconds, perMinute);
    } else return false;
    await charge(row.id);
    return true;
  }

  /**
   * `POST voice/gpt-live/sessions`: checked and pinned, refused without a minute's credits beyond what the wallet's
   * other sessions and calls hold, created at OpenAI with the house key, then watched here on its own sideband (whether
   * or not the installation attaches), closed at what the wallet pays for and charged when it ends: at least the
   * wall-clock time it ran. Answers what OpenAI answered, and the seconds it may run in `maxSeconds` beside it.
   */
  async function createGptLive(input: {
    installationId: string;
    wallet: string;
    body: unknown;
  }): Promise<RelayVoiceRefusal | { ok: true; status: number; body: string; maxSeconds: number }> {
    if (!deps.openaiKey) return refusal(404, "service_off", "This relay has no GPT-Live");
    const asked = parseGptLiveRequest(input.body);
    if (!asked) return refusal(400, "invalid_request", "That isn't a GPT-Live session TALOS's apps open");
    const perMinute = await perMinuteOfGptLive();
    const made = await reserveSession({
      installationId: input.installationId,
      wallet: input.wallet,
      key: asked.key,
      service: "gpt-live",
      cap: asked.maxSeconds,
      perMinute,
    });
    if (!made.ok) return made;
    const { maxSeconds } = made;
    const row = { id: made.id };
    const res = await (deps.fetch ?? fetch)(`${LIVE_VOICE_API}/live/sessions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deps.openaiKey}`,
        "Content-Type": "application/json",
        "OpenAI-Safety-Identifier": relaySafetyId(input.installationId, asked.safetyIdentifier),
      },
      body: JSON.stringify({
        session: {
          model: LIVE_VOICE_MODEL,
          instructions: asked.instructions,
          audio: { output: { voice: asked.voice } },
          delegation: { type: "client" },
        },
        transport: { type: "webrtc", sdp: asked.sdp },
      }),
      signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    const text = res ? await res.text().catch(() => "") : "";
    let sessionId: unknown;
    try {
      sessionId = res?.ok ? (JSON.parse(text) as { session?: { id?: unknown } }).session?.id : undefined;
    } catch {}
    if (!res?.ok || typeof sessionId !== "string") {
      // Nothing opened at OpenAI: the key may be used again (a voice it didn't know, tried with the default one).
      await db.delete(sessions).where(eq(sessions.id, row.id));
      if (!res || res.ok || res.status === 401 || res.status === 403 || res.status >= 500)
        return refusal(503, "gpt_live_unavailable", "GPT-Live didn't answer on the house key");
      return { ok: true, status: res.status, body: text.slice(0, 2000), maxSeconds };
    }
    await db.update(sessions).set({ providerSessionId: sessionId }).where(eq(sessions.id, row.id));
    watchGptLive(
      {
        id: row.id,
        providerSessionId: sessionId,
        installationId: input.installationId,
        wallet: input.wallet,
        startedAt: now(),
        maxSeconds,
        perMinute,
        seconds: null,
        upstream: null,
        clients: new Set(),
        timers: [],
        persistedAt: now(),
        tries: 0,
      },
      maxSeconds * 1000,
    );
    return { ok: true, status: res.status, body: text, maxSeconds };
  }

  /** Whether an installation may attach to a GPT-Live session: only the one that created it, while it runs. */
  function gptLiveAttachable(installationId: string, providerSessionId: string) {
    return gptLive.get(providerSessionId)?.installationId === installationId;
  }

  /**
   * `GET voice/gpt-live/sessions/:id/attach`: the installation's sideband, piped to the relay's own. What it sends is
   * checked (the server's own commands); what OpenAI says goes to it as it is.
   */
  function attachGptLive(installationId: string, providerSessionId: string, client: RelayPeer): RelayPipe | null {
    const watch = gptLive.get(providerSessionId);
    if (!watch || watch.installationId !== installationId) return null;
    watch.clients.add(client);
    return {
      message(data) {
        if (sidebandCommand(data)) watch.upstream?.send(data);
      },
      close() {
        watch.clients.delete(client);
      },
    };
  }

  // ─── What was charged, and the sweep ──────────────────────────────────────

  /** `GET voice/sessions/:key`: only to the installation that opened it. */
  async function charged(installationId: string, key: string): Promise<RelayVoiceCharge | null> {
    if (!isUuid(key)) return null;
    const [row] = await db
      .select()
      .from(sessions)
      .where(and(eq(sessions.installationId, installationId), eq(sessions.key, key)));
    if (!row) return null;
    return {
      seconds: row.seconds,
      credits: row.chargedAt ? (row.credits ?? 0) : null,
      unpaid: row.unpaid,
      ended: row.endedAt !== null,
    };
  }

  /**
   * The workers' tick: sessions no process watches (their heartbeat a minute old: a restart, or a GPT-Live sideband
   * that never opened) taken up, and ended ones the wallet service didn't take charged again by the same key. Never
   * throws. A lost house voice session is charged the seconds last written (its sockets ended with the process); a lost
   * GPT-Live session ran on at OpenAI, so it is attached again by its id (`adoptGptLive`). Each is claimed by renewing
   * its heartbeat, so two processes never take up the same one.
   */
  async function sweep(): Promise<number> {
    let settled = 0;
    try {
      const at = now();
      const cut = new Date(at - LOST_AFTER_MS).toISOString();
      const heartbeat = sql`coalesce(${sessions.watchedAt}, ${sessions.startedAt})`;
      const lost = await db
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(isNull(sessions.endedAt), lt(heartbeat, sql`${cut}::timestamptz`)))
        .limit(100);
      const adopting: Promise<boolean>[] = [];
      for (const { id } of lost) {
        if (liveIds.has(id) || pendingHouse.has(id) || pendingGemini.has(id)) continue;
        const [row] = await db
          .update(sessions)
          .set({ watchedAt: new Date(at) })
          .where(and(eq(sessions.id, id), isNull(sessions.endedAt), lt(heartbeat, sql`${cut}::timestamptz`)))
          .returning();
        if (!row) continue;
        if (row.service === "gpt-live" && row.providerSessionId) {
          adopting.push(adoptGptLive(row).catch(() => false));
          continue;
        }
        // Nothing opened at OpenAI (the process went while it was being created): nothing to pay.
        if (row.service === "gpt-live") await endRow(id, 0, await perMinuteOfGptLive());
        // Gemini Live's sockets ended with the process: its seconds and reported cost as last written.
        else if (row.service === "gemini-live")
          await endRow(id, Math.min(row.seconds, row.maxSeconds), await perMinuteOfGemini(), row.costNanoUsd);
        else await endRow(id, Math.min(row.seconds, row.maxSeconds), await perMinuteOfHouse());
        await charge(id);
        settled++;
      }
      settled += (await Promise.all(adopting)).filter(Boolean).length;
      const unpaid = await db
        .select({ id: sessions.id })
        .from(sessions)
        .where(
          and(
            isNotNull(sessions.endedAt),
            isNull(sessions.chargedAt),
            isNull(sessions.failedAt),
            lt(sessions.endedAt, new Date(at - 30_000)),
          ),
        )
        .limit(100);
      for (const { id } of unpaid) {
        await charge(id);
        settled++;
      }
    } catch (error) {
      deps.log?.warn("wallet relay: the voice sweep failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return settled;
  }

  return {
    houseServed: () => Boolean(deps.houseKey),
    gptLiveServed: () => Boolean(deps.openaiKey),
    geminiServed: () => Boolean(deps.geminiKey && deps.openGemini),
    startHouse,
    dropHouse,
    openHouse,
    startGemini,
    dropGemini,
    openGemini,
    createGptLive,
    gptLiveAttachable,
    attachGptLive,
    charged,
    sweep,
  };
}

// ─── The installation's side ─────────────────────────────────────────────────

/** Opens a socket with headers (Bun's own option), as the relay's sockets need its credentials. */
export type DialSocket = (
  url: string,
  headers: Record<string, string>,
  on: { open?(): void; message(data: string): void; close(): void },
) => SidebandSocket;

export const bunDialSocket: DialSocket = (url, headers, on) => {
  const ws = new WebSocket(url, { headers } as unknown as string[]);
  ws.onopen = () => on.open?.();
  ws.onmessage = (e) =>
    on.message(typeof e.data === "string" ? e.data : new TextDecoder().decode(e.data as ArrayBuffer));
  ws.onclose = () => on.close();
  ws.onerror = () => {};
  return {
    send: (data) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(data);
    },
    close: () => ws.close(),
  };
};

/** A socket whose address comes later (the relay's credentials are read first): sends wait until it is dialled. */
function laterSocket(
  where: Promise<{ url: string; headers: Record<string, string> }>,
  dial: DialSocket,
  on: { open?(): void; message(data: string): void; close(): void },
): SidebandSocket {
  let socket: SidebandSocket | null = null;
  let closed = false;
  const queue: string[] = [];
  where.then(
    ({ url, headers }) => {
      if (closed) return on.close();
      try {
        socket = dial(url, headers, {
          open: () => {
            for (const frame of queue.splice(0)) socket?.send(frame);
            on.open?.();
          },
          message: on.message,
          close: on.close,
        });
      } catch {
        on.close();
      }
    },
    () => on.close(),
  );
  return {
    send(data) {
      if (socket) socket.send(data);
      else if (queue.length < RELAY_VOICE_LIMITS.queuedFrames) queue.push(data);
    },
    close() {
      closed = true;
      socket?.close();
    },
  };
}

export interface RelayVoiceClient {
  /** The house voice's model socket, through the relay (`GET voice/house`); the url and key are the relay's own. */
  openHouse: OpenHouseSocket;
  /**
   * Gemini Live's model socket, through the relay (`GET voice/gemini`, addendum 2026-12-11): each socket a session of
   * its own at the relay, by a new key (a resumed session opens a new one), so the url and key here are ignored.
   */
  openGemini: OpenHouseSocket;
  /** `POST voice/gpt-live/sessions`: the relay's answer, as it came. */
  createGptLive(
    orgId: string,
    body: { key: string; maxSeconds: number; safetyIdentifier: string; session: object; transport: object },
  ): Promise<Response>;
  /** GPT-Live's sideband through the relay (`GET voice/gpt-live/sessions/:id/attach`). */
  attachGptLive(
    orgId: string,
    providerSessionId: string,
    on: { message(data: string): void; close(): void },
  ): SidebandSocket;
  /** What the relay charged for a session (`GET voice/sessions/:key`); throws when the relay didn't answer. */
  charged(orgId: string, key: string): Promise<RelayVoiceCharge | null>;
}

export function createRelayVoiceClient(relay: WalletRelayClient, dial: DialSocket = bunDialSocket): RelayVoiceClient {
  return {
    openHouse(_url, _apiKey, on, session) {
      if (!session) {
        queueMicrotask(() => on.close());
        return { send() {}, close() {} };
      }
      return laterSocket(
        relay.socket("voice/house", {
          org: session.orgId,
          query: { key: session.sessionId, maxSeconds: String(session.maxSeconds) },
        }),
        dial,
        on,
      );
    },
    openGemini(_url, _apiKey, on, session) {
      if (!session) {
        queueMicrotask(() => on.close());
        return { send() {}, close() {} };
      }
      return laterSocket(
        relay.socket("voice/gemini", {
          org: session.orgId,
          query: { key: crypto.randomUUID(), maxSeconds: String(session.maxSeconds) },
        }),
        dial,
        on,
      );
    },
    createGptLive(orgId, body) {
      return relay.request("voice/gpt-live/sessions", {
        method: "POST",
        org: orgId,
        body: JSON.stringify(body),
        timeoutMs: 25_000,
      });
    },
    attachGptLive(orgId, providerSessionId, on) {
      return laterSocket(
        relay.socket(`voice/gpt-live/sessions/${encodeURIComponent(providerSessionId)}/attach`, { org: orgId }),
        dial,
        on,
      );
    },
    async charged(orgId, key) {
      const res = await relay.request(`voice/sessions/${encodeURIComponent(key)}`, { org: orgId, timeoutMs: 15_000 });
      if (res.status === 404) {
        await res.body?.cancel().catch(() => undefined);
        return null;
      }
      if (!res.ok) throw new Error(`the wallet relay answered ${res.status}`);
      return (await res.json()) as RelayVoiceCharge;
    },
  };
}
