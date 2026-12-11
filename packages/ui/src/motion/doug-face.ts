/**
 * The Doug's face as numbers, for everything that moves him (docs/adr/doug-0060-animations.md): the phone's
 * `DougFace` (Skia, on the UI thread), the web's `DougFace` (SVG) and the scripts that render the motion previews all
 * draw his eyes from here, so a blink is the same blink everywhere.
 *
 * His eyes are the identity's (`talos-avatar.js`, `olhosDoDoug`): two white pills, and every face he makes is a
 * change of their shape. Here each eye is one stroked quadratic curve with round caps: a pill is a short straight
 * stroke as wide as the pill, a smile a bent thin one, closed a flat one. A face changes behind a quick squash (the eye
 * closes, the shape swaps, it opens), the way a cartoon blinks into a new look, so nothing ever morphs through an odd
 * shape. Pure functions with no dependency, marked as worklets so Reanimated runs them on the UI thread.
 */

/**
 * Helpers first: Reanimated's worklets Babel plugin turns every `"worklet"` function into a `const` made where it
 * stands, capturing what it calls at that moment. A worklet calling one defined below it gets nothing (`undefined` on
 * the phone, a crash at load on the web), so in these files a helper always comes before its users
 * (apps/mobile/test/motion-worklets.test.ts loads and calls them through that transform).
 */
export function clamp01(v: number): number {
  "worklet";
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** The faces a caller asks for. `blink` is a moment, not a face: `blinkAmount` drives it. */
export type DougFaceName = "idle" | "lookLeft" | "lookRight" | "happy" | "thinking" | "sleeping" | "surprised" | "wink";

export const DOUG_FACES: readonly DougFaceName[] = [
  "idle",
  "lookLeft",
  "lookRight",
  "happy",
  "thinking",
  "sleeping",
  "surprised",
  "wink",
];

/**
 * One eye in the head's own drawing (the drawer's inner coordinates, before its `SOLTA` placement): the stroke runs
 * from `center − half` to `center + half`, bent toward `bend` (the curve's control point, from the middle), `width`
 * wide.
 */
export interface EyeShape {
  x: number;
  y: number;
  hx: number;
  hy: number;
  bx: number;
  by: number;
  width: number;
}

/** Where his eyes sit in the drawer (`olhosDoDoug`): the two columns and their line. */
export const EYE_X = [46.6, 73.2] as const;
export const EYE_Y = 69.6;
/** How far a look moves them sideways (the drawer's `de-lado`), and up or down. */
export const LOOK_X = 4.4;
export const LOOK_Y = 3;

/** The pill: 11 wide, 20.8 tall, leaning 5° (the drawer's resting eye). */
const PILL_W = 11;
const PILL_HALF = (20.8 - PILL_W) / 2;
const LEAN = (-5 * Math.PI) / 180;

/** An eye's shape for a face, `i` 0 for the left eye, 1 for the right. */
export function eyeShape(face: DougFaceName, i: number): EyeShape {
  "worklet";
  const x = i === 0 ? EYE_X[0] : EYE_X[1];
  const y = EYE_Y;
  // The resting pill, leaning as the drawer's (rotate(-5) about its middle).
  const pill = (cx: number, cy: number, w: number, half: number, lean: number): EyeShape => ({
    x: cx,
    y: cy,
    hx: -half * Math.sin(lean),
    hy: half * Math.cos(lean),
    bx: 0,
    by: 0,
    width: w,
  });
  // The drawer's `sorri`: from (x − 7.4, y + 4.4) through a control 15.2 above to (x + 7.4, y + 4.4), 5.8 wide.
  const smile: EyeShape = { x, y: y + 4.4, hx: 7.4, hy: 0, bx: 0, by: -15.2, width: 5.8 };
  if (face === "happy") return smile;
  if (face === "wink") return i === 1 ? smile : pill(x, y, PILL_W, PILL_HALF, LEAN);
  // Closed: the drawer's 18 × 6.8 flat pill, a little low.
  if (face === "sleeping") return { x, y: y + 1.3, hx: (18 - 6.8) / 2, hy: 0, bx: 0, by: 0, width: 6.8 };
  // Round and bigger (the drawer's 8.4 × 10.6 ellipse, as a pill that wide).
  if (face === "surprised") return pill(x, y - 1, 16.8, (21.2 - 16.8) / 2, 0);
  // Aside and a little squeezed, looking at the work (the drawer's `de-lado`), up toward the thought.
  if (face === "thinking") return pill(x + LOOK_X, y - 1.2, PILL_W, (14.6 - PILL_W) / 2, 0);
  if (face === "lookLeft") return pill(x - LOOK_X, y + 1.2, PILL_W, (14.6 - PILL_W) / 2, 0);
  if (face === "lookRight") return pill(x + LOOK_X, y + 1.2, PILL_W, (14.6 - PILL_W) / 2, 0);
  return pill(x, y, PILL_W, PILL_HALF, LEAN);
}

/** What moves the eyes on top of the face: the look (−1…1 each way), how wide open (1 at rest), the blink (0…1). */
export interface EyeMotion {
  lookX: number;
  lookY: number;
  open: number;
  /** 0 open, 1 shut: a squash about the eye's middle. */
  blink: number;
}

export const EYES_AT_REST: EyeMotion = { lookX: 0, lookY: 0, open: 1, blink: 0 };

/** How flat a shut eye gets (a thin line, never nothing). */
export const SHUT = 0.1;

/**
 * The stroke to draw for one eye: the curve's three points and its width, plus the vertical squash about the eye's
 * middle (`squash`, 1 open). Sleeping and smiling eyes don't follow the look: they are closed.
 */
export interface EyeStroke {
  x0: number;
  y0: number;
  cx: number;
  cy: number;
  x1: number;
  y1: number;
  width: number;
  /** The middle the squash is about. */
  mx: number;
  my: number;
  squash: number;
}

/**
 * A value read as a number, or `fallback`: a shared value can hold a `NaN` for a frame (a scroll offset that didn't
 * settle), and a `NaN` in a point here became one in the Skia path built from this stroke, which threw on the UI
 * thread (the crash of TestFlight build 57, ADR 0104's addendum).
 */
function num(v: number, fallback: number): number {
  "worklet";
  return Number.isFinite(v) ? v : fallback;
}

export function eyeStroke(shape: EyeShape, m: EyeMotion): EyeStroke {
  "worklet";
  const closed = shape.hy === 0 && shape.hx !== 0;
  const lookX = num(m.lookX, 0);
  const lookY = num(m.lookY, 0);
  const open = num(m.open, 1);
  const dx = closed ? 0 : LOOK_X * lookX;
  const dy = closed ? 0 : LOOK_Y * lookY;
  const k = closed ? 1 : open < 0 ? 0 : open;
  const mx = shape.x + dx;
  const my = shape.y + dy;
  return {
    x0: mx - shape.hx * k,
    y0: my - shape.hy * k,
    cx: mx + shape.bx * k,
    cy: my + shape.by * k,
    x1: mx + shape.hx * k,
    y1: my + shape.hy * k,
    width: shape.width * k,
    mx,
    my,
    squash: 1 - (1 - SHUT) * clamp01(m.blink),
  };
}

/** One eye as an SVG path (`d`), squash applied to the points (the web and the preview scripts). */
export function eyePathD(s: EyeStroke): string {
  const y = (v: number) => s.my + (v - s.my) * s.squash;
  const r = (v: number) => Math.round(v * 100) / 100;
  return `M${r(s.x0)} ${r(y(s.y0))}Q${r(s.cx)} ${r(y(s.cy))} ${r(s.x1)} ${r(y(s.y1))}`;
}

/**
 * The squash of a face change at `p` (0 → 1): the eye closes over the first half, the new shape opens over the
 * second. `swapped` says which shape to draw.
 */
export function faceSwap(p: number): { blink: number; swapped: boolean } {
  "worklet";
  const k = clamp01(p);
  return k < 0.5 ? { blink: k * 2, swapped: false } : { blink: 2 - k * 2, swapped: true };
}

/**
 * When he blinks on his own while idle: every 2.6 to 5.4 s, now and then twice in a row. Deterministic from `seed`
 * so two faces on one screen never blink together. Returns the blink (0…1) at `ms`.
 */
export const BLINK_MS = 140;
export function idleBlink(ms: number, seed: number): number {
  "worklet";
  const period = 2600 + (Math.abs(Math.sin(seed * 12.9898) * 43758.5453) % 1) * 2800;
  const t = (ms + seed * 997) % period;
  const one = (u: number) => (u < 0 || u > BLINK_MS ? 0 : Math.sin((u / BLINK_MS) * Math.PI));
  const twice = Math.floor((ms + seed * 997) / period) % 3 === 1;
  return Math.max(one(t), twice ? one(t - BLINK_MS - 90) : 0);
}

/** The thinking look's slow drift: the eyes go up and side to side, around 2.4 s a loop. */
export function thinkingLook(ms: number): { lookX: number; lookY: number } {
  "worklet";
  const a = (ms / 2400) * 2 * Math.PI;
  return { lookX: 0.35 * Math.sin(a), lookY: -0.5 + 0.15 * Math.cos(a * 2) };
}

/** Sleeping: a slow breath (the head sinks and rises a point), 3.2 s. */
export function sleepBreath(ms: number): number {
  "worklet";
  return 0.5 - 0.5 * Math.cos((ms / 3200) * 2 * Math.PI);
}

/**
 * Where the eyes are drawn inside a picture of the Doug, as SVG transform steps from the picture's box to the
 * drawer's inner coordinates: the head alone (`head`, upright in a 120 box) or the official logo (`logo`, the peeking
 * head in the 1024 icon, `doug-icons.js` `PEEK`).
 */
export type DougArt = "head" | "logo";

/** The drawer's placement of the loose head in its 120 box (`SOLTA`). */
export const SOLTA = { tx: -10.8, ty: -12.57, scale: 1.18 } as const;
/** The logo: the icon's side, and the peeking head's place in it (`doug-icons.js` `PEEK`). */
export const ICON_SIDE = 1024;
export const PEEK = { scale: 1.3, x: 0.64, y: 0.68, degrees: -18 } as const;

export interface ArtFrame {
  /** The box the art is drawn in (120 for the head, 1024 for the logo). */
  box: number;
  /** translate(tx ty) rotate(deg) scale(k) translate(-60 -60), then SOLTA. */
  tx: number;
  ty: number;
  degrees: number;
  k: number;
}

export function artFrame(art: DougArt): ArtFrame {
  "worklet";
  if (art === "logo") {
    return {
      box: ICON_SIDE,
      tx: ICON_SIDE * PEEK.x,
      ty: ICON_SIDE * PEEK.y,
      degrees: PEEK.degrees,
      k: (ICON_SIDE * PEEK.scale) / 120,
    };
  }
  return { box: 120, tx: 60, ty: 60, degrees: 0, k: 1 };
}

/** The same frame as an SVG `transform` (the preview scripts and the web). */
export function artTransform(art: DougArt): string {
  const f = artFrame(art);
  return `translate(${f.tx} ${f.ty}) rotate(${f.degrees}) scale(${f.k}) translate(-60 -60) translate(${SOLTA.tx} ${SOLTA.ty}) scale(${SOLTA.scale})`;
}
