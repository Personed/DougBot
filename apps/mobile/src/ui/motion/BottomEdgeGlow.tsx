import { LinearGradient } from "expo-linear-gradient";
import { memo, useEffect, useRef, useState } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { useAppActive } from "@/lib/useAppActive";
import { bottomEdgeGlowLook } from "../glass-look";
import { useTheme } from "../theme";
import {
  BOTTOM_GLOW_HALF_MS,
  BOTTOM_GLOW_HALO_H,
  BOTTOM_GLOW_LINE_H,
  BOTTOM_GLOW_LOCATIONS,
  bottomEdgeBeamGeometry,
} from "./header-polish";
import { useStillMotion } from "./still";

export interface BottomEdgeGlowProps {
  /** Fraction of width kept clear on each end so the gradient line stays away from rounded corners (default 0.1). */
  insetFraction?: number;
  /** External pause flag (e.g. when a host navigator loses focus outside a `LivePause` provider). */
  paused?: boolean;
  /** Optional container width; when omitted, measured once via `onLayout`. */
  width?: number;
  /** Increments to trigger a brief optical caustic wave across the bottom bevel (e.g. on send). */
  impulse?: number;
  style?: StyleProp<ViewStyle>;
}

const HORIZONTAL_START = { x: 0, y: 0.5 } as const;
const HORIZONTAL_END = { x: 1, y: 0.5 } as const;
const UPWARD_BOUNCE_H = 4;

/**
 * Thin optical Vidro Lima caustic filament on a surface's bottom edge, slowly travelling left-right (~5 s cycle,
 * ease-in-out), paired with a soft downward halo and a subtle upward bevel reflection onto the glass edge above.
 *
 * Runs purely on the UI thread via Reanimated. Automatically pauses when unfocused (`LivePause` or `paused` prop)
 * or backgrounded (`useAppActive`), and stays static centered under Reduce Motion.
 */
export const BottomEdgeGlow = memo(function BottomEdgeGlow({
  insetFraction = 0.1,
  paused = false,
  width: fixedWidth,
  impulse = 0,
  style,
}: BottomEdgeGlowProps) {
  const { scheme } = useTheme();
  const appActive = useAppActive();
  const still = useStillMotion(paused || !appActive);
  const [measured, setMeasured] = useState(0);
  const width = fixedWidth !== undefined && Number.isFinite(fixedWidth) && fixedWidth > 0 ? fixedWidth : measured;
  const geom = bottomEdgeBeamGeometry(width, insetFraction);
  const look = bottomEdgeGlowLook(scheme);

  const progress = useSharedValue(0.5);
  const pulse = useSharedValue(0);
  const seenImpulse = useRef(impulse);

  useEffect(() => {
    if (still || geom.trackWidth <= 0) {
      cancelAnimation(progress);
      progress.value = 0.5;
      return;
    }
    progress.value = 0;
    progress.value = withRepeat(
      withTiming(1, { duration: BOTTOM_GLOW_HALF_MS, easing: Easing.inOut(Easing.sin) }),
      -1,
      true,
    );
    return () => cancelAnimation(progress);
  }, [still, geom.trackWidth, progress]);

  useEffect(() => {
    if (impulse === seenImpulse.current) return;
    seenImpulse.current = impulse;
    if (still) return;
    cancelAnimation(pulse);
    pulse.value = withSequence(
      withTiming(1, { duration: 110, easing: Easing.out(Easing.cubic) }),
      withTiming(0, { duration: 400, easing: Easing.out(Easing.cubic) }),
    );
    return () => cancelAnimation(pulse);
  }, [impulse, still, pulse]);

  const startX = geom.startX;
  const travel = geom.travel;
  const beamStyle = useAnimatedStyle(() => {
    const x = startX + progress.value * travel;
    return {
      transform: [{ translateX: Number.isFinite(x) ? x : 0 }, { scaleX: 1 + 0.18 * pulse.value }],
    };
  });
  const impulseStyle = useAnimatedStyle(() => ({
    opacity: pulse.value * (scheme === "dark" ? 0.88 : 0.72),
    transform: [{ scaleX: 0.4 + 0.6 * (1 - (1 - pulse.value) * (1 - pulse.value)) }],
  }));

  const coreColors =
    scheme === "dark"
      ? ([
          "rgba(255, 215, 152, 0)",
          "rgba(255, 215, 152, 0.36)",
          "rgba(255, 255, 240, 0.92)",
          "rgba(255, 215, 152, 0.36)",
          "rgba(255, 215, 152, 0)",
        ] as const)
      : ([
          "rgba(217, 119, 6, 0)",
          "rgba(255, 207, 74, 0.38)",
          "rgba(255, 255, 255, 0.90)",
          "rgba(255, 207, 74, 0.38)",
          "rgba(217, 119, 6, 0)",
        ] as const);

  return (
    <View
      pointerEvents="none"
      onLayout={
        fixedWidth === undefined
          ? (e) => {
              const w = e.nativeEvent.layout.width;
              if (Number.isFinite(w) && w > 0 && Math.abs(w - measured) > 0.5) setMeasured(w);
            }
          : undefined
      }
      style={[styles.host, style]}
    >
      {geom.trackWidth > 0 && geom.beamWidth > 0 ? (
        <View style={[styles.track, { left: geom.insetX, width: geom.trackWidth }]}>
          <Animated.View style={[styles.impulse, impulseStyle]}>
            <LinearGradient
              colors={look.line}
              locations={BOTTOM_GLOW_LOCATIONS}
              start={HORIZONTAL_START}
              end={HORIZONTAL_END}
              style={StyleSheet.absoluteFill}
            />
          </Animated.View>
          <Animated.View style={[styles.beam, { width: geom.beamWidth }, beamStyle]}>
            {/* Upward glass bevel bounce subtle caustic reflection. */}
            <LinearGradient
              colors={look.haloNear}
              locations={BOTTOM_GLOW_LOCATIONS}
              start={HORIZONTAL_START}
              end={HORIZONTAL_END}
              style={styles.bevelBounce}
            />
            {/* Faint green halo under the bottom edge (stacked horizontal fades, zero offscreen shadow layers). */}
            <LinearGradient
              colors={look.haloFar}
              locations={BOTTOM_GLOW_LOCATIONS}
              start={HORIZONTAL_START}
              end={HORIZONTAL_END}
              style={styles.haloFar}
            />
            <LinearGradient
              colors={look.haloMid}
              locations={BOTTOM_GLOW_LOCATIONS}
              start={HORIZONTAL_START}
              end={HORIZONTAL_END}
              style={styles.haloMid}
            />
            <LinearGradient
              colors={look.haloNear}
              locations={BOTTOM_GLOW_LOCATIONS}
              start={HORIZONTAL_START}
              end={HORIZONTAL_END}
              style={styles.haloNear}
            />
            {/* Crisp 1.5 pt green gradient line + luminous inner filament along the bottom edge. */}
            <LinearGradient
              colors={look.line}
              locations={BOTTOM_GLOW_LOCATIONS}
              start={HORIZONTAL_START}
              end={HORIZONTAL_END}
              style={styles.line}
            />
            <LinearGradient
              colors={coreColors}
              locations={BOTTOM_GLOW_LOCATIONS}
              start={HORIZONTAL_START}
              end={HORIZONTAL_END}
              style={styles.coreLine}
            />
          </Animated.View>
        </View>
      ) : null}
    </View>
  );
});

const TOTAL_H = BOTTOM_GLOW_LINE_H + BOTTOM_GLOW_HALO_H;

const styles = StyleSheet.create({
  host: { height: TOTAL_H },
  track: { position: "absolute", top: 0, height: TOTAL_H },
  beam: { position: "absolute", top: 0, left: 0, height: TOTAL_H },
  bevelBounce: {
    position: "absolute",
    top: -UPWARD_BOUNCE_H,
    left: 0,
    right: 0,
    height: UPWARD_BOUNCE_H,
    opacity: 0.55,
  },
  impulse: { position: "absolute", top: 0, left: 0, right: 0, height: BOTTOM_GLOW_LINE_H, borderRadius: 1 },
  line: { position: "absolute", top: 0, left: 0, right: 0, height: BOTTOM_GLOW_LINE_H, borderRadius: 1 },
  coreLine: { position: "absolute", top: 0.25, left: "14%", right: "14%", height: 0.9, borderRadius: 1 },
  haloNear: { position: "absolute", top: BOTTOM_GLOW_LINE_H, left: 0, right: 0, height: 2.5 },
  haloMid: { position: "absolute", top: BOTTOM_GLOW_LINE_H, left: 0, right: 0, height: 5.5 },
  haloFar: { position: "absolute", top: BOTTOM_GLOW_LINE_H, left: 0, right: 0, height: BOTTOM_GLOW_HALO_H },
});
