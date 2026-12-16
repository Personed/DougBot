import { type Box, center, type Point } from "./geometry";
import { resolveEnd } from "./store";
import type { ArrowAnchor, ShapeView } from "./types";

/**
 * Where an arrow really runs (ADR 0281): an end bound to a shape sits on its border, at its anchor when it has one
 * and, without one, where a fan of parallel arrows or a loop back into the same shape asks for a distinct side — so
 * two arrows between the same shapes never share one line, and an arrow from a shape to itself is a loop around it
 * rather than a point. Documents saved before anchors have none: a single arrow between two shapes resolves exactly
 * as it always did, border to border along the centers.
 */

/** An arrow's line as every app draws it, with what a loop or a fanned curve needs besides its ends. */
export interface ArrowLineInfo {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Outward unit vectors at the border ends (which way the line leaves and re-enters its shapes). */
  n1?: Point;
  n2?: Point;
  /** Both ends on one shape: draw a loop bulging along the normals instead of the line. */
  loop?: boolean;
  /** How far the loop bulges out, in world units. */
  bulge?: number;
  /** Where along the path its label sits (0 to 1); fanned arrows stagger theirs so the plates never stack. */
  labelT?: number;
}

function unit(dx: number, dy: number): Point {
  const len = Math.hypot(dx, dy);
  return len > 1e-9 ? { x: dx / len, y: dy / len } : { x: 1, y: 0 };
}

/** A few units of air between a shape and an arrow's end, as the canvas always drew it. */
const END_GAP = 6;

/** Where the ray from a box's center through `through` leaves the box (a little outside it), and the way it points there. */
function borderPoint(box: Box, through: Point): { point: Point; normal: Point } {
  const c = center(box);
  const dx = through.x - c.x;
  const dy = through.y - c.y;
  if (dx === 0 && dy === 0) return { point: c, normal: { x: 1, y: 0 } };
  const tx = dx === 0 ? Number.POSITIVE_INFINITY : Math.abs(box.w / 2 / dx);
  const ty = dy === 0 ? Number.POSITIVE_INFINITY : Math.abs(box.h / 2 / dy);
  const t = Math.min(tx, ty, 1);
  const normal = unit(dx, dy);
  // The air applies when the way out is real (the target outside or on the border), as it always was.
  const gap = t < 1 || Math.min(tx, ty) === 1 ? END_GAP : 0;
  return { point: { x: c.x + dx * t + normal.x * gap, y: c.y + dy * t + normal.y * gap }, normal };
}

/** The border point an anchor names: the box fraction ray-cast from the center onto the border. */
function anchorPoint(box: Box, anchor: ArrowAnchor): { point: Point; normal: Point } {
  return borderPoint(box, { x: box.x + anchor.x * box.w, y: box.y + anchor.y * box.h });
}

/** The shape id an end binds to, when it does. */
function boundShape(end: ShapeView["from"]): string | null {
  return end && "shape" in end ? end.shape : null;
}

/**
 * The arrows sharing one's pair of shapes, in a stable order (by id): two arrows between the same shapes either way,
 * or loops on one shape. Fanning and loops are deterministic for everyone in the room because they come from the
 * document, never from who draws first.
 */
export function parallelArrows(arrow: ShapeView, shapes: readonly ShapeView[]): ShapeView[] {
  const a = boundShape(arrow.from);
  const b = boundShape(arrow.to);
  if (!a || !b) return [arrow];
  const key = (x: string, y: string) => (x < y ? `${x}${y}` : `${y}${x}`);
  const mine = key(a, b);
  const out = shapes.filter((s) => {
    if (s.type !== "arrow") return false;
    const sa = boundShape(s.from);
    const sb = boundShape(s.to);
    return sa && sb && key(sa, sb) === mine;
  });
  return out.sort((x, y) => (x.id < y.id ? -1 : 1));
}

/** A fan's lanes stay inside the middle 70% of a side: never on the corners, never two on one spot. */
const FAN_MIN = 0.15;
const FAN_MAX = 0.85;
const FAN_STEP_MAX = 0.24;

/** A fanned anchor for arrow `index` of `count` between two boxes: spread along the facing sides, symmetric — the step shrinks as the fan grows, so even the widest fan (24 connections) keeps every lane distinct. */
function fanAnchor(count: number, index: number, horizontal: boolean, side: 0 | 1): ArrowAnchor {
  const step = count > 1 ? Math.min(FAN_STEP_MAX, (FAN_MAX - FAN_MIN) / (count - 1)) : 0;
  const spread = count > 1 ? (index - (count - 1) / 2) * step : 0;
  const at = Math.min(FAN_MAX, Math.max(FAN_MIN, 0.5 + spread));
  return horizontal ? { x: side, y: at } : { x: at, y: side };
}

/** A loop's default ends: out the shape's right side, back in at its bottom — a loop around its bottom-right corner. */
const LOOP_START: ArrowAnchor = { x: 1, y: 0.5 };
const LOOP_END: ArrowAnchor = { x: 0.5, y: 1 };

/**
 * An arrow's line now, bound ends following their shapes (ADR 0281): anchors first; a loop's own ends when both bind
 * one shape; a fan of parallel arrows spread along the facing sides; a single arrow between two shapes as it always
 * was, center-exit toward the other end. Null when an end's shape is gone.
 */
export function resolveArrowLine(
  arrow: ShapeView,
  byId: ReadonlyMap<string, ShapeView>,
  shapes?: readonly ShapeView[],
): ArrowLineInfo | null {
  if (arrow.type !== "arrow" || !arrow.from || !arrow.to) return null;
  const fromBox = resolveEnd(arrow.from, byId);
  const toBox = resolveEnd(arrow.to, byId);
  if (!fromBox || !toBox) return null;
  const fromId = boundShape(arrow.from);
  const toId = boundShape(arrow.to);
  const loop = Boolean(fromId && fromId === toId);
  const anchorFrom = "shape" in arrow.from ? arrow.from.anchor : undefined;
  const anchorTo = "shape" in arrow.to ? arrow.to.anchor : undefined;

  if (loop) {
    const box = fromBox as Box;
    const start = anchorPoint(box, anchorFrom ?? LOOP_START);
    const end = anchorPoint(box, anchorTo ?? LOOP_END);
    const bulge = Math.min(144, Math.max(48, Math.min(box.w, box.h) * 0.75));
    return {
      x1: start.point.x,
      y1: start.point.y,
      x2: end.point.x,
      y2: end.point.y,
      n1: start.normal,
      n2: end.normal,
      loop: true,
      bulge,
    };
  }

  const fan = shapes ? parallelArrows(arrow, shapes) : [arrow];
  const index = Math.max(
    0,
    fan.findIndex((s) => s.id === arrow.id),
  );
  const count = fan.length;
  const mid = (end: Box | Point): Point => ("w" in end ? center(end) : { x: end.x, y: end.y });
  const ca = mid(fromBox);
  const cb = mid(toBox);
  const startRes = (() => {
    if (!("w" in fromBox)) return { point: fromBox as Point, normal: unit(cb.x - ca.x, cb.y - ca.y) };
    if (anchorFrom) return anchorPoint(fromBox, anchorFrom);
    if (count > 1) {
      const horizontal = Math.abs(cb.x - ca.x) >= Math.abs(cb.y - ca.y);
      const side = (horizontal ? (cb.x >= ca.x ? 1 : 0) : cb.y >= ca.y ? 1 : 0) as 0 | 1;
      return anchorPoint(fromBox, fanAnchor(count, index, horizontal, side));
    }
    return borderPoint(fromBox, cb);
  })();
  const endRes = (() => {
    if (!("w" in toBox)) return { point: toBox as Point, normal: unit(ca.x - cb.x, ca.y - cb.y) };
    if (anchorTo) return anchorPoint(toBox, anchorTo);
    if (count > 1) {
      const horizontal = Math.abs(cb.x - ca.x) >= Math.abs(cb.y - ca.y);
      const side = (horizontal ? (cb.x >= ca.x ? 0 : 1) : cb.y >= ca.y ? 0 : 1) as 0 | 1;
      return anchorPoint(toBox, fanAnchor(count, index, horizontal, side));
    }
    return borderPoint(toBox, ca);
  })();
  return {
    x1: startRes.point.x,
    y1: startRes.point.y,
    x2: endRes.point.x,
    y2: endRes.point.y,
    n1: startRes.normal,
    n2: endRes.normal,
    labelT: count > 1 ? Math.min(0.75, Math.max(0.25, 0.5 + (index - (count - 1) / 2) * 0.18)) : undefined,
  };
}
