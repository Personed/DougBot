import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { domWindow, setupDom } from "@talos/ui/testing/dom";

setupDom();

import {
  attachSideDrag,
  LAND_MS,
  linesFor,
  nearestSlot,
  previewSlots,
  readStrip,
  type SideDrag,
  type SideDragOptions,
  type StripGrid,
  slotAt,
} from "@/components/lab/side-drag";
import { laySide, placeMiddle, pointerEvent, SIDE } from "./side-layout";

/*
 * The pinned faces, moved by hand (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-08, "the pinned faces, moved
 * by hand"; ui-polish rule 76): the controller by itself, on a page laid out by hand, its frames and its clock run by
 * the test.
 */

const GRID: StripGrid = { cols: 5, stepX: 50, stepY: 56, face: 44 };
const win = () => document.defaultView as unknown as Window & typeof globalThis;

// A face glides to its place, as in a browser that allows motion: a screen test before this file in the same process
// left the shared window with reduced motion (render.tsx), where it lands at once. The tests of reduced motion ask
// for it themselves.
const device = domWindow().happyDOM.settings.device;
const motion = device.prefersReducedMotion;
beforeAll(() => {
  device.prefersReducedMotion = "no-preference";
});
afterAll(() => {
  device.prefersReducedMotion = motion;
});

describe("the strip as a grid of places", () => {
  test("a place starts a step after the one before, and the line under starts again", () => {
    expect(slotAt(GRID, 0)).toEqual({ x: 0, y: 0 });
    expect(slotAt(GRID, 4)).toEqual({ x: 200, y: 0 });
    expect(slotAt(GRID, 5)).toEqual({ x: 0, y: 56 });
    expect(slotAt(GRID, 12)).toEqual({ x: 100, y: 112 });
  });

  test("the lines a number of faces take", () => {
    expect([0, 1, 5, 6, 10, 11].map((n) => linesFor(n, 5))).toEqual([0, 1, 1, 2, 2, 3]);
    // A strip too narrow to measure still holds one face to a line.
    expect(linesFor(3, 0)).toBe(3);
  });

  test("the place nearest a point: its own, the last past the end, and only the places there are", () => {
    const mid = (i: number) => ({ x: slotAt(GRID, i).x + 22, y: slotAt(GRID, i).y + 22 });
    for (const i of [0, 3, 4]) expect(nearestSlot(GRID, 5, mid(i).x, mid(i).y)).toBe(i);
    expect(nearestSlot(GRID, 5, 900, 22)).toBe(4);
    expect(nearestSlot(GRID, 5, -50, -50)).toBe(0);
    // Between two places the nearer one.
    expect(nearestSlot(GRID, 5, 22 + 24, 22)).toBe(0);
    expect(nearestSlot(GRID, 5, 22 + 26, 22)).toBe(1);
    // With five faces a point under the first is the first line's still. With six it is the sixth place.
    expect(nearestSlot(GRID, 5, 22, 78)).toBe(0);
    expect(nearestSlot(GRID, 6, 22, 78)).toBe(5);
    expect(nearestSlot(GRID, 0, 22, 22)).toBe(0);
  });

  test("where each face shows while one is held: a place kept open, or the others closed up", () => {
    // The first held over the third place: the two between come one place back.
    expect(previewSlots(5, 0, 2)).toEqual([2, 0, 1, 3, 4]);
    // Over its own place nobody moves.
    expect(previewSlots(5, 3, 3)).toEqual([0, 1, 2, 3, 4]);
    // Off the strip the others close up.
    expect(previewSlots(5, 2, -1)).toEqual([0, 1, -1, 2, 3]);
    // A row coming in: none of them is off its place, and one opens.
    expect(previewSlots(4, -1, 1)).toEqual([0, 2, 3, 4]);
    expect(previewSlots(4, -1, -1)).toEqual([0, 1, 2, 3]);
    expect(previewSlots(0, -1, 0)).toEqual([]);
  });

  test("the places are read from the strip's own style, the first on its edge and the last on the other", () => {
    const strip = document.createElement("ul");
    document.body.append(strip);
    let width = 268;
    strip.getBoundingClientRect = () => ({ width, height: 56, left: 0, top: 0, right: width, bottom: 56 }) as DOMRect;
    // No stylesheet: the stylesheet's own numbers.
    const bare = { face: 44, cols: 5, stepX: 50, stepY: 56, padLeft: 12, padTop: 8, padFoot: 4, rowGap: 12 };
    expect(readStrip(strip)).toEqual(bare);
    // Wider, the same five to a line, further apart: the last still ends on the strip's edge.
    width = 300;
    expect(readStrip(strip)).toEqual({ ...bare, stepX: 58 });
    width = 324;
    expect(readStrip(strip)).toEqual({ ...bare, cols: 6, stepX: 51.2 });
    // Too narrow for two: one to a line.
    width = 80;
    expect(readStrip(strip)).toEqual({ ...bare, cols: 1, stepX: 0 });
    // Its own numbers, when it has them.
    width = 268;
    strip.style.columnGap = "16px";
    strip.style.rowGap = "8px";
    strip.style.paddingLeft = "20px";
    strip.style.paddingRight = "20px";
    strip.style.setProperty("--side-face", "40px");
    strip.style.setProperty("--side-pins-top", "10px");
    strip.style.setProperty("--side-pins-foot", "6px");
    expect(readStrip(strip)).toEqual({
      face: 40,
      cols: 4,
      stepX: (228 - 40) / 3,
      stepY: 48,
      padLeft: 20,
      padTop: 10,
      padFoot: 6,
      rowGap: 8,
    });
    strip.remove();
  });
});

const PINS = ["a:1", "a:2", "a:3", "a:4", "p:1"];
const ROWS = ["c:1", "a:9", "a:8", "c:2"];

const pinItem = (key: string) => {
  const li = document.createElement("li");
  li.dataset.pinKey = key;
  const a = document.createElement("a");
  a.className = "lab-side__pin";
  li.append(a);
  return li;
};
const rowItem = (key: string) => {
  const li = document.createElement("li");
  li.className = "lab-side__item";
  li.dataset.rowKey = key;
  li.innerHTML =
    '<a class="lab-side__row"><span class="lab-side__face"></span><span class="lab-side__row-text"></span></a>' +
    '<button class="lab-side__row-more"></button>';
  return li;
};

/** The sidebar's scroller as LabShell draws it: the strip, its hairline, the list. */
function page({ pins = PINS, rows = ROWS }: { pins?: string[]; rows?: string[] } = {}) {
  const scroller = document.createElement("div");
  scroller.className = "lab-side__scroll";
  const strip = document.createElement("ul");
  strip.className = "lab-side__pins";
  if (!pins.length) strip.dataset.empty = "true";
  strip.append(...pins.map(pinItem));
  const sep = document.createElement("div");
  sep.className = "lab-side__sep";
  const list = document.createElement("ul");
  list.className = "lab-side__list lab-side__list--all";
  list.style.rowGap = `${SIDE.listGap}px`;
  list.append(...rows.map(rowItem));
  scroller.append(strip, sep, list);
  document.body.append(scroller);
  const faces = [...strip.children] as HTMLElement[];
  const row = (key: string) => list.querySelector<HTMLElement>(`li[data-row-key="${key}"]`) as HTMLElement;
  return {
    scroller,
    strip,
    list,
    /** The strip's faces as the page started, whatever is done to them. */
    faces,
    link: (i: number) => faces[i]?.firstElementChild as HTMLElement,
    row,
    rowLink: (key: string) => row(key).querySelector<HTMLElement>(".lab-side__row") as HTMLElement,
    rowFace: (key: string) => row(key).querySelector<HTMLElement>(".lab-side__face") as HTMLElement,
    rowMore: (key: string) => row(key).querySelector<HTMLElement>(".lab-side__row-more") as HTMLElement,
  };
}
type Page = ReturnType<typeof page>;

/** Animation frames and the clock, run by hand: a 60 Hz screen. */
function clock() {
  const w = win();
  let t = 1000;
  let n = 0;
  const queue = new Map<number, FrameRequestCallback>();
  const raf = w.requestAnimationFrame;
  const cancel = w.cancelAnimationFrame;
  w.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    queue.set(++n, cb);
    return n;
  }) as typeof raf;
  w.cancelAnimationFrame = ((id: number) => {
    queue.delete(id);
  }) as typeof cancel;
  const now = spyOn(w.performance, "now").mockImplementation(() => t);
  const frame = () => {
    t += 1000 / 60;
    const due = [...queue.values()];
    queue.clear();
    for (const cb of due) cb(t);
  };
  return {
    frame,
    /** As many frames as `ms` take, and one more. */
    pass(ms: number) {
      for (let i = 0; i <= Math.ceil(ms / (1000 / 60)); i++) frame();
    },
    waiting: () => queue.size,
    restore() {
      w.requestAnimationFrame = raf;
      w.cancelAnimationFrame = cancel;
      now.mockRestore();
    },
  };
}

const later = (ms = 10) => new Promise((done) => setTimeout(done, ms));

let undo: (() => void)[] = [];
afterEach(async () => {
  for (const run of undo.reverse()) run();
  undo = [];
  for (const el of document.querySelectorAll(".lab-side__scroll, .lab-rail-label")) el.remove();
  document.body.classList.remove("lab-side-dragging");
  // A drag given up waits for the release it swallows, and a release for its click, for one task: neither outlives
  // its test.
  document.dispatchEvent(pointerEvent("pointerdown", 0, 0));
  await later(5);
});

function setup(with_: Parameters<typeof page>[0] = {}, more: Partial<SideDragOptions> = {}) {
  const p = page(with_);
  undo.push(laySide());
  const c = clock();
  undo.push(c.restore);
  const said: string[] = [];
  const state = { room: true };
  const options: SideDragOptions = {
    hasRoom: () => state.room,
    label: (what, key) => `${what} ${key}`,
    onMove: (key, to) => said.push(`move ${key} ${to}`),
    onPin: (key, to) => said.push(`pin ${key} ${to}`),
    onUnpin: (key) => said.push(`unpin ${key}`),
    ...more,
  };
  const drag: SideDrag = attachSideDrag(p.scroller, () => options);
  undo.push(() => drag.detach());
  return { p, c, said, state, drag };
}

const down = (el: Element, x: number, y: number, more?: PointerEventInit) =>
  el.dispatchEvent(pointerEvent("pointerdown", x, y, more));
const moveTo = (x: number, y: number) => document.dispatchEvent(pointerEvent("pointermove", x, y));
const up = (x: number, y: number) => document.dispatchEvent(pointerEvent("pointerup", x, y));
const key = (name: string) => {
  const e = new (win().KeyboardEvent)("keydown", { key: name, bubbles: true, cancelable: true });
  document.dispatchEvent(e);
  return e;
};
/** A click on `el`: whether it went through, as a link would see it. */
const clicks = (el: Element) => {
  const e = new (win().MouseEvent)("click", { bubbles: true, cancelable: true });
  let heard = false;
  const hear = () => {
    heard = true;
  };
  document.addEventListener("click", hear);
  el.dispatchEvent(e);
  document.removeEventListener("click", hear);
  return heard && !e.defaultPrevented;
};
const middle = (el: Element) => {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
};
/** Each of the strip's faces: how far it stands from its own place, "" where it is on it. */
const shifts = (p: Page, held = -1) => p.faces.map((el, i) => (i === held ? "held" : el.style.transform));
/** What a drag puts on the page, all of it. */
const left = (p: Page) => ({
  body: document.body.classList.contains("lab-side-dragging"),
  labels: document.querySelectorAll(".lab-rail-label").length,
  marks: [...p.scroller.querySelectorAll("*"), ...p.faces].filter((el) =>
    ["data-drag", "data-lines", "data-slot", "data-lifted", "data-leaving", "data-going"].some((a) =>
      el.hasAttribute(a),
    ),
  ).length,
  styles: [...p.scroller.querySelectorAll<HTMLElement>("*"), ...p.faces].filter(
    (el) =>
      el.style.transform ||
      el.style.height ||
      el.style.getPropertyValue("--slot-x") ||
      el.style.getPropertyValue("--slot-y") ||
      el.style.getPropertyValue("--row-out"),
  ).length,
});
const NOTHING = { body: false, labels: 0, marks: 0, styles: 0 };
const label = () => document.querySelector<HTMLElement>(".lab-rail-label");

/** Takes the strip's first face and holds it over place `to`. */
function hold(p: Page, c: ReturnType<typeof clock>, from: number, to: number) {
  const at = placeMiddle(from);
  down(p.link(from), at.x, at.y);
  moveTo(at.x + 6, at.y);
  const goal = placeMiddle(to);
  moveTo(goal.x, goal.y);
  c.frame();
  return goal;
}

describe("a pinned face, moved along its strip", () => {
  test("a press is no drag before 5 px; then the real face follows the pointer and the others open its place", () => {
    const { p, c, said, drag } = setup();
    const from = placeMiddle(0);
    down(p.link(0), from.x, from.y);
    moveTo(from.x + 4, from.y);
    expect(left(p)).toEqual(NOTHING);
    moveTo(from.x + 6, from.y);
    expect(p.faces[0]?.hasAttribute("data-lifted")).toBe(true);
    expect(document.body.classList.contains("lab-side-dragging")).toBe(true);
    expect(p.strip.hasAttribute("data-drag")).toBe(true);
    // The strip's height is the hand's from here: what its faces take now.
    expect(p.strip.dataset.lines).toBe("1");
    expect(p.strip.style.height).toBe("56px");
    // Over its own place: the plate under it (2 past the face), and nobody moves.
    expect(p.strip.hasAttribute("data-slot")).toBe(true);
    expect(p.strip.style.getPropertyValue("--slot-x")).toBe("10.00px");
    expect(p.strip.style.getPropertyValue("--slot-y")).toBe("6.00px");
    expect(shifts(p, 0)).toEqual(["held", "", "", "", ""]);

    const to = placeMiddle(2);
    moveTo(to.x, to.y);
    c.frame();
    expect(shifts(p, 0)).toEqual([
      "held",
      "translate3d(-50.00px, 0.00px, 0)",
      "translate3d(-50.00px, 0.00px, 0)",
      "",
      "",
    ]);
    expect(p.strip.style.getPropertyValue("--slot-x")).toBe("110.00px");
    expect(middle(p.faces[0] as HTMLElement)).toEqual(to);
    // A move along the strip says nothing: the place that opens is what it would do.
    expect(label()).toBeNull();

    up(to.x, to.y);
    expect(said).toEqual([]);
    c.pass(LAND_MS);
    expect(said).toEqual(["move a:1 2"]);
    // What the hand arranged stays until the strip shows it: nothing jumps back in between.
    expect(p.faces[1]?.style.transform).toBe("translate3d(-50.00px, 0.00px, 0)");
    expect(middle(p.faces[0] as HTMLElement)).toEqual(to);
    p.strip.insertBefore(p.faces[0] as HTMLElement, p.faces[3] as HTMLElement);
    drag.settle();
    expect(left(p)).toEqual(NOTHING);
    expect(c.waiting()).toBe(0);
  });

  test("a held face grows as it lifts, and lands at its own size", () => {
    const { p, c } = setup();
    const to = hold(p, c, 0, 2);
    const scale = () => Number(/scale\(([\d.]+)\)/.exec(p.faces[0]?.style.transform ?? "")?.[1]);
    expect(scale()).toBeGreaterThan(1);
    c.pass(120);
    expect(scale()).toBe(1.08);
    up(to.x, to.y);
    c.pass(LAND_MS);
    expect(scale()).toBe(1);
  });

  test("on two lines: a face taken to the line under, and the one that was there comes up to the first line's end", () => {
    const { p, c, said } = setup({ pins: Array.from({ length: 10 }, (_, i) => `a:${i + 1}`) });
    const to = hold(p, c, 0, 7);
    expect(p.strip.dataset.lines).toBe("2");
    expect(p.strip.style.height).toBe("112px");
    const back = "translate3d(-50.00px, 0.00px, 0)";
    expect(shifts(p, 0)).toEqual([
      "held",
      back,
      back,
      back,
      back,
      "translate3d(200.00px, -56.00px, 0)",
      back,
      back,
      "",
      "",
    ]);
    up(to.x, to.y);
    c.pass(LAND_MS);
    expect(said).toEqual(["move a:1 7"]);
  });

  test("let go on its own place it goes home and nothing is said", () => {
    const { p, c, said } = setup();
    const at = hold(p, c, 1, 1);
    up(at.x + 8, at.y + 4);
    c.pass(LAND_MS);
    expect(said).toEqual([]);
    expect(left(p)).toEqual(NOTHING);
  });

  test("with reduced motion it lands at once", () => {
    const { p, c, said } = setup();
    const media = spyOn(win(), "matchMedia").mockImplementation(
      (query: string) => ({ matches: query.includes("reduce") }) as MediaQueryList,
    );
    undo.push(() => media.mockRestore());
    const to = hold(p, c, 0, 3);
    up(to.x, to.y);
    expect(said).toEqual(["move a:1 3"]);
  });
});

/**
 * `animate` on every element, kept as what was asked of whom. Whom is a name (a row's key, else its tag), never the
 * element: `toEqual` takes two different elements that look alike for the same one, and when it fails with an element
 * inside it prints everything the element reaches, the whole page and what earlier files left on it, until the
 * machine stops the process.
 */
function animations() {
  let owner: object = win().HTMLElement.prototype;
  while (owner && !Object.hasOwn(owner, "animate")) owner = Object.getPrototypeOf(owner);
  const asked: { who: string; frames: Keyframe[]; timing: KeyframeAnimationOptions }[] = [];
  const spy = spyOn(owner as Element, "animate").mockImplementation(function (
    this: Element,
    frames: Keyframe[] | PropertyIndexedKeyframes | null,
    timing?: number | KeyframeAnimationOptions,
  ) {
    const who = (this as HTMLElement).dataset.rowKey ?? this.tagName.toLowerCase();
    asked.push({ who, frames: frames as Keyframe[], timing: timing as KeyframeAnimationOptions });
    return {} as Animation;
  });
  undo.push(() => spy.mockRestore());
  return asked;
}

describe("a pinned face, taken down onto the list", () => {
  test("the others close up, the label says what letting go does, and back up nothing changes", () => {
    const { p, c, said } = setup();
    const from = placeMiddle(1);
    down(p.link(1), from.x, from.y);
    moveTo(from.x, from.y + 6);
    moveTo(from.x, 260);
    c.frame();
    const back = "translate3d(-50.00px, 0.00px, 0)";
    expect(shifts(p, 1)).toEqual(["", "held", back, back, back]);
    expect(p.strip.hasAttribute("data-slot")).toBe(false);
    expect(p.strip.dataset.lines).toBe("1");
    const tip = label() as HTMLElement;
    expect(tip.textContent).toBe("unpin a:2");
    expect(tip.hasAttribute("data-shown")).toBe(true);
    expect(tip.dataset.side).toBe("below");
    expect(tip.getAttribute("aria-hidden")).toBe("true");
    // Under the face: half a face, the gap, half the label.
    expect(tip.style.getPropertyValue("--tip-y")).toBe("304px");
    expect(tip.style.left).toBe("84px");

    moveTo(from.x, from.y);
    c.frame();
    expect(shifts(p, 1)).toEqual(["", "held", "", "", ""]);
    expect(tip.hasAttribute("data-shown")).toBe(false);
    up(from.x, from.y);
    c.pass(LAND_MS);
    expect(said).toEqual([]);
    expect(left(p)).toEqual(NOTHING);
  });

  test("the last face of the only line: the strip shuts, its hairline with it", () => {
    const { p, c, said } = setup({ pins: ["a:1"] });
    down(p.link(0), 34, 150);
    moveTo(34, 156);
    moveTo(34, 260);
    c.frame();
    expect(p.strip.dataset.lines).toBe("0");
    expect(p.strip.style.height).toBe("0px");
    up(34, 260);
    c.pass(LAND_MS);
    expect(said).toEqual(["unpin a:1"]);
  });

  test("the label goes over the face where the window ends too soon, and keeps the kit's gap", () => {
    const { p, c } = setup({}, { tipGap: 10, edgeRoom: 16 });
    const w = win() as unknown as { innerHeight: number };
    const height = w.innerHeight;
    undo.push(() => {
      w.innerHeight = height;
    });
    down(p.link(1), 84, 150);
    moveTo(84, 156);
    moveTo(84, 260);
    c.frame();
    expect(label()?.style.getPropertyValue("--tip-y")).toBe("308px");
    w.innerHeight = 330;
    moveTo(84, 262);
    c.frame();
    // 262 + 22 + 10 + 32 = 326 is past 330 - 16: over the face instead.
    expect(label()?.style.getPropertyValue("--tip-y")).toBe("214px");
  });

  test("let go there it fades where it is and is taken off; its row then comes in as the list has it", () => {
    const { p, c, said, drag } = setup({ rows: Array.from({ length: 12 }, (_, i) => `c:${i + 1}`) });
    const asked = animations();
    down(p.link(1), 84, 150);
    moveTo(84, 156);
    moveTo(84, 260);
    c.frame();
    up(84, 260);
    const held = p.faces[1] as HTMLElement;
    expect(held.hasAttribute("data-leaving")).toBe(true);
    c.pass(LAND_MS);
    expect(said).toEqual(["unpin a:2"]);
    expect(held.style.transform).toEndWith("scale(0.9000)");
    expect(middle(held)).toEqual({ x: 84, y: 260 });
    expect(asked).toEqual([]);

    // The page shows it: the face gone from the strip, a row for it in the list, second there.
    held.remove();
    const row = rowItem("a:2");
    p.list.insertBefore(row, p.list.children[1] as Element);
    const foot = document.createElement("p");
    p.scroller.append(foot);
    drag.settle();
    expect(left(p)).toEqual(NOTHING);
    // Moved and faded, never laid out again: only `transform` on what is under it, only `opacity` on the row.
    const timing = { duration: LAND_MS, easing: "cubic-bezier(0.23, 1, 0.32, 1)" };
    const under = asked.filter((a) => a.who !== "a:2");
    expect(asked.at(-1)).toEqual({ who: "a:2", frames: [{ opacity: 0 }, { opacity: 1 }], timing });
    for (const a of under) {
      expect(a.frames).toEqual([{ transform: "translate3d(0, -62.00px, 0)" }, { transform: "none" }]);
      expect(a.timing).toEqual(timing);
    }
    // The rows after it down to the foot of what is seen (the tenth stood in sight a row higher), no further.
    expect(under.map((a) => a.who)).toEqual(["c:2", "c:3", "c:4", "c:5", "c:6", "c:7", "c:8", "c:9"]);
  });

  test("what follows the list comes down with it, and a row out of sight glides nothing", () => {
    const first = setup();
    const asked = animations();
    const unpin = (s: typeof first, at: number) => {
      down(s.p.link(1), 84, 150);
      moveTo(84, 156);
      moveTo(84, 260);
      s.c.frame();
      up(84, 260);
      s.c.pass(LAND_MS);
      s.p.faces[1]?.remove();
      const row = rowItem("a:2");
      s.p.list.insertBefore(row, s.p.list.children[at] ?? null);
      return row;
    };
    unpin(first, 3);
    const foot = document.createElement("p");
    first.p.scroller.append(foot);
    first.drag.settle();
    expect(asked.map((a) => a.who)).toEqual(["c:2", "p", "a:2"]);

    asked.length = 0;
    for (const el of document.querySelectorAll(".lab-side__scroll")) el.remove();
    const far = setup({ rows: Array.from({ length: 20 }, (_, i) => `c:${i + 1}`) });
    unpin(far, 15);
    far.drag.settle();
    expect(asked).toEqual([]);
    expect(left(far.p)).toEqual(NOTHING);
  });

  test("with reduced motion, or where the browser animates nothing, the row is simply there", () => {
    const { p, c, said, drag } = setup();
    const asked = animations();
    const media = spyOn(win(), "matchMedia").mockImplementation(
      (query: string) => ({ matches: query.includes("reduce") }) as MediaQueryList,
    );
    undo.push(() => media.mockRestore());
    down(p.link(1), 84, 150);
    moveTo(84, 156);
    moveTo(84, 260);
    c.frame();
    up(84, 260);
    expect(said).toEqual(["unpin a:2"]);
    p.faces[1]?.remove();
    const row = rowItem("a:2");
    p.list.prepend(row);
    drag.settle();
    expect(asked).toEqual([]);
    expect(left(p)).toEqual(NOTHING);
  });

  test("a browser with no `animate`: nothing breaks", () => {
    const { p, c, drag } = setup();
    down(p.link(1), 84, 150);
    moveTo(84, 156);
    moveTo(84, 260);
    c.frame();
    up(84, 260);
    c.pass(LAND_MS);
    p.faces[1]?.remove();
    const row = rowItem("a:2");
    (row as unknown as { animate: unknown }).animate = undefined;
    p.list.prepend(row);
    expect(() => drag.settle()).not.toThrow();
    expect(left(p)).toEqual(NOTHING);
  });
});

describe("a conversation's row, taken up onto the strip", () => {
  test("its face comes under the pointer, a place opens (a line more when it takes one), and it is pinned there", () => {
    const { p, c, said, drag } = setup();
    const row = p.row("a:9");
    // Pressed on its words, 138 from its face's edge.
    down(p.rowLink("a:9"), 150, 277);
    moveTo(150, 271);
    expect(row.hasAttribute("data-lifted")).toBe(true);
    expect(p.strip.hasAttribute("data-drag")).toBe(true);
    // It is the row's face that is held, not the row.
    expect(p.rowFace("a:9").style.transform).not.toBe("");
    expect(row.style.transform).toBe("");
    // Still over the list: nothing opens and nothing is said.
    expect(shifts(p)).toEqual(["", "", "", "", ""]);
    expect(label()).toBeNull();

    const to = placeMiddle(1);
    moveTo(to.x, to.y);
    c.pass(120);
    const on = "translate3d(50.00px, 0.00px, 0)";
    expect(shifts(p)).toEqual(["", on, on, on, "translate3d(-200.00px, 56.00px, 0)"]);
    expect(p.strip.dataset.lines).toBe("2");
    expect(p.strip.style.height).toBe("112px");
    expect(p.strip.style.getPropertyValue("--slot-x")).toBe("60.00px");
    expect(label()?.textContent).toBe("pin a:9");
    // The list went down as the strip opened: the face is under the pointer all the same.
    expect(middle(p.rowFace("a:9"))).toEqual(to);

    up(to.x, to.y);
    // Its row shuts while its face lands, by the room it took.
    expect(row.hasAttribute("data-going")).toBe(true);
    expect(row.style.getPropertyValue("--row-out")).toBe("62.00px");
    expect(label()?.hasAttribute("data-shown")).toBe(false);
    c.pass(LAND_MS);
    expect(said).toEqual(["pin a:9 1"]);
    expect(middle(p.rowFace("a:9"))).toEqual(to);

    row.remove();
    p.strip.insertBefore(pinItem("a:9"), p.faces[1] as HTMLElement);
    drag.settle();
    expect(left(p)).toEqual(NOTHING);
    expect(row.hasAttribute("data-going") || row.hasAttribute("data-lifted")).toBe(false);
    expect(row.style.getPropertyValue("--row-out")).toBe("");
  });

  test("once on the strip it stays on it down to the line it opened: no flicker at the edge", () => {
    const { p, c } = setup();
    down(p.rowLink("a:9"), 150, 277);
    moveTo(150, 271);
    moveTo(84, 150);
    c.pass(120);
    expect(p.strip.dataset.lines).toBe("2");
    // Under the first line, on the second it opened: still the strip's.
    moveTo(34, 206);
    c.frame();
    expect(p.strip.dataset.lines).toBe("2");
    expect(p.strip.style.getPropertyValue("--slot-y")).toBe("62.00px");
    // Past it: the list's again, and the strip closes to what it had.
    moveTo(34, 300);
    c.frame();
    expect(p.strip.dataset.lines).toBe("1");
    expect(p.strip.hasAttribute("data-slot")).toBe(false);
    expect(label()?.hasAttribute("data-shown")).toBe(false);
  });

  test("no room among the pinned of its kind: nothing opens, the label says so, and letting go changes nothing", () => {
    const { p, c, said, state } = setup();
    state.room = false;
    down(p.rowLink("a:9"), 150, 277);
    moveTo(150, 271);
    moveTo(84, 150);
    c.pass(120);
    expect(shifts(p)).toEqual(["", "", "", "", ""]);
    expect(p.strip.hasAttribute("data-slot")).toBe(false);
    expect(p.strip.dataset.lines).toBe("1");
    expect(label()?.textContent).toBe("full a:9");
    expect(label()?.hasAttribute("data-shown")).toBe(true);
    up(84, 150);
    c.pass(LAND_MS);
    expect(said).toEqual([]);
    expect(left(p)).toEqual(NOTHING);
  });

  test("moved about the list and let go there: nothing changes", () => {
    const { p, c, said } = setup();
    down(p.rowLink("a:9"), 150, 277);
    moveTo(150, 271);
    moveTo(120, 420);
    c.pass(120);
    expect(label()).toBeNull();
    up(120, 420);
    c.pass(LAND_MS);
    expect(said).toEqual([]);
    expect(left(p)).toEqual(NOTHING);
  });

  test("nothing pinned yet: the strip is laid out shut, opens under the face, and the row is its first", () => {
    const { p, c, said, drag } = setup({ pins: [] });
    // With no strip the list starts where it would be.
    const face = middle(p.rowFace("c:1"));
    down(p.rowLink("c:1"), 150, face.y);
    moveTo(150, face.y - 6);
    expect(p.strip.dataset.lines).toBe("0");
    expect(p.strip.style.height).toBe("0px");
    // Over the top of the list, where the strip will be.
    moveTo(84, 100);
    c.pass(120);
    expect(p.strip.dataset.lines).toBe("1");
    expect(p.strip.style.height).toBe("56px");
    expect(p.strip.style.getPropertyValue("--slot-x")).toBe("10.00px");
    expect(label()?.textContent).toBe("pin c:1");
    up(84, 100);
    c.pass(LAND_MS);
    expect(said).toEqual(["pin c:1 0"]);
    expect(middle(p.rowFace("c:1"))).toEqual(placeMiddle(0));
    const row = p.row("c:1");
    row.remove();
    delete p.strip.dataset.empty;
    p.strip.append(pinItem("c:1"));
    drag.settle();
    expect(left(p)).toEqual(NOTHING);
  });

  test("near the top the list scrolls up under the held face", () => {
    const { p, c } = setup();
    p.scroller.scrollTop = 100;
    down(p.rowLink("a:8"), 150, 339);
    moveTo(150, 333);
    c.frame();
    expect(p.scroller.scrollTop).toBe(100);
    moveTo(150, 80);
    c.frame();
    c.frame();
    c.frame();
    expect(p.scroller.scrollTop).toBe(64);
  });
});

describe("what never starts a drag", () => {
  test("a row's …, a finger, another button, a key held with the press", () => {
    const { p } = setup();
    const tries: [Element, PointerEventInit][] = [
      [p.rowMore("a:9"), {}],
      [p.link(0), { pointerType: "touch" }],
      [p.link(0), { button: 2 }],
      [p.link(0), { ctrlKey: true }],
      [p.link(0), { metaKey: true }],
      [p.link(0), { shiftKey: true }],
      [p.link(0), { altKey: true }],
    ];
    for (const [el, more] of tries) {
      down(el, 34, 150, more);
      moveTo(120, 150);
      expect(left(p)).toEqual(NOTHING);
      up(120, 150);
      expect(clicks(el)).toBe(true);
    }
    // A pen drags as a mouse does.
    down(p.link(0), 34, 150, { pointerType: "pen" });
    moveTo(60, 150);
    expect(p.faces[0]?.hasAttribute("data-lifted")).toBe(true);
  });

  test("a click is still a click: a press let go where it was holds nothing and opens what it is on", () => {
    const { p } = setup();
    down(p.link(0), 34, 150);
    moveTo(36, 151);
    up(36, 151);
    expect(left(p)).toEqual(NOTHING);
    expect(clicks(p.link(0))).toBe(true);
    // And the next press starts fresh.
    moveTo(120, 150);
    expect(left(p)).toEqual(NOTHING);
  });

  test("the browser's own drag of a link or a photo never starts while one of ours is pressed or held", () => {
    const { p } = setup();
    const native = () => {
      const e = new (win().Event)("dragstart", { bubbles: true, cancelable: true });
      p.link(0).dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(native()).toBe(false);
    down(p.link(0), 34, 150);
    expect(native()).toBe(true);
    moveTo(60, 150);
    expect(native()).toBe(true);
    up(60, 150);
  });
});

describe("a drag given up", () => {
  test("Esc puts everything back, and the release that follows is no click", async () => {
    const { p, c, said } = setup();
    hold(p, c, 0, 2);
    // Another key is the page's.
    expect(key("a").defaultPrevented).toBe(false);
    expect(p.faces[0]?.hasAttribute("data-lifted")).toBe(true);
    expect(key("Escape").defaultPrevented).toBe(true);
    // The others are back at once, the held one glides home.
    expect(shifts(p, 0)).toEqual(["held", "", "", "", ""]);
    c.pass(LAND_MS);
    expect(left(p)).toEqual(NOTHING);
    expect(said).toEqual([]);
    up(134, 150);
    expect(clicks(p.link(2))).toBe(false);
    await later();
    expect(clicks(p.link(2))).toBe(true);
    // Esc with nothing held is the page's too.
    expect(key("Escape").defaultPrevented).toBe(false);
  });

  test("let go while it still glides home: no click either, and nothing is said", async () => {
    const { p, c, said } = setup();
    hold(p, c, 0, 2);
    key("Escape");
    c.frame();
    up(134, 150);
    expect(clicks(p.link(2))).toBe(false);
    c.pass(LAND_MS);
    expect(said).toEqual([]);
    expect(left(p)).toEqual(NOTHING);
    await later();
  });

  test("a release the page never saw: the next press is a press, its click a click", async () => {
    const { p, c } = setup();
    hold(p, c, 0, 2);
    key("Escape");
    c.pass(LAND_MS);
    down(p.link(3), 184, 150);
    up(184, 150);
    expect(clicks(p.link(3))).toBe(true);
    await later();
  });

  test("the window losing the keys, or the browser taking the pointer: back too", () => {
    for (const lose of [
      () => win().dispatchEvent(new (win().Event)("blur")),
      () => document.dispatchEvent(pointerEvent("pointercancel", 134, 150)),
    ]) {
      const { p, c, said } = setup();
      hold(p, c, 0, 2);
      lose();
      c.pass(LAND_MS);
      expect(said).toEqual([]);
      expect(left(p)).toEqual(NOTHING);
      for (const run of undo.reverse()) run();
      undo = [];
      for (const el of document.querySelectorAll(".lab-side__scroll")) el.remove();
    }
  });

  test("while one lands or waits for the page, another press holds nothing", () => {
    const { p, c, said } = setup();
    const to = hold(p, c, 0, 2);
    up(to.x, to.y);
    down(p.link(3), 184, 150);
    moveTo(184, 300);
    c.pass(LAND_MS);
    expect(said).toEqual(["move a:1 2"]);
    down(p.link(3), 184, 150);
    moveTo(184, 300);
    expect(p.faces[3]?.hasAttribute("data-lifted")).toBe(false);
  });
});

describe("the page and the hand", () => {
  test("the click that ends a drag is not a click on what is under it, once", async () => {
    const { p, c } = setup();
    const to = hold(p, c, 0, 2);
    up(to.x, to.y);
    expect(clicks(p.link(2))).toBe(false);
    expect(clicks(p.link(2))).toBe(true);
    c.pass(LAND_MS);
    // Let go where no click follows (off the window): the next real click still goes through.
    await later();
    expect(clicks(p.link(1))).toBe(true);
  });

  test("the strip changed under a held face: the drag is dropped; unchanged, it goes on", () => {
    const { p, c, said, drag } = setup();
    hold(p, c, 0, 2);
    drag.settle();
    expect(p.faces[0]?.hasAttribute("data-lifted")).toBe(true);
    p.strip.append(pinItem("a:77"));
    drag.settle();
    expect(left(p)).toEqual(NOTHING);
    up(134, 150);
    c.pass(LAND_MS);
    expect(said).toEqual([]);
  });

  test("the held face gone from the page: nothing of the drag is left", () => {
    const { p, c } = setup();
    hold(p, c, 0, 2);
    p.faces[0]?.remove();
    c.frame();
    expect(left(p)).toEqual(NOTHING);
    expect(c.waiting()).toBe(0);
  });

  test("said and never shown: the hand's arrangement is dropped anyway", async () => {
    const { p, c, said } = setup();
    const to = hold(p, c, 0, 2);
    up(to.x, to.y);
    c.pass(LAND_MS);
    expect(said).toEqual(["move a:1 2"]);
    expect(p.strip.hasAttribute("data-drag")).toBe(true);
    await later(450);
    expect(left(p)).toEqual(NOTHING);
  });

  test("detached: everything is taken off the page and no press is heard", () => {
    const { p, c, said, drag } = setup();
    hold(p, c, 0, 2);
    drag.detach();
    expect(left(p)).toEqual(NOTHING);
    down(p.link(1), 84, 150);
    moveTo(184, 150);
    up(184, 150);
    c.pass(LAND_MS);
    expect(left(p)).toEqual(NOTHING);
    expect(said).toEqual([]);
  });
});
