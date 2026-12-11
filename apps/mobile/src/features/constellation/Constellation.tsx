import {
  BackdropFilter,
  Canvas,
  Circle,
  Group,
  Path,
  RuntimeShader,
  Skia,
  usePathValue,
} from "@shopify/react-native-skia";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type LayoutChangeEvent,
  Pressable,
  Text as RNText,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  Easing,
  useAnimatedStyle,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useLivePaused } from "@/agent/live";
import { DB_FONTES } from "@/brand/tokens";
import { haptics, Icon } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { glassInk } from "@/ui/glass-look";
import { CONSTELLATION_LENS_FILTER_SHADER, shockwaveEnvelope } from "@/ui/motion/vidro-lima";
import { getVidroEffect } from "@/ui/motion/vidro-skia";
import { useReducedMotion, useTheme } from "@/ui/theme";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { Face } from "../shared/Face";
import {
  fitStars,
  LABEL_WIDTH,
  labelLeft,
  namedStars,
  nodeRadius,
  type Point,
  placeStars,
  type Star,
  type StarLink,
  type StarMap,
  skyInk,
  worldSide,
} from "./logic";

const MIN_ZOOM = 0.6;
const MAX_ZOOM = 1.8;
const FOCUS = { duration: 420, easing: Easing.out(Easing.cubic) };
const EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);
const LENS_SPRING = { damping: 20, stiffness: 210, mass: 0.9 } as const;
/** A sky that assembled once doesn't again in this run of the app: the moment is the first look, not every visit. */
const assembled = new Set<string>();

/** Evaluates a quad-eased comet progress [0..1] along flat `[ax, ay, bx, by, ...]` link segments on UI thread. */
function appendCometSegments(
  b: {
    moveTo: (x: number, y: number) => void;
    lineTo: (x: number, y: number) => void;
    addCircle: (x: number, y: number, r: number) => void;
  },
  coords: readonly number[],
  clockSec: number,
  heads: boolean,
  isBurst: boolean,
  burstProg: number,
) {
  "worklet";
  const count = Math.floor(coords.length / 4);
  if (count <= 0) return;
  for (let i = 0; i < count; i++) {
    const ax = coords[i * 4] ?? 0;
    const ay = coords[i * 4 + 1] ?? 0;
    const bx = coords[i * 4 + 2] ?? 0;
    const by = coords[i * 4 + 3] ?? 0;
    let rawT = 0;
    if (isBurst) {
      rawT = burstProg;
    } else {
      const cycle = 2.2;
      const offset = (i % 3) * (cycle / 3);
      const local = (((clockSec + offset) % cycle) + cycle) % cycle;
      if (local > 1.5) continue;
      rawT = local / 1.5;
    }
    if (rawT <= 0.005 || rawT >= 0.995) continue;
    const t = rawT < 0.5 ? 2 * rawT * rawT : 1 - 2 * (1 - rawT) * (1 - rawT);
    const tailT = Math.max(0, t - 0.24);
    const hx = ax + (bx - ax) * t;
    const hy = ay + (by - ay) * t;
    if (heads) {
      const r = isBurst ? 3.2 * (1 - 0.35 * t) : 2.8;
      b.addCircle(hx, hy, r);
    } else {
      const tx = ax + (bx - ax) * tailT;
      const ty = ay + (by - ay) * tailT;
      b.moveTo(tx, ty);
      b.lineTo(hx, hy);
    }
  }
}

/** One path of straight lines between stars (drawn as a stroke, smooth at any size). */
function linesPath(links: StarLink[], at: Map<string, Point>) {
  const path = Skia.PathBuilder.Make();
  for (const l of links) {
    const a = at.get(l.from);
    const b = at.get(l.to);
    if (!a || !b) continue;
    path.moveTo(a.x, a.y);
    path.lineTo(b.x, b.y);
  }
  return path.build();
}

/** One path of round dots, for the stars drawn in one color. */
function dotsPath(stars: Star[], at: Map<string, Point>) {
  const path = Skia.PathBuilder.Make();
  for (const s of stars) {
    const p = at.get(s.id);
    const r = nodeRadius(s);
    if (p && r > 0) path.addCircle(p.x, p.y, r);
  }
  return path.build();
}

/** Packs undirected or directed links `[ax, ay, bx, by, ...]` as plain numbers for UI-thread comet rendering. */
function packLinks(links: StarLink[], at: Map<string, Point>, originId?: string): number[] {
  const out: number[] = [];
  for (const l of links) {
    const reverse = originId !== undefined && l.to === originId && l.from !== originId;
    const a = at.get(reverse ? l.to : l.from);
    const b = at.get(reverse ? l.from : l.to);
    if (!a || !b) continue;
    out.push(a.x, a.y, b.x, b.y);
  }
  return out;
}

/** One star's tap, an agent's face, and its name when it has one (kept whole inside a still window). */
function StarSpot({
  star,
  at,
  named,
  selected,
  windowWidth,
  onPress,
}: {
  star: Star;
  at: Point;
  named: boolean;
  selected: boolean;
  /** A still window's width: the name stays inside it. Zero while exploring (the world is bigger). */
  windowWidth: number;
  onPress: ((id: string) => void) | undefined;
}) {
  const { scheme } = useTheme();
  const ink = skyInk(scheme);
  const agent = star.kind === "agent";
  const body = agent ? 34 : 0;
  const left = labelLeft(at.x, windowWidth) - (at.x - SPOT / 2);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={star.title}
      accessibilityState={{ selected }}
      disabled={!onPress}
      onPress={() => onPress?.(star.id)}
      style={[styles.spot, { left: at.x - SPOT / 2, top: at.y - SPOT / 2 }]}
    >
      {agent ? <Face who={{ type: "agent", id: star.id }} size={body} /> : null}
      {named || selected ? (
        <View style={[styles.name, { left, top: SPOT / 2 + (agent ? body / 2 + 4 : 10) }]} pointerEvents="none">
          <RNText
            numberOfLines={2}
            maxFontSizeMultiplier={CHROME_MAX_SCALE}
            style={[
              styles.nameText,
              { backgroundColor: ink.label, color: ink.labelInk },
              (agent || selected) && styles.nameStrong,
            ]}
          >
            {star.title}
          </RNText>
        </View>
      ) : null}
    </Pressable>
  );
}

export interface ConstellationProps {
  map: StarMap;
  selected: string | null;
  height: number;
  /** Tapping a star; without it the sky is only to look at (no drag, no zoom). */
  onSelect?: (id: string) => void;
  /**
   * Drag and pinch to explore (default, with `onSelect`). False: every star framed and still, taps only, so a sky
   * inside a scrolling page never takes the page's scroll.
   */
  explore?: boolean;
  /**
   * The first time this key's sky is seen in a run of the app, the stars fade in and the lines draw outward from the
   * selected star. Off with reduced motion.
   */
  assemble?: string;
}

/**
 * The sky in the redesign's language (docs/adr/doug-0057-redesign-vidro-celular.md): soft lines and round dots in the
 * brand's colors on the glass, the agents as their faces (the Doug as the logo), the tapped star ringed in lime, and
 * only a few names (`namedStars`), the rest shown when tapped. To explore, a world bigger than the window, dragged and
 * pinched; still, every star framed in the window with its names kept whole. Lines and dots are one Skia drawing made
 * once per map and selection; the moves are on the UI thread; faces, names and taps are views on top, so a screen
 * reader reaches every star.
 */
export function Constellation({ map, selected, height, onSelect, explore = true, assemble }: ConstellationProps) {
  const { scheme } = useTheme();
  const ink = skyInk(scheme);
  const reduced = useReducedMotion();
  const paused = useLivePaused();
  const still = !(onSelect && explore);
  const [width, setWidth] = useState(0);
  const placedStars = useMemo(() => placeStars(map), [map]);
  const at = useMemo(
    () => (still && width ? fitStars(placedStars, width, height) : placedStars),
    [still, placedStars, width, height],
  );
  const side = worldSide(map.stars.length);
  const worldW = still ? width : side;
  const worldH = still ? height : side;
  const named = useMemo(() => namedStars(map, at, selected), [map, at, selected]);
  const recent = useMemo(() => map.links.filter((l) => l.recent), [map]);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const zoom = useSharedValue(1);
  const placed = useRef(false);
  const play = useRef(assemble !== undefined && !assembled.has(assemble) && !reduced).current;
  const lit = useSharedValue(play ? 0 : 1);
  const drawn = useSharedValue(play ? 0 : 1);
  const hotDrawn = useSharedValue(1);
  const chosenOnce = useRef(false);
  const lensX = useSharedValue(0);
  const lensY = useSharedValue(0);
  const targetLensX = useSharedValue(0);
  const targetLensY = useSharedValue(0);
  const lensR = useSharedValue(0);
  const lensOn = useSharedValue(0);
  const tapRipple = useSharedValue(0);
  const rippleX = useSharedValue(0);
  const rippleY = useSharedValue(0);
  const burstProg = useSharedValue(0);
  const cometClock = useSharedValue(0);
  const lensPlaced = useRef(false);
  const lensEffect = getVidroEffect("constellation-lens", CONSTELLATION_LENS_FILTER_SHADER);
  const darkFlag = scheme === "dark" ? 1 : 0;

  const onLayout = (e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width);

  useEffect(() => {
    if (!width) return;
    if (still) {
      zoom.value = 1;
      x.value = 0;
      y.value = 0;
      return;
    }
    const p = (selected ? at.get(selected) : undefined) ?? { x: side / 2, y: side / 2 };
    const toX = width / 2 - p.x * zoom.value;
    const toY = height / 2 - p.y * zoom.value;
    x.value = placed.current ? withTiming(toX, FOCUS) : toX;
    y.value = placed.current ? withTiming(toY, FOCUS) : toY;
    placed.current = true;
  }, [selected, at, width, height, side, x, y, zoom, still]);

  useEffect(() => {
    if (!play || !width || assemble === undefined) return;
    assembled.add(assemble);
    lit.value = withTiming(1, { duration: 420, easing: EASE_OUT });
    drawn.value = withDelay(180, withTiming(1, { duration: 900, easing: EASE_OUT }));
  }, [play, width, assemble, lit, drawn]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `selected` is the trigger: a new selection draws its links again
  useEffect(() => {
    if (!chosenOnce.current || reduced) {
      chosenOnce.current = true;
      hotDrawn.value = 1;
      return;
    }
    hotDrawn.value = 0;
    hotDrawn.value = withTiming(1, { duration: 260, easing: EASE_OUT });
  }, [selected, reduced, hotDrawn]);

  const choose = onSelect
    ? (id: string) => {
        if (id !== selected) haptics.light();
        onSelect(id);
      }
    : undefined;

  const art = useMemo(() => {
    const touches = (l: StarLink) => l.from === selected || l.to === selected;
    const near = new Set(map.links.filter(touches).flatMap((l) => [l.from, l.to]));
    const dots = map.stars.filter((s) => s.kind !== "agent");
    const chosen = map.stars.find((s) => s.id === selected);
    const spot = chosen ? at.get(chosen.id) : undefined;
    return {
      dim: linesPath(
        map.links.filter((l) => !touches(l)),
        at,
      ),
      hot: linesPath(map.links.filter(touches), at),
      quiet: dotsPath(
        dots.filter((s) => !near.has(s.id)),
        at,
      ),
      bright: dotsPath(
        dots.filter((s) => near.has(s.id)),
        at,
      ),
      ring:
        spot && chosen ? { ...spot, r: chosen.kind === "agent" ? 46 : Math.max(32, nodeRadius(chosen) + 26) } : null,
      recentCoords: packLinks(recent.slice(0, 6), at),
      burstCoords: packLinks(map.links.filter(touches).slice(0, 8), at, selected ?? undefined),
    };
  }, [map, at, selected, recent]);

  useEffect(() => {
    const ring = art.ring;
    if (!ring) {
      lensOn.value = 0;
      return;
    }
    lensOn.value = 1;
    targetLensX.value = ring.x;
    targetLensY.value = ring.y;
    rippleX.value = ring.x;
    rippleY.value = ring.y;
    if (!lensPlaced.current || reduced) {
      lensX.value = ring.x;
      lensY.value = ring.y;
      lensR.value = ring.r;
      lensPlaced.current = true;
      return;
    }
    lensX.value = withSpring(ring.x, LENS_SPRING);
    lensY.value = withSpring(ring.y, LENS_SPRING);
    lensR.value = withSpring(ring.r, LENS_SPRING);
    tapRipple.value = 0.001;
    tapRipple.value = withTiming(1, { duration: 480, easing: EASE_OUT });
    burstProg.value = 0.001;
    burstProg.value = withTiming(1, { duration: 680, easing: Easing.out(Easing.quad) });
  }, [
    art.ring,
    reduced,
    lensX,
    lensY,
    targetLensX,
    targetLensY,
    lensR,
    lensOn,
    tapRipple,
    rippleX,
    rippleY,
    burstProg,
  ]);

  const animateComets = !reduced && !paused && art.recentCoords.length > 0 && !(still && !width);
  useFrameCallback((frame) => {
    cometClock.value += (frame.timeSincePreviousFrame ?? 16) / 1000;
  }, animateComets);

  const recentCoords = art.recentCoords;
  const burstCoords = art.burstCoords;
  const cometTailsPath = usePathValue((b) => {
    "worklet";
    if (reduced) return;
    if (recentCoords.length > 0) appendCometSegments(b, recentCoords, cometClock.value, false, false, 0);
    if (burstCoords.length > 0 && burstProg.value > 0.005 && burstProg.value < 0.995) {
      appendCometSegments(b, burstCoords, cometClock.value, false, true, burstProg.value);
    }
  });
  const cometHeadsPath = usePathValue((b) => {
    "worklet";
    if (reduced) return;
    if (recentCoords.length > 0) appendCometSegments(b, recentCoords, cometClock.value, true, false, 0);
    if (burstCoords.length > 0 && burstProg.value > 0.005 && burstProg.value < 0.995) {
      appendCometSegments(b, burstCoords, cometClock.value, true, true, burstProg.value);
    }
  });
  const lensGlowR = useDerivedValue(() => lensR.value + 7);
  const rippleR = useDerivedValue(() => {
    const env = shockwaveEnvelope(tapRipple.value);
    return Math.max(1, lensR.value) * (0.9 + 0.65 * (env.scale - 1));
  });
  const rippleOp = useDerivedValue(() => shockwaveEnvelope(tapRipple.value).opacity * 0.72 * lensOn.value);
  const rippleW = useDerivedValue(() => shockwaveEnvelope(tapRipple.value).width);
  const lensUniforms = useDerivedValue(() => {
    const dx = targetLensX.value - lensX.value;
    const dy = targetLensY.value - lensY.value;
    const squash = Math.max(-0.18, Math.min(0.18, (-dy + Math.abs(dx) * 0.25) * 0.0022));
    return {
      uSize: [Math.max(1, worldW), Math.max(1, worldH)] as [number, number],
      uCoordScale: 1,
      uCenter: [lensX.value, lensY.value] as [number, number],
      uRadius: Math.max(1, lensR.value),
      uRefraction: 1.0,
      uGlow: 1.0,
      uSquash: squash,
      uRipple: tapRipple.value,
      uRippleCenter: [rippleX.value, rippleY.value] as [number, number],
      uDark: darkFlag,
      uActive: lensOn.value,
    };
  });

  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .minDistance(6)
      .onChange((e) => {
        x.value += e.changeX;
        y.value += e.changeY;
      });
    const pinch = Gesture.Pinch().onChange((e) => {
      const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom.value * e.scaleChange));
      const ratio = next / zoom.value;
      x.value = e.focalX - (e.focalX - x.value) * ratio;
      y.value = e.focalY - (e.focalY - y.value) * ratio;
      zoom.value = next;
    });
    return Gesture.Simultaneous(pan, pinch);
  }, [x, y, zoom]);

  const world = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }, { translateY: y.value }, { scale: zoom.value }],
  }));
  const spots = useAnimatedStyle(() => ({ opacity: lit.value }));

  const sky = (
    <View onLayout={onLayout} style={[styles.window, { height }]}>
      {still && !width ? null : (
        <Animated.View style={[styles.world, { width: worldW, height: worldH }, world]}>
          <Canvas style={{ width: worldW, height: worldH }} pointerEvents="none">
            <Path
              path={art.dim}
              style="stroke"
              strokeWidth={1}
              strokeCap="round"
              color={ink.line}
              opacity={ink.lineDim}
              end={drawn}
            />
            <Path
              path={art.hot}
              style="stroke"
              strokeWidth={1.6}
              strokeCap="round"
              color={ink.hot}
              opacity={0.9}
              end={hotDrawn}
            />
            <Group opacity={lit}>
              <Path path={art.quiet} color={ink.dot} opacity={ink.dotDim} />
              <Path path={art.bright} color={ink.hot} />
              <Path
                path={cometTailsPath}
                style="stroke"
                strokeWidth={2.2}
                strokeCap="round"
                color={ink.hot}
                opacity={0.5}
              />
              <Path path={cometHeadsPath} color={scheme === "dark" ? "#FBBF24" : "#D97706"} />
              {lensEffect && !reduced ? (
                <BackdropFilter filter={<RuntimeShader source={lensEffect} uniforms={lensUniforms} />} />
              ) : (
                <Group opacity={lensOn}>
                  <Circle cx={lensX} cy={lensY} r={lensGlowR} color={ink.glow} />
                  <Circle cx={lensX} cy={lensY} r={lensR} style="stroke" strokeWidth={1.6} color={ink.ring} />
                  <Circle
                    cx={lensX}
                    cy={lensY}
                    r={rippleR}
                    style="stroke"
                    strokeWidth={rippleW}
                    color={ink.hot}
                    opacity={rippleOp}
                  />
                </Group>
              )}
            </Group>
          </Canvas>
          <Animated.View style={[StyleSheet.absoluteFill, spots]} pointerEvents="box-none">
            {map.stars.map((s) => {
              const p = at.get(s.id);
              return p ? (
                <StarSpot
                  key={s.id}
                  star={s}
                  at={p}
                  named={named.has(s.id)}
                  selected={s.id === selected}
                  windowWidth={still ? width : 0}
                  onPress={choose}
                />
              ) : null;
            })}
          </Animated.View>
        </Animated.View>
      )}
    </View>
  );
  return onSelect && explore ? <GestureDetector gesture={gesture}>{sky}</GestureDetector> : sky;
}

/**
 * The sky in a glass card: its name and count on a row of their own (never over the sky), the sky, and under it what
 * was tapped, in full, which opens. `explore` and `assemble` as `Constellation`'s.
 */
export function StarCard({
  label,
  count,
  map,
  selected,
  height = 300,
  onSelect,
  title,
  subtitle,
  onOpen,
  explore = true,
  assemble,
  accessibilityLabel,
  style,
}: {
  label?: string;
  count?: number;
  map: StarMap;
  selected: string | null;
  height?: number;
  onSelect: (id: string) => void;
  title: string;
  subtitle: string;
  onOpen: () => void;
  explore?: boolean;
  assemble?: string;
  /** What the sky is, for the screen reader, when the card has no name on top. */
  accessibilityLabel?: string;
  /** Room around the card where its place differs (under a section header: no top margin). */
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useTranslation();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const sky = skyInk(scheme);
  return (
    <View style={[styles.card, style]} accessibilityLabel={accessibilityLabel}>
      <GlassCard radius={22} lit>
        {label ? (
          <View style={styles.cardHead}>
            <Icon name="sparkle" size={15} color={sky.ring} />
            <RNText style={[styles.cardTitle, { color: ink.ink }]} numberOfLines={1}>
              {label}
            </RNText>
            {count !== undefined ? (
              <RNText style={[styles.cardCount, { color: ink.ink3 }]} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
                {count}
              </RNText>
            ) : null}
          </View>
        ) : null}
        <Constellation
          map={map}
          selected={selected}
          height={height}
          onSelect={onSelect}
          explore={explore}
          {...(assemble ? { assemble } : {})}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityHint={t("mobile.constellation.openHint")}
          onPress={onOpen}
          style={({ pressed }) => [styles.foot, { borderTopColor: ink.hair }, pressed && styles.pressed]}
        >
          <View style={styles.footText}>
            <RNText style={[styles.footTitle, { color: ink.ink }]} numberOfLines={2}>
              {title}
            </RNText>
            <RNText style={[styles.footSub, { color: ink.ink3 }]} numberOfLines={1}>
              {subtitle}
            </RNText>
          </View>
          <Icon name="right" size={16} color={ink.ink3} />
        </Pressable>
      </GlassCard>
    </View>
  );
}

/** A small sky to look at, over a page or a memory. */
export function StarStrip({ map, selected }: { map: StarMap; selected: string }) {
  return (
    <View style={styles.strip}>
      <GlassCard radius={22}>
        <Constellation map={map} selected={selected} height={170} />
      </GlassCard>
    </View>
  );
}

const SPOT = 44;

const styles = StyleSheet.create({
  window: { overflow: "hidden" },
  world: { position: "absolute", left: 0, top: 0, transformOrigin: "left top" },
  spot: { position: "absolute", width: SPOT, height: SPOT, alignItems: "center", justifyContent: "center" },
  name: { position: "absolute", width: LABEL_WIDTH, alignItems: "center" },
  nameText: {
    fontFamily: DB_FONTES.texto500,
    fontSize: 12,
    lineHeight: 15,
    textAlign: "center",
    borderRadius: 8,
    overflow: "hidden",
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  nameStrong: { fontFamily: DB_FONTES.texto600 },
  card: { marginHorizontal: 16, marginTop: 12 },
  cardHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 4,
  },
  cardTitle: { flex: 1, fontFamily: DB_FONTES.titulo700, fontSize: 15, letterSpacing: -0.2 },
  cardCount: { fontFamily: DB_FONTES.titulo700, fontSize: 14 },
  foot: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 64,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footText: { flex: 1, minWidth: 0, gap: 2 },
  footTitle: { fontFamily: DB_FONTES.texto600, fontSize: 15, lineHeight: 20 },
  footSub: { fontFamily: DB_FONTES.texto400, fontSize: 13, lineHeight: 18 },
  pressed: { opacity: 0.8 },
  strip: { marginHorizontal: 16, marginTop: 8 },
});
