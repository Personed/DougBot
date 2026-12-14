/**
 * A short burst of light from a point on screen, for the moments that unblock work (an approval), and confetti for a
 * moment that ends something well. Soft round sparks in the identity's colors (the lime `--db-verde-acento`, the
 * silver, white), drawn at the screen's own resolution: no pixels (the owner, 27 November 2026, "troca tudo que é
 * pixel pela nossa ID visual"). Each draws for about a second on a fixed canvas (so the element that started it may
 * re-render or go away) and then removes it. Reduced motion or no 2D context: nothing happens.
 */
import { prefersReducedMotion } from "./engine";

/** The identity's spark colors, read from the page's tokens (lime twice as often, silver, white). */
export function sparkTones(): string[] {
  const css = typeof document !== "undefined" ? getComputedStyle(document.documentElement) : null;
  const lime = css?.getPropertyValue("--db-verde-acento").trim() || "#f59e0b";
  const silver = css?.getPropertyValue("--db-texto-3").trim() || "#a3a39e";
  return [lime, lime, silver, "#ffffff"];
}

/** A canvas over `box` (viewport pixels) at the screen's resolution, drawn in CSS pixels; null without a 2D context. */
function overlay(box: { left: number; top: number; width: number; height: number }) {
  if (prefersReducedMotion() || typeof requestAnimationFrame !== "function" || typeof document === "undefined")
    return null;
  const canvas = document.createElement("canvas");
  const ctx = context2d(canvas);
  if (!ctx) return null;
  const dpr = Math.min(2, typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? devicePixelRatio : 1);
  canvas.className = "ac-sky-burst";
  canvas.setAttribute("aria-hidden", "true");
  canvas.width = Math.round(box.width * dpr);
  canvas.height = Math.round(box.height * dpr);
  canvas.style.left = `${Math.round(box.left)}px`;
  canvas.style.top = `${Math.round(box.top)}px`;
  canvas.style.width = `${box.width}px`;
  canvas.style.height = `${box.height}px`;
  document.body.append(canvas);
  ctx.setTransform?.(dpr, 0, 0, dpr, 0, 0);
  return { canvas, ctx };
}

/** One soft spark: a round core and a faint halo around it. */
function spark(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string, alpha: number) {
  ctx.fillStyle = color;
  ctx.globalAlpha = alpha * 0.25;
  ctx.beginPath();
  ctx.arc(x, y, r * 2.4, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * `at` in viewport coordinates. `_tones` and `_body` are kept for callers: the sparks are the identity's colors, the
 * same for every agent (an agent's color stays on its face).
 */
export function pixelBurst(at: { x: number; y: number }, _tones?: readonly string[], _body?: string) {
  const W = 420;
  const H = 300;
  const o = overlay({ left: at.x - W / 2, top: at.y - H * 0.75, width: W, height: H });
  if (!o) return;
  const { canvas, ctx } = o;
  const tones = sparkTones();
  const cx = W / 2;
  const cy = H * 0.75;
  const parts = Array.from({ length: 48 }, () => {
    const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.6;
    const sp = 60 + Math.random() * 200;
    return {
      x: cx,
      y: cy,
      vx: Math.cos(a) * sp,
      vy: Math.sin(a) * sp,
      life: 0.6 + Math.random() * 0.7,
      color: tones[(Math.random() * tones.length) | 0] ?? "#ffffff",
      r: 1.2 + Math.random() * 1.8,
    };
  });
  let last = performance.now();
  let alive = parts;
  const frame = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    ctx.clearRect(0, 0, W, H);
    alive = alive.filter((p) => {
      p.life -= dt;
      return p.life > 0;
    });
    for (const p of alive) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.96;
      p.vy = p.vy * 0.96 - 18 * dt;
      spark(ctx, p.x, p.y, p.r, p.color, Math.min(1, p.life * 2.2));
    }
    ctx.globalAlpha = 1;
    if (alive.length) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}

/** How long the confetti falls, in seconds. */
const CONFETTI_SECONDS = 1.2;

/**
 * Confetti from a point on screen, for a moment that ends something well (the invitations sent, ADR 0090): small
 * round-ended petals in the lime, the silver and the page's ink, thrown up and falling for about a second on a canvas
 * over the whole window, then removed.
 */
export function pixelConfetti(at: { x: number; y: number }) {
  if (typeof window === "undefined") return;
  const W = window.innerWidth;
  const H = window.innerHeight;
  const o = overlay({ left: 0, top: 0, width: W, height: H });
  if (!o) return;
  const { canvas, ctx } = o;
  const ink = getComputedStyle(document.documentElement).getPropertyValue("--ink").trim() || "#151514";
  const tones = [...sparkTones(), ink];
  // In pixels per second: thrown up and a little to the right, slowed by the air, pulled down.
  const parts = Array.from({ length: 46 }, (_, i) => {
    const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.4;
    const sp = (3 + Math.random() * 4.5) * 60;
    return {
      x: at.x,
      y: at.y,
      vx: Math.cos(a) * sp + 72,
      vy: Math.sin(a) * sp,
      color: tones[i % tones.length] ?? ink,
      size: 4 + Math.random() * 3,
      turn: Math.random() * Math.PI,
      spin: (Math.random() - 0.5) * 12,
    };
  });
  const start = performance.now();
  let last = start;
  const frame = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    const t = (now - start) / 1000;
    last = now;
    ctx.clearRect(0, 0, W, H);
    ctx.globalAlpha = Math.max(0, 1 - t / (CONFETTI_SECONDS - 0.03));
    const drag = 0.985 ** (dt * 60);
    for (const p of parts) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 576 * dt;
      p.vx *= drag;
      p.turn += p.spin * dt;
      // A petal turning in the air: as wide as it is long face-on, a sliver edge-on.
      const w = Math.max(1, p.size * Math.abs(Math.cos(p.turn)));
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, w / 2, p.size / 2, p.turn * 0.3, 0, Math.PI * 2);
      ctx.fill();
    }
    if (t < CONFETTI_SECONDS) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  try {
    return canvas.getContext("2d");
  } catch {
    return null;
  }
}
