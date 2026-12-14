/**
 * The app updating itself: `electron-updater` against the server's own feed (`/api/desktop/electron-update`, which
 * hands out the release's `latest*.yml` and the files they name). Nothing downloads on its own and nothing installs
 * on quit: Preferences asks, shows the download's progress, and can drop it (nothing is installed until it is whole).
 * Before it installs, the runners and the server here stop gracefully, as when quitting, and the new version opens
 * the app again.
 */
import { createRequire } from "node:module";
import { emitTo } from "./windows";

/**
 * `electron-updater` is CommonJS and names `autoUpdater` through a getter Node's ESM loader can't see: `import()` of it
 * gives `autoUpdater` undefined, and every install failed at once ("Não deu para instalar"). `require` reads the getter.
 */
const requireModule = createRequire(import.meta.url);

/** Where the update feed is; the files `electron-updater` asks for are named after it (`latest-mac.yml`…). */
export const FEED_URL = "https://talos.app/api/desktop/electron-update";
/** The check gets this long to answer: a download of any length is fine while it keeps moving. */
const CHECK_WAIT_MS = 30_000;
export const PROGRESS_EVENT = "update://progress";

type UpdaterModule = typeof import("electron-updater");

interface Cancellable {
  cancel(): void;
}

let stopChildren: () => Promise<void> = async () => {};
let cancelToken: Cancellable | null = null;
let cancelRequested = false;
let configured: UpdaterModule["autoUpdater"] | null = null;

/** The runners and the server here finish their work, as when quitting (the entry says how). */
export function setStopChildrenBeforeUpdate(stop: () => Promise<void>): void {
  stopChildren = stop;
}

/** Calls `stopChildrenBeforeUpdate` (exported for the entry's own quit and for the tests). */
export const stopChildrenBeforeUpdate = (): Promise<void> => stopChildren();

/** Who else follows a download besides Preferences: the server windows' card (`app-update.ts`). */
export interface UpdateWatcher {
  progress(transferred: number, total: number | null): void;
  /** The download is whole and the app is about to close and open again. */
  reopening(): void;
}

const watchers = new Set<UpdateWatcher>();

/** Follows every install's progress; the returned function stops. */
export function watchUpdate(watcher: UpdateWatcher): () => void {
  watchers.add(watcher);
  return () => watchers.delete(watcher);
}

let provided: UpdaterModule | null = null;

/** For tests: stands in for `electron-updater` (which needs Electron); null puts the real one back. */
export function provideUpdater(fake: Pick<UpdaterModule, "autoUpdater" | "CancellationToken"> | null): void {
  provided = fake as UpdaterModule | null;
  configured = null;
}

async function updater(): Promise<{
  autoUpdater: UpdaterModule["autoUpdater"];
  CancellationToken: UpdaterModule["CancellationToken"];
}> {
  const module = provided ?? (requireModule("electron-updater") as UpdaterModule);
  const { autoUpdater } = module;
  if (configured !== autoUpdater) {
    // GitHub's storage, behind the feed, refuses a request for several ranges at once (400, read as 404 here): the
    // differential download asks for one range at a time, or the whole file.
    autoUpdater.setFeedURL({ provider: "generic", url: FEED_URL, useMultipleRangeRequest: false });
    // The whole build, never the differential download: the feed sends a whole build to the public mirror (seconds),
    // while the parts come one request each through the server (222 for the Mac's 0.8.37, more than half the build
    // anyway), and a part refused midway broke the install for good.
    autoUpdater.disableDifferentialDownload = true;
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    configured = autoUpdater;
  }
  return { autoUpdater, CancellationToken: module.CancellationToken };
}

/** How far the download has come, said once per percent (or per MB without a size): never once per chunk. */
export function progressStep(transferred: number, total: number | null): number {
  return total ? Math.floor((transferred * 100) / Math.max(total, 1)) : Math.floor(transferred / 1_048_576);
}

/**
 * Downloads the newer version, with its progress to Preferences, then installs it, stops the runners and opens the
 * app again. Resolves false when there is nothing newer to install; rejects with "cancelled" when Cancel dropped the
 * check or the download.
 */
export function installUpdate(): Promise<boolean> {
  // One install at a time: Preferences, the window's card and the night's install share the one under way.
  running ??= install().finally(() => {
    running = null;
  });
  return running;
}

let running: Promise<boolean> | null = null;

async function install(): Promise<boolean> {
  cancelRequested = false;
  const { autoUpdater, CancellationToken } = await updater();
  const token = new CancellationToken();
  cancelToken = token;
  let said: number | null = null;
  const onProgress = (progress: { transferred: number; total: number }) => {
    const total = progress.total > 0 ? progress.total : null;
    const step = progressStep(progress.transferred, total);
    if (said === step) return;
    said = step;
    emitTo("prefs", PROGRESS_EVENT, [progress.transferred, total]);
    for (const watcher of watchers) watcher.progress(progress.transferred, total);
  };
  autoUpdater.on("download-progress", onProgress);
  try {
    // The check and the download are one task: Preferences shows Cancel from the click, and the check can take its 30 s.
    const found = await Promise.race([
      autoUpdater.checkForUpdates(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("the update check took too long")), CHECK_WAIT_MS),
      ),
    ]);
    if (cancelRequested) throw "cancelled";
    if (!found?.isUpdateAvailable) return false;
    await autoUpdater.downloadUpdate(token);
    if (cancelRequested) throw "cancelled";
  } catch (error) {
    if (cancelRequested) throw "cancelled";
    // The window says only that it failed: the cause stays in the app's log, for whoever looks into it.
    console.error("[updater] install failed:", error);
    throw typeof error === "string" ? error : error instanceof Error ? error.message : String(error);
  } finally {
    autoUpdater.removeListener("download-progress", onProgress);
    cancelToken = null;
  }
  // The new app starts the server here's new version; one started at login stays in the background.
  for (const watcher of watchers) watcher.reopening();
  await stopChildren();
  autoUpdater.quitAndInstall(false, true);
  return true;
}

/** Preferences' Cancel while an update downloads. */
export function cancelUpdate(): void {
  cancelRequested = true;
  cancelToken?.cancel();
}
