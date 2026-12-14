import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

/** How far a floating piece keeps from the window's edges, in px (the kit's --space-4). */
const EDGE = 16;
/** Movement under this many px is a click, not a drag. */
const SLOP = 4;

type Offset = { x: number; y: number };

function readOffset(key: string): Offset {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return { x: 0, y: 0 };
    const v = JSON.parse(raw) as Partial<Offset>;
    return { x: Number(v.x) || 0, y: Number(v.y) || 0 };
  } catch {
    return { x: 0, y: 0 };
  }
}

function writeOffset(key: string, offset: Offset) {
  try {
    localStorage.setItem(key, JSON.stringify(offset));
  } catch {
    // A private window or blocked storage: the piece just opens at its place next time.
  }
}

/** How far `rect` must move to sit inside the window, keeping EDGE from each side. */
function intoView(rect: DOMRect): Offset {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const x = rect.left < EDGE ? EDGE - rect.left : rect.right > w - EDGE ? w - EDGE - rect.right : 0;
  const y = rect.top < EDGE ? EDGE - rect.top : rect.bottom > h - EDGE ? h - EDGE - rect.bottom : 0;
  return { x, y };
}

/**
 * A floating piece the person drags anywhere in the window (the call bar). Its offset from where the CSS places it goes
 * in `--float-x`/`--float-y`, is kept in the window and remembered per browser under `key`. A press on a button inside
 * never starts a drag.
 */
export function useFloatDrag<T extends HTMLElement>(key: string) {
  const ref = useRef<T | null>(null);
  const [offset, setOffset] = useState<Offset>(() => readOffset(key));
  const [dragging, setDragging] = useState(false);
  const latest = useRef(offset);
  latest.current = offset;
  const drag = useRef<{ id: number; sx: number; sy: number; start: Offset; rect: DOMRect; moved: boolean } | null>(
    null,
  );

  // Back inside the window after a resize, or when a remembered place no longer fits.
  useEffect(() => {
    const fit = () => {
      const el = ref.current;
      if (!el || drag.current) return;
      const d = intoView(el.getBoundingClientRect());
      if (d.x || d.y) setOffset((o) => ({ x: o.x + d.x, y: o.y + d.y }));
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<T>) => {
      if (e.button !== 0 || (e.target as Element).closest("button, a, input, textarea, select")) return;
      const el = ref.current;
      if (!el) return;
      drag.current = {
        id: e.pointerId,
        sx: e.clientX,
        sy: e.clientY,
        start: offset,
        rect: el.getBoundingClientRect(),
        moved: false,
      };
    },
    [offset],
  );

  const onPointerMove = useCallback((e: ReactPointerEvent<T>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (!d.moved) {
      if (Math.hypot(dx, dy) < SLOP) return;
      d.moved = true;
      ref.current?.setPointerCapture(e.pointerId);
      setDragging(true);
    }
    const w = window.innerWidth;
    const h = window.innerHeight;
    const x = Math.min(Math.max(dx, EDGE - d.rect.left), w - EDGE - d.rect.right);
    const y = Math.min(Math.max(dy, EDGE - d.rect.top), h - EDGE - d.rect.bottom);
    setOffset({ x: d.start.x + x, y: d.start.y + y });
  }, []);

  const end = useCallback(
    (e: ReactPointerEvent<T>) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      drag.current = null;
      if (!d.moved) return;
      setDragging(false);
      if (ref.current?.hasPointerCapture(e.pointerId)) ref.current.releasePointerCapture(e.pointerId);
      writeOffset(key, latest.current);
    },
    [key],
  );

  return {
    ref,
    dragging,
    style: { "--float-x": `${offset.x}px`, "--float-y": `${offset.y}px` } as CSSProperties,
    handlers: { onPointerDown, onPointerMove, onPointerUp: end, onPointerCancel: end },
  };
}
