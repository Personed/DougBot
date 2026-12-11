import { useEffect, useRef } from "react";

/*
 * What the drawings still made on a canvas share (the pixel art's own pieces, `PIXEL_ART`, and the few smooth
 * drawings that need a canvas). The run marks, plans and strips are plain elements now (RunPixels.tsx).
 */

export const reduced = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches === true;

/** A color token as "#rrggbb" (the mixer reads six digits: "#fff" would come out blue). */
export function token(el: Element, name: string, fallback: string) {
  const v = getComputedStyle(el).getPropertyValue(name).trim();
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v)) return v.slice(0, 7);
  if (/^#[0-9a-f]{3,4}$/i.test(v)) return `#${[...v.slice(1, 4)].map((c) => c + c).join("")}`;
  return fallback;
}

/**
 * Runs a draw function: once (reduced motion, nothing moving) or about 12 times a second while mounted, and again as
 * the theme changes: what it draws reads the theme's colors, and a still one would keep the old ones.
 */
export function useCanvas(
  draw: (ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement, t: number) => void,
  moving: boolean,
) {
  const ref = useRef<HTMLCanvasElement>(null);
  const fn = useRef(draw);
  fn.current = draw;
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext?.("2d");
    if (!canvas || !ctx) return;
    const paint = () => fn.current(ctx, canvas, performance.now() / 1000);
    paint();
    if (!moving || reduced()) return;
    const timer = setInterval(() => {
      if (!document.hidden && canvas.isConnected) paint();
    }, 80);
    return () => clearInterval(timer);
  });
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext?.("2d");
    if (!canvas || !ctx || typeof MutationObserver === "undefined") return;
    const again = () => fn.current(ctx, canvas, performance.now() / 1000);
    const theme = new MutationObserver(again);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => theme.disconnect();
  }, []);
  return ref;
}
