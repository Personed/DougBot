import { SHIMMER_MS, SHIMMER_PAUSE_MS } from "@talos/ui/motion/micro";
import { LinearGradient } from "expo-linear-gradient";
import { createContext, type ReactNode, useContext, useEffect } from "react";
import { type DimensionValue, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { useLivePaused } from "@/agent/live";
import { useReducedMotion, useTheme } from "../theme";

/** The sweep's position across the screen (0 → 1), shared by every bone of one list so the sheen crosses them as one. */
const Sweep = createContext<SharedValue<number> | null>(null);

/** The band's width. */
const BAND = 140;

/**
 * The brand's silver sheen over a loading list (docs/adr/doug-0060-animations.md): one sweep for the whole list, every
 * bone showing the part of the band over it (transform only, on the UI thread). Off screen or with reduced motion the
 * bones stay still.
 */
export function SheenProvider({ children }: { children: ReactNode }) {
  const parent = useContext(Sweep);
  const reduced = useReducedMotion();
  const paused = useLivePaused();
  const sweep = useSharedValue(-1);
  useEffect(() => {
    if (parent || reduced || paused) {
      cancelAnimation(sweep);
      sweep.value = -1;
      return;
    }
    sweep.value = 0;
    sweep.value = withRepeat(
      withDelay(SHIMMER_PAUSE_MS, withTiming(1, { duration: SHIMMER_MS, easing: Easing.inOut(Easing.quad) })),
      -1,
    );
    return () => cancelAnimation(sweep);
  }, [parent, reduced, paused, sweep]);
  if (parent) return <>{children}</>;
  return <Sweep.Provider value={sweep}>{children}</Sweep.Provider>;
}

/** The bones' silver: a quiet fill, and the band's light over it. */
export function sheenColors(dark: boolean) {
  return dark
    ? { bone: "rgba(214, 220, 226, 0.08)", light: "rgba(226, 232, 238, 0.16)" }
    : { bone: "rgba(30, 34, 40, 0.07)", light: "rgba(255, 255, 255, 0.75)" };
}

/** A bone: its silver fill and the sheen crossing it. `x` is where it starts on the screen (the band lines up). */
export function Bone({
  width,
  height,
  radius,
  x,
}: {
  width: DimensionValue;
  height: number;
  radius: number;
  x: number;
}) {
  const { scheme } = useTheme();
  const sweep = useContext(Sweep);
  const screen = useWindowDimensions().width;
  const c = sheenColors(scheme === "dark");
  const band = useAnimatedStyle(() => {
    const at = sweep ? sweep.value : -1;
    return { transform: [{ translateX: -BAND + at * (screen + BAND * 2) - x }], opacity: at < 0 ? 0 : 1 };
  });
  return (
    <View style={[styles.bone, { width, height, borderRadius: radius, backgroundColor: c.bone }]}>
      {sweep ? (
        <Animated.View style={[styles.band, band]} pointerEvents="none">
          <LinearGradient
            colors={["transparent", c.light, "transparent"]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bone: { overflow: "hidden" },
  band: { position: "absolute", top: 0, bottom: 0, left: 0, width: BAND },
});
