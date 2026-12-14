import { memo, useId, useMemo } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";
import { stageLook } from "./glass-look";
import { stageRadialStops } from "./motion/vidro-lima";
import { useTheme } from "./theme";

/**
 * The stage behind every screen of the redesign (rule 9, docs/adr/doug-0057-redesign-vidro-celular.md): OLED black
 * in dark (#050505), ice in light (#F4F4F5), with full-bleed elliptical radial ambient lights (top-left lime-green
 * behind header/decisions glass and bottom-right cool silver behind the floating tab bar/composer) feathering to
 * exact zero alpha so no rectangular box boundary ever clips across the screen.
 */
export const Stage = memo(function Stage() {
  const { scheme } = useTheme();
  const look = stageLook(scheme);
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9]/g, "");

  const { topLeftStops, bottomRightStops, webBackground } = useMemo(() => {
    const tl = stageRadialStops(look.topLeftGreen.rgba);
    const br = stageRadialStops(look.bottomRightSilver.rgba);
    const tlW = Math.round(look.topLeftGreen.radii[0] * 100);
    const tlH = Math.round(look.topLeftGreen.radii[1] * 100);
    const brW = Math.round(look.bottomRightSilver.radii[0] * 100);
    const brH = Math.round(look.bottomRightSilver.radii[1] * 100);
    const tlCss = tl.map((s) => `${s.css} ${Math.round(s.offset * 100)}%`).join(", ");
    const brCss = br.map((s) => `${s.css} ${Math.round(s.offset * 100)}%`).join(", ");
    return {
      topLeftStops: tl,
      bottomRightStops: br,
      webBackground: `radial-gradient(${tlW}% ${tlH}% at 0% 0%, ${tlCss}), radial-gradient(${brW}% ${brH}% at 100% 100%, ${brCss})`,
    };
  }, [look]);

  if (Platform.OS === "web") {
    return (
      <View
        pointerEvents="none"
        style={[styles.fixed, { backgroundColor: look.base }]}
        accessibilityElementsHidden
        importantForAccessibility="no"
      >
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundImage: webBackground } as object]} />
      </View>
    );
  }

  const tlId = `tl${uid}`;
  const brId = `br${uid}`;

  return (
    <View
      pointerEvents="none"
      style={[styles.fixed, { backgroundColor: look.base }]}
      accessibilityElementsHidden
      importantForAccessibility="no"
    >
      <Svg width="100%" height="100%" style={StyleSheet.absoluteFill} pointerEvents="none">
        <Defs>
          <RadialGradient
            id={tlId}
            cx="0%"
            cy="0%"
            fx="0%"
            fy="0%"
            rx={`${Math.round(look.topLeftGreen.radii[0] * 100)}%`}
            ry={`${Math.round(look.topLeftGreen.radii[1] * 100)}%`}
          >
            {topLeftStops.map((s) => (
              <Stop key={s.offset} offset={s.offset} stopColor={s.hex} stopOpacity={s.opacity} />
            ))}
          </RadialGradient>
          <RadialGradient
            id={brId}
            cx="100%"
            cy="100%"
            fx="100%"
            fy="100%"
            rx={`${Math.round(look.bottomRightSilver.radii[0] * 100)}%`}
            ry={`${Math.round(look.bottomRightSilver.radii[1] * 100)}%`}
          >
            {bottomRightStops.map((s) => (
              <Stop key={s.offset} offset={s.offset} stopColor={s.hex} stopOpacity={s.opacity} />
            ))}
          </RadialGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${tlId})`} />
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#${brId})`} />
      </Svg>
    </View>
  );
});

const styles = StyleSheet.create({
  fixed: { ...StyleSheet.absoluteFill },
});
