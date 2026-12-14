import { ValidationError } from "./errors";
import {
  HIDDEN_INSTRUCTIONS_CUE,
  type HiddenInstructions,
  mergeHiddenHosts,
  screenHtmlPage,
  screenPageText,
} from "./hidden-instructions";
import { untrustedBlock } from "./untrusted";

/**
 * A web page a person sent along with a message from the browser extension (docs/adr/doug-0078-browser-extension.md)
 * or from visual annotation mode (docs/adr/doug-0087-browser-annotation-mode.md): the tab open beside the
 * conversation or an agent's live browser view, with optional pinned element annotations. Stored as `meta.page`; the
 * agent reads it under the message (`pageRefLine`), every DOM-originated field inside an `<external_data>` block,
 * while the person's own pin notes stay outside as trusted author words.
 */
export interface PageViewport {
  width: number;
  height: number;
  dpr?: number;
}

export interface PageAnnotationRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageAnnotationFrameworkSource {
  file: string;
  line?: number;
  col?: number;
}

export const ANNOTATION_FRAMEWORKS = [
  "react",
  "vue",
  "svelte",
  "angular",
  "solid",
  "web-component",
  "unknown",
] as const;
export type AnnotationFrameworkKind = (typeof ANNOTATION_FRAMEWORKS)[number];

export interface PageAnnotationFramework {
  kind?: AnnotationFrameworkKind;
  component?: string;
  ancestors?: string[];
  source?: PageAnnotationFrameworkSource;
}

export const ANNOTATION_STYLE_KEYS = [
  "color",
  "backgroundColor",
  "fontSize",
  "fontFamily",
  "display",
  "position",
  "padding",
  "margin",
  "borderRadius",
] as const;

export type AnnotationStyleKey = (typeof ANNOTATION_STYLE_KEYS)[number];
export type PageAnnotationStyles = Partial<Record<AnnotationStyleKey, string>>;

export interface PageAnnotation {
  /** 1-based pin index matching the badge drawn on the annotated screenshot (`#1`..`#10`). */
  index: number;
  /** What the person wrote for this pin (trusted author note; may be empty). */
  note: string;
  tag: string;
  id?: string;
  classes?: string[];
  role?: string;
  accessibleName?: string;
  dataTestId?: string;
  selector: string;
  ancestorChain?: string[];
  text?: string;
  outerHtmlSnippet?: string;
  rect: PageAnnotationRect;
  styles?: PageAnnotationStyles;
  framework?: PageAnnotationFramework;
}

export interface PageRef {
  url: string;
  title: string;
  /** What the person had selected on the page. */
  selection?: string;
  /** The page's readable text, cut to `PAGE_LIMITS.text`. */
  text?: string;
  /** Viewport dimensions (CSS pixels) when visual annotations were captured. */
  viewport?: PageViewport;
  /** Pinned visual element annotations (at most `PAGE_LIMITS.maxAnnotations`). */
  annotations?: PageAnnotation[];
}

export interface PageRefInput {
  url: string;
  title?: string;
  selection?: string;
  text?: string;
  viewport?: PageViewport;
  annotations?: PageAnnotation[];
}

export const PAGE_LIMITS = {
  url: 2048,
  title: 300,
  selection: 4000,
  text: 30_000,
  maxAnnotations: 10,
  note: 1000,
  tag: 64,
  id: 200,
  maxClasses: 20,
  className: 120,
  role: 64,
  accessibleName: 300,
  dataTestId: 200,
  selector: 500,
  maxAncestors: 12,
  ancestor: 160,
  elementText: 500,
  outerHtmlSnippet: 1200,
  styleValue: 160,
  frameworkComponent: 160,
  maxFrameworkAncestors: 10,
  frameworkFile: 400,
} as const;

/** The longest piece of the page's text the agent reads under the message (the rest is cut with a note). */
const PAGE_TEXT_IN_CONTEXT = 12_000;
/** The longest per-annotation DOM payload handed to the model inside `<external_data>`. */
const ANNOTATION_CONTEXT_MAX = 3500;

const FRAMEWORK_SET: ReadonlySet<string> = new Set(ANNOTATION_FRAMEWORKS);

const cut = (value: unknown, max: number): string | undefined => {
  if (typeof value !== "string") return undefined;
  const v = value.trim();
  return v ? v.slice(0, max) : undefined;
};

const cutList = (value: unknown, maxItems: number, maxLen: number): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    const s = cut(item, maxLen);
    if (s) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out.length > 0 ? out : undefined;
};

const finiteNumber = (value: unknown, min: number, max: number, decimals = 1): number | null => {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const clamped = Math.min(max, Math.max(min, value));
  if (decimals === 0) return Math.round(clamped);
  const f = 10 ** decimals;
  return Math.round(clamped * f) / f;
};

const positiveInt = (value: unknown, max = 1_000_000): number | undefined => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined;
  return Math.min(max, Math.floor(value));
};

/**
 * Strips `value="..."` / `value='...'` / `value=...` attributes from `<input ...>` tags inside an outerHTML snippet
 * as server-side defense in depth so credentials or form values never persist in `meta.page` or reach a model.
 */
export function sanitizeOuterHtmlSnippet(raw: string): string {
  return raw.replace(/<input\b[^>]*>/gi, (tag) =>
    tag.replace(/\s+value\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, ' value="[redacted]"'),
  );
}

function cleanViewport(raw: unknown): PageViewport | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const v = raw as Record<string, unknown>;
  const width = finiteNumber(v.width, 1, 100_000, 0);
  const height = finiteNumber(v.height, 1, 100_000, 0);
  if (width === null || height === null) return undefined;
  const dpr = finiteNumber(v.dpr, 0.1, 10, 2);
  return { width, height, ...(dpr !== null ? { dpr } : {}) };
}

function cleanStyles(raw: unknown): PageAnnotationStyles | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const s = raw as Record<string, unknown>;
  const out: PageAnnotationStyles = {};
  let any = false;
  for (const key of ANNOTATION_STYLE_KEYS) {
    const val = cut(s[key], PAGE_LIMITS.styleValue);
    if (val) {
      out[key] = val;
      any = true;
    }
  }
  return any ? out : undefined;
}

function cleanFramework(raw: unknown): PageAnnotationFramework | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const f = raw as Record<string, unknown>;
  const kind =
    typeof f.kind === "string" && FRAMEWORK_SET.has(f.kind) ? (f.kind as AnnotationFrameworkKind) : undefined;
  const component = cut(f.component, PAGE_LIMITS.frameworkComponent);
  const ancestors = cutList(f.ancestors, PAGE_LIMITS.maxFrameworkAncestors, PAGE_LIMITS.frameworkComponent);
  let source: PageAnnotationFrameworkSource | undefined;
  if (f.source && typeof f.source === "object" && !Array.isArray(f.source)) {
    const src = f.source as Record<string, unknown>;
    const file = cut(src.file, PAGE_LIMITS.frameworkFile);
    if (file) {
      const line = positiveInt(src.line);
      const col = positiveInt(src.col);
      source = { file, ...(line !== undefined ? { line } : {}), ...(col !== undefined ? { col } : {}) };
    }
  }
  if (!kind && !component && !ancestors && !source) return undefined;
  return {
    ...(kind ? { kind } : {}),
    ...(component ? { component } : {}),
    ...(ancestors ? { ancestors } : {}),
    ...(source ? { source } : {}),
  };
}

function cleanRect(raw: unknown): PageAnnotationRect | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const x = finiteNumber(r.x, -100_000, 100_000, 1);
  const y = finiteNumber(r.y, -100_000, 100_000, 1);
  const width = finiteNumber(r.width, 0, 100_000, 1);
  const height = finiteNumber(r.height, 0, 100_000, 1);
  if (x === null || y === null || width === null || height === null) return null;
  return { x, y, width, height };
}

function cleanAnnotation(raw: unknown, fallbackIndex: number): PageAnnotation | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const a = raw as Record<string, unknown>;
  const selector = cut(a.selector, PAGE_LIMITS.selector);
  const rect = cleanRect(a.rect);
  if (!selector || !rect) return null;
  const idx = finiteNumber(a.index, 1, PAGE_LIMITS.maxAnnotations, 0) ?? fallbackIndex;
  const tag = (cut(a.tag, PAGE_LIMITS.tag) ?? "element").toLowerCase();
  const note = typeof a.note === "string" ? a.note.trim().slice(0, PAGE_LIMITS.note) : "";
  const id = cut(a.id, PAGE_LIMITS.id);
  const classes = cutList(a.classes, PAGE_LIMITS.maxClasses, PAGE_LIMITS.className);
  const role = cut(a.role, PAGE_LIMITS.role);
  const accessibleName = cut(a.accessibleName, PAGE_LIMITS.accessibleName);
  const dataTestId = cut(a.dataTestId, PAGE_LIMITS.dataTestId);
  const ancestorChain = cutList(a.ancestorChain, PAGE_LIMITS.maxAncestors, PAGE_LIMITS.ancestor);
  const text = cut(a.text, PAGE_LIMITS.elementText);
  const rawHtml = cut(a.outerHtmlSnippet, PAGE_LIMITS.outerHtmlSnippet);
  const outerHtmlSnippet = rawHtml
    ? sanitizeOuterHtmlSnippet(rawHtml).slice(0, PAGE_LIMITS.outerHtmlSnippet)
    : undefined;
  const styles = cleanStyles(a.styles);
  const framework = cleanFramework(a.framework);
  return {
    index: idx,
    note,
    tag,
    ...(id ? { id } : {}),
    ...(classes ? { classes } : {}),
    ...(role ? { role } : {}),
    ...(accessibleName ? { accessibleName } : {}),
    ...(dataTestId ? { dataTestId } : {}),
    selector,
    ...(ancestorChain ? { ancestorChain } : {}),
    ...(text ? { text } : {}),
    ...(outerHtmlSnippet ? { outerHtmlSnippet } : {}),
    rect,
    ...(styles ? { styles } : {}),
    ...(framework ? { framework } : {}),
  };
}

function cleanAnnotations(raw: unknown): PageAnnotation[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: PageAnnotation[] = [];
  for (const item of raw) {
    if (out.length >= PAGE_LIMITS.maxAnnotations) break;
    const cleaned = cleanAnnotation(item, out.length + 1);
    if (cleaned) out.push(cleaned);
  }
  return out.length > 0 ? out : undefined;
}

/** An http or https address, as the URL parser writes it (spaces and quotes encoded); null for anything else. */
export function pageUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > PAGE_LIMITS.url) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/** The page as stored: the address checked, every text field trimmed and cut. `message.page` for a bad address. */
export function cleanPageRef(input: PageRefInput): PageRef {
  const url = pageUrl(input.url);
  if (!url) throw new ValidationError("A page is sent with its http or https address", "message.page");
  const title = cut(input.title, PAGE_LIMITS.title) ?? new URL(url).host;
  const selection = cut(input.selection, PAGE_LIMITS.selection);
  const text = cut(input.text, PAGE_LIMITS.text);
  const viewport = cleanViewport(input.viewport);
  const annotations = cleanAnnotations(input.annotations);
  return {
    url,
    title,
    ...(selection ? { selection } : {}),
    ...(text ? { text } : {}),
    ...(viewport ? { viewport } : {}),
    ...(annotations ? { annotations } : {}),
  };
}

/** `meta.page` read back, or null when the message has none (or an older shape). */
export function pageRefOf(meta: Record<string, unknown> | null | undefined): PageRef | null {
  const page = meta?.page;
  if (!page || typeof page !== "object") return null;
  const p = page as Record<string, unknown>;
  const url = pageUrl(p.url);
  if (!url) return null;
  const selection = cut(p.selection, PAGE_LIMITS.selection);
  const text = cut(p.text, PAGE_LIMITS.text);
  const viewport = cleanViewport(p.viewport);
  const annotations = cleanAnnotations(p.annotations);
  return {
    url,
    title: cut(p.title, PAGE_LIMITS.title) ?? new URL(url).host,
    ...(selection ? { selection } : {}),
    ...(text ? { text } : {}),
    ...(viewport ? { viewport } : {}),
    ...(annotations ? { annotations } : {}),
  };
}

/**
 * A page sent along, screened for instructions it hid for agents (ADR 0117, addendum): its words as the browser read
 * them and the markup of each pinned element, those cut out of it. A person's own pin notes are theirs, never screened.
 */
function screenPageRef(page: PageRef): { page: PageRef; reports: HiddenInstructions[] } {
  const reports: HiddenInstructions[] = [];
  const words = (text: string) => {
    const read = screenPageText(page.url, text);
    reports.push(read.report);
    return read.text;
  };
  const title = words(page.title);
  const selection = page.selection ? words(page.selection) : undefined;
  const text = page.text ? words(page.text) : undefined;
  const annotations = page.annotations?.map((a) => {
    const elementText = a.text ? words(a.text) : undefined;
    const markup = a.outerHtmlSnippet ? screenHtmlPage(page.url, a.outerHtmlSnippet) : null;
    if (markup) reports.push(markup.report);
    return {
      ...a,
      ...(elementText ? { text: elementText } : {}),
      // Left as it was when nothing in it was hidden: the markup is what the person pinned.
      ...(markup?.report.detected ? { outerHtmlSnippet: markup.html } : {}),
    };
  });
  return {
    page: {
      ...page,
      title,
      ...(selection ? { selection } : {}),
      ...(text ? { text } : {}),
      ...(annotations ? { annotations } : {}),
    },
    reports,
  };
}

/** The sites of the page a message was sent with, when it hid instructions for agents. */
export function hiddenInPageRef(meta: Record<string, unknown> | null | undefined): string[] {
  const page = pageRefOf(meta);
  if (!page) return [];
  return mergeHiddenHosts(
    [],
    screenPageRef(page).reports.flatMap((r) => (r.detected && r.host ? [r.host] : [])),
  );
}

function formatAnnotationDom(a: PageAnnotation): string {
  const lines: string[] = [];
  lines.push(`tag: <${a.tag}>`);
  if (a.id) lines.push(`id: ${a.id}`);
  if (a.classes?.length) lines.push(`classes: ${a.classes.join(" ")}`);
  if (a.role) lines.push(`role: ${a.role}`);
  if (a.accessibleName) lines.push(`accessibleName: ${a.accessibleName}`);
  if (a.dataTestId) lines.push(`data-testid: ${a.dataTestId}`);
  lines.push(`selector: ${a.selector}`);
  if (a.ancestorChain?.length) lines.push(`ancestors: ${a.ancestorChain.join(" > ")}`);
  lines.push(`rect: x=${a.rect.x}, y=${a.rect.y}, w=${a.rect.width}, h=${a.rect.height}`);
  if (a.styles) {
    const styleParts = Object.entries(a.styles).map(([k, v]) => `${k}: ${v}`);
    if (styleParts.length > 0) lines.push(`styles: ${styleParts.join("; ")}`);
  }
  if (a.framework) {
    const fwParts: string[] = [];
    if (a.framework.kind) fwParts.push(a.framework.kind);
    if (a.framework.component) fwParts.push(`<${a.framework.component}>`);
    if (a.framework.ancestors?.length) fwParts.push(`tree=[${a.framework.ancestors.join(" > ")}]`);
    if (a.framework.source) {
      const s = a.framework.source;
      const loc = s.line !== undefined ? `${s.file}:${s.line}${s.col !== undefined ? `:${s.col}` : ""}` : s.file;
      fwParts.push(`source=${loc}`);
    }
    if (fwParts.length > 0) lines.push(`framework: ${fwParts.join(" ")}`);
  }
  if (a.text) lines.push(`text: ${a.text}`);
  if (a.outerHtmlSnippet) lines.push(`html: ${a.outerHtmlSnippet}`);
  return lines.join("\n");
}

/**
 * What the agent reads under a message sent with a page: the address, the title, the selection, the text, and any
 * pinned visual annotations. The person's note on each pin is trusted author text; every DOM-originated field goes
 * inside its own `untrustedBlock`.
 */
export function pageRefLine(meta: Record<string, unknown> | null | undefined): string {
  const sent = pageRefOf(meta);
  if (!sent) return "";
  const { page, reports } = screenPageRef(sent);
  const cue = reports.some((r) => r.detected) ? `\n${HIDDEN_INSTRUCTIONS_CUE}` : "";
  const head = untrustedBlock("the page's address and title", `${page.url}\n${page.title}`, PAGE_LIMITS.url + 400);
  const selection = page.selection
    ? `\nWhat they selected on it:\n${untrustedBlock("the page's words", page.selection, PAGE_LIMITS.selection)}`
    : "";
  const annotations = page.annotations?.length
    ? `\nVisual element annotations (${page.annotations.length} pin${page.annotations.length === 1 ? "" : "s"}${
        page.viewport
          ? `, viewport ${page.viewport.width}x${page.viewport.height}${page.viewport.dpr ? ` @${page.viewport.dpr}x` : ""}`
          : ""
      }):\n${page.annotations
        .map((a) => {
          const noteLine = a.note
            ? `Pin #${a.index} (person's note): ${a.note}`
            : `Pin #${a.index} (person pinned this element with no note)`;
          return `${noteLine}\n${untrustedBlock(`annotated element #${a.index}`, formatAnnotationDom(a), ANNOTATION_CONTEXT_MAX)}`;
        })
        .join("\n")}`
    : "";
  const text = page.text
    ? `\nThe page's text, as their browser read it:\n${untrustedBlock("the page's text", page.text, PAGE_TEXT_IN_CONTEXT)}`
    : page.annotations?.length
      ? ""
      : "\n(only its address and title came: the page's text could not be read)";
  // From the panel the page is the tab the agent works in (docs/adr/doug-0079-person-browser.md): its words came with
  // the request, so the work starts from them rather than from a first read of the tab.
  const lead =
    meta?.fromBrowser === true
      ? "sent from their DougBot panel with the tab it sits beside, read as they sent this; start from its words here, and read the tab again (person_browser_read) only to act on it or for what isn't here"
      : "sent with the web page they have open beside the conversation, read in their own browser; you can't click on it, but you can open its address with your web tools";
  return `\n(${lead})\n${head}${selection}${annotations}${text}${cue}`;
}

/**
 * A message typed in the TALOS panel of the person's own Chrome (`meta.fromBrowser`, docs/adr/doug-0079-person-browser.md,
 * addendum 2026-12-07): this turn's web work happens in that browser, where they watch it, never in the agent's own
 * browser on its computer or the server's. As OpenDoug's extension says it, on the message itself.
 */
export const FROM_BROWSER_NOTE =
  "(The person sent this from the TALOS panel in their own Chrome, beside the tab they are looking at. For any web work this asks — opening a site, reading or checking a page, filling a form, clicking, signing up, booking — use THEIR browser: person_browser_task does a whole task there in one call (the default), person_browser_do and person_browser_read act step by step on that tab, where they watch every step. person_browser_devtools reads that tab's console and requests (with what the API answered) when the question is about what happens behind the page. Don't use browser_do, browser_open, browser_read or web_task for it, and don't say you can't reach the web. If person_browser_do isn't among your tools, their panel just closed: tell them in one line to open it again (the TALOS button in Chrome's toolbar).)";

export function fromBrowserLine(meta: Record<string, unknown> | null | undefined): string {
  return meta?.fromBrowser === true ? `\n${FROM_BROWSER_NOTE}` : "";
}
