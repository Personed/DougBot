/**
 * The Doug's small scenes around the app (docs/adr/doug-0060-animations.md, addendum 2026-11-30): pure functions of
 * the time, each in its own box's user units, that `DougScenes` draws and the tests sample. Like the opening
 * (`doug-walk`), he is the green glass head outside a tile and black inside one, and in a tile he is the logo's
 * bigger, cropped self.
 *
 * - `napFrame`: no connection: asleep in his dimmed tile, "z"s rising; woken (the server answers), surprised, a hop
 *   that never lifts him past the bleed, then smiling.
 * - `peekRise`: an empty place: his head over the bottom edge of its box, asleep, rising a little to follow the pointer.
 * - `walkerFrame`: an agent at work in a conversation: a little Doug walking back and forth.
 * - `lostFrame`: a page not found: he walks in, looks both ways, a "?", and walks off.
 * - `readyFrame`: a workspace made: he rises into his tile and smiles, the tile turns into the workspace's own icon,
 *   lime confetti.
 * - `cheerFrame`: a task done on a board: he rises in the card's corner, smiles and sinks back.
 * - `byeFrame`: signing out: the opening backwards, a wink, a hop out of the tile and a walk off.
 * - `sideFrame`: a new version: he rises over the card's edge, surprised, then looks at its button.
 */
import { BLINK_MS, clamp01, type DougFaceName, idleBlink } from "./doug-face";
import { type DougPose, FRONT, lerpPose, PEEK, WALK } from "./doug-walk";

export interface SceneEyes {
  face: DougFaceName;
  lookX: number;
  lookY: number;
  blink: number;
}

/* Every function here is a worklet, as in `doug-walk` (the phone may run a scene on the UI thread): helpers first. */
function lerp(a: number, b: number, t: number) {
  "worklet";
  return a + (b - a) * t;
}
function seg(ms: number, from: number, to: number) {
  "worklet";
  return clamp01((ms - from) / (to - from));
}
function easeInOut(t: number) {
  "worklet";
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}
function easeOut(t: number) {
  "worklet";
  return 1 - (1 - t) ** 3;
}
function eyes(face: DougFaceName = "idle", lookX = 0, lookY = 0, blink = 0): SceneEyes {
  "worklet";
  return { face, lookX, lookY, blink };
}
function pose(x: number, y: number, size: number, turn = 0, squashX = 1, squashY = 1): DougPose {
  "worklet";
  return { x, y, size, turn, squashX, squashY };
}

/**
 * How long until `idleBlink(ms, seed)` next moves (0 while it blinks): the same period and double blinks as there, so
 * a scene that only blinks can sleep in between instead of painting a still frame sixty times a second.
 */
export function nextBlinkIn(ms: number, seed: number): number {
  "worklet";
  const period = 2600 + (Math.abs(Math.sin(seed * 12.9898) * 43758.5453) % 1) * 2800;
  const t = (ms + seed * 997) % period;
  const twice = Math.floor((ms + seed * 997) / period) % 3 === 1;
  if (t <= BLINK_MS) return 0;
  const second = BLINK_MS + 90;
  if (twice && t < second) return second - t;
  if (twice && t <= second + BLINK_MS) return 0;
  return period - t;
}

/** A step of a walk, `k` 0 → 1 over `steps` hops: how high this hop is (0–1) and how far he rocks. */
export function step(k: number, steps: number) {
  "worklet";
  const f = (k * steps) % 1;
  const hop = Math.sin(f * Math.PI);
  return { hop, rock: (Math.floor(k * steps) % 2 ? 1 : -1) * WALK.rock * hop };
}

/* ── 1. No connection (tile units, like the opening) ── */

export const NAP = {
  breathMs: 3200,
  zzMs: 1400,
  /** Woken: surprised this long (with the hop), then smiling until `happyTo`. */
  surprised: 500,
  happyTo: 1600,
  glowMs: 800,
} as const;

export interface NapFrame {
  tileOpacity: number;
  glow: number;
  doug: DougPose;
  eyes: SceneEyes;
  /** The "z"s over his tile: where (tile units), how big, how seen. */
  zz: { x: number; y: number; size: number; opacity: number }[];
  /** How long the settled awake frame stays still between blinks (ms); 0 while moving. */
  still: number;
}

/** `ms` since it showed; `wokeAt` when the connection came back (null while it hasn't). */
export function napFrame(ms: number, wokeAt: number | null, reduced = false): NapFrame {
  "worklet";
  if (wokeAt === null || ms < wokeAt) {
    const breath = reduced ? 0 : Math.sin((ms / NAP.breathMs) * 2 * Math.PI) * 0.012;
    const zz = reduced
      ? []
      : [0, 1, 2].map((i) => {
          const k = (ms / NAP.zzMs + i / 3) % 1;
          return {
            x: 0.86 + k * 0.27,
            y: 0.2 - k * 0.42,
            size: 0.11 + k * 0.08,
            opacity: Math.sin(k * Math.PI) * 0.85,
          };
        });
    return { tileOpacity: 0.55, glow: 0, doug: { ...PEEK, y: PEEK.y + breath }, eyes: eyes("sleeping"), zz, still: 0 };
  }
  const t = ms - wokeAt;
  if (reduced) return { tileOpacity: 1, glow: 0, doug: PEEK, eyes: eyes("happy"), zz: [], still: 0 };
  const hop = -Math.sin(seg(t, 0, NAP.surprised) * Math.PI) * 0.03;
  const face: DougFaceName = t < NAP.surprised ? "surprised" : t < NAP.happyTo ? "happy" : "idle";
  const settled = t > NAP.happyTo;
  const blinkMs = Number.isFinite(t) ? t : ms;
  return {
    tileOpacity: lerp(0.55, 1, seg(t, 0, 200)),
    glow: t < NAP.glowMs ? Math.sin(seg(t, 0, NAP.glowMs) * Math.PI) * 0.6 : 0,
    doug: { ...PEEK, y: PEEK.y + hop },
    eyes: eyes(face, 0, t < NAP.surprised ? -0.5 : 0, settled ? idleBlink(blinkMs, 2) : 0),
    zz: [],
    still: settled ? nextBlinkIn(blinkMs, 2) : 0,
  };
}

/* ── 2. An empty place (a box `PEEK_BOX` wide and high, his head over its bottom edge) ── */

export const PEEK_BOX = { width: 120, height: 66, size: 92, asleep: 12, awake: 26 } as const;

/** His head over the box's bottom edge, `rise` 0 (asleep, low) → 1 (awake, up a little). */
export function peekPose(rise: number): DougPose {
  "worklet";
  const below = lerp(PEEK_BOX.asleep, PEEK_BOX.awake, clamp01(rise));
  return pose(PEEK_BOX.width / 2, PEEK_BOX.height - below, PEEK_BOX.size);
}

/** Where his eyes look for a pointer at (`dx`, `dy`) from his head's middle, in CSS pixels. */
export function lookAt(dx: number, dy: number): { lookX: number; lookY: number } {
  "worklet";
  return { lookX: Math.max(-1, Math.min(1, dx / 160)), lookY: Math.max(-1, Math.min(0.6, dy / 120)) };
}

/* ── 3. An agent at work in a conversation (a box 56 × 26) ── */

export const WALKER = { width: 56, height: 26, size: 22, from: 12, to: 44, lapMs: 2400, steps: 4 } as const;

export function walkerFrame(ms: number, reduced = false): { doug: DougPose; eyes: SceneEyes } {
  "worklet";
  const W = WALKER;
  const floor = W.height - 1;
  const standing = floor - W.size * WALK.base;
  if (reduced) return { doug: pose((W.from + W.to) / 2, standing, W.size), eyes: eyes() };
  const k = (ms % W.lapMs) / W.lapMs;
  const out = k < 0.5;
  const kk = out ? k * 2 : (1 - k) * 2;
  const s = step(kk, W.steps);
  return {
    doug: pose(lerp(W.from, W.to, kk), standing - s.hop * 3, W.size, s.rock),
    eyes: eyes("idle", out ? 1 : -1),
  };
}

/* ── 4. A page not found (a box 240 × 120) ── */

export const LOST = { width: 240, height: 120, size: 76, floor: 112, loop: 6000 } as const;

export interface LostFrame {
  doug: DougPose | null;
  opacity: number;
  eyes: SceneEyes;
  /** The "?" over him (0 unseen). */
  ask: number;
  /** The light on the floor under him. */
  floor: number;
}

export function lostFrame(ms: number, reduced = false): LostFrame {
  "worklet";
  const L = LOST;
  const standing = L.floor - L.size * WALK.base;
  const middle = L.width / 2;
  if (reduced) return { doug: pose(middle, standing, L.size), opacity: 1, eyes: eyes(), ask: 0, floor: 1 };
  const t = ms % L.loop;
  const walking = (k: number, x0: number, x1: number) => {
    const s = step(k, 5);
    return { p: pose(lerp(x0, x1, k), standing - s.hop * 6, L.size, s.rock), floor: 1 - 0.4 * s.hop };
  };
  if (t < 1200) {
    const w = walking(t / 1200, -50, middle);
    return { doug: w.p, opacity: clamp01(t / 200), eyes: eyes("idle", 1), ask: 0, floor: w.floor };
  }
  if (t < 3300) {
    const u = t - 1200;
    const lookX = u < 400 ? 0 : u < 900 ? -1 : u < 1400 ? 1 : 0;
    const shrug = u > 1500 && u < 1900 ? Math.sin(seg(u, 1500, 1900) * Math.PI) : 0;
    return {
      doug: pose(middle, standing, L.size, 0, 1 + 0.1 * shrug, 1 - 0.1 * shrug),
      opacity: 1,
      eyes: eyes(shrug > 0 ? "surprised" : "idle", lookX, u > 1500 ? -0.3 : 0, idleBlink(t, 6)),
      ask: t > 2700 ? Math.sin(seg(t, 2700, 3300) * Math.PI) : 0,
      floor: 1,
    };
  }
  if (t < 4600) {
    const w = walking(seg(t, 3300, 4600), middle, L.width + 50);
    return { doug: w.p, opacity: 1 - seg(t, 4400, 4600), eyes: eyes("idle", 1), ask: 0, floor: w.floor };
  }
  return { doug: null, opacity: 0, eyes: eyes(), ask: 0, floor: 0 };
}

/* ── 5. A workspace made (tile units) ── */

export const READY = {
  rise: 1000,
  turnFrom: 1500,
  turnTo: 1900,
  confettiFrom: 1800,
  confettiTo: 3600,
  length: 3800,
} as const;

export interface ReadyFrame {
  /** The tile's width while it turns, and whether it shows the workspace's icon now. */
  tileTurn: number;
  theirs: boolean;
  doug: DougPose | null;
  eyes: SceneEyes;
  /** Confetti pieces (tile units, degrees, 0–1 seen). */
  confetti: { x: number; y: number; turn: number; opacity: number; light: boolean }[];
  words: number;
}

export function readyFrame(ms: number, reduced = false): ReadyFrame {
  "worklet";
  const R = READY;
  if (reduced) return { tileTurn: 1, theirs: true, doug: null, eyes: eyes(), confetti: [], words: 1 };
  const turn = seg(ms, R.turnFrom, R.turnTo);
  const theirs = turn > 0.5;
  const tileTurn = Math.max(0.05, Math.abs(Math.cos(easeInOut(turn) * Math.PI)));
  const doug =
    ms < R.turnFrom ? { ...FRONT, y: FRONT.y + (1 - easeOut(seg(ms, 0, R.rise))) * 0.9 } : theirs ? null : FRONT;
  const confetti: ReadyFrame["confetti"] = [];
  if (ms > R.confettiFrom && ms < R.confettiTo) {
    const u = (ms - R.confettiFrom) / 1000;
    const fade = 1 - seg(ms, R.confettiTo - 700, R.confettiTo);
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * Math.PI * 2 + i;
      const v = 0.62 + ((i * 37) % 50) / 96;
      confetti.push({
        x: 0.5 + Math.cos(a) * v * u,
        y: 0.5 + Math.sin(a) * v * u + 0.62 * u * u,
        turn: ((i * 53) % 360) + u * 360,
        opacity: fade,
        light: i % 3 === 0,
      });
    }
  }
  return {
    tileTurn: doug && ms < R.turnFrom ? 1 : tileTurn,
    theirs,
    doug,
    eyes: eyes(ms > R.rise && ms < R.turnFrom ? "happy" : "idle"),
    confetti,
    words: seg(ms, R.turnTo, R.turnTo + 300),
  };
}

/* ── 6. A task done on a board (a box 64 × 52 in the card's bottom-right corner) ── */

export const CHEER = { width: 64, height: 52, size: 50, up: 400, down: 1300, length: 1700 } as const;

export function cheerFrame(ms: number): { doug: DougPose; eyes: SceneEyes; done: boolean } {
  "worklet";
  const C = CHEER;
  const low = C.height + C.size * 0.62;
  const high = C.height - 14;
  const y =
    ms < C.up ? lerp(low, high, easeOut(seg(ms, 0, C.up))) : lerp(high, low, easeInOut(seg(ms, C.down, C.length)));
  return {
    doug: pose(C.width / 2, y, C.size),
    eyes: eyes(ms > C.up - 80 && ms < C.down + 200 ? "happy" : "idle", 0, ms < C.up ? -0.6 : 0),
    done: ms >= C.length,
  };
}

/* ── 7. Signing out (tile units, like the opening) ── */

export const BYE = {
  back: 450,
  winkFrom: 650,
  winkTo: 1000,
  jumpFrom: 1100,
  jumpTo: 1520,
  walkTo: 2700,
  length: 3000,
} as const;

export interface ByeFrame {
  tileOpacity: number;
  doug: DougPose | null;
  /** How much of his green self outside the tile shows. */
  outside: number;
  opacity: number;
  eyes: SceneEyes;
  done: boolean;
}

export function byeFrame(ms: number, reduced = false): ByeFrame {
  "worklet";
  const B = BYE;
  if (reduced) {
    const out = seg(ms, 600, 900);
    return { tileOpacity: 1 - out, doug: PEEK, outside: 0, opacity: 1 - out, eyes: eyes(), done: ms >= 900 };
  }
  const tileOpacity = 1 - seg(ms, 2600, B.length);
  const standing = 1 - FRONT.size * WALK.base;
  const exitX = 1 + 0.41;
  if (ms < B.back) {
    return {
      tileOpacity,
      doug: lerpPose(PEEK, FRONT, easeInOut(seg(ms, 0, B.back))),
      outside: 0,
      opacity: 1,
      eyes: eyes(),
      done: false,
    };
  }
  if (ms < B.jumpFrom) {
    return {
      tileOpacity,
      doug: FRONT,
      outside: 0,
      opacity: 1,
      eyes: eyes(ms > B.winkFrom && ms < B.winkTo ? "wink" : "idle"),
      done: false,
    };
  }
  if (ms < B.jumpTo) {
    const k = seg(ms, B.jumpFrom, B.jumpTo);
    const doug = pose(
      lerp(FRONT.x, exitX, k),
      lerp(FRONT.y, standing, k) - WALK.jumpOut * 4 * k * (1 - k),
      FRONT.size,
      8 * (1 - k),
    );
    return { tileOpacity, doug, outside: 1, opacity: 1, eyes: eyes("idle", 1, -0.3), done: false };
  }
  const k = seg(ms, B.jumpTo, B.walkTo);
  const s = step(k, 5);
  return {
    tileOpacity,
    doug: pose(lerp(exitX, WALK.off + 0.6, k), standing - WALK.stepHop * s.hop, FRONT.size, s.rock),
    outside: 1,
    opacity: 1 - seg(ms, B.walkTo - 200, B.walkTo),
    eyes: eyes("idle", 1),
    done: ms >= B.length,
  };
}

/* ── 8. A new version (a box 60 × 44 standing on the card's top edge) ── */

export const SIDE = { width: 60, height: 44, size: 52, rise: 400, surprised: 1000 } as const;

export function sideFrame(ms: number, reduced = false): { doug: DougPose; eyes: SceneEyes; still: number } {
  "worklet";
  const S = SIDE;
  const up = S.height - 10;
  const low = S.height + S.size * 0.62;
  if (reduced) return { doug: pose(S.width / 2, up, S.size, -10), eyes: eyes("idle", -1, 0.6), still: 0 };
  const y = lerp(low, up, easeOut(seg(ms, 0, S.rise)));
  const surprised = ms > S.rise && ms < S.surprised;
  const settled = ms >= S.surprised;
  return {
    doug: pose(S.width / 2, y, S.size, -10),
    eyes: eyes(
      surprised ? "surprised" : "idle",
      surprised ? 0 : -1,
      surprised ? -0.2 : 0.6,
      surprised ? 0 : idleBlink(ms, 7),
    ),
    still: settled ? nextBlinkIn(ms, 7) : 0,
  };
}

/* ── 9. The theme turning (tile units): day's green glass to the night's, his eyes shut at the switch ── */

export const THEME_TURN = { closeFrom: 250, closeTo: 650, length: 1100 } as const;

/** `toDark`: the night it turns to (else the day). `night` 0–1 is how far the tile is the night's. */
export function themeFrame(
  ms: number,
  toDark: boolean,
  reduced = false,
): { night: number; eyes: SceneEyes; done: boolean } {
  "worklet";
  const T = THEME_TURN;
  const k = reduced ? 1 : easeInOut(seg(ms, T.closeFrom, T.closeTo));
  const blink = reduced ? 0 : Math.sin(seg(ms, T.closeFrom, T.closeTo) * Math.PI);
  return {
    night: toDark ? k : 1 - k,
    eyes: eyes(ms > T.closeTo && ms < T.length ? "happy" : "idle", 0, 0, blink),
    done: reduced || ms >= T.length,
  };
}

/* ── 10. An approval (a box 56 × 40 standing on the card's top edge) ── */

export const APPROVE = {
  width: 56,
  height: 40,
  size: 40,
  rise: 400,
  hop: 400,
  stay: 1400,
  sink: 400,
  confetti: 1200,
} as const;

export interface ApproveFrame {
  doug: DougPose;
  eyes: SceneEyes;
  /** Lime confetti around him once approved (box units). */
  confetti: { x: number; y: number; turn: number; opacity: number; light: boolean }[];
  done: boolean;
  /**
   * How long the frame stays as it is (ms): waiting, once he has risen, nothing moves but a blink every few seconds,
   * so the clock sleeps until the next one (docs/adr/doug-0060-animations.md). 0 while something moves.
   */
  still: number;
}

/**
 * `ms` since the card showed waiting; `decidedAt` when it was decided (null while it waits), `approved` how. Waiting he
 * peeks over the edge looking at its buttons; approved he smiles and hops (with confetti when `celebrate`); either way
 * he sinks back under the edge.
 */
export function approveFrame(
  ms: number,
  decidedAt: number | null,
  approved: boolean,
  celebrate = false,
  reduced = false,
): ApproveFrame {
  "worklet";
  const A = APPROVE;
  const low = A.height + A.size * 0.62;
  const up = A.height - 8;
  const x = A.width / 2;
  if (decidedAt === null || ms < decidedAt) {
    const y = reduced ? up : lerp(low, up, easeOut(seg(ms, 0, A.rise)));
    // Risen, he only blinks: until the next blink (or the decision, which wakes the clock) the frame stays.
    const still = reduced ? 0 : ms < A.rise ? 0 : nextBlinkIn(ms, 11);
    return {
      doug: pose(x, y, A.size),
      eyes: eyes("idle", 0.4, 0.7, idleBlink(ms, 11)),
      confetti: [],
      done: false,
      still,
    };
  }
  const t = ms - decidedAt;
  if (reduced) return { doug: pose(x, low, A.size), eyes: eyes(), confetti: [], done: true, still: 0 };
  const stay = approved ? A.stay : 0;
  const hop = approved ? -Math.sin(seg(t, 0, A.hop) * Math.PI) * 8 : 0;
  const sink = easeInOut(seg(t, stay, stay + A.sink));
  const confetti: ApproveFrame["confetti"] = [];
  if (approved && celebrate && t < A.confetti) {
    const u = t / 1000;
    const fade = 1 - seg(t, A.confetti - 400, A.confetti);
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + i;
      const v = 40 + ((i * 37) % 36);
      confetti.push({
        x: x + Math.cos(a) * v * u,
        y: up - 6 + Math.sin(a) * v * u + 60 * u * u,
        turn: ((i * 53) % 360) + u * 360,
        opacity: fade,
        light: i % 3 === 0,
      });
    }
  }
  return {
    doug: pose(x, lerp(up, low, sink) + hop, A.size),
    eyes: eyes(approved && t < stay ? "happy" : "idle"),
    confetti,
    done: t >= stay + A.sink && (!celebrate || t >= A.confetti),
    still: 0,
  };
}

/* ── 11. An app connected (a box 150 × 64): he pulls a cable to the app's tile beside the box ── */

export const PLUG = { width: 150, height: 64, size: 54, drawFrom: 300, drawTo: 1100, happyTo: 2600 } as const;

/** How much of the cable is drawn (0–1), whether it is plugged in, and him. */
export function plugFrame(
  ms: number,
  reduced = false,
): { cable: number; plugged: boolean; doug: DougPose; eyes: SceneEyes } {
  "worklet";
  const P = PLUG;
  const cable = reduced ? 1 : easeInOut(seg(ms, P.drawFrom, P.drawTo));
  const plugged = reduced || ms > P.drawTo + 100;
  return {
    cable,
    plugged,
    doug: pose(30, P.height / 2, P.size),
    eyes: eyes(plugged && ms < P.happyTo ? "happy" : "idle", plugged ? 0 : 1, 0, plugged ? idleBlink(ms, 4) : 0),
  };
}

/* ── 12. An agent made (a box 320 × 150): he carries its avatar in over his head and sets it down ── */

export const CARRY = {
  width: 320,
  height: 150,
  size: 54,
  floor: 144,
  walkTo: 1300,
  setFrom: 1500,
  setTo: 1900,
  leaveFrom: 2600,
  leaveTo: 3700,
  length: 3900,
} as const;

export interface CarryFrame {
  doug: DougPose;
  opacity: number;
  eyes: SceneEyes;
  /** The avatar's middle (box units) and how far it is set down (0 carried, 1 in its place). */
  avatar: { x: number; y: number; set: number };
  floor: number;
  done: boolean;
}

export function carryFrame(ms: number, reduced = false): CarryFrame {
  "worklet";
  const C = CARRY;
  const standing = C.floor - C.size * WALK.base;
  const middle = C.width / 2;
  const place = { x: middle, y: 34 };
  if (reduced)
    return {
      doug: pose(middle, standing, C.size),
      opacity: 0,
      eyes: eyes(),
      avatar: { ...place, set: 1 },
      floor: 0,
      done: ms > 1600,
    };
  let x = middle;
  let hop = 0;
  let rock = 0;
  let opacity = 1;
  if (ms < C.walkTo) {
    const s = step(ms / C.walkTo, 5);
    x = lerp(-40, middle, ms / C.walkTo);
    hop = s.hop;
    rock = s.rock;
    opacity = clamp01(ms / 200);
  } else if (ms > C.leaveFrom) {
    const k = seg(ms, C.leaveFrom, C.leaveTo);
    const s = step(k, 5);
    x = lerp(middle, C.width + 50, k);
    hop = s.hop;
    rock = s.rock;
    opacity = 1 - seg(ms, C.leaveTo - 200, C.leaveTo);
  }
  const y = standing - hop * 6;
  const set = easeInOut(seg(ms, C.setFrom, C.setTo));
  const carried = { x, y: y - C.size * 0.62 };
  return {
    doug: pose(x, y, C.size, rock),
    opacity,
    eyes: eyes(
      ms > C.setTo && ms < C.leaveFrom ? "happy" : "idle",
      ms < C.walkTo || ms > C.leaveFrom ? 1 : 0,
      ms > C.walkTo && ms < C.setFrom ? -0.7 : 0,
    ),
    avatar: { x: lerp(carried.x, place.x, set), y: lerp(carried.y, place.y, set), set },
    floor: 1 - 0.4 * hop,
    done: ms >= C.length,
  };
}

/* ── 13. A search with no result (a box 140 × 80): he looks around with a little lens, then shrugs ── */

export const SEEK = { width: 140, height: 80, size: 56, loop: 3800 } as const;

export function searchFrame(
  ms: number,
  reduced = false,
): { doug: DougPose; eyes: SceneEyes; lens: { x: number; y: number; side: number }; still: number } {
  "worklet";
  const S = SEEK;
  const x = S.width / 2;
  const y = S.height / 2 + 4;
  if (reduced)
    return { doug: pose(x, y, S.size), eyes: eyes("idle", 1, 0.2), lens: { x: x + 30, y: y + 2, side: 1 }, still: 0 };
  const t = ms % S.loop;
  const lookX = t < 500 ? 0 : t < 1100 ? -1 : t < 1700 ? 1 : 0;
  const shrug = t > 2100 && t < 2500 ? Math.sin(seg(t, 2100, 2500) * Math.PI) : 0;
  const side = lookX || 1;
  // Smooth motion only happens during the shrug (2100..2500 ms); everywhere else sleep until the next look change or blink.
  let still = 0;
  if (shrug === 0) {
    const nextEdge = t < 500 ? 500 : t < 1100 ? 1100 : t < 1700 ? 1700 : t <= 2100 ? 2100 : S.loop;
    const blinkIn = nextBlinkIn(t, 6);
    still = blinkIn === 0 ? 0 : Math.min(nextEdge - t, blinkIn);
  }
  return {
    doug: pose(x, y, S.size, 0, 1 + 0.1 * shrug, 1 - 0.1 * shrug),
    eyes: eyes(shrug > 0 ? "surprised" : "idle", lookX, 0.2, idleBlink(t, 6)),
    lens: { x: x + 30 * side, y: y + 2, side },
    still,
  };
}
