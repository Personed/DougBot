/**
 * The pages the app has, by label, and the ways to tell them something. The windows themselves are made elsewhere
 * (each one registers its page here when it is made and takes it back when it goes); the modules of the main process
 * only speak through `emit` and `emitTo` and ask `labelOf` who is calling, so none of them holds a window.
 */
import { CHANNELS, isCoverLabel, isMainLabel, type PageLabel } from "../shared/commands";

/** The part of an Electron `WebContents` this registry uses. */
export interface PageContents {
  readonly id: number;
  isDestroyed(): boolean;
  send(channel: string, ...args: unknown[]): void;
}

const pages = new Map<PageLabel, PageContents>();

/** A window made its page: commands from it are answered as that window's. */
export function registerPage(label: PageLabel, contents: PageContents): void {
  pages.set(label, contents);
}

/** The window went (closed, destroyed). */
export function unregisterPage(label: PageLabel, contents?: PageContents): void {
  if (!contents || pages.get(label) === contents) pages.delete(label);
}

/** Tests: the registry outlives a test file; forget every page between cases. */
export const resetPages = () => pages.clear();

export function pageOf(label: PageLabel): PageContents | null {
  const contents = pages.get(label);
  return contents && !contents.isDestroyed() ? contents : null;
}

/** Which window a page belongs to; null for one the app doesn't know (a frame it never made). */
export function labelOf(contents: { readonly id: number }): PageLabel | null {
  for (const [label, page] of pages) if (page.id === contents.id && !page.isDestroyed()) return label;
  return null;
}

/** Every app window hears `event` (the server windows' remote pages and their covers hear nothing). */
export function emit(event: string, payload?: unknown): void {
  for (const [label, page] of pages) {
    if (isMainLabel(label) || isCoverLabel(label) || page.isDestroyed()) continue;
    page.send?.(CHANNELS.event, { event, payload: payload ?? null });
  }
}

/** One window hears `event`, if it exists. */
export function emitTo(label: PageLabel, event: string, payload?: unknown): void {
  const page = pageOf(label);
  if (page) page.send?.(CHANNELS.event, { event, payload: payload ?? null });
}

/** Whether a window of the app exists now. */
export const hasPage = (label: PageLabel): boolean => pageOf(label) !== null;
