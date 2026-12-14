import { Canvas, Circle, Fill, Shader } from "@shopify/react-native-skia";
import type { DougFaceName } from "@talos/ui/motion/doug-face";
import { useEffect, useId, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { Dimensions, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  makeMutable,
  useAnimatedStyle,
  useDerivedValue,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DougFace } from "../motion/DougFace";
import { shockwaveEnvelope, VIDRO_ORB_SHADER, warningShiftRgb } from "../motion/vidro-lima";
import { getVidroEffect } from "../motion/vidro-skia";
import { Text } from "../Text";
import { useReducedMotion, useTheme } from "../theme";
import {
  createStageStore,
  LOGO_BIG,
  LOGO_SIDE,
  logoFrame,
  moodFace,
  STAGE_EASE_OUT,
  STAGE_MOVE_MS,
  STAGE_PRIORITY,
  STAGE_RADIUS,
  type StageRequest,
  stageEdge,
  TITLE_RAISE,
} from "./stage-logic";

const MOVE_SPRING = { damping: 24, stiffness: 210, mass: 0.9 } as const;
const MOVE_FALLBACK = { duration: STAGE_MOVE_MS };
const OUT = Easing.bezier(...STAGE_EASE_OUT);
const FACE_MS = 300;
/** Over the camera his eyes open a little wider as he goes. */
const FRAME_OPEN = 1.2;
/** Looking down at the field being typed in. */
const DOWN_LOOK = 0.8;
/** The status line's distance from the screen's bottom (over the home bar). */
const STATUS_GAP = 32;
/** The logo's corner, the app icon's share (as `DougFace` draws it). */
const LOGO_CORNER = Math.round(LOGO_BIG * 0.28);
/** Aura canvas margin around `LOGO_BIG` for the caustic halo without hard clipping edges. */
const AURA_PAD = 80;
const AURA_SIDE = LOGO_BIG + AURA_PAD * 2;
/** He is drawn at his largest side and scaled down, so a screen that asks for him big gets him sharp. */
const DRAWN = LOGO_SIDE / LOGO_BIG;

const store = createStageStore();
const startHeight = Dimensions.get("window").height;

/**
 * The stage's state, one for the whole app: every screen that asks draws the logo from it, so a screen arriving over
 * another shows the logo in the same place and the change is one movement. It starts as the launch leaves it: the
 * logo in the middle of the screen.
 */
const stage = {
  /** The bottom of the room the logo sits in, from the screen's top (a cover: the whole screen). */
  edge: makeMutable(startHeight + STAGE_RADIUS),
  /** How far the screen asking scrolled: the logo goes up with its page. */
  lift: makeMutable(0),
  face: makeMutable<DougFaceName>("idle"),
  open: makeMutable(1),
  lookY: makeMutable(0),
  /** The logo raised over a cover's title (a share of the screen's height). */
  raise: makeMutable(0),
  /** His largest side in a header room: the launch's tile, or `LOGO_BIG` on a screen that asks for him big. */
  max: makeMutable(LOGO_SIDE),
  /** Transient error rim flash when auth reports wrong credentials. */
  errorPulse: makeMutable(0),
  /** Subtle horizontal damped shake paired with `errorPulse`. */
  shakeX: makeMutable(0),
  /** Event-driven optical transition ripple on auth step/mood change. */
  stepRipple: makeMutable(0),
};

/** The logo scrolls with the page that asked for it (`AuthScaffold`'s scroll). */
export function setStageLift(y: number) {
  "worklet";
  stage.lift.value = y;
}

/**
 * A screen has the logo in the middle of the screen now (the one under the launch): the launch's tile stays where it
 * is and hands over to it instead of lifting away. Not after a restart that found the stage elsewhere.
 */
export function stageCovers(): boolean {
  return store.active()?.request.shape.kind === "cover";
}

/**
 * The room the logo takes at the top of a page, as a style for an empty view before the page's content: as tall as the
 * stage's edge at every frame, so the content rides right under the logo as it moves.
 */
export function useStageSpacer() {
  return useAnimatedStyle(() => ({ height: Math.max(0, stage.edge.value) }));
}

/**
 * Ask the stage for a shape, a mood and a caption while this is mounted and `request` isn't null. The one that wins
 * (`createStageStore`) moves the logo; the others wait their turn (a screen under a pushed one). True while this one
 * is the one shown.
 */
export function useStageRequest(request: StageRequest | null, priority: number = STAGE_PRIORITY.screen): boolean {
  const id = useId();
  const active = useSyncExternalStore(store.subscribe, () => store.active()?.id === id);
  useLayoutEffect(() => {
    if (request) store.set(id, priority, request);
    else store.remove(id);
  });
  useLayoutEffect(() => () => store.remove(id), [id]);
  const { height } = useWindowDimensions();
  const reduced = useReducedMotion();
  const shape = request?.shape;
  const target = shape ? stageEdge(shape, height) : null;
  const mood = request?.mood;
  const titled = shape?.kind === "cover" && Boolean(request?.caption?.title);
  const big = shape?.kind === "header" && shape.big === true;
  const prevKey = useRef<string | null>(null);
  useEffect(() => {
    if (!active || target === null || !mood) return;
    const stepKey = `${shape?.kind ?? ""}:${mood}`;
    if (!reduced && prevKey.current !== null && prevKey.current !== stepKey) {
      stage.stepRipple.value = 0.001;
      stage.stepRipple.value = withTiming(1, { duration: 480, easing: OUT });
    }
    prevKey.current = stepKey;
    stage.edge.value = reduced ? target : withSpring(target, MOVE_SPRING);
    stage.face.value = moodFace(mood);
    const soft = { duration: reduced ? 0 : FACE_MS, easing: OUT };
    stage.open.value = withTiming(mood === "frame" ? FRAME_OPEN : 1, soft);
    stage.lookY.value = withTiming(mood === "down" ? DOWN_LOOK : 0, soft);
    stage.raise.value = reduced ? (titled ? TITLE_RAISE : 0) : withSpring(titled ? TITLE_RAISE : 0, MOVE_SPRING);
    const max = big ? LOGO_BIG : LOGO_SIDE;
    stage.max.value = reduced ? max : withTiming(max, MOVE_FALLBACK);
    if (!reduced && mood === "surprised") {
      stage.errorPulse.value = 1;
      stage.errorPulse.value = withTiming(0, { duration: 480, easing: OUT });
      stage.shakeX.value = withSequence(
        withTiming(-7, { duration: 55 }),
        withTiming(7, { duration: 75 }),
        withTiming(-5, { duration: 70 }),
        withTiming(3, { duration: 65 }),
        withTiming(0, { duration: 80 }),
      );
    } else if (mood !== "surprised") {
      stage.errorPulse.value = 0;
      stage.shakeX.value = 0;
    }
  }, [active, target, mood, reduced, titled, big, shape?.kind]);
  return active;
}

/**
 * The Doug's stage, drawn: his logo (the lime glass tile, the Doug peeking from its corner, his eyes alive) centered in
 * the room the screen leaves it at the top, sized to that room, with a soft lime light, and a cover's caption under
 * it. Nothing else: the screen's own background stays. Every screen that asks draws one (in its own layer, so it works
 * inside overlays too); they all draw the same state. Decoration: out of screen readers' way, captions excepted.
 */
export function StageBlock() {
  const active = useSyncExternalStore(store.subscribe, store.active);
  const request = active?.request ?? null;
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const { scheme } = useTheme();
  const top = insets.top;
  const face = request ? moodFace(request.mood) : "idle";
  const auraEffect = getVidroEffect("vidro-orb", VIDRO_ORB_SHADER);
  const darkFlag = scheme === "dark" ? 1 : 0;

  const auraUniforms = useDerivedValue(() => ({
    uSize: [AURA_SIDE, AURA_SIDE] as [number, number],
    uCenter: [AURA_SIDE / 2, AURA_SIDE / 2] as [number, number],
    uRadius: LOGO_BIG / 2,
    uCornerRatio: 0.28,
    uDark: darkFlag,
    uOpacity: 0.72,
    uHandover: 1,
    uTint: warningShiftRgb(stage.errorPulse.value, darkFlag > 0.5),
  }));

  const rippleR = useDerivedValue(() => {
    const env = shockwaveEnvelope(stage.stepRipple.value);
    const baseR = LOGO_BIG * 0.5;
    return Math.min(AURA_SIDE * 0.48, baseR * (0.95 + 0.34 * (env.scale - 1)));
  });
  const rippleOp = useDerivedValue(() => shockwaveEnvelope(stage.stepRipple.value).opacity * 0.78);
  const rippleW = useDerivedValue(() => shockwaveEnvelope(stage.stepRipple.value).width);
  const rippleColor = moodFace(request?.mood ?? "idle") === "surprised" ? "#FB7185" : "#D97706";
  const logoStyle = useAnimatedStyle(() => {
    const frame = logoFrame(stage.edge.value - stage.lift.value, height, top, stage.max.value);
    return {
      opacity: frame.opacity,
      transform: [
        { translateX: stage.shakeX.value },
        { translateY: frame.center - stage.raise.value * height - LOGO_BIG / 2 },
        { scale: frame.scale * DRAWN },
      ],
    };
  });

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
        <Animated.View style={[styles.logo, { left: (width - LOGO_BIG) / 2 }, logoStyle]}>
          {auraEffect ? (
            <Canvas style={styles.auraCanvas} pointerEvents="none">
              <Fill>
                <Shader source={auraEffect} uniforms={auraUniforms} />
              </Fill>
              <Circle
                cx={AURA_SIDE / 2}
                cy={AURA_SIDE / 2}
                r={rippleR}
                style="stroke"
                strokeWidth={rippleW}
                color={rippleColor}
                opacity={rippleOp}
              />
            </Canvas>
          ) : (
            <View
              style={[
                styles.glowFallback,
                { backgroundColor: scheme === "dark" ? "rgba(217,119,6,0.14)" : "rgba(217,119,6,0.12)" },
              ]}
            />
          )}
          <DougFace
            size={LOGO_BIG}
            art="logo"
            face={face}
            drive={{ face: stage.face, open: stage.open, lookY: stage.lookY }}
            seed={3}
          />
        </Animated.View>
      </View>
      {request ? <StageCaptionView request={request} height={height} reduced={reduced} /> : null}
    </View>
  );
}

/**
 * A cover's words: a title and a line under the logo ("estudio.example", "Conferindo o servidor…"), or one status line
 * at the bottom. They come in a moment after the logo lands and leave at once.
 */
function StageCaptionView({ request, height, reduced }: { request: StageRequest; height: number; reduced: boolean }) {
  const insets = useSafeAreaInsets();
  const caption = request.shape.kind === "cover" ? request.caption : undefined;
  if (!caption) return null;
  const enter = reduced
    ? FadeIn.duration(160)
    : FadeIn.duration(300)
        .delay(caption.title ? 420 : 160)
        .easing(OUT);
  const exit = FadeOut.duration(160);
  const side = { left: insets.left + 24, right: insets.right + 24 };
  if (caption.title)
    return (
      <Animated.View
        key={`title-${caption.title}-${caption.text}`}
        entering={enter}
        exiting={exit}
        style={[styles.caption, side, { top: height * (0.5 - TITLE_RAISE) + LOGO_SIDE / 2 + 24 }]}
        accessibilityLiveRegion="polite"
      >
        <Text variant="display" accessibilityRole="header" style={styles.center}>
          {caption.title}
        </Text>
        <Text variant="subhead" tone="muted" style={styles.center}>
          {caption.text}
        </Text>
      </Animated.View>
    );
  return (
    <Animated.View
      key={`status-${caption.text}`}
      entering={enter}
      exiting={exit}
      style={[styles.caption, side, { bottom: insets.bottom + STATUS_GAP }]}
      accessibilityRole="progressbar"
      accessibilityLabel={caption.text}
      accessibilityLiveRegion="polite"
    >
      <Text variant="footnote" tone="muted" numberOfLines={2} style={styles.center}>
        {caption.text}
      </Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  logo: { position: "absolute", top: 0, width: LOGO_BIG, height: LOGO_BIG },
  auraCanvas: {
    position: "absolute",
    left: -AURA_PAD,
    top: -AURA_PAD,
    width: AURA_SIDE,
    height: AURA_SIDE,
  },
  glowFallback: {
    position: "absolute",
    left: -14,
    top: -14,
    right: -14,
    bottom: -14,
    borderRadius: LOGO_CORNER + 14,
    borderCurve: "continuous",
  },
  caption: { position: "absolute", alignItems: "center", gap: 8 },
  center: { textAlign: "center" },
});
