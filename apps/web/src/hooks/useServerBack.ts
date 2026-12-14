import { HEALTH_PATH } from "@talos/client/boot";
import { useEffect, useRef } from "react";

/** How often a screen that couldn't reach the server asks whether it's back. */
const ASK_EVERY_MS = 5000;
/** With `onBack`, how long the screen shows it's back (the Doug waking) before the page loads again. */
export const BACK_SHOWN_MS = 1200;

/**
 * While `on`: asks the server's health every 5 s while the tab is visible, and as soon as the network is back, and
 * reloads the page once it answers (after `onBack` and `BACK_SHOWN_MS`, when given). Plain `fetch`: the screen may stand
 * above the app's providers.
 */
export function useServerBack(on: boolean, onBack?: () => void) {
  const back = useRef(onBack);
  back.current = onBack;
  useEffect(() => {
    if (!on) return;
    let asking = false;
    const ask = async () => {
      if (asking || document.visibilityState === "hidden") return;
      asking = true;
      try {
        const res = await fetch(HEALTH_PATH, { cache: "no-store", credentials: "same-origin" });
        if (res.status === 200) {
          if (!back.current) return window.location.reload();
          back.current();
          clearInterval(timer);
          setTimeout(() => window.location.reload(), BACK_SHOWN_MS);
        }
      } catch {
        // Still no answer: the next ask.
      } finally {
        asking = false;
      }
    };
    const timer = setInterval(() => void ask(), ASK_EVERY_MS);
    const online = () => void ask();
    window.addEventListener("online", online);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", online);
    };
  }, [on]);
}
