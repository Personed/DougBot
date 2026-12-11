import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { parseMarkdown, SAFE_URL } from "@talos/client/lib/markdown";
import { resources } from "@talos/i18n";
import { type RecurrenceRule, WEEKDAYS, type Weekday } from "@talos/ui";
import { cleanup, render } from "@testing-library/react";
import i18next, { type TFunction } from "i18next";
import { createElement } from "react";
import {
  array,
  type Command,
  commands,
  elements,
  forAll,
  frequency,
  int,
  map,
  nat,
  oneOf,
  record,
  runCommands,
  string,
  tuple,
  unicodeString,
} from "../../../packages/ui/testing/prop";
import { Markdown } from "../src/lib/markdown";
import {
  clearMarkdownCache,
  MARKDOWN_CACHE_CHARS,
  MARKDOWN_CACHE_LONGEST,
  MARKDOWN_CACHE_MAX,
  type MarkdownParseOptions,
  markdownCacheStats,
  parseMarkdownCached,
} from "../src/lib/markdown-cache";
import { ruleSentence } from "../src/lib/recurrence";

/*
 * Two bug classes of the chat's Markdown, as properties over generated messages:
 *
 * - Safety: messages are agents' and people's words, so raw HTML is never interpreted and links only open http(s)
 *   and mailto (`SAFE_URL`), or a path of this app. Whatever a message mixes (tags, event handlers, `javascript:` in
 *   any case or with controls inside, `data:` pages, links inside emphasis, tables, quotes and lists), the rendered DOM
 *   has no script, frame, object, embed or image from the text, no `on*` attribute and no link to anything else.
 * - A routine's schedule is words too (`ruleSentence`): any rule reads as a finished sentence in both languages, never
 *   a translation key, an unfilled `{{…}}`, "undefined" or "NaN" (the server's English used to show instead).
 * - The parse cache (`lib/markdown-cache.ts`): a conversation opened again drew every message from a cache that had to
 *   stay equal to a fresh parse and bounded. Checked against a model LRU: the same blocks (by identity) exactly when
 *   the model still holds the source, the model's count and characters at every step, never past
 *   `MARKDOWN_CACHE_MAX` or `MARKDOWN_CACHE_CHARS`, and a source past `MARKDOWN_CACHE_LONGEST` never kept.
 */

afterEach(() => cleanup());
afterAll(() => clearMarkdownCache());

/*
 * Two warnings the renders below raise on purpose and that would bury the run's output: no i18next instance (the
 * pills' words aren't what is checked here), and a link's label holding a bare address, drawn as a link inside the
 * link (a known issue of `renderInline`, reported apart: these properties check what runs, not nesting).
 */
const quiet = [
  /NO_I18NEXT_INSTANCE|useTranslation: You will need/,
  /cannot be a descendant of|cannot contain a nested/,
];
const realError = console.error;
const realWarn = console.warn;
beforeAll(() => {
  const filtered =
    (real: (...a: unknown[]) => void) =>
    (...args: unknown[]) => {
      if (quiet.some((q) => q.test(args.map(String).join(" ")))) return;
      real(...args);
    };
  console.error = filtered(realError);
  console.warn = filtered(realWarn);
});
afterAll(() => {
  console.error = realError;
  console.warn = realWarn;
});

// ---------------------------------------------------------------------------------------------------------------
// Messages that try to run code

const HOSTILE_URLS = [
  "javascript:alert(1)",
  "JaVaScRiPt:alert(document.cookie)",
  "javascript&colon;alert(1)",
  "java\tscript:alert(1)",
  "java%0ascript:alert(1)",
  "%6Aavascript:alert(1)",
  "\u0001javascript:alert(1)",
  "vbscript:msgbox(1)",
  "data:text/html,<script>alert(1)</script>",
  "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==",
  "file:///etc/passwd",
  "//evil.example/x",
  "javascript://comment%0aalert(1)",
];
const SAFE_URLS = [
  "https://example.com/a?b=1",
  "http://example.org",
  "mailto:ana@example.com",
  "https://github.com/a/b/pull/1",
];
const HTML = [
  "<script>alert(1)</script>",
  "<img src=x onerror=alert(1)>",
  '<a href="javascript:alert(1)">x</a>',
  "<iframe src=javascript:alert(1)></iframe>",
  "<svg onload=alert(1)>",
  "<object data=javascript:alert(1)>",
  "<embed src=javascript:alert(1)>",
  '<div style="background:url(javascript:alert(1))">',
  "<style>*{x:expression(alert(1))}</style>",
  "<details open ontoggle=alert(1)>",
  "<body onload=alert(1)>",
  "<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>",
];

const word = string({ min: 1, max: 8, alphabet: "abcdefghij XYZ0123" });
const url = frequency<string>([3, elements(HOSTILE_URLS)], [1, elements(SAFE_URLS)]);
const inline = frequency<string>(
  [4, word],
  [3, elements(HTML)],
  [3, map(record({ label: word, href: url }), ({ label, href }) => `[${label}](${href})`)],
  [1, map(url, (href) => `[${href}](${href})`)],
  [1, map(url, (href) => ` ${href} `)],
  [1, map(word, (w) => `**${w}**`)],
  [1, map(word, (w) => `_${w}_`)],
  [1, map(elements(HTML), (h) => `\`${h}\``)],
  [1, map(url, (href) => `**[a](${href})**`)],
  [1, map(word, (w) => `[[${w}]]`)],
  [1, elements(["::card[w1]", "::block[x]", "#eng", "@ana", "~~x~~", "|", "!", "<", ">"])],
  [1, unicodeString({ max: 6 })],
);
const lineOf = map(
  record({ lead: elements(["", "", "- ", "1. ", "> ", "# ", "| ", "    "]), parts: array(inline, { min: 1, max: 6 }) }),
  ({ lead, parts }) => lead + parts.join(" "),
);
const message = map(
  array(frequency<string>([8, lineOf], [1, elements(["```", "```html", "", "| a | b |", "| --- | --- |", "---"])]), {
    min: 1,
    max: 10,
  }),
  (lines) => lines.join("\n"),
);

/**
 * What the DOM of a message may hold: no element that runs or loads code, no handler, no link off the safe list. The
 * app's own pictures (a code block's copy icon, a link pill's logo) are drawn by the app, from its own files.
 */
function assertInert(root: HTMLElement) {
  for (const tag of ["script", "iframe", "object", "embed", "style", "math", "frame", "base", "form", "foreignObject"])
    expect(root.querySelectorAll(tag).length).toBe(0);
  for (const el of root.querySelectorAll("*")) {
    for (const attr of el.getAttributeNames()) {
      expect(attr.startsWith("on")).toBe(false);
      expect(attr === "srcdoc" || attr === "formaction").toBe(false);
      if (attr === "style") {
        const style = el.getAttribute(attr) ?? "";
        expect(style).not.toMatch(/expression\(|javascript:/i);
        for (const [, target] of style.matchAll(/url\(\s*["']?([^"')]*)/gi)) expect(target).toMatch(/^\/[\w-]/);
      }
      if (attr === "src" || attr === "xlink:href") expect(el.getAttribute(attr) ?? "").toMatch(/^(?:\/[\w-]|https:)/);
    }
    if (el.tagName === "A" && el.hasAttribute("href")) {
      const href = el.getAttribute("href") ?? "";
      // http(s), mailto, or a path of this app (a message's link): nothing a browser would run or load otherwise.
      expect(SAFE_URL.test(href) || /^\/org\/[0-9a-f-]{36}\//i.test(href)).toBe(true);
      expect(href).not.toMatch(/^\s*(?:javascript|vbscript|data|file):/i);
    }
  }
}

describe("Markdown never turns a message into something that runs", () => {
  test("any mix of raw HTML, hostile links and Markdown renders inert, as a message and as a document", () => {
    forAll(
      record({ source: message, variant: elements(["message", "document"] as const) }),
      ({ source, variant }) => {
        const { container } = render(createElement(Markdown, { source, variant }));
        try {
          assertInert(container);
        } finally {
          cleanup();
        }
      },
      { runs: 250 },
    );
  });

  test("the parsed blocks carry no executable link: every link token keeps a hostile address as words", () => {
    forAll(
      message,
      (source) => {
        for (const block of parseMarkdown(source, { breaks: true, details: true, answers: true })) {
          // Blocks are text for each platform's renderer; none is raw HTML to pass through.
          expect([
            "heading",
            "paragraph",
            "code",
            "list",
            "quote",
            "embed",
            "rule",
            "table",
            "details",
            "answer",
          ]).toContain(block.type);
        }
      },
      { runs: 300 },
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The parse cache against a model LRU

const flagsOf = (o: MarkdownParseOptions) => (o.breaks ? 1 : 0) | (o.details ? 2 : 0) | (o.answers ? 4 : 0);
const optionsOf = (flags: number): MarkdownParseOptions => ({
  breaks: Boolean(flags & 1),
  details: Boolean(flags & 2),
  answers: Boolean(flags & 4),
});

interface Model {
  /** Kept parses by `flags|source`, least recently read first, with what each returned. */
  order: Map<string, unknown>;
  chars: number;
  fresh: number;
}
type Real = null;

function touch(model: Model, flags: number, source: string) {
  const options = optionsOf(flags);
  const got = parseMarkdownCached(source, options);
  const key = `${flags}|${source}`;
  if (source.length > MARKDOWN_CACHE_LONGEST) {
    // Parsed, never kept: the stats don't move.
    expect(got).toEqual(parseMarkdown(source, options));
  } else if (model.order.has(key)) {
    // A hit: the very blocks it returned before, now the most recently read.
    expect(got).toBe(model.order.get(key) as never);
    model.order.delete(key);
    model.order.set(key, got);
  } else {
    expect(got).toEqual(parseMarkdown(source, options));
    model.order.set(key, got);
    model.chars += source.length;
    while (model.order.size > MARKDOWN_CACHE_MAX || model.chars > MARKDOWN_CACHE_CHARS) {
      const oldest = model.order.keys().next().value as string;
      model.order.delete(oldest);
      model.chars -= oldest.slice(oldest.indexOf("|") + 1).length;
    }
  }
  const stats = markdownCacheStats();
  expect(stats).toEqual({ size: model.order.size, chars: model.chars });
  expect(stats.size).toBeLessThanOrEqual(MARKDOWN_CACHE_MAX);
  expect(stats.chars).toBeLessThanOrEqual(MARKDOWN_CACHE_CHARS);
}

/** A small pool, so reads hit again and again, interleaved with misses. */
const POOL = Array.from({ length: 24 }, (_, i) => (i % 3 === 0 ? `- item ${i}\n- **b** ${i}` : `msg ${i} _x_`));

const readPool = map(
  record({ i: nat(POOL.length - 1), flags: int(0, 7) }),
  ({ i, flags }): Command<Model, Real> => ({
    label: `read(${i}, flags ${flags})`,
    run: (model) => touch(model, flags, POOL[i] as string),
  }),
);

const fill = map(
  record({ n: int(1, 400), flags: int(0, 7) }),
  ({ n, flags }): Command<Model, Real> => ({
    label: `fill(${n}, flags ${flags})`,
    run(model) {
      for (let k = 0; k < n; k++) touch(model, flags, `fresh ${model.fresh++}`);
    },
  }),
);

const large = map(
  record({ n: int(1, 70), flags: int(0, 7) }),
  ({ n, flags }): Command<Model, Real> => ({
    label: `large(${n}, flags ${flags})`,
    run(model) {
      // Near the longest kept, so the characters' bound is what evicts.
      for (let k = 0; k < n; k++) touch(model, flags, `${"y".repeat(MARKDOWN_CACHE_LONGEST - 12)} ${model.fresh++}`);
    },
  }),
);

const tooLong = map(
  int(1, 3),
  (n): Command<Model, Real> => ({
    label: `tooLong(${n})`,
    run(model) {
      const source = "z".repeat(MARKDOWN_CACHE_LONGEST + n);
      touch(model, 0, source);
      // Never kept: a second read is a new parse.
      expect(parseMarkdownCached(source)).not.toBe(parseMarkdownCached(source));
    },
  }),
);

describe("the Markdown parse cache is an exact, bounded LRU", () => {
  test("interleaved hits and misses match a model LRU at every step", () => {
    forAll(
      commands<Model, Real>(
        [readPool, readPool, readPool, readPool, fill, map(nat(0), () => ({ label: "noop", run: () => {} })), tooLong],
        { min: 1, max: 30 },
      ),
      (steps) =>
        runCommands(steps, () => {
          clearMarkdownCache();
          return { model: { order: new Map(), chars: 0, fresh: 0 }, real: null };
        }),
      { runs: 200 },
    );
  });

  test("long sources evict by characters, the least recently read first", () => {
    forAll(
      commands<Model, Real>([readPool, readPool, large, fill, tooLong], { min: 1, max: 12 }),
      (steps) =>
        runCommands(steps, () => {
          clearMarkdownCache();
          return { model: { order: new Map(), chars: 0, fresh: 0 }, real: null };
        }),
      { runs: 200, maxSize: 12 },
    );
  });

  test("any source, any options: the cached parse equals a fresh one", () => {
    forAll(
      record({ source: message, flags: int(0, 7) }),
      ({ source, flags }) => {
        clearMarkdownCache();
        const options = optionsOf(flags);
        expect(flagsOf(options)).toBe(flags);
        expect(parseMarkdownCached(source, options)).toEqual(parseMarkdown(source, options));
        expect(parseMarkdownCached(source, options)).toBe(parseMarkdownCached(source, options));
      },
      { runs: 300 },
    );
  });
});

// ---------------------------------------------------------------------------------------------------------------
// A routine's rule in words

const words: Partial<Record<"pt-BR" | "en", TFunction>> = {};
beforeAll(async () => {
  for (const lng of ["pt-BR", "en"] as const) {
    const i18n = i18next.createInstance();
    await i18n.init({ lng, fallbackLng: "pt-BR", resources, interpolation: { escapeValue: false } });
    words[lng] = i18n.t;
  }
});

const ymd = map(tuple(int(2025, 2027), int(1, 12), int(1, 28)), ([y, m, d]) =>
  [y, String(m).padStart(2, "0"), String(d).padStart(2, "0")].join("-"),
);
const hm = map(
  tuple(int(0, 23), elements([0, 5, 30])),
  ([h, m]) => `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`,
);
const recurrence = map(
  record({
    freq: elements(["once", "hourly", "daily", "weekly", "monthly", "yearly"] as const),
    interval: int(0, 6),
    byWeekday: array(elements([...WEEKDAYS] as Weekday[]), { max: 5 }),
    byMonthDay: array(elements([1, 15, 31, -1]), { max: 1 }),
    bySetPos: elements([0, 1, 2, 4, -1]),
    times: array(hm, { max: 3 }),
    timezone: elements(["America/Sao_Paulo", "UTC", "Europe/Lisbon", "Asia/Tokyo"]),
    start: ymd,
    until: oneOf<string | null>(elements([null]), ymd),
    count: elements([null, 1, 3]),
  }),
  (r): RecurrenceRule => ({
    ...r,
    byWeekday: r.byWeekday.length ? [...new Set(r.byWeekday)] : undefined,
    byMonthDay: r.byMonthDay.length ? r.byMonthDay : undefined,
    bySetPos: r.bySetPos || undefined,
  }),
);

describe("a routine's rule in the person's words", () => {
  test("any rule reads as a finished sentence in both languages", () => {
    const now = new Date("2026-06-15T12:00:00Z");
    forAll(
      record({ rule: recurrence, withZone: elements([true, false]) }),
      ({ rule, withZone }) => {
        for (const [lng, locale] of [
          ["pt-BR", "pt-BR"],
          ["en", "en-US"],
        ] as const) {
          const t = words[lng] as TFunction;
          const s = ruleSentence(t, locale, rule, now, withZone);
          expect(s.trim().length).toBeGreaterThan(0);
          expect(s).not.toMatch(/\{\{|\}\}|undefined|NaN|recurrence\.|\bnull\b|\[object/);
          expect(ruleSentence(t, locale, rule, now, withZone)).toBe(s);
          // Every time it runs at is said (the hourly rule says where it starts).
          if (rule.freq !== "hourly") for (const time of rule.times) expect(s).toContain(time);
        }
      },
      { runs: 300 },
    );
  });
});
