import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, gzipSync, zstdCompressSync } from "node:zlib";
import { checkWebDist } from "../scripts/check-dist";

const REPO_ROOT = join(import.meta.dir, "../../..");

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeDist(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "doug-check-dist-"));
  tempDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

function validDistFiles(): Record<string, string> {
  return {
    "index.html":
      '<!doctype html><html><head><link rel="stylesheet" crossorigin href="/assets/app-critical-1.css" fetchpriority="high">' +
      '<script>window.__agentesDeferredCss=(window.__agentesDeferredCss||[]).concat("/assets/app-deferred-2.css");</script>' +
      '<noscript><link rel="stylesheet" crossorigin href="/assets/app-deferred-2.css"></noscript>' +
      '<script>var r={"files":["/assets/route-chat.js"],"routes":[]};</script>' +
      '<script type="module" crossorigin src="/assets/main-1.js"></script>' +
      '<link rel="modulepreload" crossorigin href="/assets/app-initial-2.js"></head><body><div id="root"></div></body></html>',
    "screen.html":
      '<!doctype html><html><head><script type="module" crossorigin src="/assets/screen-1.js"></script></head><body><div id="screen"></div></body></html>',
    "assets/main-1.js":
      'import "./app-initial-2.js";const el=document.getElementById("root");createRoot(el).render(null);',
    "assets/app-initial-2.js": 'import "./vendor-react-3.js";export const ready=true;',
    "assets/vendor-react-3.js": "export const react=1;",
    "assets/screen-1.js": 'import "./screen-shared-1.js";window.agentScreen={};',
    "assets/screen-shared-1.js": "export const seat=1;",
    "assets/route-chat.js": "export const chat=1;",
    "assets/app-critical-1.css": "body{color:#fff}",
    "assets/app-deferred-2.css": ".later{display:none}",
  };
}

describe("checkWebDist", () => {
  test("passes on a valid dist layout", () => {
    const dir = makeDist(validDistFiles());
    expect(checkWebDist(dir)).toEqual([]);
  });

  test("passes Vertra's asset-burst guard with no route table or transitive asset preloads", () => {
    const files = validDistFiles();
    files["index.html"] = (files["index.html"] ?? "").replace('"files":["/assets/route-chat.js"]', '"files":[]');
    files["assets/lazy-1.js"] = "const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=[])))=>i.map(i=>d[i]);";
    expect(checkWebDist(makeDist(files), { vertra: true })).toEqual([]);
  });

  test("checks Vertra sign-in including post-boot, without following lazy workspace links", () => {
    const files = validDistFiles();
    files["index.html"] = (files["index.html"] ?? "").replace('"files":["/assets/route-chat.js"]', '"files":[]');
    files["assets/login-1.js"] = 'import "./entry-views-1.js";';
    files["assets/entry-views-1.js"] = 'export const open = () => import("./workspace-views-2.js");';
    files["assets/workspace-views-2.js"] = "export const workspace=true;";
    files["assets/post-boot-1.js"] = 'import "./entry-views-1.js";';
    expect(checkWebDist(makeDist(files), { vertra: true })).toEqual([]);

    files["assets/post-boot-1.js"] = 'import "./shared-1.js";';
    files["assets/shared-1.js"] = 'import "./workspace-views-2.js";';
    expect(checkWebDist(makeDist(files), { vertra: true })).toEqual([
      "Vertra sign-in eagerly loads assets/workspace-views-2.js.",
    ]);
    expect(checkWebDist(makeDist(files))).toEqual([]);
  });

  test("fails Vertra's asset-burst guard on route preloads or transitive asset preloads", () => {
    const files = validDistFiles();
    files["assets/lazy-1.js"] =
      'const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["assets/shared-1.js","assets/app-critical-1.css"])))=>i.map(i=>d[i]);';
    files["assets/shared-1.js"] = "export const shared=1;";
    expect(checkWebDist(makeDist(files), { vertra: true })).toEqual([
      "index.html's ROUTE_FILES is not empty in the Vertra build.",
      "assets/lazy-1.js preloads 2 transitive asset dependencies in the Vertra build.",
    ]);
  });

  test("fails when index.html has no entry script or stylesheet", () => {
    const files = validDistFiles();
    files["index.html"] = '<!doctype html><html><head></head><body><div id="root"></div></body></html>';
    const dir = makeDist(files);
    const problems = checkWebDist(dir);
    expect(problems).toContain('index.html has no <script type="module" src="/assets/...">.');
    expect(problems).toContain('index.html has no <link rel="stylesheet" href="/assets/...">.');
  });

  test("fails when index.html points to a deleted entry chunk (404)", () => {
    const files = validDistFiles();
    delete files["assets/main-1.js"];
    const dir = makeDist(files);
    expect(checkWebDist(dir)).toContain("index.html references /assets/main-1.js, which is missing or empty on disk.");
  });

  test("fails when an entry script imports a missing chunk or cycles back to the entry", () => {
    const missing = validDistFiles();
    delete missing["assets/vendor-react-3.js"];
    expect(checkWebDist(makeDist(missing))).toContain(
      "assets/app-initial-2.js, loaded by index.html, imports missing chunk assets/vendor-react-3.js.",
    );

    const cycle = validDistFiles();
    cycle["assets/app-initial-2.js"] = 'import "./main-1.js";import "./vendor-react-3.js";';
    expect(checkWebDist(makeDist(cycle))).toContain(
      "assets/app-initial-2.js imports index.html's entry script assets/main-1.js back (import cycle).",
    );
  });

  test("fails when index.html entry graph lacks root mount or ROUTE_FILES leaks first-load assets", () => {
    const files = validDistFiles();
    files["assets/main-1.js"] = 'import "./app-initial-2.js";console.log("no root");';
    files["index.html"] = (files["index.html"] ?? "").replace(
      '["/assets/route-chat.js"]',
      '["/assets/route-chat.js","/assets/main-1.js","/assets/app-critical-1.css"]',
    );
    const problems = checkWebDist(makeDist(files));
    expect(problems).toContain("index.html's entry script graph does not mount #root.");
    expect(problems).toContain("index.html's ROUTE_FILES preloads /assets/main-1.js, which the page already loads.");
    expect(problems).toContain(
      "index.html's ROUTE_FILES preloads /assets/app-critical-1.css, which the page already loads.",
    );
  });

  test("fails when screen.html pulls in the main app", () => {
    const files = validDistFiles();
    files["assets/screen-1.js"] = 'import "./main-1.js";';
    const problems = checkWebDist(makeDist(files));
    expect(problems).toContain("screen.html's entry script graph pulls in the main web app (ADR 0098).");
  });

  test("fails when precompressed HTML copies are stale or corrupt", () => {
    const files = validDistFiles();
    const dir = makeDist(files);
    const htmlBuf = Buffer.from(files["index.html"] ?? "", "utf8");
    writeFileSync(join(dir, "index.html.gz"), gzipSync(htmlBuf));
    writeFileSync(join(dir, "index.html.br"), brotliCompressSync(htmlBuf));
    writeFileSync(join(dir, "index.html.zst"), zstdCompressSync(htmlBuf));
    expect(checkWebDist(dir)).toEqual([]);

    writeFileSync(join(dir, "index.html.gz"), gzipSync(Buffer.from("<html>stale</html>", "utf8")));
    writeFileSync(join(dir, "index.html.br"), brotliCompressSync(Buffer.from("<html>stale</html>", "utf8")));
    expect(checkWebDist(dir)).toEqual([
      "index.html.br does not match index.html on disk.",
      "index.html.gz does not match index.html on disk.",
    ]);
  });
});

describe("build and runtime boot integrity contracts", () => {
  test("apps/web build runs scripts/check-dist.ts after vite build", () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "apps/web/package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.build).toContain("vite build");
    expect(pkg.scripts?.build).toContain("scripts/check-dist.ts");
  });

  test("Dockerfile HEALTHCHECK verifies /api/health, index.html tags, and entry assets", () => {
    const dockerfile = readFileSync(join(REPO_ROOT, "Dockerfile"), "utf8");
    const hcLine = /HEALTHCHECK[^\n]*\n\s*CMD\s+([^\n]+)/.exec(dockerfile)?.[1] ?? "";
    expect(hcLine).toContain("/api/health");
    expect(hcLine).toContain("fetch(b+'/')");
    expect(hcLine).toContain("fetch(b+'/index.html')");
    expect(hcLine).toContain("module");
    expect(hcLine).toContain("stylesheet");
    expect(hcLine).toContain("fetch(b+sm[1])");
    expect(hcLine).toContain("fetch(b+cm[1])");
  });

  test("CI compose job verifies live assets and headless Chromium boot rendering", () => {
    const ci = readFileSync(join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(ci).toContain("/usr/bin/chromium --headless");
    expect(ci).toContain("http://127.0.0.1:3000/login");
    expect(ci).toContain("http://127.0.0.1:3000/screen.html");
    expect(ci).toContain("data-held");
  });
});
