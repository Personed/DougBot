import { type KeyboardEvent, type PointerEvent, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { dragRightPane, keyRightPane, paneLimits, setPaneWidth, useRightPaneWidth } from "@/lib/right-pane-width";

/** The conversation the pane stands beside: it carries the width for every rule that sizes a docked pane. */
const conversationOf = (el: HTMLElement | null) =>
  el?.parentElement?.closest<HTMLElement>(".shell__main--chat") ?? null;

/**
 * The left edge of the pane docked beside a conversation (an agent's side in its DM, a docked thread, the search, an
 * agent's page): the pointer turns into a column resize and a thin line shows, as on the sidebar's edge
 * (`SidebarResizer.tsx`). Dragging sets the pane's width (`lib/right-pane-width.ts`), the arrow keys step it (← widens),
 * Home and End go to the narrowest and the widest, a double click brings back each pane's default. The width reaches
 * the layout as `--right-pane-w` on the conversation, written once a frame while dragging and kept when let go. It
 * shows only where the pane is docked and a mouse or a trackpad points (the CSS: `.right-resize`).
 */
export function RightPaneResizer() {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const width = useRightPaneWidth();
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ x: number; from: number; raw: number; frame: number } | null>(null);

  // The chosen width on the conversation; none chosen, each pane keeps its own default.
  useLayoutEffect(() => {
    const at = conversationOf(ref.current);
    if (!at) return;
    if (width === null) at.style.removeProperty("--right-pane-w");
    else at.style.setProperty("--right-pane-w", `${width}px`);
    return () => {
      at.style.removeProperty("--right-pane-w");
    };
  }, [width]);

  const limits = () => paneLimits(window.innerWidth);
  const paneWidth = () => ref.current?.parentElement?.getBoundingClientRect().width || limits().def;
  const show = (px: number) => conversationOf(ref.current)?.style.setProperty("--right-pane-w", `${px}px`);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const from = paneWidth();
    drag.current = { x: e.clientX, from, raw: from, frame: 0 };
    document.documentElement.dataset.sidebarResizing = "";
    setDragging(true);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    // The edge is on the pane's left: moving it left widens the pane.
    d.raw = d.from + (d.x - e.clientX);
    if (d.frame) return;
    d.frame = requestAnimationFrame(() => {
      d.frame = 0;
      show(dragRightPane(d.raw, limits()));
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
    if (d.raw === d.from) return;
    const to = dragRightPane(d.raw, limits());
    show(to);
    setPaneWidth(to);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const to = keyRightPane(e.key, e.shiftKey, Math.round(paneWidth()), limits());
    if (to === null) return;
    e.preventDefault();
    show(to);
    setPaneWidth(to);
  };

  const l = paneLimits(typeof window === "undefined" ? 1280 : window.innerWidth);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a focusable separator that resizes has no element of its own (WAI-ARIA window splitter)
    <div
      ref={ref}
      className="right-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label={t("shell.resizePanel")}
      aria-valuemin={l.min}
      aria-valuemax={l.max}
      aria-valuenow={width ?? l.def}
      tabIndex={0}
      data-dragging={dragging || undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onKeyDown={onKeyDown}
      onDoubleClick={() => setPaneWidth(null)}
    />
  );
}
