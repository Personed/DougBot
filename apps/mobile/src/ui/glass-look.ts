import type { ViewStyle } from "react-native";
import type { Scheme } from "./palette";

/**
 * The glass of the redesign (docs/adr/doug-0057-redesign-vidro-celular.md and docs/adr/doug-0045-simple-mode.md
 * addendum 2026-12-03), pure so it is unit-tested, flattened by docs/adr/doug-0070-native-chrome.md (§5): each piece
 * is one solid surface (`solid`) and directional per-side specular bevels (`borderTopColor` brighter than
 * bottom/right), drawn as a plain view with a border and never a box shadow. React Native draws a per-side border
 * with the corners blended for nothing, where a gradient border or an inset shadow costs an offscreen layer per card
 * on every frame (`surfaces.ts` tells how that stalled the phone once). Real blur stays on fixed layers: the tab bar,
 * the composer, the top bar and sheets (`Glass`).
 *
 * - `card`: a panel or a card (widgets, tiles, decision rows, menus).
 * - `clear`: a selected or secondary control (a chip, a secondary button, the selected tab, the composer pill): clear
 *   glass in light with a bright white top bevel, a faint white step in dark.
 * - `green`: the screen's main action: solid tactile lime in dark and light, with white top specular bevel.
 * - `own`: my message bubble: the glass itself in dark (the mockups' `.mine.g`), pale bronze glass in light.
 * - `plate`: a secondary button, a chip, a small control (`.b`, `.sbn`, `.chip`): a faint white step with its bevel in
 *   dark, cool clear glass in light.
 * - `well`: a recessed input, search pill or segmented track: darker/sunken fill with an inverted bottom specular rim.
 */
export type GlassKind = "card" | "clear" | "green" | "own" | "plate" | "well";

export interface GlassRim {
  borderTopColor: string;
  borderLeftColor: string;
  borderRightColor: string;
  borderBottomColor: string;
}

export interface GlassLook {
  /** The surface: one light, solid color (what the gradient below now holds at both ends). */
  solid: string;
  /** The fill, from the top left to the bottom right (`start`/`end` below), with `locations`: kept for callers. */
  fill: readonly [string, string, ...string[]];
  locations: readonly [number, number, ...number[]];
  rim: GlassRim;
  /** The rim's width: 1 in dark and light (zero-cost per-side specular bevel). */
  rimWidth: number;
  /** Words and icons on it. */
  ink: string;
}

/** The fill runs at about 160°: from the top left, a little past vertical. */
export const GLASS_START = { x: 0.2, y: 0 } as const;
export const GLASS_END = { x: 0.8, y: 1 } as const;

const rim = (top: string, left: string, right: string, bottom: string): GlassRim => ({
  borderTopColor: top,
  borderLeftColor: left,
  borderRightColor: right,
  borderBottomColor: bottom,
});

/** A flat surface with directional per-side specular bevels and no box shadow (docs/adr/doug-0070-native-chrome.md, §5). */
const specular = (solid: string, top: string, left: string, right: string, bottom: string, ink: string): GlassLook => ({
  solid,
  fill: [solid, solid],
  locations: [0, 1],
  rim: rim(top, left, right, bottom),
  rimWidth: 1,
  ink,
});

const DARK: Record<GlassKind, GlassLook> = {
  card: specular(
    "#18181B",
    "rgba(255, 255, 255, 0.24)",
    "rgba(255, 255, 255, 0.14)",
    "rgba(255, 255, 255, 0.08)",
    "rgba(255, 255, 255, 0.05)",
    "#FAFAFA",
  ),
  clear: specular(
    "#27272A",
    "rgba(255, 255, 255, 0.3)",
    "rgba(255, 255, 255, 0.16)",
    "rgba(255, 255, 255, 0.09)",
    "rgba(255, 255, 255, 0.06)",
    "#FAFAFA",
  ),
  green: specular(
    "#D97706",
    "rgba(255, 255, 255, 0.72)",
    "rgba(255, 220, 168, 0.48)",
    "rgba(180, 83, 9, 0.45)",
    "rgba(180, 83, 9, 0.55)",
    "#050505",
  ),
  own: specular(
    "#352410",
    "rgba(255, 255, 255, 0.24)",
    "rgba(255, 255, 255, 0.14)",
    "rgba(255, 255, 255, 0.08)",
    "rgba(255, 255, 255, 0.05)",
    "#FAFAFA",
  ),
  plate: specular(
    "#18181B",
    "rgba(255, 255, 255, 0.2)",
    "rgba(255, 255, 255, 0.12)",
    "rgba(255, 255, 255, 0.07)",
    "rgba(255, 255, 255, 0.04)",
    "#FAFAFA",
  ),
  well: specular(
    "#050505",
    "rgba(0, 0, 0, 0.52)",
    "rgba(0, 0, 0, 0.34)",
    "rgba(255, 255, 255, 0.08)",
    "rgba(255, 255, 255, 0.16)",
    "#FAFAFA",
  ),
};

const LIGHT_CLEAR = specular(
  "#FAFAFA",
  "#FFFFFF",
  "rgba(255, 255, 255, 0.9)",
  "rgba(164, 170, 176, 0.34)",
  "rgba(150, 156, 162, 0.42)",
  "#09090B",
);

const LIGHT: Record<GlassKind, GlassLook> = {
  plate: specular(
    "#F4F4F5",
    "#FFFFFF",
    "rgba(255, 255, 255, 0.88)",
    "rgba(156, 162, 168, 0.32)",
    "rgba(142, 148, 154, 0.4)",
    "#09090B",
  ),
  card: specular(
    "#FFFFFF",
    "#FFFFFF",
    "rgba(255, 255, 255, 0.92)",
    "rgba(164, 170, 176, 0.42)",
    "rgba(150, 156, 162, 0.48)",
    "#09090B",
  ),
  clear: LIGHT_CLEAR,
  green: specular(
    "#D97706",
    "#FFFFFF",
    "rgba(255, 255, 255, 0.8)",
    "rgba(180, 83, 9, 0.32)",
    "rgba(180, 83, 9, 0.4)",
    "#050505",
  ),
  own: specular(
    "#F8E7C9",
    "#FFFFFF",
    "rgba(255, 255, 255, 0.8)",
    "rgba(180, 83, 9, 0.24)",
    "rgba(180, 83, 9, 0.28)",
    "#09090B",
  ),
  well: specular(
    "#E4E4E7",
    "rgba(9, 9, 11, 0.11)",
    "rgba(9, 9, 11, 0.06)",
    "rgba(255, 255, 255, 0.85)",
    "#FFFFFF",
    "#09090B",
  ),
};

export const glassLook = (scheme: Scheme, kind: GlassKind): GlassLook => (scheme === "dark" ? DARK : LIGHT)[kind];

/** Directional lime focus rim for recessed input wells (`SearchField`, `TabScreen` inline search). */
export const focusRim = (scheme: Scheme): GlassRim =>
  scheme === "dark"
    ? rim(
        "rgba(245, 158, 11, 0.62)",
        "rgba(245, 158, 11, 0.42)",
        "rgba(245, 158, 11, 0.32)",
        "rgba(245, 158, 11, 0.48)",
      )
    : rim("rgba(180, 83, 0, 0.42)", "rgba(180, 83, 0, 0.32)", "rgba(180, 83, 0, 0.28)", "rgba(180, 83, 0, 0.36)");

/** A glass piece's own box: its rim as a per-side border, its corner, its fill clipped to it. */
export const glassBox = (look: GlassLook, radius: number): ViewStyle => ({
  ...look.rim,
  borderWidth: look.rimWidth,
  borderRadius: radius,
  overflow: "hidden",
});

/**
 * Directional specular bevel glass surface (docs/adr/doug-0045-simple-mode.md, Addendum 2026-12-03): composes
 * `glassLook` / `glassBox` with a brighter top catchlight and restrained bottom lip, never a `boxShadow` or blur.
 */
export function specularGlassBox(scheme: Scheme, kind: GlassKind, radius: number): ViewStyle {
  const look = glassLook(scheme, kind);
  return {
    ...glassBox(look, radius),
    backgroundColor: look.solid,
  };
}

/** The lit corner of a card that leads the screen (`.g.lit`): white in dark, a touch of lime in light. */
export const litCorner = (scheme: Scheme): readonly [string, string] =>
  scheme === "dark"
    ? ["rgba(225, 230, 236, 0.14)", "rgba(225, 230, 236, 0)"]
    : ["rgba(217, 119, 6, 0.16)", "rgba(217, 119, 6, 0)"];

/**
 * The stage behind every screen (rule 9): near black with an ambient lime-green focal glow at the top-left and a
 * subtle cool silver glow at the bottom-right in dark, ice with restrained green and crisp silver in light.
 * Drawn in one static GPU pass, never animated or blurred per frame.
 */
export interface StageGlowRegion {
  /** RGBA tuple (0..1) at the glow's origin corner. */
  rgba: readonly [number, number, number, number];
  /** Normalized elliptical radii as fractions of viewport `[width, height]`, strictly in `(0, 1]`. */
  radii: readonly [number, number];
  /** Fallback LinearGradient stops when Skia RuntimeEffect is unavailable (ends at alpha 0). */
  fallback: readonly [string, string, string];
}

export interface StageLook {
  base: string;
  /** RGB tuple (0..1) for the static Skia stage shader's base fill. */
  baseRgb: readonly [number, number, number];
  /** From the top left down: the silver light. */
  light: readonly [string, string, string];
  /** From the top right: the faint green touch. */
  touch: readonly [string, string];
  /** Subtle ambient lime-green focal glow behind the top-left header and decisions glass. */
  topLeftGreen: StageGlowRegion;
  /** Subtle, non-invasive cool silver/white ambient glow behind the bottom-right tab bar and search glass. */
  bottomRightSilver: StageGlowRegion;
}

export const stageLook = (scheme: Scheme): StageLook =>
  scheme === "dark"
    ? {
        base: "#050505",
        baseRgb: [5 / 255, 5 / 255, 5 / 255],
        light: ["rgba(205, 212, 220, 0.11)", "rgba(205, 212, 220, 0.03)", "rgba(205, 212, 220, 0)"],
        touch: ["rgba(217, 119, 6, 0.05)", "rgba(217, 119, 6, 0)"],
        topLeftGreen: {
          rgba: [217 / 255, 119 / 255, 6 / 255, 0.17],
          radii: [0.78, 0.34],
          fallback: ["rgba(217, 119, 6, 0.16)", "rgba(217, 119, 6, 0.05)", "rgba(217, 119, 6, 0)"],
        },
        bottomRightSilver: {
          rgba: [220 / 255, 226 / 255, 232 / 255, 0.12],
          radii: [0.58, 0.4],
          fallback: ["rgba(220, 226, 232, 0.11)", "rgba(220, 226, 232, 0.035)", "rgba(220, 226, 232, 0)"],
        },
      }
    : {
        base: "#FAFAFA",
        baseRgb: [250 / 255, 250 / 255, 250 / 255],
        light: ["rgba(255, 255, 255, 0.9)", "rgba(226, 230, 234, 0.45)", "rgba(226, 230, 234, 0)"],
        touch: ["rgba(217, 119, 6, 0.07)", "rgba(217, 119, 6, 0)"],
        topLeftGreen: {
          rgba: [217 / 255, 119 / 255, 6 / 255, 0.13],
          radii: [0.78, 0.34],
          fallback: ["rgba(217, 119, 6, 0.12)", "rgba(217, 119, 6, 0.04)", "rgba(217, 119, 6, 0)"],
        },
        bottomRightSilver: {
          rgba: [252 / 255, 254 / 255, 255 / 255, 0.68],
          radii: [0.58, 0.4],
          fallback: ["rgba(255, 255, 255, 0.65)", "rgba(255, 255, 255, 0.22)", "rgba(255, 255, 255, 0)"],
        },
      };

/**
 * Static SkSL shader drawing the stage's base plus the subtle top-left lime-green focal glow and subtle
 * non-invasive bottom-right silver glow in one single GPU pass (zero animations, zero per-frame redraws).
 */
export const STAGE_AMBIENT_SHADER = `
uniform float2 uSize;
uniform float3 uBase;
uniform float4 uTopLeftGlow;
uniform float2 uTopLeftRadii;
uniform float4 uBottomRightGlow;
uniform float2 uBottomRightRadii;

half4 main(float2 p) {
  float3 col = uBase;

  // Subtle ambient lime-green focal glow behind the top-left header and decisions glass.
  float gx = p.x / max(uSize.x * uTopLeftRadii.x, 1.0);
  float gy = p.y / max(uSize.y * uTopLeftRadii.y, 1.0);
  float gT = clamp(1.0 - length(float2(gx, gy)), 0.0, 1.0);
  float gSoft = gT * gT * (3.0 - 2.0 * gT);
  col = mix(col, uTopLeftGlow.rgb, uTopLeftGlow.a * gSoft);

  // Subtle, non-invasive cool silver/white glow behind the bottom-right tab bar and search glass.
  float sx = max(uSize.x - p.x, 0.0) / max(uSize.x * uBottomRightRadii.x, 1.0);
  float sy = max(uSize.y - p.y, 0.0) / max(uSize.y * uBottomRightRadii.y, 1.0);
  float sT = clamp(1.0 - length(float2(sx, sy)), 0.0, 1.0);
  float sSoft = sT * sT * (3.0 - 2.0 * sT);
  col = mix(col, uBottomRightGlow.rgb, uBottomRightGlow.a * sSoft);

  // 1-LSB interleaved gradient noise dithering prevents 8-bit OLED gradient banding.
  float n = (fract(52.9829189 * fract(dot(p, float2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
  col = clamp(col + n, 0.0, 1.0);

  return half4(half3(col), 1.0);
}
`;

/** Finite, non-NaN uniform bundle for `STAGE_AMBIENT_SHADER`. */
export function stageAmbientUniforms(scheme: Scheme, width: number, height: number) {
  const look = stageLook(scheme);
  const w = Number.isFinite(width) && width > 0 ? width : 390;
  const h = Number.isFinite(height) && height > 0 ? height : 844;
  return {
    uSize: [w, h],
    uBase: [...look.baseRgb],
    uTopLeftGlow: [...look.topLeftGreen.rgba],
    uTopLeftRadii: [...look.topLeftGreen.radii],
    uBottomRightGlow: [...look.bottomRightSilver.rgba],
    uBottomRightRadii: [...look.bottomRightSilver.radii],
  };
}

/** One of the stage's soft lights: an ellipse of a color fading out from its heart. */
export interface StageBlob {
  key: string;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  color: string;
  opacity: number;
}

/**
 * The mockups' four lights (`.b1`–`.b4`: a faint lime at the top left, silver on the right and at the bottom left, a
 * silver sheen across the top), placed for a screen `w` × `h` (they were drawn for 390 × 844). Each grows past its box
 * by about twice its blur, as the mockups' `filter: blur()` spreads it.
 */
export function stageBlobs(scheme: Scheme, w: number, h: number): StageBlob[] {
  const dark = scheme === "dark";
  const sx = w / 390;
  const sy = h / 844;
  const blob = (
    key: string,
    left: number,
    top: number,
    width: number,
    height: number,
    color: string,
    opacity: number,
    blur = 60,
  ): StageBlob => ({
    key,
    cx: (left + width / 2) * sx,
    cy: (top + height / 2) * sy,
    rx: (width / 2 + blur * 1.8) * sx,
    ry: (height / 2 + blur * 1.8) * sy,
    color,
    opacity,
  });
  return [
    blob("lime", -120, -90, 340, 300, "#D97706", dark ? 0.04 : 0.08),
    blob("right", 250, 200, 260, 260, dark ? "#C8CED6" : "#CDD2D8", dark ? 0.16 : 0.5),
    blob("low", -60, 644, 300, 260, dark ? "#AAB0B8" : "#D7DCE0", dark ? 0.1 : 0.5),
    blob("sheen", -40, -60, 420, 160, dark ? "#EBF0F5" : "#FFFFFF", dark ? 0.1 : 0.9, 30),
  ];
}

/** The bars' tint over the blur (iOS), and their opaque stand-in where there is no blur (Android, reduced transparency). */
export const barTint = (scheme: Scheme, blurred: boolean): string =>
  scheme === "dark"
    ? blurred
      ? "rgba(24, 24, 27, 0.42)"
      : "rgba(24, 24, 27, 0.96)"
    : blurred
      ? "rgba(255, 255, 255, 0.5)"
      : "rgba(250, 250, 250, 0.97)";

/** Translucent bar surface on Android, where native header blur is unavailable over scroll-under content. */
export const androidGlassBarTint = (scheme: Scheme): string =>
  scheme === "dark" ? "rgba(24, 24, 27, 0.88)" : "rgba(244, 244, 245, 0.9)";

/** A sheet's fill, top to bottom (`.sheet`): over the blur on iOS, nearly opaque elsewhere. */
export const sheetFill = (scheme: Scheme): readonly [string, string] =>
  scheme === "dark"
    ? ["rgba(39, 39, 42, 0.9)", "rgba(9, 9, 11, 0.97)"]
    : ["rgba(255, 255, 255, 0.97)", "rgba(244, 244, 245, 0.98)"];

/** A small count or dot that says something waits (`.n`, the tab's dot). */
export const pendingDot = (scheme: Scheme) =>
  scheme === "dark" ? { color: "#D97706", edge: "rgba(217, 119, 6, 0.45)" } : { color: "#B45309", edge: "#FFFFFF" };

/**
 * The quiet words' colors of the redesign (`--t2`, `--t3`), and the green that reads as words (`--accT`). On the light
 * stage a step darker than the mockups' tokens, so small words keep 4.5:1 (AA) on the stage and on white glass.
 * `label`: a small caps name on glass (a widget's, a card field's). On the dark stage the faint tone keeps 4.8:1, but
 * on a card where its sheen is brightest it fell to 4.1:1, so there it reads at the quiet one (5.1:1).
 */
export const glassInk = (scheme: Scheme) =>
  scheme === "dark"
    ? {
        ink: "#FAFAFA",
        ink2: "rgba(250, 250, 250, 0.62)",
        ink3: "rgba(250, 250, 250, 0.5)",
        label: "rgba(250, 250, 250, 0.62)",
        green: "#F59E0B",
        hair: "rgba(255, 255, 255, 0.07)",
      }
    : {
        ink: "#09090B",
        ink2: "rgba(9, 9, 11, 0.64)",
        ink3: "rgba(9, 9, 11, 0.62)",
        label: "rgba(9, 9, 11, 0.62)",
        green: "#B45309",
        hair: "rgba(9, 9, 11, 0.08)",
      };

/**
 * Tokens for the static carbon-fiber + top-left green glow header backdrop on tab screens, in both themes.
 * Dark uses a deep neutral carbon (#0E100E) with a brand lime focal glow from the Doug logo corner; light uses a
 * very soft cool-neutral carbon (#E4E4E7) with a fresh restrained brand green glow so all header text keeps AA.
 */
export interface HeaderCarbonLook {
  /** Base carbon tone behind the weave (`#rrggbb`). */
  base: string;
  /** RGB tuple 0..1 for the Skia shader's base fill. */
  baseRgb: readonly [number, number, number];
  /** +45° diagonal weave highlight (RGBA 0..1). */
  weaveLight: readonly [number, number, number, number];
  /** -45° diagonal weave shadow (RGBA 0..1). */
  weaveDark: readonly [number, number, number, number];
  /** Top-left corner radial glow (RGBA 0..1 at the origin). */
  glow: readonly [number, number, number, number];
  /** Fallback linear gradient colors when Skia RuntimeEffect is unavailable. */
  fallbackGlow: readonly [string, string, string];
  /** Stage color the backdrop fades into before the list (`#rrggbb` + RGB 0..1). */
  stage: string;
  stageRgb: readonly [number, number, number];
  /** Translucent fill for the daily card so the carbon weave & green glow read subtly behind it while keeping AA. */
  dailyCardFill: string;
  /** Translucent fill for compact mini tiles inside the daily strip so ambient glow reads subtly behind them. */
  miniCardFill: string;
}

const HEADER_CARBON: Record<Scheme, HeaderCarbonLook> = {
  dark: {
    base: "#09090B",
    baseRgb: [9 / 255, 9 / 255, 11 / 255],
    weaveLight: [1, 1, 1, 0.038],
    weaveDark: [0, 0, 0, 0.55],
    glow: [217 / 255, 119 / 255, 6 / 255, 0.24],
    fallbackGlow: ["rgba(217, 119, 6, 0.22)", "rgba(14, 16, 14, 0.78)", "rgba(7, 8, 7, 0)"],
    stage: "#050505",
    stageRgb: [5 / 255, 5 / 255, 5 / 255],
    dailyCardFill: "rgba(255, 255, 255, 0.055)",
    miniCardFill: "rgba(255, 255, 255, 0.045)",
  },
  light: {
    base: "#E4E4E7",
    baseRgb: [228 / 255, 228 / 255, 231 / 255],
    weaveLight: [1, 1, 1, 0.48],
    weaveDark: [9 / 255, 9 / 255, 11 / 255, 0.048],
    glow: [217 / 255, 119 / 255, 6 / 255, 0.14],
    fallbackGlow: ["rgba(217, 119, 6, 0.13)", "rgba(228, 228, 231, 0.78)", "rgba(250, 250, 250, 0)"],
    stage: "#FAFAFA",
    stageRgb: [250 / 255, 250 / 255, 250 / 255],
    dailyCardFill: "rgba(255, 255, 255, 0.84)",
    miniCardFill: "rgba(244, 244, 245, 0.78)",
  },
};

export const headerCarbonLook = (scheme: Scheme): HeaderCarbonLook => HEADER_CARBON[scheme];

/**
 * Tokens for the travelling thin green gradient line + faint halo along the bottom edge of the daily card and
 * the bottom tab bar. Dark uses bright brand lime; light uses the darker brand green for clear definition.
 */
export interface BottomEdgeGlowLook {
  /** Horizontal 5-stop gradient for the 1.5 pt edge line: transparent at both ends, bright in the middle. */
  line: readonly [string, string, string, string, string];
  /** Three stacked halo tiers right below the line (near, mid, far) — no `boxShadow` offscreen layers. */
  haloNear: readonly [string, string, string, string, string];
  haloMid: readonly [string, string, string, string, string];
  haloFar: readonly [string, string, string, string, string];
}

const glowBand = (rgb: string, peak: number): readonly [string, string, string, string, string] => [
  `rgba(${rgb}, 0)`,
  `rgba(${rgb}, ${(peak * 0.42).toFixed(3)})`,
  `rgba(${rgb}, ${peak.toFixed(3)})`,
  `rgba(${rgb}, ${(peak * 0.42).toFixed(3)})`,
  `rgba(${rgb}, 0)`,
];

const BOTTOM_EDGE_GLOW: Record<Scheme, BottomEdgeGlowLook> = {
  dark: {
    line: glowBand("245, 158, 11", 0.95),
    haloNear: glowBand("245, 158, 11", 0.3),
    haloMid: glowBand("245, 158, 11", 0.15),
    haloFar: glowBand("245, 158, 11", 0.07),
  },
  light: {
    line: glowBand("180, 83, 9", 0.85),
    haloNear: glowBand("180, 83, 9", 0.2),
    haloMid: glowBand("180, 83, 9", 0.1),
    haloFar: glowBand("180, 83, 9", 0.045),
  },
};

export const bottomEdgeGlowLook = (scheme: Scheme): BottomEdgeGlowLook => BOTTOM_EDGE_GLOW[scheme];
