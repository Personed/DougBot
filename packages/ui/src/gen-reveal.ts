/**
 * A generated picture's wait and arrival (docs/adr/doug-0011-media-generation.md, addendum 2026-12-08), pure, for the
 * web's canvas and the phone alike: the Doug in pixels on a grid of cells, its square filling with lime while the
 * picture is made, the words "GERANDO SUA IMAGEM" in a pixel font under it, and the picture arriving in four ordered
 * dither passes (two tones, four greys, a short palette, a finer one) before the photo itself.
 *
 * The identity draws the Doug in glass (`PIXEL_ART` false in `brand/doug.ts`): this wait is the one place it is drawn
 * in pixels, so it reads as the same grid the picture then arrives on.
 */

/** Tones the scene paints with: each app maps them to its colors (`GEN_TONES`). */
export type GenTone = "halo" | "lime" | "limeDim" | "head" | "eye" | "words";
/** Paints one cell: x, y, width and height in the canvas's own pixels. */
export type GenPaint = (tone: GenTone, x: number, y: number, w: number, h: number) => void;

/** The tones as CSS colors, on the card's dark ground (the card is dark in both themes). */
export const GEN_TONES: Record<GenTone, string> = {
  halo: "rgba(223,229,234,0.32)",
  lime: "#d97706",
  limeDim: "rgba(217,119,6,0.22)",
  head: "#0d0d0f",
  eye: "#ffffff",
  words: "rgba(223,229,234,0.92)",
};
/** The card's ground behind the picture, and the light line a sweeping pass draws on its edge. */
export const GEN_GROUND = "rgb(22,25,28)";
export const GEN_SWEEP_LINE = "rgba(240,244,247,0.7)";

const GROUND = [22, 25, 28] as const;
const LIGHT = [223, 229, 234] as const;

/** The 4×4 ordered dither's thresholds, each in the middle of its sixteenth. */
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
export function bayer(x: number, y: number): number {
  return BAYER[(y & 3) * 4 + (x & 3)] ?? 0.5;
}

/**
 * The Doug's mark read onto 22 by 22 cells: `l` its square in lime, `h` its head, `e` its eyes (two upright pills of
 * 2 by 4 cells, one either side of the middle), `.` nothing.
 */
export const DOUG_PIXELS: readonly string[] = [
  "......................",
  "...llllllllllllllll...",
  "..llllllllllllllllll..",
  ".llllllllllhhhlllllll.",
  ".llllllllhhhhhhhlllll.",
  ".lllllllhhhhhhhhhllll.",
  ".lllllllllhhhhhhhllll.",
  ".llllllllhhhhhhhhhlll.",
  ".lllllhhhhhhhhhhhhlll.",
  ".llllhhhhhhhhhhhhhlll.",
  ".lllhhhhhhhhhhhhhhlll.",
  ".lllhhheehhhheehhhlll.",
  ".lllhhheehhhheehhhlll.",
  ".lllhhheehhhheehhhlll.",
  ".lllhhheehhhheehhhlll.",
  ".lllhhhhhhhhhhhhhhlll.",
  ".llllhhhhhhhhhhhhllll.",
  ".lllllhhhhhhhhhhlllll.",
  ".lllllllhhhhhhlllllll.",
  "..llllllllllllllllll..",
  "...llllllllllllllll...",
  "......................",
];
export const DOUG_CELLS = DOUG_PIXELS.length;

/** The cells of one kind (`l`, `h` or `e`), as [column, row]. */
export function dougCells(kind: "l" | "h" | "e"): [number, number][] {
  const out: [number, number][] = [];
  DOUG_PIXELS.forEach((row, j) => {
    for (let i = 0; i < row.length; i++) if (row[i] === kind) out.push([i, j]);
  });
  return out;
}

/** A shut eye is its middle row alone. */
export const DOUG_SHUT_ROW = 12;

/** A 5×7 pixel font: capitals, the marks other languages put over or under them, and a few signs. */
const FONT: Record<string, readonly string[]> = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01111", "10000", "10000", "10000", "10000", "10000", "01111"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01111", "10000", "10000", "10011", "10001", "10001", "01111"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  J: ["00111", "00010", "00010", "00010", "00010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "10101", "01010"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  ".": ["00000", "00000", "00000", "00000", "00000", "00000", "00100"],
  "'": ["00100", "00100", "01000", "00000", "00000", "00000", "00000"],
  "-": ["00000", "00000", "00000", "01110", "00000", "00000", "00000"],
  "!": ["00100", "00100", "00100", "00100", "00100", "00000", "00100"],
  "#": ["01010", "11111", "01010", "01010", "11111", "01010", "00000"],
  "%": ["11001", "11010", "00010", "00100", "01000", "01011", "10011"],
  "&": ["01100", "10010", "10100", "01000", "10101", "10010", "01101"],
  "*": ["00000", "10101", "01110", "11111", "01110", "10101", "00000"],
  "+": ["00000", "00100", "00100", "11111", "00100", "00100", "00000"],
  "=": ["00000", "00000", "11111", "00000", "11111", "00000", "00000"],
  "?": ["01110", "10001", "00001", "00110", "00100", "00000", "00100"],
  "/": ["00001", "00010", "00010", "00100", "01000", "01000", "10000"],
  "<": ["00010", "00100", "01000", "10000", "01000", "00100", "00010"],
  ">": ["01000", "00100", "00010", "00001", "00010", "00100", "01000"],
};
/** The marks a letter may carry (Unicode's combining marks), as cells over row 0 or under row 6. */
const MARKS: Record<string, readonly [number, number][]> = {
  "̀": [
    [1, -3],
    [2, -2],
  ],
  "́": [
    [2, -2],
    [3, -3],
  ],
  "̂": [
    [1, -2],
    [2, -3],
    [3, -2],
  ],
  "̃": [
    [1, -2],
    [2, -3],
    [3, -2],
    [4, -3],
  ],
  "̆": [
    [1, -3],
    [2, -2],
    [3, -3],
  ],
  "̇": [[2, -2]],
  "̈": [
    [1, -2],
    [3, -2],
  ],
  "̌": [
    [1, -3],
    [2, -2],
    [3, -3],
  ],
  "̧": [
    [2, 7],
    [1, 8],
  ],
  "̨": [
    [3, 7],
    [4, 8],
  ],
};

/** Letters 6 font pixels apart: 5 of the letter and 1 of air. */
export const GEN_ADVANCE = 6;
/** The signs a letter shows while it comes in. */
const SCRAMBLE = "#%&*+=?/<>";

function glyphCells(rows: readonly string[]): [number, number][] {
  const out: [number, number][] = [];
  rows.forEach((row, j) => {
    for (let i = 0; i < row.length; i++) if (row[i] === "1") out.push([i, j]);
  });
  return out;
}
const SCRAMBLE_CELLS = [...SCRAMBLE].map((c) => glyphCells(FONT[c] ?? []));
const DOT_CELLS = glyphCells(FONT["."] ?? []);

/** One letter of the words: its cells, or none for a space. */
export type PixelChar = readonly [number, number][];

/**
 * Words in the pixel font, in capitals, a letter's marks drawn with it. Null when a letter isn't in the font (a script
 * other than the Latin one): the apps then write the words in the kit's own type.
 */
export function pixelWords(text: string): PixelChar[] | null {
  const out: PixelChar[] = [];
  let current: [number, number][] | null = null;
  for (const ch of text.toUpperCase().normalize("NFD")) {
    const mark = MARKS[ch];
    if (mark) {
      if (!current) return null;
      current.push(...mark);
      continue;
    }
    if (ch === " ") {
      current = null;
      out.push([]);
      continue;
    }
    const rows = FONT[ch];
    if (!rows) return null;
    current = glyphCells(rows);
    out.push(current);
  }
  return out;
}

/** The words' width in font pixels, with room for the three dots after them, so they never move as the dots count. */
export function pixelWordsWidth(words: readonly PixelChar[]): number {
  return (words.length + 3) * GEN_ADVANCE - 1;
}

/** When a letter has come in: they arrive one after another from the left in their first 0.7 s. */
const SETTLE_S = 0.7;
const LETTER_S = 0.12;

/** The letters as they show at `t` seconds: each one's cells, scrambled while it comes in, then the dots counting. */
export function wordsAt(words: readonly PixelChar[], t: number): PixelChar[] {
  const shown = words.map((cells, i) => {
    if (cells.length === 0) return cells;
    const at = (i / words.length) * SETTLE_S;
    if (t >= at + LETTER_S) return cells;
    if (t < at) return [];
    return SCRAMBLE_CELLS[Math.floor((t * 30 + i * 7) % SCRAMBLE_CELLS.length)] ?? cells;
  });
  const dots = t < SETTLE_S + LETTER_S ? 0 : 1 + (Math.floor((t - SETTLE_S) / 0.4) % 3);
  for (let k = 0; k < dots; k++) shown.push(DOT_CELLS);
  return shown;
}

/** The Doug's size and the words' type, in screen points, on a card of `GEN_SCENE_FULL` points or more. */
export const GEN_SCENE = {
  /** One cell of the Doug. */
  cell: 2.6,
  /** One pixel of the words' font. */
  fontPx: 1.7,
  /** From the Doug's foot to the words' top. */
  wordsGap: 16,
  /** The Doug's middle, as a share of the picture's height. */
  middle: 0.42,
} as const;

/** The card's shorter side, in screen points, from which the scene shows at its full size. */
export const GEN_SCENE_FULL = 400;
/** The smallest the scene gets on a small card: the words still read as letters. */
export const GEN_SCENE_MIN = 0.7;

/**
 * How large the scene is drawn on a card `width` by `height` screen points: whole on a large card, smaller with a
 * smaller one (a phone, a short window), so the Doug and the words keep their share of the picture.
 */
export function genSceneScale(width: number, height: number): number {
  const side = Math.min(width, height);
  if (!(side > 0)) return 1;
  return Math.max(GEN_SCENE_MIN, Math.min(1, side / GEN_SCENE_FULL));
}

/** Where the Doug stands in a picture `width` by `height` canvas pixels, `unit` canvas pixels to a screen point. */
export function dougPlace(width: number, height: number, unit: number) {
  const cell = Math.max(2, Math.round(GEN_SCENE.cell * unit));
  const size = DOUG_CELLS * cell;
  const x = Math.round((width - size) / 2);
  const y = Math.round(height * GEN_SCENE.middle - size / 2);
  return { cell, size, x, y, wordsY: y + size + Math.round(GEN_SCENE.wordsGap * unit) };
}

/** How far the lime has risen at `t` seconds: from the foot over about four seconds, then again. */
export function limeFill(t: number): number {
  return ((t % 4.2) / 4.2) * 1.15;
}
/** Whether the Doug blinks at `t` seconds (140 ms every 2.8 s), and where it looks (a cell left, middle, right). */
export function dougEyesAt(t: number): { blink: boolean; look: number } {
  return { blink: t % 2.8 > 2.66, look: [0, -1, 0, 1][Math.floor(t / 1.4) % 4] ?? 0 };
}

/**
 * One frame of the wait at `t` seconds, through `paint`: a halo of dots breathing around the Doug, its square filling
 * with lime from the foot (its edge dithered), its head, the words coming in under it, and its eyes blinking and
 * looking side to side. The ground is the caller's.
 */
export function paintWaiting(
  paint: GenPaint,
  o: { t: number; width: number; height: number; unit: number; words: readonly PixelChar[] | null },
): void {
  const { t, width, height, unit } = o;
  const n = DOUG_CELLS;
  const { cell, x: ox, y: oy, wordsY } = dougPlace(width, height, unit);
  // The halo: dots on the Doug's own grid, densest beside it.
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const gx = ox % cell;
  const gy = oy % cell;
  const dot = Math.max(2, cell * 0.34);
  const half = n * cell * 0.5;
  const reach = 0.9 + 0.2 * Math.sin(t * 1.6);
  for (let j = -1; j < rows; j++)
    for (let i = -1; i < cols; i++) {
      const px = gx + i * cell;
      const py = gy + j * cell;
      const dx = (px + cell / 2 - (ox + half)) / half;
      const dy = (py + cell / 2 - (oy + half)) / half;
      const dd = Math.sqrt(dx * dx + dy * dy);
      if (dd < 1.02) continue;
      const f = Math.max(0, 1 - (dd - 1) / reach) * 0.7;
      if (f > bayer(i + 64, j + 64)) paint("halo", px + (cell - dot) / 2, py + (cell - dot) / 2, dot, dot);
    }
  const fill = limeFill(t);
  for (let j = 0; j < n; j++) {
    const row = DOUG_PIXELS[j] ?? "";
    for (let i = 0; i < n; i++) {
      const v = row[i];
      if (v === "l") {
        const up = 1 - j / (n - 1);
        paint((fill - up) * 6 > bayer(i, j) ? "lime" : "limeDim", ox + i * cell, oy + j * cell, cell, cell);
      } else if (v === "h" || v === "e") paint("head", ox + i * cell, oy + j * cell, cell, cell);
    }
  }
  if (o.words) {
    const px = GEN_SCENE.fontPx * unit;
    const x0 = Math.round((width - pixelWordsWidth(o.words) * px) / 2);
    // A hair under the pixel, so the letters read as cells, as the Doug does.
    const s = Math.max(1, px - 0.5);
    wordsAt(o.words, t).forEach((cells, k) => {
      for (const [i, j] of cells) paint("words", x0 + (k * GEN_ADVANCE + i) * px, wordsY + j * px, s, s);
    });
  }
  const { blink, look } = dougEyesAt(t);
  for (let j = 0; j < n; j++) {
    if (blink && j !== DOUG_SHUT_ROW) continue;
    const row = DOUG_PIXELS[j] ?? "";
    for (let i = 0; i < n; i++) if (row[i] === "e") paint("eye", ox + (i + look) * cell, oy + j * cell, cell, cell);
  }
}

/** The four passes before the photo, each in cells half the last one's size (columns across the picture). */
export const REVEAL_PASSES = [
  { kind: "bit", cols: 30 },
  { kind: "grey", cols: 60 },
  { kind: "few", cols: 120 },
  { kind: "many", cols: 240 },
] as const;
export type RevealKind = (typeof REVEAL_PASSES)[number]["kind"];

/** The passes' rows for a picture of this shape. */
export function passRows(cols: number, width: number, height: number): number {
  return Math.max(1, Math.round((cols * height) / Math.max(1, width)));
}

/**
 * One pass of a picture already sampled to `cols` by `rows` cells (RGBA, row by row): two tones, four greys, or the
 * cells' own colors with their light stepped (3 or 6 steps), all through the ordered dither. The levels come from the
 * picture itself (its 2nd to 98th percentile), so a night photo still reads in two tones.
 */
export function ditherPass(
  rgba: ArrayLike<number>,
  cols: number,
  rows: number,
  kind: RevealKind,
): Uint8ClampedArray<ArrayBuffer> {
  const count = cols * rows;
  const light = new Float32Array(count);
  for (let n = 0; n < count; n++)
    light[n] = 0.3 * (rgba[n * 4] ?? 0) + 0.59 * (rgba[n * 4 + 1] ?? 0) + 0.11 * (rgba[n * 4 + 2] ?? 0);
  const sorted = Float32Array.from(light).sort();
  const lo = sorted[Math.floor(count * 0.02)] ?? 0;
  const hi = sorted[Math.floor(count * 0.98)] ?? 255;
  const span = Math.max(1, hi - lo);
  const steps = kind === "bit" ? 1 : kind === "many" ? 6 : 3;
  const out = new Uint8ClampedArray(count * 4);
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const n = j * cols + i;
      const l = Math.max(0, Math.min(1, ((light[n] ?? 0) - lo) / span));
      const q = Math.min(steps, Math.floor(l * steps + bayer(i, j))) / steps;
      const k = n * 4;
      if (kind === "bit") {
        const c = q ? LIGHT : GROUND;
        out[k] = c[0];
        out[k + 1] = c[1];
        out[k + 2] = c[2];
      } else if (kind === "grey") {
        const v = 22 + q * 210;
        out[k] = v;
        out[k + 1] = v + 4;
        out[k + 2] = v + 8;
      } else {
        // The cell keeps its own colour; only its light is stepped.
        const f = (lo + q * span) / Math.max(1, light[n] ?? 0);
        out[k] = (rgba[k] ?? 0) * f;
        out[k + 1] = (rgba[k + 1] ?? 0) * f;
        out[k + 2] = (rgba[k + 2] ?? 0) * f;
      }
      out[k + 3] = 255;
    }
  return out;
}

/** The arrival's beats: the first pass opening from the Doug in a circle, then each next pass sweeping down and holding. */
export const REVEAL_MS = { open: 180, sweep: 320, hold: 110 } as const;
/** The whole arrival, open to photo. */
export const REVEAL_TOTAL_MS = REVEAL_MS.open + REVEAL_PASSES.length * (REVEAL_MS.sweep + REVEAL_MS.hold);
/** With Reduce Motion, the photo fades in instead. */
export const REVEAL_FADE_MS = 150;

export const easeInOut = (x: number): number => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2);

/**
 * The arrival at `ms`: the first pass opening (`open`, 0 to 1, eased), a sweep (layer `from` under, layer `from + 1`
 * shown down to `edge`, 0 to 1, eased; layers 0 to 3 the passes, 4 the photo; `line` while it moves), or done.
 */
export type RevealFrame =
  | { phase: "open"; open: number }
  | { phase: "sweep"; from: number; edge: number; line: boolean }
  | { phase: "done" };
export function revealAt(ms: number): RevealFrame {
  if (ms < REVEAL_MS.open) return { phase: "open", open: easeInOut(Math.max(0, ms) / REVEAL_MS.open) };
  const beat = REVEAL_MS.sweep + REVEAL_MS.hold;
  const k = (ms - REVEAL_MS.open) / beat;
  const from = Math.floor(k);
  if (from >= REVEAL_PASSES.length) return { phase: "done" };
  const f = ((k - from) * beat) / REVEAL_MS.sweep;
  return { phase: "sweep", from, edge: easeInOut(Math.min(1, f)), line: f < 1 };
}

/**
 * How far the bar under a picture being made has gone after `elapsedMs`: near 0.8 at the time one usually takes,
 * creeping on after it, never full (the service tells no progress).
 */
export function waitProgress(elapsedMs: number, expectedMs: number): number {
  return 0.9 * (1 - Math.exp(-Math.max(0, elapsedMs) / (expectedMs / 1.6)));
}
