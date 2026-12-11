import { type MdBlock, parseMarkdown } from "@talos/client/lib/markdown";

/**
 * Parsed Markdown kept by its source and options: a conversation opened again draws its messages from the blocks
 * already read, instead of parsing every one of them on the switch. `parseMarkdown` is pure and its blocks are never
 * changed by who draws them, so one parse serves every render of the same text.
 *
 * Bounded twice: at most `MARKDOWN_CACHE_MAX` entries and `MARKDOWN_CACHE_CHARS` characters of source, the least
 * recently read leaving first; a source longer than `MARKDOWN_CACHE_LONGEST` (a long document, read once) is parsed and
 * never kept.
 */
export const MARKDOWN_CACHE_MAX = 800;
export const MARKDOWN_CACHE_CHARS = 2_000_000;
export const MARKDOWN_CACHE_LONGEST = 40_000;

export interface MarkdownParseOptions {
  breaks?: boolean;
  details?: boolean;
  answers?: boolean;
}

interface Kept {
  blocks: MdBlock[];
  /** When it was last read: the smallest leaves first. */
  at: number;
}

/**
 * One map per combination of options, keyed by the source itself: the message's own string, whose hash the engine
 * keeps, so a hit never copies or hashes the text again.
 */
const cache = new Map<number, Map<string, Kept>>();
let size = 0;
let chars = 0;
let clock = 0;

const flagsOf = (o: MarkdownParseOptions) => (o.breaks ? 1 : 0) | (o.details ? 2 : 0) | (o.answers ? 4 : 0);

/** Drops the least recently read parse, across the options' maps. */
function dropOldest() {
  let from: Map<string, Kept> | null = null;
  let key: string | null = null;
  let at = Number.POSITIVE_INFINITY;
  for (const kept of cache.values()) {
    // Each map is in the order its parses were last read (a hit moves its entry to the end): its first is its oldest.
    const first = kept.entries().next().value;
    if (first && first[1].at < at) {
      at = first[1].at;
      from = kept;
      key = first[0];
    }
  }
  if (!from || key === null) return false;
  from.delete(key);
  size -= 1;
  chars -= key.length;
  return true;
}

export function parseMarkdownCached(source: string, options: MarkdownParseOptions = {}): MdBlock[] {
  if (source.length > MARKDOWN_CACHE_LONGEST)
    return parseMarkdown(source, { breaks: options.breaks, details: options.details, answers: options.answers });
  const flags = flagsOf(options);
  let kept = cache.get(flags);
  if (!kept) {
    kept = new Map();
    cache.set(flags, kept);
  }
  const hit = kept.get(source);
  if (hit) {
    // Read again: to the end of its map's order, the last to leave.
    kept.delete(source);
    hit.at = ++clock;
    kept.set(source, hit);
    return hit.blocks;
  }
  const blocks = parseMarkdown(source, { breaks: options.breaks, details: options.details, answers: options.answers });
  kept.set(source, { blocks, at: ++clock });
  size += 1;
  chars += source.length;
  while ((size > MARKDOWN_CACHE_MAX || chars > MARKDOWN_CACHE_CHARS) && dropOldest()) {}
  return blocks;
}

/** How many parses are kept, and their sources' characters: for the tests of its bounds. */
export const markdownCacheStats = () => ({ size, chars });

export function clearMarkdownCache() {
  cache.clear();
  size = 0;
  chars = 0;
}
