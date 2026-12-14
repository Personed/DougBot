import type { ScreenHitRect, ScreenHitTarget } from "../host/types";

export type Point = Pick<ScreenHitRect, "x" | "y">;
export type Size = Pick<ScreenHitRect, "width" | "height">;
export interface Pin {
  id: string;
  hit: ScreenHitTarget;
}

export const MAX_PINS = 5;
const EDGE = 12;
const GAP = 12;

export function region(start: Point, end: Point): ScreenHitRect | null {
  const width = Math.abs(end.x - start.x);
  const height = Math.abs(end.y - start.y);
  if (width < 16 || height < 16) return null;
  return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width, height };
}

export function contains(rect: ScreenHitRect, point: Point): boolean {
  return point.x >= rect.x && point.x < rect.x + rect.width && point.y >= rect.y && point.y < rect.y + rect.height;
}

export function inView(point: Point, panel: Size, viewport: Size): Point {
  const fit = (value: number, room: number) => Math.round(Math.max(EDGE, Math.min(value, room - EDGE)));
  return { x: fit(point.x, viewport.width - panel.width), y: fit(point.y, viewport.height - panel.height) };
}

export function placePanel(targets: ScreenHitRect[], panel: Size, viewport: Size): Point {
  const anchor = targets.at(-1);
  if (!anchor) return inView({ x: (viewport.width - panel.width) / 2, y: viewport.height * 0.22 }, panel, viewport);
  const centerX = anchor.x + (anchor.width - panel.width) / 2;
  const centerY = anchor.y + (anchor.height - panel.height) / 2;
  const choices = [
    { x: centerX, y: anchor.y + anchor.height + GAP },
    { x: centerX, y: anchor.y - panel.height - GAP },
    { x: anchor.x + anchor.width + GAP, y: centerY },
    { x: anchor.x - panel.width - GAP, y: centerY },
  ];
  const overlap = (point: Point) =>
    targets.reduce((area, rect) => {
      const width = Math.min(point.x + panel.width, rect.x + rect.width + GAP) - Math.max(point.x, rect.x - GAP);
      const height = Math.min(point.y + panel.height, rect.y + rect.height + GAP) - Math.max(point.y, rect.y - GAP);
      return area + Math.max(0, width) * Math.max(0, height);
    }, 0);
  return choices
    .map((point) => inView(point, panel, viewport))
    .reduce((best, point) => (overlap(point) < overlap(best) ? point : best));
}
