import { Button } from "@talos/ui/boot";
import { createContext, type TouchEvent, useCallback, useContext, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

/**
 * Breakpoints (layout.css keeps the same numbers):
 * phone ≤ 640px · compact ≤ 760px (sidebar = drawer, panels = full-screen sheets)
 * · tablet 761–1199px (sidebar = icon rail) · desktop ≥ 1200px.
 */
export const PHONE_QUERY = "(max-width: 640px)";
export const COMPACT_QUERY = "(max-width: 760px)";
export const DESKTOP_QUERY = "(min-width: 1200px)";
/** The sidebar's id: the menu buttons control it. */
export const NAV_ID = "app-nav";

/** A CSS media query, live (false where `matchMedia` is missing). */
export function useMediaQuery(query: string) {
  const subscribe = useCallback(
    (onChange: () => void) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
      const list = window.matchMedia(query);
      list.addEventListener?.("change", onChange);
      return () => list.removeEventListener?.("change", onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches,
    () => false,
  );
}

export interface NavDrawer {
  /** The sidebar is a drawer (narrow screen). */
  compact: boolean;
  /** Phone browser layout: single bottom tab bar + account sheet, no sidebar drawer toggle. */
  mobileWeb: boolean;
  open: boolean;
  show: () => void;
  /** `restoreFocus`: back to the button that opened it (Esc, the scrim), not after navigating. */
  close: (options?: { restoreFocus?: boolean }) => void;
  toggle: () => void;
  /** Handlers for the sidebar: a link closes it; swiping left closes it. */
  navProps: {
    id: string;
    "data-open": boolean;
    tabIndex: -1;
    onClick: (e: { target: EventTarget }) => void;
    onTouchStart: (e: TouchEvent) => void;
    onTouchEnd: (e: TouchEvent) => void;
  };
}

export const NavDrawerContext = createContext<NavDrawer | null>(null);

/** The drawer state, or null outside the workspace shell. */
export const useNavDrawer = () => useContext(NavDrawerContext);

/** "Abrir menu": only in a narrow desktop window (phone browsers use the single bottom tab bar). */
export function NavToggle({ className }: { className?: string }) {
  const { t } = useTranslation();
  const drawer = useNavDrawer();
  if (!drawer?.compact || drawer.mobileWeb) return null;
  return (
    <Button
      variant="ghost"
      iconOnly
      icon="menu"
      className={className ? `nav-toggle ${className}` : "nav-toggle"}
      aria-label={t("shell.openNav")}
      aria-controls={NAV_ID}
      aria-expanded={drawer.open}
      onClick={drawer.toggle}
    />
  );
}
