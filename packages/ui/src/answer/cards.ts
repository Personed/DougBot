/**
 * Rich answers (docs/adr/doug-0054-rich-answers.md): what a search found, numbered, and the lines an agent writes in
 * its reply to show it. The same on the server (which collects the cards a reply names into `meta.cards`) and in the
 * apps (which draw them where the line is, while the reply is still being written and once it is posted).
 *
 * A line of its own, in the reply's Markdown:
 * - `::card[w2]`: one result as a card (a place: photo, name, rating, address, price; a page: its picture, title, site).
 * - `::map[p1,p3]`: places on a map, each pin with its rating.
 * - `::images[i1,i2,i3]`: pictures in a row.
 *
 * Ids come from the tools' results: `w` web pages (`web_search`), `p` places (`place_search`), `i` pictures
 * (`image_search`), then a number counted per run.
 *
 * Any other line in that shape (`::block[<id>]`, which a small model writes after showing a block, or a `::card` of no
 * result) draws nothing, so it never shows as words (`withoutStrayDirectives`).
 */

export type AnswerCardKind = "page" | "place" | "image";

export interface AnswerCard {
  id: string;
  kind: AnswerCardKind;
  title: string;
  /** The page it opens (a place: its map page, or its site). */
  url: string | null;
  /** The site's host, shown under a page's title and in "Fontes". */
  site?: string | null;
  /** A page's snippet, a place's own words. */
  text?: string | null;
  /**
   * Where its picture comes from, read only by the server (`answer-images`): an https address, or `gplaces:<name>` (a
   * Google Places photo, whose address needs the server's key). The apps never load it themselves: they ask the server.
   */
  image?: string | null;
  /** A place's facts. */
  address?: string | null;
  rating?: number | null;
  reviews?: number | null;
  /** As the source writes it ("R$ 340,00", "$$"). */
  price?: string | null;
  lat?: number | null;
  lng?: number | null;
  phone?: string | null;
  website?: string | null;
  open?: boolean | null;
  /** A picture's size and credit. */
  width?: number | null;
  height?: number | null;
  credit?: string | null;
}

export type AnswerDirective = { kind: "card" | "map" | "images"; refs: string[] };

/** The most refs one line takes (a map of 12 pins, a row of 12 pictures). */
export const ANSWER_REFS_MAX = 12;
/** The most cards a message keeps in `meta.cards`. */
export const ANSWER_CARDS_MAX = 40;

const DIRECTIVE = /^\s*::(card|map|images)\[([^\]\n]{0,200})\]\s*$/;
const REF = /^[wpi]\d{1,4}$/;
/** A line made only of `::name[…]` marks, closed or cut before they closed, alone or as a list item. */
const SHAPED = /^\s*(?:[-*+]\s+)?(?:(?:::[a-z][a-z0-9_-]{0,30}\[[^\]\n]*\]\s*)+|::[a-z][a-z0-9_-]{0,30}\[[^\]\n]*)$/i;
/** Such a line still being typed: `:`, `::card`, `::artifact[01a2`. */
const HALF_TYPED = /^\s*:(:([a-z][a-z0-9_-]{0,30}(\[[^\]\n]*)?)?)?$/i;
/** A fenced code block's first and last lines, as `parseMarkdown` reads them. */
const FENCE_OPEN = /^\s*```[^`]*$/;
const FENCE_CLOSE = /^\s*```\s*$/;

/** A line that is a directive, or null. Refs that aren't ids are dropped; a line with none is no directive. */
export function parseAnswerDirective(line: string): AnswerDirective | null {
  const m = DIRECTIVE.exec(line);
  if (!m) return null;
  const refs = [
    ...new Set(
      (m[2] ?? "")
        .split(/[\s,]+/)
        .map((r) => r.trim().toLowerCase())
        .filter((r) => REF.test(r)),
    ),
  ].slice(0, ANSWER_REFS_MAX);
  return refs.length ? { kind: m[1] as AnswerDirective["kind"], refs } : null;
}

/** A line in an answer line's shape that draws nothing: not one of ours, or one with no result's id. */
export const isStrayDirective = (line: string) => SHAPED.test(line) && !parseAnswerDirective(line);

/** The text without the lines `drop` names, fenced code left as written; a blank line each leaves doubled goes too. */
function dropLines(text: string, drop: (line: string) => boolean): string {
  const out: string[] = [];
  let fence = false;
  let gap = false;
  for (const line of text.split("\n")) {
    const doubled = gap && !line.trim();
    gap = false;
    if (doubled) continue;
    if (fence) fence = !FENCE_CLOSE.test(line);
    else if (FENCE_OPEN.test(line)) fence = true;
    else if (drop(line)) {
      gap = out.length === 0 || !out.at(-1)?.trim();
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

/** An agent's words without the lines in an answer line's shape that draw nothing: what a person reads. */
export function withoutStrayDirectives(text: string): string {
  if (!text.includes("::")) return text;
  const kept = dropLines(text, isStrayDirective);
  return kept === text ? text : kept.replace(/^\n+|\s+$/g, "");
}

/** Every id the text's directives name, in order, once. */
export function answerRefs(text: string): string[] {
  const out = new Set<string>();
  if (!text.includes("::")) return [];
  for (const line of text.split("\n")) {
    const d = parseAnswerDirective(line);
    if (d) for (const r of d.refs) out.add(r);
  }
  return [...out];
}

/**
 * The text without its directive lines, for where no card can be drawn (a notification, a preview, an email, a
 * WhatsApp message): a card's line would read as noise.
 */
export function withoutAnswerDirectives(text: string): string {
  if (!text.includes("::")) return text;
  return dropLines(text, (line) => parseAnswerDirective(line) !== null || isStrayDirective(line))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The text with each card's line as words (its name in bold, address, rating, price and link) and the map's and
 * pictures' lines left out: a reply where no card is drawn (a WhatsApp message) still says what the cards showed.
 */
export function answerCardsAsText(text: string, cards: readonly AnswerCard[] | null | undefined): string {
  if (!text.includes("::")) return text;
  const byId = new Map((cards ?? []).map((c) => [c.id, c]));
  const out: string[] = [];
  for (const line of withoutStrayDirectives(text).split("\n")) {
    const d = parseAnswerDirective(line);
    if (!d) {
      out.push(line);
      continue;
    }
    if (d.kind !== "card") continue;
    for (const id of d.refs) {
      const c = byId.get(id);
      if (!c) continue;
      const facts = [
        c.address,
        c.rating != null ? `★ ${c.rating}${c.reviews != null ? ` (${c.reviews})` : ""}` : null,
        c.price,
      ].filter(Boolean);
      out.push(`**${c.title}**${facts.length ? ` · ${facts.join(" · ")}` : ""}${c.url ? `\n${c.url}` : ""}`);
    }
  }
  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * What a reply being written shows now: a directive line still being written (`::car`, `::card[w`) waits until it
 * ends, so a half line never shows as text and then turns into a card. One that ends drawing nothing never shows.
 */
export function shownWhileWriting(text: string): string {
  const cut = text.lastIndexOf("\n");
  const last = text.slice(cut + 1);
  const waits = (HALF_TYPED.test(last) && last.trim()) || isStrayDirective(last);
  const shown = waits ? text.slice(0, cut + 1) : text;
  return shown.includes("::") ? dropLines(shown, isStrayDirective) : shown;
}

/** A page's host without `www.`, or null. */
export function siteOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

/**
 * The sources of a reply ("Fontes"): the sites of the cards it shows and of the search results it links to, once
 * each, in order.
 */
export interface AnswerSource {
  site: string;
  url: string;
  title: string;
}

export const ANSWER_SOURCES_MAX = 8;

/** How a rating shows: "4,6" in Portuguese, "4.6" in English. */
export function ratingText(rating: number, language: string): string {
  return rating.toLocaleString(language, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

/** "2.830" / "2,830": how many reviews. */
export function reviewsText(reviews: number, language: string): string {
  return reviews.toLocaleString(language);
}
