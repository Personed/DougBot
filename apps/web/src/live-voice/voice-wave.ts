/*
 * The voice wave (ADR doug-0006): a strip of LED dots along the bottom edge of a call, lit from below by the voices'
 * spectrum. Low pitches sit in the middle and high ones toward the edges, so a voice draws a hill that breathes with it.
 * Only the Doug's colors (docs/design, the identity's tokens): everyone else's voice lights in the Doug's green, one's
 * own in the text's white, mixed column by column; when nobody speaks a dim green ripple runs along the bottom row, so
 * the strip reads as listening, never as broken.
 *
 * Pure numbers and a canvas painter: the calls fold their analysers into bands (`foldBands`), `VoiceWave.tsx` draws them.
 */

/** Bands per voice, from 80 Hz to 7 kHz on a log scale: where speech lives. */
export const WAVE_BANDS = 24;

const LOW_HZ = 80;
const HIGH_HZ = 7000;
/** An analyser's byte under this share of its range is room noise, not a voice. */
const FLOOR = 0.38;

/**
 * Folds an analyser's frequency bytes (`getByteFrequencyData`) into `out`'s bands, 0 to 1, keeping the louder of what is
 * there already and this voice: several voices fold into one array.
 */
export function foldBands(bins: ArrayLike<number>, sampleRate: number, out: Float32Array) {
  const n = out.length;
  const per = bins.length / (sampleRate / 2);
  const lo = Math.log(LOW_HZ);
  const span = Math.log(HIGH_HZ) - lo;
  for (let b = 0; b < n; b++) {
    const from = Math.floor(Math.exp(lo + (span * b) / n) * per);
    const to = Math.min(bins.length, Math.max(from + 1, Math.ceil(Math.exp(lo + (span * (b + 1)) / n) * per)));
    let peak = 0;
    for (let i = from; i < to; i++) peak = Math.max(peak, bins[i] ?? 0);
    const v = Math.max(0, (peak / 255 - FLOOR) / (1 - FLOOR));
    // A voice's highs are quieter than its lows: lifted a little, so the edges move too.
    const lifted = Math.min(1, v ** 1.2 * (1 + (0.7 * b) / n));
    if (lifted > (out[b] ?? 0)) out[b] = lifted;
  }
}

/** Band value for column `c` of `cols`, mirrored: the middle column reads the lowest band, the edges the highest. */
export function columnValue(bands: Float32Array, c: number, cols: number) {
  if (cols <= 1) return bands[0] ?? 0;
  const half = (cols - 1) / 2;
  const at = (Math.abs(c - half) / half) * (bands.length - 1);
  const i = Math.floor(at);
  const f = at - i;
  return (bands[i] ?? 0) * (1 - f) + (bands[Math.min(bands.length - 1, i + 1)] ?? 0) * f;
}

/** Up at once, down slowly: the dots don't flicker between syllables. */
export function settle(was: number, now: number) {
  return now > was ? was + (now - was) * 0.6 : was * 0.86;
}

export type Rgb = readonly [number, number, number];

/** A CSS color as the browser computes it (`#d97706`, `#abc`, `rgb(…)`), or null. */
export function rgbOf(color: string): Rgb | null {
  const c = color.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((h) => h + h).join("") : hex;
    return [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16)) as unknown as Rgb;
  }
  const parts = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(c);
  return parts ? [Number(parts[1]), Number(parts[2]), Number(parts[3])] : null;
}

/** `a` toward `b` by `t`, 0 to 1. */
function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export interface WaveLook {
  /** Distance between dots, CSS pixels. */
  pitch: number;
  /** An unlit dot's color. */
  off: string;
  /** Everyone else's voice and the ripple: the Doug's green. */
  them: Rgb;
  /** One's own voice: the text's color. */
  me: Rgb;
  /** No ripple when nobody speaks (reduced motion). */
  still: boolean;
}

/** Keeps each column's level between frames and paints them: crisp dots on `dots`, the lit ones again on `glow`. */
export class WavePainter {
  private me = new Float32Array(0);
  private them = new Float32Array(0);

  paint(
    dots: CanvasRenderingContext2D,
    glow: CanvasRenderingContext2D | null,
    size: { width: number; height: number; ratio: number },
    meBands: Float32Array,
    themBands: Float32Array,
    look: WaveLook,
    time: number,
  ) {
    const { width, height, ratio } = size;
    const pitch = look.pitch;
    const cols = Math.max(1, Math.floor(width / pitch));
    const rows = Math.max(1, Math.floor(height / pitch));
    if (this.me.length !== cols) {
      this.me = new Float32Array(cols);
      this.them = new Float32Array(cols);
    }
    const x0 = (width - (cols - 1) * pitch) / 2;
    const y0 = height - pitch / 2;
    const r = Math.max(1, pitch * 0.2);

    for (const ctx of glow ? [dots, glow] : [dots]) {
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
    }

    // Every dot, unlit, in one path: the matrix itself.
    dots.fillStyle = look.off;
    dots.beginPath();
    for (let c = 0; c < cols; c++) {
      for (let row = 0; row < rows; row++) {
        const x = x0 + c * pitch;
        const y = y0 - row * pitch;
        dots.moveTo(x + r, y);
        dots.arc(x, y, r, 0, Math.PI * 2);
      }
    }
    dots.fill();

    const t = look.still ? 0 : time / 1000;
    for (let c = 0; c < cols; c++) {
      const me = settle(this.me[c] ?? 0, columnValue(meBands, c, cols));
      const them = settle(this.them[c] ?? 0, columnValue(themBands, c, cols));
      this.me[c] = me;
      this.them[c] = them;
      const voice = Math.max(me, them);
      // Listening: a dim ripple along the bottom row that the voice takes over as it rises.
      const ripple = look.still ? 0.5 : 0.5 + 0.5 * Math.sin(t * 2.2 - c * 0.32);
      const idle = Math.max(0, 1 - voice * 4) * ripple * 0.55;
      const lit = voice * rows;
      if (lit < 0.05 && idle < 0.02) continue;

      const share = me + them > 0.001 ? them / (me + them) : 1;
      const base = mix(look.me, look.them, share);

      const x = x0 + c * pitch;
      const top = Math.max(1, Math.ceil(lit));
      for (let row = 0; row < top; row++) {
        const y = y0 - row * pitch;
        const partial = Math.min(1, lit - row);
        // Brighter toward the crest, like a level meter.
        const crest = top > 1 ? row / (top - 1) : 1;
        const alpha = row === 0 ? Math.max(idle, partial) : partial;
        if (alpha < 0.04) continue;
        // The crest a little lighter, like a level meter's top.
        const [r1, g1, b1] = mix(base, [255, 255, 255], 0.22 * crest);
        const fill = `rgb(${r1.toFixed(0)} ${g1.toFixed(0)} ${b1.toFixed(0)} / ${alpha.toFixed(2)})`;
        dots.fillStyle = fill;
        dots.beginPath();
        dots.arc(x, y, r * 1.15, 0, Math.PI * 2);
        dots.fill();
        if (glow) {
          glow.fillStyle = fill;
          glow.beginPath();
          glow.arc(x, y, r * 2.6, 0, Math.PI * 2);
          glow.fill();
        }
      }
    }
  }
}
