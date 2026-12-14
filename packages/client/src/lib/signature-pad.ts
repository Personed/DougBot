/**
 * The white box a person draws their signature in (docs/adr/doug-0171-draw-to-sign.md), the same on the web and the
 * phone: the strokes as points, each drawn as one smooth SVG path (a canvas reads it through `Path2D`, the phone
 * through Skia), and the picture sent cut to the ink with a margin, so the server places the signature and not the box.
 */

export interface PadPoint {
  x: number;
  y: number;
}

export type PadStroke = readonly PadPoint[];

/** Near black, as a pen's ink reads on paper. */
export const SIGNATURE_INK = "#16181d";

/** The pen's width in the box's own units (CSS pixels on the web, points on the phone). */
export const SIGNATURE_PEN = 2.6;

/** How much a drawing has to have before it may be sent: a tap or a dot is not a signature. */
const LEAST_INK = 24;

/** Points closer than this to the last one add nothing to the line and only jitter it. */
const LEAST_STEP = 0.8;

const round = (n: number) => Math.round(n * 10) / 10;

/** Adds a point to the stroke being drawn, unless it is too close to the last one to matter. */
export function addPoint(stroke: PadPoint[], point: PadPoint): boolean {
  const last = stroke[stroke.length - 1];
  if (last && Math.hypot(point.x - last.x, point.y - last.y) < LEAST_STEP) return false;
  stroke.push(point);
  return true;
}

/**
 * One stroke as an SVG path: through the midpoints of its segments with each point as the control, which rounds the
 * corners a finger or a mouse leaves. A single point is a short dash, so a dot over an "i" still shows.
 */
export function strokePath(stroke: PadStroke): string {
  const first = stroke[0];
  if (!first) return "";
  const at = (p: PadPoint) => `${round(p.x)} ${round(p.y)}`;
  if (stroke.length === 1) return `M${at(first)}L${round(first.x + 0.1)} ${round(first.y)}`;
  if (stroke.length === 2) return `M${at(first)}L${at(stroke[1] as PadPoint)}`;
  let d = `M${at(first)}`;
  for (let i = 1; i < stroke.length - 1; i++) {
    const p = stroke[i] as PadPoint;
    const next = stroke[i + 1] as PadPoint;
    d += `Q${at(p)} ${round((p.x + next.x) / 2)} ${round((p.y + next.y) / 2)}`;
  }
  return `${d}L${at(stroke[stroke.length - 1] as PadPoint)}`;
}

/** How long the lines drawn are, together. */
export function inkLength(strokes: readonly PadStroke[]): number {
  let total = 0;
  for (const s of strokes) {
    for (let i = 1; i < s.length; i++) {
      const a = s[i - 1] as PadPoint;
      const b = s[i] as PadPoint;
      total += Math.hypot(b.x - a.x, b.y - a.y);
    }
  }
  return total;
}

/** Whether there is enough drawn to send: Enviar stays off until then. */
export const hasSignature = (strokes: readonly PadStroke[]) => inkLength(strokes) >= LEAST_INK;

export interface InkBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The box around the ink, with the pen's width and `margin` around it; null with nothing drawn. */
export function inkBox(strokes: readonly PadStroke[], margin = SIGNATURE_PEN * 2): InkBox | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const s of strokes) {
    for (const p of s) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }
  if (!Number.isFinite(minX)) return null;
  const pad = margin + SIGNATURE_PEN / 2;
  return { x: minX - pad, y: minY - pad, width: maxX - minX + pad * 2, height: maxY - minY + pad * 2 };
}

/**
 * How much the picture is scaled from the box's units: sharp on paper (the server places it about 6 cm wide) and
 * never past the server's side limit of 4000 (`SIGNATURE_LIMITS`), with room to spare.
 */
export function exportScale(box: InkBox, wanted = 3): number {
  const side = Math.max(box.width, box.height, 1);
  return Math.max(1, Math.min(wanted, 2400 / side));
}

/** A PNG data URL or bare base64 as the base64 the server takes. */
export const pngBase64 = (dataUrl: string) => dataUrl.replace(/^data:image\/png;base64,/, "");
