/**
 * BotVivoMobile: avatar kit 0.3 alive on the phone with Skia + Reanimated (docs/adr/doug-0083-bot-alive.md).
 *
 * Uses the exact same kit data (`kitFaceSpec` from `@talos/ui/brand/bot-kit` → `talos-avatares.js`), the exact
 * same motion equations (`botPoseAt` / `botEyeGeometry` from `@talos/ui/motion/bot-motion`), and the shared mobile
 * budget (`bot-budget.ts`).
 *
 * Performance architecture:
 *  - When still (`parado`, `live={false}`, `size < MIN_LIVE_SIZE`, off-screen/paused, or Reduce Motion), renders a
 *    cached static kit SVG (`<SvgXml>`) — zero Skia `<Canvas>`, zero Reanimated hooks, zero GPU surface.
 *  - When live (`vidro` or `chapado`), mounts `<BotLiveSkia>` on the single shared UI-thread clock (`useBotClock`),
 *    updating body breathing/hops via `useAnimatedStyle` and eyes + asking seal via `usePathValue` / `useDerivedValue`
 *    directly on the UI thread with zero React re-renders.
 *  - Every worklet calls only worklets (`botPoseAt`, `botEyeGeometry`, `finiteOr`), uses no non-literal default
 *    parameters, and checks `Number.isFinite` before writing to Skia or transforms.
 */

import {
  Canvas,
  Circle,
  Group,
  LinearGradient,
  Path,
  RadialGradient,
  Rect,
  Skia,
  type SkPath,
  type SkPathBuilder,
  usePathValue,
  vec,
} from "@shopify/react-native-skia";
import {
  CABECA,
  chavesPathD,
  type EstadoDoKit,
  FONE_CLASSICO,
  GRAVATA_CLASSICA,
  type KitFaceSpec,
  kitPalette,
  kitSvg,
  LUGAR_DO_DOUG,
  OLHOS_DO_DOUG,
  PERTO_PX,
  rgbaHex,
  TINTA,
} from "@talos/ui/brand/bot-kit";
import {
  type BotEyeRect,
  botEyeGeometry,
  botPoseAt,
  botSeed,
  estadoCodeOf,
  finiteOr,
  olhoCodeOf,
} from "@talos/ui/motion/bot-motion";
import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useDerivedValue, useSharedValue } from "react-native-reanimated";
import { SvgXml } from "react-native-svg";
import { useReducedMotion, useTheme } from "@/ui/theme";
import { type BotTier, botBudgetPriority, joinMobileBotBudget } from "./bot-budget";
import { useBotClock } from "./bot-clock";
import { useLivePaused } from "./live";

/** Below this size (inline mentions, tiny 14-18 pt receipts), bots stay crisp static kit SVGs. */
export const MIN_LIVE_SIZE = 20;
/**
 * Hero sizes (`>= 64 pt`, e.g. agent profile 84 pt, Doug profile, empty team) draw on a dedicated Skia `<Canvas>`
 * with GPU shaders and live Skia eye paths; smaller list/chat/header faces (`20..63 pt`) use `<BotLiveLayer>`
 * (cached static kit 0.3 shell + UI-thread Reanimated eye/badge layers, zero Skia `<Canvas>` surfaces in scrolling
 * lists) so a 200-conversation scroll holds 60 fps with zero dropped frames.
 */
export const HERO_SKIA_SIZE = 64;

/** Bounded cache of parsed Skia paths keyed by SVG `d` string so scrolling never re-parses static silhouettes. */
const pathCache = new Map<string, SkPath | null>();
function cachedPath(d: string): SkPath | null {
  if (!d) return null;
  const hit = pathCache.get(d);
  if (hit !== undefined) return hit;
  const parsed = Skia.Path.MakeFromSVGString(d);
  if (pathCache.size >= 256) pathCache.clear();
  pathCache.set(d, parsed);
  return parsed;
}

/** Bounded cache of static kit SVG strings for still/off-budget/tiny faces and `<BotLiveLayer>` shells. */
const svgCache = new Map<string, string>();
function cachedKitSvg(
  spec: KitFaceSpec,
  estado: EstadoDoKit,
  size: number,
  claro: boolean,
  id: string,
  chapado = false,
  omitEyes = false,
): string {
  const perto = spec.tipo === "cabeca" && size > 0 && size < PERTO_PX ? 1 : 0;
  // On native, SvgXml scopes gradient ids per view; we still include `id` for web harness uniqueness.
  const key = `${spec.nome}|${spec.cor}|${spec.olho}|${spec.acessorio ?? ""}|${spec.corpo.d.length}|${estado}|${perto}|${claro ? 1 : 0}|${chapado ? 1 : 0}|${omitEyes ? 1 : 0}|${id}`;
  const hit = svgCache.get(key);
  if (hit) return hit;
  const xml = kitSvg(spec, { estado, size, claro, id, chapado, omitEyes });
  if (svgCache.size >= 512) svgCache.clear();
  svgCache.set(key, xml);
  return xml;
}

/** Appends a single filled eye (`kind === 3` half-moon dome) to a Skia path on the UI thread. */
function appendHalfMoon(p: SkPathBuilder, eye: BotEyeRect): void {
  "worklet";
  const r = eye.r;
  const cx = eye.cx;
  const cy = eye.cy;
  const top = eye.y0;
  if (!Number.isFinite(r) || !Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(top) || r <= 0) return;
  const k = 0.5522847498 * r;
  p.moveTo(cx - r, top);
  p.lineTo(cx + r, top);
  p.lineTo(cx + r, cy);
  p.cubicTo(cx + r, cy + k, cx + k, cy + r, cx, cy + r);
  p.cubicTo(cx - k, cy + r, cx - r, cy + k, cx - r, cy);
  p.close();
}

/** Appends a single stroked eye (capsule pill/largo/ponto/doug, happy arc, or sleeping slit) on the UI thread. */
function appendStrokedEye(p: SkPathBuilder, eye: BotEyeRect): void {
  "worklet";
  if (eye.kind === 1 || eye.kind === 2) {
    if (
      !Number.isFinite(eye.x0) ||
      !Number.isFinite(eye.y0) ||
      !Number.isFinite(eye.qx) ||
      !Number.isFinite(eye.qy) ||
      !Number.isFinite(eye.x1) ||
      !Number.isFinite(eye.y1)
    )
      return;
    p.moveTo(eye.x0, eye.y0);
    p.quadTo(eye.qx, eye.qy, eye.x1, eye.y1);
    return;
  }
  if (eye.kind !== 0) return;
  const cx = eye.cx;
  const cy = eye.cy;
  const w = eye.w;
  const h = eye.h;
  const rot = eye.rot;
  if (
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(w) ||
    !Number.isFinite(h) ||
    !Number.isFinite(rot)
  )
    return;
  // A capsule is mathematically a rounded-cap stroke along its major axis with strokeWidth = minor axis.
  if (h >= w) {
    const half = Math.max(0.01, (h - w) / 2);
    const sx = -Math.sin(rot) * half;
    const sy = Math.cos(rot) * half;
    p.moveTo(cx - sx, cy - sy);
    p.lineTo(cx + sx, cy + sy);
  } else {
    const half = Math.max(0.01, (w - h) / 2);
    const sx = Math.cos(rot) * half;
    const sy = Math.sin(rot) * half;
    p.moveTo(cx - sx, cy - sy);
    p.lineTo(cx + sx, cy + sy);
  }
}

/** Computes stroke width for a stroked eye (returns 0 if it is a filled half-moon). */
function eyeStrokeWidthOf(eye: BotEyeRect): number {
  "worklet";
  if (eye.kind === 1 || eye.kind === 2) return finiteOr(eye.strokeWidth, 0);
  if (eye.kind === 0) return finiteOr(Math.min(eye.w, eye.h), 0);
  return 0;
}

/**
 * Lightweight live renderer for list/chat/header faces (`20..63 pt`, non-`terminou`): renders the cached kit 0.3 shell
 * SVG once and animates the body pose, blinking/wandering eyes, and `pedindo` seal strictly via Reanimated UI-thread
 * transforms — zero Skia `<Canvas>` GPU surfaces or per-frame rasterization inside scrolling lists.
 */
const BotLiveLayer = memo(function BotLiveLayer({
  spec,
  estado,
  size,
  seed,
  claro,
  tier,
  id,
}: {
  spec: KitFaceSpec;
  estado: EstadoDoKit;
  size: number;
  seed: number;
  claro: boolean;
  tier: "vidro" | "chapado";
  id: string;
}) {
  const clock = useBotClock(true);
  const isDoug = spec.tipo === "cabeca";
  const chapado = tier === "chapado";
  const estadoCode = estadoCodeOf(estado);
  const olhoCode = isDoug ? 4 : olhoCodeOf(spec.olho);
  const pal = useMemo(() => kitPalette(spec.cor, estado === "dormindo", claro), [spec.cor, estado, claro]);

  // Keep state transition timestamp on the UI thread for work turns & asking pulses.
  const stateStart = useSharedValue(clock.value);
  const prevEstado = useRef(estado);
  useEffect(() => {
    if (prevEstado.current !== estado) {
      prevEstado.current = estado;
      stateStart.value = clock.value;
    }
  }, [estado, clock, stateStart]);

  const pose = useDerivedValue(() => {
    "worklet";
    const t = finiteOr(clock.value, 0);
    const start = finiteOr(stateStart.value, t);
    return botPoseAt(t, seed, estadoCode, Math.max(0, t - start), false);
  });

  // Whole-face breathing, lift, roll, and squash-stretch on the UI thread.
  const pxScale = size / 100;
  const bodyStyle = useAnimatedStyle(() => {
    "worklet";
    const p = pose.value;
    const ty = finiteOr(p.lift, 0) * pxScale;
    const deg = finiteOr(p.roll, 0);
    const sx = finiteOr(p.sx, 1);
    const sy = finiteOr(p.sy, 1);
    return {
      transform: [{ translateY: ty }, { rotate: `${deg}deg` }, { scaleX: sx }, { scaleY: sy }],
    };
  });

  // Exact `quadro` + Doug `LUGAR` coordinate projection matching `talos-avatares.js` and `BotLiveSkia`.
  const q = spec.quadro;
  const rostoScale = q.k * pxScale;
  const rostoOx = (50 - q.cx * q.k) * pxScale;
  const rostoOy = (50 - q.cy * q.k) * pxScale;
  const perto = isDoug && size > 0 && size < PERTO_PX;
  const lugar = perto ? LUGAR_DO_DOUG.perto : LUGAR_DO_DOUG.longe;
  const eyeScale = isDoug ? lugar.k * rostoScale : rostoScale;
  const eyeOx = isDoug ? rostoOx + (60 - 60 * lugar.k) * rostoScale : rostoOx;
  const eyeOy = isDoug ? rostoOy + (lugar.y - 61.5 * lugar.k) * rostoScale : rostoOy;

  const leftBaseX = isDoug ? OLHOS_DO_DOUG.x[0] : spec.x - spec.dx;
  const rightBaseX = isDoug ? OLHOS_DO_DOUG.x[1] : spec.x + spec.dx;
  const baseY = isDoug ? OLHOS_DO_DOUG.y : spec.y;
  const ek = isDoug ? 1 : spec.ek;
  const eyeInk = isDoug ? pal.olhoDoug : pal.tinta;
  // Non-Doug sleeping eyelids are curved slits best kept in the cached SVG while the body breathes softly.
  const keepStaticEyes = estado === "dormindo" && !isDoug;

  const leftEyeStyle = useAnimatedStyle(() => {
    "worklet";
    const g = botEyeGeometry(olhoCode, leftBaseX, baseY, ek, pose.value, 0);
    const cxPx = eyeOx + finiteOr(g.cx, leftBaseX) * eyeScale;
    const cyPx = eyeOy + finiteOr(g.cy, baseY) * eyeScale;
    if (g.kind === 3) {
      const rPx = Math.max(0.5, finiteOr(g.r, 5) * eyeScale);
      const topOff = Math.max(0, (finiteOr(g.cy, baseY) - finiteOr(g.y0, baseY)) * eyeScale);
      const wPx = rPx * 2;
      const hPx = rPx + topOff;
      return {
        width: wPx,
        height: hPx,
        borderTopLeftRadius: 0,
        borderTopRightRadius: 0,
        borderBottomLeftRadius: rPx,
        borderBottomRightRadius: rPx,
        transform: [{ translateX: cxPx - rPx }, { translateY: cyPx - topOff }, { rotate: "0deg" }],
      };
    }
    const wPx = Math.max(1, finiteOr(g.w, 6) * eyeScale);
    const hPx = Math.max(1, finiteOr(g.h, 10) * eyeScale);
    const rad = Math.min(wPx, hPx) * 0.5;
    const rotDeg = (finiteOr(g.rot, 0) * 180) / Math.PI;
    return {
      width: wPx,
      height: hPx,
      borderTopLeftRadius: rad,
      borderTopRightRadius: rad,
      borderBottomLeftRadius: rad,
      borderBottomRightRadius: rad,
      transform: [{ translateX: cxPx - wPx * 0.5 }, { translateY: cyPx - hPx * 0.5 }, { rotate: `${rotDeg}deg` }],
    };
  });

  const rightEyeStyle = useAnimatedStyle(() => {
    "worklet";
    const g = botEyeGeometry(olhoCode, rightBaseX, baseY, ek, pose.value, 1);
    const cxPx = eyeOx + finiteOr(g.cx, rightBaseX) * eyeScale;
    const cyPx = eyeOy + finiteOr(g.cy, baseY) * eyeScale;
    if (g.kind === 3) {
      const rPx = Math.max(0.5, finiteOr(g.r, 5) * eyeScale);
      const topOff = Math.max(0, (finiteOr(g.cy, baseY) - finiteOr(g.y0, baseY)) * eyeScale);
      const wPx = rPx * 2;
      const hPx = rPx + topOff;
      return {
        width: wPx,
        height: hPx,
        borderTopLeftRadius: 0,
        borderTopRightRadius: 0,
        borderBottomLeftRadius: rPx,
        borderBottomRightRadius: rPx,
        transform: [{ translateX: cxPx - rPx }, { translateY: cyPx - topOff }, { rotate: "0deg" }],
      };
    }
    const wPx = Math.max(1, finiteOr(g.w, 6) * eyeScale);
    const hPx = Math.max(1, finiteOr(g.h, 10) * eyeScale);
    const rad = Math.min(wPx, hPx) * 0.5;
    const rotDeg = (finiteOr(g.rot, 0) * 180) / Math.PI;
    return {
      width: wPx,
      height: hPx,
      borderTopLeftRadius: rad,
      borderTopRightRadius: rad,
      borderBottomLeftRadius: rad,
      borderBottomRightRadius: rad,
      transform: [{ translateX: cxPx - wPx * 0.5 }, { translateY: cyPx - hPx * 0.5 }, { rotate: `${rotDeg}deg` }],
    };
  });

  const showChama = estado === "pedindo";
  const chamaOuterD = Math.max(4, 22 * rostoScale);
  const chamaInnerD = Math.max(2, 14.8 * rostoScale);
  const chamaLeft = rostoOx + 103 * rostoScale - chamaOuterD * 0.5;
  const chamaTop = rostoOy + 17 * rostoScale - chamaOuterD * 0.5;
  const chamaStyle = useAnimatedStyle(() => {
    "worklet";
    const pulse = finiteOr(pose.value.pulse, 0);
    return {
      transform: [{ scale: 1 + 0.06 * pulse }],
    };
  });

  const xml = cachedKitSvg(spec, estado, size, claro, id, chapado, !keepStaticEyes);

  return (
    <Animated.View
      style={[{ width: size, height: size }, bodyStyle]}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <SvgXml xml={xml} width={size} height={size} />
      {!keepStaticEyes ? (
        <>
          <Animated.View
            style={[{ position: "absolute", left: 0, top: 0, backgroundColor: eyeInk }, leftEyeStyle]}
            pointerEvents="none"
          />
          <Animated.View
            style={[{ position: "absolute", left: 0, top: 0, backgroundColor: eyeInk }, rightEyeStyle]}
            pointerEvents="none"
          />
        </>
      ) : null}
      {showChama ? (
        <Animated.View
          style={[
            {
              position: "absolute",
              left: chamaLeft,
              top: chamaTop,
              width: chamaOuterD,
              height: chamaOuterD,
              borderRadius: chamaOuterD * 0.5,
              backgroundColor: TINTA,
              alignItems: "center",
              justifyContent: "center",
            },
            chamaStyle,
          ]}
          pointerEvents="none"
        >
          <View
            style={{
              width: chamaInnerD,
              height: chamaInnerD,
              borderRadius: chamaInnerD * 0.5,
              backgroundColor: "#ffffff",
            }}
          />
        </Animated.View>
      ) : null}
    </Animated.View>
  );
});

export interface BotVivoMobileProps {
  spec: KitFaceSpec;
  estado: EstadoDoKit;
  size: number;
  /** Seed key (agent id or name) so neighboring bots blink and breathe out of phase. */
  seedKey: string;
  /** `false` forces a still portrait (e.g. off-budget list rows or tiny icons). Default `true`. */
  live?: boolean;
  /**
   * The look's material. `chapado` draws flat alive and still; glass and plush draw this renderer's glass (the phone
   * has no plush of its own yet: docs/adr/doug-0083-bot-alive.md, addendum 2026-12-09).
   */
  material?: "vidro" | "pelucia" | "chapado";
}

/**
 * Live Skia + Reanimated renderer mounted ONLY when this face holds an active live tier (`vidro` or `chapado`).
 */
const BotLiveSkia = memo(function BotLiveSkia({
  spec,
  estado,
  size,
  seed,
  claro,
  tier,
}: {
  spec: KitFaceSpec;
  estado: EstadoDoKit;
  size: number;
  seed: number;
  claro: boolean;
  tier: "vidro" | "chapado";
}) {
  const chapado = tier === "chapado";
  const pal = useMemo(() => kitPalette(spec.cor, estado === "dormindo", claro), [spec.cor, estado, claro]);
  const clock = useBotClock(true);
  const estadoSv = useSharedValue(estadoCodeOf(estado));
  const stateStartSv = useSharedValue(0);

  useEffect(() => {
    const nextCode = estadoCodeOf(estado);
    if (estadoSv.value !== nextCode) {
      estadoSv.value = nextCode;
      stateStartSv.value = clock.value;
    }
  }, [estado, estadoSv, stateStartSv, clock]);

  const pose = useDerivedValue(() => {
    "worklet";
    const t = finiteOr(clock.value, 0);
    const age = Math.max(0, t - finiteOr(stateStartSv.value, 0));
    return botPoseAt(estadoSv.value, seed, t, age, false);
  }, [seed]);

  // Body breathing, floating, tilt, asking hop, and celebration hop on the UI thread.
  const bodyStyle = useAnimatedStyle(() => {
    "worklet";
    const p = pose.value;
    const ty = (finiteOr(p.lift, 0) / 100) * size;
    const roll = finiteOr(p.roll, 0);
    const sx = finiteOr(p.sx, 1);
    const sy = finiteOr(p.sy, 1);
    return {
      transform: [{ translateY: ty }, { rotate: `${roll}deg` }, { scaleX: sx }, { scaleY: sy }],
    };
  }, [size]);

  const isDoug = spec.tipo === "cabeca";
  const olhoCode = olhoCodeOf(spec.olho);
  const leftX = isDoug ? OLHOS_DO_DOUG.x[0] : spec.x - spec.dx;
  const rightX = isDoug ? OLHOS_DO_DOUG.x[1] : spec.x + spec.dx;
  const eyeY = isDoug ? OLHOS_DO_DOUG.y : spec.y;
  const eyeEk = isDoug ? 1 : spec.ek;

  const leftEye = useDerivedValue(() => {
    "worklet";
    return botEyeGeometry(olhoCode, leftX, eyeY, eyeEk, pose.value, 0);
  }, [olhoCode, leftX, eyeY, eyeEk]);
  const rightEye = useDerivedValue(() => {
    "worklet";
    return botEyeGeometry(olhoCode, rightX, eyeY, eyeEk, pose.value, 1);
  }, [olhoCode, rightX, eyeY, eyeEk]);

  const leftStrokePath = usePathValue((p) => {
    "worklet";
    appendStrokedEye(p, leftEye.value);
  });
  const rightStrokePath = usePathValue((p) => {
    "worklet";
    appendStrokedEye(p, rightEye.value);
  });
  const leftStrokeW = useDerivedValue(() => {
    "worklet";
    return eyeStrokeWidthOf(leftEye.value);
  });
  const rightStrokeW = useDerivedValue(() => {
    "worklet";
    return eyeStrokeWidthOf(rightEye.value);
  });

  const fillEyesPath = usePathValue((p) => {
    "worklet";
    const l = leftEye.value;
    const r = rightEye.value;
    if (l.kind === 3) appendHalfMoon(p, l);
    if (r.kind === 3) appendHalfMoon(p, r);
  });

  const showChama = estado === "pedindo";
  const chamaOuterR = useDerivedValue(() => {
    "worklet";
    const pulse = finiteOr(pose.value.pulse, 0);
    return Math.max(0.1, 11 * (1 + 0.06 * pulse));
  });
  const chamaInnerR = useDerivedValue(() => {
    "worklet";
    return Math.max(0.1, chamaOuterR.value * (7.4 / 11));
  });

  // Static cached Skia paths & matrices (computed once per figure/size).
  const bodyPath = useMemo(() => cachedPath(spec.corpo.d), [spec.corpo.d]);
  const platePath = useMemo(() => (spec.tela ? cachedPath(spec.tela.d) : null), [spec.tela]);
  const headPath = useMemo(() => (isDoug ? cachedPath(CABECA) : null), [isDoug]);
  const fone = spec.acessorio === "fone" ? (spec.fone ?? FONE_CLASSICO) : null;
  const foneArcPath = useMemo(() => (fone ? cachedPath(fone.arco) : null), [fone]);
  const foneCupPaths = useMemo(
    () => (fone ? fone.conchas.map((d) => cachedPath(d)).filter((p): p is SkPath => p !== null) : []),
    [fone],
  );
  const chavesPath = useMemo(
    () => (spec.acessorio === "chaves" ? cachedPath(chavesPathD(spec.x, spec.y, spec.dx, spec.ek)) : null),
    [spec.acessorio, spec.x, spec.y, spec.dx, spec.ek],
  );
  const tieShirtPath = useMemo(
    () => (spec.acessorio === "gravata" ? cachedPath(GRAVATA_CLASSICA.camisa) : null),
    [spec.acessorio],
  );
  const tieKnotPath = useMemo(
    () => (spec.acessorio === "gravata" ? cachedPath(GRAVATA_CLASSICA.no) : null),
    [spec.acessorio],
  );

  // Maps local kit coordinates (`rosto` frame) into `0..size` canvas coordinates, matching `talos-avatares.js`.
  const baseMatrix = useMemo(() => {
    const q = spec.quadro;
    const s = size / 100;
    return Skia.Matrix()
      .scale(s, s)
      .translate(50 - q.cx * q.k, 50 - q.cy * q.k)
      .scale(q.k, q.k);
  }, [spec.quadro, size]);

  const perto = isDoug && size > 0 && size < PERTO_PX;
  const dougHeadMatrix = useMemo(() => {
    if (!isDoug) return null;
    const l = perto ? LUGAR_DO_DOUG.perto : LUGAR_DO_DOUG.longe;
    return Skia.Matrix()
      .translate(60 - 60 * l.k, l.y - 61.5 * l.k)
      .scale(l.k, l.k);
  }, [isDoug, perto]);

  const [bx, by, bw, bh] = spec.corpo.caixa;
  const [tx, ty, tw, th] = spec.tela?.caixa ?? [23, 31, 74, 70];
  const eyeInk = isDoug ? pal.olhoDoug : pal.tinta;

  // Fallback to static SVG if Skia failed to parse the silhouette.
  const fallbackId = `fb${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  if (!bodyPath) {
    return <SvgXml xml={cachedKitSvg(spec, estado, size, claro, fallbackId)} width={size} height={size} />;
  }

  return (
    <Animated.View
      style={[{ width: size, height: size }, bodyStyle]}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Canvas style={StyleSheet.absoluteFill}>
        <Group matrix={baseMatrix}>
          {/* Headset arch behind the body */}
          {fone && foneArcPath ? (
            <Path path={foneArcPath} style="stroke" strokeWidth={fone.traco} strokeCap="round" color={pal.contraste} />
          ) : null}

          {/* Body shell: glass gradient + clipped rim highlight, or crisp flat fill */}
          {chapado ? (
            <Path path={bodyPath} color={pal.cor} />
          ) : (
            <>
              <Path path={bodyPath}>
                <LinearGradient
                  start={vec(bx + bw * 0.2, by + bh * 0.05)}
                  end={vec(bx + bw * 0.8, by + bh * 0.95)}
                  colors={[pal.corpoStops[0], pal.corpoStops[1], pal.corpoStops[2]]}
                  positions={[0, 0.42, 1]}
                />
              </Path>
              <Group clip={bodyPath}>
                <Path path={bodyPath} style="stroke" strokeWidth={3.2}>
                  <LinearGradient
                    start={vec(bx + bw * 0.15, by + bh * 0.08)}
                    end={vec(bx + bw * 0.85, by + bh * 0.92)}
                    colors={[
                      rgbaHex("#ffffff", pal.bordaAlphas[0]),
                      rgbaHex("#ffffff", pal.bordaAlphas[1]),
                      rgbaHex("#ffffff", pal.bordaAlphas[2]),
                      rgbaHex("#ffffff", pal.bordaAlphas[3]),
                    ]}
                    positions={[0, 0.35, 0.7, 1]}
                  />
                </Path>
              </Group>
            </>
          )}

          {/* Doug: centered glossy black head inside his green glass piece */}
          {isDoug && headPath && dougHeadMatrix ? (
            <Group matrix={dougHeadMatrix}>
              {chapado ? (
                <Path path={headPath} color={TINTA} />
              ) : (
                <>
                  <Path path={headPath}>
                    <LinearGradient
                      start={vec(60, 21)}
                      end={vec(60, 102)}
                      colors={[pal.cabecaStops[0], pal.cabecaStops[1], pal.cabecaStops[2], pal.cabecaStops[3]]}
                      positions={[0, 0.55, 0.82, 1]}
                    />
                  </Path>
                  {pal.luz > 0.02 ? (
                    <Group clip={headPath}>
                      <Rect x={10} y={10} width={100} height={70}>
                        <RadialGradient
                          c={vec(58, 27)}
                          r={34}
                          colors={[
                            rgbaHex("#ffffff", 0.2 * pal.luz),
                            rgbaHex("#ffffff", 0.06 * pal.luz),
                            rgbaHex("#ffffff", 0),
                          ]}
                          positions={[0, 0.5, 1]}
                        />
                      </Rect>
                    </Group>
                  ) : null}
                </>
              )}
              <Path path={leftStrokePath} style="stroke" strokeWidth={leftStrokeW} strokeCap="round" color={eyeInk} />
              <Path path={rightStrokePath} style="stroke" strokeWidth={rightStrokeW} strokeCap="round" color={eyeInk} />
            </Group>
          ) : null}

          {/* Team figures & free bots: frosted glass plate + animated eyes + trade accessories */}
          {!isDoug && platePath ? (
            <>
              {chapado ? (
                <Path path={platePath} color={pal.telaChapada} />
              ) : (
                <>
                  <Path
                    path={platePath}
                    transform={[{ translateY: 2.4 }]}
                    color={rgbaHex(pal.sombra.cor, pal.sombra.alpha * 0.45)}
                  />
                  <Path path={platePath}>
                    <LinearGradient
                      start={vec(tx + tw * 0.22, ty + th * 0.05)}
                      end={vec(tx + tw * 0.78, ty + th * 0.96)}
                      colors={[pal.telaStops[0], pal.telaStops[1], pal.telaStops[2]]}
                      positions={[0, 0.4, 1]}
                    />
                  </Path>
                  <Path path={platePath}>
                    <LinearGradient
                      start={vec(tx, ty)}
                      end={vec(tx, ty + th)}
                      colors={[rgbaHex(pal.gelo.cor, pal.gelo.top), rgbaHex(pal.gelo.cor, pal.gelo.bottom)]}
                      positions={[0, 1]}
                    />
                  </Path>
                  <Group clip={platePath}>
                    <Path path={platePath} style="stroke" strokeWidth={2.6}>
                      <LinearGradient
                        start={vec(tx, ty)}
                        end={vec(tx + tw, ty + th)}
                        colors={[
                          rgbaHex("#ffffff", pal.bordaAlphas[0]),
                          rgbaHex("#ffffff", pal.bordaAlphas[1]),
                          rgbaHex("#ffffff", pal.bordaAlphas[2]),
                          rgbaHex("#ffffff", pal.bordaAlphas[3]),
                        ]}
                        positions={[0, 0.35, 0.7, 1]}
                      />
                    </Path>
                  </Group>
                </>
              )}

              {/* Animated eyes */}
              <Path path={fillEyesPath} color={eyeInk} />
              <Path path={leftStrokePath} style="stroke" strokeWidth={leftStrokeW} strokeCap="round" color={eyeInk} />
              <Path path={rightStrokePath} style="stroke" strokeWidth={rightStrokeW} strokeCap="round" color={eyeInk} />

              {/* Braces (`chaves`, Junin / chip) */}
              {chavesPath ? (
                <Path
                  path={chavesPath}
                  style="stroke"
                  strokeWidth={3.2 * spec.ek}
                  strokeCap="round"
                  strokeJoin="round"
                  color={pal.tinta}
                />
              ) : null}

              {/* Headset earcups in front (`fone`, Sony / monitor-mesa) */}
              {foneCupPaths.map((cup, idx) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: fixed pair of left/right earcups
                <Path key={idx} path={cup} color={pal.contraste} />
              ))}

              {/* Classic tie (`gravata`) */}
              {tieShirtPath && tieKnotPath ? (
                <Group clip={bodyPath}>
                  <Path path={tieShirtPath} color={pal.branco} />
                  <Path path={tieKnotPath} color={pal.tinta} />
                </Group>
              ) : null}
            </>
          ) : null}

          {/* Asking seal (`pedindo`): pulsing white-in-black circle at (103, 17) */}
          {showChama ? (
            <>
              <Circle cx={103} cy={17} r={chamaOuterR} color={TINTA} />
              <Circle cx={103} cy={17} r={chamaInnerR} color="#ffffff" />
            </>
          ) : null}
        </Group>
      </Canvas>
    </Animated.View>
  );
});

export const BotVivoMobile = memo(function BotVivoMobile({
  spec,
  estado,
  size,
  seedKey,
  live = true,
  material,
}: BotVivoMobileProps) {
  const { scheme } = useTheme();
  const claro = scheme === "light";
  const reduced = useReducedMotion();
  const paused = useLivePaused();
  const id = `k${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  const budgetKey = useRef<object | null>(null);
  if (!budgetKey.current) budgetKey.current = {};

  const wantsLive = live && !reduced && !paused && size >= MIN_LIVE_SIZE;
  const working = estado !== "ok" && estado !== "dormindo";
  const priority = botBudgetPriority({ working, size });

  const [tier, setTier] = useState<BotTier>("parado");
  const handleRef = useRef<ReturnType<typeof joinMobileBotBudget> | null>(null);
  const priorityRef = useRef(priority);
  priorityRef.current = priority;

  useEffect(() => {
    if (!wantsLive) {
      setTier("parado");
      return;
    }
    const key = budgetKey.current ?? {};
    const handle = joinMobileBotBudget(key, {
      priority: priorityRef.current,
      visible: true,
      onTier: setTier,
    });
    handleRef.current = handle;
    return () => {
      handleRef.current = null;
      handle.stop();
    };
  }, [wantsLive]);

  useEffect(() => {
    handleRef.current?.setPriority(priority);
  }, [priority]);

  const seed = useMemo(() => botSeed(seedKey || spec.nome), [seedKey, spec.nome]);
  // A look picked flat is flat at every tier: the budget may only take glass away, never give it.
  const activeTier: BotTier = wantsLive ? (material === "chapado" && tier === "vidro" ? "chapado" : tier) : "parado";

  if (activeTier !== "parado") {
    if (size >= HERO_SKIA_SIZE || estado === "terminou") {
      return <BotLiveSkia spec={spec} estado={estado} size={size} seed={seed} claro={claro} tier={activeTier} />;
    }
    return <BotLiveLayer spec={spec} estado={estado} size={size} seed={seed} claro={claro} tier={activeTier} id={id} />;
  }

  const xml = cachedKitSvg(spec, estado, size, claro, id, material === "chapado");
  return (
    <View style={{ width: size, height: size }} pointerEvents="none">
      <SvgXml xml={xml} width={size} height={size} />
    </View>
  );
});
