import { useEffect, useState } from "react";

/**
 * How long a file's card waits on its preview (its details, a PDF's pages, a picture, a video's first frame) before it
 * becomes the plain file row that opens or downloads the file. A preview that fails gives up at once. Seen on an
 * iPhone with a PDF it couldn't draw: the card read "Carregando" for minutes and a tap did nothing.
 */
export const PREVIEW_WAIT_MS = 7000;

/**
 * The same on a file's own screen, where the whole file downloads before it draws: longer, then the file's card with
 * its Download and Share.
 */
export const VIEW_WAIT_MS = 20_000;

/** Whether a preview should give way to the file's row: it failed, or it has waited past its time. */
export function previewGivesWay(
  state: { failed: boolean; waiting: boolean; waitedMs: number },
  limitMs: number = PREVIEW_WAIT_MS,
): boolean {
  return state.failed || (state.waiting && state.waitedMs >= limitMs);
}

/** When each keyed preview began waiting: a list that remounts its rows (a chat's) keeps counting from there. */
const waitingSince = new Map<string, number>();

/**
 * `true` once a preview failed or kept `waiting` for `ms` (`PREVIEW_WAIT_MS` by default). It stays given way: a card
 * that became the file's row doesn't turn back into a preview under the finger when the preview comes late. `key`
 * (the file's id): the wait outlives the component, so a row the list draws again doesn't start it over.
 */
export function usePreviewGivesWay(
  waiting: boolean,
  failed = false,
  ms: number = PREVIEW_WAIT_MS,
  key?: string,
): boolean {
  const [late, setLate] = useState(() => {
    const since = key === undefined ? undefined : waitingSince.get(key);
    return waiting && since !== undefined && Date.now() - since >= ms;
  });
  useEffect(() => {
    if (!waiting) {
      if (key !== undefined) waitingSince.delete(key);
      return;
    }
    if (late) return;
    const now = Date.now();
    const since = key === undefined ? now : (waitingSince.get(key) ?? now);
    if (key !== undefined) waitingSince.set(key, since);
    const timer = setTimeout(() => setLate(true), Math.max(0, since + ms - now));
    return () => clearTimeout(timer);
  }, [waiting, late, ms, key]);
  return failed || late;
}
