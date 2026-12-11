/**
 * How many bots move at once (docs/adr/doug-0083-bot-alive.md): every face of the avatar kit on the page is alive,
 * and one counter shared by the whole page keeps the frames at 60. The kit's own numbers (a Chromium, 36 px faces): 30
 * alive in glass hold 60 fps, 100 fall to 14; 100 alive flat (`chapado`) hold 60. So the faces in view take glass up to
 * `GLASS_ALIVE`, the next ones the flat material, still alive, up to `ALIVE_MAX`, and only the rest stand still.
 *
 * Uses the shared ranking controller in `motion/bot-budget.ts` (shared with the phone app), driven here by a single
 * `IntersectionObserver`.
 */
import { type BotBudgetHandle, type BotTier, createBotBudget } from "../brand/bot-budget";

export type { BotTier };

export const GLASS_ALIVE = 24;
export const ALIVE_MAX = 96;
export const MAC_GLASS_ALIVE = 4;
export const MAC_ALIVE_MAX = 12;

const budget = createBotBudget(() => {
  const desktop = typeof document !== "undefined" && Boolean(document.documentElement.dataset.desktop);
  return {
    glassLimit: desktop ? MAC_GLASS_ALIVE : GLASS_ALIVE,
    aliveLimit: desktop ? MAC_ALIVE_MAX : ALIVE_MAX,
  };
});

/**
 * A face at rest that stays out of view this long gives its living drawing back (its WebGL body and its frames): the
 * budget keeps its tier, so it comes back as it was when it shows again, but a long list scrolled past no longer holds
 * a live body per face it passed. A face at work keeps its body. Long enough that a face scrolled past and back keeps it.
 */
export const RELEASE_OFFSCREEN_MS = 8000;
/** The priority from which a face is at work (`botBudgetPriority`, Avatar's `prioridade`): never released. */
const WORKING_PRIORITY = 4;

interface Face {
  handle: BotBudgetHandle;
  priority: number;
  onTier: (tier: BotTier) => void;
  visible: boolean;
  /** Out of view past `RELEASE_OFFSCREEN_MS`: told `parado` while the budget keeps its tier. */
  released: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

const faces = new Map<Element, Face>();
let observer: IntersectionObserver | null | undefined;

function holdRelease(face: Face): void {
  if (face.timer !== null) clearTimeout(face.timer);
  face.timer = null;
}

function releaseLater(face: Face): void {
  if (face.visible || face.released || face.timer !== null) return;
  if (face.priority >= WORKING_PRIORITY || face.handle.tier === "parado") return;
  face.timer = setTimeout(() => {
    face.timer = null;
    if (face.visible || face.priority >= WORKING_PRIORITY || face.handle.tier === "parado") return;
    face.released = true;
    face.onTier("parado");
  }, RELEASE_OFFSCREEN_MS);
}

function seen(face: Face, visible: boolean): void {
  face.visible = visible;
  if (visible) {
    holdRelease(face);
    if (face.released) {
      face.released = false;
      // Back as the budget left it, before the budget ranks it again with the faces in view.
      face.onTier(face.handle.tier);
    }
    face.handle.setVisible(true);
    return;
  }
  face.handle.setVisible(false);
  releaseLater(face);
}

function shared(): IntersectionObserver | null {
  if (observer !== undefined) return observer;
  observer =
    typeof IntersectionObserver === "undefined"
      ? null
      : new IntersectionObserver(
          (list) => {
            for (const e of list) seeBotFace(e.target, e.isIntersecting);
          },
          // The kit's own margin (`MARGEM_VISTA`): a face scrolled in is already moving when it shows.
          { rootMargin: "100px" },
        );
  return observer;
}

/**
 * Forgets every face and the shared observer, so a test can install its own `IntersectionObserver` first (the next
 * face makes the observer again).
 */
export function resetBotBudget(): void {
  for (const face of faces.values()) holdRelease(face);
  faces.clear();
  observer?.disconnect();
  observer = undefined;
  budget.reset();
}

/** What the observer says when a face comes into view or leaves it. Exported for the tests. */
export function seeBotFace(el: Element, visible: boolean): void {
  const face = faces.get(el);
  if (face) seen(face, visible);
}

/** Ranks the faces in view and tells each one whose tier changed. Exported for the tests. */
export function assign(): void {
  budget.assign();
}

/**
 * Counts `el` in the page's budget until the returned `stop`; `onTier` hears its tier whenever it changes. With no
 * IntersectionObserver (a test, an old engine) every face is alive in glass: the kit then decides alone.
 */
export function joinBotBudget(
  el: Element,
  priority: number,
  onTier: (tier: BotTier) => void,
): { tier: BotTier; setPriority: (p: number) => void; stop: () => void } {
  const io = shared();
  if (!io) return { tier: "vidro", setPriority: () => {}, stop: () => {} };
  const face: Face = {
    handle: undefined as unknown as BotBudgetHandle,
    priority,
    onTier,
    visible: false,
    released: false,
    timer: null,
  };
  // A released face hears nothing until it shows again: the budget never ranks a face out of view anyway.
  face.handle = budget.join(el, {
    priority,
    visible: false,
    onTier: (tier) => {
      if (!face.released) onTier(tier);
    },
  });
  faces.set(el, face);
  io.observe(el);
  return {
    get tier() {
      return face.released ? "parado" : face.handle.tier;
    },
    setPriority(p) {
      face.priority = p;
      face.handle.setPriority(p);
      // At work: it keeps its body (one released already gets it back as it shows). At rest out of view: it may go.
      if (p >= WORKING_PRIORITY) holdRelease(face);
      else releaseLater(face);
    },
    stop() {
      holdRelease(face);
      io.unobserve(el);
      faces.delete(el);
      face.handle.stop();
    },
  };
}

/** What the budget holds now: for the measurements and the tests. */
export function botBudgetCounts(): Record<BotTier, number> & { offscreen: number } {
  return budget.counts();
}
