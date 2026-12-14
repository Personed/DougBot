import { useEffect, useState } from "react";
import { onBootCoverRemoved } from "./boot-cover";

/**
 * Work that waits for the first screen (the socket, the rest of the stylesheet, the banners, the voice rooms…) runs at
 * the first quiet moment once the boot cover has lifted, never seconds later: a fixed wait of five seconds left the
 * screen unstyled and the live events away just when the person started using it, and moved the stylesheet's whole
 * recalculation onto their first click.
 *
 * `AFTER_BOOT_IDLE_MS` is the longest it waits for that quiet moment; `AFTER_BOOT_LATEST_MS` covers a cover that never
 * says it lifted (a page without one is told at once).
 */
export const AFTER_BOOT_IDLE_MS = 600;
export const AFTER_BOOT_LATEST_MS = 3_000;

type Idle = {
  requestIdleCallback?: (run: () => void, options: { timeout: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

/** Once the first screen is up, every later mount is ready at once: a conversation opened later waits for nothing. */
let booted = false;

const inTest = () => Boolean((globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT);

/** Runs `run` at the next quiet moment (at the latest after `timeoutMs`). Returns its cancel. */
export function whenQuiet(run: () => void, timeoutMs = AFTER_BOOT_IDLE_MS): () => void {
  const idle = globalThis as unknown as Idle;
  if (typeof idle.requestIdleCallback === "function") {
    const handle = idle.requestIdleCallback(run, { timeout: timeoutMs });
    return () => idle.cancelIdleCallback?.(handle);
  }
  const timer = setTimeout(run, 0);
  return () => clearTimeout(timer);
}

/** Runs `run` once, at the first quiet moment after the boot cover lifted. Returns its cancel. */
export function afterBoot(run: () => void, timeoutMs = AFTER_BOOT_IDLE_MS): () => void {
  let done = false;
  let stopQuiet: (() => void) | null = null;
  const fire = () => {
    if (done) return;
    done = true;
    booted = true;
    cancel();
    run();
  };
  const quiet = () => {
    if (done || stopQuiet) return;
    stopQuiet = whenQuiet(fire, timeoutMs);
  };
  const latest = setTimeout(quiet, AFTER_BOOT_LATEST_MS);
  const off = onBootCoverRemoved(quiet);
  function cancel() {
    clearTimeout(latest);
    off();
    stopQuiet?.();
    stopQuiet = null;
  }
  return () => {
    done = true;
    cancel();
  };
}

/** Whether the first screen is up (see `afterBoot`): true at once in tests and for anything mounted after it. */
export function useAfterBoot(timeoutMs = AFTER_BOOT_IDLE_MS): boolean {
  const [ready, setReady] = useState(() => booted || inTest());
  useEffect(() => {
    if (ready) return;
    return afterBoot(() => setReady(true), timeoutMs);
  }, [ready, timeoutMs]);
  return ready;
}

/**
 * True from the first quiet moment after `when` turns true, and for good (a second, cheaper part of a screen that
 * waits for its first part to be drawn). True at once in tests.
 */
export function useQuietAfter(when: boolean, timeoutMs = AFTER_BOOT_IDLE_MS): boolean {
  const [ready, setReady] = useState(inTest);
  useEffect(() => {
    if (ready || !when) return;
    return whenQuiet(() => setReady(true), timeoutMs);
  }, [ready, when, timeoutMs]);
  return ready;
}
