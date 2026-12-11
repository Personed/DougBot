/**
 * A web page sent with a message from the browser extension (docs/adr/doug-0078-browser-extension.md) or visual
 * annotation mode (docs/adr/doug-0087-browser-annotation-mode.md). The server keeps it as `meta.page`.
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

export type AnnotationFrameworkKind = "react" | "vue" | "svelte" | "angular" | "solid" | "web-component" | "unknown";

export interface PageAnnotationFramework {
  kind?: AnnotationFrameworkKind;
  component?: string;
  ancestors?: string[];
  source?: PageAnnotationFrameworkSource;
}

export type PageAnnotationStyles = Partial<
  Record<
    | "color"
    | "backgroundColor"
    | "fontSize"
    | "fontFamily"
    | "display"
    | "position"
    | "padding"
    | "margin"
    | "borderRadius",
    string
  >
>;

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
  styles?: PageAnnotationStyles;
  framework?: PageAnnotationFramework;
}

export interface PageRef {
  url: string;
  title: string;
  selection?: string;
  text?: string;
  viewport?: PageViewport;
  annotations?: PageAnnotation[];
}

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

const httpUrl = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
};

const nonEmpty = (value: unknown, max: number): string | undefined => {
  if (typeof value !== "string") return undefined;
  const v = value.trim();
  return v ? v.slice(0, max) : undefined;
};

const stringList = (value: unknown, maxItems: number, maxLen: number): string[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const out = value
    .map((x) => nonEmpty(x, maxLen))
    .filter((x): x is string => Boolean(x))
    .slice(0, maxItems);
  return out.length > 0 ? out : undefined;
};

function viewportOf(raw: unknown): PageViewport | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const v = raw as Record<string, unknown>;
  if (typeof v.width !== "number" || !Number.isFinite(v.width) || v.width <= 0) return undefined;
  if (typeof v.height !== "number" || !Number.isFinite(v.height) || v.height <= 0) return undefined;
  const dpr = typeof v.dpr === "number" && Number.isFinite(v.dpr) && v.dpr > 0 ? v.dpr : undefined;
  return { width: Math.round(v.width), height: Math.round(v.height), ...(dpr !== undefined ? { dpr } : {}) };
}

function annotationOf(raw: unknown, fallbackIndex: number): PageAnnotation | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const a = raw as Record<string, unknown>;
  const selector = nonEmpty(a.selector, 500);
  if (!selector || !a.rect || typeof a.rect !== "object" || Array.isArray(a.rect)) return null;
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
    typeof a.index === "number" && Number.isFinite(a.index) && a.index >= 1 && a.index <= 10
      ? Math.round(a.index)
      : fallbackIndex;
  const tag = (nonEmpty(a.tag, 64) ?? "element").toLowerCase();
  const note = typeof a.note === "string" ? a.note.trim().slice(0, 1000) : "";
  const id = nonEmpty(a.id, 200);
  const classes = stringList(a.classes, 20, 120);
  const role = nonEmpty(a.role, 64);
  const accessibleName = nonEmpty(a.accessibleName, 300);
  const dataTestId = nonEmpty(a.dataTestId, 200);
  const ancestorChain = stringList(a.ancestorChain, 12, 160);
  const text = nonEmpty(a.text, 500);
  const outerHtmlSnippet = nonEmpty(a.outerHtmlSnippet, 1200);
  let styles: PageAnnotationStyles | undefined;
  if (a.styles && typeof a.styles === "object" && !Array.isArray(a.styles)) {
    const s = a.styles as Record<string, unknown>;
    const next: PageAnnotationStyles = {};
    let any = false;
    for (const k of STYLE_KEYS) {
      const val = nonEmpty(s[k], 160);
      if (val) {
        next[k] = val;
        any = true;
      }
    }
    if (any) styles = next;
  }
  let framework: PageAnnotationFramework | undefined;
  if (a.framework && typeof a.framework === "object" && !Array.isArray(a.framework)) {
    const f = a.framework as Record<string, unknown>;
    const kind = typeof f.kind === "string" && FRAMEWORKS.has(f.kind) ? (f.kind as AnnotationFrameworkKind) : undefined;
    const component = nonEmpty(f.component, 160);
    const ancestors = stringList(f.ancestors, 10, 160);
    let source: PageAnnotationFrameworkSource | undefined;
    if (f.source && typeof f.source === "object" && !Array.isArray(f.source)) {
      const src = f.source as Record<string, unknown>;
      const file = nonEmpty(src.file, 400);
      if (file) {
        const line = typeof src.line === "number" && Number.isFinite(src.line) ? Math.floor(src.line) : undefined;
        const col = typeof src.col === "number" && Number.isFinite(src.col) ? Math.floor(src.col) : undefined;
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
    rect: { x: r.x, y: r.y, width: r.width, height: r.height },
    ...(styles ? { styles } : {}),
    ...(framework ? { framework } : {}),
  };
}

/** `meta.page` read back, or null. */
export function pageRefOf(meta: Record<string, unknown> | null | undefined): PageRef | null {
  const page = meta?.page;
  if (!page || typeof page !== "object") return null;
  const p = page as Record<string, unknown>;
  const url = httpUrl(p.url);
  if (!url) return null;
  const viewport = viewportOf(p.viewport);
  const annotations = Array.isArray(p.annotations)
    ? p.annotations
        .slice(0, 10)
        .map((item, i) => annotationOf(item, i + 1))
        .filter((x): x is PageAnnotation => Boolean(x))
    : undefined;
  return {
    url,
    title: typeof p.title === "string" && p.title.trim() ? p.title.trim() : new URL(url).host,
    ...(typeof p.selection === "string" && p.selection ? { selection: p.selection } : {}),
    ...(typeof p.text === "string" && p.text ? { text: p.text } : {}),
    ...(viewport ? { viewport } : {}),
    ...(annotations && annotations.length > 0 ? { annotations } : {}),
  };
}

/** The site's name as a person reads it: the host without `www.`. */
export const pageHost = (url: string): string => {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
};
