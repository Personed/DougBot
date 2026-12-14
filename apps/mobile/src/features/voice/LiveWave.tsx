import { memo, type ReactNode, useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { useTheme } from "@/ui";
import { useStillMotion } from "@/ui/motion/still";
import { BAR_FLOOR, BAR_GAP, BAR_W, LIVE_BARS } from "./player-rules";

/** The lime that is ours: the brand's in dark, its deep green in light (4.5:1 on the ice). */
export const playedLime = (scheme: "dark" | "light") => (scheme === "dark" ? "#D97706" : "#B45309");

/**
 * The microphone's level as it records (docs/adr/doug-0057-redesign-vidro-celular.md, the recording strip): rounded
 * lime bars, the newest at the right, older ones moving left. The recorder writes each reading into `levels` (about 25
 * a second, `METER_MS`); every bar reads its own slot on the UI thread, so the wave moves without a render.
 */
export const LiveWave = memo(function LiveWave({
  levels,
  height = 26,
}: {
  levels: SharedValue<number[]>;
  height?: number;
}) {
  const { scheme } = useTheme();
  const color = playedLime(scheme);
  return (
    <View style={[styles.wave, { height }]} accessibilityElementsHidden importantForAccessibility="no">
      {Array.from({ length: LIVE_BARS }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed row of bars, by place
        <LiveBar key={i} slot={LIVE_BARS - 1 - i} levels={levels} height={height} color={color} />
      ))}
    </View>
  );
});

/** One bar: the reading `slot` places before the newest (0 is the newest). */
function LiveBar({
  slot,
  levels,
  height,
  color,
}: {
  slot: number;
  levels: SharedValue<number[]>;
  height: number;
  color: string;
}) {
  const style = useAnimatedStyle(() => {
    const all = levels.value;
    const level = all[all.length - 1 - slot];
    const shown = level === undefined ? BAR_FLOOR * 0.6 : level;
    return {
      height: Math.max(BAR_W, shown * height),
      opacity: level === undefined ? 0.35 : 0.72 + 0.28 * Math.min(1, shown * 1.15),
    };
  });
  return <Animated.View style={[styles.bar, { backgroundColor: color }, style]} />;
}

/** The small red dot of a recording with a subtle outer breathing halo (still with reduced motion and off screen). */
export function RecordingDot() {
  const { colors } = useTheme();
  const still = useStillMotion();
  const beat = useSharedValue(1);
  useEffect(() => {
    if (still) {
      cancelAnimation(beat);
      beat.value = 1;
      return;
    }
    beat.value = withRepeat(withSequence(withTiming(0.35, { duration: 600 }), withTiming(1, { duration: 600 })), -1);
    return () => cancelAnimation(beat);
  }, [beat, still]);
  const style = useAnimatedStyle(() => ({
    opacity: beat.value,
    transform: [{ scale: 0.92 + 0.14 * beat.value }],
  }));
  const haloStyle = useAnimatedStyle(() => ({
    opacity: still ? 0 : (1 - beat.value) * 0.55,
    transform: [{ scale: 1.3 + (1 - beat.value) * 0.95 }],
  }));
  return (
    <View style={styles.dotWrap} pointerEvents="none">
      <Animated.View style={[styles.dotHalo, { backgroundColor: colors.danger }, haloStyle]} />
      <Animated.View style={[styles.dot, { backgroundColor: colors.danger }, style]} />
    </View>
  );
}

/** "‹ Slide to cancel", fading and moving with the finger as it slides left (`dx`, at most `-reach`). */
export function SlideHint({ dx, reach, children }: { dx: SharedValue<number>; reach: number; children: ReactNode }) {
  const style = useAnimatedStyle(() => ({
    opacity: 1 - Math.min(1, -dx.value / reach),
    transform: [{ translateX: Math.max(dx.value * 0.5, -reach / 2) }],
  }));
  return <Animated.View style={[styles.hint, style]}>{children}</Animated.View>;
}

const styles = StyleSheet.create({
  // The newest bar at the right edge; what doesn't fit goes off the left, as the wave moves on.
  wave: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: BAR_GAP,
    overflow: "hidden",
  },
  bar: { width: BAR_W, borderRadius: BAR_W / 2 },
  dotWrap: { width: 12, height: 12, alignItems: "center", justifyContent: "center" },
  dotHalo: { position: "absolute", width: 8, height: 8, borderRadius: 4 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  // Whole, never under the held mic, which grows about 9 into the strip (a quarter of 40, and 4 in from the edge): the
  // wave gives way instead.
  hint: { flexDirection: "row", alignItems: "center", gap: 4, marginLeft: 4, marginRight: 12, flexShrink: 0 },
});
