/**
 * What the side panel and the TALOS site say to each other (docs/adr/doug-0078-browser-extension.md,
 * docs/adr/doug-0087-browser-annotation-mode.md), and the checks on both ends. Pure: no `chrome.*`, so it is tested
 * as it is.
 *
 * The site is the server's app in a frame (`?surface=extension`); every message carries `doug-extension: 1` and is
 * taken only from the frame's own window at the server's origin (the panel's side) or from the parent extension page
 * (the site's side, `apps/web/src/lib/extension.ts`).
 */

export const TAG = "doug-extension";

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

export interface PageAnnotationFramework {
  kind?: "react" | "vue" | "svelte" | "angular" | "solid" | "web-component" | "unknown";
  component?: string;
  ancestors?: string[];
  source?: { file: string; line?: number; col?: number };
}

export interface PageAnnotation {
  index: number;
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
  styles?: Record<string, string>;
  framework?: PageAnnotationFramework;
}

export interface PageRead {
  url: string;
  title: string;
  selection?: string;
  text?: string;
  viewport?: PageViewport;
  annotations?: PageAnnotation[];
}

/** The longest of each field the panel sends: the server cuts to the same (`PAGE_LIMITS` in the engine). */
export const PAGE_MAX = {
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

const FRAMEWORKS = new Set<string>(["react", "vue", "svelte", "angular", "solid", "web-component", "unknown"]);
const STYLE_KEYS = [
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

export type FromSite =
  | { type: "ready" }
  | { type: "read-page" }
  | { type: "open"; url: string }
  /** An agent's call to act in the person's tabs (docs/adr/doug-0079-person-browser.md); `call` is checked by `callOf`. */
  | { type: "tab-call"; id: string; call: unknown }
  | { type: "tab-link?" }
  /** Visual annotation mode (docs/adr/doug-0087-browser-annotation-mode.md). */
  | { type: "annotate-start" }
  | { type: "annotate-stop" }
  | { type: "annotate-remove"; index: number }
  | { type: "annotate-note"; index: number; note: string }
  | { type: "annotate-capture" };

/** A message from the site, or null for anything else (another frame, another shape, an address that isn't web). */
export function siteMessage(data: unknown): FromSite | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  if (d[TAG] !== 1) return null;
  if (
    d.type === "ready" ||
    d.type === "read-page" ||
    d.type === "tab-link?" ||
    d.type === "annotate-start" ||
    d.type === "annotate-stop" ||
    d.type === "annotate-capture"
  ) {
    return { type: d.type };
  }
  if (d.type === "annotate-remove") {
    return typeof d.index === "number" &&
      Number.isInteger(d.index) &&
      d.index >= 1 &&
      d.index <= PAGE_MAX.maxAnnotations
      ? { type: "annotate-remove", index: d.index }
      : null;
  }
  if (d.type === "annotate-note") {
    return typeof d.index === "number" &&
      Number.isInteger(d.index) &&
      d.index >= 1 &&
      d.index <= PAGE_MAX.maxAnnotations &&
      typeof d.note === "string"
      ? { type: "annotate-note", index: d.index, note: d.note.trim().slice(0, PAGE_MAX.note) }
      : null;
  }
  if (d.type === "tab-call") {
    return typeof d.id === "string" && /^[0-9a-f-]{36}$/i.test(d.id)
      ? { type: "tab-call", id: d.id, call: d.call }
      : null;
  }
  if (d.type === "open") {
    const url = webUrl(d.url);
    return url ? { type: "open", url } : null;
  }
  return null;
}

/** An http or https address as the URL parser writes it, or null. */
export function webUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > PAGE_MAX.url) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * The server's origin from what the person typed: "talos.app", "https://talos.app/org/x" and
 * "http://localhost:3000" all work; a bare host is https unless it is this computer. Null when it isn't an address.
 */
export function serverOrigin(typed: string): string | null {
  const raw = typed.trim();
  if (!raw) return null;
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(raw);
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `${local ? "http" : "https"}://${raw}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (!url.hostname.includes(".") && !/^localhost$/i.test(url.hostname) && !url.hostname.startsWith("[")) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

/** The host-permission pattern for an origin (Chrome's match pattern: no port in it). */
export function originPattern(origin: string): string {
  const url = new URL(origin);
  return `${url.protocol}//${url.hostname}/*`;
}

/** What the site gets of a tab: an http or https page only, its title cut. */
export function tabInfo(tab: { url?: string; title?: string } | undefined): { url: string; title: string } | null {
  const url = webUrl(tab?.url);
  if (!url) return null;
  return { url, title: (tab?.title || new URL(url).host).slice(0, PAGE_MAX.title) };
}

const str = (x: unknown, max: number) => (typeof x === "string" && x.trim() ? x.trim().slice(0, max) : undefined);

const strList = (x: unknown, maxItems: number, maxLen: number): string[] | undefined => {
  if (!Array.isArray(x)) return undefined;
  const out = x
    .map((v) => str(v, maxLen))
    .filter((v): v is string => Boolean(v))
    .slice(0, maxItems);
  return out.length > 0 ? out : undefined;
};

export function cleanViewport(value: unknown): PageViewport | undefined {
  if (!value || typeof value !== "object") return undefined;
  const v = value as Record<string, unknown>;
  if (typeof v.width !== "number" || !Number.isFinite(v.width) || v.width <= 0) return undefined;
  if (typeof v.height !== "number" || !Number.isFinite(v.height) || v.height <= 0) return undefined;
  const dpr = typeof v.dpr === "number" && Number.isFinite(v.dpr) && v.dpr >= 0.1 && v.dpr <= 10 ? v.dpr : undefined;
  return {
    width: Math.min(100_000, Math.round(v.width)),
    height: Math.min(100_000, Math.round(v.height)),
    ...(dpr !== undefined ? { dpr: Math.round(dpr * 100) / 100 } : {}),
  };
}

export function cleanAnnotation(value: unknown, fallbackIndex: number): PageAnnotation | null {
  if (!value || typeof value !== "object") return null;
  const a = value as Record<string, unknown>;
  const selector = str(a.selector, PAGE_MAX.selector);
  if (!selector || !a.rect || typeof a.rect !== "object") return null;
  const r = a.rect as Record<string, unknown>;
  if (
    typeof r.x !== "number" ||
    !Number.isFinite(r.x) ||
    typeof r.y !== "number" ||
    !Number.isFinite(r.y) ||
    typeof r.width !== "number" ||
    !Number.isFinite(r.width) ||
    typeof r.height !== "number" ||
    !Number.isFinite(r.height)
  ) {
    return null;
  }
  const index =
    typeof a.index === "number" && Number.isInteger(a.index) && a.index >= 1 && a.index <= PAGE_MAX.maxAnnotations
      ? a.index
      : fallbackIndex;
  const tag = (str(a.tag, PAGE_MAX.tag) ?? "element").toLowerCase();
  const note = typeof a.note === "string" ? a.note.trim().slice(0, PAGE_MAX.note) : "";
  const id = str(a.id, PAGE_MAX.id);
  const classes = strList(a.classes, PAGE_MAX.maxClasses, PAGE_MAX.className);
  const role = str(a.role, PAGE_MAX.role);
  const accessibleName = str(a.accessibleName, PAGE_MAX.accessibleName);
  const dataTestId = str(a.dataTestId, PAGE_MAX.dataTestId);
  const ancestorChain = strList(a.ancestorChain, PAGE_MAX.maxAncestors, PAGE_MAX.ancestor);
  const text = str(a.text, PAGE_MAX.elementText);
  const outerHtmlSnippet = str(a.outerHtmlSnippet, PAGE_MAX.outerHtmlSnippet);

  let styles: Record<string, string> | undefined;
  if (a.styles && typeof a.styles === "object") {
    const s = a.styles as Record<string, unknown>;
    const next: Record<string, string> = {};
    let any = false;
    for (const k of STYLE_KEYS) {
      const val = str(s[k], PAGE_MAX.styleValue);
      if (val) {
        next[k] = val;
        any = true;
      }
    }
    if (any) styles = next;
  }

  let framework: PageAnnotationFramework | undefined;
  if (a.framework && typeof a.framework === "object") {
    const f = a.framework as Record<string, unknown>;
    const kind =
      typeof f.kind === "string" && FRAMEWORKS.has(f.kind) ? (f.kind as PageAnnotationFramework["kind"]) : undefined;
    const component = str(f.component, PAGE_MAX.frameworkComponent);
    const ancestors = strList(f.ancestors, PAGE_MAX.maxFrameworkAncestors, PAGE_MAX.frameworkComponent);
    let source: PageAnnotationFramework["source"];
    if (f.source && typeof f.source === "object") {
      const src = f.source as Record<string, unknown>;
      const file = str(src.file, PAGE_MAX.frameworkFile);
      if (file) {
        const line =
          typeof src.line === "number" && Number.isFinite(src.line) && src.line >= 0 ? Math.floor(src.line) : undefined;
        const col =
          typeof src.col === "number" && Number.isFinite(src.col) && src.col >= 0 ? Math.floor(src.col) : undefined;
        source = { file, ...(line !== undefined ? { line } : {}), ...(col !== undefined ? { col } : {}) };
      }
    }
    if (kind || component || ancestors || source) {
      framework = {
        ...(kind ? { kind } : {}),
        ...(component ? { component } : {}),
        ...(ancestors ? { ancestors } : {}),
        ...(source ? { source } : {}),
      };
    }
  }

  return {
    index,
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
    rect: {
      x: Math.round(r.x * 10) / 10,
      y: Math.round(r.y * 10) / 10,
      width: Math.max(0, Math.round(r.width * 10) / 10),
      height: Math.max(0, Math.round(r.height * 10) / 10),
    },
    ...(styles ? { styles } : {}),
    ...(framework ? { framework } : {}),
  };
}

export function cleanAnnotations(value: unknown): PageAnnotation[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: PageAnnotation[] = [];
  for (const item of value) {
    if (out.length >= PAGE_MAX.maxAnnotations) break;
    const pin = cleanAnnotation(item, out.length + 1);
    if (pin) out.push(pin);
  }
  return out.length > 0 ? out : undefined;
}

/** A page as read in the tab, every field cut to its limit; null when the tab wasn't a web page. */
export function cleanRead(value: unknown): PageRead | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const url = webUrl(v.url);
  if (!url) return null;
  const selection = str(v.selection, PAGE_MAX.selection);
  const text = str(v.text, PAGE_MAX.text);
  const viewport = cleanViewport(v.viewport);
  const annotations = cleanAnnotations(v.annotations);
  return {
    url,
    title: str(v.title, PAGE_MAX.title) ?? new URL(url).host,
    ...(selection ? { selection } : {}),
    ...(text ? { text } : {}),
    ...(viewport ? { viewport } : {}),
    ...(annotations ? { annotations } : {}),
  };
}
