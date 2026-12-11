import type { Expression } from "@talos/ui/agent/engine";
import type { DougFaceName } from "@talos/ui/motion/doug-face";
import { LOGO } from "../../features/launch/logic";

/**
 * The Doug's stage (docs/adr/doug-0060-animations.md, addendum 2026-11-28): his logo (the lime glass tile, the Doug
 * peeking from its corner) is the one thing the screens before the app share. A screen never draws its own top: it asks
 * the stage for a shape (the logo in the middle of the screen, a header room it sits in, or out of the camera's way),
 * a face and maybe a caption, and the logo moves from wherever it was to there on one curve. Pure pieces here, no React
 * Native.
 */

/** How far a cover's room goes past the screen's bottom (none of it shows). */
export const STAGE_RADIUS = 40;
/** Every change of shape: one length, one curve. */
export const STAGE_MOVE_MS = 560;
/** The curve of a change of shape (ease in and out: it starts and lands softly). */
export const STAGE_EASE_IN_OUT = [0.77, 0, 0.175, 1] as const;
/** The curve of what comes in (the captions, the veil). */
export const STAGE_EASE_OUT = [0.23, 1, 0.32, 1] as const;
/** The logo at its largest: the launch's tile, so the launch hands over to it in place. */
export const LOGO_SIDE = LOGO;
/** Its largest on a screen that asks for him big (the first question on a new phone): drawn at this side. */
export const LOGO_BIG = Math.round(LOGO * 1.7);
/** Its smallest, with the keyboard up. */
export const LOGO_MIN = 52;
/** A header room is no taller than this share of the screen: the answer keeps its room. */
export const HEADER_MAX_SHARE = 0.4;
/** A header room for him big may take this share of the screen. */
export const HEADER_BIG_SHARE = 0.5;
/** How far the logo goes up over a cover's title (a share of the screen's height). */
export const TITLE_RAISE = 0.08;
/** Its smallest header: the status bar and this much under it (a form with the keyboard up). */
export const HEADER_MIN = 116;

/** The logo's side as a share of the room it sits in. */
const LOGO_SHARE = 0.42;
const FADE_SPAN = 80;

/** The logo in the middle of the screen; in a header room down to `bottom`; out of the camera's way (up and gone). */
export type StageShape = { kind: "cover" } | { kind: "header"; bottom: number; big?: boolean } | { kind: "clear" };

/** The faces the stage makes, a little more than the logo's own: `frame` opens his eyes over the camera. */
export type StageMood = DougFaceName | "frame" | "down";

export interface StageCaption {
  /** A cover's title, under the logo. Without one the text is a status line at the bottom. */
  title?: string;
  text: string;
}

export interface StageRequest {
  shape: StageShape;
  mood: StageMood;
  caption?: StageCaption;
}

/** Who wins when several screens ask at once: the launch over a loader over a screen, the latest among equals. */
export const STAGE_PRIORITY = { screen: 1, loader: 2, splash: 3 } as const;

/** Where the bottom of the logo's room goes for a shape (out of the camera's way: no room, so up and gone). */
export function stageEdge(shape: StageShape | null, height: number): number {
  if (!shape || shape.kind === "clear") return 0;
  if (shape.kind === "header") return shape.bottom;
  return height + STAGE_RADIUS;
}

/**
 * A header room's bottom: the room the answer leaves (the answer at the screen's bottom), never taller than
 * `HEADER_MAX_SHARE` of the screen, never shorter than the status bar and `HEADER_MIN`.
 */
export function headerBottom({
  viewport,
  content,
  top,
  min = HEADER_MIN,
  maxShare = HEADER_MAX_SHARE,
}: {
  viewport: number;
  content: number;
  top: number;
  min?: number;
  /** The share of the screen the room may take (more on a screen that shows him big). */
  maxShare?: number;
}): number {
  const least = top + min;
  const most = Math.max(least, Math.round(viewport * maxShare));
  return Math.round(Math.min(most, Math.max(least, viewport - content)));
}

/**
 * The logo for a room down to `edge`: centered in what shows of it (a little low under the status bar), its side a
 * share of the room from the launch's tile (or `max`, up to `LOGO_BIG`) down to `LOGO_MIN`, faded out while the room
 * is only the status bar. `scale` is against `LOGO_SIDE`.
 */
export function logoFrame(edge: number, height: number, top: number, max?: number) {
  "worklet";
  // The default is read inside the body: a module constant in a default parameter is undefined on the UI thread.
  const ceiling = max ?? LOGO_SIDE;
  const visible = Math.min(Math.max(edge, 0), height);
  const room = Math.max(visible - top, 0);
  const side = Math.min(Math.max(room * LOGO_SHARE, LOGO_MIN), ceiling);
  return {
    opacity: Math.min(room / FADE_SPAN, 1),
    // Big, he sits lower in his room, over the name under him.
    center: Math.max(
      visible / 2,
      top + room * (0.45 + 0.17 * Math.max(0, (ceiling - LOGO_SIDE) / (LOGO_BIG - LOGO_SIDE))),
    ),
    scale: side / LOGO_SIDE,
  };
}

/** The screens' agent faces (`AuthScaffold`'s `expression` and `agentMode`) as the stage's. */
export function stageMood(expression: Expression | undefined, mode: string | undefined): StageMood {
  if (expression === "closed") return "sleeping";
  if (expression === "happy" || expression === "heart" || expression === "star") return "happy";
  if (expression === "wink") return "wink";
  if (expression === "cross" || expression === "dizzy" || expression === "angry" || expression === "surprised")
    return "surprised";
  if (mode === "run" || mode === "think") return "thinking";
  if (mode === "sleep" || mode === "rest") return "sleeping";
  return "idle";
}

/** The logo's own face for a stage mood (`frame` and `down` are his resting eyes, opened wide or looking down). */
export function moodFace(mood: StageMood): DougFaceName {
  return mood === "frame" || mood === "down" ? "idle" : mood;
}

function sameShape(a: StageShape, b: StageShape): boolean {
  return (
    a.kind === b.kind &&
    (a.kind !== "header" || b.kind !== "header" || (a.bottom === b.bottom && Boolean(a.big) === Boolean(b.big)))
  );
}

export function sameRequest(a: StageRequest, b: StageRequest): boolean {
  return (
    sameShape(a.shape, b.shape) &&
    a.mood === b.mood &&
    a.caption?.title === b.caption?.title &&
    a.caption?.text === b.caption?.text &&
    Boolean(a.caption) === Boolean(b.caption)
  );
}

export interface ActiveStageRequest {
  id: string;
  request: StageRequest;
}

export interface StageStore {
  set: (id: string, priority: number, request: StageRequest) => void;
  remove: (id: string) => void;
  subscribe: (listener: () => void) => () => void;
  active: () => ActiveStageRequest | null;
}

/** A moment with nobody asking (one screen leaving as the next arrives) keeps the last shape instead of a flash. */
const LINGER_MS = 220;

/**
 * Who the stage listens to: the highest priority, the latest among equals (the screen pushed last). With nobody left
 * it keeps the last request for a moment, then lets go.
 */
export function createStageStore(): StageStore {
  const entries = new Map<string, { priority: number; order: number; value: ActiveStageRequest }>();
  const listeners = new Set<() => void>();
  let order = 0;
  let active: ActiveStageRequest | null = null;
  let linger: ReturnType<typeof setTimeout> | null = null;

  const publish = (next: ActiveStageRequest | null) => {
    if (next === active) return;
    active = next;
    for (const listener of listeners) listener();
  };
  const update = () => {
    let best: { priority: number; order: number; value: ActiveStageRequest } | null = null;
    for (const entry of entries.values()) {
      if (!best || entry.priority > best.priority || (entry.priority === best.priority && entry.order > best.order))
        best = entry;
    }
    if (best) {
      if (linger) clearTimeout(linger);
      linger = null;
      publish(best.value);
      return;
    }
    if (!active || linger) return;
    linger = setTimeout(() => {
      linger = null;
      if (entries.size === 0) publish(null);
    }, LINGER_MS);
  };

  return {
    set(id, priority, request) {
      const current = entries.get(id);
      if (current && current.priority === priority && sameRequest(current.value.request, request)) return;
      entries.set(id, { priority, order: current?.order ?? ++order, value: { id, request } });
      update();
    },
    remove(id) {
      if (entries.delete(id)) update();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    active: () => active,
  };
}
