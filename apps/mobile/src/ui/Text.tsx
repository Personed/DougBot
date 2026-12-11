import type { ReactNode } from "react";
import { Platform, Text as RNText, type TextProps as RNTextProps, StyleSheet, type TextStyle } from "react-native";
import { DB_FONTES, geistDoPeso, spaceGroteskDoPeso } from "../brand/tokens";
import { useTextScale } from "./text-scale";
import { useTheme } from "./theme";
import {
  CHROME_MAX_SCALE,
  type OS,
  readingMiddle,
  scaleMetrics,
  type TypeStyle,
  typeStyle,
  type Weight,
  weights,
} from "./type-scale";

export type TextVariant =
  | "display"
  | "display2"
  | "title2"
  | "title"
  | "body"
  | "callout"
  | "subhead"
  | "small"
  | "footnote"
  | "label"
  | "eyebrow"
  | "caption";
export type TextTone = "ink" | "ink2" | "muted" | "faint" | "danger" | "ok";

export interface TextProps extends RNTextProps {
  variant?: TextVariant;
  tone?: TextTone;
  children?: ReactNode;
}

const DEFAULT_TONE: Record<TextVariant, TextTone> = {
  display: "ink",
  display2: "ink",
  title2: "ink",
  title: "ink",
  body: "ink",
  callout: "ink",
  subhead: "ink",
  small: "muted",
  footnote: "muted",
  label: "faint",
  eyebrow: "faint",
  caption: "faint",
};

export const os: OS = Platform.OS === "android" ? "android" : "ios";

/** A Geist style from the product's scale (for raw `RNText`/`TextInput` in the design system). */
export function systemText(style: TypeStyle, fontWeight?: Weight): TextStyle {
  const m = typeStyle(os, style, fontWeight);
  return { ...m, fontFamily: geistDoPeso(m.fontWeight) };
}

/** Space Grotesk families: titles, names. A style in one of them keeps Space Grotesk when its weight changes. */
const DISPLAY_FAMILIES = new Set<string>([DB_FONTES.titulo800, DB_FONTES.titulo700, DB_FONTES.titulo500]);
const TEXT_FAMILIES = new Set<string>([DB_FONTES.texto400, DB_FONTES.texto500, DB_FONTES.texto600, DB_FONTES.texto700]);

/**
 * The family for a flattened style: React Native picks no weight inside a family loaded from files, so a style that
 * asks for another weight over Geist or Space Grotesk gets that weight's own file. Any other family (mono, a mark) stays.
 */
export function familyFor(style: TextStyle | undefined): string | undefined {
  const family = style?.fontFamily;
  const weight = style?.fontWeight;
  if (family && DISPLAY_FAMILIES.has(family)) return weight ? spaceGroteskDoPeso(weight) : family;
  if (!family || TEXT_FAMILIES.has(family)) return geistDoPeso(weight ?? 400);
  return family;
}

/**
 * The same for a one-line `TextInput`: no line height, which iOS adds under the text of a one-line field
 * (it sits lower than a label beside it). Multi-line fields keep `systemText`.
 */
export function fieldText(style: TypeStyle, fontWeight?: Weight): TextStyle {
  const { lineHeight: _drop, ...rest } = systemText(style, fontWeight);
  return rest;
}

/**
 * `systemText` grown by the person's text size (`useTextScale`), for what people write and read as content in a raw
 * `TextInput` (a text area, a note). Chrome (buttons, chips, the search bar) keeps `systemText`.
 */
export function useSystemText(style: TypeStyle, fontWeight?: Weight): TextStyle {
  const k = useTextScale();
  const base = systemText(style, fontWeight);
  return k === 1 ? base : { ...base, ...scaleMetrics(base.fontSize ?? 17, base.lineHeight ?? 22, k) };
}

/** `useSystemText` for a one-line field: no line height, as `fieldText`. */
export function useFieldText(style: TypeStyle, fontWeight?: Weight): TextStyle {
  const { lineHeight: _drop, ...rest } = useSystemText(style, fontWeight);
  return rest;
}

/** Where each variant sits on the native scale. */
/** TALOS's titles: Space Grotesk on both platforms, tracking −0,035em (IDENTIDADE.md §5). */
const TITLE_WEIGHT = weights.extrabold;

const VARIANT_STYLE: Record<TextVariant, [TypeStyle, Weight?]> = {
  display: ["largeTitle", TITLE_WEIGHT],
  display2: ["title1", TITLE_WEIGHT],
  title2: ["title2", TITLE_WEIGHT],
  title: ["headline"],
  body: ["body"],
  callout: ["callout"],
  subhead: ["subhead"],
  small: ["subhead"],
  footnote: ["footnote"],
  label: ["footnote", weights.semibold],
  eyebrow: ["caption2", weights.medium],
  caption: ["caption"],
};

/**
 * Variants, the redesign's sizes (docs/adr/doug-0057-redesign-vidro-celular.md): display 22 (a page's title), display2
 * 18 (a sheet's title, a heading inside a screen) and title2 16 (a conversation's name) in Space Grotesk drawn tight; title
 * 15 semibold (a row's name), body 14.5/21, callout 15.5/24 (a conversation's words), subhead/small 13.5/19, footnote
 * 12.5/17, label 12.5 semibold, caption 12/16 in Geist; eyebrow the mockups' section label: 10.5, spaced capitals.
 */
export function variantStyle(variant: TextVariant): TextStyle {
  const [style, weight] = VARIANT_STYLE[variant];
  const base = systemText(style, weight);
  if (variant === "display")
    return { ...base, fontFamily: DB_FONTES.titulo800, letterSpacing: -0.03 * (base.fontSize ?? 22) };
  if (variant === "display2" || variant === "title2")
    return { ...base, fontFamily: DB_FONTES.titulo800, letterSpacing: -0.02 * (base.fontSize ?? 18) };
  if (variant === "eyebrow")
    return { ...base, textTransform: "uppercase", letterSpacing: 0.14 * (base.fontSize ?? 10.5) };
  return base;
}

const base0 = (variant: TextVariant) => variantStyle(variant);

/** Variants that are chrome (timestamps, meta) or already big grow less with the text size setting. */
const MAX_SCALE: Partial<Record<TextVariant, number>> = {
  display: CHROME_MAX_SCALE,
  display2: CHROME_MAX_SCALE,
  eyebrow: CHROME_MAX_SCALE,
  caption: CHROME_MAX_SCALE,
};

/**
 * One line of a variant on screen, grown with the text size setting as far as the variant grows: its height
 * and where the eye reads it (`readingMiddle`). `metrics`: the text's own size when it sets one over its
 * variant (e.g. `LIST_PREVIEW`).
 */
export function textLineOf(
  variant: TextVariant,
  fontScale: number,
  metrics?: { fontSize?: number; lineHeight?: number },
): { height: number; middle: number } {
  const base = variantStyle(variant);
  const max = MAX_SCALE[variant];
  const k = max ? Math.min(fontScale, max) : fontScale;
  const fontSize = (metrics?.fontSize ?? base.fontSize ?? 17) * k;
  const height = (metrics?.lineHeight ?? base.lineHeight ?? 22) * k;
  return { height, middle: readingMiddle(fontSize, height) };
}

/**
 * Text in the design system's scale and tones. Names stay in ink; counts use `Count`.
 *
 * The person's text size (`useTextScale`) grows the variant's size and line. Text that sets its own `fontSize` keeps it
 * (a conversation's words follow `CHAT_TEXT`, which already has the same steps; a drawn mark sizes itself). A cap
 * (`maxFontSizeMultiplier`, or the variant's) bounds the two together: the app's step first, the system's text size
 * only as far as the rest of the cap; a cap of 1 (fixed chrome) takes neither.
 */
export function Text({ variant = "body", tone, style, maxFontSizeMultiplier, ...rest }: TextProps) {
  const { colors } = useTheme();
  const appScale = useTextScale();
  const color = colors[tone ?? DEFAULT_TONE[variant]];
  const cap = maxFontSizeMultiplier ?? MAX_SCALE[variant];
  const own = StyleSheet.flatten(style) as TextStyle | undefined;
  const fixed = own?.fontSize != null || (cap != null && cap > 0 && cap <= 1);
  const family = familyFor({ ...base0(variant), ...own });
  const k = appScale === 1 || fixed ? 1 : cap != null && cap > 0 ? Math.min(appScale, cap) : appScale;
  const base = variantStyle(variant);
  const sized = k === 1 ? base : { ...base, ...scaleMetrics(base.fontSize ?? 17, base.lineHeight ?? 22, k) };
  // A line set over the variant (and no size of its own) grows with the size, or the letters clip.
  const line = k !== 1 && own?.lineHeight != null ? { lineHeight: Math.round(own.lineHeight * k) } : null;
  return (
    <RNText
      {...rest}
      maxFontSizeMultiplier={k !== 1 && cap != null && cap > 0 ? Math.max(1, cap / k) : cap}
      style={[sized, { color }, style, line, family ? { fontFamily: family } : null]}
    />
  );
}
