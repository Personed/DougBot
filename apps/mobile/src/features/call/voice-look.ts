/**
 * The live voice screen's states and how each one looks (pure, so it is unit-tested; the waveform's math is also a
 * worklet, run on the UI thread every frame). One state at a time: ringing, the agent speaking, listening to you, your
 * microphone off, or the call failed. Listening is the redesign's `voz` screen: a soft lime glow behind dark glass, the
 * lime wave following your voice, breathing slowly; the agent speaking is the same lime, brighter and quicker; muted
 * and ringing are quiet.
 */
export type VoiceState = "connecting" | "speaking" | "listening" | "muted" | "failed";

/** Under this level the line is silent. */
export const SPEAKING_AT = 0.08;

/** The agent's voice is heard now. */
export const speakingNow = (captionWho: "agent" | "me" | null, level: number) =>
  captionWho === "agent" && level > SPEAKING_AT;

export function voiceState(at: {
  connecting: boolean;
  failed: boolean;
  micOn: boolean;
  /** Who said the last words on screen. */
  captionWho: "agent" | "me" | null;
  level: number;
}): VoiceState {
  if (at.failed) return "failed";
  if (at.connecting) return "connecting";
  if (speakingNow(at.captionWho, at.level)) return "speaking";
  if (!at.micOn) return "muted";
  return "listening";
}

export interface OrbLook {
  /** The glow's color as "r, g, b" (its alpha is the breath's). */
  glow: string;
  /** The glow's alpha at rest and at its fullest. */
  glowAlpha: readonly [number, number];
  /** One breath, in ms (slower is calmer). */
  breathMs: number;
  /** How much the orb grows with the voice (scale per unit of level). */
  swell: number;
  /** The sphere's rim. */
  ring: string;
  /** The waveform's bars, top to bottom. */
  wave: readonly [string, string];
  /** The bars' height with no voice (0..1) and how much the voice adds. */
  floor: number;
  react: number;
}

const LIME = "217, 119, 6";
const SILVER = "214, 220, 226";
const DEEP = "63, 133, 0";

export function orbLook(state: VoiceState, scheme: "dark" | "light"): OrbLook {
  const dark = scheme === "dark";
  const limeWave: readonly [string, string] = dark ? ["#FBBF24", "#D97706"] : ["#D97706", "#92400e"];
  const silverWave: readonly [string, string] = dark ? ["#FAFAFA", "#A1A1AA"] : ["#71717A", "#27272A"];
  switch (state) {
    case "speaking":
      return {
        glow: dark ? LIME : DEEP,
        glowAlpha: dark ? [0.22, 0.42] : [0.16, 0.3],
        breathMs: 1100,
        swell: 0.09,
        ring: dark ? "#F59E0B" : "#92400e",
        wave: limeWave,
        floor: 0.28,
        react: 0.72,
      };
    case "listening":
      return {
        glow: LIME,
        glowAlpha: dark ? [0.16, 0.28] : [0.12, 0.24],
        breathMs: 2600,
        swell: 0.05,
        ring: dark ? "#D97706" : "#B45309",
        wave: ["#FBBF24", "#B45309"],
        floor: 0.18,
        react: 0.82,
      };
    case "connecting":
      return {
        glow: dark ? LIME : DEEP,
        glowAlpha: [0.04, 0.14],
        breathMs: 1600,
        swell: 0,
        ring: dark ? "#A1A1AA" : "#71717A",
        wave: silverWave,
        floor: 0.14,
        react: 0,
      };
    case "muted":
    case "failed":
      return {
        glow: SILVER,
        glowAlpha: [0.03, 0.06],
        breathMs: 3200,
        swell: 0,
        ring: dark ? "#71717A" : "#B9BEC4",
        wave: silverWave,
        floor: 0.1,
        react: 0,
      };
  }
}

/** The row's shape at full voice, as the redesign draws a voice (`.wave`): uneven, taller toward the middle. */
const VOICE_SHAPE = [10, 18, 30, 22, 40, 28, 14, 34, 44, 26, 16, 30, 20, 12, 24, 36, 18, 10] as const;
/** The waveform's bars (the redesign's 18, 5 wide and 4 apart), their tallest and their lowest. */
export const WAVE_BARS = VOICE_SHAPE.length;
export const WAVE_MAX = 44;
export const WAVE_MIN = 4;

/**
 * A bar's height at time `t` (ms) for a voice `level` (0..1, smoothed): the voice's shape, the voice lifting all of
 * them, each one swaying a little on its own phase so the row never stands still while there is voice.
 */
export function barHeight(i: number, n: number, level: number, t: number, floor: number, react: number): number {
  "worklet";
  const at = Math.round((i / Math.max(1, n - 1)) * (VOICE_SHAPE.length - 1));
  const profile = (VOICE_SHAPE[at] ?? WAVE_MAX) / WAVE_MAX;
  const sway = 0.8 + 0.2 * Math.sin(t / 240 + i * 0.73) * Math.min(1, level * 4 + 0.15);
  const h = WAVE_MAX * profile * Math.min(1, floor + react * level) * sway;
  return Math.max(WAVE_MIN, h);
}

/** The voice level made smooth for the eye: up fast, down slowly (one step of a frame, `dt` ms). */
export function easeLevel(current: number, target: number, dt: number): number {
  "worklet";
  const k = target > current ? 1 - Math.exp(-dt / 60) : 1 - Math.exp(-dt / 260);
  return current + (target - current) * k;
}
