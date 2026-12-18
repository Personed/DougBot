import type { Plugin } from "vite";
import { pageTags } from "./vite-html-integrity";

/** Where index.html's inline script takes each route's files: empty in development, where it preloads nothing. */
export const ROUTE_FILES = '/* ROUTE_FILES */ { "files": [], "routes": [] }';

/**
 * The addresses a route file answers, as a pattern on `location.pathname`, from its name (TanStack's flat files):
 * `org.$orgId.c.$channelId.tsx` is `/org/<id>/c/<id>` and what is under it, `org.$orgId.index.tsx` only `/org/<id>`,
 * `org.$orgId.settings_.$section.tsx` (`_`: not nested in `settings`) `/org/<id>/settings/<id>`. `__root` is none.
 */
export function routePattern(file: string): string | null {
  const name = file.replace(/\.tsx?$/, "");
  if (name === "__root") return null;
  const parts = name.split(".");
  const index = parts.at(-1) === "index";
  const segments = (index ? parts.slice(0, -1) : parts).map((p) => {
    const seg = p.replace(/_$/, "");
    return seg.startsWith("$") ? "[^/]+" : seg.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
  });
  const path = segments.length ? `/${segments.join("/")}` : "";
  return index ? `^${path}/?$` : `^${path}(?:/|$)`;
}

/** The route file a split chunk's facade is (`…/src/routes/<file>?tsr-split=component`), or null. */
export function routeFileOf(id: string): string | null {
  const m = /\/apps\/web\/src\/routes\/([^/?]+\.tsx?)\?tsr-split=component/.exec(id.replaceAll("\\", "/"));
  return m?.[1] ?? null;
}

interface BundleChunk {
  type: "chunk";
  fileName: string;
  facadeModuleId: string | null;
  imports: string[];
  isEntry: boolean;
  viteMetadata?: { importedCss: Set<string> };
}

/**
 * A route's page loads beside the app instead of after it: `autoCodeSplitting` keeps each page out of the first load,
 * which then waits for the app to start, the session to answer and the router to ask for it, one hop after another.
 * The built index.html gets, for each route, the page's chunk with what it imports that the first load doesn't
 * have, and its inline script preloads the files of the routes the address opens (the workspace's shell and the
 * conversation, on a reload of one), as the language's file is (vite-locale-preload.ts). Any other address, the
 * sign-in among them, preloads nothing more.
 */
export function preloadRoutes(): Plugin {
  let base = "/";
  return {
    name: "agentes:preload-routes",
    apply: "build",
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const chunks = new Map<string, BundleChunk>();
        for (const out of Object.values(ctx.bundle ?? {}))
          if (out.type === "chunk") chunks.set(out.fileName, out as unknown as BundleChunk);
        // What the first load has already: the page's entry and everything it imports.
        const entry = ctx.chunk && chunks.get(ctx.chunk.fileName);
        const first = new Set<string>();
        const walk = (name: string, into: Set<string>, skip?: Set<string>) => {
          if (into.has(name) || skip?.has(name)) return;
          into.add(name);
          for (const dep of chunks.get(name)?.imports ?? []) walk(dep, into, skip);
        };
        if (entry) walk(entry.fileName, first);
        // A split route may import the same CSS as the entry, even through an unrelated JS chunk.
        // Keep its stylesheet out of the preload table when the initial HTML or its graph already owns it.
        const firstCss = new Set(pageTags(html).stylesheets);
        for (const name of first) {
          for (const css of chunks.get(name)?.viteMetadata?.importedCss ?? []) firstCss.add(base + css);
        }
        // One list of files and each route's places in it: the routes share most of their files.
        const files: string[] = [];
        const place = new Map<string, number>();
        const at = (file: string) => {
          let i = place.get(file);
          if (i === undefined) {
            i = files.push(file) - 1;
            place.set(file, i);
          }
          return i;
        };
        const routes: [string, number[]][] = [];
        for (const chunk of chunks.values()) {
          const file = chunk.facadeModuleId ? routeFileOf(chunk.facadeModuleId) : null;
          const pattern = file ? routePattern(file) : null;
          if (!pattern) continue;
          const own = new Set<string>();
          walk(chunk.fileName, own, first);
          // Mega-routes (e.g. agent config with 200+ chunks) bloat index.html's inline ROUTE_FILES table; preload only their entry chunk.
          if (own.size > 45) {
            own.clear();
            own.add(chunk.fileName);
          }
          const mine = [...own].flatMap((name) => [
            at(base + name),
            ...[...(chunks.get(name)?.viteMetadata?.importedCss ?? [])]
              .filter((css) => !firstCss.has(base + css))
              .map((css) => at(base + css)),
          ]);
          routes.push([pattern, mine]);
        }
        routes.sort((a, b) => a[0].localeCompare(b[0]));
        return html.replace(ROUTE_FILES, JSON.stringify({ files, routes }));
      },
    },
  };
}
