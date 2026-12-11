/**
 * index.html's boot screen (the app's frame, empty) stays over the app until the app draws something of its own, then
 * fades into it. It sits beside `#root`, not in it: there React's first render would replace it with whatever comes
 * first, often nothing yet (a page still loading its code) or the workspace's own opening (`BootSplash`), a blank frame
 * and then a jump.
 */

/** How long the hand-over takes: the kit's base duration (packages/ui tokens.css, `--dur-base`). */
export const COVER_FADE_MS = 200;

/** What the app shows that is not yet its own: the workspace's opening, still waiting on the session. */
const NOT_YET = ".sky-boot";

interface CoverEnv {
  /** Runs on the next frame (`requestAnimationFrame`). */
  frame: (run: () => void) => void;
  /** Runs after `ms` (`setTimeout`). */
  later: (run: () => void, ms: number) => void;
  /** The person asked for less motion. */
  still: () => boolean;
}

const browserEnv = (): CoverEnv => ({
  frame: (run) => requestAnimationFrame(() => run()),
  later: (run, ms) => void setTimeout(run, ms),
  still: () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches,
});

/** Whether the app has drawn something of its own in `root`. */
export const appDrawn = (root: Element) => root.childElementCount > 0 && !root.querySelector(NOT_YET);

const coverRemovedListeners = new Set<() => void>();

function notifyCoverRemoved() {
  if (coverRemovedListeners.size === 0) return;
  const listeners = [...coverRemovedListeners];
  coverRemovedListeners.clear();
  for (const listener of listeners) listener();
}

/** Runs `cb` once the initial `body > .boot` cover has been lifted (or immediately when absent). */
export function onBootCoverRemoved(cb: () => void): () => void {
  if (typeof document === "undefined" || !document.querySelector("body > .boot")) {
    cb();
    return () => {};
  }
  coverRemovedListeners.add(cb);
  return () => {
    coverRemovedListeners.delete(cb);
  };
}

/**
 * Lifts the boot screen beside `root` once the app has drawn something of its own: after two frames, so that is on the
 * glass, a fade of `COVER_FADE_MS` from where the screen's own entrance is (one still invisible, a fast load, goes at
 * once). Returns what lifts it now.
 */
export function holdBootCover(root: HTMLElement, env: CoverEnv = browserEnv()): () => void {
  const cover = root.ownerDocument.querySelector<HTMLElement>("body > .boot");
  if (!cover) {
    notifyCoverRemoved();
    return () => {};
  }
  // The app has started: a file that fails to load from now on is its own to say (index.html's `failed`).
  cover.dataset.held = "";
  let lifted = false;
  const lift = () => {
    if (lifted) return;
    lifted = true;
    observer.disconnect();
    // A boot that failed (index.html's box) stays: it says what happened.
    if (cover.querySelector(".boot__box")) return;
    const shown = Number(getComputedStyle(cover).opacity || "0");
    if (shown < 0.05 || env.still()) {
      cover.remove();
      notifyCoverRemoved();
      return;
    }
    cover.style.pointerEvents = "none";
    cover.style.animation = "none";
    cover.style.opacity = String(shown);
    void cover.offsetWidth;
    cover.style.transition = `opacity ${COVER_FADE_MS}ms cubic-bezier(0.23, 1, 0.32, 1)`;
    cover.style.opacity = "0";
    env.later(() => {
      cover.remove();
      notifyCoverRemoved();
    }, COVER_FADE_MS + 40);
  };
  const check = () => {
    if (lifted || !appDrawn(root)) return;
    env.frame(() => env.frame(() => (appDrawn(root) ? lift() : undefined)));
  };
  const observer = new MutationObserver(check);
  observer.observe(root, { childList: true, subtree: true });
  return lift;
}
