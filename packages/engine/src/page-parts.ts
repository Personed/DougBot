import { htmlToText } from "@talos/adapters";
import { cutText } from "./format";

/**
 * A long page read in parts (ADR 0109, addendum 2026-12-09): `web_fetch` used to give the first 20,000 characters of
 * a page and nothing after them. A page past that gives its start and a map of its headings with their line numbers,
 * and the same call with `section`, `find` or `lines` reads any part of it. Pure: the page's text in, words out.
 */

/** A heading of the page, at its line (1-based) of the page's text. */
export interface PageHeading {
  line: number;
  level: number;
  title: string;
}

/** What part of a page an agent asks for. */
export interface PagePick {
  section?: string;
  find?: string;
  lines?: string;
}

/** The most a map takes of a long page's answer; the start of the page gets the rest. */
export const MAP_CHARS = 6000;
/** What one `find` gives: its matches, each with the lines around it. */
const FIND_CHARS = 8000;
const FIND_HITS = 20;
/** A matched line longer than this shows the part around its match. */
const HIT_LINE_CHARS = 400;

export const pageLines = (text: string) => text.split("\n");

/** Whether a pick asks for anything. */
export const picksPart = (pick: PagePick) => Boolean(pick.section?.trim() || pick.find?.trim() || pick.lines?.trim());

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[\s ]+/g, " ")
    .trim();

/** A heading as a reader sees it: no anchors (`¶`, `§`, `#`) or link marks around it. */
const cleanTitle = (s: string) =>
  s
    .replace(/\s*\((?:#|https?:)[^)]*\)\s*/g, " ")
    .replace(/[¶§#]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** The headings of an HTML page in order, as `htmlToText` writes their words. */
export function htmlHeadings(html: string): Array<{ level: number; title: string }> {
  const out: Array<{ level: number; title: string }> = [];
  const re = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const title = htmlToText(m[2] ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (title) out.push({ level: Number(m[1]), title });
  }
  return out;
}

/**
 * The HTML's headings at their lines of the text, found in order: a heading the text doesn't show on a line of its
 * own (hidden, or merged into a paragraph) is left out rather than guessed.
 */
export function placeHeadings(lines: string[], headings: Array<{ level: number; title: string }>): PageHeading[] {
  const folded = lines.map(fold);
  const out: PageHeading[] = [];
  let at = 0;
  for (const h of headings) {
    const want = fold(h.title);
    if (!want) continue;
    let found = -1;
    for (let i = at; i < folded.length; i++) {
      const line = folded[i] ?? "";
      if (line === want || (line.startsWith(want) && line.length <= want.length + 12)) {
        found = i;
        break;
      }
    }
    if (found < 0) continue;
    out.push({ line: found + 1, level: h.level, title: cleanTitle(lines[found] ?? h.title) || cleanTitle(h.title) });
    at = found + 1;
  }
  return out;
}

/** Markdown's own headings (`# …`), outside fenced code. */
export function markdownHeadings(lines: string[]): PageHeading[] {
  const out: PageHeading[] = [];
  let fenced = false;
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced) return;
    const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    const title = m ? cleanTitle(m[2] ?? "") : "";
    if (m && title) out.push({ line: i + 1, level: m[1]?.length ?? 1, title });
  });
  return out;
}

/** The headings of a page: the HTML's when it was HTML, else its Markdown's. */
export function pageHeadings(text: string, html?: string | null): PageHeading[] {
  const lines = pageLines(text);
  if (html) {
    const placed = placeHeadings(lines, htmlHeadings(html));
    if (placed.length > 0) return placed;
  }
  return markdownHeadings(lines);
}

/**
 * The map's lines within `max` characters: the deepest level that fits whole, else the top levels' first ones and how
 * many more there are.
 */
export function mapLines(headings: PageHeading[], max = MAP_CHARS): string[] {
  if (headings.length === 0) return [];
  const top = Math.min(...headings.map((h) => h.level));
  const line = (h: PageHeading) => `${h.line}: ${"  ".repeat(Math.max(0, h.level - top))}${cutText(h.title, 120)}`;
  const size = (ls: string[]) => ls.reduce((n, l) => n + l.length + 1, 0);
  for (let depth = 6; depth >= top; depth--) {
    const ls = headings.filter((h) => h.level <= depth).map(line);
    if (size(ls) <= max) return ls;
  }
  const shown: string[] = [];
  const firsts = headings.filter((h) => h.level === top);
  for (const h of firsts) {
    const l = line(h);
    if (size(shown) + l.length + 60 > max) break;
    shown.push(l);
  }
  shown.push(`… and ${firsts.length - shown.length} more headings: ask with \`find\` for the words you want.`);
  return shown;
}

const howToRead = (url: string) =>
  `Read any part of it with web_fetch on the same url and one of: \`section\` (a heading of the map), \`find\` (words to look for) or \`lines\` ("120-180"). Address: ${url}`;

/**
 * A page past `budget` characters: its start and its map, within `budget`. A page that fits is given whole, as
 * before.
 */
export function longPageText(o: {
  url: string;
  text: string;
  headings: PageHeading[];
  budget: number;
  extra?: string;
}): string {
  const extra = o.extra ?? "";
  const body = o.text.trim() || "(the page is empty)";
  if (body.length + extra.length <= o.budget) return `Page: ${o.url}\n${body}${extra}`;
  const lines = pageLines(o.text);
  const map = mapLines(o.headings);
  const mapBlock = map.length > 0 ? `\n\nMap of the page (line: heading):\n${map.join("\n")}` : "";
  const head = (k: number, chars: number) =>
    `Page: ${o.url}\nThis page is long: ${lines.length} lines, ${o.text.length} characters. Shown: lines 1-${k} and ${map.length > 0 ? "the map of its headings" : "nothing more (it has no headings)"}. ${howToRead(o.url)}\n\n${cutText(lines.slice(0, k).join("\n"), chars)}`;
  const room = Math.max(2000, o.budget - mapBlock.length - extra.length - 600);
  let k = 0;
  let used = 0;
  while (k < lines.length && used + (lines[k]?.length ?? 0) + 1 <= room) used += (lines[k++]?.length ?? 0) + 1;
  // One line longer than the room (a minified page): its start.
  if (k === 0) k = 1;
  return `${head(k, room)}${mapBlock}${extra}`;
}

/** "120-180", "120–180", "120" or "120-": the lines asked, inside the page. */
function lineRange(asked: string, total: number): { from: number; to: number } | null {
  const m = /^\s*L?(\d+)\s*(?:[-–—:]|to|até|a)?\s*L?(\d+)?\s*$/i.exec(asked);
  if (!m) return null;
  const from = Math.max(1, Number(m[1]));
  const to = Math.min(total, m[2] ? Number(m[2]) : total);
  if (from > total || to < from) return null;
  return { from, to };
}

/** Lines `from`..`to` within `budget`, and where a cut one stops. */
function linesText(lines: string[], from: number, to: number, budget: number): { text: string; last: number } {
  let used = 0;
  let last = from - 1;
  const out: string[] = [];
  for (let i = from; i <= to; i++) {
    const line = lines[i - 1] ?? "";
    if (out.length > 0 && used + line.length + 1 > budget) break;
    out.push(out.length === 0 ? cutText(line, budget) : line);
    used += line.length + 1;
    last = i;
  }
  return { text: out.join("\n"), last };
}

const under = (headings: PageHeading[], line: number) => {
  let at: PageHeading | null = null;
  for (const h of headings) {
    if (h.line > line) break;
    at = h;
  }
  return at;
};

/** A line around its match, when it is too long to give whole. */
function around(line: string, index: number): string {
  if (line.length <= HIT_LINE_CHARS) return line;
  const start = Math.max(0, index - HIT_LINE_CHARS / 2);
  return `${start > 0 ? "…" : ""}${line.slice(start, start + HIT_LINE_CHARS)}${start + HIT_LINE_CHARS < line.length ? "…" : ""}`;
}

/**
 * The part of a page an agent asked for, within `budget`: a section by its heading, the lines with some words, or a
 * range of lines. What isn't there says what is (the closest headings, or none).
 */
export function pagePart(o: { url: string; text: string; headings: PageHeading[]; pick: PagePick; budget: number }): {
  text: string;
  found: boolean;
} {
  const lines = pageLines(o.text);
  const total = lines.length;
  const tail = (last: number, to: number) =>
    last < to ? `\n\n[Cut at line ${last} of ${to}: continue with lines "${last + 1}-${to}".]` : "";

  if (o.pick.lines?.trim()) {
    const range = lineRange(o.pick.lines, total);
    if (!range) {
      return { found: false, text: `Page: ${o.url}\nNo lines "${o.pick.lines}": it has lines 1-${total}.` };
    }
    const got = linesText(lines, range.from, range.to, o.budget - 200);
    return {
      found: true,
      text: `Page: ${o.url}\nLines ${range.from}-${got.last} of ${total}:\n${got.text}${tail(got.last, range.to)}`,
    };
  }

  if (o.pick.section?.trim()) {
    const want = fold(cleanTitle(o.pick.section));
    const exact = o.headings.find((h) => fold(h.title) === want);
    const within = exact ?? o.headings.find((h) => fold(h.title).includes(want));
    if (!within) {
      const words = want.split(" ").filter((w) => w.length > 2);
      const close = o.headings.filter((h) => words.some((w) => fold(h.title).includes(w))).slice(0, 15);
      const listed = close.length > 0 ? close : o.headings.slice(0, 15);
      return {
        found: false,
        text: `Page: ${o.url}\nNo heading "${o.pick.section}" on this page. ${listed.length > 0 ? `Its headings closest to it:\n${listed.map((h) => `${h.line}: ${h.title}`).join("\n")}` : "It has no headings: use `find` or `lines`."}`,
      };
    }
    const next = o.headings.find((h) => h.line > within.line && h.level <= within.level);
    const to = next ? next.line - 1 : total;
    const got = linesText(lines, within.line, to, o.budget - 200);
    return {
      found: true,
      text: `Page: ${o.url}\nSection "${within.title}", lines ${within.line}-${got.last} of ${total}:\n${got.text}${tail(got.last, to)}`,
    };
  }

  const phrase = fold(o.pick.find ?? "");
  const words = phrase.split(" ").filter((w) => w.length > 1);
  const folded = lines.map(fold);
  const matchAt = (line: string) => {
    if (phrase && line.includes(phrase)) return line.indexOf(phrase);
    return words.length > 1 && words.every((w) => line.includes(w)) ? line.indexOf(words[0] ?? "") : -1;
  };
  const hits: number[] = [];
  folded.forEach((line, i) => {
    if (matchAt(line) >= 0) hits.push(i);
  });
  if (hits.length === 0) {
    return {
      found: false,
      text: `Page: ${o.url}\nNothing on this page says "${o.pick.find}" (${total} lines). Try other words, fewer of them, or read its map.`,
    };
  }
  const blocks: string[] = [];
  let used = 0;
  let shown = 0;
  let lastLine = -2;
  for (const i of hits) {
    if (shown >= FIND_HITS) break;
    const from = Math.max(0, i - 1);
    const to = Math.min(total - 1, i + 1);
    const heading = under(o.headings, i + 1);
    const rows: string[] = [];
    for (let j = Math.max(from, lastLine + 1); j <= to; j++) {
      const raw = lines[j] ?? "";
      const shownLine = j === i ? around(raw, Math.max(0, matchAt(folded[j] ?? ""))) : cutText(raw, 200);
      if (shownLine.trim()) rows.push(`${j + 1}: ${shownLine}`);
    }
    const block = `${heading && heading.line !== i + 1 ? `[under ${heading.line}: ${cutText(heading.title, 80)}]\n` : ""}${rows.join("\n")}`;
    if (used + block.length + 2 > Math.min(FIND_CHARS, o.budget - 300) && shown > 0) break;
    blocks.push(block);
    used += block.length + 2;
    lastLine = to;
    shown++;
  }
  const more = hits.length - shown;
  return {
    found: true,
    text: `Page: ${o.url}\n${hits.length} line${hits.length === 1 ? "" : "s"} of ${total} say "${o.pick.find}"${more > 0 ? ` (the first ${shown} below; ${more} more: narrow the words or read with \`lines\`)` : ""}:\n\n${blocks.join("\n\n")}`,
  };
}
