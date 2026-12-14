import { diffObservations, type ScreenObservation } from "./observation";

/**
 * Reading the same page again (`browser_read`, `person_browser_read`): the agent already holds what it was given
 * last time, so a second read on the same page sends only what changed. Kept per run and page key, in this process
 * only; forgotten when the page changes hands (a person's turn) or the agent goes somewhere else. Whenever the
 * change isn't clearly smaller than the page, or the read was narrowed (`find`, `selector`, `interactive_only`) or
 * asked `full`, the whole page goes as before.
 */

const MAX_DELIVERIES = 500;
/** A read older than this isn't something the agent still has in mind: the whole page again. */
const DELIVERY_TTL_MS = 30 * 60_000;

export interface ReadDeliveries {
  /** The page last given whole (or as a change) to this run under this key, when still fresh. */
  last(runId: string, key: string): ScreenObservation | null;
  remember(runId: string, key: string, page: ScreenObservation): void;
  /** Forget one key of the run, or every key of the run. */
  forget(runId: string, key?: string): void;
}

export function createReadDeliveries(now: () => number = Date.now): ReadDeliveries {
  const pages = new Map<string, ScreenObservation>();
  const id = (runId: string, key: string) => `${runId}\n${key}`;
  return {
    last(runId, key) {
      const page = pages.get(id(runId, key));
      return page && now() - page.at < DELIVERY_TTL_MS ? page : null;
    },
    remember(runId, key, page) {
      const k = id(runId, key);
      pages.delete(k);
      pages.set(k, page);
      while (pages.size > MAX_DELIVERIES) pages.delete(pages.keys().next().value as string);
    },
    forget(runId, key) {
      if (key !== undefined) {
        pages.delete(id(runId, key));
        return;
      }
      for (const k of [...pages.keys()]) if (k.startsWith(`${runId}\n`)) pages.delete(k);
    },
  };
}

/** The same document: scheme and host in any case, no fragment, no trailing slash on the path. */
export function sameDocument(a: string | null, b: string | null): boolean {
  const norm = (url: string | null) => {
    if (!url) return null;
    try {
      const u = new URL(url);
      u.hash = "";
      const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : u.pathname;
      return `${u.protocol}//${u.host.toLowerCase()}${path}${u.search}`;
    } catch {
      return url.replace(/#.*$/, "").replace(/\/+$/, "");
    }
  };
  const x = norm(a);
  return x !== null && x === norm(b);
}

const REF = /\s*\[ref=e\d+\]/g;
/** A line without its element number: the same element read again whose number moved. */
const withoutRef = (line: string) => line.replace(REF, "").trim();

export interface PageDelta {
  /** Lines new on the page. */
  added: string[];
  /** Lines whose element is the same but whose number (or nothing else) changed: the whole new line. */
  changed: string[];
  removed: string[];
  unchanged: number;
}

/**
 * What changed between the page the agent was given and the page now, as lines: an element whose `ref` moved
 * (`e7` → `e9`) on an otherwise identical line is `changed`, given whole, so the agent never acts on a stale number.
 */
export function pageDelta(before: ScreenObservation, after: ScreenObservation): PageDelta {
  const d = diffObservations(before, after);
  const removedByText = new Map<string, number>();
  for (const l of d.removed) removedByText.set(withoutRef(l), (removedByText.get(withoutRef(l)) ?? 0) + 1);
  const pairedText = new Map<string, number>();
  const added: string[] = [];
  const changed: string[] = [];
  for (const l of d.added) {
    const k = withoutRef(l);
    const n = removedByText.get(k) ?? 0;
    if (n > 0 && k !== l.trim()) {
      removedByText.set(k, n - 1);
      pairedText.set(k, (pairedText.get(k) ?? 0) + 1);
      changed.push(l);
    } else added.push(l);
  }
  const removed: string[] = [];
  for (const l of d.removed) {
    const k = withoutRef(l);
    const n = pairedText.get(k) ?? 0;
    if (n > 0) pairedText.set(k, n - 1);
    else removed.push(l);
  }
  return { added, changed, removed, unchanged: after.lines.length - d.added.length };
}

/** The delta as the agent reads it. */
export function deltaText(delta: PageDelta): string {
  const part = (sign: string, lines: string[]) => lines.map((l) => `${sign} ${l.trim()}`).join("\n");
  const blocks = [
    delta.changed.length > 0 ? `Changed (whole line, use these numbers):\n${part("~", delta.changed)}` : "",
    delta.added.length > 0 ? `Added:\n${part("+", delta.added)}` : "",
    delta.removed.length > 0 ? `Gone:\n${part("-", delta.removed)}` : "",
  ].filter(Boolean);
  return blocks.length > 0 ? blocks.join("\n") : "Nothing changed.";
}

export interface ReadChoice {
  /** The page as read now. */
  page: ScreenObservation;
  /** The page's whole text as it would be sent. */
  fullText: string;
  /** What the run was given before on this key, if anything. */
  before: ScreenObservation | null;
  /** `full: true` on the call. */
  full: boolean;
  /** `find`, `selector` or `interactive_only`: a part of the page, never a change against the whole. */
  narrowed: boolean;
}

/** Said before a change, outside the page's own words. */
export const deltaLead = (unchanged: number) =>
  `Unchanged since your last read of this page: ${unchanged} lines (their numbers still hold). Only what changed follows; read with \`full: true\` for the whole page again.`;

/**
 * The change to send instead of the whole page, or null to send the page: only on the same document, not a new page,
 * not asked `full` nor narrowed, and only when strictly shorter than the page. `body` is page text (untrusted).
 */
export function readAsDelta(choice: ReadChoice): { lead: string; body: string; delta: PageDelta } | null {
  const { before, page, fullText } = choice;
  if (!before || choice.full || choice.narrowed) return null;
  if (!sameDocument(before.url, page.url)) return null;
  if (diffObservations(before, page).newPage) return null;
  const delta = pageDelta(before, page);
  const lead = deltaLead(delta.unchanged);
  const body = deltaText(delta);
  return lead.length + body.length < fullText.length ? { lead, body, delta } : null;
}
