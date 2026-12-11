/**
 * @talos/tokens: the design system's values for platforms without CSS
 * (the phone app). `docs/design/design-system/tokens.css` is the source of
 * truth; a test keeps these equal to it. Names are the CSS custom properties
 * in camelCase (`--line2` → `line2`, `--raised-2` → `raised2`).
 */

export interface ThemeColors {
  background: string;
  border: string;
  primary: string;
  primaryHover: string;
  onPrimary: string;
  foreground: string;
  bg: string;
  raised: string;
  raised2: string;
  sunken: string;
  /** The app shell: the sidebar's paper and the work area beside it. */
  side: string;
  pane: string;
  glass: string;
  glassSolid: string;
  line: string;
  line2: string;
  lineStrong: string;
  ink: string;
  ink2: string;
  muted: string;
  faint: string;
  /** The keyboard focus ring's color (`--focus-color`, the strong line). */
  focusColor: string;
  agent: string;
  agent2: string;
  agentSoft: string;
  onAgent: string;
  ok: string;
  warn: string;
  warnSoft: string;
  onWarn: string;
  danger: string;
  info: string;
  plate: string;
  plateSoft: string;
  scrim: string;
  /** Names from v1 (aliases that follow the theme). */
  surface: string;
  surfaceRaised: string;
  surfaceSunken: string;
  inkMuted: string;
  action: string;
  onAction: string;
  attention: string;
  onAttention: string;
  attentionSoft: string;
  success: string;
}

export const light: ThemeColors = {
  background: "#fafafa",
  border: "#e4e4e7",
  primary: "#d97706",
  primaryHover: "#f59e0b",
  onPrimary: "#050505",
  foreground: "#09090b",
  bg: "#fafafa",
  raised: "#ffffff",
  raised2: "#ffffff",
  sunken: "#f4f4f5",
  side: "#fafafa",
  pane: "#ffffff",
  glass: "rgba(255, 255, 255, 0.88)",
  glassSolid: "#fafafa",
  line: "#e4e4e7",
  line2: "#d4d4d8",
  lineStrong: "#71717a",
  ink: "#09090b",
  ink2: "#18181b",
  muted: "#52525b",
  faint: "#6f6f78",
  focusColor: "#71717a",
  agent: "#d97706",
  agent2: "#f59e0b",
  agentSoft: "rgba(217, 119, 6, 0.14)",
  onAgent: "#050505",
  ok: "#1f7a45",
  warn: "#9a5b00",
  warnSoft: "#fbeed5",
  onWarn: "#ffffff",
  danger: "#b42a20",
  info: "#0a6f9e",
  plate: "rgba(127, 127, 127, 0.1)",
  plateSoft: "rgba(127, 127, 127, 0.06)",
  scrim: "rgba(10, 10, 10, 0.32)",
  surface: "#ffffff",
  surfaceRaised: "#ffffff",
  surfaceSunken: "#f4f4f5",
  inkMuted: "#52525b",
  action: "#d97706",
  onAction: "#050505",
  attention: "#9a5b00",
  onAttention: "#ffffff",
  attentionSoft: "#fbeed5",
  success: "#09090b",
};

export const dark: ThemeColors = {
  background: "#050505",
  border: "#27272a",
  primary: "#d97706",
  primaryHover: "#f59e0b",
  onPrimary: "#050505",
  foreground: "#fafafa",
  bg: "#050505",
  raised: "#18181b",
  raised2: "#27272a",
  sunken: "#050505",
  side: "#09090b",
  pane: "#18181b",
  glass: "rgba(24, 24, 27, 0.86)",
  glassSolid: "#18181b",
  line: "#27272a",
  line2: "#333338",
  lineStrong: "#52525b",
  ink: "#fafafa",
  ink2: "#e4e4e7",
  muted: "#a1a1aa",
  faint: "#c3c3cb",
  focusColor: "#52525b",
  agent: "#d97706",
  agent2: "#f59e0b",
  agentSoft: "rgba(217, 119, 6, 0.16)",
  onAgent: "#050505",
  ok: "#5fc48a",
  warn: "#e0a84a",
  warnSoft: "#33260e",
  onWarn: "#2a1c00",
  danger: "#f08a80",
  info: "#5cc4ea",
  plate: "rgba(127, 127, 127, 0.14)",
  plateSoft: "rgba(127, 127, 127, 0.08)",
  scrim: "rgba(0, 0, 0, 0.5)",
  surface: "#18181b",
  surfaceRaised: "#18181b",
  surfaceSunken: "#050505",
  inkMuted: "#a1a1aa",
  action: "#d97706",
  onAction: "#050505",
  attention: "#e0a84a",
  onAttention: "#2a1c00",
  attentionSoft: "#33260e",
  success: "#fafafa",
};

export const themes = { light, dark } as const;
export type ThemeName = keyof typeof themes;

/** One layer of a CSS `box-shadow` (px). */
export interface ShadowLayer {
  x: number;
  y: number;
  blur: number;
  spread: number;
  color: string;
  inset?: boolean;
}

export type ShadowName = "e1" | "e2" | "e3" | "top";

/** Elevations (`--e1`…`--e3`) and the raised top edge (`--top`), per theme, as layer lists. */
export const shadows: Record<ThemeName, Record<ShadowName, ShadowLayer[]>> = {
  light: {
    e1: [
      { x: 0, y: 1, blur: 1, spread: 0, color: "rgba(23, 23, 22, 0.04)" },
      { x: 0, y: 2, blur: 4, spread: -1, color: "rgba(23, 23, 22, 0.05)" },
      { x: 0, y: 0, blur: 0, spread: 1, color: "#e4e4e7" },
    ],
    e2: [
      { x: 0, y: 1, blur: 1, spread: 0, color: "rgba(23, 23, 22, 0.04)" },
      { x: 0, y: 6, blur: 16, spread: -4, color: "rgba(23, 23, 22, 0.1)" },
      { x: 0, y: 0, blur: 0, spread: 1, color: "#e4e4e7" },
    ],
    e3: [
      { x: 0, y: 2, blur: 4, spread: 0, color: "rgba(23, 23, 22, 0.04)" },
      { x: 0, y: 24, blur: 56, spread: -16, color: "rgba(23, 23, 22, 0.3)" },
      { x: 0, y: 0, blur: 0, spread: 1, color: "#d4d4d8" },
    ],
    top: [{ x: 0, y: 1, blur: 0, spread: 0, color: "rgba(255, 255, 255, 0.9)", inset: true }],
  },
  dark: {
    e1: [
      { x: 0, y: 1, blur: 2, spread: 0, color: "rgba(0, 0, 0, 0.5)" },
      { x: 0, y: 0, blur: 0, spread: 1, color: "#27272a" },
    ],
    e2: [
      { x: 0, y: 8, blur: 20, spread: -6, color: "rgba(0, 0, 0, 0.6)" },
      { x: 0, y: 0, blur: 0, spread: 1, color: "#27272a" },
    ],
    e3: [
      { x: 0, y: 28, blur: 64, spread: -16, color: "rgba(0, 0, 0, 0.8)" },
      { x: 0, y: 0, blur: 0, spread: 1, color: "#333338" },
    ],
    top: [{ x: 0, y: 1, blur: 0, spread: 0, color: "rgba(255, 255, 255, 0.08)", inset: true }],
  },
};

/** Corner radii (px). */
export const radius = {
  xs: 4,
  sm: 6,
  item: 6,
  md: 6,
  btn: 6,
  lg: 8,
  xl: 14,
  section: 16,
  cut: 2,
  full: 999,
} as const;

/** The agent symbol's corners (`--radius-agent`), all four alike, as a fraction of its size. */
export const agentRadius = 0.3;

/** Spacing steps (px), by `--space-N`. */
export const space = {
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  6: 24,
  8: 32,
} as const;

/** Type sizes (px). */
export const text = {
  xs: 12,
  sm: 13,
  md: 14.5,
  base: 15,
  lg: 16,
  h3: 17,
  h2: 20,
  h1: 28,
  display: 32,
} as const;

/** Letter spacing (em). */
export const tracking = {
  tight: -0.025,
  tighter: -0.035,
} as const;

/** Font families (the first family of each CSS stack; display and dot come from the brand pages). */
export const fonts = {
  sans: "Geist Variable",
  display: "Space Grotesk Variable",
  dot: "JetBrains Mono Variable",
  mono: "JetBrains Mono Variable",
} as const;

/** Cubic bezier curves `[x1, y1, x2, y2]`: `spring` and `out` from the tokens; `ios` for sheets (`--drawer`). */
export const motion = {
  spring: [0.34, 1.4, 0.5, 1],
  out: [0.23, 1, 0.32, 1],
  ios: [0.32, 0.72, 0, 1],
} as const satisfies Record<string, readonly [number, number, number, number]>;

/** Durations in ms (`--dur-*`): fast for presses and exits, pop for menus and popovers, base for dialogs, toasts and arrivals, msg for a new message, panel for a
 *  side panel's slide. */
export const durations = { fast: 120, pop: 150, base: 200, msg: 260, panel: 240 } as const;
