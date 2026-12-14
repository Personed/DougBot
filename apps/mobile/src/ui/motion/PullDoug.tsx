import {
  Canvas,
  type CanvasRef,
  Circle,
  Fill,
  Group,
  LinearGradient,
  Mask,
  Path,
  RadialGradient,
  Rect,
  Shader,
  type SkImage,
  Skia,
  Image as SkiaImage,
  usePathValue,
  vec,
} from "@shopify/react-native-skia";
import type { DougFaceName } from "@talos/ui/motion/doug-face";
import {
  HOP_MS,
  holdsOpen,
  PULL_DONE_MS,
  PULL_FADE,
  PULL_HEAD,
  type PullPhase,
  pullHeadTop,
  pullPhase,
  pullPose,
} from "@talos/ui/motion/pull";
import { cloneElement, type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { PixelRatio, Platform, type RefreshControlProps, StyleSheet, useWindowDimensions } from "react-native";
import {
  Easing,
  type SharedValue,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { useReducedMotion, useTheme } from "../theme";
import { DougEyes, useDougEyes } from "./DougFace";
import { eyeInk, headArt } from "./doug-art";
import { clamp01W, PULL_DROP_SHADER } from "./vidro-lima";
import { getVidroEffect } from "./vidro-skia";

/** Where he is drawn: iOS, where a pull opens a gap over the list. Android's list doesn't move: its wheel stays. */
export const PULL_WITH_DOUG = Platform.OS === "ios";

/** The lime the system's wheel takes where it stays (Android), on the stage's dark glass. */
const WHEEL = { dark: { tint: "#F59E0B", disc: "#1A1C1A" }, light: { tint: "#92400e", disc: "#FFFFFF" } };

/**
 * A screen's refresh control with the Doug in it: on iOS the wheel goes clear (he stands in for it) and the list stays
 * open for his smile once the reload ends; on Android the system's wheel stays, in the brand's lime. Returns the
 * control to give the scroll view and what `PullDoug` needs.
 */
export function useDougRefresh(control: ReactElement<RefreshControlProps> | undefined) {
  const { scheme } = useTheme();
  const refreshing = control?.props.refreshing ?? false;
  const [doneAt, setDoneAt] = useState<number | null>(null);
  const was = useRef(refreshing);
  useEffect(() => {
    if (was.current && !refreshing && PULL_WITH_DOUG) {
      setDoneAt(Date.now());
      const t = setTimeout(() => setDoneAt(null), PULL_DONE_MS);
      was.current = refreshing;
      return () => clearTimeout(t);
    }
    if (refreshing) setDoneAt(null);
    was.current = refreshing;
  }, [refreshing]);
  const doneAgo = doneAt === null ? null : Date.now() - doneAt;
  const held = holdsOpen(refreshing, doneAgo, PULL_WITH_DOUG);
  const wheel = WHEEL[scheme === "dark" ? "dark" : "light"];
  const refreshControl = control
    ? cloneElement(control, {
        refreshing: held,
        ...(PULL_WITH_DOUG
          ? { tintColor: "transparent" }
          : { colors: [wheel.tint], progressBackgroundColor: wheel.disc, tintColor: wheel.tint }),
      })
    : undefined;
  return { refreshControl, refreshing, done: doneAt !== null };
}

/** His head without eyes, drawn once per look and density from the identity's SVG (as the Live Activity's faces). */
const heads = new Map<string, SkImage | null>();
function headImage(dark: boolean, px: number): SkImage | null {
  const key = `${dark ? "d" : "l"}${px}`;
  if (heads.has(key)) return heads.get(key) ?? null;
  let image: SkImage | null = null;
  try {
    const svg = Skia.SVG.MakeFromString(headArt(dark).replace(/^<svg /, `<svg width="${px}" height="${px}" `));
    const surface = Skia.Surface.Make(px, px);
    if (svg && surface) {
      surface.getCanvas().drawSvg(svg, px, px);
      surface.flush();
      image = surface.makeImageSnapshot();
    }
  } catch {
    image = null;
  }
  heads.set(key, image);
  return image;
}

/** The canvas' height under the top bar: the deepest pull he follows, and his room. */
const CANVAS_H = 172;
const EDGE_MAX = 160;
const PULL_ARM = 72;

/** Builds an elastic Vidro Lima liquid droplet & surface-tension neck anchoring Doug to the top edge while pulled. */
function buildMeniscusDropPath(
  b: {
    moveTo: (x: number, y: number) => void;
    cubicTo: (x1: number, y1: number, x2: number, y2: number, x: number, y: number) => void;
    close: () => void;
  },
  cx: number,
  headTopY: number,
  headSize: number,
  edgeY: number,
  snapMix: number,
) {
  "worklet";
  if (edgeY <= 4) return;
  const r = headSize * 0.58;
  const cy = headTopY + headSize * 0.5;
  const topY = Math.max(0, cy - r - edgeY * 0.35 * (1 - snapMix));
  const neckHalf = r * (0.62 - 0.34 * clamp01W(snapMix));
  const spread = r * (1.06 + 0.14 * (1 - clamp01W(snapMix)));

  b.moveTo(cx - neckHalf, topY);
  b.cubicTo(cx - neckHalf * 0.45, cy - r * 0.65, cx - spread, cy - r * 0.45, cx - r, cy);
  b.cubicTo(cx - r, cy + r * 0.58, cx - r * 0.55, cy + r * 1.04, cx, cy + r * 1.04);
  b.cubicTo(cx + r * 0.55, cy + r * 1.04, cx + r, cy + r * 0.58, cx + r, cy);
  b.cubicTo(cx + spread, cy - r * 0.45, cx + neckHalf * 0.45, cy - r * 0.65, cx + neckHalf, topY);
  b.close();
}
/** The fade's stops: a smoothstep from all of him to nothing at the list's edge (`pullFadeAlpha`). */
const FADE_STOPS = [0, 0.25, 0.5, 0.75, 1];
const FADE_COLORS = FADE_STOPS.map((k) => {
  const a = 1 - k * k * (3 - 2 * k);
  return `rgba(255, 255, 255, ${a.toFixed(3)})`;
});

export interface PullDougProps {
  y: SharedValue<number>;
  top: number;
  refreshing: boolean;
  done: boolean;
}

/**
 * The Doug in the gap a pull opens over a list (docs/adr/doug-0060-animations.md). He rides on the list's top edge and
 * comes out from behind it through a soft fade (never a hard cut: an alpha mask, all of him above the band, nothing at
 * the edge), only as far as the gap has room, so he never goes up under the top bar (`pullHeadTop`). His eyes open
 * wider and look up as the pull goes; past the threshold he is surprised and hops when the refresh catches; reloading
 * he looks left and right, bobbing; done, he smiles and sinks back behind the edge. One Skia canvas, every value from
 * the scroll's offset on the UI thread. Reduced motion: he fades in and out, still.
 *
 * `y` is the list's scroll offset (negative while pulled); `top` the gap's top on screen (under the fixed header).
 *
 * Two components: this one decides whether there is anything to draw (iOS, and his head rendered), and only then mounts
 * the canvas below. The canvas is some two dozen hooks (derived values, Skia path values, a frame callback for the
 * reload's clock); nothing that decides "not here" should pay for them on every tab root that pulls.
 */
export function PullDoug(props: PullDougProps) {
  const dark = useTheme().scheme === "dark";
  const image = useMemo(
    () => (PULL_WITH_DOUG ? headImage(dark, Math.round(PULL_HEAD * PixelRatio.get())) : null),
    [dark],
  );
  return PULL_WITH_DOUG && image ? <PullDougCanvas {...props} image={image} dark={dark} /> : null;
}

function PullDougCanvas({ y, top, refreshing, done, image, dark }: PullDougProps & { image: SkImage; dark: boolean }) {
  const reduced = useReducedMotion();
  const { width } = useWindowDimensions();
  const on = useSharedValue(refreshing);
  const finished = useSharedValue(done);
  const clock = useSharedValue(0);
  const hopY = useSharedValue(0);
  const catchPulse = useSharedValue(0);
  useEffect(() => {
    on.value = refreshing;
    clock.value = 0;
    // The pull caught: a little hop (the light tap is the refresh's own, `usePullRefresh`).
    if (refreshing && !reduced) {
      hopY.value = withSequence(
        withTiming(-7, { duration: HOP_MS / 2, easing: Easing.out(Easing.quad) }),
        withTiming(0, { duration: HOP_MS / 2, easing: Easing.in(Easing.quad) }),
      );
      catchPulse.value = 0.001;
      catchPulse.value = withTiming(1, { duration: 420, easing: Easing.out(Easing.cubic) });
    } else if (!refreshing) {
      catchPulse.value = 0;
    }
  }, [refreshing, reduced, on, clock, hopY, catchPulse]);
  useEffect(() => {
    finished.value = done;
    if (done) clock.value = 0;
  }, [done, finished, clock]);
  // The clock runs only while it reloads or smiles: a pull alone needs nothing but the offset.
  useFrameCallback(
    (frame) => {
      clock.value += frame.timeSincePreviousFrame ?? 16;
    },
    PULL_WITH_DOUG && (refreshing || done) && !reduced,
  );

  // Every number the canvas reads is a finite one: a `NaN` scroll offset (a bounce at an inset before the layout
  // settles) would otherwise reach a Skia transform and a path, which threw on the UI thread and closed the app
  // (the crash of build 57). `pull.ts` guards what it is given; this keeps the shared values themselves clean.
  const depth = useDerivedValue(() => (y.value < 0 ? -y.value : 0));
  const edge = useDerivedValue(() => Math.min(depth.value, EDGE_MAX));
  const phase = useDerivedValue<PullPhase>(() =>
    on.value ? "refreshing" : finished.value ? "done" : pullPhase(depth.value, false, null),
  );
  const pose = useDerivedValue(() => pullPose(phase.value, depth.value, clock.value, reduced));
  const face = useDerivedValue<DougFaceName>(() => pose.value.face);
  const lookX = useDerivedValue(() => pose.value.lookX);
  const lookY = useDerivedValue(() => pose.value.lookY);
  const open = useDerivedValue(() => pose.value.open);
  const eyes = useDougEyes({
    art: "head",
    size: PULL_HEAD,
    face: "idle",
    alive: false,
    seed: 1,
    drive: { face, lookX, lookY, open },
  });

  const x = width / 2 - PULL_HEAD / 2;
  const cx = width / 2;
  const headTopY = useDerivedValue(() => pullHeadTop(edge.value, pose.value.rise) + pose.value.bob + hopY.value);
  const place = useDerivedValue(() => [{ translateX: x }, { translateY: headTopY.value }]);
  const opacity = useDerivedValue(() => (pose.value.opacity < 0 ? 0 : pose.value.opacity > 1 ? 1 : pose.value.opacity));
  const fadeFrom = useDerivedValue(() => vec(0, edge.value - PULL_FADE));
  const fadeTo = useDerivedValue(() => vec(0, edge.value));
  // A pull that hasn't opened a gap (the list at rest, or the tab not pulling) draws nothing: the eyes' values stay,
  // but no path is built for them and the group draws nothing, which on iOS is where a pull spends most of its time.
  const shown = useDerivedValue(() => (edge.value > 0 || on.value || finished.value ? 1 : 0));

  const dropPath = usePathValue((b) => {
    "worklet";
    if (reduced || shown.value <= 0) return;
    const snapMix = on.value || finished.value ? 1 : clamp01W(depth.value / PULL_ARM);
    buildMeniscusDropPath(b, cx, headTopY.value, PULL_HEAD, edge.value, snapMix);
  });
  const dropCenter = useDerivedValue(() => vec(cx - 6, headTopY.value + PULL_HEAD * 0.42));
  const dropOpacity = useDerivedValue(() => {
    if (reduced || shown.value <= 0) return 0;
    return opacity.value * clamp01W(edge.value / 18) * (finished.value ? 0.55 : 0.92);
  });
  const catchRingR = useDerivedValue(() => PULL_HEAD * (0.62 + 0.72 * catchPulse.value));
  const catchRingY = useDerivedValue(() => headTopY.value + PULL_HEAD * 0.5);
  const catchRingOpacity = useDerivedValue(() => {
    const p = catchPulse.value;
    if (reduced || p <= 0.005 || p >= 0.995) return 0;
    return (1 - p) * 0.65;
  });

  const canvasRef = useRef<CanvasRef>(null);
  const winW = useSharedValue(width);
  const darkSv = useSharedValue(dark ? 1 : 0);
  useEffect(() => {
    winW.value = width;
    darkSv.value = dark ? 1 : 0;
    let raf1 = 0;
    let raf2 = 0;
    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        canvasRef.current?.redraw();
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, [width, dark, winW, darkSv]);

  const pullDropEffect = getVidroEffect("pull-drop", PULL_DROP_SHADER);
  const dropColors = dark
    ? ["rgba(255, 215, 152, 0.34)", "rgba(217, 119, 6, 0.24)", "rgba(217, 119, 6, 0)"]
    : ["rgba(255, 196, 88, 0.42)", "rgba(190, 160, 0, 0.22)", "rgba(190, 160, 0, 0)"];
  const dropUniforms = useDerivedValue(() => ({
    uSize: [Math.max(1, winW.value), CANVAS_H] as [number, number],
    uHeadCenter: [winW.value * 0.5, headTopY.value + PULL_HEAD * 0.5] as [number, number],
    uHeadR: PULL_HEAD * 0.5,
    uEdgeY: edge.value,
    uSnapMix: on.value || finished.value ? 1 : clamp01W(depth.value / PULL_ARM),
    uPulse: catchPulse.value,
    uAlpha: opacity.value,
    uDark: darkSv.value,
  }));

  return (
    <Canvas ref={canvasRef} pointerEvents="none" style={[styles.canvas, { top, width }]}>
      <Mask
        mode="alpha"
        mask={
          <Rect x={0} y={0} width={width} height={CANVAS_H}>
            <LinearGradient start={fadeFrom} end={fadeTo} colors={FADE_COLORS} positions={FADE_STOPS} />
          </Rect>
        }
      >
        <Group opacity={shown}>
          {pullDropEffect && !reduced ? (
            <Fill>
              <Shader source={pullDropEffect} uniforms={dropUniforms} />
            </Fill>
          ) : (
            <>
              <Path path={dropPath} opacity={dropOpacity}>
                <RadialGradient c={dropCenter} r={PULL_HEAD * 0.85} colors={dropColors} positions={[0, 0.55, 1]} />
              </Path>
              <Circle
                cx={cx}
                cy={catchRingY}
                r={catchRingR}
                style="stroke"
                strokeWidth={1.6}
                color={dark ? "#F59E0B" : "#B45309"}
                opacity={catchRingOpacity}
              />
            </>
          )}
        </Group>
        <Group transform={place} opacity={opacity}>
          <SkiaImage image={image} x={0} y={0} width={PULL_HEAD} height={PULL_HEAD} fit="fill" />
          <Group opacity={shown}>
            <DougEyes eyes={eyes} ink={eyeInk("head", dark)} />
          </Group>
        </Group>
      </Mask>
    </Canvas>
  );
}

const styles = StyleSheet.create({
  canvas: { position: "absolute", left: 0, height: CANVAS_H },
});
