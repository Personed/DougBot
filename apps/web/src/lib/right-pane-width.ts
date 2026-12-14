import { useSyncExternalStore } from "react";
import { STORAGE_KEYS, storage } from "@/lib/storage";

/*
 * The width of the pane docked beside a conversation (an agent's side in its DM, a thread, the search, an agent's page),
 * as the person dragged its left edge (`RightPaneResizer.tsx`). Kept per device, as the sidebar's width is
 * (`sidebar-width.ts`): a laptop and a wide monitor want different widths. The conversation carries it as
 * `--right-pane-w` and every rule that sizes a docked pane reads it, each with its own default.
 */

/** The narrowest pane that still reads, the default the resizer starts from, the widest. */
export const MIN_WIDTH = 320;
export const DEFAULT_WIDTH = 380;
export const MAX_WIDTH = 640;
/** And never more than this share of the window, so the conversation keeps at least half of it. */
const MAX_SHARE = 0.5;

export interface PaneLimits {
  min: number;
  def: number;
  max: number;
}

/** The limits at this window's width. */
export function paneLimits(viewport: number): PaneLimits {
  const max = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.floor(viewport * MAX_SHARE)));
  return { min: MIN_WIDTH, def: Math.min(DEFAULT_WIDTH, max), max };
}

/** A width inside the limits, in whole pixels. */
export function clampPane(px: number, limits: PaneLimits): number {
  if (!Number.isFinite(px)) return limits.def;
  return Math.round(Math.min(limits.max, Math.max(limits.min, px)));
}

/** Where a drag lands: the pane's left edge moves, so its width is what it was plus how far the pointer went left. */
export function dragRightPane(raw: number, limits: PaneLimits): number {
  return clampPane(raw, limits);
}

/** A step of the keyboard on the edge (16, 64 with Shift). The edge is on the pane's left: ← widens it. */
export const KEY_STEP = 16;
export const KEY_STEP_BIG = 64;

export function keyRightPane(key: string, shift: boolean, current: number, limits: PaneLimits): number | null {
  const step = shift ? KEY_STEP_BIG : KEY_STEP;
  switch (key) {
    case "ArrowLeft":
      return clampPane(current + step, limits);
    case "ArrowRight":
      return clampPane(current - step, limits);
    case "Home":
      return limits.min;
    case "End":
      return limits.max;
    default:
      return null;
  }
}

/** A stored width read back: a whole number of pixels, or nothing (unset, or anything else saved there). */
export function parsePaneWidth(value: string | null): number | null {
  if (!value || !/^\d{3,4}$/.test(value)) return null;
  return Number(value);
}

const EVENT = "dougbot:right-pane-width";
let chosen: number | null = parsePaneWidth(storage.get(STORAGE_KEYS.rightPaneWidth));

/** Keeps a width the person chose, or forgets it (`null`, a double click on the edge: each pane's default again). */
export function setPaneWidth(width: number | null) {
  chosen = width === null ? null : Math.round(width);
  if (chosen === null) storage.remove(STORAGE_KEYS.rightPaneWidth);
  else storage.set(STORAGE_KEYS.rightPaneWidth, String(chosen));
  window.dispatchEvent(new Event(EVENT));
}

/** As a page load finds it (the test harness starts a fresh app in the same process). */
export function loadPaneWidth() {
  chosen = parsePaneWidth(storage.get(STORAGE_KEYS.rightPaneWidth));
}

const subscribe = (cb: () => void) => {
  window.addEventListener(EVENT, cb);
  window.addEventListener("resize", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("resize", cb);
  };
};

/** The width the person chose, inside this window's limits; null while they chose none (each pane's own default). */
export function chosenPaneWidth(): number | null {
  return chosen === null ? null : clampPane(chosen, paneLimits(window.innerWidth));
}

export function useRightPaneWidth(): number | null {
  return useSyncExternalStore(subscribe, chosenPaneWidth, () => null);
}
