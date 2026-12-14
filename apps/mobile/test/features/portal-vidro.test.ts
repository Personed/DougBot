import { describe, expect, test } from "bun:test";
import type { PortalColumn } from "@talos/client";
import { outsideWeek, weekMoveFor } from "@talos/client/lib/portal-week";
import {
  approvedShare,
  boxDay,
  contrast,
  dueSoon,
  glassBoardPaint,
  latestAnswers,
  listSpan,
  monthCells,
  shortDay,
  spanWords,
  stageDot,
  todayYmd,
  weekMoveOf,
} from "../../src/features/portal/model";
import { appColors } from "../../src/ui/palette";

const STAGES: PortalColumn[] = ["todo", "doing", "approval", "adjusting", "approved", "scheduled", "posted"];
const counts = (over: Partial<Record<PortalColumn, number>> = {}) => ({
  todo: 0,
  doing: 0,
  approval: 0,
  adjusting: 0,
  approved: 0,
  scheduled: 0,
  posted: 0,
  ...over,
});

describe("the redesign's portal board (docs/adr/doug-0057-redesign-vidro-celular.md)", () => {
  test("the cards are solid steps under the theme's words, in both themes", () => {
    for (const dark of [false, true]) {
      const p = glassBoardPaint(dark);
      const words = appColors(dark ? "dark" : "light");
      expect(p.board).toBe("transparent");
      for (const bg of [p.card, p.cardTop]) {
        expect(contrast(words.ink, bg)).toBeGreaterThanOrEqual(7);
        expect(contrast(words.muted, bg)).toBeGreaterThanOrEqual(4.5);
      }
      // The "soon" date badge carries ink words.
      expect(contrast("#0A0A0A", p.dueSoon)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("stage dots use only the brand's colors (no blue, violet or teal) and differ from the card", () => {
    for (const dark of [false, true]) {
      const card = glassBoardPaint(dark).card;
      for (const stage of STAGES) {
        const hex = stageDot(stage, dark);
        const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
        // Greys and silvers (blue at most a touch over red and green) or the lime family: never a blue, violet or teal.
        expect(b - Math.max(r, g)).toBeLessThanOrEqual(12);
        expect(g >= b - 12).toBe(true);
        expect(contrast(hex, card)).toBeGreaterThan(1.1);
      }
    }
    // What the client sent back reads as plain ink against the lime of what waits on them.
    expect(stageDot("adjusting", true)).toBe("#FFFFFF");
    expect(stageDot("adjusting", false)).toBe("#0D0E0C");
  });

  test("a post date is soon today and the next two days, never once posted or past", () => {
    expect(dueSoon("2026-12-03", "2026-12-03", "approval")).toBe(true);
    expect(dueSoon("2026-12-05T10:00", "2026-12-03", "doing")).toBe(true);
    expect(dueSoon("2026-12-06", "2026-12-03", "doing")).toBe(false);
    expect(dueSoon("2026-12-02", "2026-12-03", "doing")).toBe(false);
    expect(dueSoon("2026-12-03", "2026-12-03", "posted")).toBe(false);
    expect(dueSoon(null, "2026-12-03", "todo")).toBe(false);
  });

  test("a list's head says its days, from its cards", () => {
    expect(listSpan([{ postOn: "2026-12-07" }, { postOn: null }, { postOn: "2026-12-01T10:00" }])).toEqual({
      from: "2026-12-01",
      to: "2026-12-07",
    });
    expect(listSpan([{ postOn: null }])).toBeNull();
    expect(shortDay("pt-BR", "2026-12-03")).toBe("3 dez");
    expect(shortDay("en", "2026-12-03")).toBe("Dec 3");
    expect(spanWords("pt-BR", "2026-12-01", "2026-12-07")).toBe("1–7 dez");
    expect(spanWords("pt-BR", "2026-11-28", "2026-12-04")).toBe("28 nov – 4 dez");
    expect(spanWords("pt-BR", "2026-12-03", "2026-12-03")).toBe("3 dez");
  });

  // A list's own week decides, never its cards' dates (docs/adr/doug-0057-redesign-vidro-celular.md, addendum
  // 2026-11-22). The seed's weeks run Thursday to Monday: 3–7, 10–14 and 17–21 Dec 2026.
  const week1 = { from: "2026-12-03", to: "2026-12-07" };
  const week2 = { from: "2026-12-10", to: "2026-12-14" };
  const week3 = { from: "2026-12-17", to: "2026-12-21" };
  const card = { id: "c", date: "2026-12-05", postOn: "2026-12-05", item: null, done: false, material: false };

  test("a card carried to another week's list goes out on the same weekday of that week, at the same time", () => {
    // The mockups' "5 dez → 12 dez": a Saturday carried to the week of 10 to 14 Dec is that week's Saturday.
    expect(weekMoveOf(card, week2)).toBe("2026-12-12");
    expect(weekMoveOf({ ...card, date: "2026-12-05T10:00" }, week2)).toBe("2026-12-12T10:00");
    // Back a week, two weeks ahead, across a year.
    expect(weekMoveOf({ ...card, date: "2026-12-12" }, week1)).toBe("2026-12-05");
    expect(weekMoveOf(card, week3)).toBe("2026-12-19");
    expect(weekMoveOf({ ...card, date: "2026-12-29" }, { from: "2027-01-04", to: "2027-01-08" })).toBe("2027-01-05");
    // A weekday the list's week doesn't have (Wednesday, in a Thursday-to-Monday week): its nearest day.
    expect(weekMoveOf({ ...card, date: "2026-12-09" }, week3)).toBe("2026-12-17");
  });

  test("a card with no date yet takes the list's own first working day, from its week", () => {
    const undated = { ...card, date: null, postOn: null };
    // Thursday to Monday: the first working day is its Thursday, never the calendar Monday before it.
    expect(weekMoveOf(undated, week2)).toBe("2026-12-10");
    // A week starting on a Saturday: its Monday.
    expect(weekMoveOf(undated, { from: "2026-12-12", to: "2026-12-18" })).toBe("2026-12-14");
    // A list with no week says nothing.
    expect(weekMoveOf(undated, null)).toBeNull();
  });

  test("a card already with the client keeps its date and says so; another moved after it still moves", () => {
    // QA's repro: "Natal no Café Aurora" (sent, 10 Dec) into Semana 3, then "Enquete" (12 Dec) into Semana 3.
    const natal = { ...card, id: "natal", date: "2026-12-10", postOn: "2026-12-10", item: "post-1" };
    expect(weekMoveFor(natal, week3)).toEqual({ kind: "kept", day: "2026-12-10" });
    expect(outsideWeek(natal, week3)).toBe(true);
    expect(outsideWeek(natal, week2)).toBe(false);
    const enquete = { ...card, id: "enquete", date: "2026-12-12", postOn: "2026-12-12" };
    expect(weekMoveFor(enquete, week3)).toEqual({ kind: "moved", date: "2026-12-19" });
  });

  test("a card keeps its date in its own week, without a list week, in words, finished or a material", () => {
    expect(weekMoveOf(card, week1)).toBeNull();
    expect(weekMoveOf(card, null)).toBeNull();
    expect(weekMoveOf({ ...card, date: "semana que vem", postOn: null }, week2)).toBeNull();
    expect(weekMoveOf({ ...card, done: true }, week2)).toBeNull();
    expect(weekMoveOf({ ...card, material: true }, week2)).toBeNull();
    // Sent to the client: not moved (`weekMoveFor` says it is kept).
    expect(weekMoveOf({ ...card, item: "post-1" }, week2)).toBeNull();
  });

  test("a card's editor says its days with the weekday and the hour as people say it", () => {
    expect(boxDay("pt-BR", "2026-12-03T10:00")).toBe("qui 3 dez · 10h");
    expect(boxDay("pt-BR", "2026-12-03T10:30")).toBe("qui 3 dez · 10h30");
    expect(boxDay("pt-BR", "2026-12-01")).toBe("ter 1 dez");
    expect(boxDay("en", "2026-12-03T15:30")).toBe("Thu Dec 3 · 3:30pm");
    expect(boxDay("en", "2026-12-03T00:00")).toBe("Thu Dec 3 · 12am");
    expect(boxDay("pt-BR", "semana que vem")).toBe("semana que vem");
  });

  test("a month's calendar is whole weeks from Monday", () => {
    // December 2026 starts on a Tuesday.
    const cells = monthCells(2026, 11);
    expect(cells.length % 7).toBe(0);
    expect(cells[0]).toEqual({ ymd: "2026-11-30", day: 30, inMonth: false });
    expect(cells[1]).toEqual({ ymd: "2026-12-01", day: 1, inMonth: true });
    expect(cells.filter((c) => c.inMonth).length).toBe(31);
    expect(todayYmd(new Date(2026, 0, 5))).toBe("2026-01-05");
  });

  test("a client's ring is what it approved, scheduled or saw posted, of all its posts", () => {
    expect(approvedShare(undefined)).toBe(0);
    expect(approvedShare({ counts: counts() })).toBe(0);
    expect(approvedShare({ counts: counts({ approved: 2, scheduled: 1, posted: 1, approval: 1 }) })).toBe(0.8);
  });

  test("the answers waiting are the posts sent back with words, newest first", () => {
    const e = (id: string, stage: PortalColumn, note: string | null, updatedAt: number) => ({
      id,
      stage,
      note,
      updatedAt,
    });
    const got = latestAnswers([
      e("a", "adjusting", "Verde claro?", 10),
      e("b", "adjusting", "  ", 30),
      e("c", "approval", "ok", 40),
      e("d", "adjusting", "Logo maior", 20),
    ]);
    expect(got.map((x) => x.id)).toEqual(["d", "a"]);
  });
});

test("the harness board has its lists' weeks: the heads say their range and the held card says 5 dez → 12 dez", async () => {
  const { BOARD_FIXTURES } = await import("../../harness/areas/board");
  const plan = BOARD_FIXTURES[0]?.body as {
    lists: { id: string; week?: { from: string; to: string } | null; cards: { id: string; date: string | null }[] }[];
  };
  const [one, two] = plan.lists;
  expect(one?.week).toEqual({ from: "2026-12-03", to: "2026-12-07" });
  expect(two?.week).toEqual({ from: "2026-12-10", to: "2026-12-14" });
  const jeitos = one?.cards.find((c) => c.id === "pc-2");
  if (!jeitos) throw new Error("no card");
  expect(weekMoveOf({ ...jeitos, postOn: jeitos.date, item: null, done: false, material: false }, two?.week)).toBe(
    "2026-12-12",
  );
});
