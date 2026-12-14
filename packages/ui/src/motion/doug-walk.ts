/**
 * The Doug walking into his tile (docs/adr/doug-0060-animations.md, addendum 2026-11-29): the opening of the apps and
 * the workspace switch, as pure functions of the time that the web's `DougStage`, the desktop's cover and the tests
 * all sample. Everything is in the tile's own units: the tile is the square from (0, 0) to (1, 1), its base the floor
 * he walks on.
 *
 * The opening: the tile pops; the old logo (his head upright, the front pose of the app icon) walks in from the left in
 * small rocking hops, crouches, jumps into the tile, lands with a squash and smiling eyes, then comes closer and turns
 * into the official logo (the peek pose). Outside the tile he is the green glass head; the part of him over the tile
 * is black (the renderers clip it by the tile), so he turns black exactly as he jumps in. In the logo he is 14% bigger
 * than the still icon, so the tile always crops him: no motion ever lifts him above his place by more than that.
 *
 * The switch loops: back to his whole self, a hop out to the right and a walk off; the tile turns like a door; he walks
 * in from the left, hops in and comes closer again.
 *
 * Either ends when its host is ready (`exitAt`), at any moment: nothing waits for the intro. Not yet in his place, he
 * flies into it (`FLY`), then the tile lifts and fades with the stage under it (`EXIT`).
 */
import { clamp01, type DougFaceName, idleBlink } from "./doug-face";

/** Where he is: his head's middle (tile units), its 120 box's size (tile units), his turn, and a squash about his base. */
export interface DougPose {
  x: number;
  y: number;
  size: number;
  turn: number;
  squashX: number;
  squashY: number;
}

export interface WalkFrame {
  /** The tile's scale about its middle (the pop), its width while it turns like a door, and its opacity. */
  tile: number;
  tileTurn: number;
  tileOpacity: number;
  /** The lime glow around the tile. */
  glow: number;
  /** Him, or nobody (the tile turning). */
  doug: DougPose | null;
  dougOpacity: number;
  /** How much of his green self outside the tile shows (0 once he is wholly in it: only the black, clipped). */
  outside: number;
  /** The light on the floor under him while he walks outside. */
  floor: number;
  face: DougFaceName;
  lookX: number;
  lookY: number;
  blink: number;
  /** The words under the tile (the name, the line). */
  words: number;
  /** The way out: the whole lifts (tile units, up is negative) and shrinks about the tile's middle. */
  lift: number;
  shrink: number;
  /** Landing on a logo elsewhere on the page (`Landing`): the whole moves this far (tile units) as it shrinks. */
  landX: number;
  landY: number;
  /** The stage behind (1 opaque, 0 the page showing through). */
  stage: number;
  /** Nothing moves any more: a renderer stops asking for frames. */
  done: boolean;
}

export const WALK = {
  /** The head's base below its middle, as a share of its size (the drawer's head reaches 102 of 120, placed by SOLTA). */
  base: 47.8 / 120,
  /** A step: how high each little hop goes (tile units), how far he rocks (degrees), how much he squashes landing. */
  stepHop: 0.08,
  rock: 7,
  stepSquash: 0.08,
  /** A jump: its length (ms) and how high it goes above the straight line (tile units), into the tile and out of it. */
  jumpMs: 420,
  jumpIn: 0.625,
  jumpOut: 0.536,
  /** Where he walks from and stops before jumping in, and where he lands out and walks off to (tile units). */
  start: -1.64,
  stop: -0.41,
  exitAt: 1.41,
  off: 2.64,
  /** He fades in as he starts walking and out as he walks off, this long. */
  fadeMs: 180,
  /** Ready before he is in his place: he flies into it this long, then the whole leaves in `exit`. */
  fly: 320,
  exit: 260,
  /** Reduced motion: he fades into the logo this fast, and the whole fades out once ready. */
  reducedIn: 200,
} as const;

/** The opening's moments (ms). */
export const OPENING = {
  pop: 300,
  walkFrom: 150,
  walkTo: 1050,
  steps: 5,
  jumpFrom: 1150,
  land: 1570,
  landMs: 180,
  closerFrom: 1900,
  closerTo: 2400,
  /** The words come in as he becomes the logo. */
  wordsFrom: 2300,
  wordsMs: 300,
  /** After this he waits (looks around, blinks, a small hop) until the host is ready. */
  waitFrom: 2800,
  waitLoop: 3600,
} as const;

/** The switch's moments (ms): one loop. */
export const SWITCH = {
  loop: 4100,
  backTo: 350,
  jumpOutTo: 770,
  walkOffTo: 1450,
  offSteps: 4,
  turnTo: 1850,
  walkInTo: 2650,
  inSteps: 5,
  land: 3070,
  closerFrom: 3350,
  closerTo: 3850,
  /** Where a page that loaded again starts it (it left before the load): walking in. */
  afterLoad: 1450,
} as const;

/** The old logo: his whole head upright in the tile (the app icon's front pose). */
export const FRONT: DougPose = { x: 0.5, y: 0.486, size: 0.824, turn: 0, squashX: 1, squashY: 1 };
/** How much bigger than the still logo he is in the animated one, and the point he grows about (near his eyes). */
export const BLEED = 1.14;
const GROW_AT = [0.6, 0.72] as const;
/** The official logo: the peek pose (`doug-icons.js` `PEEK`), grown by `BLEED` about `GROW_AT`. */
export const PEEK: DougPose = {
  x: GROW_AT[0] + BLEED * (0.64 - GROW_AT[0]),
  y: GROW_AT[1] + BLEED * (0.68 - GROW_AT[1]),
  size: 1.3 * BLEED,
  turn: -18,
  squashX: 1,
  squashY: 1,
};
/** The way out: how far the whole lifts and how small it gets. */
export const LIFT = -0.86;
export const LIFT_SHRINK = 0.7;

/*
 * Every function here is a worklet (the phone's launch runs them on the UI thread, ADR doug-0060 §2): helpers come
 * before their users, since Reanimated's plugin makes each one a `const` where it stands
 * (apps/mobile/test/motion-worklets.test.ts loads and calls them through that transform).
 */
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

export function lerpPose(a: DougPose, b: DougPose, t: number): DougPose {
  "worklet";
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    size: lerp(a.size, b.size, t),
    turn: lerp(a.turn, b.turn, t),
    squashX: lerp(a.squashX, b.squashX, t),
    squashY: lerp(a.squashY, b.squashY, t),
  };
}

/** His middle's height standing on the floor (the tile's base) at the old logo's size. */
const STANDING = 1 - FRONT.size * WALK.base;

/** The tile's pop: from 0.56 of its size past it and back, a spring settled by `OPENING.pop`. */
export function tilePop(ms: number): number {
  "worklet";
  const P = OPENING.pop;
  if (ms <= 0) return 0.56;
  if (ms >= P) return 1;
  const k = ms / P;
  const spring = 1 - Math.exp(-3.5 * k) * Math.cos(k * Math.PI * 1.7);
  return 0.56 + 0.44 * (spring + (1 - spring) * k * k * k);
}

/** A walk on the floor from `x0` to `x1` in `steps` little hops, rocking side to side; `ms` into it of `length`. */
export function walkPose(ms: number, length: number, x0: number, x1: number, steps: number) {
  "worklet";
  const k = clamp01(ms / length);
  const step = k * steps;
  const f = step % 1;
  const hop = Math.sin(f * Math.PI);
  const contact = f < 0.15 ? 1 - f / 0.15 : f > 0.9 ? (f - 0.9) / 0.1 : 0;
  const pose: DougPose = {
    x: lerp(x0, x1, k),
    y: STANDING - WALK.stepHop * hop,
    size: FRONT.size,
    turn: (Math.floor(step) % 2 ? 1 : -1) * WALK.rock * hop,
    squashX: 1 + WALK.stepSquash * contact,
    squashY: 1 - WALK.stepSquash * contact,
  };
  return { pose, floor: 1 - 0.4 * hop };
}

/** A jump along an arc from `a` to `b`, `apex` above the straight line, leaning `lean` degrees at its start. */
export function jumpPose(ms: number, a: DougPose, b: DougPose, apex: number, lean = -8): DougPose {
  "worklet";
  const k = clamp01(ms / WALK.jumpMs);
  const stretch = Math.sin(k * Math.PI) * 0.08;
  return {
    x: lerp(a.x, b.x, k),
    y: lerp(a.y, b.y, k) - apex * 4 * k * (1 - k),
    size: lerp(a.size, b.size, k),
    turn: lerp(lean, b.turn, k),
    squashX: 1 - stretch,
    squashY: 1 + stretch,
  };
}

/** A squash on landing, `k` 0 → 1. */
function landed(pose: DougPose, k: number): DougPose {
  "worklet";
  const s = Math.sin(clamp01(k) * Math.PI) * 0.1;
  return { ...pose, squashX: 1 + s, squashY: 1 - s };
}

function base(doug: DougPose | null): WalkFrame {
  "worklet";
  return {
    tile: 1,
    tileTurn: 1,
    tileOpacity: 1,
    glow: 0,
    doug,
    dougOpacity: 1,
    outside: 0,
    floor: 0,
    face: "idle",
    lookX: 0,
    lookY: 0,
    blink: 0,
    words: 1,
    lift: 0,
    landX: 0,
    landY: 0,
    shrink: 1,
    stage: 1,
    done: false,
  };
}

/** Waiting in the logo: looks left, right, blinks, then a small hop that never lifts him past the bleed. */
export function waitingFrame(ms: number): WalkFrame {
  "worklet";
  const t = (((ms % OPENING.waitLoop) + OPENING.waitLoop) % OPENING.waitLoop) / OPENING.waitLoop;
  const lookX =
    t < 0.08
      ? 0
      : t < 0.14
        ? -seg(t, 0.08, 0.14)
        : t < 0.3
          ? -1
          : t < 0.36
            ? lerp(-1, 1, seg(t, 0.3, 0.36))
            : t < 0.52
              ? 1
              : t < 0.58
                ? 1 - seg(t, 0.52, 0.58)
                : 0;
  const blink = t > 0.55 && t < 0.59 ? Math.sin(seg(t, 0.55, 0.59) * Math.PI) : 0;
  const dy =
    t < 0.64
      ? 0
      : t < 0.72
        ? 0.07 * Math.sin((seg(t, 0.64, 0.72) * Math.PI) / 2)
        : t < 0.8
          ? lerp(0.07, -0.025, easeInOut(seg(t, 0.72, 0.8)))
          : t < 0.86
            ? lerp(-0.025, 0, seg(t, 0.8, 0.86))
            : 0;
  return { ...base({ ...PEEK, y: PEEK.y + dy }), lookX, lookY: 0.25, blink };
}

/** The opening `ms` after it started, before the host is ready. */
export function openingIntro(ms: number): WalkFrame {
  "worklet";
  const O = OPENING;
  const pop = tilePop(ms);
  const glow = ms < 500 ? Math.sin(clamp01(ms / 500) * Math.PI) * 0.7 : 0;
  const words = clamp01((ms - O.wordsFrom) / O.wordsMs);
  const walkLength = O.walkTo - O.walkFrom;
  if (ms < O.walkFrom) return { ...base(null), tile: pop, glow, words };
  if (ms < O.jumpFrom) {
    const w = walkPose(Math.min(ms, O.walkTo) - O.walkFrom, walkLength, WALK.start, WALK.stop, O.steps);
    const crouch = ms < O.walkTo ? 0 : Math.sin(seg(ms, O.walkTo, O.jumpFrom) * Math.PI);
    return {
      ...base({ ...w.pose, squashX: w.pose.squashX + 0.1 * crouch, squashY: w.pose.squashY - 0.12 * crouch }),
      tile: pop,
      glow,
      words,
      dougOpacity: clamp01((ms - O.walkFrom) / WALK.fadeMs),
      outside: 1,
      floor: w.floor,
      lookX: crouch > 0 ? 0.6 : 1,
      lookY: crouch > 0 ? -1 : 0,
    };
  }
  if (ms < O.land) {
    const from = walkPose(walkLength, walkLength, WALK.start, WALK.stop, O.steps).pose;
    return {
      ...base(jumpPose(ms - O.jumpFrom, from, FRONT, WALK.jumpIn)),
      words,
      outside: 1,
      floor: 0.3,
      lookX: 0.3,
      lookY: -0.6,
    };
  }
  if (ms < O.closerFrom) {
    return {
      ...base(landed(FRONT, (ms - O.land) / O.landMs)),
      words,
      face: ms > O.land + O.landMs && ms < O.closerFrom - 40 ? "happy" : "idle",
      blink: idleBlink(ms, 3),
    };
  }
  if (ms < O.waitFrom) {
    return {
      ...base(lerpPose(FRONT, PEEK, easeInOut(seg(ms, O.closerFrom, O.closerTo)))),
      words,
      blink: idleBlink(ms, 3),
    };
  }
  return waitingFrame(ms - O.waitFrom);
}

/** The switch `ms` after it started (it loops), before the host is ready. */
export function switchLoop(ms: number): WalkFrame {
  "worklet";
  const S = SWITCH;
  const t = ((ms % S.loop) + S.loop) % S.loop;
  const blink = idleBlink(t, 5);
  const out = { x: WALK.exitAt, y: STANDING, size: FRONT.size, turn: 0, squashX: 1, squashY: 1 };
  if (t < S.backTo) return { ...base(lerpPose(PEEK, FRONT, easeInOut(seg(t, 0, S.backTo)))), blink };
  if (t < S.jumpOutTo) {
    const pose = jumpPose(t - S.backTo, FRONT, out, WALK.jumpOut, 8);
    return { ...base(pose), outside: 1, floor: 0.3, lookX: 1, lookY: -0.3, blink };
  }
  if (t < S.walkOffTo) {
    const w = walkPose(t - S.jumpOutTo, S.walkOffTo - S.jumpOutTo, WALK.exitAt, WALK.off, S.offSteps);
    return {
      ...base(w.pose),
      outside: 1,
      floor: w.floor,
      dougOpacity: clamp01((S.walkOffTo - t) / WALK.fadeMs),
      lookX: 1,
      blink,
    };
  }
  if (t < S.turnTo) {
    return {
      ...base(null),
      tileTurn: Math.max(0.12, Math.abs(Math.cos(easeInOut(seg(t, S.walkOffTo, S.turnTo)) * Math.PI))),
    };
  }
  if (t < S.walkInTo) {
    const w = walkPose(t - S.turnTo, S.walkInTo - S.turnTo, WALK.start, WALK.stop, S.inSteps);
    return {
      ...base(w.pose),
      outside: 1,
      floor: w.floor,
      dougOpacity: clamp01((t - S.turnTo) / WALK.fadeMs),
      lookX: 1,
      blink,
    };
  }
  if (t < S.land) {
    const from = walkPose(1, 1, WALK.start, WALK.stop, S.inSteps).pose;
    return {
      ...base(jumpPose(t - S.walkInTo, from, FRONT, WALK.jumpIn)),
      outside: 1,
      floor: 0.3,
      lookX: 0.3,
      lookY: -0.6,
    };
  }
  const glow = t < S.land + 480 ? Math.sin(seg(t, S.land, S.land + 480) * Math.PI) * 0.6 : 0;
  if (t < S.closerFrom) return { ...base(landed(FRONT, (t - S.land) / 180)), glow, face: "happy" };
  return { ...base(lerpPose(FRONT, PEEK, easeInOut(seg(t, S.closerFrom, S.closerTo)))), glow, blink };
}

/**
 * Where the way out lands instead of lifting and fading: a logo elsewhere on the page (the sidebar's), as the offset of
 * its middle from the tile's middle and its size against the tile's (tile units). The stage thins under the flight and
 * the logo arrives whole, so the page's own logo takes over without a seam.
 */
export interface Landing {
  x: number;
  y: number;
  scale: number;
}
/** The flight onto a logo. */
export const LAND_MS = 420;

/** Whether he is in his place (the logo, at rest) in this frame: the way out needs no flight then. */
function inPlace(f: WalkFrame) {
  "worklet";
  return (
    f.doug !== null && f.outside === 0 && Math.abs(f.doug.size - PEEK.size) < 1e-6 && f.tile === 1 && f.tileTurn === 1
  );
}

/**
 * The way out from `at` (the frame when the host was ready), `ms` after it: the flight into his place when he wasn't in
 * it, then the lift and fade. `exitLength` says how long the whole is.
 */
export function leaving(at: WalkFrame, ms: number, land?: Landing | null): WalkFrame {
  "worklet";
  const fly = inPlace(at) ? 0 : WALK.fly;
  if (ms < fly) {
    const k = easeInOut(clamp01(ms / fly));
    return {
      ...at,
      tile: lerp(at.tile, 1, k),
      tileTurn: lerp(at.tileTurn, 1, k),
      glow: at.glow * (1 - k),
      doug: lerpPose(at.doug ?? PEEK, PEEK, k),
      dougOpacity: at.doug ? lerp(at.dougOpacity, 1, k) : k,
      outside: at.outside * (1 - k),
      floor: at.floor * (1 - k),
      face: "idle",
      lookX: at.lookX * (1 - k),
      lookY: at.lookY * (1 - k),
      blink: 0,
      words: Math.max(at.words, k),
    };
  }
  if (land) {
    const k = clamp01((ms - fly) / LAND_MS);
    const e = easeInOut(k);
    return {
      ...base(PEEK),
      landX: land.x * e,
      landY: land.y * e,
      shrink: lerp(1, land.scale, e),
      words: (inPlace(at) ? at.words : 1) * (1 - clamp01(k * 4)),
      stage: 1 - easeOut(clamp01((ms - fly - 60) / (LAND_MS - 60))),
      done: k >= 1,
    };
  }
  const k = clamp01((ms - fly) / WALK.exit);
  const e = easeInOut(k);
  const fade = clamp01((ms - fly - 70) / (WALK.exit - 70));
  return {
    ...base(PEEK),
    lift: LIFT * e,
    shrink: lerp(1, LIFT_SHRINK, e),
    tileOpacity: 1 - e,
    dougOpacity: 1 - e,
    words: (inPlace(at) ? at.words : 1) * (1 - clamp01(k * 3)),
    stage: 1 - easeOut(fade),
    done: k >= 1,
  };
}

/** How long the way out from `at` takes (ms), landing on a logo or not. */
export function exitLength(at: WalkFrame, landing = false) {
  "worklet";
  return (inPlace(at) ? 0 : WALK.fly) + (landing ? LAND_MS : WALK.exit);
}

/** Reduced motion: the logo fades in, stays still, and the whole fades out once ready. */
function reducedFrame(ms: number, exitAt: number | null, words: number): WalkFrame {
  "worklet";
  const out = exitAt === null ? 0 : clamp01((ms - exitAt) / WALK.exit);
  return {
    ...base(PEEK),
    dougOpacity: clamp01(ms / WALK.reducedIn) * (1 - out),
    tileOpacity: 1 - out,
    words: words * (1 - out),
    stage: 1 - out,
    done: exitAt === null ? ms >= WALK.reducedIn : out >= 1,
  };
}

/**
 * The opening's frame `ms` after it started. `exitAt`: when the host was ready (null while it isn't). `skip`: shown
 * again over a page already open (a reload): the logo is there at once, waiting.
 */
export function openingFrame(
  ms: number,
  exitAt: number | null,
  reduced: boolean,
  skip = false,
  land?: Landing | null,
): WalkFrame {
  "worklet";
  if (reduced) return reducedFrame(skip ? Math.max(ms, WALK.reducedIn) : ms, exitAt, 1);
  const at = (t: number) => (skip ? waitingFrame(t) : openingIntro(t));
  if (exitAt === null || ms < exitAt) return at(ms);
  return leaving(at(exitAt), ms - exitAt, land);
}

/** The switch's frame `ms` after it started, `from` into its loop (a page that loaded again starts walking in). */
export function switchFrame(ms: number, exitAt: number | null, reduced: boolean, from = 0): WalkFrame {
  "worklet";
  if (reduced) return reducedFrame(ms, exitAt, 1);
  if (exitAt === null || ms < exitAt) return switchLoop(ms + from);
  return leaving(switchLoop(exitAt + from), ms - exitAt);
}
