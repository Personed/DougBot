import { Canvas, Group, Path, Skia, usePathValue } from "@shopify/react-native-skia";
import { type DougArt, type DougFaceName, eyeShape, eyeStroke, faceSwap } from "@talos/ui/motion/doug-face";
import { memo, useEffect, useId, useMemo } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { SvgXml } from "react-native-svg";
import { useLivePaused } from "@/agent/live";
import { scopeSvgIds } from "../DougLogo";
import { useReducedMotion, useTheme } from "../theme";
import { type DougSurface, eyeInk, eyeSteps, headArt, logoFigure, logoGround, resolveDougDark } from "./doug-art";
import { useAppInFront, useLightMotion } from "./light";

export type { DougSurface };

/**
 * What a caller moves on the UI thread, on top of the face (pull to refresh, the launch): each optional, each read
 * every frame without a render.
 */
export interface DougDrive {
  face?: SharedValue<DougFaceName>;
  /** −1 left … 1 right, −1 up … 1 down. */
  lookX?: SharedValue<number>;
  lookY?: SharedValue<number>;
  /** How wide the eyes are (1 at rest). */
  open?: SharedValue<number>;
  /** 0 open … 1 shut. */
  blink?: SharedValue<number>;
  /** His head inside the picture, as a share of its side (+ down): the logo's peek. */
  head?: SharedValue<number>;
  /** His head's opacity (the launch's reduced-motion fade in). */
  headOpacity?: SharedValue<number>;
}

export interface DougFaceProps {
  size: number;
  /** The official logo (the green tile, the Doug peeking from its corner) or his head alone. */
  art?: DougArt;
  /** The face he makes (changes behind a quick blink). */
  face?: DougFaceName;
  /**
   * Alive on his own: he blinks now and then, a thinking face drifts its eyes, a sleeping one breathes. Off for a
   * still picture. Reduced motion keeps him still whatever this says.
   */
  alive?: boolean;
  drive?: DougDrive;
  /** The logo's corner (default the app icon's share, as `DougLogo`). */
  radius?: number;
  /** A seed so two faces on one screen don't blink together. */
  seed?: number;
  /** Surface contrast behind `art="head"`: `"auto"` follows app theme; `"light"` forces glossy black head + white eyes; `"dark"` forces green glass head. */
  surface?: DougSurface;
  style?: StyleProp<ViewStyle>;
}

/** A face change: the eyes close, the shape swaps, they open. */
const SWAP_MS = 180;
const BLINK_HALF = 70;

/** Whether an eye's six points and its width are all numbers (a worklet: it runs where the path is built). */
function allFinite(s: { x0: number; y0: number; cx: number; cy: number; x1: number; y1: number; width: number }) {
  "worklet";
  return (
    Number.isFinite(s.x0) &&
    Number.isFinite(s.y0) &&
    Number.isFinite(s.cx) &&
    Number.isFinite(s.cy) &&
    Number.isFinite(s.x1) &&
    Number.isFinite(s.y1) &&
    Number.isFinite(s.width)
  );
}

/**
 * His eyes, alive (docs/adr/doug-0060-animations.md): the face asked for (a prop, or a caller's shared value) changed
 * behind a squash, his own blinks when `alive`, the thinking drift, the sleeping breath, and what a caller drives.
 * Everything a Skia canvas needs to draw them (`DougEyes`), as UI-thread values.
 */
export function useDougEyes({
  art,
  size,
  face,
  alive,
  drive,
  seed,
}: {
  art: DougArt;
  size: number;
  face: DougFaceName;
  alive: boolean;
  drive?: DougDrive;
  seed: number;
}) {
  const reduced = useReducedMotion();
  // The face: the one asked for (a prop, or a caller's shared value), changed behind a squash.
  const asked = useSharedValue<DougFaceName>(face);
  useEffect(() => {
    asked.value = face;
  }, [face, asked]);
  const shown = useSharedValue<DougFaceName>(face);
  const next = useSharedValue<DougFaceName>(face);
  const swap = useSharedValue(1);
  const driveFace = drive?.face;
  useAnimatedReaction(
    () => (driveFace ? driveFace.value : asked.value),
    (target) => {
      if (target === next.value) return;
      if (reduced) {
        shown.value = target;
        next.value = target;
        swap.value = 1;
        return;
      }
      shown.value = swap.value >= 0.5 ? next.value : shown.value;
      next.value = target;
      swap.value = 0;
      swap.value = withTiming(1, { duration: SWAP_MS });
    },
  );

  // Alive: blinks every few seconds (his own pace from the seed), the thinking drift, the sleeping breath.
  const autoBlink = useSharedValue(0);
  const autoLookX = useSharedValue(0);
  const breath = useSharedValue(0);
  const moving = alive && !reduced;
  // His blinks are light motion (docs/adr/doug-0147-mobile-stability-first.md, addendum 2026-12-07): they run while
  // the app otherwise keeps still, a few redrawn frames every few seconds, and stop the moment the app isn't active.
  // The thinking drift and the sleeping breath redraw every frame, so they stay with `moving`.
  const light = useLightMotion();
  const inFront = useAppInFront();
  const blinking = alive && light && inFront;
  // A timer for when (seconds apart, on the JS thread, nothing per frame), the blink itself on the UI thread: a face
  // at rest costs nothing between blinks. Paused with the screen it is on (`LivePause`).
  const paused = useLivePaused();
  useEffect(() => {
    if (!blinking || paused || face === "sleeping" || face === "happy") {
      autoBlink.value = 0;
      return;
    }
    let n = seed;
    let timer: ReturnType<typeof setTimeout>;
    const half = { duration: BLINK_HALF, reduceMotion: ReduceMotion.Never };
    const blink = () => withSequence(withTiming(1, half), withTiming(0, half));
    const plan = () => {
      n += 1;
      const wait = 2600 + ((n * 7919 + seed * 104729) % 2800);
      timer = setTimeout(() => {
        // Now and then twice in a row, as a person does.
        autoBlink.value = n % 4 === 0 ? withSequence(blink(), withDelay(90, blink(), ReduceMotion.Never)) : blink();
        plan();
      }, wait);
    };
    plan();
    return () => clearTimeout(timer);
  }, [blinking, paused, face, seed, autoBlink]);
  useEffect(() => {
    cancelAnimation(autoLookX);
    cancelAnimation(breath);
    autoLookX.value = 0;
    breath.value = 0;
    if (!moving || paused) return;
    const soft = Easing.inOut(Easing.sin);
    if (face === "thinking") {
      autoLookX.value = withSequence(
        withTiming(-0.35, { duration: 600, easing: soft }),
        withRepeat(withTiming(0.35, { duration: 1200, easing: soft }), -1, true),
      );
    }
    if (face === "sleeping") breath.value = withRepeat(withTiming(1, { duration: 1600, easing: soft }), -1, true);
    return () => {
      cancelAnimation(autoLookX);
      cancelAnimation(breath);
    };
  }, [moving, paused, face, autoLookX, breath]);

  const dLookX = drive?.lookX;
  const dLookY = drive?.lookY;
  const dOpen = drive?.open;
  const dBlink = drive?.blink;
  const dHead = drive?.head;
  const thinkingY = face === "thinking" ? -0.5 : 0;

  /**
   * One eye's curve, from what a caller drives. Every input is read as a number: a `NaN` in a caller's shared value (a
   * scroll offset that didn't settle) became a `NaN` point in the Skia path built below, which threw on the UI thread
   * (the crash of build 57, `docs/adr/0104-error-reports.md`).
   */
  const stroke = (i: 0 | 1) => {
    "worklet";
    const finite = (v: number | undefined, fallback: number) => (v === undefined || !Number.isFinite(v) ? fallback : v);
    const swapping = faceSwap(swap.value);
    const drawn = swapping.swapped ? next.value : shown.value;
    return eyeStroke(eyeShape(drawn, i), {
      lookX: finite(dLookX?.value, 0) + finite(autoLookX.value, 0),
      lookY: finite(dLookY?.value, 0) + thinkingY,
      open: finite(dOpen?.value, 1),
      blink: Math.max(finite(autoBlink.value, 0), swap.value < 1 ? swapping.blink : 0, finite(dBlink?.value, 0)),
    });
  };
  const left = useDerivedValue(() => stroke(0));
  const right = useDerivedValue(() => stroke(1));
  // Only points that are numbers reach the path builder: Skia's `moveTo`/`quadTo` with a `NaN` threw on the UI thread.
  const leftPath = usePathValue((p) => {
    "worklet";
    const s = left.value;
    if (!allFinite(s)) return;
    p.moveTo(s.x0, s.y0);
    p.quadTo(s.cx, s.cy, s.x1, s.y1);
  });
  const rightPath = usePathValue((p) => {
    "worklet";
    const s = right.value;
    if (!allFinite(s)) return;
    p.moveTo(s.x0, s.y0);
    p.quadTo(s.cx, s.cy, s.x1, s.y1);
  });
  const leftWidth = useDerivedValue(() => (Number.isFinite(left.value.width) ? left.value.width : 0));
  const rightWidth = useDerivedValue(() => (Number.isFinite(right.value.width) ? right.value.width : 0));
  const leftSquash = useDerivedValue(() => [
    { translateY: left.value.my },
    { scaleY: left.value.squash },
    { translateY: -left.value.my },
  ]);
  const rightSquash = useDerivedValue(() => [
    { translateY: right.value.my },
    { scaleY: right.value.squash },
    { translateY: -right.value.my },
  ]);

  // From the canvas to the drawer's coordinates, once per size.
  const matrix = useMemo(() => {
    const s = eyeSteps(art, size);
    return Skia.Matrix()
      .scale(s.scale, s.scale)
      .translate(s.tx, s.ty)
      .rotate(s.radians)
      .scale(s.k, s.k)
      .translate(-60, -60)
      .translate(s.solta.tx, s.solta.ty)
      .scale(s.solta.scale, s.solta.scale);
  }, [art, size]);

  return { leftPath, rightPath, leftWidth, rightWidth, leftSquash, rightSquash, matrix, breath, dHead };
}

/** The two eyes in a Skia canvas, as `useDougEyes` drives them, in `ink`. */
export function DougEyes({ eyes, ink }: { eyes: ReturnType<typeof useDougEyes>; ink: string }) {
  return (
    <Group matrix={eyes.matrix}>
      <Group transform={eyes.leftSquash}>
        <Path path={eyes.leftPath} style="stroke" strokeWidth={eyes.leftWidth} strokeCap="round" color={ink} />
      </Group>
      <Group transform={eyes.rightSquash}>
        <Path path={eyes.rightPath} style="stroke" strokeWidth={eyes.rightWidth} strokeCap="round" color={ink} />
      </Group>
    </Group>
  );
}

/**
 * The Doug's face that moves (docs/adr/doug-0060-animations.md): the identity's own drawing, still, with his eyes drawn
 * over it by Skia from `@talos/ui/motion/doug-face`, every change on the UI thread (Reanimated drives Skia's values
 * directly: no render, no JS loop). Idle he blinks now and then; the faces are idle, looking left or right, happy,
 * thinking, sleeping, surprised and a wink. One component for the launch, empty states and his avatar (pull to refresh
 * draws his head and these eyes in its own masked canvas, `PullDoug`). Hidden from screen readers (the place around it
 * says what it means).
 */
export const DougFace = memo(function DougFace({
  size,
  art = "logo",
  face = "idle",
  alive = true,
  drive,
  radius,
  seed = 1,
  surface = "auto",
  style,
}: DougFaceProps) {
  const { scheme } = useTheme();
  const dark = resolveDougDark(scheme, surface);
  const logo = art === "logo";
  // Each drawing's inner ids made its own: on the web every inline SVG shares one id space, and a screen kept under
  // another (the stack) would lend its gradients and clips to this one, painting nothing (`scopeSvgIds`).
  const scope = useId().replace(/[^a-zA-Z0-9]/g, "");
  const figure = useMemo(() => scopeSvgIds(logo ? logoFigure() : headArt(dark), `${scope}f`), [logo, dark, scope]);
  const ground = useMemo(() => (logo ? scopeSvgIds(logoGround(), `${scope}g`) : null), [logo, scope]);
  const ink = eyeInk(art, dark);
  const eyes = useDougEyes({ art, size, face, alive, seed, ...(drive ? { drive } : {}) });
  const { breath, dHead } = eyes;
  const dHeadOpacity = drive?.headOpacity;
  const headStyle = useAnimatedStyle(() => ({
    opacity: dHeadOpacity ? dHeadOpacity.value : 1,
    transform: [{ translateY: size * ((dHead ? dHead.value : 0) + 0.012 * breath.value) }],
  }));

  return (
    <View
      style={[
        { width: size, height: size },
        logo ? { borderRadius: radius ?? Math.round(size * 0.28), overflow: "hidden" } : null,
        style,
      ]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
    >
      {ground ? <SvgXml xml={ground} width={size} height={size} style={StyleSheet.absoluteFill} /> : null}
      <Animated.View style={[StyleSheet.absoluteFill, headStyle]}>
        <View style={StyleSheet.absoluteFill} shouldRasterizeIOS renderToHardwareTextureAndroid>
          <SvgXml xml={figure} width={size} height={size} />
        </View>
        <Canvas style={StyleSheet.absoluteFill}>
          <DougEyes eyes={eyes} ink={ink} />
        </Canvas>
      </Animated.View>
    </View>
  );
});
