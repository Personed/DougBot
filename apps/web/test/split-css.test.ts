import { expect, test } from "bun:test";
import { paintsFromCriticalCss } from "../src/lib/critical-paths";
import { deferredCssScript, isCriticalSelector, parseCssBlocks, splitCriticalCss, splitCss } from "../vite-split-css";

test("identifies critical selectors across login, home, channel, and global roots", () => {
  expect(isCriticalSelector(":root,[data-theme=dark]")).toBe(true);
  expect(isCriticalSelector("html[data-shape=lab] .shell")).toBe(true);
  expect(isCriticalSelector(".ac-btn:not(.ac-btn--danger)")).toBe(true);
  expect(isCriticalSelector(".sidebar,.nonexistent-modal")).toBe(true);
  expect(isCriticalSelector(":is(.sidebar,.nonexistent)::before")).toBe(true);

  expect(isCriticalSelector(".video-review-modal")).toBe(false);
  expect(isCriticalSelector("html[data-surface=extension] .shell")).toBe(false);
  expect(isCriticalSelector("[data-text-size=lg] body")).toBe(false);
});

test("keeps Geist Variable @font-face subsets in critical without splitting, defers secondary fonts and grain, and deduplicates @keyframes", () => {
  const sampleCss = [
    "@layer base;",
    "@font-face{font-family:Geist Variable;src:url(/assets/geist-latin.woff2) format('woff2');unicode-range:U+??,U+2000;}",
    "@font-face{font-family:Geist Variable;src:url(/assets/geist-cyrillic.woff2) format('woff2');unicode-range:U+400-45F;}",
    "@font-face{font-family:Space Grotesk Variable;src:url(/assets/space-grotesk-latin.woff2) format('woff2');unicode-range:U+??;}",
    "@font-face{font-family:JetBrains Mono Variable;src:url(/assets/jb-latin.woff2) format('woff2');unicode-range:U+??;}",
    '@layer base{:root,[data-theme=dark]{--vd-grain:url("/assets/grain.png");--bg:#000}.rare-widget{color:red}.ac-btn{padding:8px}}',
    "@keyframes boot-pulse{0%{opacity:.5}100%{opacity:1}}",
    "@keyframes unused-spin{to{transform:rotate(360deg)}}",
    ".boot{animation:boot-pulse 1s infinite}",
    ".unused-page{animation:unused-spin 1s linear}",
  ].join("");

  const { critical, deferred } = splitCriticalCss(sampleCss);

  expect(critical).toContain("@layer base;");
  expect(critical).not.toContain("boot-deferred");
  expect(critical).toContain("--vd-grain:none");
  expect(critical).toContain(".ac-btn{padding:8px}");
  expect(critical).toContain("@keyframes boot-pulse");
  expect(critical).toContain(".boot{animation:boot-pulse 1s infinite}");
  expect(critical).toContain("geist-latin.woff2");
  expect(critical).toContain("geist-cyrillic.woff2");

  expect(critical).not.toContain("space-grotesk-latin.woff2");
  expect(critical).not.toContain("jb-latin.woff2");
  expect(critical).not.toContain("grain.png");
  expect(critical).not.toContain(".rare-widget");
  expect(critical).not.toContain("unused-spin");
  expect(critical).not.toContain(".unused-page");

  expect(deferred).not.toContain("geist-latin.woff2");
  expect(deferred).not.toContain("geist-cyrillic.woff2");
  expect(deferred).toContain("space-grotesk-latin.woff2");
  expect(deferred).toContain("jb-latin.woff2");
  expect(deferred).not.toContain("@keyframes boot-pulse");
  expect(deferred).toContain('@media (min-width:769px){:root,[data-theme=dark]{--vd-grain:url("/assets/grain.png")}}');
  expect(deferred).toContain(".rare-widget{color:red}");
  expect(deferred).toContain("@keyframes unused-spin");
  expect(deferred).toContain(".unused-page{animation:unused-spin 1s linear}");
});

test("adds no layer: the deferred file is the bundle's whole sequence, the critical rules again, so the cascade is the bundle's", () => {
  // A page's rule before the kit's layer and a kit rule after it with less specificity (vidro.css's `:where`): in the
  // bundle the page's rule wins. In a layer of its own it would lose to every unlayered rule.
  const sampleCss = [
    "@layer base;",
    ".sidebar{color:gray}",
    ".arrival-chat .ai-panel{border:0}",
    "@layer base{.ac-btn{padding:4px}}",
    ".shell{color:white}",
    ":where([data-theme] .ac-card){border:1px solid}",
  ].join("");

  const { critical, deferred } = splitCriticalCss(sampleCss);

  for (const file of [critical, deferred]) expect(file).not.toContain("boot-deferred");
  expect(critical).toBe("@layer base;.sidebar{color:gray}@layer base{.ac-btn{padding:4px}}.shell{color:white}");
  expect(deferred).toBe(sampleCss);
});

test("handles semicolons and braces inside strings cleanly", () => {
  const nodes = parseCssBlocks('.auth__mark:after{content:";{}";color:red}.sidebar{display:flex}');
  expect(nodes.length).toBe(2);
  expect(nodes[0]!.header).toBe(".auth__mark:after");
  expect(nodes[1]!.header).toBe(".sidebar");
});

test("splitCss rewrites removed initial CSS references in JS chunks and ROUTE_FILES to app-critical", () => {
  const emitted: Array<{ fileName: string; source: string }> = [];
  const bigCss = `.auth{display:grid}.unused-big{${"color:red;".repeat(4000)}}`;
  const bundle: Record<string, unknown> = {
    "index.html": {
      type: "asset",
      fileName: "index.html",
      source:
        '<html><head><link rel="stylesheet" crossorigin href="/assets/app-initial-OLD.css"><script>const r=["/assets/app-initial-OLD.css"];</script></head></html>',
    },
    "assets/app-initial-OLD.css": {
      type: "asset",
      fileName: "assets/app-initial-OLD.css",
      source: bigCss,
    },
    "assets/AuthPage-123.js": {
      type: "chunk",
      fileName: "assets/AuthPage-123.js",
      code: 'preload(["assets/app-initial-OLD.css"])',
      viteMetadata: { importedCss: new Set(["assets/app-initial-OLD.css"]) },
    },
  };

  const plugin = splitCss();
  const hook = plugin.generateBundle as (
    this: { emitFile: (f: { type: "asset"; fileName: string; source: string }) => string },
    opts: unknown,
    b: typeof bundle,
  ) => void;
  hook.call(
    {
      emitFile(f) {
        emitted.push(f);
        return f.fileName;
      },
    },
    {},
    bundle,
  );

  const crit = emitted.find((e) => e.fileName.includes("app-critical-"));
  const def = emitted.find((e) => e.fileName.includes("app-deferred-"));
  expect(crit).toBeDefined();
  expect(def).toBeDefined();
  expect(bundle["assets/app-initial-OLD.css"]).toBeUndefined();
  const authChunk = bundle["assets/AuthPage-123.js"] as {
    code: string;
    viteMetadata: { importedCss: Set<string> };
  };
  expect(authChunk.code).toBe(`preload(["${crit!.fileName}"])`);
  expect(authChunk.viteMetadata.importedCss.has("assets/app-initial-OLD.css")).toBe(false);
  expect(authChunk.viteMetadata.importedCss.has(crit!.fileName)).toBe(true);
  const outHtml = (bundle["index.html"] as { source: string }).source;
  expect(outHtml).not.toContain("app-initial-OLD.css");
  expect(outHtml).toContain(`href="/${crit!.fileName}" fetchpriority="high"`);
  expect(outHtml).toContain(`window.__agentesDeferredCss`);
  expect(outHtml).toContain(`<noscript><link rel="stylesheet" crossorigin href="/${def!.fileName}"></noscript>`);
});

test("splitCss keeps @font-face in app-critical without emitting competing font preloads", () => {
  const emitted: Array<{ fileName: string; source: string }> = [];
  const bigCss = `@font-face{font-family:Geist Variable;src:url(/assets/geist-latin-wght-normal-XYZ.woff2) format("woff2")}.auth{display:grid}.unused{${"color:blue;".repeat(4000)}}`;
  const bundle: Record<string, unknown> = {
    "index.html": {
      type: "asset",
      fileName: "index.html",
      source:
        '<html><head><link rel="stylesheet" crossorigin href="/assets/app-OLD.css"><script type="module" src="/assets/m.js"></script></head></html>',
    },
    "assets/app-OLD.css": {
      type: "asset",
      fileName: "assets/app-OLD.css",
      source: bigCss,
    },
  };

  const plugin = splitCss();
  const hook = plugin.generateBundle as (
    this: { emitFile: (f: { type: "asset"; fileName: string; source: string }) => string },
    opts: unknown,
    b: typeof bundle,
  ) => void;
  hook.call(
    {
      emitFile(f) {
        emitted.push(f);
        return f.fileName;
      },
    },
    {},
    bundle,
  );

  const crit = emitted.find((e) => e.fileName.includes("app-critical-"));
  expect(crit).toBeDefined();
  expect(crit!.source).toContain("geist-latin-wght-normal-XYZ.woff2");
  const outHtml = (bundle["index.html"] as { source: string }).source;
  const critTag = `<link rel="stylesheet" crossorigin href="/${crit!.fileName}" fetchpriority="high">`;
  expect(outHtml).toContain(critTag);
  expect(outHtml).not.toContain('as="font"');
});

test("links the deferred stylesheet at once on a first screen the critical one wasn't cut for", () => {
  for (const path of ["/", "/login", "/org/abc", "/org/abc/home", "/org/abc/c/xyz", "/org/abc/dm/agent/a1"]) {
    expect(paintsFromCriticalCss(path)).toBe(true);
  }
  for (const path of ["/download", "/baixar", "/p/token", "/invite/tok", "/reportabug", "/org/abc/settings"]) {
    expect(paintsFromCriticalCss(path)).toBe(false);
  }

  const script = deferredCssScript("/assets/app-deferred-x.css");
  const run = (pathname: string) => {
    const appended: Array<{ rel: string; href: string }> = [];
    const win: { __agentesDeferredCss?: string[] } = {};
    const doc = {
      createElement: () => ({ rel: "", href: "", crossOrigin: null as string | null }),
      head: { appendChild: (el: { rel: string; href: string }) => appended.push(el) },
    };
    new Function("window", "document", "location", script)(win, doc, { pathname });
    return { queued: win.__agentesDeferredCss, appended };
  };
  expect(run("/download")).toEqual({
    queued: ["/assets/app-deferred-x.css"],
    appended: [expect.objectContaining({ rel: "stylesheet", href: "/assets/app-deferred-x.css" })],
  });
  expect(run("/org/abc/home")).toEqual({ queued: ["/assets/app-deferred-x.css"], appended: [] });
});
