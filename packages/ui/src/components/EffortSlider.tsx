import { type ReactNode, useEffect, useRef, useState } from "react";
import { cx } from "../cx";
import { reduced } from "./canvas-kit";
import { useLocked } from "./Field";
import { useHeldStep } from "./held-step";

export interface EffortSliderStep<V extends string> {
  value: V;
  label: string;
}

/** The greens the bar's sparks are drawn in, below the top step. */
const SPARKS = ["#f3bd4a", "#7ee36a", "#4fd1a1", "#ffd78a", "#ffffff"];
/** The galaxy's colors, green, white and silver: the squares that twinkle on the bar and the sparks around the brain at the top step. */
const GALAXY = ["#f3bd4a", "#dcd45c", "#ffd78a", "#ffffff", "#e4e7e2", "#b9bfb6", "#f5e69a"];

/** A cell's fixed random number (0..1), so a square keeps its color and its rhythm from frame to frame. */
const hash = (a: number, b: number) => {
  const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return s - Math.floor(s);
};

/** A spark in flight, in the canvas's CSS pixels: where, how fast, how much life is left (1 → 0). */
export interface EffortSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  decay: number;
  size: number;
  color: string;
}

/** A ring going out from a level the brain just reached: where, and how far it has gone (0 → 1). */
export interface EffortRipple {
  x: number;
  age: number;
  color: string;
}

/**
 * Draws one frame of the bar (exported for tests). `pos` is where the brain is, in steps (0..steps-1); `galaxy`
 * (0..1) how far the top step's sky has come in; `t` the clock in ms (0 stands still); `sparks` and `ripples` what
 * flies around it. The canvas spills `bleed` px past the bar on every side, room for the glow and the sparks.
 */
export function drawEffortBar(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  opts: {
    pos: number;
    steps: number;
    recommended: number;
    galaxy: number;
    t: number;
    bleed: number;
    inset: number;
    track: string;
    fill: string;
    dot: string;
    sparks?: readonly EffortSpark[];
    ripples?: readonly EffortRipple[];
  },
) {
  const dpr = Math.min(2, typeof devicePixelRatio === "number" ? devicePixelRatio || 1 : 1);
  const W = Math.round(canvas.clientWidth * dpr);
  const H = Math.round(canvas.clientHeight * dpr);
  if (!W || !H) return;
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }
  ctx.clearRect(0, 0, W, H);
  const b = opts.bleed * dpr;
  const x0 = b;
  const x1 = W - b;
  const y0 = b;
  const y1 = H - b;
  const cy = (y0 + y1) / 2;
  const h = y1 - y0;
  const r = h / 2;
  const n = Math.max(2, opts.steps);
  const pad = opts.inset * dpr;
  const at = (i: number) => x0 + pad + ((x1 - x0 - 2 * pad) * i) / (n - 1);
  const thumb = at(Math.max(0, Math.min(n - 1, opts.pos)));
  const level = Math.max(0, Math.min(1, opts.pos / (n - 1)));
  const g = opts.galaxy;
  const rounded = (x: number, w: number) => {
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") ctx.roundRect(x, y0, w, h, Math.min(r, w / 2));
    else ctx.rect(x, y0, w, h);
  };

  // The bar, then its fill up to the brain: green, deepening into the night sky at the top step.
  rounded(x0, x1 - x0);
  ctx.fillStyle = opts.track;
  ctx.fill();
  if (g > 0) {
    ctx.globalAlpha = g;
    ctx.fillStyle = "#121611";
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  const reach = Math.max(h, thumb - x0 + h / 2);
  ctx.save();
  rounded(x0, reach);
  ctx.clip();
  const grad = ctx.createLinearGradient(x0, 0, x0 + reach, 0);
  grad.addColorStop(0, "transparent");
  grad.addColorStop(1, opts.fill);
  ctx.globalAlpha = 0.9 * (1 - g);
  ctx.fillStyle = grad;
  ctx.fillRect(x0, y0, reach, h);
  // A light that runs along the fill toward the brain, faster the harder it thinks.
  if (opts.t) {
    const period = 1700 - 1100 * level;
    for (let k = 0; k < 2; k++) {
      const p = ((opts.t / period + k * 0.5) % 1) * 1.4 - 0.2;
      const sx = x0 + p * reach;
      const sw = Math.max(18 * dpr, reach * 0.22);
      const shine = ctx.createLinearGradient(sx - sw, 0, sx + sw, 0);
      shine.addColorStop(0, "rgba(255,255,255,0)");
      shine.addColorStop(0.5, `rgba(255,255,255,${0.55 * (1 - g * 0.6)})`);
      shine.addColorStop(1, "rgba(255,255,255,0)");
      ctx.globalAlpha = 0.35 + 0.5 * level;
      ctx.fillStyle = shine;
      ctx.fillRect(sx - sw, y0, sw * 2, h);
    }
  }
  ctx.restore();

  // The galaxy: squares on a grid, sparse on the left and dense by the brain, each twinkling at its own pace.
  if (g > 0) {
    ctx.save();
    rounded(x0, x1 - x0);
    ctx.clip();
    const cell = Math.max(3, Math.round(3 * dpr));
    const gap = Math.max(1, Math.round(1.5 * dpr));
    const stride = cell + gap;
    const rows = Math.max(1, Math.floor((h - gap) / stride));
    const top = y0 + (h - rows * stride + gap) / 2;
    const cols = Math.ceil((thumb - x0) / stride);
    // The sky drifts toward the brain, a cell at a time.
    const drift = opts.t ? Math.floor(opts.t / 90) : 0;
    for (let c = 0; c < cols; c++) {
      const x = x0 + c * stride;
      const near = (x - x0) / Math.max(1, thumb - x0);
      const col = c - drift;
      for (let row = 0; row < rows; row++) {
        const k = hash(col, row);
        if (k > 0.25 + 0.7 * near) continue;
        const beat = opts.t ? 0.5 + 0.5 * Math.sin(opts.t / (260 + 420 * hash(row, col)) + k * 40) : 0.75;
        ctx.globalAlpha = g * (0.18 + 0.8 * near) * (0.3 + 0.7 * beat);
        ctx.fillStyle = GALAXY[Math.floor(hash(col + 7, row + 3) * GALAXY.length)] ?? "#fff";
        ctx.fillRect(x, top + row * stride, cell, cell);
      }
    }
    ctx.restore();
  }

  // One dot per step past the brain, and a short mark at the recommended one.
  for (let i = 0; i < n; i++) {
    const x = at(i);
    if (i === opts.recommended) {
      ctx.globalAlpha = 0.55 + 0.3 * g;
      ctx.fillStyle = g > 0.5 ? "#eef3ea" : opts.dot;
      const w = 2 * dpr;
      ctx.fillRect(x - w / 2, y0 + h * 0.22, w, h * 0.56);
    } else if (x > thumb + 6 * dpr) {
      // The dots ahead breathe one after another, as if they called the brain on.
      const wave = opts.t ? 0.5 + 0.5 * Math.sin(opts.t / 260 - i * 0.9) : 0.5;
      ctx.globalAlpha = 0.45 + 0.4 * wave;
      ctx.fillStyle = opts.dot;
      ctx.beginPath();
      ctx.arc(x, cy, (1.2 + 0.5 * wave) * dpr, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;

  // The rings going out from the level the brain just reached.
  for (const ring of opts.ripples ?? []) {
    const e = 1 - (1 - ring.age) ** 3;
    ctx.globalAlpha = (1 - ring.age) * 0.8;
    ctx.strokeStyle = ring.color;
    ctx.lineWidth = (2.5 - 1.5 * ring.age) * dpr;
    ctx.beginPath();
    ctx.ellipse(ring.x * dpr, cy, (8 + 26 * e) * dpr, (8 + 18 * e) * dpr, 0, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Around the brain: a soft light that grows with the level, and the night sky's own at the top step.
  const halo = ctx.createRadialGradient(thumb, cy, 0, thumb, cy, b * (0.45 + 0.5 * level + 0.3 * g));
  const pulse = opts.t ? 0.75 + 0.25 * Math.sin(opts.t / (420 - 220 * level)) : 0.85;
  halo.addColorStop(0, g > 0.5 ? `rgba(255, 247, 214, ${0.6 * pulse})` : `rgba(243, 189, 74, ${0.35 * pulse})`);
  halo.addColorStop(0.5, g > 0.5 ? `rgba(243, 189, 74, ${0.25 * pulse})` : `rgba(126, 227, 106, ${0.12 * pulse})`);
  halo.addColorStop(1, "rgba(0, 0, 0, 0)");
  ctx.fillStyle = halo;
  ctx.fillRect(thumb - b * 1.3, 0, b * 2.6, H);
  if (g > 0) {
    const rays = 16;
    const spark = Math.max(1, Math.round(1.5 * dpr));
    for (let i = 0; i < rays; i++) {
      const a = (i / rays) * Math.PI * 2 + hash(i, 1) * 0.4 + (opts.t ? opts.t / 4000 : 0);
      const speed = 0.7 + hash(i, 2) * 0.9;
      const life = opts.t ? (opts.t / 1000) * speed + hash(i, 3) : 0.5;
      for (let j = 0; j < 3; j++) {
        const p = (life + j / 3) % 1;
        const d = (h * 0.75 + p * b * 0.9) * (0.8 + hash(i, j) * 0.4);
        ctx.globalAlpha = g * (1 - p) * 0.95;
        ctx.fillStyle = GALAXY[(i + j) % GALAXY.length] ?? "#fff";
        ctx.fillRect(Math.round(thumb + Math.cos(a) * d), Math.round(cy + Math.sin(a) * d), spark, spark);
      }
    }
  }

  // The sparks: a trail while the brain runs, a burst when it lands, a big one when the sky opens.
  for (const s of opts.sparks ?? []) {
    ctx.globalAlpha = Math.max(0, s.life);
    ctx.fillStyle = s.color;
    const size = Math.max(1, Math.round(s.size * dpr * (0.5 + 0.5 * s.life)));
    ctx.fillRect(Math.round(s.x * dpr - size / 2), Math.round(s.y * dpr - size / 2), size, size);
  }
  ctx.globalAlpha = 1;
}

/** The brain the bar is moved by: two lobes and their folds, drawn in the current color. */
function BrainMark() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" className="ac-effortbar__brain">
      <path
        className="ac-effortbar__lobes"
        d="M10 3.5C8.6 2.6 6.6 2.9 5.9 4.4 4.3 4.5 3.2 5.9 3.6 7.4 2.4 8.2 2.3 10 3.3 10.9 2.6 12.3 3.4 14 4.9 14.3 5.2 15.9 6.9 16.9 8.4 16.3 8.9 16.8 9.5 17 10 17 10.5 17 11.1 16.8 11.6 16.3 13.1 16.9 14.8 15.9 15.1 14.3 16.6 14 17.4 12.3 16.7 10.9 17.7 10 17.6 8.2 16.4 7.4 16.8 5.9 15.7 4.5 14.1 4.4 13.4 2.9 11.4 2.6 10 3.5Z"
      />
      <path
        className="ac-effortbar__folds"
        d="M10 3.6V16.9M6.2 7.2C7.2 7.4 7.8 8.2 7.7 9.2M5 11.4C6.2 10.9 7.4 11.5 7.7 12.6M13.8 7.2C12.8 7.4 12.2 8.2 12.3 9.2M15 11.4C13.8 10.9 12.6 11.5 12.3 12.6"
      />
    </svg>
  );
}

/** Room around the bar for the glow and the sparks; the brain's half width keeps it inside the bar's ends. */
const BLEED = 28;
const INSET = 11;
/** The brain's spring: how hard it pulls toward its level, and how much of its speed it keeps each frame. */
const PULL = 0.14;
const KEEP = 0.72;

/**
 * How hard an AI thinks, as a bar from "faster" to "smarter": the label and the chosen level on top (the level
 * blurring into the next as it changes), the two ends' words, a bar with one dot per level and a brain to drag along
 * it, and "recommended" under the level that is. The brain springs to its level, leans and squashes as it runs, leaves
 * sparks behind it and lands with a ring and a burst; the fill shines and the brain breathes faster the harder it
 * thinks. At `galaxy`'s level the bar turns into a night sky that twinkles and the brain lights up. Drag or click the
 * bar, or the arrow keys, Home and End (`role="slider"`, one tab stop). Still with reduced motion.
 */
export function EffortSlider<V extends string>({
  value,
  onValueChange,
  steps,
  label,
  faster,
  smarter,
  recommended,
  recommendedLabel,
  galaxy,
  unset,
  hint,
  disabled: off,
  className,
}: {
  /** Null: nothing chosen yet, the brain rests at `recommended`, faint. */
  value: V | null;
  /** A promise it returns is the save (the fresh `value` read back included): the bar holds its level until it ends. */
  // biome-ignore lint/suspicious/noConfusingVoidType: a handler that saves nothing returns nothing
  onValueChange: (value: V) => void | Promise<unknown>;
  steps: EffortSliderStep<V>[];
  label: string;
  faster: string;
  smarter: string;
  recommended?: V;
  recommendedLabel?: string;
  /** The level whose bar is a galaxy (the top one, where it exists). */
  galaxy?: V;
  /** The level's name while nothing is chosen. */
  unset?: string;
  /** Beside the level, an ⓘ with what it means. */
  hint?: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  const locked = useLocked();
  const disabled = off || locked;
  const n = steps.length;
  const rec = Math.max(
    0,
    steps.findIndex((s) => s.value === recommended),
  );
  const chosen = steps.findIndex((s) => s.value === value);
  const { held, choose } = useHeldStep(value, steps, onValueChange);
  const index = held ?? (chosen < 0 ? rec : chosen);
  const galaxyAt = galaxy ? steps.findIndex((s) => s.value === galaxy) : -1;
  // While dragging: where the brain is, in steps (0..n-1).
  const [drag, setDrag] = useState<number | null>(null);
  const shown = drag === null ? index : Math.round(drag);
  const current = chosen < 0 && drag === null && held === null ? null : steps[shown];
  const lit = galaxyAt >= 0 && shown === galaxyAt;
  const still = reduced();
  const canvas = useRef<HTMLCanvasElement>(null);
  const brain = useRef<HTMLSpanElement>(null);
  const motion = useRef({
    pos: index,
    vel: 0,
    target: index,
    galaxy: lit ? 1 : 0,
    lit,
    landed: index,
    sparks: [] as EffortSpark[],
    ripples: [] as EffortRipple[],
    last: 0,
  });
  motion.current.target = drag ?? index;
  motion.current.lit = lit;
  const frameKey = still ? `${index}:${drag}:${lit}` : "";

  // biome-ignore lint/correctness/useExhaustiveDependencies: frameKey repaints a still bar when the choice moves
  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext?.("2d");
    if (!c || !ctx) return;
    const css = getComputedStyle(c);
    const read = (name: string, or: string) => css.getPropertyValue(name).trim() || or;
    let colors = { track: "", fill: "", dot: "" };
    let frame = 0;
    let raf = 0;
    const m = motion.current;
    const xOf = (pos: number) => BLEED + INSET + ((c.clientWidth - 2 * BLEED - 2 * INSET) * pos) / Math.max(1, n - 1);
    const cy = () => c.clientHeight / 2;
    const burst = (x: number, count: number, force: number, palette: readonly string[]) => {
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const v = force * (0.4 + Math.random() * 0.8);
        m.sparks.push({
          x,
          y: cy(),
          vx: Math.cos(a) * v,
          vy: Math.sin(a) * v * 0.8 - 0.6,
          life: 1,
          decay: 0.015 + Math.random() * 0.025,
          size: 1.5 + Math.random() * 2,
          color: palette[Math.floor(Math.random() * palette.length)] ?? "#fff",
        });
      }
    };
    const paint = (now: number) => {
      // The theme can change under us: the colors are read again now and then.
      if (frame++ % 30 === 0)
        colors = {
          track: read("--effortbar-track", "rgba(0,0,0,.07)"),
          fill: read("--effortbar-fill", "#7ed957"),
          dot: read("--effortbar-dot", "#8a8a85"),
        };
      const level = m.pos / Math.max(1, n - 1);
      if (still) {
        m.pos = m.target;
        m.vel = 0;
        m.galaxy = m.lit ? 1 : 0;
      } else {
        // A spring, so the brain overshoots its level a little and settles.
        m.vel = (m.vel + (m.target - m.pos) * PULL) * KEEP;
        m.pos += m.vel;
        const wasLit = m.galaxy > 0.5;
        m.galaxy += ((m.lit ? 1 : 0) - m.galaxy) * 0.07;
        const x = xOf(m.pos);
        // A trail of sparks while it runs.
        const speed = Math.abs(m.vel);
        if (speed > 0.01) {
          const count = Math.min(4, Math.ceil(speed * 30));
          for (let i = 0; i < count; i++)
            m.sparks.push({
              x: x - Math.sign(m.vel) * 8 + (Math.random() - 0.5) * 6,
              y: cy() + (Math.random() - 0.5) * 10,
              vx: -m.vel * 40 * (0.3 + Math.random() * 0.7),
              vy: (Math.random() - 0.5) * 1.4,
              life: 0.9,
              decay: 0.03 + Math.random() * 0.03,
              size: 1.5 + Math.random() * 1.5,
              color: (m.lit ? GALAXY : SPARKS)[Math.floor(Math.random() * (m.lit ? GALAXY : SPARKS).length)] ?? "#fff",
            });
        }
        // Landing on a level: a ring and a burst, bigger the higher it is; the sky opening: a big one.
        const near = Math.round(m.pos);
        if (Math.abs(m.pos - near) < 0.08 && near !== m.landed && Math.abs(m.target - near) < 0.5) {
          m.landed = near;
          const hi = near / Math.max(1, n - 1);
          m.ripples.push({ x: xOf(near), age: 0, color: m.lit ? "#e9f5dd" : "#e1cf5d" });
          burst(xOf(near), 8 + Math.round(14 * hi), 1.6 + 2.2 * hi, m.lit ? GALAXY : SPARKS);
        }
        if (!wasLit && m.galaxy > 0.5) {
          burst(x, 70, 5, GALAXY);
          m.ripples.push({ x, age: 0, color: "#ffffff" }, { x, age: -0.25, color: "#f3bd4a" });
        }
        // Now and then at the top step, the brain throws a spark or two on its own.
        if (m.lit && Math.random() < 0.25) burst(x, 1, 2.2, GALAXY);
        for (const s of m.sparks) {
          s.x += s.vx;
          s.y += s.vy;
          s.vx *= 0.94;
          s.vy = s.vy * 0.94 + 0.05;
          s.life -= s.decay;
        }
        m.sparks = m.sparks.filter((s) => s.life > 0).slice(-260);
        for (const ring of m.ripples) ring.age += 0.028;
        m.ripples = m.ripples.filter((ring) => ring.age < 1);
      }
      if (brain.current) {
        // It leans into the run and squashes, then breathes: faster and deeper the harder it thinks, a sway at the top.
        const lean = Math.max(-28, Math.min(28, m.vel * 220));
        const squash = Math.min(0.28, Math.abs(m.vel) * 2.2);
        const t = still ? 0 : now;
        const breath = t ? Math.sin(t / (520 - 300 * level)) * (0.03 + 0.06 * level + 0.06 * m.galaxy) : 0;
        const sway = t ? Math.sin(t / 380) * 9 * m.galaxy : 0;
        const bob = t ? Math.sin(t / 300) * 1.5 * (level + m.galaxy) : 0;
        brain.current.style.transform =
          `translate(calc(-50% + ${xOf(m.pos) - BLEED - INSET}px), calc(-50% + ${bob}px)) ` +
          `rotate(${lean + sway}deg) scale(${1 + squash + breath + 0.15 * m.galaxy}, ${1 - squash * 0.6 + breath + 0.15 * m.galaxy})`;
      }
      drawEffortBar(ctx, c, {
        pos: m.pos,
        steps: n,
        recommended: recommended ? rec : -1,
        galaxy: m.galaxy,
        t: still ? 0 : now,
        bleed: BLEED,
        inset: INSET,
        sparks: m.sparks,
        ripples: m.ripples.filter((ring) => ring.age >= 0),
        ...colors,
      });
      if (!still) raf = requestAnimationFrame(paint);
    };
    raf = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(raf);
  }, [n, rec, recommended, still, frameKey]);

  const reach = (x: number) => {
    const r = canvas.current?.getBoundingClientRect();
    if (!r?.width) return null;
    const span = r.width - 2 * BLEED - 2 * INSET;
    return Math.min(n - 1, Math.max(0, ((x - r.left - BLEED - INSET) / Math.max(1, span)) * (n - 1)));
  };
  return (
    <div
      className={cx("ac-effortbar", disabled && "ac-effortbar--off", lit && "ac-effortbar--galaxy", className)}
      data-unset={current ? undefined : ""}
    >
      <div className="ac-effortbar__head ac-hintline">
        <span className="ac-effortbar__label">{label}</span>
        <span key={current?.value ?? ""} className="ac-effortbar__value">
          {current?.label ?? unset}
        </span>
        {hint && <span className="ac-effortbar__hint">{hint}</span>}
      </div>
      <div className="ac-effortbar__ends" aria-hidden="true">
        <span>{faster}</span>
        <span>{smarter}</span>
      </div>
      <div
        className="ac-effortbar__track"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={1}
        aria-valuemax={n}
        aria-valuenow={current ? shown + 1 : undefined}
        aria-valuetext={current?.label ?? unset}
        aria-disabled={disabled || undefined}
        onKeyDown={(e) => {
          if (disabled) return;
          const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
          if (by) choose(index + by);
          else if (e.key === "Home") choose(0);
          else if (e.key === "End") choose(n - 1);
          else return;
          e.preventDefault();
        }}
        onPointerDown={(e) => {
          if (disabled) return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          setDrag(reach(e.clientX));
        }}
        onPointerMove={(e) => {
          if (drag !== null) setDrag(reach(e.clientX) ?? drag);
        }}
        onPointerUp={() => {
          if (drag === null) return;
          setDrag(null);
          choose(Math.round(drag));
        }}
        onPointerCancel={() => setDrag(null)}
      >
        <canvas ref={canvas} className="ac-effortbar__sky" style={{ inset: -BLEED }} />
        <span ref={brain} className="ac-effortbar__thumb" style={{ left: INSET }}>
          <BrainMark />
        </span>
      </div>
      {recommended && recommendedLabel && (
        <div className="ac-effortbar__under" aria-hidden="true">
          <span
            style={{
              left: `calc(${INSET}px + (100% - ${2 * INSET}px) * ${rec / Math.max(1, n - 1)})`,
            }}
          >
            {recommendedLabel}
          </span>
        </div>
      )}
    </div>
  );
}
