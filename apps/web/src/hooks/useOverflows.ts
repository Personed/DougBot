import { type RefObject, useLayoutEffect, useRef, useState } from "react";

interface OverflowListener {
  box: HTMLElement;
  measure: (blockSize?: number) => boolean | null;
  apply: (next: boolean) => void;
}

const callbacks = new WeakMap<Element, Set<OverflowListener>>();
let pending = new Map<OverflowListener, number | undefined>();
let frame = 0;

function flushOverflows() {
  frame = 0;
  const work = pending;
  pending = new Map();
  // Read layout across all pending elements before flushing React state writes to avoid read-after-write thrash.
  const updates: [OverflowListener, boolean][] = [];
  for (const [item, blockSize] of work) {
    const next = item.measure(blockSize);
    if (next !== null) updates.push([item, next]);
  }
  for (const [item, next] of updates) item.apply(next);
}

let sharedObserver: ResizeObserver | null = null;
let sharedObserverCtor: typeof ResizeObserver | null = null;
function isNativeResizeObserver(): boolean {
  return (
    typeof ResizeObserver === "function" && Function.prototype.toString.call(ResizeObserver).includes("[native code]")
  );
}
function getSharedObserver(): ResizeObserver | null {
  if (typeof ResizeObserver === "undefined") return null;
  if (!sharedObserver || sharedObserverCtor !== ResizeObserver) {
    sharedObserverCtor = ResizeObserver;
    sharedObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const blockSize = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
        const set = callbacks.get(entry.target);
        if (!set) continue;
        for (const item of set) {
          const prev = pending.get(item);
          pending.set(item, entry.target === item.box ? blockSize : prev);
        }
      }
      if (!frame && pending.size > 0) {
        frame = requestAnimationFrame(flushOverflows);
      }
    });
  }
  return sharedObserver;
}

/**
 * A box with a `max-height` holds more than it shows, at this width: measured when it lays out and again whenever its
 * content changes size (fonts, pictures, the page's width). While `active` is off (the box shows whole) it keeps its
 * last answer. With `over`, the answer is whether its content is taller than that instead: for a box whose
 * `max-height` depends on the answer, which would otherwise stay cut after its content shrank back under the limit.
 */
export function useOverflows(box: RefObject<HTMLElement | null>, active = true, over?: number): boolean {
  const [cut, setCut] = useState(false);
  const cutRef = useRef(false);
  cutRef.current = cut;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !active) return;
    const listener: OverflowListener = {
      box: el,
      measure: (blockSize?: number) => {
        if (!el.isConnected) return null;
        if (blockSize === 0) return null;
        if (blockSize === undefined && el.checkVisibility?.({ contentVisibilityAuto: true }) === false) return null;
        if (over !== undefined && !cutRef.current && blockSize !== undefined && blockSize > 0 && blockSize < over - 4) {
          return null;
        }
        const next = el.scrollHeight > (over ?? el.clientHeight) + 1;
        return next === cutRef.current ? null : next;
      },
      apply: (next: boolean) => {
        cutRef.current = next;
        setCut((prev) => (prev === next ? prev : next));
      },
    };
    const ro = getSharedObserver();
    // Native ResizeObserver emits an initial observation right after Chromium's layout pass with borderBoxSize
    // already computed (zero forced layout and zero synchronous re-render on channel switch or streaming mount).
    // Only fall back to synchronous measurement when ResizeObserver is absent or replaced by a non-native stub
    // (e.g., happy-dom's NoopResizeObserver) that never emits initial layout callbacks.
    if (!ro || !isNativeResizeObserver()) {
      const initial = listener.measure();
      if (initial !== null) listener.apply(initial);
    }
    if (!ro) return;
    const watched: Element[] = [el];
    if (el.firstElementChild) watched.push(el.firstElementChild);
    for (const target of watched) {
      let set = callbacks.get(target);
      if (!set) {
        set = new Set();
        callbacks.set(target, set);
      }
      if (set.size === 0) ro.observe(target);
      set.add(listener);
    }
    return () => {
      pending.delete(listener);
      for (const target of watched) {
        const set = callbacks.get(target);
        if (!set) continue;
        set.delete(listener);
        if (set.size === 0) {
          callbacks.delete(target);
          ro.unobserve(target);
        }
      }
    };
  }, [box, active, over]);
  return cut;
}
