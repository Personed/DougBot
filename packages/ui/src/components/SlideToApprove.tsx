import {
  type CSSProperties,
  type FocusEvent,
  forwardRef,
  type HTMLAttributes,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cx } from "../cx";
import { Icon } from "../icons/Icon";
import { prefersReducedMotion } from "../sky/engine";
import { useLocked } from "./Field";
import { PixelSpinner } from "./PixelSpinner";

export type SlideToApproveTone = "approve" | "danger";

export interface SlideToApproveProps extends Omit<HTMLAttributes<HTMLDivElement>, "onChange"> {
  /** Prompt shown inside the track before sliding ("Deslize para aprovar"). */
  label: string;
  /** Label shown while the confirmation mutation is in flight ("Aprovando…"). */
  pendingLabel?: string;
  /** Optional label shown once confirmed (when the control remains mounted). */
  confirmedLabel?: string;
  /** Full accessible label announced by screen readers; defaults to `label`. */
  ariaLabel?: string;
  /** Brand-lime glass for approvals, crimson glass for irreversible deletions. */
  tone?: SlideToApproveTone;
  /** Control height matching the design ruler: `sm` (32px) or `md` (40px). */
  size?: "sm" | "md";
  /** Fills the available row width (cards, mobile actions, dialog footers). */
  block?: boolean;
  disabled?: boolean;
  pending?: boolean;
  /** Invoked once the thumb reaches the confirmation threshold or keyboard confirms. */
  // biome-ignore lint/suspicious/noConfusingVoidType: a handler that saves nothing returns nothing
  onConfirm: (el: HTMLElement) => void | Promise<unknown>;
  /** Invoked when released early or clicked without sliding, so callers can show a hint. */
  onIncomplete?: () => void;
}

const CONFIRM_THRESHOLD = 0.84;
const FALLBACK_TRAVEL = 160;
const DRAG_SLOP = 4;
const KEY_STEP = 0.25;

interface DragSession {
  active: boolean;
  pointerId: number;
  startX: number;
  lastX: number;
  maxTravel: number;
  progress: number;
  moved: boolean;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof (value as PromiseLike<unknown>).then === "function"
  );
}

/**
 * A lightweight Vidro Lima slide-to-confirm control for high-risk approvals and
 * irreversible actions. Tracks pointer drags directly via CSS custom properties
 * (zero per-pixel React re-renders, zero WebGL or idle animation cost) and
 * provides immediate keyboard confirmation (`Enter` / `Space` / `End` / arrows).
 */
export const SlideToApprove = forwardRef<HTMLDivElement, SlideToApproveProps>(function SlideToApprove(
  {
    label,
    pendingLabel,
    confirmedLabel,
    ariaLabel,
    tone = "approve",
    size = "sm",
    block = false,
    disabled = false,
    pending = false,
    onConfirm,
    onIncomplete,
    className,
    style,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onLostPointerCapture,
    onContextMenu,
    onKeyDown,
    onClick,
    onBlur,
    ...rest
  },
  forwardedRef,
) {
  const locked = useLocked();
  const trackRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLSpanElement | null>(null);
  const mountedRef = useRef(true);
  const dragRef = useRef<DragSession>({
    active: false,
    pointerId: -1,
    startX: 0,
    lastX: 0,
    maxTravel: FALLBACK_TRAVEL,
    progress: 0,
    moved: false,
  });
  const readyRef = useRef(false);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nudgeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wasPendingRef = useRef(pending);

  const [dragging, setDragging] = useState(false);
  const [ready, setReady] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [internalPending, setInternalPending] = useState(false);
  const [keyProgress, setKeyProgress] = useState(0);

  const off = Boolean(disabled || locked);
  const busy = Boolean(pending || internalPending);

  const mergeRefs = useCallback(
    (node: HTMLDivElement | null) => {
      trackRef.current = node;
      if (typeof forwardedRef === "function") forwardedRef(node);
      else if (forwardedRef) forwardedRef.current = node;
    },
    [forwardedRef],
  );

  const measureTravel = useCallback(() => {
    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (!track || !thumb) return FALLBACK_TRAVEL;
    const inset = size === "md" ? 4 : 3;
    const trackW = track.getBoundingClientRect().width;
    const thumbW = thumb.getBoundingClientRect().width;
    return trackW > thumbW + inset * 2 ? trackW - thumbW - inset * 2 : FALLBACK_TRAVEL;
  }, [size]);

  const applyVars = useCallback((p: number, dx: number, sx = 1, sy = 1) => {
    const track = trackRef.current;
    if (!track) return;
    track.style.setProperty("--slide-p", p.toFixed(4));
    track.style.setProperty("--slide-x", `${dx.toFixed(2)}px`);
    track.style.setProperty("--slide-sx", sx.toFixed(4));
    track.style.setProperty("--slide-sy", sy.toFixed(4));
    track.setAttribute("aria-valuenow", String(Math.round(p * 100)));
  }, []);

  const resetVisuals = useCallback(() => {
    readyRef.current = false;
    setReady(false);
    setDragging(false);
    setKeyProgress(0);
    applyVars(0, 0, 1, 1);
  }, [applyVars]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (suppressTimerRef.current) clearTimeout(suppressTimerRef.current);
      if (nudgeTimerRef.current) clearTimeout(nudgeTimerRef.current);
    };
  }, []);

  // Reset to start when an external mutation finishes (e.g. a failed approval allows immediate retry).
  useEffect(() => {
    const prev = wasPendingRef.current;
    wasPendingRef.current = pending;
    if (prev && !pending) {
      setConfirmed(false);
      resetVisuals();
    }
  }, [pending, resetVisuals]);

  // Keep the thumb docked at the track's right end when rendered directly in pending/confirmed state.
  useLayoutEffect(() => {
    if (!busy && !confirmed) return;
    applyVars(1, measureTravel(), 1, 1);
  }, [busy, confirmed, measureTravel, applyVars]);

  const scheduleClickUnsuppress = useCallback(() => {
    if (suppressTimerRef.current) clearTimeout(suppressTimerRef.current);
    suppressClickRef.current = true;
    suppressTimerRef.current = setTimeout(() => {
      suppressTimerRef.current = null;
      suppressClickRef.current = false;
    }, 0);
  }, []);

  const pulseNudge = useCallback(() => {
    const track = trackRef.current;
    if (!track || prefersReducedMotion()) return;
    track.removeAttribute("data-nudge");
    void track.offsetWidth;
    track.setAttribute("data-nudge", "true");
    if (nudgeTimerRef.current) clearTimeout(nudgeTimerRef.current);
    nudgeTimerRef.current = setTimeout(() => {
      nudgeTimerRef.current = null;
      track.removeAttribute("data-nudge");
    }, 360);
  }, []);

  const triggerConfirm = useCallback(
    (el: HTMLElement) => {
      if (off || busy || confirmed) return;
      const travel = measureTravel();
      readyRef.current = false;
      setReady(false);
      setDragging(false);
      setConfirmed(true);
      setKeyProgress(1);
      applyVars(1, travel, 1, 1);
      try {
        const result = onConfirm(el);
        if (isPromiseLike(result)) {
          setInternalPending(true);
          Promise.resolve(result).then(
            () => {
              if (!mountedRef.current) return;
              setInternalPending(false);
            },
            () => {
              if (!mountedRef.current) return;
              setInternalPending(false);
              setConfirmed(false);
              resetVisuals();
            },
          );
        }
      } catch {
        setInternalPending(false);
        setConfirmed(false);
        resetVisuals();
      }
    },
    [off, busy, confirmed, measureTravel, applyVars, onConfirm, resetVisuals],
  );

  const abortDrag = useCallback(() => {
    if (!dragRef.current.active) return;
    dragRef.current.active = false;
    dragRef.current.progress = 0;
    dragRef.current.moved = false;
    resetVisuals();
  }, [resetVisuals]);

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    onPointerDown?.(e);
    if (e.button > 0 || off || busy || confirmed) return;
    const track = e.currentTarget;
    const pid = e.pointerId ?? 0;
    try {
      track.setPointerCapture?.(pid);
    } catch {
      // Synthetic events without an active pointer id in DOM tests may throw.
    }
    const maxTravel = measureTravel();
    dragRef.current = {
      active: true,
      pointerId: pid,
      startX: e.clientX,
      lastX: e.clientX,
      maxTravel,
      progress: 0,
      moved: false,
    };
    readyRef.current = false;
    setReady(false);
    setDragging(true);
    applyVars(0, 0, 1, 1);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    onPointerMove?.(e);
    const drag = dragRef.current;
    const pid = e.pointerId ?? 0;
    if (!drag.active || pid !== drag.pointerId) return;
    const rawDx = e.clientX - drag.startX;
    const dx = Math.max(0, Math.min(drag.maxTravel, rawDx));
    const p = drag.maxTravel > 0 ? dx / drag.maxTravel : 0;
    drag.moved = drag.moved || Math.abs(rawDx) > DRAG_SLOP;
    drag.progress = p;
    const delta = e.clientX - drag.lastX;
    drag.lastX = e.clientX;
    const stretch = prefersReducedMotion() ? 0 : Math.min(0.06, Math.abs(delta) * 0.004);
    applyVars(p, dx, 1 + stretch, 1 - stretch * 0.65);
    const nextReady = p >= CONFIRM_THRESHOLD;
    if (nextReady !== readyRef.current) {
      readyRef.current = nextReady;
      setReady(nextReady);
    }
  };

  const handlePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    onPointerUp?.(e);
    const drag = dragRef.current;
    const pid = e.pointerId ?? 0;
    if (!drag.active || pid !== drag.pointerId) return;
    drag.active = false;
    const finalProgress = drag.progress;
    drag.progress = 0;
    setDragging(false);
    scheduleClickUnsuppress();
    if (finalProgress >= CONFIRM_THRESHOLD) {
      triggerConfirm(e.currentTarget);
      return;
    }
    resetVisuals();
    pulseNudge();
    onIncomplete?.();
  };

  const handlePointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    onPointerCancel?.(e);
    const pid = e.pointerId ?? 0;
    if (!dragRef.current.active || pid !== dragRef.current.pointerId) return;
    abortDrag();
  };

  const handleLostPointerCapture = (e: PointerEvent<HTMLDivElement>) => {
    onLostPointerCapture?.(e);
    const pid = e.pointerId ?? 0;
    if (!dragRef.current.active || pid !== dragRef.current.pointerId) return;
    abortDrag();
  };

  const handleContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    onContextMenu?.(e);
    if (dragRef.current.active) e.preventDefault();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(e);
    if (off || busy || confirmed) return;
    if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
      e.preventDefault();
      triggerConfirm(e.currentTarget);
      return;
    }
    if (e.key === "End") {
      e.preventDefault();
      triggerConfirm(e.currentTarget);
      return;
    }
    if (e.key === "Home" || e.key === "Escape") {
      if (keyProgress > 0) {
        e.preventDefault();
        resetVisuals();
      }
      return;
    }
    if (e.key === "ArrowRight" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = Math.min(1, keyProgress + KEY_STEP);
      if (next >= 1) {
        triggerConfirm(e.currentTarget);
      } else {
        const travel = measureTravel();
        setKeyProgress(next);
        const nextReady = next >= CONFIRM_THRESHOLD;
        readyRef.current = nextReady;
        setReady(nextReady);
        applyVars(next, travel * next, 1, 1);
      }
      return;
    }
    if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
      e.preventDefault();
      const next = Math.max(0, keyProgress - KEY_STEP);
      const travel = measureTravel();
      setKeyProgress(next);
      const nextReady = next >= CONFIRM_THRESHOLD;
      readyRef.current = nextReady;
      setReady(nextReady);
      applyVars(next, travel * next, 1, 1);
    }
  };

  const handleBlur = (e: FocusEvent<HTMLDivElement>) => {
    onBlur?.(e);
    if (!dragRef.current.active && !confirmed && !busy && keyProgress > 0) {
      resetVisuals();
    }
  };

  const handleClick = (e: MouseEvent<HTMLDivElement>) => {
    onClick?.(e);
    if (off || busy || confirmed) return;
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    pulseNudge();
    onIncomplete?.();
  };

  const shownLabel = busy ? (pendingLabel ?? label) : confirmed && confirmedLabel ? confirmedLabel : label;
  const ariaValueNow = busy || confirmed ? 100 : Math.round(keyProgress * 100);
  const rootStyle = {
    "--slide-p": busy || confirmed ? 1 : keyProgress,
    ...style,
  } as CSSProperties;

  return (
    <div
      ref={mergeRefs}
      role="slider"
      tabIndex={off ? -1 : 0}
      className={cx(
        "ac-slide",
        `ac-slide--${tone}`,
        size === "md" && "ac-slide--md",
        block && "ac-slide--block",
        dragging && "is-dragging",
        ready && "is-ready",
        confirmed && "is-confirmed",
        busy && "is-pending",
        off && "is-disabled",
        className,
      )}
      style={rootStyle}
      aria-label={ariaLabel ?? label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={ariaValueNow}
      aria-valuetext={shownLabel}
      aria-disabled={off || undefined}
      aria-busy={busy || undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onLostPointerCapture={handleLostPointerCapture}
      onContextMenu={handleContextMenu}
      onKeyDown={handleKeyDown}
      onBlur={handleBlur}
      onClick={handleClick}
      {...rest}
    >
      <span className="ac-slide__fill" aria-hidden="true" />
      <span className="ac-slide__label" aria-hidden="true">
        {shownLabel}
      </span>
      <span ref={thumbRef} className="ac-slide__thumb" aria-hidden="true">
        <svg className="ac-slide__sheen" viewBox="0 0 40 28" fill="none" aria-hidden="true">
          <path
            d="M4.5 11.5C6.2 5.4 12.2 2.5 20 2.5C27.8 2.5 33.8 5.4 35.5 11.5"
            stroke="currentColor"
            strokeOpacity="0.34"
            strokeWidth="1.25"
            strokeLinecap="round"
          />
        </svg>
        {busy ? (
          <PixelSpinner size={14} className="ac-slide__spinner" />
        ) : (
          <Icon name={ready || confirmed ? "check" : "arrowRight"} size={size === "md" ? 16 : 14} />
        )}
      </span>
    </div>
  );
});
