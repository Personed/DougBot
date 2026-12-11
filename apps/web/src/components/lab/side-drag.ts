/*
 * The pinned faces, moved by hand (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-08, "the pinned faces, moved by
 * hand"): in the lab's sidebar a pinned face is dragged along its strip to another place, down onto the list to take
 * it off the pinned, and a conversation's row up onto the strip to pin it at the place it is let go.
 *
 * No library, as the house's other drags (`queue-drag.ts`): pointer events on the list's scroller, the document
 * listening while a press lasts. Mouse and pen only: a finger held on a face opens its menu, which has the same moves,
 * and so has the keyboard's menu key. It is the real face that follows the pointer, never a copy of it: an agent's is
 * a living canvas no clone would draw.
 *
 * Framework-free: it reads `[data-pin-key]` on the strip's items and `[data-row-key]` on the list's, and says what was
 * done through `SideDragOptions`. Whoever draws the strip calls `settle()` once it shows the change, so what the hand
 * arranged gives way to the real order in one frame, with nothing jumping. What it shows on the way is CSS's
 * (lab.css, "The pinned faces, moved by hand"): `data-drag`, `data-lines` and `data-slot` on the strip, `data-lifted`,
 * `data-leaving` and `data-going` on what is held, `lab-side-dragging` on the body.
 */

/** How far a press moves before it is a drag (the house's `MOUSE_SLOP`). */
const SLOP = 5;
/** How long a face takes to land, or to go back where it was: the kit's `--dur-base`, as lab.css glides the others. */
export const LAND_MS = 200;
/** How long a face takes to come off its place under the pointer: the kit's `--dur-fast`. */
const LIFT_MS = 120;
/** A held face stands a little larger than the others. */
const LIFT_SCALE = 1.08;
/** A face taken off the pinned shrinks as it fades. */
const LEAVE_SCALE = 0.9;
/** Near the scroller's top the list scrolls up under a held face, this much a frame. */
const EDGE = 48;
const SCROLL_STEP = 12;
/** What is waited for the strip to show a change before the hand's arrangement is dropped anyway. */
const SETTLE_MS = 400;
/** The label's height (`.lab-rail-label`), whose `--tip-y` is its middle. */
const LABEL_H = 32;

export interface SideDragOptions {
  /** Whether a conversation not pinned yet has room among the pinned of its kind. */
  hasRoom(key: string): boolean;
  /** What letting go would do, in the person's words, under the held face. */
  label(what: "pin" | "unpin" | "full", key: string): string;
  /** A pinned face let go at another place of the strip (`to`: its place among the faces shown, once it is there). */
  onMove(key: string, to: number): void;
  /** A conversation's row let go on the strip, at `to` among the faces shown. */
  onPin(key: string, to: number): void;
  /** A pinned face let go on the list. */
  onUnpin(key: string): void;
  /** How far under the face its label stands, and how far inside the window (the kit's `TIP_GAP`, `EDGE_ROOM`). */
  tipGap?: number;
  edgeRoom?: number;
}

export interface SideDrag {
  /** The strip shows what was let go (or changed under a held face): the hand's arrangement gives way to it. */
  settle(): void;
  detach(): void;
}

/** The strip as a grid of places: faces to a line, and how far one place is from the next, across and down. */
export interface StripGrid {
  cols: number;
  stepX: number;
  stepY: number;
  /** A face's side. */
  face: number;
}

/** Where place `index` starts, from the first place's corner. */
export const slotAt = (grid: StripGrid, index: number) => ({
  x: (index % grid.cols) * grid.stepX,
  y: Math.floor(index / grid.cols) * grid.stepY,
});

/** How many lines `count` faces take. */
export const linesFor = (count: number, cols: number) => Math.ceil(count / Math.max(1, cols));

/** The place, of `count`, whose middle is nearest a point (`x`, `y` from the first place's corner). */
export function nearestSlot(grid: StripGrid, count: number, x: number, y: number): number {
  let best = 0;
  let nearest = Number.POSITIVE_INFINITY;
  for (let i = 0; i < count; i++) {
    const at = slotAt(grid, i);
    const far = Math.hypot(at.x + grid.face / 2 - x, at.y + grid.face / 2 - y);
    if (far < nearest) {
      best = i;
      nearest = far;
    }
  }
  return best;
}

/**
 * Where each of the strip's `count` faces shows while one is held: the one at `from` is off its place (-1: none of
 * them, a row is coming in) and a place is kept open at `hole` (-1: none, the others close up). The held one's own
 * entry is `hole`, where it would land.
 */
export function previewSlots(count: number, from: number, hole: number): number[] {
  const out: number[] = [];
  let rank = 0;
  for (let i = 0; i < count; i++) {
    if (i === from) {
      out.push(hole);
      continue;
    }
    out.push(hole >= 0 && rank >= hole ? rank + 1 : rank);
    rank++;
  }
  return out;
}

/** The strip's grid with what surrounds it: the room before its first place, and over and under its lines. */
export interface StripBox extends StripGrid {
  padLeft: number;
  padTop: number;
  padFoot: number;
  rowGap: number;
}

const px = (value: string | null | undefined, fallback: number) => {
  const n = Number.parseFloat(value ?? "");
  return Number.isFinite(n) ? n : fallback;
};

/**
 * The strip's places, read from its own style (lab.css `.lab-side__pins`): as many faces to a line as fit, the first
 * on the strip's edge and the last on the other, so the places are the same however many faces stand on them. The
 * room over and under the lines is read from `--side-pins-top` and `--side-pins-foot`, which hold while the strip is
 * shut. The numbers after each read are the stylesheet's own, for a page with none.
 */
export function readStrip(strip: HTMLElement): StripBox {
  const style = getComputedStyle(strip);
  const face = px(style.getPropertyValue("--side-face"), 44);
  const colGap = px(style.columnGap, 6);
  const rowGap = px(style.rowGap, 12);
  const padLeft = px(style.paddingLeft, 12);
  const padRight = px(style.paddingRight, 12);
  const inner = Math.max(face, strip.getBoundingClientRect().width - padLeft - padRight);
  const cols = Math.max(1, Math.floor((inner + colGap) / (face + colGap)));
  return {
    face,
    cols,
    stepX: cols > 1 ? (inner - face) / (cols - 1) : 0,
    stepY: face + rowGap,
    padLeft,
    padTop: px(style.getPropertyValue("--side-pins-top"), 8),
    padFoot: px(style.getPropertyValue("--side-pins-foot"), 4),
    rowGap,
  };
}

type Zone = "strip" | "list" | "away";

interface Press {
  kind: "pin" | "row";
  key: string;
  item: HTMLElement;
  id: number;
  x: number;
  y: number;
}

interface Drag {
  /** What is held: a pinned face of the strip, or a row of the list. */
  kind: "pin" | "row";
  key: string;
  strip: HTMLElement;
  box: StripBox;
  /** The strip's faces as the drag found them, and their keys. */
  items: HTMLElement[];
  keys: string[];
  /** The held face's place among them; -1 for a row. */
  from: number;
  /** The item that is held (the strip's or the list's), and what of it follows the pointer. */
  item: HTMLElement;
  held: HTMLElement;
  restLines: number;
  restHeight: number;
  /** A row: whether its kind has room among the pinned. */
  room: boolean;
  /** From the pointer to the held face's corner, as it was pressed. */
  grabX: number;
  grabY: number;
  /** The held face's own move and size now. */
  tx: number;
  ty: number;
  scale: number;
  liftedAt: number;
  /** What letting go would do now. */
  zone: Zone;
  hole: number;
  label: HTMLElement | null;
  labelWidth: number;
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
/** The kit's `--out`, near enough: fast off, slow in. */
const ease = (t: number) => 1 - (1 - t) ** 3;
/** The kit's `--out` itself, where the browser does the gliding. */
const OUT = "cubic-bezier(0.23, 1, 0.32, 1)";
/** What a row takes of its list: its own height and the gap to the next row. */
const rowRoom = (row: HTMLElement) => {
  const list = row.parentElement;
  return row.getBoundingClientRect().height + (list ? px(getComputedStyle(list).rowGap, 0) : 0);
};

/**
 * Listens on the list's scroller for a press on a pinned face or on a row, and moves it. `options` is asked whenever
 * something is needed, so whoever attaches may keep it up to date.
 */
export function attachSideDrag(scroller: HTMLElement, options: () => SideDragOptions): SideDrag {
  const doc = scroller.ownerDocument;
  const win = doc.defaultView ?? window;
  const still = () => win.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  const now = () => win.performance.now();
  let press: Press | null = null;
  let drag: Drag | null = null;
  /** `drag`: under the pointer. `landing`: let go, on its way. `pending`: said, waiting for the strip to show it. */
  let phase: "idle" | "drag" | "landing" | "pending" = "idle";
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pointer = { x: 0, y: 0 };

  const middle = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  /** The first place's corner on the screen, as the strip stands open. */
  const origin = (d: Drag) => {
    const r = d.strip.getBoundingClientRect();
    return { x: r.left + d.box.padLeft, y: r.top + d.box.padTop };
  };
  /** The middle of place `index` on the screen. */
  const slotMiddle = (d: Drag, index: number) => {
    const o = origin(d);
    const at = slotAt(d.box, index);
    return { x: o.x + at.x + d.box.face / 2, y: o.y + at.y + d.box.face / 2 };
  };

  /**
   * The held face with its middle at a point of the screen. From where it is now, never from where it was put: the
   * list scrolls and the strip opens under it, and its own place moves with them.
   */
  const placeAt = (d: Drag, x: number, y: number, scale: number) => {
    const at = middle(d.held);
    d.tx += x - at.x;
    d.ty += y - at.y;
    d.scale = scale;
    d.held.style.transform = `translate3d(${d.tx.toFixed(2)}px, ${d.ty.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
  };

  const stripHeight = (d: Drag, lines: number) => {
    if (lines <= 0) return 0;
    if (d.restLines > 0) return d.restHeight + (lines - d.restLines) * d.box.stepY;
    return d.box.padTop + d.box.padFoot + lines * d.box.stepY - d.box.rowGap;
  };

  const say = (d: Drag, what: "pin" | "unpin" | "full" | null) => {
    if (!what) {
      d.label?.removeAttribute("data-shown");
      return;
    }
    if (!d.label) {
      const el = doc.createElement("span");
      el.className = "lab-rail-label";
      el.dataset.side = "below";
      el.setAttribute("aria-hidden", "true");
      doc.body.appendChild(el);
      d.label = el;
    }
    d.label.textContent = options().label(what, d.key);
    // Its width is read with its words in it, which also lays it out hidden: it then comes down from the face.
    d.labelWidth = d.label.offsetWidth;
    d.label.setAttribute("data-shown", "");
  };

  /** The label under the held face, or over it where the window ends too soon. */
  const followWith = (d: Drag, x: number, y: number) => {
    if (!d.label) return;
    const { tipGap = 6, edgeRoom = 12 } = options();
    const half = d.box.face / 2;
    const under = y + half + tipGap + LABEL_H / 2;
    const fits = under + LABEL_H / 2 <= win.innerHeight - edgeRoom;
    d.label.style.setProperty("--tip-y", `${Math.round(fits ? under : y - half - tipGap - LABEL_H / 2)}px`);
    const left = clamp(x - d.labelWidth / 2, edgeRoom, win.innerWidth - edgeRoom - d.labelWidth);
    d.label.style.left = `${Math.round(left)}px`;
  };

  /** What letting go here would do, shown: the others open the place or close up, the strip takes the lines it needs. */
  const show = (d: Drag, zone: Zone, hole: number) => {
    d.zone = zone;
    d.hole = hole;
    const count = d.items.length;
    const slots = previewSlots(count, d.from, hole);
    d.items.forEach((el, i) => {
      if (i === d.from) return;
      const at = slotAt(d.box, slots[i] ?? i);
      const home = slotAt(d.box, i);
      const dx = at.x - home.x;
      const dy = at.y - home.y;
      el.style.transform = dx || dy ? `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)` : "";
    });
    const shown = d.kind === "pin" ? (zone === "list" ? count - 1 : count) : hole >= 0 ? count + 1 : count;
    const lines = linesFor(shown, d.box.cols);
    d.strip.dataset.lines = String(lines);
    d.strip.style.height = `${stripHeight(d, lines)}px`;
    if (hole >= 0) {
      const at = slotAt(d.box, hole);
      // 2 past the face on every side, as the plate a face stands on (`.lab-side__pin::before`).
      d.strip.style.setProperty("--slot-x", `${(d.box.padLeft + at.x - 2).toFixed(2)}px`);
      d.strip.style.setProperty("--slot-y", `${(d.box.padTop + at.y - 2).toFixed(2)}px`);
      if (!d.strip.hasAttribute("data-slot")) {
        // Placed before it shows, so it fades in where it is instead of gliding in from where it last was.
        void d.strip.offsetWidth;
        d.strip.setAttribute("data-slot", "");
      }
    } else d.strip.removeAttribute("data-slot");
    say(d, d.kind === "pin" ? (zone === "list" ? "unpin" : null) : zone === "strip" ? (d.room ? "pin" : "full") : null);
  };

  /** Where the held face's middle is, read as what letting go there would do. */
  const look = (d: Drag, x: number, y: number) => {
    const o = origin(d);
    const count = d.items.length;
    const { cols, stepY, rowGap, face } = d.box;
    // Under the last line by half a face: a face is off the strip once it has left its line whole.
    const foot = (lines: number) => o.y + (lines > 0 ? lines * stepY - rowGap + face / 2 : 0);
    let zone: Zone;
    let hole = -1;
    if (d.kind === "pin") {
      zone = y < foot(d.restLines) ? "strip" : "list";
      if (zone === "strip") hole = nearestSlot(d.box, count, x - o.x, y - o.y);
    } else {
      // Once on the strip it stays on it down to the line it opened: no flicker at the edge.
      const open = d.zone === "strip" && d.room ? linesFor(count + 1, cols) : d.restLines;
      zone = y < foot(open) ? "strip" : "away";
      if (zone === "strip" && d.room) hole = nearestSlot(d.box, count + 1, x - o.x, y - o.y);
    }
    if (zone !== d.zone || hole !== d.hole) show(d, zone, hole);
  };

  /** One frame of a held face: where the pointer has it, what that would do, the label along. */
  const step = (d: Drag) => {
    const { face } = d.box;
    const box = scroller.getBoundingClientRect();
    const k = still() ? 1 : ease(Math.min(1, (now() - d.liftedAt) / LIFT_MS));
    // A row is taken by its face wherever it was pressed: the face comes under the pointer as it lifts.
    const grabX = d.kind === "row" ? d.grabX + (face / 2 - d.grabX) * k : d.grabX;
    const grabY = d.kind === "row" ? d.grabY + (face / 2 - d.grabY) * k : d.grabY;
    // Inside the scroller, which cuts and fades whatever leaves it.
    const x = clamp(pointer.x - grabX, box.left, box.right - face) + face / 2;
    const y = clamp(pointer.y - grabY, box.top, box.bottom - face) + face / 2;
    look(d, x, y);
    placeAt(d, x, y, 1 + (LIFT_SCALE - 1) * k);
    followWith(d, x, y);
  };

  const tick = () => {
    const d = drag;
    if (!d || phase !== "drag") return;
    if (!d.held.isConnected || !d.strip.isConnected) return clear();
    const box = scroller.getBoundingClientRect();
    if (pointer.y < box.top + EDGE && scroller.scrollTop > 0) scroller.scrollTop -= SCROLL_STEP;
    step(d);
    frame = win.requestAnimationFrame(tick);
  };

  /** Everything the drag put on the page taken off it, at once. */
  function clear() {
    win.cancelAnimationFrame(frame);
    clearTimeout(timer);
    timer = undefined;
    unlisten();
    press = null;
    phase = "idle";
    const d = drag;
    drag = null;
    doc.body.classList.remove("lab-side-dragging");
    if (!d) return;
    d.label?.remove();
    for (const el of d.items) el.style.transform = "";
    d.held.style.transform = "";
    d.item.removeAttribute("data-lifted");
    d.item.removeAttribute("data-leaving");
    d.item.removeAttribute("data-going");
    d.item.style.removeProperty("--row-out");
    d.strip.style.height = "";
    d.strip.style.removeProperty("--slot-x");
    d.strip.style.removeProperty("--slot-y");
    d.strip.removeAttribute("data-drag");
    d.strip.removeAttribute("data-lines");
    d.strip.removeAttribute("data-slot");
  }

  /**
   * The held face from where it is to where `to` says (asked every frame: what it lands on may still be moving), to
   * `scale`, then `done`. A null `to` keeps it where it is.
   */
  const glide = (d: Drag, to: () => { x: number; y: number } | null, scale: number, done: () => void) => {
    const started = now();
    const from = middle(d.held);
    const scale0 = d.scale;
    const ms = still() ? 0 : LAND_MS;
    const run = () => {
      if (drag !== d) return;
      if (!d.held.isConnected) return clear();
      const k = ms ? ease(Math.min(1, (now() - started) / ms)) : 1;
      const goal = to() ?? from;
      placeAt(d, from.x + (goal.x - from.x) * k, from.y + (goal.y - from.y) * k, scale0 + (scale - scale0) * k);
      if (k < 1) frame = win.requestAnimationFrame(run);
      else done();
    };
    run();
  };

  /** What stands under an item of the list, top to bottom: the items after it, then whatever follows their list. */
  const under = (item: HTMLElement) => {
    const out: HTMLElement[] = [];
    for (let el: HTMLElement | null = item; el && el !== scroller; el = el.parentElement) {
      for (let next = el.nextElementSibling; next; next = next.nextElementSibling) {
        if (next instanceof win.HTMLElement) out.push(next);
      }
    }
    return out;
  };

  /**
   * The row of a conversation taken off the pinned, as the list now has it: it fades in where it stands while what is
   * under it comes down from where it stood, instead of all being there at once. Moved and faded, never laid out
   * again: the browser glides it by itself, and a frame the page is late for (the row's first drawing) delays the
   * glide instead of eating it.
   */
  const arrive = (key: string) => {
    if (still()) return;
    const row = [...scroller.querySelectorAll<HTMLElement>("li[data-row-key]")].find((el) => el.dataset.rowKey === key);
    if (!row || typeof row.animate !== "function") return;
    const view = scroller.getBoundingClientRect();
    const at = row.getBoundingClientRect();
    // Out of sight there is nothing to glide: over the top the list keeps what is read where it was by itself.
    if (at.bottom <= view.top || at.top >= view.bottom) return;
    const room = rowRoom(row);
    const timing = { duration: LAND_MS, easing: OUT };
    const from = `translate3d(0, ${(-room).toFixed(2)}px, 0)`;
    for (const el of under(row)) {
      // Where it stood, one row higher, was already past the foot: so is everything after it.
      if (el.getBoundingClientRect().top - room >= view.bottom) break;
      el.animate([{ transform: from }, { transform: "none" }], timing);
    }
    row.animate([{ opacity: 0 }, { opacity: 1 }], timing);
  };

  /** Said to whoever draws the strip, which shows it and calls `settle`; dropped anyway if nothing comes of it. */
  const tell = (said: () => void) => {
    phase = "pending";
    timer = setTimeout(clear, SETTLE_MS);
    said();
  };

  /** Back where everything was, then nothing of the drag left. */
  const home = (d: Drag) => {
    phase = "landing";
    win.cancelAnimationFrame(frame);
    for (const el of d.items) if (el !== d.held) el.style.transform = "";
    d.strip.dataset.lines = String(d.restLines);
    d.strip.style.height = `${d.restHeight}px`;
    d.strip.removeAttribute("data-slot");
    say(d, null);
    // Its own place on the screen now: where it is, less its own move.
    glide(
      d,
      () => {
        const at = middle(d.held);
        return { x: at.x - d.tx, y: at.y - d.ty };
      },
      1,
      clear,
    );
  };

  const letGo = (d: Drag) => {
    win.cancelAnimationFrame(frame);
    step(d);
    const { key, hole } = d;
    const o = options();
    say(d, null);
    if (d.kind === "pin" && d.zone === "list") {
      phase = "landing";
      d.item.setAttribute("data-leaving", "");
      return glide(
        d,
        () => null,
        LEAVE_SCALE,
        () => tell(() => o.onUnpin(key)),
      );
    }
    if (d.zone !== "strip" || hole < 0 || (d.kind === "pin" && hole === d.from)) return home(d);
    phase = "landing";
    if (d.kind === "row") {
      // Its row shuts as its face lands: the list is already as it will be once the strip has the face.
      d.item.style.setProperty("--row-out", `${rowRoom(d.item).toFixed(2)}px`);
      d.item.setAttribute("data-going", "");
    }
    glide(
      d,
      () => slotMiddle(d, hole),
      1,
      () => tell(() => (d.kind === "pin" ? o.onMove(key, hole) : o.onPin(key, hole))),
    );
  };

  const begin = (p: Press) => {
    const strip = scroller.querySelector<HTMLElement>(".lab-side__pins");
    const held = p.kind === "pin" ? p.item : p.item.querySelector<HTMLElement>(".lab-side__face");
    if (!strip || !held) {
      press = null;
      unlisten();
      return;
    }
    const items = [...strip.children].filter(
      (el): el is HTMLElement => el instanceof win.HTMLElement && el.dataset.pinKey !== undefined,
    );
    // From here the strip is laid out even with nothing pinned, shut until a face comes to it. Its lines are said
    // before it is: an empty one first laid out open would be seen closing.
    strip.dataset.lines = items.length ? "1" : "0";
    if (!items.length) strip.style.height = "0px";
    strip.setAttribute("data-drag", "");
    const box = readStrip(strip);
    const restLines = linesFor(items.length, box.cols);
    const restHeight = items.length ? strip.getBoundingClientRect().height : 0;
    strip.dataset.lines = String(restLines);
    strip.style.height = `${restHeight}px`;
    const at = held.getBoundingClientRect();
    const d: Drag = {
      kind: p.kind,
      key: p.key,
      strip,
      box,
      items,
      keys: items.map((el) => el.dataset.pinKey ?? ""),
      from: p.kind === "pin" ? items.indexOf(p.item) : -1,
      item: p.item,
      held,
      restLines,
      restHeight,
      room: p.kind === "row" && options().hasRoom(p.key),
      grabX: p.x - at.left,
      grabY: p.y - at.top,
      tx: 0,
      ty: 0,
      scale: 1,
      liftedAt: now(),
      zone: p.kind === "pin" ? "strip" : "away",
      hole: -1,
      label: null,
      labelWidth: 0,
    };
    drag = d;
    press = null;
    phase = "drag";
    p.item.setAttribute("data-lifted", "");
    doc.body.classList.add("lab-side-dragging");
    doc.getSelection?.()?.removeAllRanges();
    tick();
  };

  /** The press that ends a drag isn't a click on what is under it. */
  const swallowClick = () => {
    const stop = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    win.addEventListener("click", stop, { capture: true, once: true });
    win.setTimeout(() => win.removeEventListener("click", stop, true), 0);
  };

  const onMove = (e: PointerEvent) => {
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    if (press && e.pointerId === press.id && Math.hypot(e.clientX - press.x, e.clientY - press.y) >= SLOP) begin(press);
  };
  const onUp = (e: PointerEvent) => {
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    if (press) {
      press = null;
      unlisten();
      return;
    }
    if (!drag || phase !== "drag") return;
    swallowClick();
    letGo(drag);
  };
  /** Given up with the button still down: the release that follows is no click either. */
  const swallowRelease = () => {
    const off = () => {
      doc.removeEventListener("pointerup", up, true);
      doc.removeEventListener("pointerdown", off, true);
    };
    const up = () => {
      off();
      swallowClick();
    };
    doc.addEventListener("pointerup", up, true);
    doc.addEventListener("pointerdown", off, true);
  };
  /** Esc, the window losing the keys, the browser taking the pointer: everything back where it was. */
  const giveUp = () => {
    if (press) {
      press = null;
      unlisten();
    } else if (drag && phase === "drag") {
      swallowRelease();
      home(drag);
    }
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !drag || phase !== "drag") return;
    e.preventDefault();
    e.stopPropagation();
    giveUp();
  };
  function listen() {
    doc.addEventListener("pointermove", onMove);
    doc.addEventListener("pointerup", onUp);
    doc.addEventListener("pointercancel", giveUp);
    doc.addEventListener("keydown", onKey, true);
    win.addEventListener("blur", giveUp);
  }
  function unlisten() {
    doc.removeEventListener("pointermove", onMove);
    doc.removeEventListener("pointerup", onUp);
    doc.removeEventListener("pointercancel", giveUp);
    doc.removeEventListener("keydown", onKey, true);
    win.removeEventListener("blur", giveUp);
  }

  const onDown = (e: PointerEvent) => {
    if (phase !== "idle" || press || e.button !== 0 || e.pointerType === "touch") return;
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const target = e.target instanceof win.Element ? e.target : null;
    const pin = target?.closest<HTMLElement>("li[data-pin-key]") ?? null;
    // A row is taken anywhere but by its "…", which opens its menu.
    const row = pin || target?.closest(".lab-side__row-more") ? null : target?.closest<HTMLElement>("li[data-row-key]");
    const item = pin ?? row ?? null;
    const key = pin?.dataset.pinKey ?? row?.dataset.rowKey;
    if (!item || !key || !scroller.contains(item)) return;
    press = { kind: pin ? "pin" : "row", key, item, id: e.pointerId, x: e.clientX, y: e.clientY };
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    listen();
  };
  /** A link and a photo are things the browser drags by itself: never while one of ours is pressed or held. */
  const onNativeDrag = (e: Event) => {
    if (press || drag) e.preventDefault();
  };
  scroller.addEventListener("pointerdown", onDown);
  scroller.addEventListener("dragstart", onNativeDrag, true);

  return {
    settle() {
      const d = drag;
      if (!d) return;
      if (phase === "pending") {
        const unpinned = d.kind === "pin" && d.zone === "list" ? d.key : null;
        clear();
        if (unpinned) arrive(unpinned);
        return;
      }
      // Changed under a held face (another device, someone gone): what it was dragged among is no longer there.
      const keys = [...d.strip.children].flatMap((el) =>
        el instanceof win.HTMLElement && el.dataset.pinKey !== undefined ? [el.dataset.pinKey] : [],
      );
      if (!d.strip.isConnected || keys.join(" ") !== d.keys.join(" ")) clear();
    },
    detach() {
      clear();
      scroller.removeEventListener("pointerdown", onDown);
      scroller.removeEventListener("dragstart", onNativeDrag, true);
    },
  };
}
