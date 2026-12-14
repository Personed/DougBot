import { useSyncExternalStore } from "react";

/**
 * Whether the window is wide enough for a side pane to stand beside the conversation instead of over it (`SidePanel`'s
 * `dock`): the sidebar, a conversation of a readable width and a pane of 480 side by side. Narrower, panes float.
 */
export const DOCK_PANELS_QUERY = "(min-width: 1280px)";

const media = () =>
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(DOCK_PANELS_QUERY)
    : null;

function subscribe(changed: () => void) {
  const query = media();
  query?.addEventListener("change", changed);
  return () => query?.removeEventListener("change", changed);
}

export function useDockPanels(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => media()?.matches ?? false,
    () => false,
  );
}
