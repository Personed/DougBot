import { type CSSProperties, useEffect, useRef } from "react";
import { cx } from "../cx";
import { type Landing, openingFrame, switchFrame } from "../motion/doug-walk";
import { type DougStageHandle, mountDougStage } from "../stage/doug-stage";

const reducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches === true;

/**
 * The Doug walking into his tile (docs/adr/doug-0060-animations.md, addendum 2026-11-29): the opening (`opening`) or
 * the workspace switch (`switch`, a loop), played from `motion/doug-walk` by one requestAnimationFrame clock and drawn
 * by `stage/doug-stage`. `size` is the tile's side; he walks and jumps outside it, so leave room around it. When
 * `leaving` turns true the way out plays (into his place if he wasn't there, then the tile lifts and fades) and
 * `onLeft` follows; with `landOn` (the opening) it lands on that logo instead, shrinking into it while the stage thins.
 * Decoration: the words beside it say what is happening.
 */
export function DougStage({
  size,
  mode = "opening",
  from = 0,
  leaving = false,
  onLeft,
  landOn,
  className,
  style,
}: {
  size: number;
  mode?: "opening" | "switch";
  /** The switch only: where in its loop it starts (a page that loaded again starts walking in). */
  from?: number;
  leaving?: boolean;
  onLeft?: () => void;
  /** The opening only: the logo it lands on as it leaves (read when it starts leaving; none found, it lifts and fades). */
  landOn?: () => Element | null;
  className?: string;
  style?: CSSProperties;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const exitAt = useRef<number | null>(null);
  const clock = useRef<{ start: number; ask: () => void } | null>(null);
  const left = useRef(onLeft);
  left.current = onLeft;
  const target = useRef(landOn);
  target.current = landOn;
  const land = useRef<Landing | null>(null);

  useEffect(() => {
    const node = svg.current;
    if (!node) return;
    const stage: DougStageHandle = mountDougStage(node);
    const start = performance.now();
    const reduced = reducedMotion();
    let asked = 0;
    let told = false;
    const step = () => {
      asked = 0;
      const ms = performance.now() - start;
      const frame =
        mode === "switch"
          ? switchFrame(ms, exitAt.current, reduced, from)
          : openingFrame(ms, exitAt.current, reduced, false, land.current);
      stage.draw(frame);
      if (frame.done && exitAt.current !== null) {
        if (!told) {
          told = true;
          left.current?.();
        }
        return;
      }
      // Reduced motion and still: no frames until something changes (the way out).
      if (frame.done) return;
      asked = requestAnimationFrame(step);
    };
    const ask = () => {
      if (!asked) asked = requestAnimationFrame(step);
    };
    clock.current = { start, ask };
    step();
    return () => {
      cancelAnimationFrame(asked);
      clock.current = null;
      stage.destroy();
    };
  }, [mode, from]);

  useEffect(() => {
    if (!leaving || exitAt.current !== null || !clock.current) return;
    land.current = landingOn(svg.current, target.current?.() ?? null);
    exitAt.current = performance.now() - clock.current.start;
    clock.current.ask();
  }, [leaving]);

  return (
    <svg
      ref={svg}
      className={cx("db-stage", className)}
      width={size}
      height={size}
      style={style}
      aria-hidden="true"
      focusable="false"
    />
  );
}

/** Where a logo on the page is from this tile, in the tile's units (`Landing`), or null when it isn't on screen. */
function landingOn(tile: Element | null, logo: Element | null): Landing | null {
  if (!tile || !logo) return null;
  const a = tile.getBoundingClientRect();
  const b = logo.getBoundingClientRect();
  if (!a.width || !b.width) return null;
  return {
    x: (b.left + b.width / 2 - (a.left + a.width / 2)) / a.width,
    y: (b.top + b.height / 2 - (a.top + a.height / 2)) / a.width,
    scale: b.width / a.width,
  };
}
