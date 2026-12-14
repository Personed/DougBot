import {
  Canvas,
  Circle,
  Fill,
  Group,
  LinearGradient,
  Path,
  RadialGradient,
  rect,
  rrect,
  Shader,
  usePathValue,
  vec,
} from "@shopify/react-native-skia";
import { type ReactNode, useEffect, useMemo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, {
  type SharedValue,
  useAnimatedStyle,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
} from "react-native-reanimated";
import { haptics } from "@/ui";
import { VOICE_METABALL_SHADER } from "@/ui/motion/vidro-lima";
import { getVidroEffect } from "@/ui/motion/vidro-skia";
import { useReducedMotion, useTheme } from "@/ui/theme";
import { barHeight, easeLevel, type OrbLook, WAVE_BARS, WAVE_MAX } from "./voice-look";

function parseGlowRgb(rgbStr: string): [number, number, number] {
  const parts = rgbStr.split(",").map((p) => Number.parseFloat(p.trim()));
  const p0 = parts[0];
  const p1 = parts[1];
  const p2 = parts[2];
  const r = p0 !== undefined && Number.isFinite(p0) ? Math.min(255, Math.max(0, p0)) / 255 : 0.612;
  const g = p1 !== undefined && Number.isFinite(p1) ? Math.min(255, Math.max(0, p1)) / 255 : 0.98;
  const b = p2 !== undefined && Number.isFinite(p2) ? Math.min(255, Math.max(0, p2)) / 255 : 0.02;
  return [r, g, b];
}

/**
 * The voice's clock on the UI thread: the time and the level made smooth, both advanced every frame by Reanimated with
 * no React render (the call reads the level four times a second). With reduced motion the time stands still and the
 * level jumps to its value.
 */
export function useVoiceClock(level: number) {
  const reduced = useReducedMotion();
  const target = useSharedValue(level);
  const lv = useSharedValue(level);
  const t = useSharedValue(0);
  useEffect(() => {
    target.value = level;
    if (reduced) lv.value = level;
  }, [level, reduced, target, lv]);
  useFrameCallback((frame) => {
    const dt = frame.timeSincePreviousFrame ?? 16;
    t.value += dt;
    lv.value = easeLevel(lv.value, target.value, dt);
  }, !reduced);
  return { lv, t, reduced };
}

/** 0 → 1 → 0 over one breath of `ms` (a soft cosine). */
function useBreath(t: SharedValue<number>, ms: number) {
  return useDerivedValue(() => 0.5 - 0.5 * Math.cos((2 * Math.PI * t.value) / ms));
}

/**
 * The live voice's orb, drawn as a rendered object (Skia), never boxes, as the redesign's `.orbbig`: a glow from the
 * sphere's middle that fades to nothing inside its own canvas (so no edge ever shows), a thin ring of the state's color
 * around it, a glass sphere lit from the top left with a hairline rim, the agent's face inside on its own shadow, all
 * breathing with the state and swelling with the voice. The glow is one gradient circle; the sphere moves as one view.
 */
export function VoiceOrb({
  size,
  orb,
  look,
  lv,
  t,
  face,
}: {
  /** The canvas' side: the glow's reach. */
  size: number;
  /** The sphere's diameter. */
  orb: number;
  look: OrbLook;
  lv: SharedValue<number>;
  t: SharedValue<number>;
  face: ReactNode;
}) {
  const { scheme } = useTheme();
  const dark = scheme === "dark";
  const reduced = useReducedMotion();
  const breath = useBreath(t, look.breathMs);
  const [a0, a1] = look.glowAlpha;
  const glowOpacity = useDerivedValue(() => {
    const k = Math.min(1, Math.max(breath.value * 0.55, lv.value * 1.6));
    return (a0 + (a1 - a0) * k) / a1;
  });
  const swell = useAnimatedStyle(() => ({
    transform: [{ scale: 1 + look.swell * Math.min(1, lv.value * 1.4) + 0.012 * breath.value }],
  }));
  const metaballEffect = getVidroEffect("voice-metaball", VOICE_METABALL_SHADER);
  const glowRgb = useMemo(() => parseGlowRgb(look.glow), [look.glow]);
  const activeFlag = look.react > 0 ? (look.swell >= 0.08 ? 1 : 0.85) : look.glowAlpha[1] > 0.1 ? 0.45 : 0;
  const darkFlag = dark ? 1 : 0;
  const metaballUniforms = useDerivedValue(() => ({
    uSize: [size, size] as [number, number],
    uOrbR: orb / 2,
    uTime: t.value / 1000,
    uLevel: lv.value,
    uBreath: breath.value,
    uDark: darkFlag,
    uGlowRgb: glowRgb,
    uActive: activeFlag,
  }));
  const c = size / 2;
  const box = orb + 8;
  const r = orb / 2;
  const m = box / 2;
  // The glow's stops from the sphere's size (the mock's: full in the middle, a third of it just past the sphere's edge,
  // nothing at 1.7 of its radius), held inside the canvas.
  const reach = (k: number) => Math.min(0.99, (r * k) / c);
  return (
    <View style={{ width: size, height: size }} pointerEvents="none">
      <Canvas style={StyleSheet.absoluteFill}>
        {metaballEffect && !reduced ? (
          <Fill>
            <Shader source={metaballEffect} uniforms={metaballUniforms} />
          </Fill>
        ) : (
          <Group opacity={glowOpacity}>
            <Circle cx={c} cy={c} r={c - 1}>
              <RadialGradient
                c={vec(c, c)}
                r={c - 1}
                colors={[
                  `rgba(${look.glow}, ${a1})`,
                  `rgba(${look.glow}, ${a1 * 0.29})`,
                  `rgba(${look.glow}, 0)`,
                  `rgba(${look.glow}, 0)`,
                ]}
                positions={[0, reach(1.1), reach(1.72), 1]}
              />
            </Circle>
          </Group>
        )}
        {/* The ring a little out from the sphere (`.orbbig:after`), in the state's color, faint. */}
        <Circle cx={c} cy={c} r={r + 16} style="stroke" strokeWidth={1} color={`${look.ring}2E`} />
      </Canvas>
      <Animated.View style={[styles.sphere, { width: box, height: box, left: c - m, top: c - m }, swell]}>
        <Canvas style={StyleSheet.absoluteFill}>
          {/* The glass body, lit from the top left (35%, 30%) and translucent in both themes so metaballs shine through. */}
          <Circle cx={m} cy={m} r={r}>
            <RadialGradient
              c={vec(m - r * 0.3, m - r * 0.4)}
              r={r * 1.91}
              colors={
                dark
                  ? ["rgba(255, 255, 255, 0.20)", "rgba(255, 255, 255, 0.02)"]
                  : ["rgba(255, 255, 255, 0.56)", "rgba(232, 244, 224, 0.18)"]
              }
              positions={[0, 0.6]}
            />
          </Circle>
          {/* Focused top-left wet specular sheen matching Vidro Lima glass spheres. */}
          <Circle cx={m - r * 0.28} cy={m - r * 0.32} r={r * 0.46}>
            <RadialGradient
              c={vec(m - r * 0.32, m - r * 0.36)}
              r={r * 0.46}
              colors={[dark ? "rgba(255, 255, 255, 0.30)" : "rgba(255, 255, 255, 0.65)", "rgba(255, 255, 255, 0)"]}
              positions={[0, 1]}
            />
          </Circle>
        </Canvas>
        <View style={[styles.faceShadow, { boxShadow: dark ? FACE_SHADOW_DARK : FACE_SHADOW_LIGHT }]}>
          <View style={styles.face}>{face}</View>
        </View>
        <Canvas style={StyleSheet.absoluteFill}>
          {/* The rim: a hairline all round, brighter along the top where the light falls. */}
          <Circle cx={m} cy={m} r={r - 0.5} style="stroke" strokeWidth={1}>
            <LinearGradient
              start={vec(m, m - r)}
              end={vec(m, m + r)}
              colors={
                dark
                  ? ["rgba(255, 255, 255, 0.32)", "rgba(255, 255, 255, 0.1)", "rgba(255, 255, 255, 0.08)"]
                  : ["rgba(255, 255, 255, 1)", "rgba(13, 14, 12, 0.08)", "rgba(13, 14, 12, 0.1)"]
              }
              positions={[0, 0.3, 1]}
            />
          </Circle>
        </Canvas>
      </Animated.View>
    </View>
  );
}

/**
 * The waveform: rounded bars drawn every frame on the UI thread from the voice's smooth level (`barHeight`), tallest in
 * the middle, each swaying on its own phase while there is voice; still and low when there is none.
 */
export function VoiceWave({ look, lv, t }: { look: OrbLook; lv: SharedValue<number>; t: SharedValue<number> }) {
  const bar = 5;
  const gap = 4;
  const width = WAVE_BARS * (bar + gap) - gap;
  const height = WAVE_MAX + 4;
  const { floor, react } = look;
  const path = usePathValue((b) => {
    "worklet";
    for (let i = 0; i < WAVE_BARS; i++) {
      const h = barHeight(i, WAVE_BARS, lv.value, t.value, floor, react);
      b.addRRect(rrect(rect(i * (bar + gap), (height - h) / 2, bar, h), bar / 2, bar / 2));
    }
  });
  return (
    <Canvas style={{ width, height }} accessibilityElementsHidden importantForAccessibility="no">
      <Path path={path}>
        <LinearGradient start={vec(0, 0)} end={vec(0, height)} colors={[look.wave[0], look.wave[1]]} />
      </Path>
    </Canvas>
  );
}

/**
 * A round glass button drawn whole (Skia: the fill, a full gradient rim, nothing clipped at any edge), with its icon on
 * top. `chrome`: the silver end button; `on`: a held state (the microphone off) in brighter glass.
 */
export function GlassDisc({
  size,
  chrome = false,
  on = false,
  label,
  selected,
  onPress,
  children,
}: {
  size: number;
  chrome?: boolean;
  on?: boolean;
  label: string;
  selected?: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  const { scheme } = useTheme();
  const dark = scheme === "dark";
  const m = size / 2;
  const r = m - 1.5;
  // The end button: chrome on the dark stage, the light theme's white glass on the light one (the mock's `.end`).
  const fill = chrome
    ? dark
      ? ["#FAFAFA", "#D4D4D8", "#A1A1AA"]
      : ["#FFFFFF", "#E3E7EB", "#D4D4D8"]
    : on
      ? dark
        ? ["rgba(255, 255, 255, 0.3)", "rgba(255, 255, 255, 0.14)", "rgba(255, 255, 255, 0.2)"]
        : ["rgba(255, 255, 255, 1)", "rgba(255, 255, 255, 0.8)", "rgba(238, 241, 244, 0.95)"]
      : dark
        ? ["rgba(255, 255, 255, 0.14)", "rgba(255, 255, 255, 0.04)", "rgba(255, 255, 255, 0.08)"]
        : ["rgba(255, 255, 255, 0.92)", "rgba(255, 255, 255, 0.55)", "rgba(240, 242, 244, 0.75)"];
  const rim = chrome
    ? dark
      ? ["#FFFFFF", "#B9C0C7", "#7E858C"]
      : ["#FFFFFF", "rgba(13, 14, 12, 0.1)", "rgba(13, 14, 12, 0.18)"]
    : dark
      ? ["rgba(255, 255, 255, 0.7)", "rgba(255, 255, 255, 0.1)", "rgba(255, 255, 255, 0.35)"]
      : ["#FFFFFF", "rgba(13, 14, 12, 0.1)", "rgba(13, 14, 12, 0.18)"];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      {...(selected !== undefined ? { accessibilityState: { selected } } : {})}
      onPress={() => {
        haptics.light();
        onPress();
      }}
      style={({ pressed }) => [{ width: size, height: size }, pressed ? styles.pressed : null]}
    >
      <Canvas style={StyleSheet.absoluteFill} pointerEvents="none">
        <Circle cx={m} cy={m} r={r}>
          <LinearGradient start={vec(m * 0.4, 0)} end={vec(m * 1.6, size)} colors={fill} positions={[0, 0.55, 1]} />
        </Circle>
        <Circle cx={m} cy={m} r={r} style="stroke" strokeWidth={1.25}>
          <LinearGradient start={vec(0, 0)} end={vec(size, size)} colors={rim} positions={[0, 0.55, 1]} />
        </Circle>
      </Canvas>
      <View style={styles.discIcon} pointerEvents="none">
        {children}
      </View>
    </Pressable>
  );
}

/** The face's own shadow in the sphere (`.orbbig img`): it floats on the glass. */
const FACE_SHADOW_DARK = "0px 20px 40px -14px rgba(0, 0, 0, 0.9)";
const FACE_SHADOW_LIGHT = "0px 20px 40px -14px rgba(13, 14, 12, 0.35)";

const styles = StyleSheet.create({
  sphere: { position: "absolute", alignItems: "center", justifyContent: "center" },
  faceShadow: { borderRadius: 34 },
  face: { borderRadius: 34, overflow: "hidden" },
  discIcon: {
    position: "absolute",
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  pressed: { opacity: 0.8, transform: [{ scale: 0.96 }] },
});
