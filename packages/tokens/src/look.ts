/** An agent's look, the allow-list the server keeps too: plain values every platform and `@talos/client` share. */

/** The agent symbol's preset colors (sky is the default identity); a custom "#rrggbb" is allowed too. */
export const AGENT_COLORS = ["sky", "indigo", "violet", "rose", "amber", "green", "teal", "graphite"] as const;
export type AgentColor = (typeof AGENT_COLORS)[number] | `#${string}`;

/** Mirrors `isHexColor` in packages/ui/src/agent/engine.js, which imports nothing so plain pages can load it. */
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

export const AGENT_EYES = ["round", "dots", "wide", "happy", "sleepy"] as const;
export type AgentEyes = (typeof AGENT_EYES)[number];

/** Pixel accessories drawn by the agent engine (`ACCESSORIES` in `@talos/ui`'s agent engine; same list, "none" first). */
export const AGENT_ACCESSORIES = [
  "none",
  "hat",
  "cap",
  "headphones",
  "bow",
  "crown",
  "antenna",
  "headset",
  "beanie",
  "party",
  "flower",
  "scarf",
] as const;
/**
 * What only the TALOS draws (IDENTIDADE.md §6), not the pixel engine: a tie and keys. Allowed beside
 * `AGENT_ACCESSORIES`; the pixel engine draws nothing for them.
 */
export const AGENT_BOT_ACCESSORIES = ["tie", "keys"] as const;
export type AgentAccessory = (typeof AGENT_ACCESSORIES)[number] | (typeof AGENT_BOT_ACCESSORIES)[number];
const ALL_ACCESSORIES: readonly AgentAccessory[] = [...AGENT_ACCESSORIES, ...AGENT_BOT_ACCESSORIES];

/**
 * The TALOS's forms (`TALOSForma`). An appearance with a `shape` was picked for the bot: it draws that form, color,
 * eyes and accessory; without one, the bot comes from the agent's trade and name (`botDoAgente`).
 */
export const AGENT_SHAPES = ["squircle", "quadrado", "petala", "monitor", "torre", "moeda", "hexagono"] as const;
export type AgentShape = (typeof AGENT_SHAPES)[number];

/**
 * The avatar kit's free figures (`FiguraLivre` in `@talos/ui`'s `talos-avatares.js`): a look with one draws that
 * figure instead of `shape`'s. The team's six figures are `AGENT_SHAPES` already (the kit draws each form as the figure
 * of its trade), so they are not repeated here.
 */
export const AGENT_FIGURES = [
  "balao",
  "lampada",
  "foguete",
  "nuvem",
  "cadeado",
  "trofeu",
  "lupa",
  "engrenagem",
  "casa",
  "calendario",
  "camera",
  "coracao",
  "estrela",
  "gato",
  "xicara",
  "maleta",
  "chama",
  "diamante",
  "pino",
  "sino",
] as const;
export type AgentFigure = (typeof AGENT_FIGURES)[number];

/**
 * What the bot's body is made of (`MaterialDoKit`): glass, plush or flat. Left out: glass. Where a device can't draw
 * glass or plush, or the page holds too many living faces, the kit draws it flat by itself.
 */
export const AGENT_MATERIALS = ["vidro", "pelucia", "chapado"] as const;
export type AgentMaterial = (typeof AGENT_MATERIALS)[number];

/** BoopFace rendering view: flat 2D or layered 3D head. */
export const BOOP_VIEWS = ["2d", "3d"] as const;
export type BoopView = (typeof BOOP_VIEWS)[number];

/** Every BoopFace head shape (v0.10.1 `HEAD_SHAPES`). */
export const BOOP_HEAD_SHAPES = [
  "original",
  "flower",
  "polygon",
  "pillow",
  "cloud",
  "ghost",
  "bot",
  "fire",
  "cat",
  "water",
  "alien",
  "helmet",
  "retro-bot",
] as const;
export type BoopHeadShape = (typeof BOOP_HEAD_SHAPES)[number];

/** BoopFace eye corner style: rounded (default) or sharp. */
export const BOOP_EYE_STYLES = ["round", "sharp"] as const;
export type BoopEyeStyle = (typeof BOOP_EYE_STYLES)[number];

/** BoopFace voice look palettes (v0.10.1 `VOICE_LOOKS`). */
export const BOOP_VOICE_LOOKS = ["colorful", "ocean", "sunset", "forest", "candy", "ice", "gold", "mono"] as const;
export type BoopVoiceLook = (typeof BOOP_VOICE_LOOKS)[number];

/** BoopFace motion policy. */
export const BOOP_MOTIONS = ["auto", "reduce", "full"] as const;
export type BoopMotion = (typeof BOOP_MOTIONS)[number];

/** BoopFace automatic wake policy. */
export const BOOP_WAKE_ONS = ["activity", "interaction", "manual"] as const;
export type BoopWakeOn = (typeof BOOP_WAKE_ONS)[number];

/** All non-deprecated BoopFace expressions/actions (v0.10.1). */
export const BOOP_ACTIONS = [
  "idle",
  "bored",
  "waiting",
  "waiting-spin",
  "waiting-wrap",
  "waiting-wave",
  "waiting-bloom",
  "waiting-cross",
  "shape-wait",
  "input",
  "listening",
  "speaking",
  "affirm",
  "success",
  "failure",
  "wary",
  "inspect",
  "observe",
  "think",
  "ponder",
  "bow",
  "angry",
  "refuse",
  "shake",
  "surprise",
  "love",
  "wink",
  "smug",
  "bounce",
  "smug-bounce",
  "dizzy",
  "random",
  "sleep",
  "wake",
  "fly-left",
  "fly-right",
  "fly-up",
  "fly-down",
  "sneeze",
  "puppy-eyes",
  "doze",
  "beat",
] as const;
export type BoopAction = (typeof BOOP_ACTIONS)[number];

/** Valid BoopFace skin number (3–4 digits, e.g. "301", "1501", "2308"). */
export const BOOP_SKIN_RE = /^\d{3,4}$/;

/** Complete BoopFace customization persisted inside `AgentAppearance.boop`. */
export interface BoopFaceConfig {
  view?: BoopView;
  skin?: string | null;
  headShape?: BoopHeadShape;
  petals?: number;
  sides?: number;
  headRoundness?: number;
  eyeColor?: `#${string}` | "transparent" | null;
  eyeStyle?: BoopEyeStyle;
  voiceLook?: BoopVoiceLook | null;
  antenna?: boolean;
  antennaDrag?: boolean;
  pointerFollow?: boolean;
  idleGaze?: boolean;
  petting?: boolean;
  pressSqueeze?: boolean;
  motion?: BoopMotion;
  autoSleep?: number;
  wakeOn?: BoopWakeOn;
}

export interface AgentAppearance {
  color?: AgentColor;
  eyes?: AgentEyes;
  accessory?: AgentAccessory;
  shape?: AgentShape;
  /** A free figure of the kit, drawn instead of `shape` (which an editor still sends, `squircle`, for older apps). */
  figure?: AgentFigure;
  /** The body's material; it holds whether or not a form was picked. */
  material?: AgentMaterial;
  /** BoopFace avatar options (skins, 2D/3D, head shapes, eye style/color, voice look, interactions, motion). */
  boop?: BoopFaceConfig;
}

/** A look as the editors hold it: color, eyes and accessory always there, the form, figure, material and boop once picked. */
export type AgentFullLook = Required<Omit<AgentAppearance, "shape" | "figure" | "material" | "boop">> & {
  shape?: AgentShape;
  figure?: AgentFigure;
  material?: AgentMaterial;
  boop?: BoopFaceConfig;
};

const pick = <T extends string>(list: readonly T[], v: unknown): T | undefined =>
  typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : undefined;

const clampInt = (v: unknown, min: number, max: number): number | undefined => {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  return Math.max(min, Math.min(max, Math.round(v)));
};

/** Keeps only valid BoopFace customization fields. */
export function normalizeBoopConfig(raw: unknown): BoopFaceConfig | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const out: BoopFaceConfig = {};
  const view = pick(BOOP_VIEWS, o.view);
  if (view) out.view = view;
  if (o.skin === null) out.skin = null;
  else if (typeof o.skin === "string" && BOOP_SKIN_RE.test(o.skin)) out.skin = o.skin;
  const headShape = pick(BOOP_HEAD_SHAPES, o.headShape);
  if (headShape) out.headShape = headShape;
  const petals = clampInt(o.petals, 4, 8);
  if (petals !== undefined) out.petals = petals;
  const sides = clampInt(o.sides, 3, 6);
  if (sides !== undefined) out.sides = sides;
  const headRoundness = clampInt(o.headRoundness, 0, 100);
  if (headRoundness !== undefined) out.headRoundness = headRoundness;
  if (o.eyeColor === null) out.eyeColor = null;
  else if (o.eyeColor === "transparent") out.eyeColor = "transparent";
  else if (typeof o.eyeColor === "string" && HEX_COLOR.test(o.eyeColor)) {
    out.eyeColor = o.eyeColor.toLowerCase() as `#${string}`;
  }
  const eyeStyle = pick(BOOP_EYE_STYLES, o.eyeStyle);
  if (eyeStyle) out.eyeStyle = eyeStyle;
  if (o.voiceLook === null) out.voiceLook = null;
  else {
    const voiceLook = pick(BOOP_VOICE_LOOKS, o.voiceLook);
    if (voiceLook) out.voiceLook = voiceLook;
  }
  if (typeof o.antenna === "boolean") out.antenna = o.antenna;
  if (typeof o.antennaDrag === "boolean") out.antennaDrag = o.antennaDrag;
  if (typeof o.pointerFollow === "boolean") out.pointerFollow = o.pointerFollow;
  if (typeof o.idleGaze === "boolean") out.idleGaze = o.idleGaze;
  if (typeof o.petting === "boolean") out.petting = o.petting;
  if (typeof o.pressSqueeze === "boolean") out.pressSqueeze = o.pressSqueeze;
  const motion = pick(BOOP_MOTIONS, o.motion);
  if (motion) out.motion = motion;
  const autoSleep = clampInt(o.autoSleep, 0, 600_000);
  if (autoSleep !== undefined) out.autoSleep = autoSleep;
  const wakeOn = pick(BOOP_WAKE_ONS, o.wakeOn);
  if (wakeOn) out.wakeOn = wakeOn;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Only known values (the backend's allow-list); anything else falls back to the default look. */
export function normalizeAppearance(raw: unknown): AgentAppearance {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const boop = normalizeBoopConfig(o.boop);
  return {
    color:
      pick(AGENT_COLORS, o.color) ??
      (typeof o.color === "string" && HEX_COLOR.test(o.color) ? (o.color.toLowerCase() as AgentColor) : undefined),
    eyes: pick(AGENT_EYES, o.eyes),
    accessory: pick(ALL_ACCESSORIES, o.accessory),
    ...(pick(AGENT_SHAPES, o.shape) ? { shape: pick(AGENT_SHAPES, o.shape) } : {}),
    ...(pick(AGENT_FIGURES, o.figure) ? { figure: pick(AGENT_FIGURES, o.figure) } : {}),
    ...(pick(AGENT_MATERIALS, o.material) ? { material: pick(AGENT_MATERIALS, o.material) } : {}),
    ...(boop ? { boop } : {}),
  };
}

/** Whether a look was picked for the bot (a form, a figure or BoopFace settings): it draws as picked, not from the agent's trade. */
export const pickedLook = (a: AgentAppearance | null | undefined): boolean => Boolean(a?.shape || a?.figure || a?.boop);

/**
 * Curated BoopFace skin codes across all 22 series (verified against `boopface@0.10.1`) used when generating
 * random initial faces and skins for newly created accounts and agents.
 */
export const BOOP_RANDOM_SKINS = [
  "101",
  "103",
  "105", // glaze
  "201",
  "203",
  "205", // ice
  "301",
  "305",
  "309", // gummy
  "401",
  "403",
  "405", // candy
  "501",
  "505",
  "509", // acrylic
  "601",
  "606",
  "611", // jelly
  "701",
  "705",
  "709", // gradient
  "801",
  "803",
  "805", // frosted
  "901",
  "905",
  "910", // metal
  "1001",
  "1005",
  "1009", // gem
  "1101",
  "1103",
  "1105", // wood
  "1201",
  "1204",
  "1207", // ball
  "1301",
  "1303",
  "1305", // gloss
  "1401",
  "1405",
  "1409", // fabric
  "1501",
  "1505",
  "1510", // food
  "1601",
  "1605",
  "1609", // nature
  "1701",
  "1705",
  "1709", // pattern
  "1801",
  "1804",
  "1807", // crystal
  "1901",
  "1905",
  "1909", // terminal
  "2101",
  "2105",
  "2109", // pets
  "2201",
  "2204",
  "2207", // smoky
  "2301",
  "2304",
  "2307", // mirror
] as const;

const RANDOM_EYES = ["round", "dots", "wide", "sleepy"] as const;
const RANDOM_ACCESSORIES = ["none", "headphones", "tie", "keys"] as const;

/** Compares two BoopFace configs value-by-value (treating `undefined` and `null` as unset, matching the server). */
export function sameBoopConfig(a: BoopFaceConfig | null | undefined, b: BoopFaceConfig | null | undefined): boolean {
  if (!a && !b) return true;
  const ao = (a ?? {}) as Record<string, unknown>;
  const bo = (b ?? {}) as Record<string, unknown>;
  const keys = new Set([...Object.keys(ao), ...Object.keys(bo)]);
  for (const k of keys) {
    if ((ao[k] ?? null) !== (bo[k] ?? null)) return false;
  }
  return true;
}

/** Generates a random BoopFace face (head shape + skin + eye style), different from `current` when possible. */
export function randomBoopConfig(current?: BoopFaceConfig | null, rand: () => number = Math.random): BoopFaceConfig {
  const one = <T>(list: readonly T[]) => list[Math.floor(rand() * list.length)] as T;
  const roll = (): BoopFaceConfig => ({
    view: "3d",
    headShape: one(BOOP_HEAD_SHAPES),
    skin: one(BOOP_RANDOM_SKINS),
    eyeStyle: one(BOOP_EYE_STYLES),
  });
  for (let i = 0; i < 5; i++) {
    const next = roll();
    if (next.headShape !== current?.headShape || next.skin !== current?.skin) return next;
  }
  return roll();
}

/** Generates a full random agent appearance including a random BoopFace head shape and skin. */
export function randomBoopAppearance(current: AgentAppearance = {}, rand: () => number = Math.random): AgentFullLook {
  const one = <T>(list: readonly T[]) => list[Math.floor(rand() * list.length)] as T;
  const roll = (): AgentFullLook => ({
    shape: one(AGENT_SHAPES),
    color: one(AGENT_COLORS),
    eyes: one(RANDOM_EYES),
    accessory: one(RANDOM_ACCESSORIES),
    boop: randomBoopConfig(current.boop, rand),
  });
  for (let i = 0; i < 5; i++) {
    const next = roll();
    if (
      next.color !== current.color ||
      next.boop?.headShape !== current.boop?.headShape ||
      next.boop?.skin !== current.boop?.skin
    )
      return next;
  }
  return roll();
}
