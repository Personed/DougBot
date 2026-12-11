import type { TFunction } from "i18next";
import { inDesktopApp, thisMac } from "./desktop-env";
import type { ToastStore } from "./toast";

/** The name the desktop app calls when a download of this window finished (apps/desktop `downloads.ts`). */
const CALL = "__agentesDownloaded";

/**
 * The desktop app saves a download in the person's Downloads folder without asking, so the window says where it went:
 * "Saved in Downloads", the file's name, and "Show in folder", which shows the file selected there. The app calls it
 * with a token for the file (never a path) and its folder's name; `true` tells it the toast showed, so the system's
 * notification stays for when the window is behind. Outside the app nothing is installed.
 */
export function downloadToasts(t: TFunction, show: ToastStore["show"]): void {
  if (!inDesktopApp()) return;
  (window as unknown as Record<string, unknown>)[CALL] = (id: unknown, name: unknown, folder: unknown) => {
    if (typeof id !== "string" || typeof name !== "string" || typeof folder !== "string") return false;
    show(
      t("common.downloadedIn", { folder }),
      "success",
      { label: t("common.showInFolder"), run: () => void thisMac.revealDownload(id).catch(() => {}) },
      name,
    );
    return true;
  };
}
