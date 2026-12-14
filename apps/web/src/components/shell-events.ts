import { useSyncExternalStore } from "react";
import { STORAGE_KEYS, storage } from "@/lib/storage";

/*
 * Doug: the shell's small shared pieces (events, the sidebar's collapsed state, a breakpoint), kept apart from the
 * screens that own them. The root route and the error screen use them, and those load before the first paint: when
 * they came from Sidebar.tsx, CommandMenu.tsx and NewAgentDialog.tsx, every page (the sign-in included) downloaded the
 * whole workspace up front. Those modules re-export them, so their other importers are unchanged.
 */

/** Opens the palette from elsewhere (a button). */
export const openPalette = () => window.dispatchEvent(new Event("agentes:palette"));

/** ⌘K / Ctrl+K anywhere in the workspace (also when typing): opens the palette. */
export const isPaletteShortcut = (e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">) =>
  (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k";

/**
 * Who sits outside the new agent dialog's provider asks through this event: the Mac menu bar's New agent
 * (`MenuBarActions`), and Connect AI's "Criar um agente com este plano" (a `CustomEvent` whose `detail` is the request).
 */
export const NEW_AGENT_EVENT = "agentes:new-agent";

/** File → Novo canal in the desktop app's menu bar (DesktopMenus.tsx): the sidebar opens its dialog. */
export const NEW_CHANNEL_EVENT = "agentes:new-channel";

/** Tablet widths: the sidebar starts as an icon rail (NavDrawer.tsx has the other breakpoints). */
export const TABLET_QUERY = "(min-width: 761px) and (max-width: 1199px)";

/**
 * The sidebar shrunk to its icon rail, shared with the Mac app's title bar, which carries the toggle there
 * (DesktopTitleBar.tsx). Desktop widths remember the person's choice (in memory too, for when storage is blocked).
 * Tablet widths start as the rail every time: their toggle opens the whole sidebar over the page until a link, Esc,
 * a click outside or the toggle closes it, since the page's tablet layout has no room for it beside.
 */
const SIDEBAR_EVENT = "agentes:sidebar";
let sidebarCollapsed = storage.get(STORAGE_KEYS.sidebarCollapsed) === "1";
let tabletOpen = false;
/**
 * A page that runs out of room asked for the rail (a live file with its conversation beside it, ADR 0199): shown as
 * the rail on desktop widths, never stored, so the person's own choice comes back when the page lets go.
 */
let roomAsked = false;
/** How many times the person used the toggle (any page): a page that asked for the room stops at their hand. */
let handToggles = 0;
const tabletMedia = () => (typeof window.matchMedia === "function" ? window.matchMedia(TABLET_QUERY) : null);
const isTablet = () => tabletMedia()?.matches ?? false;
export const onSidebarChange = (cb: () => void) => {
  const media = tabletMedia();
  window.addEventListener(SIDEBAR_EVENT, cb);
  media?.addEventListener("change", cb);
  return () => {
    window.removeEventListener(SIDEBAR_EVENT, cb);
    media?.removeEventListener("change", cb);
  };
};
export const toggleSidebar = () => {
  handToggles += 1;
  if (isTablet()) tabletOpen = !tabletOpen;
  // Shrunk for a page's room: the toggle gives the person their sidebar back (their stored choice, open).
  else if (roomAsked) roomAsked = false;
  else {
    sidebarCollapsed = !sidebarCollapsed;
    storage.set(STORAGE_KEYS.sidebarCollapsed, sidebarCollapsed ? "1" : "0");
  }
  window.dispatchEvent(new Event(SIDEBAR_EVENT));
};
/**
 * The sidebar to its rail (`true`) or open (`false`), by the person's hand: dragging its edge past the narrowest list,
 * or the edge's arrow keys (`SidebarResizer.tsx`). Nothing happens when it already is so.
 */
export const setSidebarCollapsed = (next: boolean) => {
  const now = isTablet() ? !tabletOpen : sidebarCollapsed || roomAsked;
  if (now !== next) toggleSidebar();
};
/**
 * The sidebar's state as a page load finds it: the person's stored choice, a tablet's rail closed, no page's ask for
 * room and no toggles counted. The module keeps it in memory between loads of the app; a test harness that starts a
 * fresh app in the same process (`renderApp`) calls this, or one file's collapsed sidebar or a live file's ask for
 * room stayed on for the next file.
 */
export const loadSidebarState = () => {
  sidebarCollapsed = storage.get(STORAGE_KEYS.sidebarCollapsed) === "1";
  tabletOpen = false;
  roomAsked = false;
  handToggles = 0;
};
/** A page asks for the sidebar's room (its rail) or lets it go; the person's stored choice is untouched. */
export const askSidebarRoom = (asked: boolean) => {
  if (roomAsked === asked || (asked && sidebarCollapsed)) return;
  roomAsked = asked;
  window.dispatchEvent(new Event(SIDEBAR_EVENT));
};
/** The toggle's count so far: a page compares it to tell the person's hand from its own ask. */
export const sidebarHandToggles = () => handToggles;
/** A tablet's open sidebar back to its rail. */
export const closeTabletSidebar = () => {
  if (!tabletOpen) return;
  tabletOpen = false;
  window.dispatchEvent(new Event(SIDEBAR_EVENT));
};
/** Whether the sidebar is its icon rail at this width (a phone's drawer never reads it), and its toggle. */
export function useSidebarCollapsed(): [boolean, () => void] {
  const collapsed = useSyncExternalStore(
    onSidebarChange,
    () => (isTablet() ? !tabletOpen : sidebarCollapsed || roomAsked),
    () => false,
  );
  return [collapsed, toggleSidebar];
}

/** Conversations have a second, resizable pane. Everywhere else the global rail is sufficient. */
export const conversationPath = (path: string) => /^\/org\/[^/]+\/(?:dm|c|threads)(?:\/|$)/.test(path);

export const secondaryPath = (path: string) =>
  /^\/org\/[^/]+\/(whatsapp|issues|calendar|settings|members)(?:\/|$)/.test(path);
