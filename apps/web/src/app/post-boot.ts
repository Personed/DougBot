import { installLiquidGlass, sight } from "@talos/ui/boot";
import { installHoverPill } from "@talos/ui/motion/hover-pill";
import type { QueryClient } from "@tanstack/react-query";
import type { AnyRouter } from "@tanstack/react-router";
import type { i18n as I18n } from "i18next";
import { startAppIcon } from "@/lib/app-icon";
import { listenForAppUpdates } from "@/lib/app-update";
import {
  checkAppVersion,
  createVersionWatch,
  fetchIndexHtml,
  loadedEntry,
  reloadForNewVersion,
  startVersionWatch,
  VERSION_CHECK_MS,
} from "@/lib/app-version";
import { downloadToasts } from "@/lib/desktop-downloads";
import { mayReloadQuietly, QUIET_RELOAD_AFTER_MS, quietStateNow, watchMediaInUse } from "@/lib/quiet-reload";
import { fetchUpdate, loadedCommit, updateCard } from "@/lib/release-notes";
import { installSounds } from "@/lib/sounds";
import type { ToastStore } from "@/lib/toast";

/** Progressive UI polish and background update watchers started after initial paint. */
export function startPostBoot({
  i18n,
  toasts,
  router,
  queryClient,
}: {
  i18n: I18n;
  toasts: ToastStore;
  router: AnyRouter;
  queryClient: QueryClient;
}) {
  installLiquidGlass();
  installHoverPill();
  installSounds();
  startAppIcon();
  downloadToasts(i18n.t, toasts.show);
  listenForAppUpdates();

  const versionWatch = startVersionWatch(
    createVersionWatch({
      loaded: loadedEntry(),
      fetchHtml: fetchIndexHtml,
      onStale: () =>
        void fetchUpdate(loadedCommit()).then((update) => {
          if (update) updateCard.show(update);
          else
            toasts.show(i18n.t("common.newVersion"), "info", {
              label: i18n.t("common.reload"),
              run: () => window.location.reload(),
            });
        }),
    }),
  );
  router.subscribe("onBeforeNavigate", ({ toLocation, fromLocation }) => {
    if (versionWatch.stale && fromLocation && toLocation.href !== fromLocation.href) {
      window.location.assign(toLocation.href);
    }
  });
  // A new version loads while the tab is hidden, never on the click that brings the person back (`quiet-reload.ts`).
  watchMediaInUse();
  const reloadUnseen = () => {
    if (versionWatch.stale && mayReloadQuietly(quietStateNow(queryClient.isMutating()))) reloadForNewVersion();
  };
  // Hidden a while, not a quick look at another tab: coming straight back never lands in the middle of the reload.
  let away: ReturnType<typeof setTimeout> | undefined;
  document.addEventListener("visibilitychange", () => {
    clearTimeout(away);
    if (document.visibilityState === "visible") void checkAppVersion();
    else away = setTimeout(() => void checkAppVersion().then(reloadUnseen), QUIET_RELOAD_AFTER_MS);
  });
  window.addEventListener("online", () => void checkAppVersion());
  // Hidden tabs ask too (a deploy while the person is away), and one held by a call or a write tries again.
  setInterval(() => {
    if (sight() === "present" || document.visibilityState === "hidden") void checkAppVersion().then(reloadUnseen);
  }, VERSION_CHECK_MS);
}
