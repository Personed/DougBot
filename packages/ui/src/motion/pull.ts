/**
 * Pull to refresh with the Doug (docs/adr/doug-0060-animations.md): where he is and what face he makes for how far the
 * list is pulled and whether it is reloading. Pure, worklet-marked: the phone runs it on the UI thread from the
 * scroll's offset, the tests and the preview scripts call it directly.
 *
 * As the list is pulled he rises from behind its top edge in step with the finger, eyes opening wider; past the
 * threshold he is all the way up, surprised. Reloading, he looks left and right and bobs. Done, he smiles for a moment
 * and slides back down behind the edge. With reduced motion he only fades: in with the pull, out when done.
 */
import { type DougFaceName, thinkingLook } from "./doug-face";

/** How far a pull goes before he is all the way up (points); iOS's own threshold is about here. */
export const PULL_ARM = 72;
/** The gap a reload holds open (the refresh control's height). */
export const PULL_HOLD = 60;
/** His head's side in the gap. */
export const PULL_HEAD = 40;
/**
 * Room kept above his box under the top bar (his drawing leaves another 4 of its own), and between his box and the
 * list's edge when he is all the way up: at the held gap (60) he sits centered, about 16 above and 12 below.
 */
export const PULL_TOP_ROOM = 2;
export const PULL_BOTTOM_ROOM = 8;
/**
 * How tall the soft fade is that takes him into the list's edge: fully there above it, gone at the edge. He comes out
 * from behind the edge through it; there is never a hard cut.
 */
export const PULL_FADE = 14;

/**
 * A scroll offset as the pull reads it: a finite number or 0. A scroll view can be handed a non-finite offset for a
 * frame (a layout that hasn't settled, a bounce at an inset), and a `NaN` that reached a Skia transform or a path threw
 * on the UI thread, which the phone app dies from.
 */
export function finiteOr(v: number, fallback = 0): number {
  "worklet";
  return Number.isFinite(v) ? v : fallback;
}

/**
 * Where his box's top is, in points under the gap's top, for a pull `depth` (the list's edge is at `depth`) and how
 * far he is out (`rise`, 0 behind the edge … 1 all the way up). He rides on the list's edge and comes out only as far
 * as the gap has room: never above the top bar, whatever the pull.
 */
export function pullHeadTop(depth: number, rise: number): number {
  "worklet";
  const d = finiteOr(depth);
  const r = finiteOr(rise);
  const room = d - PULL_TOP_ROOM;
  const out = room <= 0 ? 0 : room >= PULL_HEAD + PULL_BOTTOM_ROOM ? PULL_HEAD + PULL_BOTTOM_ROOM : room;
  return d - out * (r < 0 ? 0 : r > 1 ? 1 : r);
}

/**
 * The fade's alpha at `y` points under the gap's top, for the list's edge at `edge`: 1 above the band, 0 at the edge
 * and under it (the preview scripts and the tests; the phone draws it as a gradient mask).
 */
export function pullFadeAlpha(y: number, edge: number): number {
  "worklet";
  const at = finiteOr(y);
  const to = finiteOr(edge);
  if (at >= to) return 0;
  if (at <= to - PULL_FADE) return 1;
  const k = (to - at) / PULL_FADE;
  return k * k * (3 - 2 * k);
}
/** How long he smiles once it reloaded, before the list closes over him. */
export const PULL_DONE_MS = 480;
/** The loop while it reloads: one look left and right. */
export const PULL_LOOP_MS = 1100;

export type PullPhase = "rest" | "pulling" | "armed" | "refreshing" | "done";

/**
 * The phase from what the screen knows: the pull's depth (points past the top, 0 at rest), whether it reloads, and
 * how long ago it finished (null when it hasn't just finished).
 */
export function pullPhase(depth: number, refreshing: boolean, doneAgo: number | null): PullPhase {
  "worklet";
  if (refreshing) return "refreshing";
  if (doneAgo !== null && Number.isFinite(doneAgo) && doneAgo < PULL_DONE_MS) return "done";
  const d = finiteOr(depth);
  if (d <= 0.5) return "rest";
  return d >= PULL_ARM ? "armed" : "pulling";
}

/** How far up he is for a pull (0 hidden, 1 all the way): eased so the first points of pull already show him. */
export function pullRise(depth: number): number {
  "worklet";
  const d = finiteOr(depth);
  const p = d <= 0 ? 0 : d >= PULL_ARM ? 1 : d / PULL_ARM;
  return 1 - (1 - p) * (1 - p);
}

export interface PullPose {
  /** How far out of what the gap allows (`pullHeadTop`): 0 behind the edge, 1 as far up as there is room. */
  rise: number;
  opacity: number;
  face: DougFaceName;
  lookX: number;
  lookY: number;
  /** How wide his eyes are (1 at rest). */
  open: number;
  /** Points up or down on top of the rise (the reload's bob). */
  bob: number;
}

/**
 * His pose at a moment: `ms` is the time in the phase (the reload's loop, the smile's moment). Reduced motion keeps
 * him still and only fades.
 */
export function pullPose(phase: PullPhase, depth: number, ms: number, reduced: boolean): PullPose {
  "worklet";
  if (phase === "rest") return { rise: 0, opacity: 0, face: "idle", lookX: 0, lookY: 0, open: 1, bob: 0 };
  // The clock is read as a number whatever a frame handed over: a NaN here reached an eye's path and a transform.
  ms = finiteOr(ms);
  if (reduced) {
    const shown = phase === "pulling" ? pullRise(depth) : phase === "done" ? 1 - ms / PULL_DONE_MS : 1;
    return {
      rise: 1,
      opacity: shown < 0 ? 0 : shown,
      face: phase === "done" ? "happy" : "idle",
      lookX: 0,
      lookY: 0,
      open: 1,
      bob: 0,
    };
  }
  if (phase === "pulling" || phase === "armed") {
    // Out as far as the gap lets him (`pullHeadTop`); how far along the pull is drives his eyes.
    const along = pullRise(depth);
    // The eyes open wider over the last third of the pull, and look up to where he is going.
    const near = along < 0.66 ? 0 : (along - 0.66) / 0.34;
    return {
      rise: 1,
      opacity: 1,
      face: phase === "armed" ? "surprised" : "idle",
      lookX: 0,
      lookY: -0.6 * along,
      open: 1 + 0.18 * near,
      bob: 0,
    };
  }
  if (phase === "refreshing") {
    const a = (ms / PULL_LOOP_MS) * 2 * Math.PI;
    const look = thinkingLook(ms);
    return {
      rise: 1,
      opacity: 1,
      face: "idle",
      lookX: Math.sin(a),
      lookY: look.lookY * 0.4,
      open: 1,
      bob: 1.6 * Math.sin(a * 2),
    };
  }
  // Done: a smile, then down behind the edge over the last 40% of the moment.
  const k = ms / PULL_DONE_MS;
  const down = k < 0.6 ? 0 : (k - 0.6) / 0.4;
  return { rise: 1 - down * down, opacity: 1, face: "happy", lookX: 0, lookY: 0, open: 1, bob: 0 };
}

/**
 * Whether the screen keeps the list open after its reload ended (so the smile is seen): the reload itself, or the
 * smile's moment after it. Off where he isn't drawn (Android keeps the system's wheel).
 */
export function holdsOpen(refreshing: boolean, doneAgo: number | null, withDoug: boolean): boolean {
  if (refreshing) return true;
  return withDoug && doneAgo !== null && doneAgo < PULL_DONE_MS;
}

/** The hop when the pull catches (the reload starts): up and back over 260 ms, as a share of a few points. */
export const HOP_MS = 260;
export function hop(ms: number): number {
  "worklet";
  if (ms < 0 || ms > HOP_MS) return 0;
  return Math.sin((ms / HOP_MS) * Math.PI);
}
