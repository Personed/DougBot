import { afterEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { placeTimes } from "@/components/whatsapp/bubble-times";

/**
 * Where a text bubble's time goes on a WhatsApp number's conversation (`placeTimes`): on the words' last line where a
 * room as wide as the time fits after them ("Obrigado 17:15"), else under the words. A test's document lays nothing
 * out, so the layout is told here: how wide each time is and how much of the words' last line is free.
 */

/** The words' line height in the told layout. */
const LINE = 20;

interface Told {
  /** The time's width as a browser measures it, a fraction of a pixel included. */
  time: number;
  /** How much of the words' last line is free after its last word. */
  free: number;
  /** How many lines the words take. */
  lines?: number;
}

/** What the page had already written when each measure was taken. */
const reads: { what: "time" | "room"; marks: string[]; rooms: string[] }[] = [];
/** The lines of each bubble's words, as a range over them would give. */
const laid = new Map<Node, DOMRect[]>();
/** What each range over a bubble's words was ended before. */
const ended: Node[] = [];
let ranges: Mock<() => Range> | null = null;

const rect = (top: number, height: number, width = 0) =>
  ({ top, bottom: top + height, height, width, left: 0, right: width, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;

const written = () => ({
  marks: [...document.querySelectorAll<HTMLElement>(".wa-bubble[data-time]")].map((b) => b.dataset.time ?? ""),
  rooms: [...document.querySelectorAll<HTMLElement>(".wa-bubble__room")].map((r) => r.style.width),
});

/** A bubble as the page draws it: the words ending in the time's room, then the time. */
function bubble(words: string, told: Told | null, parts: { time?: boolean; room?: boolean } = {}) {
  const el = document.createElement("div");
  el.className = "wa-bubble";
  if (parts.time !== false) el.dataset.time = "under";
  const text = document.createElement("span");
  text.className = "wa-bubble__text";
  text.append(words);
  const room = document.createElement("span");
  room.className = "wa-bubble__room";
  if (parts.room !== false) text.append(room);
  const meta = document.createElement("span");
  meta.className = "wa-bubble__meta";
  el.append(text, meta);
  if (told) {
    meta.getBoundingClientRect = () => {
      reads.push({ what: "time", ...written() });
      return rect(0, 16, told.time);
    };
    // A room that fits stands on the words' last line, one that doesn't goes to a line of its own under them.
    room.getBoundingClientRect = () => {
      reads.push({ what: "room", ...written() });
      const width = Number.parseFloat(room.style.width);
      const last = ((told.lines ?? 1) - 1) * LINE;
      return rect(width <= told.free ? last + 14 : last + LINE + 14, 1, width);
    };
    laid.set(
      text,
      Array.from({ length: told.lines ?? 1 }, (_, i) => rect(i * LINE, LINE)),
    );
  }
  return el;
}

function listOf(...bubbles: HTMLElement[]) {
  const list = document.createElement("div");
  list.append(...bubbles);
  document.body.append(list);
  return list;
}

/** Ranges that answer with the told lines. `rects: false`: a browser whose ranges can't say where their lines are. */
function tellLines({ rects = true } = {}) {
  ranges = spyOn(document, "createRange").mockImplementation(() => {
    let of: Node | null = null;
    const range = {
      selectNodeContents: (node: Node) => {
        of = node;
      },
      setEndBefore: (node: Node) => {
        ended.push(node);
      },
      ...(rects ? { getClientRects: () => (of ? (laid.get(of) ?? []) : []) } : {}),
    };
    return range as unknown as Range;
  });
}

const marks = (list: HTMLElement) =>
  [...list.querySelectorAll<HTMLElement>(".wa-bubble")].map((b) => b.getAttribute("data-time"));
const roomOf = (el: HTMLElement) => el.querySelector<HTMLElement>(".wa-bubble__room");

afterEach(() => {
  ranges?.mockRestore();
  ranges = null;
  document.body.innerHTML = "";
  laid.clear();
  ended.length = 0;
  reads.length = 0;
});

describe("where a text bubble's time goes", () => {
  test("on the words' last line where a room as wide as the time, 12 after the words, stays on that line", () => {
    tellLines();
    const fits = bubble("Obrigado", { time: 34.2, free: 60 });
    const short = bubble("Combinado, até amanhã então", { time: 34.2, free: 46 });
    const exact = bubble("Três linhas de palavras que acabam com sobra", { time: 34.2, free: 47, lines: 3 });
    const list = listOf(fits, short, exact);
    placeTimes(list);
    // The time's width is rounded up, so a fraction of a pixel never puts it over the last word.
    for (const el of [fits, short, exact]) expect(roomOf(el)?.style.width).toBe("47px");
    // One pixel short of the room and the time goes under the words.
    expect(marks(list)).toEqual(["line", "under", "line"]);
    // The words end before the room: the room is never one of their lines, or every time would "fit".
    expect(ended).toEqual([fits, short, exact].map((el) => roomOf(el) as Node));
  });

  test("the list is laid out twice, never once per bubble: every measure is taken with every bubble written", () => {
    tellLines();
    const list = listOf(
      bubble("um", { time: 30, free: 10 }),
      bubble("dois", { time: 30, free: 100 }),
      bubble("três", { time: 30, free: 10 }),
    );
    placeTimes(list);
    // Every time first, then every room: a time measured between two rooms would lay the list out once per bubble.
    expect(reads.map((r) => r.what)).toEqual(["time", "time", "time", "room", "room", "room"]);
    // Each time is measured as it stands on the line, and no bubble is marked back before the last room is read.
    for (const read of reads) expect(read.marks).toEqual(["line", "line", "line"]);
    for (const read of reads.filter((r) => r.what === "room")) expect(read.rooms).toEqual(["42px", "42px", "42px"]);
    expect(marks(list)).toEqual(["under", "line", "under"]);
  });

  test("it is decided again each time: a narrower or a wider conversation moves the time", () => {
    tellLines();
    const told = { time: 30, free: 100 };
    const el = bubble("Obrigado", told);
    const list = listOf(el);
    placeTimes(list);
    expect(marks(list)).toEqual(["line"]);
    told.free = 20;
    placeTimes(list);
    expect(marks(list)).toEqual(["under"]);
    told.free = 42;
    placeTimes(list);
    expect(marks(list)).toEqual(["line"]);
  });

  test("a bubble with no time to place is left as it is", () => {
    tellLines();
    // A file's caption, a charge: the page gives them no mark and no room.
    const file = bubble("segue o contrato", { time: 30, free: 100 }, { time: false, room: false });
    // Words whose room is missing keep the time under them.
    const bare = bubble("oi", { time: 30, free: 100 }, { room: false });
    const list = listOf(file, bare);
    placeTimes(list);
    expect(marks(list)).toEqual([null, "under"]);
    expect(reads).toEqual([]);
  });

  test("where nothing is laid out every time stays under its words", () => {
    // A test's document: a range over the words has no lines.
    const plain = listOf(bubble("Obrigado", null), bubble("Combinado", null));
    placeTimes(plain);
    expect(marks(plain)).toEqual(["under", "under"]);
    plain.remove();
    // A browser whose ranges can't say where their lines are.
    tellLines({ rects: false });
    const old = listOf(bubble("Obrigado", { time: 30, free: 100 }));
    placeTimes(old);
    expect(marks(old)).toEqual(["under"]);
  });
});
