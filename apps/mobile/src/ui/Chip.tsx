import type { ReactNode } from "react";
import { Text as RNText, useWindowDimensions, View } from "react-native";
import { glassLook } from "./glass-look";
import { Icon, type IconName } from "./Icon";
import { systemText } from "./Text";
import { useTheme } from "./theme";
import { CHROME_MAX_SCALE, weights } from "./type-scale";

export interface ChipProps {
  /** Chips carry an icon, never a colored dot. */
  icon?: IconName;
  label: string;
  /** Anything before the label instead of an icon (a small avatar). */
  leading?: ReactNode;
  /** Words after the label that never shrink (a state): a long label wraps first. */
  trailing?: string;
  /** `wait`: it waits on a person (the brand's lime: lime words on a lime tint in dark, green glass in light). */
  tone?: "neutral" | "wait";
}

const LABEL = systemText("caption", weights.semibold);
const LINE = LABEL.lineHeight ?? 16;
const HEIGHT = 24;

/**
 * A small tag (the mockups' `.stg`): a round pill, a faint plate and quiet words, or the brand's lime for what waits on
 * a person (never amber: only the brand's colors), each with a directional per-side specular rim. A label wider than
 * its row wraps inside the chip instead of ending in "…", its icon staying on the first line; on one line it is the 24 pill.
 */
export function Chip({ icon, label, leading, trailing, tone = "neutral" }: ChipProps) {
  const { colors, scheme } = useTheme();
  // The label's line as the system's text size draws it (chrome stops growing at CHROME_MAX_SCALE).
  const line = LINE * Math.min(useWindowDimensions().fontScale, CHROME_MAX_SCALE);
  const wait = tone === "wait";
  const ink = wait ? (scheme === "dark" ? "#F59E0B" : "#92400e") : colors.muted;
  const rim = wait
    ? scheme === "dark"
      ? {
          borderTopColor: "rgba(255, 212, 132, 0.45)",
          borderLeftColor: "rgba(217, 119, 6, 0.28)",
          borderRightColor: "rgba(217, 119, 6, 0.2)",
          borderBottomColor: "rgba(217, 119, 6, 0.14)",
        }
      : {
          borderTopColor: "#FFFFFF",
          borderLeftColor: "rgba(255, 255, 255, 0.85)",
          borderRightColor: "rgba(150, 120, 0, 0.24)",
          borderBottomColor: "rgba(107, 81, 0, 0.3)",
        }
    : glassLook(scheme, "plate").rim;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 5,
        minHeight: HEIGHT,
        paddingHorizontal: 11,
        paddingVertical: (HEIGHT - LINE) / 2,
        // A pill, as the redesign's tags; its rim a directional per-side border.
        borderRadius: HEIGHT / 2,
        borderWidth: 1,
        ...rim,
        backgroundColor: wait
          ? scheme === "dark"
            ? "rgba(217, 119, 6, 0.14)"
            : "rgba(217, 119, 6, 0.38)"
          : colors.chip,
        alignSelf: "flex-start",
        maxWidth: "100%",
      }}
    >
      {leading || icon ? (
        <View style={{ height: line, justifyContent: "center" }}>
          {leading ?? (icon ? <Icon name={icon} size={12} color={ink} /> : null)}
        </View>
      ) : null}
      <RNText maxFontSizeMultiplier={CHROME_MAX_SCALE} style={[LABEL, { color: ink, flexShrink: 1 }]}>
        {label}
      </RNText>
      {trailing ? (
        <RNText
          numberOfLines={1}
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
          style={[systemText("caption", weights.regular), { color: ink, flexShrink: 0 }]}
        >
          {trailing}
        </RNText>
      ) : null}
    </View>
  );
}
