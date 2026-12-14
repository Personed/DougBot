import { cx } from "@talos/ui";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useDockPanels } from "@/hooks/useDockPanels";
import { useModalSheet } from "@/hooks/useModalSheet";
import { leaveAnimated, takeOverLeaving } from "@/lib/leave";
import { RightPaneResizer } from "./RightPaneResizer";

/**
 * Every side pane (a thread, search's results, an agent's page, a task's conversation or steps, Auditoria's details, a
 * DM's side on a narrow window): a card floating 10px in from the window's top, right and bottom over a scrim that dims
 * the whole window, the sidebar included (`.thread-panel` in threads.css; the geometry guard's `floating` rule). A
 * click on the scrim closes it; everything behind is inert while it is open and the focus comes back when it goes. Esc
 * is the pane's own (`useEscClose`): a pane with steps inside (search, then a thread) goes back a step first. It slides
 * in from the right and out again; a pane replacing another in the same commit just swaps.
 * `className` sizes it (`thread-panel--wide`, `tm-panel`, `dm-side--float`). `inAddress`: the URL holds it open (a
 * thread's `?thread=`, an agent's `?agent=`), so a history Back closes it by moving the URL (`useBackCloses`).
 * `dock`: where it opens beside a conversation (a thread, search, an agent's page, its tasks), on a wide window
 * (`useDockPanels`) it stands beside the conversation as a column of its own instead, rendered in place, with no scrim
 * and nothing made inert: the conversation narrows and nothing of it is covered (`.thread-panel--docked`).
 */
export function SidePanel({
  label,
  onClose,
  className,
  panelRef,
  inAddress,
  dock,
  children,
}: {
  label: string;
  onClose: () => void;
  className?: string;
  panelRef?: RefObject<HTMLElement | null>;
  inAddress?: boolean;
  dock?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const own = useRef<HTMLElement>(null);
  const ref = panelRef ?? own;
  const scrim = useRef<HTMLButtonElement>(null);
  const docked = useDockPanels() && Boolean(dock);
  useModalSheet(ref, ".thread-panel__scrim", !docked);
  // Docked, nothing goes inert, but the keyboard still moves as for a sheet: into the pane when it opens, and back to
  // what opened it when it closes (if the focus was still in the pane, or lost with it).
  useEffect(() => {
    const el = ref.current;
    if (!docked || !el) return;
    const now = document.activeElement;
    const opener = now instanceof HTMLElement && now !== document.body && !el.contains(now) ? now : null;
    if (!el.contains(document.activeElement)) el.focus({ preventScroll: true });
    return () => {
      const at = document.activeElement;
      const lost = !at || at === document.body || el.contains(at);
      if (lost && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [docked, ref]);
  useLayoutEffect(() => {
    if (docked) return;
    const panel = ref.current;
    const dim = scrim.current;
    if (takeOverLeaving()) for (const el of [panel, dim]) el?.setAttribute("data-swap", "");
    return () => leaveAnimated([dim, panel]);
  }, [ref, docked]);
  if (docked)
    return (
      <aside
        ref={ref}
        tabIndex={-1}
        className={cx("thread-panel thread-panel--docked", className)}
        aria-label={label}
        data-in-address={inAddress ? "" : undefined}
      >
        <RightPaneResizer />
        {children}
      </aside>
    );
  // In <body>: `fixed` is the window's whatever the page does (a page's entrance holds a transform that would keep the
  // scrim off the sidebar), and everything else, #root, goes inert under it.
  return createPortal(
    <>
      <button
        ref={scrim}
        type="button"
        className="thread-panel__scrim"
        tabIndex={-1}
        aria-label={t("common.close")}
        onClick={onClose}
      />
      <aside
        ref={ref}
        tabIndex={-1}
        className={cx("thread-panel", className)}
        aria-label={label}
        data-in-address={inAddress ? "" : undefined}
      >
        <RightPaneResizer />
        {children}
      </aside>
    </>,
    document.body,
  );
}
