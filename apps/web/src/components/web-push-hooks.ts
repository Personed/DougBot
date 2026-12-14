import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { afterBoot } from "@/lib/after-boot";

/** Who the server last heard this browser's subscription for, in which language (`useWebPushRefresh`). */
let refreshedFor: string | null = null;

function mayOfferWebPush(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof navigator !== "undefined" &&
    window.isSecureContext === true &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

function schedulePostBootPush(inTest: boolean, run: () => void): () => void {
  if (inTest) {
    run();
    return () => {};
  }
  return afterBoot(run);
}

/**
 * On opening a workspace: a browser already on tells the server again, quietly (it keeps it, and it moves
 * to whoever is signed in now). Asks the person nothing.
 */
export function useWebPushRefresh(userId: string) {
  const api = useApi();
  const { i18n } = useTranslation();
  const locale = i18n.language;
  useEffect(() => {
    // Once per page load for each person and language: the route is rate limited.
    const what = `${userId}:${locale}`;
    if (!userId || !mayOfferWebPush() || refreshedFor === what) return;
    let cancelled = false;
    const inTest = Boolean((globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT);
    const stopTimer = schedulePostBootPush(inTest, () => {
      void import("@/lib/web-push").then(({ canOfferWebPush, readPushEnvironment, refreshWebPush }) => {
        if (cancelled || refreshedFor === what || !canOfferWebPush(readPushEnvironment())) return;
        refreshedFor = what;
        void refreshWebPush(api, locale);
      });
    });
    return () => {
      cancelled = true;
      stopTimer();
    };
  }, [api, userId, locale]);
}

/**
 * Clear on read (ADR 0071): the notifications this browser still shows for what the person already read,
 * finished or snoozed elsewhere close on opening the app, whenever the tab comes back into view, and after the
 * badge drops (the realtime handler asks for it, `requestStalePushSweep`). Quiet, and nothing at all where
 * notifications aren't on in this browser.
 */
export function useWebPushClear() {
  const api = useApi();
  useEffect(() => {
    if (!mayOfferWebPush()) return;
    let cancelled = false;
    let stop: (() => void) | undefined;
    const inTest = Boolean((globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT);
    const stopTimer = schedulePostBootPush(inTest, () => {
      void import("@/lib/web-push").then(
        ({ canOfferWebPush, readPushEnvironment, setStalePushSweeper, sweepStalePushes }) => {
          if (cancelled || !canOfferWebPush(readPushEnvironment())) return;
          const sweep = () => sweepStalePushes(api);
          setStalePushSweeper(sweep);
          void sweep();
          const onVisible = () => {
            if (document.visibilityState === "visible") void sweep();
          };
          document.addEventListener("visibilitychange", onVisible);
          stop = () => {
            document.removeEventListener("visibilitychange", onVisible);
            setStalePushSweeper(null);
          };
        },
      );
    });
    return () => {
      cancelled = true;
      stopTimer();
      stop?.();
    };
  }, [api]);
}
