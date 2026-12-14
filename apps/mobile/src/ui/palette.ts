import { type ShadowLayer, type ShadowName, type ThemeColors, shadows as tokenShadows } from "@talos/tokens";
import { CORES_BOTS, dbTokens } from "../brand/tokens";

/**
 * The phone app's colors (pure: no React Native import, so it is unit-tested). The design system's tokens,
 * with the light theme made native like iOS: white lists and
 * chat, the grouped gray only where iOS groups (profile, Atividade, sheets) with white cards on it, lighter
 * fills, darker secondary text and lighter hairlines. The dark theme stays the tokens'.
 */
export type Scheme = "light" | "dark";

export interface AppColors extends ThemeColors {
  /** The grouped background (Settings-like screens, Atividade, sheets); white cards sit on it. */
  grouped: string;
  /** My own message bubble: the bronze's wash over the glass (the site's own bubble, `--own-bubble`). */
  bubble: string;
  /** Someone else's bubble: the glass's own step (the site's `.ac-msg__text`). */
  bubbleTheirs: string;
  /**
   * A bubble's 1 px rim as a plain border color (mine in the bronze, theirs in white), never a box shadow: a box shadow
   * on every row is an offscreen layer redrawn each frame on iOS (`surfaces.ts`).
   */
  bubbleEdge: string;
  bubbleTheirsEdge: string;
  /** The only color for "waits on you" (requests, questions, what expires). */
  amber: string;
  /** Words in amber on an amber-tinted fill (a "Needs you" chip): darker in light, so they keep 4.5:1. */
  amberInk: string;
  /** A small tag's fill (chips, states). */
  chip: string;
  /** Unread: the row's dot, the same red as the tab bar's badge (the system red). */
  badge: string;
  /** A sheet's grabber where we draw it (Android; iOS draws its own), the system's tone for it. */
  grabber: string;
  /** TALOS's bronze (#D97706): only the Doug and the screen's main action. */
  green: string;
  /** Ink on the bronze. */
  greenInk: string;
  /** The bronze as words, an icon or a thin edge: the dark variant in light, for AA. */
  greenText: string;
  /** A chosen item's fill: the bronze at 12% (`--db-verde-suave`). */
  chosen: string;
  /** An active field's edge: the bronze at 35% (`--db-verde-luz`). */
  greenGlow: string;
  /** The glass's 1 px edge (`--db-vidro-borda`). */
  glassEdge: string;
  /** The glass's lit top line (`--db-vidro-brilho`). */
  glassTop: string;
  /** A small glass piece's fill, top to bottom (`--db-vidro-cartao`). */
  glassCard: readonly [string, string];
}

/**
 * TALOS (identidade/talos-identidade, `src/brand/tokens.ts`): the app's colors are the identity's palco, vidro,
 * texto and lines in both themes. Bronze (#D97706) is never a theme color here: only the Doug and the screen's main
 * action (Button primary, the composer's send) paint it, and a chosen item uses the soft bronze (`chosen`). The
 * "agent" accent of the old theme (links, work in progress) is the ink: color comes from the bots.
 */
function fromDoug(scheme: Scheme): AppColors {
  const t = dbTokens(scheme);
  const dark = scheme === "dark";
  return {
    background: dark ? "#050505" : "#FAFAFA",
    border: dark ? "#27272A" : "#E4E4E7",
    primary: "#D97706",
    primaryHover: "#F59E0B",
    onPrimary: "#050505",
    foreground: dark ? "#FAFAFA" : "#09090B",
    bg: t.palco,
    raised: t.palco2,
    raised2: t.palco3,
    sunken: t.palco3,
    side: t.palco,
    pane: t.palco2,
    glass: t.vidro,
    glassSolid: t.palco2,
    line: t.linha,
    line2: t.linha2,
    lineStrong: t.linha3,
    ink: t.texto,
    ink2: dark ? "#D4D4D8" : "#18181B",
    muted: t.texto2,
    // The quiet words at 4.6:1 on the dark stage (the site's `--db-texto-leve`); the quiet zinc step stays for marks.
    faint: dark ? "#8E8E99" : "#62626A",
    focusColor: t.verdeTexto,
    agent: t.texto,
    agent2: t.texto2,
    agentSoft: dark ? "#18181B" : "#F4F4F5",
    onAgent: t.palco,
    ok: dark ? "#D4D4D8" : "#18181B",
    warn: t.atencao,
    warnSoft: dark ? "#33270F" : "#FBEED5",
    onWarn: t.verdeTinta,
    danger: t.erro,
    info: CORES_BOTS.azul,
    plate: dark ? "rgba(255, 255, 255, 0.06)" : "rgba(9, 9, 11, 0.05)",
    plateSoft: dark ? "rgba(255, 255, 255, 0.04)" : "rgba(9, 9, 11, 0.03)",
    scrim: dark ? "rgba(0, 0, 0, 0.6)" : "rgba(9, 9, 11, 0.32)",
    surface: t.palco2,
    surfaceRaised: t.palco2,
    surfaceSunken: t.palco3,
    inkMuted: t.texto2,
    action: t.verde,
    onAction: t.verdeTinta,
    attention: t.atencao,
    onAttention: t.verdeTinta,
    attentionSoft: dark ? "#33270F" : "#FBEED5",
    success: t.texto,
    grouped: t.palco,
    // The person's own message: 14% of the bronze over the glass's step, with a bronze rim (talos.app's bubbles).
    bubble: dark ? "#352410" : "#F8E7C9",
    // Someone else's bubble: on the dark stage well past the glass's step (#1A1A1A read as the textured backdrop
    // itself, the conversation ran together). Its words, time and quiet words in it (`muted`) stay AA.
    bubbleTheirs: dark ? "#2A2A2A" : t.palco3,
    bubbleEdge: dark ? "rgba(217, 119, 6, 0.28)" : "rgba(180, 83, 9, 0.24)",
    bubbleTheirsEdge: dark ? "rgba(255, 255, 255, 0.11)" : "rgba(9, 9, 11, 0.07)",
    amber: t.atencao,
    amberInk: dark ? t.atencao : "#7A4700",
    chip: t.palco3,
    badge: t.erro,
    grabber: dark ? "rgba(237, 237, 237, 0.3)" : "rgba(9, 9, 11, 0.25)",
    green: t.verde,
    greenInk: t.verdeTinta,
    greenText: t.verdeTexto,
    chosen: t.verdeSuave,
    greenGlow: t.verdeLuz,
    glassEdge: t.vidroBorda,
    glassTop: t.vidroBrilho,
    glassCard: t.vidroCartao,
  };
}

/**
 * The redesign's stage, inks and lines (docs/adr/doug-0057-redesign-vidro-celular.md), the canonical identity: the obsidian
 * (dark) and paper-zinc (light) stage, `--t` for words, `--t2` for quiet words, `--t3` for the quietest (taken to about 4.5:1,
 * so a time or a fact still reads), and the hairlines at 6–8%. Every screen that reads the theme takes them.
 */
const GLASS_INKS: Record<Scheme, Partial<AppColors>> = {
  dark: {
    bg: "#050505",
    side: "#050505",
    surface: "#050505",
    grouped: "#050505",
    ink: "#FAFAFA",
    ink2: "#D4D4D8",
    muted: "#A1A1AA",
    inkMuted: "#A1A1AA",
    faint: "#8E8E99",
    line: "rgba(255, 255, 255, 0.07)",
    line2: "rgba(255, 255, 255, 0.1)",
    lineStrong: "rgba(255, 255, 255, 0.16)",
    raised: "#18181B",
    pane: "#18181B",
    glassSolid: "#18181B",
    surfaceRaised: "#18181B",
    raised2: "#27272A",
    sunken: "#050505",
    surfaceSunken: "#050505",
    agentSoft: "#18181B",
    plate: "rgba(255, 255, 255, 0.06)",
    plateSoft: "rgba(255, 255, 255, 0.04)",
    chip: "rgba(255, 255, 255, 0.05)",
    // What waits on you: the brand's bronze as words (`--accT`), never amber (only the brand's colors, rule 7).
    amber: "#F59E0B",
    amberInk: "#F59E0B",
    warn: "#F59E0B",
    attention: "#F59E0B",
    warnSoft: "rgba(217, 119, 6, 0.12)",
    attentionSoft: "rgba(217, 119, 6, 0.12)",
    // No blue: a found word's mark and the few words that point somewhere are the bronze too (rule 7).
    info: "#F59E0B",
    // My bubble in dark is the glass itself (the dark bronze wash); theirs carry no bubble.
    bubble: "#352410",
    bubbleEdge: "rgba(217, 119, 6, 0.28)",
    bubbleTheirs: "#27272A",
  },
  light: {
    bg: "#FAFAFA",
    side: "#FAFAFA",
    surface: "#FAFAFA",
    grouped: "#FAFAFA",
    ink: "#09090B",
    ink2: "#18181B",
    muted: "#52525B",
    inkMuted: "#52525B",
    // Times and the quietest words: 4.5:1 on the light stage's gray too (AA), a step under the mockups' token.
    faint: "#62626A",
    line: "rgba(9, 9, 11, 0.08)",
    line2: "rgba(9, 9, 11, 0.12)",
    lineStrong: "rgba(9, 9, 11, 0.2)",
    raised: "#FFFFFF",
    pane: "#FFFFFF",
    glassSolid: "#FAFAFA",
    surfaceRaised: "#FFFFFF",
    raised2: "#F4F4F5",
    sunken: "#E4E4E7",
    surfaceSunken: "#E4E4E7",
    agentSoft: "#F4F4F5",
    plate: "rgba(9, 9, 11, 0.05)",
    plateSoft: "rgba(9, 9, 11, 0.03)",
    chip: "rgba(255, 255, 255, 0.7)",
    // What waits on you: the bronze's deep tone as words, 5.6:1 on the ice stage (#92400e was 4.0:1).
    amber: "#92400e",
    amberInk: "#92400E",
    warn: "#92400e",
    onWarn: "#FFFFFF",
    attention: "#92400e",
    onAttention: "#FFFFFF",
    warnSoft: "rgba(217, 119, 6, 0.2)",
    attentionSoft: "rgba(217, 119, 6, 0.2)",
    info: "#92400e",
    // My bubble in light: pale bronze glass (the light bronze wash).
    bubble: "#F8E7C9",
    bubbleEdge: "rgba(255, 255, 255, 0.9)",
    bubbleTheirs: "#F4F4F5",
  },
};

export function appColors(scheme: Scheme): AppColors {
  return { ...fromDoug(scheme), ...GLASS_INKS[scheme] };
}

/** A card inside a dark sheet: one step above the sheet, as the sheet is one above the screen. */
const DARK_SHEET_CARD = "#3F3F46";

/**
 * The colors inside a form sheet. In dark the sheet is lifted one step above the screen behind it (the dark
 * page's own color made the two read as one) and its cards one more, as the system's own sheets do. Light
 * keeps the grouped gray with white cards on it, which already stands apart from the dimmed white screen.
 */
export function sheetColors(colors: AppColors, scheme: Scheme): AppColors {
  if (scheme !== "dark") return colors;
  return {
    ...colors,
    // The sheet on the glass's own step (`--db-palco-3`), its cards one more: each step told apart.
    bg: colors.raised2,
    grouped: colors.raised2,
    surface: colors.raised2,
    raised: DARK_SHEET_CARD,
    raised2: DARK_SHEET_CARD,
    surfaceRaised: DARK_SHEET_CARD,
    // Android's "glass" plates (round buttons) are opaque: a card's tone, so they don't vanish into the sheet.
    glassSolid: DARK_SHEET_CARD,
  };
}

/** Light elevations are softer (a hairline and a short shadow, like iOS); dark keeps the tokens'. */
const NATIVE_LIGHT_SHADOWS: Partial<Record<ShadowName, ShadowLayer[]>> = {
  e1: [
    { x: 0, y: 1, blur: 2, spread: 0, color: "rgba(0, 0, 0, 0.04)" },
    { x: 0, y: 0, blur: 0, spread: 0.5, color: "rgba(60, 60, 67, 0.12)" },
  ],
  e2: [
    { x: 0, y: 4, blur: 14, spread: -6, color: "rgba(0, 0, 0, 0.12)" },
    { x: 0, y: 0, blur: 0, spread: 0.5, color: "rgba(60, 60, 67, 0.14)" },
  ],
};

export function appShadows(scheme: Scheme): Record<ShadowName, ShadowLayer[]> {
  return scheme === "dark" ? tokenShadows.dark : { ...tokenShadows.light, ...NATIVE_LIGHT_SHADOWS };
}

/** A `#rrggbb` color at `alpha` (0–1), as `#rrggbbaa`. */
export const withAlpha = (hex: string, alpha: number) =>
  `${hex.slice(0, 7)}${Math.round(alpha * 255)
    .toString(16)
    .padStart(2, "0")}`;

function parseHexRgb(hex: string): [number, number, number] | null {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return null;
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const c = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

/**
 * A bright bot/accent color made readable as text on the current theme: in dark it stays as-is; in light the brand
 * bronze maps to `#92400e` and any other bright hex is deepened until it holds at least 4.5:1 on the light stage.
 */
export function accentInk(hex: string, scheme: Scheme): string {
  if (scheme === "dark") return hex;
  if (hex.toLowerCase() === "#d97706") return "#92400e";
  const rgb = parseHexRgb(hex);
  if (!rgb) return "#92400e";
  const stageLum = relativeLuminance([0xee, 0xf0, 0xec]);
  const ratio = (c: [number, number, number]) => {
    const l = relativeLuminance(c);
    return (Math.max(l, stageLum) + 0.05) / (Math.min(l, stageLum) + 0.05);
  };
  if (ratio(rgb) >= 4.5) return hex;
  for (let step = 1; step <= 16; step++) {
    const f = 1 - step * 0.055;
    const next: [number, number, number] = [
      Math.max(10, Math.round(rgb[0] * f)),
      Math.max(10, Math.round(rgb[1] * f)),
      Math.max(10, Math.round(rgb[2] * f)),
    ];
    if (ratio(next) >= 4.5) {
      return `#${next.map((n) => n.toString(16).padStart(2, "0")).join("")}`;
    }
  }
  return "#1F211C";
}

export type ToastTone = "success" | "info" | "warning" | "danger" | "neutral";

/**
 * A toast's tone: a failure (`x`, `alert`) is danger, a done check (or no icon) success, any other icon neutral.
 * The web's toasts glow the same way per tone (`.ac-toast--*`).
 */
export const toastToneOf = (icon: string | undefined): ToastTone =>
  icon === "x" || icon === "alert" ? "danger" : icon === undefined || icon === "check" ? "success" : "neutral";

/** A tone's color: its icon's, and its glow's (neutral's glow is fainter than its icon). */
export const toneColor = (colors: AppColors, tone: ToastTone) =>
  ({ success: colors.ok, info: colors.agent, warning: colors.warn, danger: colors.danger, neutral: colors.ink2 })[tone];

/**
 * The tone's soft glow from the toast's right edge, as the web's (24% of the tone in light, 30% in dark, fading out
 * over the last 45%): the gradient's colors and stops, left to right.
 */
export function toastGlow(colors: AppColors, tone: ToastTone, scheme: Scheme) {
  const color = tone === "neutral" ? colors.faint : toneColor(colors, tone);
  return {
    colors: [withAlpha(color, 0), withAlpha(color, 0), withAlpha(color, scheme === "dark" ? 0.3 : 0.24)] as const,
    locations: [0, 0.55, 1] as const,
  };
}
