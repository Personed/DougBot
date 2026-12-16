import type { Plugin } from "vite";

/** The web app's entry module: the page that doesn't reach it stays on the boot skeleton for good. */
const APP_ENTRY = /apps[\\/]web[\\/]src[\\/]main\.tsx$/;

/** The pages the build writes, and whether each one is the web app (its entry, stylesheets and route table). */
const PAGES: readonly { html: string; app: boolean }[] = [
  { html: "index.html", app: true },
  { html: "screen.html", app: false },
];

export type IntegrityChunk = {
  type: "chunk";
  fileName: string;
  isEntry: boolean;
  facadeModuleId: string | null;
  imports: string[];
  moduleIds: string[];
};
export type IntegrityAsset = { type: "asset"; fileName: string; source: string | Uint8Array };
export type IntegrityBundle = Record<string, IntegrityChunk | IntegrityAsset>;

const NOSCRIPT_RE = /<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi;
const TAG_RE = /<(?:script|link)\b[^>]*>/gi;
const attr = (tag: string, name: string) =>
  new RegExp(`\\b${name}=(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i")
    .exec(tag)
    ?.slice(1)
    .find((v) => v !== undefined);

/** The module scripts' `src` and the stylesheets' `href` a page loads (a `<noscript>` fallback is not loaded). */
export function pageTags(html: string) {
  const scripts: string[] = [];
  const stylesheets: string[] = [];
  for (const tag of html.replace(NOSCRIPT_RE, "").match(TAG_RE) ?? []) {
    const lower = tag.toLowerCase();
    if (lower.startsWith("<script") && attr(tag, "type") === "module") {
      const src = attr(tag, "src");
      if (src) scripts.push(src);
    } else if (lower.startsWith("<link") && attr(tag, "rel") === "stylesheet") {
      const href = attr(tag, "href");
      if (href) stylesheets.push(href);
    }
  }
  return { scripts, stylesheets };
}

/** The files index.html's inline script preloads per route (vite-route-preload.ts), or none. */
function routeFiles(html: string): string[] {
  const list = /"files":(\[[^\]]*\])/.exec(html)?.[1];
  if (!list) return [];
  try {
    const files: unknown = JSON.parse(list);
    return Array.isArray(files) ? files.filter((f): f is string => typeof f === "string") : [];
  } catch {
    return [];
  }
}

/**
 * What would leave a built page unable to start, one line each; empty when every page loads.
 *
 * A chunk group once moved index.html's entry and `main.tsx` out of the entry chunk and left it holding only
 * stylesheets: Vite took it for a pure CSS chunk and deleted it, and index.html shipped with no module script and
 * no stylesheet, so the web and desktop apps sat on the boot skeleton forever. A group that sends the entry chunk
 * through an import cycle instead has Vite inline it and then delete the very file the page names: a 404. Both are
 * caught here, from the bundle as it is written:
 * - every page has its entry chunk and loads it with `<script type="module" src="/assets/…">`; index.html also has a
 *   `<link rel="stylesheet" href="/assets/…">`;
 * - every `/assets/…` file a page names (scripts, stylesheets, preloads, the deferred stylesheet, the language and
 *   route tables) and every chunk an entry imports, however deep, is in the bundle;
 * - no chunk an entry imports imports the entry back;
 * - index.html's entry reaches `main.tsx`, and its route table never preloads the entry or the first stylesheets.
 */
export function htmlIntegrityProblems(bundle: IntegrityBundle, base = "/"): string[] {
  const problems: string[] = [];
  const chunks = Object.values(bundle).filter((c): c is IntegrityChunk => c.type === "chunk");
  const byName = new Map(chunks.map((c) => [c.fileName, c]));
  const assetsAt = `${base}assets/`;
  const escaped = assetsAt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const assetRef = new RegExp(`${escaped}[^"'\\s)<>,;]+`, "g");
  const fileOf = (url: string) => url.slice(base.length).split(/[?#]/)[0] ?? "";

  for (const page of PAGES) {
    const asset = bundle[page.html];
    if (asset?.type !== "asset") continue;
    const html = typeof asset.source === "string" ? asset.source : new TextDecoder().decode(asset.source);
    const { scripts, stylesheets } = pageTags(html);
    const own = (url: string) => url.startsWith(assetsAt);

    if (!scripts.some(own)) problems.push(`${page.html} has no <script type="module" src="${assetsAt}…">.`);
    if (page.app && !stylesheets.some(own))
      problems.push(`${page.html} has no <link rel="stylesheet" href="${assetsAt}…">.`);

    for (const url of new Set(html.match(assetRef) ?? [])) {
      if (!bundle[fileOf(url)]) problems.push(`${page.html} names ${url}, which the build doesn't write (a 404).`);
    }

    const entry = chunks.find((c) => c.isEntry && c.facadeModuleId?.replaceAll("\\", "/").endsWith(`/${page.html}`));
    if (!entry) {
      problems.push(
        `${page.html} has no entry chunk: Vite dropped it (a chunk group left it only stylesheets, or put it in an import cycle).`,
      );
      continue;
    }
    if (!scripts.includes(`${base}${entry.fileName}`))
      problems.push(`${page.html} doesn't load its entry chunk ${base}${entry.fileName} as a module script.`);

    const seen = new Set<string>();
    const modules: string[] = [];
    const walk = (chunk: IntegrityChunk) => {
      if (seen.has(chunk.fileName)) return;
      seen.add(chunk.fileName);
      modules.push(...chunk.moduleIds);
      for (const name of chunk.imports) {
        if (name === entry.fileName)
          problems.push(
            `${chunk.fileName} imports ${page.html}'s entry chunk ${entry.fileName} back (an import cycle).`,
          );
        const next = byName.get(name);
        if (next) walk(next);
        else if (!bundle[name])
          problems.push(`${chunk.fileName}, loaded by ${page.html}, imports ${name}, which is missing.`);
      }
    };
    walk(entry);

    if (!page.app) continue;
    if (!modules.some((id) => APP_ENTRY.test(id)))
      problems.push(`${page.html}'s entry chunk ${entry.fileName} doesn't reach src/main.tsx.`);
    const first = new Set([...scripts, ...stylesheets].filter(own));
    for (const file of routeFiles(html)) {
      if (first.has(file)) problems.push(`${page.html}'s route table preloads ${file}, which the page loads itself.`);
    }
  }
  return problems;
}

/** Fails the build when a page it writes couldn't start (`htmlIntegrityProblems`); last of the build's plugins. */
export function htmlIntegrity(): Plugin {
  let base = "/";
  return {
    name: "doug:html-integrity",
    apply: "build",
    enforce: "post",
    configResolved(config) {
      base = config.base;
    },
    generateBundle(_options, bundle) {
      const problems = htmlIntegrityProblems(bundle as unknown as IntegrityBundle, base);
      if (problems.length > 0) {
        this.error(
          `The built pages can't start. Check the chunk groups in vite.config.ts:\n${problems.map((p) => `- ${p}`).join("\n")}`,
        );
      }
    },
  };
}
