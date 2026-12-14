import {
  DEFAULT_GEMINI_VOICE,
  DEFAULT_HOUSE_VOICE,
  geminiVoiceInfo,
  houseVoiceInfo,
  type LiveVoiceEngine,
  liveVoiceFor,
  liveVoiceLabel,
} from "@talos/providers/live-voice";

/**
 * The voices an agent can have on calls and in Ouvir (ADR doug-0006; the house voice's, doug-0036; Gemini Live's,
 * doug-0157), for the apps' pickers.
 */
export {
  DEFAULT_GEMINI_VOICE,
  DEFAULT_HOUSE_VOICE,
  DEFAULT_LIVE_VOICE,
  GEMINI_VOICE_CATALOG,
  type GeminiVoiceInfo,
  geminiVoiceFor,
  geminiVoiceInfo,
  HOUSE_VOICE_CATALOG,
  type HouseVoiceInfo,
  houseVoiceInfo,
  isGeminiVoice,
  isHouseVoice,
  isLiveVoice,
  LIVE_VOICE_CATALOG,
  LIVE_VOICES,
  type LiveVoice,
  type LiveVoiceInfo,
  liveVoiceFor,
  liveVoiceInfo,
  liveVoiceLabel,
} from "@talos/providers/live-voice";

/** Where an agent's voice of each engine is kept: each engine has voices of its own. */
export const VOICE_FIELD = {
  house: "houseVoice",
  "gpt-live": "voice",
  gemini: "geminiVoice",
} as const satisfies Record<LiveVoiceEngine, string>;

/** An agent's voice on an engine, as the server gives it (or the engine's default from an older server). */
export function agentVoiceOf(
  agent: { id: string; voice?: string | null; houseVoice?: string | null; geminiVoice?: string | null },
  engine: LiveVoiceEngine,
): string {
  if (engine === "house") return agent.houseVoice ?? DEFAULT_HOUSE_VOICE;
  if (engine === "gemini") return agent.geminiVoice ?? DEFAULT_GEMINI_VOICE;
  return liveVoiceFor(agent.id, agent.voice);
}

/** A voice's name as shown: the house voice's or Gemini's own label, a GPT-Live voice's capitalized id. */
export const voiceLabelOf = (voice: string) =>
  houseVoiceInfo(voice)?.label ?? geminiVoiceInfo(voice)?.label ?? liveVoiceLabel(voice);
