import { type RefObject, useEffect, useRef } from "react";

/**
 * A connected app's view runs as soon as it shows, and a browser lets any frame take the focus on its own: the words a
 * person is typing would land in a third party's page. A frame that takes the focus from a field with no press inside
 * it (and no Tab of ours) gives it back at once, and one that does it again is stopped: nothing we set on a frame keeps
 * its own page from calling `focus()`, so only taking the page down ends it.
 */

/** How long after taking the focus a frame has for the press behind it to be told. */
const PRESS_WAIT_MS = 100;
/** A Tab of ours this recent walked into the frame. */
const TAB_MS = 500;
/** Focus taken this many times with no press: the page is stopped. */
const GRABS = 2;

const isField = (el: Element | null): el is HTMLElement =>
  el instanceof Element &&
  el.matches(
    'textarea, input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="range"]), [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]',
  );

export function useFocusGuard(
  frame: RefObject<HTMLIFrameElement | null>,
  /** The frame's address: a new frame is guarded anew. */
  url: string | null,
  /** When a press inside the page was last told. */
  pressedAt: () => number,
  /** The person is using the page. */
  onUsed: () => void,
  /** The page kept taking the focus: it is to be taken down. */
  onGrabbing: () => void,
) {
  const callbacks = useRef({ pressedAt, onUsed, onGrabbing });
  callbacks.current = { pressedAt, onUsed, onGrabbing };

  useEffect(() => {
    const el = frame.current;
    if (!el || !url) return;
    /** The field the focus is leaving at this very moment. */
    let left: { field: HTMLElement; at: number } | null = null;
    /** Since when a field of ours has had the focus. */
    let fieldSince = Date.now();
    let tabbed = Number.NEGATIVE_INFINITY;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    let grabs = 0;
    const used = () => {
      grabs = 0;
      callbacks.current.onUsed();
    };

    const onFocusIn = (e: FocusEvent) => {
      if (isField(e.target as Element)) fieldSince = Date.now();
    };
    const onFocusOut = (e: FocusEvent) => {
      const target = e.target as Element;
      left = isField(target) ? { field: target, at: Date.now() } : null;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab") tabbed = Date.now();
    };
    const onBlur = () => {
      if (document.activeElement !== el) return;
      const now = Date.now();
      const from = left && now - left.at < TAB_MS ? left.field : null;
      const since = fieldSince;
      if (!from || now - tabbed < TAB_MS) {
        used();
        return;
      }
      clearTimeout(waiting);
      waiting = setTimeout(() => {
        if (callbacks.current.pressedAt() >= since) {
          used();
          return;
        }
        if (document.activeElement !== el) return;
        el.blur();
        if (from.isConnected) from.focus({ preventScroll: true });
        if (++grabs >= GRABS) callbacks.current.onGrabbing();
      }, PRESS_WAIT_MS);
    };

    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    return () => {
      clearTimeout(waiting);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [frame, url]);
}
