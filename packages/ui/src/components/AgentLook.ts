import { type AgentAppearance, type AgentColor, randomBoopAppearance } from "@talos/tokens/look";
import type { CSSProperties } from "react";
import { gradientOf } from "../agent/gradients";

export {
  AGENT_ACCESSORIES,
  AGENT_BOT_ACCESSORIES,
  AGENT_COLORS,
  AGENT_EYES,
  AGENT_FIGURES,
  AGENT_MATERIALS,
  AGENT_SHAPES,
  type AgentAccessory,
  type AgentAppearance,
  type AgentColor,
  type AgentEyes,
  type AgentFigure,
  type AgentFullLook,
  type AgentMaterial,
  type AgentShape,
  BOOP_ACTIONS,
  BOOP_EYE_STYLES,
  BOOP_HEAD_SHAPES,
  BOOP_MOTIONS,
  BOOP_RANDOM_SKINS,
  BOOP_SKIN_RE,
  BOOP_VIEWS,
  BOOP_VOICE_LOOKS,
  BOOP_WAKE_ONS,
  type BoopAction,
  type BoopEyeStyle,
  type BoopFaceConfig,
  type BoopHeadShape,
  type BoopMotion,
  type BoopView,
  type BoopVoiceLook,
  type BoopWakeOn,
  normalizeAppearance,
  normalizeBoopConfig,
  pickedLook,
  randomBoopAppearance,
  randomBoopConfig,
  sameBoopConfig,
} from "@talos/tokens/look";

/**
 * A random look ("Sortear") for the TALOS: a color, BoopFace head shape, skin, eyes and accessory, different
 * from `current` when possible.
 */
export function randomAppearance(current: AgentAppearance = {}, rand: () => number = Math.random): AgentAppearance {
  return randomBoopAppearance(current, rand);
}

/** Top and bottom of an agent color as fixed hex (sky as on the landing: the same in both themes). For drawing, e.g. the pixel sky. */
export function agentGradient(color: AgentColor = "sky"): [string, string] {
  return gradientOf(color);
}

/** CSS variables for the symbol's color (none for sky: the tokens). */
export function appearanceStyle(a: AgentAppearance | undefined): CSSProperties | undefined {
  if (!a?.color || a.color === "sky") return undefined;
  const [top, bottom] = gradientOf(a.color);
  return { "--av-top": top, "--av-bottom": bottom } as CSSProperties;
}
