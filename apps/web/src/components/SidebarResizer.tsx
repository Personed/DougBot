import { type KeyboardEvent, type PointerEvent, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigationSide } from "@/lib/navigation-side";
import {
  dragTo,
  keyTo,
  type SidebarShape,
  type SidebarSize,
  setChosenWidth,
  useSidebarWidth,
  widthLimits,
} from "@/lib/sidebar-width";
import { COMPACT_QUERY, useMediaQuery } from "./NavDrawer";
import { setSidebarCollapsed, useSidebarCollapsed } from "./shell-events";

/** A mouse or a trackpad: a finger never gets the edge (a phone's drawer and a tablet's touch keep their sidebar). */
const FINE_POINTER = "(hover: hover) and (pointer: fine)";
/** A sidebar laid out over the page (a phone's drawer, a tablet's open sidebar): no gap beside it, no edge. */
const OVER_PAGE = new Set(["absolute", "fixed"]);

/** Where the edge stands in the shell: over the gap, as tall as the sidebar. */
interface Place {
  left: number;
  gap: number;
  top: number;
  height: number;
}
const samePlace = (a: Place, b: Place) =>
  a.left === b.left && a.gap === b.gap && a.top === b.top && a.height === b.height;

/**
 * The sidebar's edge (the owner, 28 November 2026): the gap between the sidebar and the page, where the pointer turns
 * into a column resize and a thin line shows. Dragging sets the sidebar's width (`lib/sidebar-width.ts`), past the
 * narrowest list it snaps to the rail and back out; the arrow keys step it, Home and End go to the narrowest and the
 * widest, a double click brings back the default. The width reaches the layout as `--side-w` on the shell, written here
 * and, while dragging, straight on the element once a frame (only the edge itself follows in React). It stands
 * over the gap by measure, so it follows whatever shape lays the sidebar out; a sidebar over the page (a tablet's
 * `data-float`, a phone's drawer) has no edge.
 */
export function SidebarResizer({ shape }: { shape: SidebarShape }) {
  const compact = useMediaQuery(COMPACT_QUERY);
  if (compact) return null;
  return <DesktopSidebarResizer shape={shape} />;
}

function DesktopSidebarResizer({ shape }: { shape: SidebarShape }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const { right } = useNavigationSide();
  const fine = useMediaQuery(FINE_POINTER);
  const width = useSidebarWidth(shape);
  const [collapsed] = useSidebarCollapsed();
  const [dragging, setDragging] = useState(false);
  const [place, setPlace] = useState<Place | null>(null);
  const drag = useRef<{ x: number; from: number; at: SidebarSize; frame: number; raw: number } | null>(null);

  const shell = () => ref.current?.parentElement ?? null;

  // The width on the shell, for every rule that sizes the sidebar. Unmounting clears it on compact viewports.
  useLayoutEffect(() => {
    const el = ref.current?.parentElement;
    if (!el) return;
    el.style.setProperty("--side-w", `${width}px`);
    return () => {
      el.style.removeProperty("--side-w");
    };
  }, [width]);

  // A compact layout or a side change in another window can interrupt a drag before pointerup.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each side owns its pointer capture and frame.
  useLayoutEffect(() => {
    if (!drag.current) setDragging(false);
    return () => {
      if (!drag.current) return;
      cancelAnimationFrame(drag.current.frame);
      drag.current = null;
      delete document.documentElement.dataset.sidebarResizing;
    };
  }, [right]);

  // Measure the gap between the two facing edges whenever either moves.
  useLayoutEffect(() => {
    const el = ref.current?.parentElement;
    if (!el || !fine) {
      setPlace(null);
      return;
    }
    const measure = () => {
      const sidebar = el.querySelector<HTMLElement>(":scope > .sidebar");
      const work = el.querySelector<HTMLElement>(":scope > .shell__work");
      if (!sidebar || !work || sidebar.dataset.float === "true" || OVER_PAGE.has(getComputedStyle(sidebar).position)) {
        setPlace(null);
        return;
      }
      const box = el.getBoundingClientRect();
      const side = sidebar.getBoundingClientRect();
      const page = work.getBoundingClientRect();
      const next: Place = {
        left: (right ? page.right : side.right) - box.left,
        gap: Math.max(0, right ? side.left - page.right : page.left - side.right),
        top: side.top - box.top,
        height: side.height,
      };
      setPlace((now) => (now && samePlace(now, next) ? now : next));
    };
    const sizes = new ResizeObserver(measure);
    const watch = () => {
      sizes.disconnect();
      sizes.observe(el);
      for (const child of el.querySelectorAll<HTMLElement>(":scope > .sidebar, :scope > .shell__work"))
        sizes.observe(child);
      measure();
    };
    // The sidebar is another element as it goes to its rail and back (the lab draws each on its own).
    const children = new MutationObserver(watch);
    children.observe(el, { childList: true });
    watch();
    return () => {
      sizes.disconnect();
      children.disconnect();
    };
  }, [fine, right]);

  const limits = () => widthLimits(shape, window.innerWidth);
  const now = (): SidebarSize => ({ width, rail: collapsed });

  const apply = (to: SidebarSize, from: SidebarSize) => {
    if (to.rail !== from.rail) setSidebarCollapsed(to.rail);
    if (!to.rail) shell()?.style.setProperty("--side-w", `${to.width}px`);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const sidebar = shell()?.querySelector<HTMLElement>(":scope > .sidebar");
    const from = collapsed ? limits().rail : (sidebar?.getBoundingClientRect().width ?? width);
    drag.current = { x: e.clientX, from, at: { width, rail: collapsed }, frame: 0, raw: from };
    document.documentElement.dataset.sidebarResizing = "";
    setDragging(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    d.raw = d.from + (right ? d.x - e.clientX : e.clientX - d.x);
    if (d.frame) return;
    d.frame = requestAnimationFrame(() => {
      d.frame = 0;
      const to = dragTo(d.raw, limits());
      apply(to, d.at);
      d.at = to;
    });
  };
  const end = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    if (d.frame) cancelAnimationFrame(d.frame);
    drag.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    delete document.documentElement.dataset.sidebarResizing;
    setDragging(false);
    const to = dragTo(d.raw, limits());
    apply(to, d.at);
    if (!to.rail && d.raw !== d.from) setChosenWidth(shape, to.width);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = now();
    const to = keyTo(e.key, e.shiftKey, at, limits(), right);
    if (!to) return;
    e.preventDefault();
    apply(to, at);
    if (!to.rail) setChosenWidth(shape, to.width);
  };
  const reset = () => {
    setChosenWidth(shape, null);
    if (collapsed) setSidebarCollapsed(false);
  };

  const l = widthLimits(shape, typeof window === "undefined" ? 1280 : window.innerWidth);
  const shown = place !== null;
  // The hit area: the gap and 4 more on each side, so a slightly short reach still takes it.
  const hit = Math.max(8, place?.gap ?? 0) + 8;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable separator that resizes has no element of its own (WAI-ARIA window splitter)
    <div
      ref={ref}
      className="side-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={t("shell.resizeNav")}
      aria-valuemin={l.rail}
      aria-valuemax={l.max}
      aria-valuenow={collapsed ? l.rail : width}
      tabIndex={shown ? 0 : -1}
      hidden={!shown}
      data-dragging={dragging || undefined}
      style={
        place
          ? { left: place.left + place.gap / 2 - hit / 2, width: hit, top: place.top, height: place.height }
          : undefined
      }
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onKeyDown={onKeyDown}
      onDoubleClick={reset}
    />
  );
}
