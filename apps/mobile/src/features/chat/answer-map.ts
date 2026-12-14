import { fitView, MAX_ZOOM, mercator, TILE } from "@talos/ui/answer/map";

/**
 * Where a reply's map puts its tiles and pins on the phone (docs/adr/doug-0054-rich-answers.md): the shared map math
 * (`@talos/ui/answer/map`, the web's too), and the phone's own steps of zoom, tiles and pins.
 */

export { fitView, MAX_ZOOM, mercator, TILE };
/** The fewest a person zooms the expanded map out to. */
export const MIN_ZOOM = 2;

export interface MapView {
  zoom: number;
  /** The view's center, in pixels at `zoom`. */
  cx: number;
  cy: number;
}

/** The view a step of zoom later, about the same center. */
export function zoomed(view: MapView, step: number): MapView {
  const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM + 1, view.zoom + step));
  const k = 2 ** (zoom - view.zoom);
  return { zoom, cx: view.cx * k, cy: view.cy * k };
}

/** The tiles that cover a `width` × `height` view: each one's address in the grid and its place in the box. */
export function tilesFor(view: MapView, width: number, height: number) {
  const out: { key: string; z: number; x: number; y: number; left: number; top: number }[] = [];
  if (width <= 0 || height <= 0) return out;
  const left = view.cx - width / 2;
  const top = view.cy - height / 2;
  const n = 2 ** view.zoom;
  for (let ty = Math.floor(top / TILE); ty * TILE < top + height; ty++) {
    if (ty < 0 || ty >= n) continue;
    for (let tx = Math.floor(left / TILE); tx * TILE < left + width; tx++) {
      out.push({
        key: `${view.zoom}/${tx}/${ty}`,
        z: view.zoom,
        x: ((tx % n) + n) % n,
        y: ty,
        left: tx * TILE - left,
        top: ty * TILE - top,
      });
    }
  }
  return out;
}

/** Where a place sits in a `width` × `height` view, or null when it is well outside it. */
export function pinAt(view: MapView, lat: number, lng: number, width: number, height: number) {
  const at = mercator(lat, lng, view.zoom);
  const x = at.x - view.cx + width / 2;
  const y = at.y - view.cy + height / 2;
  return x < -80 || y < -40 || x > width + 80 || y > height + 40 ? null : { x, y };
}
