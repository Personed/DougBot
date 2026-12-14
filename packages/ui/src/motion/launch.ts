/**
 * Opening the app with the logo (docs/adr/doug-0060-animations.md): one timeline, a pure function of the time, that the
 * phone runs on the UI thread every frame, the web plays a lighter version of, and the tests and preview scripts sample.
 *
 * It starts exactly on the native launch image: the green glass tile, empty and small. The tile pops up to its size on
 * a spring with a soft lime glow around it; then the Doug rises into it from below until his head fills it, peeking
 * (the official logo), blinks and settles. As soon as the app is ready — at any moment, nothing waits for the intro —
 * the tile flies into the header's small logo while the stage under it fades into the home, his eyes smiling on the
 * way (a Doug not yet in finishes rising during the flight): one shared element from the launch to the screen. Ready by
 * the intro's end, the whole of it is 0.9 s; ready at once, only the 0.36 s flight.
 */
import { clamp01, type DougFaceName, idleBlink } from "./doug-face";

export const LAUNCH_MOTION = {
  /** The tile's pop from the native image's size, on a spring that settles by this. */
  pop: 260,
  /** The glow around the tile: in, then gone by this. */
  glowMs: 440,
  /** The Doug rising into the tile, from below it to his place, with a little overshoot. */
  riseFrom: 140,
  riseTo: 400,
  /** The blink once he is in. */
  blinkAt: 400,
  blinkMs: 110,
  /** The intro's end: the flight starts here at the latest when the app is ready by then. */
  intro: 540,
  /** The flight into the header and the stage fading under it. */
  exit: 360,
  /** The stage starts thinning this far into the flight. */
  fadeFrom: 100,
  /** The longest the whole animation plays when the app is ready by the end of the intro. */
  longest: 900,
  /** Reduced motion: no movement; the Doug fades into the tile, the splash fades out this fast once ready. */
  reducedIn: 200,
  reducedExit: 220,
} as const;

/**
 * The native launch image's tile, as a share of the full tile (`brand-assets.ts` draws it this size): the pop starts
 * on it, so the first frame is the image.
 */
export const NATIVE_TILE_SCALE = 0.56;
/** How far below his place the Doug starts (a share of the tile): wholly under its bottom edge. */
export const HEAD_BELOW = 0.92;

/** Where the tile is at the start (the native image's tile, centered) and where it lands (the header's logo). */
export interface TileBox {
  x: number;
  y: number;
  size: number;
}

export interface LaunchFrame {
  /** The tile's box on screen: its top left and its scale (about that corner) from the full tile `from`. */
  x: number;
  y: number;
  scale: number;
  tileOpacity: number;
  /** The soft lime glow around the tile, and its size against the tile. */
  glow: number;
  glowScale: number;
  /** The stage behind it (1 opaque, 0 the app showing). */
  stage: number;
  /** His head inside the tile: down (+) or up (−), as a share of the tile; `HEAD_BELOW` is out of sight. */
  head: number;
  headOpacity: number;
  face: DougFaceName;
  blink: number;
  open: number;
  lookY: number;
  /** The name under the tile. */
  name: number;
  /** The whole thing is over: the splash can go. */
  done: boolean;
}

const easeOutBack = (t: number) => {
  "worklet";
  const c1 = 1.3;
  const c3 = c1 + 1;
  return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
};
/** The strong in-out of on-screen moves (the motion tokens' `ios`-like curve). */
const easeInOut = (t: number) => {
  "worklet";
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
};
const easeOut = (t: number) => {
  "worklet";
  return 1 - (1 - t) ** 3;
};

/** The tile's pop: from the native image's size up past its own and back, a spring settling by `pop`. */
export function tilePop(ms: number): number {
  "worklet";
  const P = LAUNCH_MOTION.pop;
  if (ms <= 0) return NATIVE_TILE_SCALE;
  if (ms >= P) return 1;
  const k = ms / P;
  // A damped spring from the image's size to 1: past it by about 6%, back, settled.
  const spring = 1 - Math.exp(-3.5 * k) * Math.cos(k * Math.PI * 1.7);
  return NATIVE_TILE_SCALE + (1 - NATIVE_TILE_SCALE) * (spring + (1 - spring) * k * k * k);
}

/** The glow around the tile as it pops: in fast, then fading, swelling a little. */
export function tileGlow(ms: number): { glow: number; glowScale: number } {
  "worklet";
  const G = LAUNCH_MOTION.glowMs;
  if (ms <= 0 || ms >= G) return { glow: 0, glowScale: 1.25 };
  const glow = ms < 90 ? ms / 90 : 1 - ((ms - 90) / (G - 90)) ** 1.4;
  return { glow: glow * 0.85, glowScale: 0.95 + 0.3 * (ms / G) };
}

/** His head in the tile during the intro (share of the tile; + is down): below it, rising in, a little past, settled. */
export function introHead(ms: number): number {
  "worklet";
  const { riseFrom, riseTo } = LAUNCH_MOTION;
  if (ms <= riseFrom) return HEAD_BELOW;
  if (ms >= riseTo) return 0;
  return HEAD_BELOW * (1 - easeOutBack((ms - riseFrom) / (riseTo - riseFrom)));
}

/** The tile's box for a scale about its middle (the pop), as a top left and a scale. */
function popped(from: TileBox, s: number): { x: number; y: number; scale: number } {
  "worklet";
  return { x: from.x + (from.size * (1 - s)) / 2, y: from.y + (from.size * (1 - s)) / 2, scale: s };
}

/**
 * The frame at `ms` after the splash's first frame. `exitAt` is when the app was ready (null while it isn't);
 * `to` the header's logo, or null where the app opens without it (the sign-in): then the tile lifts and fades.
 */
export function launchFrame(
  ms: number,
  exitAt: number | null,
  from: TileBox,
  to: TileBox | null,
  reduced: boolean,
  seed = 1,
): LaunchFrame {
  "worklet";
  const M = LAUNCH_MOTION;
  if (reduced) {
    // Nothing moves: the native image's tile stays its size, the Doug fades into it, the splash fades once ready.
    const box = popped(from, NATIVE_TILE_SCALE);
    const out = exitAt === null ? 0 : clamp01((ms - exitAt) / M.reducedExit);
    return {
      ...box,
      tileOpacity: 1 - out,
      glow: 0,
      glowScale: 1,
      stage: 1 - out,
      head: 0,
      headOpacity: clamp01(ms / M.reducedIn),
      face: "idle",
      blink: 0,
      open: 1,
      lookY: 0,
      name: 1 - out,
      done: exitAt !== null && ms >= exitAt + M.reducedExit,
    };
  }
  const head = introHead(ms);
  const pop = tilePop(ms);
  const light = tileGlow(ms);
  // Eyes: wide as he comes up, one blink once in, then his own blinks while he waits.
  const rising =
    ms > M.riseFrom && ms < M.riseTo ? Math.sin(((ms - M.riseFrom) / (M.riseTo - M.riseFrom)) * Math.PI) : 0;
  const blinkIn = ms - M.blinkAt;
  let blink = blinkIn > 0 && blinkIn < M.blinkMs ? Math.sin((blinkIn / M.blinkMs) * Math.PI) : 0;
  if (ms > M.intro) blink = idleBlink(ms - M.intro + 1800, seed);
  const name = clamp01((ms - 260) / 300);
  if (exitAt === null || ms < exitAt) {
    return {
      ...popped(from, pop),
      tileOpacity: 1,
      glow: light.glow,
      glowScale: light.glowScale,
      stage: 1,
      head,
      headOpacity: 1,
      face: "idle",
      blink,
      open: 1 + 0.14 * rising,
      lookY: -0.4 * rising,
      name,
      done: false,
    };
  }
  const k = clamp01((ms - exitAt) / M.exit);
  const e = easeInOut(k);
  const fade = clamp01((ms - exitAt - M.fadeFrom) / (M.exit - M.fadeFrom));
  const target = to ?? { x: from.x + from.size * 0.15, y: from.y - 96, size: from.size * 0.7 };
  const start = popped(from, pop);
  const endScale = target.size / from.size;
  // He smiles on the way (the face changes behind a squash over the first 160 ms, `faceSwap`).
  const swapK = clamp01((ms - exitAt) / 160);
  const swapBlink = swapK < 0.5 ? swapK * 2 : 2 - swapK * 2;
  return {
    x: start.x + (target.x - start.x) * e,
    y: start.y + (target.y - start.y) * e,
    scale: start.scale + (endScale - start.scale) * e,
    // Into the header the tile stays (it lands on the logo there); without one it fades as it lifts.
    tileOpacity: to ? 1 - (k > 0.96 ? (k - 0.96) / 0.04 : 0) : 1 - easeOut(k),
    glow: light.glow * (1 - k),
    glowScale: light.glowScale,
    stage: 1 - easeOut(fade),
    // A Doug still on his way up finishes rising in the flight: he lands in the header as the logo.
    head: head * (1 - easeOut(k)),
    headOpacity: 1,
    face: swapK < 0.5 ? "idle" : "happy",
    blink: Math.max(blink * (1 - k), swapBlink),
    open: 1,
    lookY: 0,
    name: name * (1 - clamp01(k * 3)),
    done: k >= 1,
  };
}

/** How long the splash plays for an app ready at `readyAt` (ms after its first frame). */
export function launchLength(readyAt: number, reduced: boolean): number {
  return readyAt + (reduced ? LAUNCH_MOTION.reducedExit : LAUNCH_MOTION.exit);
}
