import { describe, expect, test } from "bun:test";
import { htmlToText } from "@talos/adapters";
import {
  htmlHeadings,
  longPageText,
  mapLines,
  markdownHeadings,
  pageHeadings,
  pagePart,
  placeHeadings,
} from "../src/page-parts";
import { ReadPages } from "../src/web-tools";

// ADR 0109, addendum 2026-12-09: a long page read in parts, its start and map first.

const filler = (n: number, tag: string) =>
  Array.from(
    { length: n },
    (_, i) => `<p>${tag} paragraph ${i} with ordinary words that say nothing in particular.</p>`,
  ).join("");

/** About 60,000 characters of text, the one fact in its last section. */
const LONG_HTML = `<h1>Guide</h1>${filler(250, "intro")}<h2>Setup</h2>${filler(250, "setup")}<h2>Limits <a href="#limits">¶</a></h2><h3>Request size</h3>${filler(150, "limit")}<p>The largest request accepted is 7341 kilobytes.</p><h2>Changelog</h2>${filler(20, "log")}`;

describe("headings", () => {
  test("an HTML page's headings, at their lines of its text", () => {
    const text = htmlToText(LONG_HTML);
    const lines = text.split("\n");
    const placed = placeHeadings(lines, htmlHeadings(LONG_HTML));
    expect(placed.map((h) => [h.level, h.title])).toEqual([
      [1, "Guide"],
      [2, "Setup"],
      [2, "Limits"],
      [3, "Request size"],
      [2, "Changelog"],
    ]);
    for (const h of placed) expect(lines[h.line - 1]).toContain(h.title);
  });

  test("Markdown's own, never inside fenced code", () => {
    const md = "# A\ntext\n```\n# not a heading\n```\n## B ##\n";
    expect(markdownHeadings(md.split("\n"))).toEqual([
      { line: 1, level: 1, title: "A" },
      { line: 6, level: 2, title: "B" },
    ]);
    expect(pageHeadings(md)).toHaveLength(2);
  });

  test("a map too long for its room keeps the top levels, then says how many more", () => {
    const many = Array.from({ length: 2000 }, (_, i) => ({ line: i + 1, level: 2, title: `Method number ${i}` }));
    const map = mapLines(many, 2000);
    expect(map.join("\n").length).toBeLessThanOrEqual(2000);
    expect(map.at(-1)).toContain("more headings");
    const deep = [
      ...Array.from({ length: 20 }, (_, i) => ({ line: i * 10 + 1, level: 1, title: `Chapter ${i}` })),
      ...Array.from({ length: 900 }, (_, i) => ({ line: i * 10 + 2, level: 3, title: `Detail ${i}` })),
    ].sort((a, b) => a.line - b.line);
    expect(mapLines(deep, 2000).every((l) => !l.includes("Detail"))).toBe(true);
  });
});

describe("a long page", () => {
  const text = htmlToText(LONG_HTML);
  const headings = pageHeadings(text, LONG_HTML);
  const url = "https://docs.example.com/guide";

  test("a page that fits is given whole, exactly as before", () => {
    expect(longPageText({ url, text: "Olá\n\nMundo", headings: [], budget: 20_000 })).toBe(
      `Page: ${url}\nOlá\n\nMundo`,
    );
  });

  test("past the budget: its start and its map within it, and how to read the rest", () => {
    expect(text.length).toBeGreaterThan(40_000);
    const out = longPageText({ url, text, headings, budget: 20_000 });
    expect(out.length).toBeLessThanOrEqual(20_000);
    expect(out).toContain("This page is long");
    expect(out).toContain("`section`");
    const limits = headings.find((h) => h.title === "Limits");
    expect(out).toMatch(new RegExp(`\\n${limits?.line}: +Limits\\n`));
    expect(out).not.toContain("7341");
  });

  test("a section by its heading, to the next one of its level", () => {
    const part = pagePart({ url, text, headings, pick: { section: "limits" }, budget: 20_000 });
    expect(part.found).toBe(true);
    expect(part.text).toContain("7341 kilobytes");
    expect(part.text).not.toContain("log paragraph");
  });

  test("words: each line with its number and the heading it is under", () => {
    const part = pagePart({ url, text, headings, pick: { find: "LARGEST request" }, budget: 20_000 });
    const line = text.split("\n").findIndex((l) => l.includes("7341")) + 1;
    expect(part.text).toContain(`${line}: The largest request accepted is 7341 kilobytes.`);
    expect(part.text).toContain("[under");
    expect(part.text).toContain("Request size");
  });

  test("words in any order on one line, and accents don't matter", () => {
    expect(
      pagePart({ url, text: "Preço máximo: 10", headings: [], pick: { find: "maximo preco" }, budget: 9000 }).found,
    ).toBe(true);
  });

  test("lines by their numbers, cut at the budget with where to go on", () => {
    const part = pagePart({ url, text, headings, pick: { lines: "1-5000" }, budget: 5000 });
    expect(part.text.length).toBeLessThanOrEqual(5000);
    expect(part.text).toMatch(/continue with lines "\d+-\d+"/);
    expect(pagePart({ url, text, headings, pick: { lines: "999999" }, budget: 5000 }).found).toBe(false);
  });

  test("what isn't there says what is", () => {
    const none = pagePart({ url, text, headings, pick: { section: "Pricing limits" }, budget: 20_000 });
    expect(none.found).toBe(false);
    expect(none.text).toContain("Limits");
    expect(pagePart({ url, text, headings, pick: { find: "zebra" }, budget: 20_000 }).found).toBe(false);
  });
});

describe("pages kept for their parts", () => {
  const page = (body: string) => ({ url: "https://a.example.com/", status: 200, body, headings: [], media: "" });

  test("by workspace and address, until they expire", () => {
    let now = 0;
    const kept = new ReadPages(1000, 1_000_000, () => now);
    kept.set("o1", ["https://a.example.com/x", "https://a.example.com/"], page("text"));
    expect(kept.get("o1", "https://a.example.com/x")?.body).toBe("text");
    expect(kept.get("o2", "https://a.example.com/x")).toBeNull();
    now = 2000;
    expect(kept.get("o1", "https://a.example.com/x")).toBeNull();
  });

  test("the oldest go first past the room", () => {
    const kept = new ReadPages(60_000, 10);
    kept.set("o", ["https://a.example.com/1"], page("123456"));
    kept.set("o", ["https://a.example.com/2"], page("abcdef"));
    expect(kept.get("o", "https://a.example.com/1")).toBeNull();
    expect(kept.get("o", "https://a.example.com/2")?.body).toBe("abcdef");
  });
});
