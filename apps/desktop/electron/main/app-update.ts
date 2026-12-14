/**
 * A new version of the app, said in the window people look at. The popover's check (every 6 h and at start, `hooks.ts`
 * `useUpdateCheck`) hands the version it found here; every server window's page then shows the site's own card (the
 * Doug rising over its edge, "TALOS 0.8.34 is here", Update now). "Update now" downloads with its progress on the
 * card and reopens the app (`updater.ts`), the same path as Preferences › Updates. Before, only the tray's menu and
 * Preferences knew, and most people never opened either: they stayed on an old version for days.
 *
 * A page names nothing back but the request: the version and the download are the app's to know.
 */

/** What the card says of the release: the version and its notes, short. */
export interface AppUpdate {
  version: string;
  notes: string;
}

/** The notes the card carries at most (the release's own text; the full list is in Preferences › Updates). */
export const NOTES_MAX = 600;

/** A release's version as the feed names it: digits and dots, maybe a prerelease. */
const VERSION = /^\d+(?:\.\d+){1,3}(?:-[0-9A-Za-z.-]{1,30})?$/;

let kept: AppUpdate | null = null;

/** The update the popover found, checked: a version the app reads and short plain notes; null for anything else. */
export function updateOf(version: unknown, notes: unknown): AppUpdate | null {
  if (typeof version !== "string" || !VERSION.test(version)) return null;
  const text = typeof notes === "string" ? Array.from(notes).slice(0, NOTES_MAX).join("") : "";
  return { version, notes: text };
}

/** The update to show now, if any. */
export const pending = (): AppUpdate | null => kept;

/** The popover's check found `update` (or nothing newer): kept; true when it is a version not said before. */
export function setFound(update: AppUpdate | null): boolean {
  const fresh = !!update && kept?.version !== update.version;
  kept = update;
  return fresh;
}

/** The page's card for `update`: a fixed name with JSON-quoted words, true only where the page showed it. */
export const cardScript = (update: AppUpdate): string =>
  `window.__agentesAppUpdate?.(${JSON.stringify(update.version)},${JSON.stringify(update.notes)}) === true`;

/** The page's progress line: bytes so far and the size (null when unknown), or the word for the end. */
export const progressScript = (step: number | "reopening", total: number | null = null): string =>
  `window.__agentesAppUpdateProgress?.(${JSON.stringify(step)},${JSON.stringify(total)})`;

/** For tests: nothing found. */
export function resetForTests(): void {
  kept = null;
}

/** Runs `script` in every open server window's page: whether any of them answered true. */
export type PageCaller = (script: string) => Promise<boolean>;

/** Every open server window's page, by the registry (`main-ref.ts`); a page that throws or is gone answers false. */
export const callServerPages =
  (
    windows: () => ReadonlyArray<{
      window: { isDestroyed(): boolean; webContents: { executeJavaScript(code: string): Promise<unknown> } };
    }>,
  ): PageCaller =>
  async (script) => {
    const answers = await Promise.all(
      windows().map(({ window }) =>
        window.isDestroyed()
          ? false
          : window.webContents.executeJavaScript(script).then(
              (said) => said === true,
              () => false,
            ),
      ),
    );
    return answers.includes(true);
  };

/**
 * The popover's check says what it found (`app_update_found`): kept for the pages that ask later, and every open
 * page told now. Answers whether the popover should say it by the system's notification: a version not said before
 * that no window shows (none open, or a site too old to draw the card).
 */
export async function found(version: unknown, notes: unknown, pages: PageCaller): Promise<boolean> {
  const update = updateOf(version, notes);
  if (!setFound(update) || !update) return false;
  return !(await pages(cardScript(update)));
}

/** An install's progress and its end, on every page's card. Called once, when the commands are registered. */
export function followInstalls(
  watch: (watcher: { progress(transferred: number, total: number | null): void; reopening(): void }) => () => void,
  pages: PageCaller,
): () => void {
  return watch({
    progress: (transferred, total) => void pages(progressScript(transferred, total)),
    reopening: () => void pages(progressScript("reopening")),
  });
}
