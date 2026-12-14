import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync, gunzipSync, zstdDecompressSync } from "node:zlib";

const ROOT_MARKER_RE = /getElementById\(\s*["'`]root["'`]\s*\)|\bcreateRoot\b/;
const SCREEN_FORBIDDEN_CODE_RE = /\b(?:createRoot|RouterProvider)\b|getElementById\(\s*["'`]root["'`]\s*\)/;
const APP_STYLESHEET_RE = /\/assets\/(?:app-critical-|app-deferred-|main-[^/]+\.css)/;
const NOSCRIPT_RE = /<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi;
const INLINE_SCRIPT_BODY_RE = /(<script\b(?![^>]*\bsrc=)[^>]*>)[\s\S]*?(<\/script>)/gi;
const TAG_RE = /<(?:script|link)\b[^>]*>/gi;
const ASSET_REF_RE = /\/assets\/[^"'\s)<>,;]+/g;
const STATIC_IMPORT_RE = /(?:^|[;}\n\r])\s*(?:import|export)\s*(?:[^"'`]*?\bfrom\s*)?["']([^"']+)["']/gm;
const MAP_DEPS_FILES_RE = /m\.f\|\|\(m\.f=(\[[\s\S]*?\])\)/g;

type BunLike = {
  Transpiler: new (opts: {
    loader: "js";
  }) => {
    scanImports(code: string): Array<{ kind: string; path: string }>;
  };
};

function attr(tag: string, name: string): string | undefined {
  return new RegExp(`\\b${name}=(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i")
    .exec(tag)
    ?.slice(1)
    .find((v) => v !== undefined);
}

function pageTags(html: string): { scripts: string[]; stylesheets: string[]; modulepreloads: string[] } {
  const scripts: string[] = [];
  const stylesheets: string[] = [];
  const modulepreloads: string[] = [];
  const cleaned = html.replace(NOSCRIPT_RE, "").replace(INLINE_SCRIPT_BODY_RE, "$1$2");
  for (const tag of cleaned.match(TAG_RE) ?? []) {
    const lower = tag.toLowerCase();
    if (lower.startsWith("<script") && attr(tag, "type")?.toLowerCase() === "module") {
      const src = attr(tag, "src");
      if (src) scripts.push(src);
    } else if (lower.startsWith("<link")) {
      const rel = attr(tag, "rel")?.toLowerCase();
      const href = attr(tag, "href");
      if (!href) continue;
      if (rel === "stylesheet") stylesheets.push(href);
      else if (rel === "modulepreload") modulepreloads.push(href);
    }
  }
  return { scripts, stylesheets, modulepreloads };
}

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

function staticImports(code: string): string[] {
  const bunGlobal = (globalThis as { Bun?: BunLike }).Bun;
  if (bunGlobal?.Transpiler) {
    return new bunGlobal.Transpiler({ loader: "js" })
      .scanImports(code)
      .filter((imp) => imp.kind === "import-statement")
      .map((imp) => imp.path);
  }
  const found: string[] = [];
  STATIC_IMPORT_RE.lastIndex = 0;
  for (let match = STATIC_IMPORT_RE.exec(code); match !== null; match = STATIC_IMPORT_RE.exec(code)) {
    if (match[1]) found.push(match[1]);
  }
  return found;
}

function nonEmptyFile(distDir: string, relPath: string): boolean {
  const full = join(distDir, relPath);
  if (!existsSync(full)) return false;
  try {
    return statSync(full).size > 0;
  } catch {
    return false;
  }
}

function resolveImportPath(fromRel: string, specifier: string): string | null {
  if (specifier.startsWith("/assets/")) return specifier.slice(1).split(/[?#]/)[0] ?? null;
  if (!specifier.startsWith(".")) return null;
  const resolved = posix.normalize(posix.join(posix.dirname(fromRel), specifier.split(/[?#]/)[0] ?? ""));
  if (resolved.startsWith("..") || resolved.startsWith("/")) return null;
  return resolved;
}

const PRECOMPRESSED_DECODERS: ReadonlyArray<readonly [string, (buf: Uint8Array) => Buffer]> = [
  [".zst", zstdDecompressSync],
  [".br", brotliDecompressSync],
  [".gz", gunzipSync],
];

function checkPrecompressedCopies(distDir: string, relPath: string, rawBytes: Buffer, problems: string[]) {
  for (const [ext, decompress] of PRECOMPRESSED_DECODERS) {
    const gzPath = join(distDir, `${relPath}${ext}`);
    if (!existsSync(gzPath)) continue;
    try {
      const decoded = decompress(readFileSync(gzPath));
      if (Buffer.compare(decoded, rawBytes) !== 0) {
        problems.push(`${relPath}${ext} does not match ${relPath} on disk.`);
      }
    } catch {
      problems.push(`${relPath}${ext} failed to decompress.`);
    }
  }
}

export interface CheckWebDistOptions {
  /** Vertra's edge rate-limits a visitor's burst: its build never preloads a dynamic import's transitive assets. */
  vertra?: boolean;
}

function collectFiles(dir: string, prefix = ""): string[] {
  const files: string[] = [];
  if (!existsSync(dir)) return files;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...collectFiles(join(dir, entry.name), rel));
    else if (entry.isFile()) files.push(rel);
  }
  return files;
}

/**
 * Verifies a built `apps/web/dist` directory on disk, independent of Vite plugins, so broken HTML
 * (missing module scripts, missing stylesheets, missing asset references, stale precompressed HTML,
 * import cycles back to an entry chunk, or `/screen.html` pulling in the main web app) fails the build
 * before packaging. With `vertra`, it also proves that routes do not start with a burst of transitive
 * JavaScript preloads, which Vertra Shield answers with 429 before the request reaches the app.
 */
export function checkWebDist(distDir: string, options: CheckWebDistOptions = {}): string[] {
  const problems: string[] = [];
  const pages: ReadonlyArray<{ html: string; app: boolean }> = [
    { html: "index.html", app: true },
    { html: "screen.html", app: false },
  ];

  const assets = options.vertra ? collectFiles(join(distDir, "assets"), "assets") : [];
  for (const page of pages) {
    if (!nonEmptyFile(distDir, page.html)) {
      problems.push(`${page.html} is missing or empty in ${distDir}.`);
      continue;
    }

    const rawBytes = readFileSync(join(distDir, page.html));
    checkPrecompressedCopies(distDir, page.html, rawBytes, problems);
    const html = rawBytes.toString("utf8");
    const { scripts, stylesheets, modulepreloads } = pageTags(html);
    const assetScripts = scripts.filter((src) => src.startsWith("/assets/"));
    const assetSheets = stylesheets.filter((href) => href.startsWith("/assets/"));

    if (assetScripts.length === 0) {
      problems.push(`${page.html} has no <script type="module" src="/assets/...">.`);
    }
    if (page.app && assetSheets.length === 0) {
      problems.push(`${page.html} has no <link rel="stylesheet" href="/assets/...">.`);
    }

    for (const ref of new Set(html.match(ASSET_REF_RE) ?? [])) {
      const rel = ref.slice(1).split(/[?#]/)[0] ?? "";
      if (!nonEmptyFile(distDir, rel)) {
        problems.push(`${page.html} references ${ref}, which is missing or empty on disk.`);
      }
    }

    if (page.app) {
      const preloadSet = new Set(modulepreloads);
      for (const entryUrl of assetScripts) {
        if (preloadSet.has(entryUrl)) {
          problems.push(`${page.html} self-preloads its own entry script ${entryUrl}.`);
        }
      }
      const firstLoad = new Set([...assetScripts, ...assetSheets]);
      for (const file of routeFiles(html)) {
        if (firstLoad.has(file)) {
          problems.push(`${page.html}'s ROUTE_FILES preloads ${file}, which the page already loads.`);
        }
      }
      if (options.vertra && !/"files"\s*:\s*\[\s*\]/.test(html)) {
        problems.push(`${page.html}'s ROUTE_FILES is not empty in the Vertra build.`);
      }
    } else {
      for (const href of assetSheets) {
        if (APP_STYLESHEET_RE.test(href)) {
          problems.push(`${page.html} loads app stylesheet ${href}.`);
        }
      }
    }

    const entryRelPaths = assetScripts.map((src) => src.slice(1).split(/[?#]/)[0] ?? "").filter(Boolean);
    const entrySet = new Set(entryRelPaths);
    const visited = new Set<string>();
    const combinedCode: string[] = [];

    const walkChunk = (relPath: string) => {
      if (visited.has(relPath)) return;
      visited.add(relPath);
      if (!nonEmptyFile(distDir, relPath)) return;
      const code = readFileSync(join(distDir, relPath), "utf8");
      combinedCode.push(code);
      for (const spec of staticImports(code)) {
        const dep = resolveImportPath(relPath, spec);
        if (!dep) continue;
        if (entrySet.has(dep)) {
          problems.push(`${relPath} imports ${page.html}'s entry script ${dep} back (import cycle).`);
        }
        if (!nonEmptyFile(distDir, dep)) {
          problems.push(`${relPath}, loaded by ${page.html}, imports missing chunk ${dep}.`);
          continue;
        }
        walkChunk(dep);
      }
    };

    for (const entry of entryRelPaths) {
      if (nonEmptyFile(distDir, entry)) walkChunk(entry);
    }

    if (combinedCode.length > 0) {
      const merged = combinedCode.join("\n");
      if (page.app && !ROOT_MARKER_RE.test(merged)) {
        problems.push(`${page.html}'s entry script graph does not mount #root.`);
      }
      if (!page.app && SCREEN_FORBIDDEN_CODE_RE.test(merged)) {
        problems.push(`${page.html}'s entry script graph pulls in the main web app (ADR 0098).`);
      }
    }

    if (options.vertra && page.app) {
      // The router loads these after the HTML. A static dependency of post-boot can
      // fetch the whole workspace on /login even when no route is preloaded.
      for (const ref of modulepreloads) {
        if (ref.startsWith("/assets/")) walkChunk(ref.slice(1));
      }
      for (const rel of assets) {
        if (/^assets\/(?:login|signup|post-boot|entry-views)-[^/]+\.js$/.test(rel)) walkChunk(rel);
      }
      for (const rel of visited) {
        if (/^assets\/(?:workspace|public)-views-/.test(rel)) {
          problems.push(`Vertra sign-in eagerly loads ${rel}.`);
        }
      }
    }
  }

  if (options.vertra) {
    for (const rel of assets) {
      if (!rel.endsWith(".js")) continue;
      const code = readFileSync(join(distDir, rel), "utf8");
      MAP_DEPS_FILES_RE.lastIndex = 0;
      for (let match = MAP_DEPS_FILES_RE.exec(code); match !== null; match = MAP_DEPS_FILES_RE.exec(code)) {
        let files: unknown;
        try {
          files = JSON.parse(match[1] ?? "[]");
        } catch {
          problems.push(`${rel} has an unreadable __vite__mapDeps file list.`);
          continue;
        }
        const preloadFiles = Array.isArray(files)
          ? files.filter((f): f is string => typeof f === "string" && (f.endsWith(".js") || f.endsWith(".css")))
          : [];
        if (preloadFiles.length > 0) {
          problems.push(`${rel} preloads ${preloadFiles.length} transitive asset dependencies in the Vertra build.`);
        }
      }
    }
  }

  return problems;
}

const isMain = process.argv[1] ? resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false;
if (isMain) {
  const distDir = resolve(process.argv[2] ?? "dist");
  const problems = checkWebDist(distDir, { vertra: process.env.TALOS_VERTRA_BUILD === "1" });
  if (problems.length > 0) {
    console.error(`Web dist verification failed for ${distDir}:`);
    for (const problem of problems) console.error(`- ${problem}`);
    process.exit(1);
  }
  console.log(`check-dist ok: ${distDir}`);
}
