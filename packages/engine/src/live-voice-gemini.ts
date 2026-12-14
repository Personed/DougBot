import { type GeminiVoiceTokens, geminiVoiceCost } from "@talos/providers/live-voice";
import {
  HOUSE_BASE_INSTRUCTIONS_MAX_CHARS,
  type HouseSessionSetup,
  type LiveDialectCommand,
  type LiveDialectEvent,
  START_CUE,
  WORK_TOOL,
} from "./live-voice-house";

/**
 * A Gemini Live session (docs/adr/doug-0157-gemini-live-voice.md): Google's `BidiGenerateContent` socket, translated to
 * and from the GPT-Live events the apps and the server already use (ADR doug-0006), the same way the house voice is
 * (`houseSession`, docs/adr/doug-0036-house-voice.md), so a call, a room, Ouvir and a sample work the same on any voice.
 * Pure: it gets the model's messages and the app's commands, and says what to send each way. The relay
 * (`openHouseRelay` in `live-voice.ts`) owns the sockets.
 *
 * What maps to what:
 * - `setupComplete` is the session starting; a voice that speaks first is then given a cue, since the model won't
 *   answer an empty conversation.
 * - The model's audio parts (PCM16 at 24 kHz, base64) go to the app as binary frames; its transcripts as deltas.
 * - `interrupted` (the person talked over the voice) is `session.speech.started`, so the app empties what it was going
 *   to play; `turnComplete` is `session.output.done`.
 * - Delegating is the function `get_work_done`: its call becomes `session.delegation.created`, and the work's answer
 *   (`session.commentary.append` on it) the function's response, after which the model speaks on its own.
 * - Quiet notes and instructions added during the call are text turns that don't complete the turn; a line to say now
 *   is a text turn that does. Any text turn cuts what the model is saying, so they wait for its turn to end.
 * - Muting drops the app's audio here and tells the model the stream paused.
 * - `goAway` and a socket that drops are taken as a new socket resumed with the latest handle
 *   (`sessionResumptionUpdate`): the app's socket stays open, and what was said in between waits for the new one.
 */

export interface GeminiSessionSetup extends HouseSessionSetup {
  /** The model's id, without `models/`. */
  model: string;
}

export interface GeminiSessionOut {
  /** To the model, as JSON. */
  upstream(message: object): void;
  /** To the app and the server's side of the call. */
  event(event: LiveDialectEvent): void;
  /** The voice's audio, PCM16 at 24 kHz, to the app. */
  audio(pcm: Uint8Array): void;
  /** The model asked to be reconnected (`goAway`): the relay opens a new socket, then calls `open()` again. */
  reconnect(): void;
}

/** The function the model calls to hand work to the agent, in Gemini's declaration (its schema's types in capitals). */
const WORK_FUNCTION = {
  name: WORK_TOOL,
  description:
    'Hands work to your real self in the chat, with your tools: data, files or systems of the team, the web, or something to do, write or send. Always call it at once when they ask you to write, draft or leave a text, an email, a message, code, a list or a document: it gets written in the chat, never dictated or recited aloud. Never for a sum, general knowledge, the time or small talk: answer those yourself. Say one short natural line first ("já vejo"). The result comes back to you to tell; for something written, confirm briefly in the first person ("Pronto, deixei o rascunho no chat pra você").',
  parameters: {
    type: "OBJECT",
    properties: {
      request: {
        type: "STRING",
        description:
          "What was asked, in the person's words; for something to write, what it is, for whom and what it must say.",
      },
    },
    required: ["request"],
  },
} as const;

const delegateLine = `\n\n# Doing work\nTo delegate, call the ${WORK_TOOL} function with what was asked, right after your short line. Anything to be written goes through it: never say a draft, code or a list aloud.`;

/** Instructions added during the session, at most; past this the oldest added go (the base stays). */
const MAX_ADDED_CHARS = 6000;
const ADDED_HEADER = "\n\n# Added during the call\n";
/** A text turn's longest content. */
const TURN_CHARS = 1800;

/** The model's audio, as its parts say it ("audio/pcm;rate=24000"). */
const AUDIO_MIME = /^audio\/(pcm|l16)/i;

/** The microphone as the model takes it. */
export const GEMINI_INPUT_MIME = "audio/pcm;rate=16000";

/** The session's first message: the model, its voice, its instructions and tools, transcripts both ways. */
export function geminiSetupMessage(setup: GeminiSessionSetup, instructions: string, handle: string | null = null) {
  return {
    setup: {
      model: setup.model.startsWith("models/") ? setup.model : `models/${setup.model}`,
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: setup.voice } } },
      },
      systemInstruction: { parts: [{ text: instructions }] },
      ...(setup.delegate ? { tools: [{ functionDeclarations: [WORK_FUNCTION] }] } : {}),
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      // A session past 15 minutes keeps going: the oldest turns are compressed instead of the session ending.
      contextWindowCompression: { slidingWindow: {} },
      sessionResumption: handle ? { handle } : {},
    },
  };
}

type Part = { text?: string; thought?: boolean; inlineData?: { mimeType?: string; data?: string } };
type TokenDetail = { modality?: string; tokenCount?: number };
type ModelMessage = {
  setupComplete?: object;
  serverContent?: {
    modelTurn?: { parts?: Part[] };
    turnComplete?: boolean;
    generationComplete?: boolean;
    interrupted?: boolean;
    inputTranscription?: { text?: string };
    outputTranscription?: { text?: string };
  };
  toolCall?: { functionCalls?: { id?: string; name?: string; args?: { request?: unknown } }[] };
  toolCallCancellation?: { ids?: string[] };
  goAway?: { timeLeft?: string };
  sessionResumptionUpdate?: { newHandle?: string; resumable?: boolean };
  usageMetadata?: {
    promptTokenCount?: number;
    responseTokenCount?: number;
    promptTokensDetails?: TokenDetail[];
    responseTokensDetails?: TokenDetail[];
  };
};

/** One `usageMetadata` as tokens by kind; without details, prompt as audio in and response as audio out (the most). */
export function geminiUsageTokens(u: NonNullable<ModelMessage["usageMetadata"]>): GeminiVoiceTokens {
  const split = (details: TokenDetail[] | undefined, total: number | undefined) => {
    if (!details?.length) return { audio: total ?? 0, text: 0 };
    let audio = 0;
    let text = 0;
    for (const d of details) {
      const n = d.tokenCount ?? 0;
      if ((d.modality ?? "").toUpperCase() === "AUDIO") audio += n;
      else text += n;
    }
    return { audio, text };
  };
  const input = split(u.promptTokensDetails, u.promptTokenCount);
  const output = split(u.responseTokensDetails, u.responseTokenCount);
  return { audioIn: input.audio, textIn: input.text, audioOut: output.audio, textOut: output.text };
}

const requestOf = (args: { request?: unknown } | undefined) =>
  typeof args?.request === "string" ? args.request.trim().slice(0, 2000) : "";

export function geminiSession(setup: GeminiSessionSetup, out: GeminiSessionOut) {
  const own = setup.instructions.slice(0, HOUSE_BASE_INSTRUCTIONS_MAX_CHARS);
  const base = setup.delegate ? `${own}${delegateLine}` : own;
  let added: string[] = [];
  let started = false;
  /** The model's socket is set up: until then (and while it reconnects) nothing goes to it. */
  let ready = false;
  let closed = false;
  let muted = false;
  /** The model is saying a turn: text turns wait for it to end (one would cut it). */
  let speaking = false;
  /** Text turns waiting for the model's turn to end, or for its socket. */
  const held: object[] = [];
  /** Messages for the model while its socket isn't set up (a tool's response, say). */
  const waiting: object[] = [];
  let handle: string | null = null;
  /** Function calls the model is waiting on; one it cancelled gets its answer as a line to say instead. */
  const calls = new Set<string>();
  const tokens: GeminiVoiceTokens = { audioIn: 0, textIn: 0, audioOut: 0, textOut: 0 };
  let costNanoUsd = 0;
  let reported = false;

  const instructions = () => (added.length ? `${base}${ADDED_HEADER}${added.join("\n")}` : base);
  const send = (message: object) => {
    if (ready) out.upstream(message);
    else waiting.push(message);
  };
  const turn = (text: string, complete: boolean) => ({
    clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: complete },
  });
  /** A text turn: now when the model is quiet, else once its turn ends. */
  const say = (message: object) => {
    if (ready && !speaking) out.upstream(message);
    else held.push(message);
  };
  const flush = () => {
    if (!ready) return;
    for (const message of waiting.splice(0)) out.upstream(message);
    if (!speaking) for (const message of held.splice(0)) out.upstream(message);
  };
  const answerCall = (id: string, text: string) => {
    if (calls.has(id)) {
      calls.delete(id);
      send({ toolResponse: { functionResponses: [{ id, name: WORK_TOOL, response: { result: text } }] } });
    } else say(turn(`Say this now, in your own words, briefly: ${text}`, true));
  };

  return {
    /** The first message on a socket to the model: a new session, or the same one resumed by its handle. */
    open() {
      ready = false;
      out.upstream(geminiSetupMessage(setup, instructions(), handle));
    },

    /** One message from the model. */
    fromModel(data: string) {
      let m: ModelMessage;
      try {
        m = JSON.parse(data) as ModelMessage;
      } catch {
        return;
      }
      if (m.sessionResumptionUpdate?.resumable !== false && m.sessionResumptionUpdate?.newHandle)
        handle = m.sessionResumptionUpdate.newHandle;
      if (m.usageMetadata) {
        const t = geminiUsageTokens(m.usageMetadata);
        tokens.audioIn += t.audioIn;
        tokens.textIn += t.textIn;
        tokens.audioOut += t.audioOut;
        tokens.textOut += t.textOut;
        costNanoUsd += geminiVoiceCost(t);
        reported = true;
      }
      if (m.setupComplete) {
        ready = true;
        if (!started) {
          started = true;
          out.event({ type: "session.started" });
          if (setup.speakFirst) out.upstream(turn(START_CUE, true));
        }
        flush();
      }
      const content = m.serverContent;
      if (content) {
        for (const part of content.modelTurn?.parts ?? [])
          if (part.inlineData?.data && AUDIO_MIME.test(part.inlineData.mimeType ?? "audio/pcm")) {
            speaking = true;
            out.audio(Buffer.from(part.inlineData.data, "base64"));
          }
        if (content.inputTranscription?.text)
          out.event({ type: "session.input_transcript.delta", delta: content.inputTranscription.text });
        if (content.outputTranscription?.text) {
          speaking = true;
          out.event({ type: "session.output_transcript.delta", delta: content.outputTranscription.text });
        }
        if (content.interrupted) {
          // The person talks over the voice: the app stops what it was playing.
          speaking = false;
          out.event({ type: "session.speech.started" });
          flush();
        }
        if (content.turnComplete) {
          speaking = false;
          out.event({ type: "session.output.done" });
          flush();
        }
      }
      for (const call of m.toolCall?.functionCalls ?? []) {
        if (!call.id) continue;
        if (call.name !== WORK_TOOL) {
          // Not ours: answered at once, so the model isn't left waiting.
          send({
            toolResponse: {
              functionResponses: [{ id: call.id, name: call.name ?? "", response: { error: "unknown function" } }],
            },
          });
          continue;
        }
        calls.add(call.id);
        const request = requestOf(call.args);
        out.event({
          type: "session.delegation.created",
          delegation: { id: call.id, ...(request ? { request } : {}) },
        });
      }
      for (const id of m.toolCallCancellation?.ids ?? []) calls.delete(id);
      if (m.goAway && handle && !closed) {
        ready = false;
        out.reconnect();
      }
    },

    /** A command from the app or the server's side of the call. */
    command(c: LiveDialectCommand) {
      if (closed) return;
      const content = (c.content ?? "").trim();
      switch (c.type) {
        case "session.input_audio.mute":
          if (!muted && ready) out.upstream({ realtimeInput: { audioStreamEnd: true } });
          muted = true;
          return;
        case "session.input_audio.unmute":
          muted = false;
          return;
        case "session.instructions.append":
          if (!content) return;
          if (c.delegation_id) {
            // An instruction about work it delegated ("you didn't catch it"): the function's answer.
            answerCall(c.delegation_id, content.slice(0, TURN_CHARS));
            return;
          }
          added.push(content.slice(0, TURN_CHARS));
          while (added.join("\n").length > MAX_ADDED_CHARS && added.length > 1) added = added.slice(1);
          // Instructions are fixed for the session: it hears them as a note, and a resumed socket gets them whole.
          say(
            turn(
              `(A new instruction for the rest of the call. Nothing to say now.) ${content.slice(0, TURN_CHARS)}`,
              false,
            ),
          );
          return;
        case "session.thinking.append":
          // Quiet context: nothing is said now. A note on work it is waiting for adds nothing (it waits anyway).
          if (!content || (c.delegation_id && calls.has(c.delegation_id))) return;
          say(turn(`(Context for you. Nothing to say now.) ${content.slice(-TURN_CHARS)}`, false));
          return;
        case "session.commentary.append":
          if (!content) return;
          if (c.delegation_id) answerCall(c.delegation_id, content.slice(0, TURN_CHARS));
          else say(turn(`Say this now, in your own words, briefly: ${content.slice(0, TURN_CHARS)}`, true));
          return;
        case "session.close":
          closed = true;
          out.event({ type: "session.closed", reason: "close_requested" });
          return;
        default:
          return;
      }
    },

    /** The app's microphone (PCM16 at 16 kHz): to the model unless muted. */
    audioIn(pcm: Uint8Array) {
      if (closed || muted || !ready || pcm.byteLength === 0) return;
      out.upstream({
        realtimeInput: { audio: { mimeType: GEMINI_INPUT_MIME, data: Buffer.from(pcm).toString("base64") } },
      });
    },

    /**
     * Its socket is going (dropped, or replaced after `goAway`): whether it can be resumed on a new one. Until the new
     * one is set up, what goes to the model waits.
     */
    suspend() {
      ready = false;
      speaking = false;
      return Boolean(handle) && !closed;
    },

    muted: () => muted,
    started: () => started,
    closed: () => closed,
    /** What it cost, from the usage the model reported (`reported`: it reported some). */
    cost: () => ({ tokens: { ...tokens }, costNanoUsd, reported }),
  };
}

export type GeminiSession = ReturnType<typeof geminiSession>;
