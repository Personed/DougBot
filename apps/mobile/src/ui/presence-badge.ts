import { mixHex } from "@talos/ui/agent/engine";
import { type BadgePresence, type BadgeTone, badgeCells } from "@talos/ui/presence/badge";

/**
 * The presence badge (ADR 0084) as the phone draws it (pure: no React Native import, so it is unit-tested): the
 * shared cells (`@talos/ui/presence/badge`) as one path per tone, its colors, and how big a cell is beside
 * an avatar. Each tone lies on a layer under it (the ring under the whole badge, the base under its marks), so
 * no seam of the surface shows between two tones.
 */

export type { BadgePresence };

export interface BadgePath {
  tone: BadgeTone;
  /** In cells: one rect per run of the layer in a row. */
  d: string;
}

/** Bottom to top. */
const LAYERS: readonly BadgeTone[] = ["ring", "base", "light", "deep", "mark"];

/** Which cells each layer covers: the ring the whole badge, the base every cell of its shape, the rest their own. */
const covers = (layer: BadgeTone, tone: BadgeTone) =>
  layer === "ring" ? true : layer === "base" ? tone !== "ring" : layer === tone;

/** The badge's paths, bottom first; `size` is its side in cells (9, or 11 with the ring). */
export function badgePaths(presence: BadgePresence, ring = true): { size: number; paths: BadgePath[] } {
  const { size, cells } = badgeCells(presence, ring);
  const grid: (BadgeTone | undefined)[] = new Array(size * size);
  for (const c of cells) grid[c.y * size + c.x] = c.tone;
  const paths: BadgePath[] = [];
  for (const layer of LAYERS) {
    if (layer === "ring" && !ring) continue;
    let d = "";
    for (let y = 0; y < size; y++) {
      let x = 0;
      while (x < size) {
        const tone = grid[y * size + x];
        if (!tone || !covers(layer, tone)) {
          x++;
          continue;
        }
        let end = x + 1;
        while (end < size) {
          const next = grid[y * size + end];
          if (!next || !covers(layer, next)) break;
          end++;
        }
        d += `M${x} ${y}h${end - x}v1h${x - end}z`;
        x = end;
      }
    }
    if (d) paths.push({ tone: layer, d });
  }
  return { size, paths };
}

/**
 * The badge's color per presence, light and dark theme (the approved design's: green, red, amber, a faint gray). An
 * agent at work wears the agents' blue (`palette.ts` `agent`), one waiting on you the amber of what waits on you.
 */
const TONES: Record<BadgePresence, readonly [light: string, dark: string]> = {
  online: ["#2f9e5b", "#46c47a"],
  busy: ["#d92d20", "#ff6961"],
  away: ["#c98a00", "#f2b04a"],
  out: ["#0a6f9e", "#5cc4ea"],
  offline: ["#8a8a8f", "#77776f"],
  hidden: ["#8a8a8f", "#77776f"],
  working: ["#0063d1", "#5aa8ff"],
  waiting: ["#c98a00", "#f2b04a"],
};

/** Each tone's fill: the dither lighter at the top left and deeper at the bottom right, the white mark, the ring. */
export function badgeFills(presence: BadgePresence, dark: boolean, ring: string): Record<BadgeTone, string> {
  const base = TONES[presence][dark ? 1 : 0];
  return {
    base,
    light: mixHex(base, "#ffffff", 0.4),
    deep: mixHex(base, "#000000", 0.25),
    mark: "#ffffff",
    ring,
  };
}

/**
 * Points per cell beside an avatar of `avatar` points (the dot is 9 cells wide): small faces 0.8 (a 7 point dot), list
 * rows 0.95 (about 9), big profile faces 1.3. Small: it sits outside the face's corner, where it only has to be seen.
 */
export function badgeCell(avatar: number): number {
  if (avatar <= 32) return 0.8;
  if (avatar <= 56) return 0.95;
  return 1.3;
}

/** The ring in the surface's color round the dot, so it reads apart from the face: at least 1.5 points. */
export const badgeRing = (cell: number) => Math.max(1.5, Math.round(cell * 1.75 * 4) / 4);

/** The badge's side: the dot (9 cells) and its ring on each side, or the dot alone. */
export const badgeSide = (cell: number, ringed: boolean) => cell * 9 + (ringed ? 2 * badgeRing(cell) : 0);

/**
 * Where the badge's box goes from the face's box (`right` and `bottom`, or `top`), in points: its center on the
 * tile's own corner, outside the face (a tile's round corner leaves that point empty), never over the eyes. `top`:
 * the corner above, for a face that fills its bottom right (the Doug's official logo, whose head peeks there).
 */
export function badgePlace(
  side: number,
  inset: number,
  corner: "bottom" | "top",
): { right: number; bottom?: number; top?: number } {
  const half = side / 2;
  return corner === "top" ? { right: inset - half, top: -half } : { right: inset - half, bottom: -half };
}
