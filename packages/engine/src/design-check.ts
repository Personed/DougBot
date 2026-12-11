/*
 * The piece's check before review (docs/adr/doug-0010-design-review.md, addendum 2026-12-09): the server's browser opens
 * the page a designer agent sends with `send_design_for_review`, `DESIGN_MEASURE_SCRIPT` measures every text of every
 * slide as drawn, and `designFindings` reads those numbers. What is plainly broken (a text cut at the slide's edge or
 * inside its own box, text that can't be read on its background, slides and pictures that don't match) keeps the piece
 * from the team until it is fixed; what is worth a look (small text, the stories' covered bands, overlapping texts,
 * many fonts or colors) goes back with the link. An element marked `data-check="off"` (or inside one) is never checked:
 * the agent's way to say a word bleeds off the edge on purpose.
 */

/** One piece's page open in the server's browser, with no network (doug-0010, addenda 2026-12-09). */
export interface PageWork {
  /** Loads `html` in place of what was open; `scripts`: whether its own scripts run. False when it didn't open. */
  open(html: string, scripts: boolean): Promise<boolean>;
  /** Runs an expression in the page, awaited, and answers its value; throws when the script failed. */
  eval(script: string): Promise<unknown>;
  /** A PNG of the element the selector names, whole even past the window; null when it couldn't. */
  shot(selector: string): Promise<Uint8Array | null>;
}

/** What measures a page: the server's browser (`ServerBrowser`); absent, pieces go unchecked. */
export interface PageMeasurer {
  /** Runs `script` (an expression, awaited) in `html` loaded with no network; null when it couldn't. */
  measurePage(html: string, script: string): Promise<unknown | null>;
  /** Hands an open page to `work`, one piece at a time; null when anything failed. Absent: pieces aren't edited here. */
  pageWork?<T>(work: (page: PageWork) => Promise<T>): Promise<T | null>;
}

/** A text as measured: its box in the slide's own units (`[x, y, w, h]`), its look and what is behind it. */
export interface MeasuredText {
  /** Its first words. */
  t: string;
  /** The nearest `data-layer` around it, if any. */
  layer: string | null;
  box: [number, number, number, number];
  /** It runs past the slide's edge, so the picture cuts it. */
  cut: boolean;
  /** It runs past its own box or a box around it that hides what overflows. */
  clipped: boolean;
  font: string;
  size: number;
  /** Its color, `[r, g, b, a]`; null when written in a way the check doesn't read. */
  color: [number, number, number, number] | null;
  /** The solid color behind it, `[r, g, b]`; null when a picture, a gradient or a shape is behind it. */
  bg: [number, number, number] | null;
  /** Ghost text: drawn at under half opacity, or hidden from readers. */
  deco: boolean;
  /** The text it sits in (its index), or -1. */
  parent: number;
}

export interface MeasuredSlide {
  w: number;
  h: number;
  texts: MeasuredText[];
}

export interface PageMeasure {
  slides: MeasuredSlide[];
  /** More texts than were measured. */
  truncated: boolean;
}

export type FindingLevel = "fix" | "look";

export interface DesignFinding {
  level: FindingLevel;
  /** The slide, from 1; absent: the whole piece. */
  slide?: number;
  message: string;
}

/** Most texts measured on a page. */
export const MEASURED_TEXTS = 600;
/** Under this contrast a text can't be read at any size (WCAG's minimum for large text). */
export const MIN_CONTRAST = 3;
/**
 * The smallest text, as a part of the slide's width: 24 px on a 1080 px slide, about 9 px on a phone that shows the
 * slide 390 px wide.
 */
export const MIN_TEXT_SIZE = 24 / 1080;
/** A tall slide (stories, reels and their covers) from this height over width. */
const TALL = 1.7;
/** Bands of a tall slide the app's own buttons and names cover: the top 13% and the bottom 18%. */
export const COVERED_BANDS = { top: 0.13, bottom: 0.18 } as const;
/** More font families than this reads as a mixed piece. */
export const MAX_FONTS = 2;
/** More accent colors (hues apart) than this in texts reads as a loose palette. */
export const MAX_ACCENTS = 3;
/** Most findings named in one answer. */
const NAMED = 8;

/**
 * Runs in the piece's page, awaited: waits for its fonts and pictures, then measures every text of every slide
 * (`section.slide` or `[data-slide]`, the outermost ones) as `PageMeasure`. Plain JavaScript, no outside name.
 */
export const DESIGN_MEASURE_SCRIPT = `(async () => {
  const LIMIT = ${MEASURED_TEXTS};
  try { await document.fonts.ready; } catch (e) {}
  await Promise.all([...document.images].map((i) => (i.decode ? i.decode().catch(() => null) : null)));
  const SLIDE = "section.slide, [data-slide]";
  const slides = [...document.querySelectorAll(SLIDE)].filter((s) => !(s.parentElement && s.parentElement.closest(SLIDE)));
  const style = (el) => getComputedStyle(el);
  const rgba = (s) => {
    const m = /^rgba?\\(([^)]+)\\)$/.exec((s || "").trim());
    if (!m) return null;
    const p = m[1].split(/[\\s,\\/]+/).filter(Boolean).map(Number);
    if (p.length < 3 || p.some((n) => !Number.isFinite(n))) return null;
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  };
  const opacityOf = (el, stop) => {
    let o = 1;
    for (let e = el; e && e !== stop.parentElement; e = e.parentElement) o *= Number(style(e).opacity || 1);
    return o;
  };
  const pictureTags = /^(IMG|VIDEO|CANVAS|PICTURE|IFRAME|OBJECT|EMBED)$/;
  const behind = (el, x, y) => {
    const stack = document.elementsFromPoint(x, y);
    let i = stack.indexOf(el);
    if (i < 0) return null;
    const layers = [];
    for (; i < stack.length; i++) {
      const e = stack[i];
      if (pictureTags.test(e.tagName) || (e instanceof SVGElement && e !== el)) return null;
      const s = style(e);
      if (s.backgroundImage && s.backgroundImage !== "none") return null;
      const c = rgba(s.backgroundColor);
      if (c && c[3] > 0) {
        layers.push(c);
        if (c[3] >= 0.99) break;
      }
    }
    let base = [255, 255, 255];
    for (let k = layers.length - 1; k >= 0; k--) {
      const [r, g, b, a] = layers[k];
      base = [r * a + base[0] * (1 - a), g * a + base[1] * (1 - a), b * a + base[2] * (1 - a)];
    }
    return base.map((n) => Math.round(n));
  };
  const hides = (s) => s.overflowX !== "visible" || s.overflowY !== "visible";
  let count = 0;
  let truncated = false;
  const out = [];
  for (const slide of slides) {
    const texts = [];
    const indexOf = new Map();
    const owners = new Set();
    const walker = document.createTreeWalker(slide, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!el || !n.textContent.trim() || owners.has(el)) continue;
      if (el.closest("script, style, noscript, template, svg, [data-check='off']")) continue;
      owners.add(el);
    }
    for (const el of owners) {
      if (count >= LIMIT) { truncated = true; break; }
      const s = style(el);
      if (s.display === "none" || s.visibility !== "visible") continue;
      if (el.checkVisibility && !el.checkVisibility({ opacityProperty: false, visibilityProperty: true })) continue;
      // Only the window scrolls, to bring the text where elementsFromPoint sees it: a box that hides what overflows
      // (the slide's own) is never scrolled, which would show what the picture cuts.
      const at = el.getBoundingClientRect();
      window.scrollBy(at.left + at.width / 2 - innerWidth / 2, at.top + at.height / 2 - innerHeight / 2);
      const sr = slide.getBoundingClientRect();
      if (sr.width < 1 || sr.height < 1) continue;
      const rects = [];
      for (const node of el.childNodes) {
        if (node.nodeType !== 3 || !node.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const r of range.getClientRects()) if (r.width > 0 && r.height > 0) rects.push(r);
      }
      if (rects.length === 0) continue;
      const left = Math.min(...rects.map((r) => r.left));
      const top = Math.min(...rects.map((r) => r.top));
      const right = Math.max(...rects.map((r) => r.right));
      const bottom = Math.max(...rects.map((r) => r.bottom));
      const inside = right > sr.left && left < sr.right && bottom > sr.top && top < sr.bottom;
      if (!inside) continue;
      const cut = left < sr.left - 2 || top < sr.top - 2 || right > sr.right + 2 || bottom > sr.bottom + 2;
      let clipped = hides(s) && (el.scrollWidth > el.clientWidth + 2 || el.scrollHeight > el.clientHeight + 2);
      for (let a = el.parentElement; a && a !== slide && !clipped; a = a.parentElement) {
        if (!hides(style(a))) continue;
        const ar = a.getBoundingClientRect();
        clipped = left < ar.left - 2 || top < ar.top - 2 || right > ar.right + 2 || bottom > ar.bottom + 2;
      }
      const color = rgba(s.color);
      const outlined = (s.textShadow && s.textShadow !== "none") || parseFloat(s.webkitTextStrokeWidth || "0") > 0;
      // The middle of the first line's part that shows (inside the slide and the window).
      const first = rects[0];
      const x0 = Math.max(first.left, sr.left, 0);
      const x1 = Math.min(first.right, sr.right, innerWidth - 1);
      const y0 = Math.max(first.top, sr.top, 0);
      const y1 = Math.min(first.bottom, sr.bottom, innerHeight - 1);
      const bg = outlined || !color || color[3] === 0 || x1 <= x0 || y1 <= y0
        ? null
        : behind(el, (x0 + x1) / 2, (y0 + y1) / 2);
      const deco = opacityOf(el, slide) * (color ? color[3] : 1) < 0.5 || !!el.closest("[aria-hidden=true]");
      const scale = slide.offsetWidth / sr.width || 1;
      let parent = -1;
      for (let a = el.parentElement; a && a !== slide; a = a.parentElement) {
        if (indexOf.has(a)) { parent = indexOf.get(a); break; }
      }
      const layerEl = el.closest("[data-layer]");
      indexOf.set(el, texts.length);
      texts.push({
        t: el.textContent.trim().replace(/\\s+/g, " ").slice(0, 40),
        layer: layerEl && slide.contains(layerEl) ? (layerEl.getAttribute("data-layer") || "").slice(0, 60) : null,
        box: [(left - sr.left) * scale, (top - sr.top) * scale, (right - left) * scale, (bottom - top) * scale].map((v) => Math.round(v)),
        cut,
        clipped,
        font: (s.fontFamily.split(",")[0] || "").trim().replace(/^["']|["']$/g, "").slice(0, 60),
        size: Math.round(parseFloat(s.fontSize) * 10) / 10,
        color,
        bg,
        deco,
        parent,
      });
      count++;
    }
    out.push({ w: slide.offsetWidth, h: slide.offsetHeight, texts });
    if (truncated) break;
  }
  return { slides: out, truncated };
})()`;

// ---------- reading what came back ----------

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function tuple<N extends number>(v: unknown, n: N): number[] | null {
  if (!Array.isArray(v) || v.length !== n) return null;
  const out = v.map(num);
  return out.every((x) => x !== null) ? (out as number[]) : null;
}

/** The measure as data, whatever the page did to it (its own scripts run beside the check): null when unusable. */
export function readPageMeasure(raw: unknown): PageMeasure | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as { slides?: unknown; truncated?: unknown };
  if (!Array.isArray(r.slides)) return null;
  const slides: MeasuredSlide[] = [];
  for (const s of r.slides.slice(0, 200)) {
    const so = s as { w?: unknown; h?: unknown; texts?: unknown };
    const w = num(so?.w);
    const h = num(so?.h);
    if (w === null || h === null || !Array.isArray(so.texts)) return null;
    const texts: MeasuredText[] = [];
    for (const t of so.texts.slice(0, MEASURED_TEXTS)) {
      const to = t as Record<string, unknown>;
      const box = tuple(to?.box, 4);
      const size = num(to?.size);
      if (!box || size === null) continue;
      texts.push({
        t: typeof to.t === "string" ? to.t.slice(0, 40) : "",
        layer: typeof to.layer === "string" && to.layer ? to.layer.slice(0, 60) : null,
        box: box as MeasuredText["box"],
        cut: to.cut === true,
        clipped: to.clipped === true,
        font: typeof to.font === "string" ? to.font.slice(0, 60) : "",
        size,
        color: tuple(to.color, 4) as MeasuredText["color"],
        bg: tuple(to.bg, 3) as MeasuredText["bg"],
        deco: to.deco === true,
        parent: num(to.parent) ?? -1,
      });
    }
    slides.push({ w, h, texts });
  }
  return { slides, truncated: r.truncated === true };
}

// ---------- colors ----------

const channel = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: readonly number[]) =>
  0.2126 * channel(r ?? 0) + 0.7152 * channel(g ?? 0) + 0.0722 * channel(b ?? 0);

/** WCAG's contrast ratio of a text color (its alpha laid over the background) against that background. */
export function contrastRatio(color: readonly number[], bg: readonly number[]): number {
  const a = color[3] ?? 1;
  const ink = [0, 1, 2].map((i) => (color[i] ?? 0) * a + (bg[i] ?? 0) * (1 - a));
  const [hi, lo] = [luminance(ink), luminance(bg)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** A color's hue in degrees, or null for a gray, a near-white or a near-black (a neutral, never an accent). */
function accentHue([r, g, b]: readonly number[]): number | null {
  const [rr, gg, bb] = [(r ?? 0) / 255, (g ?? 0) / 255, (b ?? 0) / 255];
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  const l = (max + min) / 2;
  const d = max - min;
  if (d < 0.0001 || l < 0.12 || l > 0.94) return null;
  const sat = d / (1 - Math.abs(2 * l - 1));
  if (sat < 0.2) return null;
  const h = max === rr ? ((gg - bb) / d) % 6 : max === gg ? (bb - rr) / d + 2 : (rr - gg) / d + 4;
  return (h * 60 + 360) % 360;
}

/** How many accent colors a list of hues holds, those within 25° of one another counted once. */
function accents(hues: number[]): number {
  const kept: number[] = [];
  for (const h of hues) {
    if (!kept.some((k) => Math.min(Math.abs(k - h), 360 - Math.abs(k - h)) < 25)) kept.push(h);
  }
  return kept.length;
}

const GENERIC_FONTS = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-sans-serif",
  "ui-serif",
  "ui-monospace",
  "ui-rounded",
  "emoji",
  "math",
  "fangsong",
  "-apple-system",
  "blinkmacsystemfont",
]);

// ---------- findings ----------

const named = (t: MeasuredText) => (t.layer ? `"${t.layer}"` : `the text "${t.t}"`);

const overlapShare = (a: MeasuredText["box"], b: MeasuredText["box"]) => {
  const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.max(1, Math.min(a[2] * a[3], b[2] * b[3]));
};

/** Whether one of two texts sits in the other (a word styled inside its sentence), which isn't an overlap. */
function related(texts: MeasuredText[], i: number, j: number): boolean {
  for (const [from, to] of [
    [i, j],
    [j, i],
  ] as const) {
    for (let k = texts[from]?.parent ?? -1, hops = 0; k >= 0 && hops < 50; k = texts[k]?.parent ?? -1, hops++) {
      if (k === to) return true;
    }
  }
  return false;
}

/** What a measured page shows, fixes first. `pictures`: how many slide pictures were sent with it. */
export function designFindings(measure: PageMeasure, pictures: number): DesignFinding[] {
  const found: DesignFinding[] = [];
  const { slides } = measure;
  if (slides.length === 0) {
    return [
      {
        level: "look",
        message:
          'The page has no slide marked `<section class="slide">` (or `data-slide`), so nothing on it was checked and the editor shows it as one piece.',
      },
    ];
  }
  if (slides.length !== pictures) {
    found.push({
      level: "fix",
      message: `The page has ${slides.length} slide${slides.length === 1 ? "" : "s"} and ${pictures} picture${pictures === 1 ? " was" : "s were"} sent: render every slide of the page, one picture each, in order.`,
    });
  }
  const sizes = new Set(slides.map((s) => `${s.w}x${s.h}`));
  if (sizes.size > 1) {
    found.push({ level: "look", message: `The slides aren't all one size (${[...sizes].join(", ")}).` });
  }
  const fonts = new Map<string, string>();
  const hues: number[] = [];
  slides.forEach((slide, index) => {
    const n = index + 1;
    const tall = slide.h / Math.max(1, slide.w) >= TALL;
    slide.texts.forEach((t, i) => {
      if (t.font && !GENERIC_FONTS.has(t.font.toLowerCase())) fonts.set(t.font.toLowerCase(), t.font);
      if (t.deco) return;
      if (t.color) {
        const hue = accentHue(t.color);
        if (hue !== null) hues.push(hue);
      }
      if (t.cut) {
        found.push({ level: "fix", slide: n, message: `${named(t)} runs past the slide's edge and is cut off.` });
      } else if (t.clipped) {
        found.push({
          level: "fix",
          slide: n,
          message: `${named(t)} doesn't fit its box and part of it is hidden: shorten it, make it smaller or give it room.`,
        });
      }
      if (t.color && t.bg) {
        const ratio = contrastRatio(t.color, t.bg);
        if (ratio < MIN_CONTRAST) {
          found.push({
            level: "fix",
            slide: n,
            message: `${named(t)} can hardly be read on its background (contrast ${ratio.toFixed(1)}:1, at least ${MIN_CONTRAST}:1).`,
          });
        }
      }
      if (t.size < slide.w * MIN_TEXT_SIZE) {
        found.push({
          level: "look",
          slide: n,
          message: `${named(t)} is ${t.size}px on a ${slide.w}px slide: too small to read on a phone (at least ${Math.ceil(slide.w * MIN_TEXT_SIZE)}px).`,
        });
      }
      if (tall) {
        const [, y, , h] = t.box;
        if (y < slide.h * COVERED_BANDS.top || y + h > slide.h * (1 - COVERED_BANDS.bottom)) {
          found.push({
            level: "look",
            slide: n,
            message: `${named(t)} sits where the app's own buttons and names cover a story or a reel (the top ${Math.round(COVERED_BANDS.top * 100)}% or the bottom ${Math.round(COVERED_BANDS.bottom * 100)}%).`,
          });
        }
      }
      for (let j = i + 1; j < slide.texts.length; j++) {
        const other = slide.texts[j] as MeasuredText;
        if (other.deco || related(slide.texts, i, j)) continue;
        if (overlapShare(t.box, other.box) > 0.25) {
          found.push({ level: "look", slide: n, message: `${named(t)} and ${named(other)} overlap.` });
        }
      }
    });
  });
  if (fonts.size > MAX_FONTS) {
    found.push({
      level: "look",
      message: `${fonts.size} font families (${[...fonts.values()].join(", ")}): a piece usually holds ${MAX_FONTS}.`,
    });
  }
  const accentCount = accents(hues);
  if (accentCount > MAX_ACCENTS) {
    found.push({
      level: "look",
      message: `The texts use ${accentCount} accent colors: keep the brand's few.`,
    });
  }
  if (measure.truncated) {
    found.push({ level: "look", message: `Only the first ${MEASURED_TEXTS} texts were checked.` });
  }
  return [...found.filter((x) => x.level === "fix"), ...found.filter((x) => x.level === "look")];
}

/** Findings as lines for the agent, the first few named and the rest counted. */
export function findingLines(findings: DesignFinding[]): string {
  const lines = findings
    .slice(0, NAMED)
    .map((f) => `- ${f.slide ? `Slide ${f.slide}: ` : ""}${f.message.replace(/\s+/g, " ")}`);
  if (findings.length > NAMED) lines.push(`- ${findings.length - NAMED} more like these.`);
  return lines.join("\n");
}

/** How long a page's check may take before the piece goes unchecked. */
export const DESIGN_CHECK_MS = 60_000;

/**
 * Measures the page and reads it; null when there is no browser, it failed or it took too long, and the piece goes on
 * unchecked: the check helps, it never stands between an agent and the team.
 */
export async function checkDesignPage(
  measurer: PageMeasurer | null | undefined,
  html: string,
  pictures: number,
  timeoutMs = DESIGN_CHECK_MS,
): Promise<DesignFinding[] | null> {
  if (!measurer) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = await Promise.race([
      measurer.measurePage(html, DESIGN_MEASURE_SCRIPT),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    const measure = readPageMeasure(raw);
    return measure ? designFindings(measure, pictures) : null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
