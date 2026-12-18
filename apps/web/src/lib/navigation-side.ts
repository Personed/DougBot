import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import { STORAGE_KEYS, storage } from "./storage";

export type SidebarSide = "left" | "right";
const signal = "talos:navigation-side";
const session = new Map<string, SidebarSide>();
const subscribe = (notify: () => void) => {
  window.addEventListener(signal, notify);
  window.addEventListener("storage", notify);
  return () => {
    window.removeEventListener(signal, notify);
    window.removeEventListener("storage", notify);
  };
};

/** Local to this person, workspace and window's device, like the width. Keep a session fallback for blocked storage. */
export function useNavigationPosition(userId: string, orgId: string) {
  const key = `${STORAGE_KEYS.sidebarSide}.${userId}.${orgId}`;
  const right = useSyncExternalStore(
    subscribe,
    () => (session.get(key) ?? storage.get(key)) === "right",
    () => false,
  );
  const choose = useCallback(
    (value: SidebarSide) => {
      storage.set(key, value);
      if (storage.get(key) === value) session.delete(key);
      else session.set(key, value);
      window.dispatchEvent(new Event(signal));
    },
    [key],
  );
  return useMemo(() => ({ right, choose }), [right, choose]);
}

export const NavigationPosition = createContext<ReturnType<typeof useNavigationPosition>>({
  right: false,
  choose: () => {},
});
export const useNavigationSide = () => useContext(NavigationPosition);
