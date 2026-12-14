import type { AnswerCard } from "./cards";

/**
 * A reply's map (docs/adr/doug-0054-rich-answers.md), the same on the web and the phone: Web Mercator, the view that
 * fits every place, and where each pin and name go. Pure: no DOM, no React Native.
 */

export const TILE = 256;
export const MAX_ZOOM = 17;

/** Web Mercator: a point's place in pixels at zoom `z`. */
export function mercator(lat: number, lng: number, z: number): { x: number; y: number } {
  const scale = TILE * 2 ** z;
  const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  return { x: ((lng + 180) / 360) * scale, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale };
}

/** The view that shows every place in a `width` × `height` box with room around them: its center and zoom. */
export function fitView(places: readonly { lat: number; lng: number }[], width: number, height: number) {
  const pad = 56;
  let zoom = MAX_ZOOM;
  for (; zoom > 1; zoom--) {
    const pts = places.map((p) => mercator(p.lat, p.lng, zoom));
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    if (Math.max(...xs) - Math.min(...xs) <= width - 2 * pad && Math.max(...ys) - Math.min(...ys) <= height - 2 * pad)
      break;
  }
  if (places.length === 1) zoom = Math.min(zoom, 15);
  const pts = places.map((p) => mercator(p.lat, p.lng, zoom));
  const cx = (Math.min(...pts.map((p) => p.x)) + Math.max(...pts.map((p) => p.x))) / 2;
  const cy = (Math.min(...pts.map((p) => p.y)) + Math.max(...pts.map((p) => p.y))) / 2;
  return { zoom, cx, cy };
}

/** About how much room a pin's name takes under it: its words, up to two lines of 160. */
const nameBox = (title: string) => ({ w: Math.min(160, 12 + title.length * 6.5), h: title.length > 24 ? 46 : 32 });
/** A pin's rating pill: 28 tall, its foot on the place. */
export const PIN_BUBBLE = { w: 68, h: 28 };
/** A crowded pin's dot, centred on the place. */
export const PIN_DOT = 12;

/** How a pin shows: its rating pill (with its name when there is room), a dot where pills would cover each other, or not at all. */
export type PinShape = "bubble" | "dot" | "hidden";

export type Box = { l: number; r: number; t: number; b: number };
/** The least room between two pins (pills or dots): 8, as between two buttons. A name keeps 2 from anything. */
const PIN_GAP = 8;
const NAME_GAP = 2;
const covers = (a: Box, b: Box, gap = PIN_GAP) =>
  a.l < b.r + gap && a.r + gap > b.l && a.t < b.b + gap && a.b + gap > b.t;

/**
 * Where each pin goes on the view and how it shows, so nothing on the map covers anything else: the chosen pin first,
 * then the best rated. A pin gets its pill where the pill covers no pill or dot already placed and stays inside the
 * view, else a dot (tap it to bring its pill up) where the dot fits, else nothing. A pill's name shows under it only
 * where it covers nothing placed and stays inside the view.
 */
export function placedPins<P extends { card: AnswerCard; lat: number; lng: number }>(
  points: readonly P[],
  view: { zoom: number; cx: number; cy: number },
  size: { w: number; h: number },
  chosen: string | null,
  /** The map's own controls (expand, zoom, the credit): no pin or name goes under them. */
  keepClear: readonly Box[] = [],
): { p: P; x: number; y: number; shape: PinShape; named: boolean }[] {
  const placed = points.map((p) => {
    const at = mercator(p.lat, p.lng, view.zoom);
    return {
      p,
      x: at.x - view.cx + size.w / 2,
      y: at.y - view.cy + size.h / 2,
      shape: "hidden" as PinShape,
      named: false,
    };
  });
  const order = [...placed].sort(
    (a, b) =>
      Number(b.p.card.id === chosen) - Number(a.p.card.id === chosen) ||
      (b.p.card.rating ?? 0) - (a.p.card.rating ?? 0),
  );
  const inside = (o: Box) => o.l >= 0 && o.t >= 0 && o.r <= size.w && o.b <= size.h;
  const taken: Box[] = [...keepClear];
  for (const pin of order) {
    const bubble = { l: pin.x - PIN_BUBBLE.w / 2, r: pin.x + PIN_BUBBLE.w / 2, t: pin.y - PIN_BUBBLE.h, b: pin.y };
    const dot = { l: pin.x - PIN_DOT / 2, r: pin.x + PIN_DOT / 2, t: pin.y - PIN_DOT / 2, b: pin.y + PIN_DOT / 2 };
    if (inside(bubble) && !taken.some((o) => covers(bubble, o))) {
      pin.shape = "bubble";
      taken.push(bubble);
    } else if (inside(dot) && !taken.some((o) => covers(dot, o))) {
      pin.shape = "dot";
      taken.push(dot);
    }
  }
  // Names last: a name never takes a later pin's room.
  for (const pin of order) {
    if (pin.shape !== "bubble") continue;
    const box = nameBox(pin.p.card.title);
    const room = { l: pin.x - box.w / 2, r: pin.x + box.w / 2, t: pin.y + 4, b: pin.y + 4 + box.h };
    if (!inside(room) || taken.some((o) => covers(room, o, NAME_GAP))) continue;
    pin.named = true;
    taken.push(room);
  }
  return placed.filter((pin) => pin.shape !== "hidden");
}
