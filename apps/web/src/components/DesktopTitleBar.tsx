import { Button, brandName, Icon, Kbd, subscribeBrand, Tip } from "@talos/ui";
import { type RouterHistory, useRouter } from "@tanstack/react-router";
import { type ReactElement, useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { desktopPlatform } from "@/lib/desktop";
import { STORAGE_KEYS, sessionStore } from "@/lib/storage";
import { AgoraButton } from "./Agora";
import { WindowButtons } from "./DesktopWindow";
import { useNavDrawer } from "./NavDrawer";
import { openPalette, useSidebarCollapsed } from "./shell-events";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher";

/** Platform-appropriate shortcut keys and ARIA shortcut string for title-bar back/forward navigation. */
export function navShortcut(
  platform: ReturnType<typeof desktopPlatform>,
  direction: "back" | "forward",
): { keys: readonly [string, string]; aria: string } {
  const mac = platform === "mac";
  if (direction === "back") {
    return mac ? { keys: ["⌘", "["], aria: "Meta+[" } : { keys: ["Alt", "←"], aria: "Alt+ArrowLeft" };
  }
  return mac ? { keys: ["⌘", "]"], aria: "Meta+]" } : { keys: ["Alt", "→"], aria: "Alt+ArrowRight" };
}

/** Kit tooltip showing a label paired with its keyboard shortcut in `<Kbd>` pills (never a native `title`). */
export function NavShortcutTip({
  label,
  keys,
  children,
}: {
  label: string;
  keys: readonly string[];
  children: ReactElement;
}) {
  return (
    <Tip
      button
      align="center"
      look="ac-tip--title titlebar__tip"
      tip={
        <>
          <span>{label}</span>
          <span className="titlebar__tip-keys" aria-hidden="true">
            {keys.map((k) => (
              <Kbd key={k}>{k}</Kbd>
            ))}
          </span>
        </>
      }
    >
      {children}
    </Tip>
  );
}

/**
 * The desktop app's title bar (ADR 0036, in the glass of docs/adr/doug-0055-redesign-vidro.md): one strip of the
 * page's own ground, no hairline, with glass pills on it. On the left the sidebar toggle, back, forward and Agora in one
 * pill, then the workspace switcher; "Search or ask" with ⌘K centred on the window; nothing at the end, where a lone
 * round button would read as a fourth window button on Windows. Both start at the Mac's inset, so the pills sit at the
 * same place on every system. On a Mac the
 * window's three buttons float over its left end (main-window.ts places them); on Windows the window has no frame and
 * the bar draws the minimize, maximize and close buttons at its right end (`WindowButtons`). Anywhere that isn't a
 * button drags the window (`data-tauri-drag-region`), and a double click there maximizes it. In the workspace only;
 * elsewhere `DesktopDragStrip` (DesktopWindow.tsx) keeps the top draggable, with Windows' buttons.
 */
type HistoryMove = "PUSH" | "REPLACE" | "FORWARD" | "BACK" | "GO";

/**
 * The furthest entry the tab's history holds after a move to `index`: a new page drops what was ahead of it, a step
 * back or forward keeps it.
 */
export function historyTop(top: number, index: number, move: HistoryMove): number {
  if (move === "PUSH") return index;
  return Math.max(top, index);
}

/** Starting top index on load: a single-entry tab cannot have anything ahead, even if session storage remembers an older tab. */
export function initialHistoryTop(index: number, stored: string | null, historyLength: number): number {
  if (historyLength <= 1) return index;
  const kept = Number(stored ?? Number.NaN);
  return Number.isFinite(kept) ? Math.max(kept, index) : index;
}

/** Whether back and forward lead anywhere now, followed as the history moves (kept per tab through a reload). */
export function useHistoryArrows(history: RouterHistory) {
  const [state, setState] = useState(() => {
    const index = history.location.state.__TSR_index ?? 0;
    const historyLength = typeof window !== "undefined" ? window.history.length : 1;
    return { index, top: initialHistoryTop(index, sessionStore.get(STORAGE_KEYS.historyTop), historyLength) };
  });
  useEffect(
    () =>
      history.subscribe(({ location, action }) => {
        const index = location.state.__TSR_index ?? 0;
        setState((was) => {
          const top = historyTop(was.top, index, action.type);
          sessionStore.set(STORAGE_KEYS.historyTop, String(top));
          return { index, top };
        });
      }),
    [history],
  );
  const canBack = state.index > 0;
  const canForward = state.index < state.top;
  return { canBack, canForward };
}

export function DesktopTitleBar({ focused = false }: { focused?: boolean } = {}) {
  const { t } = useTranslation();
  const router = useRouter();
  const brand = useSyncExternalStore(subscribeBrand, brandName, brandName);
  const [collapsed, toggleSidebar] = useSidebarCollapsed();
  // A window narrow enough for the drawer (the app's minimum is under it): the same button opens and closes it.
  const drawer = useNavDrawer();
  const inDrawer = !!drawer?.compact;
  const shown = inDrawer ? drawer.open : !collapsed;
  const navLabel = inDrawer
    ? t(drawer.open ? "shell.closeNav" : "shell.openNav")
    : t(collapsed ? "shell.expandNav" : "shell.collapseNav");
  const platform = desktopPlatform();
  const mac = platform === "mac";
  const windows = platform === "windows";
  const backShortcut = navShortcut(platform, "back");
  const forwardShortcut = navShortcut(platform, "forward");
  // The search's keys as the window's own system says them: ⌘K on a Mac, Ctrl K elsewhere (the page's own guess reads
  // the engine, which can say Linux inside the Mac app's web view).
  const searchKeys = mac ? "⌘K" : "Ctrl K";
  const { canBack, canForward } = useHistoryArrows(router.history);

  // Back and forward: ⌘[ and ⌘] on macOS, Alt+← and Alt+→ on Windows and Linux.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const back = mac ? e.metaKey && e.key === "[" : e.altKey && e.key === "ArrowLeft";
      const forward = mac ? e.metaKey && e.key === "]" : e.altKey && e.key === "ArrowRight";
      if (mac ? e.altKey || e.ctrlKey || e.shiftKey : e.metaKey || e.ctrlKey || e.shiftKey) return;
      if (back) router.history.back();
      else if (forward) router.history.forward();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router, mac]);

  const labSideOpen = !focused && (inDrawer || !collapsed);

  return (
    <header className="titlebar" data-lab-side-open={labSideOpen ? "" : undefined} data-tauri-drag-region="deep">
      <div className="titlebar__start" data-tauri-drag-region="deep">
        <div className="titlebar__nav">
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon="sidebar"
            data-sidebar-toggle=""
            aria-label={navLabel}
            title={navLabel}
            aria-expanded={shown}
            onClick={inDrawer ? drawer.toggle : toggleSidebar}
          />
          <NavShortcutTip label={t("shell.titleBar.back")} keys={backShortcut.keys}>
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon="chevronLeft"
              className="titlebar__arrow"
              data-no-tip=""
              aria-label={t("shell.titleBar.back")}
              aria-keyshortcuts={backShortcut.aria}
              aria-disabled={!canBack || undefined}
              data-idle={!canBack || undefined}
              onClick={() => router.history.back()}
            />
          </NavShortcutTip>
          <NavShortcutTip label={t("shell.titleBar.forward")} keys={forwardShortcut.keys}>
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon="chevronRight"
              className="titlebar__arrow"
              data-no-tip=""
              aria-label={t("shell.titleBar.forward")}
              aria-keyshortcuts={forwardShortcut.aria}
              aria-disabled={!canForward || undefined}
              data-idle={!canForward || undefined}
              onClick={() => router.history.forward()}
            />
          </NavShortcutTip>
          <AgoraButton below size="sm" className="titlebar__agora" />
        </div>
        <div className="titlebar__workspace">
          <WorkspaceSwitcher brand={brand} bar />
        </div>
      </div>
      <button type="button" className="titlebar__search" onClick={openPalette}>
        <Icon name="search" />
        <span className="titlebar__search-label">{t("places.search")}</span>{" "}
        <span className="titlebar__search-keys" aria-hidden="true">
          {searchKeys}
        </span>
      </button>
      <div className="titlebar__end" data-tauri-drag-region="deep">
        {windows && <WindowButtons />}
      </div>
    </header>
  );
}
