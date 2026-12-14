/**
 * Tracks whether anyone is actively looking at the app so idle visual loops and polling can pause without stopping
 * live background data (ADR 0228):
 * - `hidden`: page or desktop window is hidden from view;
 * - `away`: another window holds focus and the pointer is outside this one;
 * - `idle`: visible, but no key, click, touch, wheel, or pointer movement arrived for `IDLE_MS`;
 * - `present`: someone is actively looking here.
 *
 * Syncs the current state onto `<html data-sight>` (omitted while `present`) so stylesheets can pause animations too.
 */
export type Sight = "present" | "idle" | "away" | "hidden";

/** Duration without user input before switching to `idle`. */
export const IDLE_MS = 2 * 60_000;

/** Event dispatched when Electron hides/shows or minimizes/restores its window. */
export const WINDOW_VISIBILITY_EVENT = "agentes:window-visibility";

let current: Sight = "present";
let lastInput = Date.now();

/** Timestamp (ms) of the last user keyboard, pointer, wheel, or touch input observed by `watchSight`. */
export const lastInputAt = () => lastInput;

const listeners = new Set<(sight: Sight) => void>();

/** Returns the current global sight state. */
export const sight = (): Sight => current;

/** Subscribes `cb` to sight state changes; returns the unsubscribe callback. */
export function onSight(cb: (sight: Sight) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function setSight(next: Sight) {
  if (next === current) return;
  current = next;
  const root = typeof document === "undefined" ? null : document.documentElement;
  if (root) {
    if (next === "present") delete root.dataset.sight;
    else root.dataset.sight = next;
  }
  for (const cb of [...listeners]) cb(next);
}

/**
 * Watches visibility, window focus, pointer presence, and user input to update `sight()` and `<html data-sight>`.
 * Keeping the pointer over an unfocused window still counts as looking (e.g. a second monitor). Returns cleanup.
 */
export function watchSight(idleMs = IDLE_MS): () => void {
  let pointerIn = false;
  let last = Date.now();
  let idle = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isHidden = () => document.hidden || document.documentElement.hasAttribute("data-window-hidden");
  const update = () =>
    setSight(isHidden() ? "hidden" : !pointerIn && !document.hasFocus() ? "away" : idle ? "idle" : "present");
  const check = () => {
    const left = idleMs - (Date.now() - last);
    if (left > 0) timer = setTimeout(check, left);
    else {
      timer = undefined;
      idle = true;
      update();
    }
  };
  const active = () => {
    last = Date.now();
    lastInput = last;
    if (timer === undefined) timer = setTimeout(check, idleMs);
    if (!idle) return;
    idle = false;
    update();
  };
  const over = () => {
    if (pointerIn) return;
    pointerIn = true;
    update();
  };
  const out = (e: PointerEvent) => {
    if (e.relatedTarget !== null) return;
    pointerIn = false;
    update();
  };
  const inputs = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"];
  for (const name of inputs) window.addEventListener(name, active, { capture: true, passive: true });
  window.addEventListener("focus", update);
  window.addEventListener("blur", update);
  document.addEventListener("visibilitychange", update);
  window.addEventListener(WINDOW_VISIBILITY_EVENT, update);
  document.addEventListener("pointerover", over, { passive: true });
  document.addEventListener("pointerout", out, { passive: true });
  active();
  update();
  return () => {
    clearTimeout(timer);
    for (const name of inputs) window.removeEventListener(name, active, { capture: true });
    window.removeEventListener("focus", update);
    window.removeEventListener("blur", update);
    document.removeEventListener("visibilitychange", update);
    window.removeEventListener(WINDOW_VISIBILITY_EVENT, update);
    document.removeEventListener("pointerover", over);
    document.removeEventListener("pointerout", out);
    setSight("present");
  };
}
