import type { ReactNode } from "react";
import { ActivityIndicator, Text as RNText, StyleSheet, View } from "react-native";
import { VERDE_BOTAO } from "../brand/tokens";
import { GlassFill } from "./GlassFill";
import { glassLook } from "./glass-look";
import type { IconName } from "./Icon";
import { PressScale } from "./PressScale";
import { TOOL_H, TOUCH } from "./rhythm";
import { systemText } from "./Text";
import { type Theme, useTheme } from "./theme";
import { weights } from "./type-scale";

/** `text`: the ghost's words with no side padding, so they start where the text above does (under a message). */
export type ButtonVariant = "primary" | "secondary" | "ghost" | "text";

export interface ButtonProps {
  variant: ButtonVariant;
  size?: ButtonSize;
  /**
   * Kept for callers, never drawn: a button is its words (the design language has no icons inside buttons; a brand's
   * mark, which is a name and not a picture, goes in `leading`).
   */
  icon?: IconName;
  /** Drawn before the label instead of an icon (a brand's mark), given the label's color. */
  leading?: (color: string) => ReactNode;
  label: string;
  onPress: () => void;
  /** Full width. */
  wide?: boolean;
  disabled?: boolean;
  /** Working on it: a spinner in the icon's place, and it can't be pressed again meanwhile. */
  loading?: boolean;
  /** What a screen reader hears after the label: the state the label is too short to say. */
  hint?: string;
  /**
   * The mockups' soft lime glow under a hero's one main action (a profile's Conversar, `.b.p`). Only where the button
   * stands alone on the stage: never in rows or cards, where a shadow is a layer redrawn on every frame.
   */
  glow?: boolean;
}

/** `.b.p`'s glow: lime under it in dark, a deeper green in light (`body.light .b.p`). */
const GLOW = {
  dark: "0px 10px 24px -10px rgba(217, 119, 6, 0.7)",
  light: "0px 10px 22px -12px rgba(217, 119, 6, 0.55)",
} as const;

/**
 * A button label's text props, shared by every button of the kit (`Button`, `HoldButton`, `RowAction`): it scales with
 * the system's text size all the way (no `maxFontSizeMultiplier`, which left "Ler QR code" small among huge words) and
 * may take more lines than one, so nothing is cut. `apps/mobile/test/button-text-scale.test.ts` holds it.
 */
export const BUTTON_LABEL = { allowFontScaling: true } as const;

/** In a card or a row: 32 tall and round (the mockups' `.sbn`), its target grown to 44 past it (`slopOf`). */
const SMALL = { height: TOOL_H, radius: TOOL_H / 2, padding: 14, text: "subhead", icon: 16 } as const;

/** The redesign's button (the mockups' `.b`): 44 tall and round (full touch target), 18 at its sides, Geist 600. */
export const BUTTON_SIZES = {
  md: { height: 44, radius: 22, padding: 18, text: "subhead", icon: 18 },
  // A request's footer in the conversation: the in-card small button, so the card stays a message.
  card: SMALL,
  sm: SMALL,
} as const;

export type ButtonSize = keyof typeof BUTTON_SIZES;

/** A button shorter than a finger's target grows it above and below, never sideways: two 8 apart never share one. */
export function slopOf(height: number) {
  const grow = (TOUCH - height) / 2;
  return grow > 0 ? { top: grow, bottom: grow } : undefined;
}

/**
 * The green button: the screen's one main action (IDENTIDADE.md §4 "Verde: só o Doug e a ação principal"), the three
 * greens top to bottom (`--db-verde-botao`) with ink on it, the same in both themes.
 */
export function primaryLook(theme: Pick<Theme, "colors">) {
  return {
    gradient: VERDE_BOTAO.colors,
    locations: VERDE_BOTAO.locations,
    // The site's lime button: its own rim and a soft glow under it (`.ac-btn--primary`).
    shadow:
      "0px 0px 0px 1px rgba(217, 119, 6, 0.5), 0px 10px 30px -8px rgba(217, 119, 6, 0.55), 0px 0px 22px -6px rgba(217, 119, 6, 0.45)",
    highlight: "rgba(255, 255, 255, 0.35)",
    lowlight: "rgba(145, 122, 8, 0.35)",
    text: theme.colors.greenInk,
  };
}

/**
 * The redesign's button (docs/adr/doug-0057-redesign-vidro-celular.md, rule 10): primary is the green action (solid lime with
 * dark words in dark, green glass with dark green words in light), secondary clear glass, both with a rim drawn as a
 * per-side border. No shadow: a button sits in list rows and cards, where a shadow is a layer redrawn on every frame.
 */
export function Button({
  variant,
  size = "md",
  leading,
  label,
  onPress,
  wide = false,
  disabled = false,
  loading = false,
  hint,
  glow = false,
}: ButtonProps) {
  const theme = useTheme();
  const { colors, scheme } = theme;
  const s = BUTTON_SIZES[size];
  const primary = variant === "primary";
  const glass =
    variant === "primary" ? glassLook(scheme, "green") : variant === "secondary" ? glassLook(scheme, "plate") : null;
  const textColor = glass ? glass.ink : colors.muted;
  return (
    <PressScale
      to={0.96}
      onPress={onPress}
      disabled={disabled || loading}
      sink
      fill={false}
      accessibilityRole="button"
      accessibilityLabel={label}
      {...(hint ? { accessibilityHint: hint } : {})}
      accessibilityState={{ disabled: disabled || loading, busy: loading }}
      hitSlop={slopOf(s.height)}
      style={[
        {
          borderRadius: s.radius,
          alignSelf: wide ? "stretch" : "flex-start",
          opacity: disabled ? 0.5 : 1,
        },
        glow && primary && !disabled ? { boxShadow: GLOW[scheme] } : null,
      ]}
    >
      <View
        style={[
          styles.face,
          { minHeight: s.height, borderRadius: s.radius, paddingHorizontal: variant === "text" ? 0 : s.padding },
          glass ? { ...glass.rim, borderWidth: glass.rimWidth } : null,
        ]}
      >
        {glass ? <GlassFill look={glass} /> : null}
        {/* In a View: on the web a bare SVG is painted under the glass fill, a positioned sibling. */}
        {loading ? (
          <ActivityIndicator size="small" color={textColor} />
        ) : leading ? (
          <View>{leading(textColor)}</View>
        ) : null}
        {/* A button's words are what it does, read at the person's text size as the words around it: never capped
            (`BUTTON_LABEL`). At the largest sizes they wrap and the button grows (`minHeight`). */}
        <RNText {...BUTTON_LABEL} style={[systemText(s.text, weights.semibold), styles.label, { color: textColor }]}>
          {label}
        </RNText>
      </View>
    </PressScale>
  );
}

const styles = StyleSheet.create({
  // Sized by its content and the minimum height, never grown: a growing face inside the press's growing
  // Pressable fills whatever height Yoga offers when it measures to fit, so a button beside a row's text
  // stood as tall as the screen.
  face: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    overflow: "hidden",
  },
  // Wrapped lines stay centred and leave the plate's height a little room above and below.
  label: { flexShrink: 1, textAlign: "center", paddingVertical: 4 },
});
