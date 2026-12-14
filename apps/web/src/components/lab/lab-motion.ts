import { type RefObject, useEffect, useRef, useState } from "react";

const SPEC_SELECTOR = ".lab-mural__tile, .ac-composer";

export interface IndicatorRect {
  pos: number;
  size: number;
}

export interface SlidingIndicatorState {
  active: boolean;
  pos: number;
  size: number;
  glide: boolean;
}

const INACTIVE_INDICATOR: SlidingIndicatorState = {
  active: false,
  pos: 0,
  size: 0,
  glide: false,
};

/** Measure the active child element inside a tablist or rail group along the requested axis. */
export function measureIndicator(
  container: HTMLElement,
  activeSelector: string,
  axis: "x" | "y",
): IndicatorRect | null {
  const active = container.querySelector<HTMLElement>(activeSelector);
  if (!active) return null;

  const containerRect = container.getBoundingClientRect();
  const activeRect = active.getBoundingClientRect();

  if (axis === "x") {
    const size = active.offsetWidth || Math.round(activeRect.width);
    if (size <= 0) return null;
    const pos =
      active.offsetParent === container
        ? active.offsetLeft
        : activeRect.width > 0
          ? Math.round(activeRect.left - containerRect.left + container.scrollLeft)
          : active.offsetLeft;
    return { pos, size };
  }

  const size = active.offsetHeight || Math.round(activeRect.height);
  if (size <= 0) return null;
  const pos =
    active.offsetParent === container
      ? active.offsetTop
      : activeRect.height > 0
        ? Math.round(activeRect.top - containerRect.top + container.scrollTop)
        : active.offsetTop;
  return { pos, size };
}

/**
 * Track the active child inside `ref` and expose its offset/size along `axis`.
 * `glide` stays false on the first measurement so the indicator snaps into place on mount
 * instead of sweeping across from `0px`, then turns true on subsequent transitions.
 */
export function useSlidingIndicator(
  ref: RefObject<HTMLElement | null>,
  activeSelector: string,
  axis: "x" | "y",
  enabled = true,
  deps: readonly unknown[] = [],
): SlidingIndicatorState {
  const [state, setState] = useState<SlidingIndicatorState>(INACTIVE_INDICATOR);
  const wasActiveRef = useRef(false);
  const depsKey = deps.map((d) => String(d ?? "")).join("\0");

  // biome-ignore lint/correctness/useExhaustiveDependencies: callers pass a compact primitive deps array serialized into depsKey.
  useEffect(() => {
    const container = ref.current;
    if (!enabled || !container) {
      wasActiveRef.current = false;
      setState((now) => (now.active ? INACTIVE_INDICATOR : now));
      return;
    }

    const sync = () => {
      const next = measureIndicator(container, activeSelector, axis);
      if (!next) {
        wasActiveRef.current = false;
        setState((now) => (now.active ? INACTIVE_INDICATOR : now));
        return;
      }
      const glide = wasActiveRef.current;
      wasActiveRef.current = true;
      setState((now) =>
        now.active && now.pos === next.pos && now.size === next.size && now.glide === glide
          ? now
          : { active: true, pos: next.pos, size: next.size, glide },
      );
    };

    sync();

    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    resize?.observe(container);

    const mutate = typeof MutationObserver === "undefined" ? null : new MutationObserver(sync);
    mutate?.observe(container, {
      attributes: true,
      attributeFilter: ["aria-selected", "aria-current", "aria-expanded", "data-status"],
      childList: true,
      subtree: true,
    });

    return () => {
      resize?.disconnect();
      mutate?.disconnect();
    };
  }, [ref, activeSelector, axis, enabled, depsKey]);

  return state;
}

/** The stylesheet that keeps the pointer's spot on the surface it lights, in the page's head once. */
const SPEC_SHEET = "data-spec-properties";

/**
 * `--spec-x` / `--spec-y` as registered properties that don't inherit: written on the composer at every pointer move,
 * an inherited custom property restyled the composer's whole subtree (its box, its buttons, its menus) each time.
 * Only the surface's own light (`::after`) takes them, by an explicit `inherit`. Where `@property` isn't known the
 * rules are ignored and the variables inherit as before, so the light looks the same either way.
 */
export function ensureSpecProperties(doc: Document = document): void {
  if (!doc.head || doc.head.querySelector(`style[${SPEC_SHEET}]`)) return;
  const sheet = doc.createElement("style");
  sheet.setAttribute(SPEC_SHEET, "");
  sheet.textContent = [
    "@property --spec-x { syntax: '<length-percentage>'; inherits: false; initial-value: 50%; }",
    "@property --spec-y { syntax: '<length-percentage>'; inherits: false; initial-value: 50%; }",
    ":is(.lab-mural__tile, .ac-composer)::after { --spec-x: inherit; --spec-y: inherit; }",
  ].join("\n");
  doc.head.append(sheet);
}

/** Moves under this many pixels leave the light where it is: no style write, no restyle. */
const SPEC_STEP = 2;

/**
 * Update `--spec-x` / `--spec-y` on hovered specular lab surfaces
 * (`.lab-mural__tile`, `.ac-composer`) using a single rAF-coalesced passive mouse listener. The surface's box is read
 * once while the pointer stays on it, again only after a scroll, a resize or a change of its size.
 */
export function useSpecularPointer(enabled: boolean): void {
  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;

    const clearAll = () => {
      for (const node of document.querySelectorAll<HTMLElement>("[data-spec-hot]")) {
        node.removeAttribute("data-spec-hot");
      }
    };

    if (!enabled || document.documentElement.dataset.desktop) {
      clearAll();
      return;
    }

    ensureSpecProperties(document);

    const mq = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
    let raf = 0;
    let hot: HTMLElement | null = null;
    let lastX = 0;
    let lastY = 0;
    let lastTarget: EventTarget | null = null;
    // The hot surface's box while the pointer stays on it, and the spot last written there.
    let box: { left: number; top: number } | null = null;
    let wrote: { x: number; y: number } | null = null;
    const sizes = typeof ResizeObserver === "function" ? new ResizeObserver(() => (box = null)) : null;

    const forgetBox = () => {
      box = null;
    };

    const setHot = (next: HTMLElement | null) => {
      if (hot === next) return;
      if (hot) {
        hot.removeAttribute("data-spec-hot");
        sizes?.unobserve(hot);
      }
      hot = next;
      box = null;
      wrote = null;
      if (next) sizes?.observe(next);
    };

    const clearHot = () => setHot(null);

    const flush = () => {
      raf = 0;
      const next = lastTarget instanceof Element ? lastTarget.closest<HTMLElement>(SPEC_SELECTOR) : null;
      setHot(next);
      if (!next) return;
      if (!box) {
        const rect = next.getBoundingClientRect();
        box = { left: rect.left, top: rect.top };
      }
      const x = Math.round(lastX - box.left);
      const y = Math.round(lastY - box.top);
      if (!wrote || Math.abs(x - wrote.x) >= SPEC_STEP || Math.abs(y - wrote.y) >= SPEC_STEP) {
        next.style.setProperty("--spec-x", `${x}px`);
        next.style.setProperty("--spec-y", `${y}px`);
        wrote = { x, y };
      }
      if (!next.hasAttribute("data-spec-hot")) {
        next.setAttribute("data-spec-hot", "1");
      }
    };

    const onMove = (e: PointerEvent) => {
      if (mq?.matches) return;
      if (e.pointerType && e.pointerType !== "mouse") return;
      lastX = e.clientX;
      lastY = e.clientY;
      lastTarget = e.target;
      if (raf === 0) {
        raf = window.requestAnimationFrame(flush);
      }
    };

    const onMotionChange = () => {
      if (mq?.matches) {
        if (raf !== 0) {
          window.cancelAnimationFrame(raf);
          raf = 0;
        }
        clearHot();
      }
    };

    if (mq?.matches) {
      clearAll();
    }

    document.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("pointerleave", clearHot);
    // Any scroll moves the surface under a still pointer: its box is read again on the next move.
    document.addEventListener("scroll", forgetBox, { capture: true, passive: true });
    window.addEventListener("resize", forgetBox);
    window.addEventListener("blur", clearHot);
    mq?.addEventListener?.("change", onMotionChange);

    return () => {
      if (raf !== 0) window.cancelAnimationFrame(raf);
      clearHot();
      clearAll();
      sizes?.disconnect();
      document.removeEventListener("pointermove", onMove);
      document.removeEventListener("pointerleave", clearHot);
      document.removeEventListener("scroll", forgetBox, { capture: true });
      window.removeEventListener("resize", forgetBox);
      window.removeEventListener("blur", clearHot);
      mq?.removeEventListener?.("change", onMotionChange);
    };
  }, [enabled]);
}
