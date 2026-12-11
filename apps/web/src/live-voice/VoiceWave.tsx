import { useEffect, useRef } from "react";
import { type Rgb, rgbOf, WAVE_BANDS, WavePainter } from "./voice-wave";

/** The Doug's green and the text's white, if the identity's tokens can't be read. */
const DOUG_GREEN: Rgb = [217, 119, 6];
const INK: Rgb = [237, 237, 237];

/** Fills one's own voice's bands into `me` and everyone else's into `them` (both zeroed first), 0 to 1. */
export type ReadSpectrum = (me: Float32Array, them: Float32Array) => void;

const calm = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * The voice wave along a call's bottom edge (`voice-wave.ts`): two canvases the size of the box, the crisp dots and their
 * glow (blurred by the CSS), drawn each frame from `read` without a React render. Decorative: hidden from readers, the
 * call's words and controls say the same.
 */
export function VoiceWave({ read, pitch = 10, className }: { read: ReadSpectrum; pitch?: number; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const dotsRef = useRef<HTMLCanvasElement>(null);
  const glowRef = useRef<HTMLCanvasElement>(null);
  const readRef = useRef(read);
  readRef.current = read;

  useEffect(() => {
    const el = box.current;
    const dots = dotsRef.current?.getContext("2d");
    const glow = glowRef.current?.getContext("2d") ?? null;
    if (!el || !dots) return;
    const painter = new WavePainter();
    const me = new Float32Array(WAVE_BANDS);
    const them = new Float32Array(WAVE_BANDS);
    const size = { width: 0, height: 0, ratio: 1 };
    const look = { pitch, off: "rgb(255 255 255 / 0.08)", them: DOUG_GREEN, me: INK, still: calm() };
    const fit = () => {
      size.width = el.clientWidth;
      size.height = el.clientHeight;
      size.ratio = Math.min(2, window.devicePixelRatio || 1);
      for (const canvas of [dotsRef.current, glowRef.current]) {
        if (!canvas) continue;
        canvas.width = Math.round(size.width * size.ratio);
        canvas.height = Math.round(size.height * size.ratio);
      }
      const css = getComputedStyle(el);
      look.off = css.getPropertyValue("--lv-wave-off").trim() || look.off;
      look.them = rgbOf(css.getPropertyValue("--lv-wave-them")) ?? DOUG_GREEN;
      look.me = rgbOf(css.getPropertyValue("--lv-wave-me")) ?? INK;
    };
    fit();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(fit) : null;
    observer?.observe(el);
    let frame = 0;
    const tick = (time: number) => {
      me.fill(0);
      them.fill(0);
      readRef.current(me, them);
      if (size.width > 0 && size.height > 0) painter.paint(dots, glow, size, me, them, look, time);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [pitch]);

  return (
    <div ref={box} className={className ? `lv-wave ${className}` : "lv-wave"} aria-hidden="true">
      <canvas ref={glowRef} className="lv-wave__glow" />
      <canvas ref={dotsRef} className="lv-wave__dots" />
    </div>
  );
}
