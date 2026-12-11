import { Canvas, Fill, Shader } from "@shopify/react-native-skia";
import { SEND_POP_MS, sendPop } from "@talos/ui/motion/micro";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import { CALM } from "../calm";
import { useTheme } from "../theme";
import { SEND_SHOCKWAVE_SHADER, shockwaveEnvelope } from "./vidro-lima";
import { getVidroEffect } from "./vidro-skia";

/** Hold duration so primary and turbo double-harmonic shockwaves complete cleanly before unmount. */
const POP_HOLD_MS = Math.max(SEND_POP_MS, 540);
const SHOCKWAVE_BLEED = 70;

/**
 * After a send the button stays a moment where it is, so its pop is seen (docs/adr/doug-0060-animations.md), then
 * gives way as before. `count` changes on every send (the button pops when it does); `popping` keeps it shown.
 */
export function useSendPop(): { count: number; popping: boolean; pop: () => void } {
  const [count, setCount] = useState(0);
  const [popping, setPopping] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return {
    count,
    popping,
    pop: () => {
      setCount((n) => n + 1);
      // Still (`CALM`): the button gives way at once, nothing to be seen.
      if (CALM) return;
      setPopping(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setPopping(false), POP_HOLD_MS);
    },
  };
}

/**
 * The send button's pop around its content: scales 1 -> 1.12 -> 1 in place while mounting an unconstrained Skia
 * shockwave canvas (zero idle GPU cost at rest) emitting a luminous Vidro Lima caustic swell and crisp expanding
 * optical ring — plus a staggered second harmonic turbo ring when `turbo` increments from Hold-to-Send-Now.
 */
export function SendPop({
  count,
  turbo = 0,
  size,
  radius,
  reduced,
  children,
}: {
  count: number;
  turbo?: number;
  size: number;
  radius: number;
  reduced: boolean;
  children: ReactNode;
}) {
  const { scheme } = useTheme();
  const dark = scheme === "dark";
  const darkFlag = dark ? 1 : 0;
  const shockEffect = getVidroEffect("send-shockwave", SEND_SHOCKWAVE_SHADER);
  const t = useSharedValue<number>(SEND_POP_MS);
  const wave1 = useSharedValue(1);
  const wave2 = useSharedValue(1);
  const seen = useRef(count);
  const seenTurbo = useRef(turbo);
  const [active, setActive] = useState(false);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const armWave = useCallback((ms: number) => {
    setActive(true);
    if (idleTimer.current) clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(() => {
      idleTimer.current = null;
      setActive(false);
    }, ms);
  }, []);

  useEffect(() => {
    if (count === seen.current) return;
    seen.current = count;
    t.value = 0;
    t.value = withTiming(SEND_POP_MS, { duration: SEND_POP_MS, easing: Easing.linear });
    if (!reduced) {
      armWave(440);
      wave1.value = 0.001;
      wave1.value = withTiming(1, { duration: 400, easing: Easing.out(Easing.cubic) });
    }
  }, [count, reduced, t, wave1, armWave]);

  useEffect(() => {
    if (turbo === seenTurbo.current) return;
    seenTurbo.current = turbo;
    if (reduced) return;
    armWave(535);
    t.value = 0;
    t.value = withTiming(SEND_POP_MS, { duration: SEND_POP_MS, easing: Easing.linear });
    wave1.value = 0.001;
    wave1.value = withTiming(1, { duration: 400, easing: Easing.out(Easing.cubic) });
    wave2.value = 0;
    wave2.value = withDelay(75, withTiming(1, { duration: 440, easing: Easing.out(Easing.cubic) }));
  }, [turbo, reduced, t, wave1, wave2, armWave]);

  useEffect(
    () => () => {
      if (idleTimer.current) clearTimeout(idleTimer.current);
      cancelAnimation(t);
      cancelAnimation(wave1);
      cancelAnimation(wave2);
    },
    [t, wave1, wave2],
  );

  const darkSv = useSharedValue(darkFlag);
  useEffect(() => {
    darkSv.value = darkFlag;
  }, [darkFlag, darkSv]);

  const canvasSide = size + SHOCKWAVE_BLEED * 2;
  const waveUniforms = useDerivedValue(() => ({
    uSize: [canvasSide, canvasSide] as [number, number],
    uCenter: [canvasSide * 0.5, canvasSide * 0.5] as [number, number],
    uBtnR: size * 0.5,
    uWave1: wave1.value,
    uWave2: wave2.value,
    uSwell: sendPop(t.value, reduced).glow,
    uDark: darkSv.value,
  }));

  const pop = useAnimatedStyle(() => ({ transform: [{ scale: sendPop(t.value, reduced).scale }] }));
  const wave1Style = useAnimatedStyle(() => {
    const env = shockwaveEnvelope(wave1.value);
    return {
      opacity: reduced ? 0 : env.opacity * (dark ? 0.78 : 0.68),
      transform: [{ scale: 0.92 + 0.52 * (env.scale - 1) }],
    };
  });
  const wave2Style = useAnimatedStyle(() => {
    const env = shockwaveEnvelope(wave2.value);
    return {
      opacity: reduced ? 0 : env.opacity * (dark ? 0.56 : 0.48),
      transform: [{ scale: 0.92 + 0.68 * (env.scale - 1) }],
    };
  });

  const ringColor = dark ? "#F59E0B" : "#B45309";

  return (
    <View style={{ width: size, height: size }}>
      {!reduced ? (
        shockEffect ? (
          <Canvas
            pointerEvents="none"
            style={[
              styles.bleed,
              {
                left: -SHOCKWAVE_BLEED,
                top: -SHOCKWAVE_BLEED,
                width: canvasSide,
                height: canvasSide,
                opacity: active ? 1 : 0,
              },
            ]}
          >
            <Fill>
              <Shader source={shockEffect} uniforms={waveUniforms} />
            </Fill>
          </Canvas>
        ) : active ? (
          <>
            <Animated.View
              pointerEvents="none"
              style={[
                styles.ring,
                { width: size, height: size, borderRadius: radius, borderColor: ringColor },
                wave1Style,
              ]}
            />
            <Animated.View
              pointerEvents="none"
              style={[
                styles.ring,
                { width: size, height: size, borderRadius: radius, borderColor: "#D97706" },
                wave2Style,
              ]}
            />
          </>
        ) : null
      ) : null}
      <Animated.View style={pop}>{children}</Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  bleed: { position: "absolute" },
  ring: {
    position: "absolute",
    top: 0,
    left: 0,
    borderWidth: 1.75,
  },
});
