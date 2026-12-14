import { type ReactNode, useEffect, useRef, useState } from "react";
import { bodyTones } from "../agent/engine.js";
import { cx } from "../cx";
import { onSight, sight } from "../sight";
import { onThemeChange } from "../theme";
import type { AgentColor } from "./AgentLook";
import { reduced, token } from "./canvas-kit";
import { useLocked } from "./Field";
import { useHeldStep } from "./held-step";

export interface EffortStep<V extends string> {
  value: V;
  label: string;
}

/**
 * Draws one frame (exported for tests and prototypes), TALOS's way (no pixel art): one rounded bar per step,
 * climbing left to right, a gap between them. Bars up to `pos` (in steps, 0..steps) fill in the agent's tone, the
 * bar being reached fills as far as `pos` goes; the rest stays in the faint tone. `t` breathes the reached bar's top
 * a little (0 stands still).
 */
export function drawEffort(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  opts: {
    pos: number;
    steps: number;
    t: number;
    fill: string;
    tip: string;
    ink: string;
    off: string;
    width?: number;
    height?: number;
  },
) {
  const dpr = Math.min(2, typeof devicePixelRatio === "number" ? devicePixelRatio || 1 : 1);
  const W = Math.round((opts.width ?? canvas.clientWidth) * dpr);
  const H = Math.round((opts.height ?? canvas.clientHeight) * dpr);
  if (!W || !H) return;
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }
  ctx.clearRect(0, 0, W, H);
  const n = Math.max(1, opts.steps);
  const gap = Math.round(6 * dpr);
  const bw = (W - gap * (n - 1)) / n;
  const r = Math.min(bw / 2, 8 * dpr);
  const bar = (x: number, y: number, w: number, h: number) => {
    ctx.beginPath();
    if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
    else ctx.rect(x, y, w, h);
    ctx.fill();
  };
  for (let i = 0; i < n; i++) {
    const h = Math.round(H * (0.3 + (0.7 * i) / Math.max(1, n - 1)));
    const x = i * (bw + gap);
    const y = H - h;
    ctx.globalAlpha = 0.22;
    ctx.fillStyle = opts.off;
    bar(x, y, bw, h);
    const share = Math.max(0, Math.min(1, opts.pos - i));
    if (share > 0) {
      ctx.globalAlpha = 1;
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, 0, bw * share, H);
      ctx.clip();
      const g = ctx.createLinearGradient(0, y, 0, H);
      g.addColorStop(0, opts.tip);
      g.addColorStop(1, opts.fill);
      ctx.fillStyle = g;
      bar(x, y, bw, h);
      ctx.restore();
    }
  }
  ctx.globalAlpha = 1;
}

/**
 * How much an agent thinks, as a slider: a ramp of
 * rounded bars in the agent's color fills up to the chosen step, the step names
 * under it, the label and what the step means on the line above. Drag or click
 * the ramp, click a name, or the arrow keys (`role="slider"`, one tab stop).
 * Still with reduced motion.
 */
export function EffortPixels<V extends string>({
  value,
  onValueChange,
  steps,
  label,
  hint,
  unset,
  color = "sky",
  disabled: off,
  className,
}: {
  /** Null: nothing chosen yet, the ramp stays empty. */
  value: V | null;
  /** A promise it returns is the save (the fresh `value` read back included): the ramp holds its level until it ends. */
  // biome-ignore lint/suspicious/noConfusingVoidType: a handler that saves nothing returns nothing
  onValueChange: (value: V) => void | Promise<unknown>;
  steps: EffortStep<V>[];
  label: string;
  /** What a step means (null: nothing chosen), on the label's line; follows the finger while dragging. */
  hint?: (value: V | null) => ReactNode;
  /** The ramp's name while nothing is chosen. */
  unset?: string;
  color?: AgentColor;
  disabled?: boolean;
  className?: string;
}) {
  const locked = useLocked();
  const disabled = off || locked;
  const canvas = useRef<HTMLCanvasElement>(null);
  const n = steps.length;
  const { held, choose } = useHeldStep(value, steps, onValueChange);
  const index = held ?? steps.findIndex((s) => s.value === value);
  // While dragging: how far the fill reaches, in steps.
  const [drag, setDrag] = useState<number | null>(null);
  const shown = drag === null ? index : Math.min(n - 1, Math.max(0, Math.ceil(drag) - 1));
  const motion = useRef({ pos: index + 1, target: index + 1 });
  motion.current.target = drag ?? index + 1;
  const still = reduced();
  // Still: a new frame only when the choice moves.
  const frameKey = still ? `${index}:${drag}` : "";

  const wakeRef = useRef<() => void>(() => {});

  // Animate toward `target` and settle to 0 rAF frames when reached; only theme/resize/target/sight wake it.
  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext?.("2d");
    if (!c || !ctx) return;
    const tones = bodyTones(color);
    let colors = { ink: token(c, "--ink", "#151514"), off: token(c, "--faint", "#6f6f6a") };
    let size = { width: c.clientWidth, height: c.clientHeight };
    let raf = 0;

    const paint = (now: number) => {
      raf = 0;
      const m = motion.current;
      const settled = still || Math.abs(m.target - m.pos) < 0.002;
      m.pos = settled ? m.target : m.pos + (m.target - m.pos) * 0.16;
      drawEffort(ctx, c, {
        pos: m.pos,
        steps: n,
        t: still ? 0 : now,
        fill: tones[1] ?? "#5b8def",
        tip: tones[3] ?? "#9cc0ff",
        width: size.width,
        height: size.height,
        ...colors,
      });
      if (!settled && sight() !== "away" && sight() !== "hidden") {
        raf = requestAnimationFrame(paint);
      }
    };

    const wake = () => {
      if (!raf) raf = requestAnimationFrame(paint);
    };
    wakeRef.current = wake;

    const ro =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => {
            size = { width: c.clientWidth, height: c.clientHeight };
            wake();
          })
        : null;
    ro?.observe(c);
    const stopTheme = onThemeChange(() => {
      colors = { ink: token(c, "--ink", "#151514"), off: token(c, "--faint", "#6f6f6a") };
      wake();
    });
    const stopSight = onSight((next) => {
      if (next === "away" || next === "hidden") {
        if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
      } else if (!still && Math.abs(motion.current.target - motion.current.pos) >= 0.002) {
        wake();
      }
    });

    wake();
    return () => {
      wakeRef.current = () => {};
      if (raf) cancelAnimationFrame(raf);
      ro?.disconnect();
      stopTheme();
      stopSight();
    };
  }, [color, n, still]);

  useEffect(() => {
    if (frameKey !== undefined && index >= -1 && (drag ?? -1) >= -1) wakeRef.current();
  }, [frameKey, index, drag]);

  const reach = (x: number) => {
    const r = canvas.current?.getBoundingClientRect();
    if (!r?.width) return null;
    return Math.min(n, Math.max(0.3, ((x - r.left) / r.width) * n));
  };
  const current = steps[shown];
  return (
    <div
      className={cx("ac-effort", disabled && "ac-effort--off", className)}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={1}
      aria-valuemax={n}
      aria-valuenow={current ? shown + 1 : undefined}
      aria-valuetext={current?.label ?? unset}
      aria-disabled={disabled || undefined}
      onKeyDown={(e) => {
        const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
        if (!by || disabled) return;
        e.preventDefault();
        choose(index + by);
      }}
    >
      <span className="ac-effort__head">
        <span>{label}</span>
        {hint && <span className="ac-effort__hint">{hint(current?.value ?? null)}</span>}
      </span>
      <canvas
        ref={canvas}
        className="ac-effort__ramp"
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
          choose(shown);
        }}
        onPointerCancel={() => setDrag(null)}
      />
      <span
        className="ac-effort__names"
        aria-hidden="true"
        style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}
      >
        {steps.map((s, i) => (
          <button
            key={s.value}
            type="button"
            tabIndex={-1}
            disabled={disabled}
            data-on={i === shown || undefined}
            onClick={() => choose(i)}
          >
            {s.label}
          </button>
        ))}
      </span>
    </div>
  );
}
