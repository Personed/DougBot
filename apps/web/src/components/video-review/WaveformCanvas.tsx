import { useEffect, useRef, useState } from "react";

/*
 * An audio clip's waveform on the timeline (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md): bars drawn
 * on a canvas at the screen's own density. The editor's timeline brings its loudness points (`peaks`); without them,
 * the version's light copy is read once and decoded in the browser, kept as an envelope in a small cache shared by
 * every clip of the same file. A browser that can't decode (or a test's DOM) shows a quiet flat line instead.
 */

/** Envelope points per second kept for a decoded file: fine enough for any zoom, light for a long video. */
const ENVELOPE_RATE = 200;
/** Files decoded and kept at once (least recently used goes first). */
const CACHE_SIZE = 6;
/** A file larger than this is not fetched for its waveform: the light copy is far smaller. */
const MAX_BYTES = 80 * 1024 * 1024;
const MIN_BARS = 96;
const MAX_BARS = 160;

const cache = new Map<string, Float32Array>();
interface Loading {
  promise: Promise<Float32Array | null>;
  controller: AbortController;
  waiters: number;
}
const loading = new Map<string, Loading>();

function remember(src: string, envelope: Float32Array) {
  cache.delete(src);
  cache.set(src, envelope);
  while (cache.size > CACHE_SIZE) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

type AudioContextCtor = new () => {
  decodeAudioData(
    data: ArrayBuffer,
  ): Promise<{ numberOfChannels: number; sampleRate: number; length: number; getChannelData(i: number): Float32Array }>;
  close?: () => Promise<void>;
};

function audioContextCtor(): AudioContextCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

/** Whether this browser can read a file's sound at all. */
export const canDecodeAudio = () => audioContextCtor() !== null;

async function decodeEnvelope(src: string, signal: AbortSignal): Promise<Float32Array | null> {
  const Ctor = audioContextCtor();
  if (!Ctor) return null;
  const res = await fetch(src, { signal, credentials: "include" });
  if (!res.ok) return null;
  const size = Number(res.headers.get("content-length"));
  if (Number.isFinite(size) && size > MAX_BYTES) return null;
  const bytes = await res.arrayBuffer();
  if (signal.aborted) return null;
  const ctx = new Ctor();
  try {
    const audio = await ctx.decodeAudioData(bytes);
    const per = Math.max(1, Math.floor(audio.sampleRate / ENVELOPE_RATE));
    const out = new Float32Array(Math.ceil(audio.length / per));
    for (let c = 0; c < audio.numberOfChannels; c += 1) {
      const data = audio.getChannelData(c);
      for (let i = 0; i < out.length; i += 1) {
        let peak = out[i] ?? 0;
        const end = Math.min(data.length, (i + 1) * per);
        for (let j = i * per; j < end; j += 1) {
          const v = Math.abs(data[j] ?? 0);
          if (v > peak) peak = v;
        }
        out[i] = peak;
      }
    }
    return out;
  } finally {
    void ctx.close?.().catch(() => {});
  }
}

/** Waits for a file's envelope; `release` lets go, and the last waiter to let go stops the download. */
function envelopeOf(src: string): { promise: Promise<Float32Array | null>; release: () => void } {
  const kept = cache.get(src);
  if (kept) {
    remember(src, kept);
    return { promise: Promise.resolve(kept), release: () => {} };
  }
  let load = loading.get(src);
  if (!load) {
    const controller = new AbortController();
    const promise = decodeEnvelope(src, controller.signal)
      .then((envelope) => {
        if (envelope) remember(src, envelope);
        return envelope;
      })
      .catch(() => null)
      .finally(() => loading.delete(src));
    load = { promise, controller, waiters: 0 };
    loading.set(src, load);
  }
  const mine = load;
  mine.waiters += 1;
  let released = false;
  return {
    promise: mine.promise,
    release: () => {
      if (released) return;
      released = true;
      mine.waiters -= 1;
      if (mine.waiters <= 0 && loading.get(src) === mine) {
        mine.controller.abort();
        loading.delete(src);
      }
    },
  };
}

/** The stretch `[startMs, endMs]` of an envelope as `count` bars, each 0..1 (a mix of its peak and its RMS). */
export function barsOf(envelope: ArrayLike<number>, startMs: number, endMs: number, count: number): number[] {
  const from = Math.max(0, Math.floor((startMs / 1000) * ENVELOPE_RATE));
  const to = Math.min(envelope.length, Math.ceil((endMs / 1000) * ENVELOPE_RATE));
  const span = Math.max(0, to - from);
  if (span === 0 || count <= 0) return [];
  const bars: number[] = [];
  let top = 0;
  for (let b = 0; b < count; b += 1) {
    const a = from + Math.floor((b * span) / count);
    const z = Math.max(a + 1, from + Math.floor(((b + 1) * span) / count));
    let peak = 0;
    let sum = 0;
    for (let i = a; i < z; i += 1) {
      const v = envelope[i] ?? 0;
      if (v > peak) peak = v;
      sum += v * v;
    }
    const value = 0.6 * peak + 0.4 * Math.sqrt(sum / (z - a));
    bars.push(value);
    if (value > top) top = value;
  }
  return top > 0 ? bars.map((v) => v / top) : bars;
}

/** Loudness points (each 0..1) brought to `count` bars. */
function resample(peaks: number[], count: number): number[] {
  if (peaks.length === 0 || count <= 0) return [];
  return Array.from({ length: count }, (_, b) => {
    const a = Math.floor((b * peaks.length) / count);
    const z = Math.max(a + 1, Math.floor(((b + 1) * peaks.length) / count));
    let peak = 0;
    for (let i = a; i < z; i += 1) peak = Math.max(peak, Math.min(1, Math.max(0, peaks[i] ?? 0)));
    return peak;
  });
}

export interface WaveformCanvasProps {
  /** Loudness points from the editor's timeline, each 0..1, spread over the clip. */
  peaks?: number[];
  /** The file to read the sound from when there are no points. */
  src?: string;
  startMs: number;
  endMs: number;
  /** The video's whole length, when the clip's stretch is read from a file. */
  totalDurationMs?: number;
  /** The bars' colour; the canvas's own `color` (from its CSS) otherwise. */
  color?: string;
  /** The cut's check: true, a quiet mark at the edges; false, warning ticks. */
  cutSafe?: boolean;
  height?: number;
  className?: string;
}

export function WaveformCanvas({
  peaks,
  src,
  startMs,
  endMs,
  totalDurationMs,
  color,
  cutSafe,
  height = 28,
  className,
}: WaveformCanvasProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [envelope, setEnvelope] = useState<Float32Array | null>(() => (src ? (cache.get(src) ?? null) : null));
  const own = peaks && peaks.length > 0;

  // The canvas's width as laid out, for its pixels.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  // No points: the file's sound, decoded once for every clip of it.
  useEffect(() => {
    if (own || !src || !canDecodeAudio()) return;
    const kept = cache.get(src);
    if (kept) {
      setEnvelope(kept);
      return;
    }
    let live = true;
    const { promise, release } = envelopeOf(src);
    void promise.then((got) => {
      if (live && got) setEnvelope(got);
    });
    return () => {
      live = false;
      release();
    };
  }, [own, src]);

  useEffect(() => {
    const el = canvas.current;
    if (!el || width <= 0) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = el.getContext("2d");
    } catch {
      ctx = null;
    }
    if (!ctx) return;
    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    el.width = Math.round(width * dpr);
    el.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const ink = color ?? getComputedStyle(el).color ?? "currentColor";
    const count = Math.max(1, Math.min(MAX_BARS, Math.max(MIN_BARS, Math.floor(width / 3)), Math.floor(width / 2)));
    const end = totalDurationMs ? Math.min(endMs, totalDurationMs) : endMs;
    const bars = own ? resample(peaks ?? [], count) : envelope ? barsOf(envelope, startMs, end, count) : [];
    const mid = height / 2;
    ctx.fillStyle = ink;
    if (bars.length === 0) {
      // Nothing to draw yet: a quiet line where the sound will be.
      ctx.globalAlpha = 0.35;
      ctx.fillRect(0, mid - 0.5, width, 1);
    } else {
      const step = width / bars.length;
      const bar = Math.max(1, step * 0.6);
      ctx.globalAlpha = 0.9;
      bars.forEach((v, i) => {
        const h = Math.max(1, v * (height - 2));
        ctx.fillRect(i * step + (step - bar) / 2, mid - h / 2, bar, h);
      });
    }
    // The cut's edges: a short calm mark where it falls in silence, two ticks where it may eat a word.
    if (cutSafe !== undefined) {
      const edge = getComputedStyle(el)
        .getPropertyValue(cutSafe ? "--ok" : "--warn")
        .trim();
      ctx.fillStyle = edge || ink;
      ctx.globalAlpha = cutSafe ? 0.9 : 1;
      const tick = cutSafe ? height * 0.4 : height;
      const top = (height - tick) / 2;
      ctx.fillRect(0, top, 2, tick);
      ctx.fillRect(width - 2, top, 2, tick);
    }
    ctx.globalAlpha = 1;
  }, [width, height, peaks, own, envelope, startMs, endMs, totalDurationMs, color, cutSafe]);

  return (
    <canvas
      ref={canvas}
      className={className ? `vr-wave ${className}` : "vr-wave"}
      data-cut={cutSafe === undefined ? undefined : cutSafe ? "safe" : "warn"}
      style={{ height }}
    />
  );
}
