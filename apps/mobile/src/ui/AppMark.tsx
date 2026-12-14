import { bodyTones } from "@talos/ui/agent/engine";
import { useId } from "react";
import { Text as RNText, StyleSheet, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

/**
 * An integration app's mark (ADR 0251), as the web's and TALOS's `RoleMark`: the app's color in glass on a
 * person's tile shape (rounded square corner 30% of the side, never a role's circle), its initial in white.
 * Decorative: the app's name is always beside it.
 */
export function AppMark({ color, name, size = 34 }: { color: string; name: string; size?: number }) {
  const clip = `app-${useId().replace(/[^\w-]/g, "")}`;
  const cells = size <= 20 ? 8 : size <= 28 ? 10 : 14;
  const tones = bodyTones(color);
  const initial = [...name.trim()][0]?.toUpperCase() ?? "?";
  const r = cells * 0.3;
  return (
    <View
      style={{ width: size, height: size }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Svg width={size} height={size} viewBox={`0 0 ${cells} ${cells}`}>
        <Defs>
          <LinearGradient id={clip} x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={tones[3] ?? color} />
            <Stop offset="1" stopColor={tones[1] ?? color} />
          </LinearGradient>
        </Defs>
        <Rect width={cells} height={cells} rx={r} ry={r} fill={`url(#${clip})`} />
        <Rect
          x={0.4}
          y={0.4}
          width={cells - 0.8}
          height={cells - 0.8}
          rx={Math.max(0, r - 0.4)}
          ry={Math.max(0, r - 0.4)}
          fill="none"
          stroke="rgba(255,255,255,0.28)"
          strokeWidth={0.8}
        />
      </Svg>
      <View style={[StyleSheet.absoluteFill, styles.center]}>
        <RNText allowFontScaling={false} style={[styles.initial, { fontSize: Math.round(size * 0.44) }]}>
          {initial}
        </RNText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: "center", justifyContent: "center" },
  initial: {
    color: "#ffffff",
    fontWeight: "600",
    textShadowColor: "rgba(0,0,0,0.22)",
    textShadowOffset: { width: 0, height: 1 },
    textShadowRadius: 0,
  },
});
