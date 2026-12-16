import { useSyncExternalStore } from "react";
import { STORAGE_KEYS, storage } from "@/lib/storage";

/*
 * The sidebar's width the person chose by dragging its edge (the owner, 28 November 2026: "quando eu colocar o mouse
 * aqui no meio eu pudesse escolher o tamanho da sidebar"). Kept per device, as the collapsed rail is
 * (`shell-events.ts`): a laptop and a wide monitor want different widths. One width per shape, since the lab's list
 * (`LabShell.tsx`) and the full sidebar (`Sidebar.tsx`) start at different widths and read well down to different ones.
 * The shell carries it as `--side-w` (`SidebarResizer.tsx`), and every rule that sizes the sidebar reads that.
 */

export type SidebarShape = "lab" | "classic";

/** What a shape's sidebar may be: the narrowest that still reads, the default, the widest, and its rail's width. */
export interface WidthLimits {
  min: number;
  def: number;
  max: number;
  rail: number;
}

/** The widest a sidebar may grow, whatever the window: past it the lists only gain empty room. */
const MAX_WIDTH = 480;
/** And never more than this share of the window, so the conversation keeps the most of it. */
const MAX_SHARE = 0.4;

/**
 * The lab's list keeps a 44 face, a name, its time and one line of preview down to 240 (each truncated whole). The
 * full sidebar's rows were laid out for 272 and its own rule keeps it there (`layout.css`), so it only grows.
 */
const SHAPES: Record<SidebarShape, Omit<WidthLimits, "max">> = {
  lab: { min: 240, def: 300, rail: 68 },
  classic: { min: 272, def: 272, rail: 68 },
};

/** The limits at this window's width. */
export function widthLimits(shape: SidebarShape, viewport: number): WidthLimits {
  const base = SHAPES[shape];
  const max = Math.max(base.min, Math.min(MAX_WIDTH, Math.round(viewport * MAX_SHARE)));
  return { ...base, max };
}

/** A width inside the limits, in whole pixels. */
export function clampWidth(px: number, limits: WidthLimits): number {
  if (!Number.isFinite(px)) return limits.def;
  return Math.round(Math.min(limits.max, Math.max(limits.min, px)));
}

/** Where a drag lands: a width, or the rail when the edge went nearer the rail's width than the narrowest list's. */
export interface SidebarSize {
  width: number;
  rail: boolean;
}

export function dragTo(raw: number, limits: WidthLimits): SidebarSize {
  if (raw < (limits.min + limits.rail) / 2) return { width: limits.min, rail: true };
  return { width: clampWidth(raw, limits), rail: false };
}

/** A step of the keyboard on the edge (16, 64 with Shift); arrows past the narrowest go to the rail and back. */
export const KEY_STEP = 16;
export const KEY_STEP_BIG = 64;

export function keyTo(
  key: string,
  shift: boolean,
  now: SidebarSize,
  limits: WidthLimits,
  right = false,
): SidebarSize | null {
  const step = shift ? KEY_STEP_BIG : KEY_STEP;
  const direction = right && key === "ArrowLeft" ? "ArrowRight" : right && key === "ArrowRight" ? "ArrowLeft" : key;
  switch (direction) {
    case "ArrowLeft":
      if (now.rail) return null;
      if (now.width <= limits.min) return { width: limits.min, rail: true };
      return { width: clampWidth(now.width - step, limits), rail: false };
    case "ArrowRight":
      if (now.rail) return { width: limits.min, rail: false };
      return { width: clampWidth(now.width + step, limits), rail: false };
    case "Home":
      return { width: limits.min, rail: false };
    case "End":
      return { width: limits.max, rail: false };
    default:
      return null;
  }
}

/** A stored width read back: a whole number of pixels, or nothing (unset, or anything else saved there). */
export function parseWidth(value: string | null): number | null {
  if (!value || !/^\d{2,4}$/.test(value)) return null;
  return Number(value);
}

const keyOf = (shape: SidebarShape) => `${STORAGE_KEYS.sidebarWidth}.${shape}`;
const EVENT = "agentes:sidebar-width";
// Login can evaluate the shell before the entry chunk has created storage. Read on the first
// width request only. An explicitly reset width (null) stays distinct from a cache miss.
const chosen: Partial<Record<SidebarShape, number | null>> = {};

/** Keeps a width the person chose, or forgets it (`null`, a double click on the edge: the default again). */
export function setChosenWidth(shape: SidebarShape, width: number | null) {
  chosen[shape] = width;
  if (width === null) storage.remove(keyOf(shape));
  else storage.set(keyOf(shape), String(Math.round(width)));
  window.dispatchEvent(new Event(EVENT));
}

/** Start a fresh page in the same process. Each shape reads its setting on first use. */
export function loadSidebarWidths() {
  delete chosen.lab;
  delete chosen.classic;
}

const subscribe = (cb: () => void) => {
  window.addEventListener(EVENT, cb);
  window.addEventListener("resize", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("resize", cb);
  };
};

/** The shape's width now: the chosen one (or the default) inside this window's limits. */
export function currentWidth(shape: SidebarShape): number {
  const limits = widthLimits(shape, window.innerWidth);
  if (chosen[shape] === undefined) chosen[shape] = parseWidth(storage.get(keyOf(shape)));
  return clampWidth(chosen[shape] ?? limits.def, limits);
}

export function useSidebarWidth(shape: SidebarShape): number {
  return useSyncExternalStore(
    subscribe,
    () => currentWidth(shape),
    () => SHAPES[shape].def,
  );
}
