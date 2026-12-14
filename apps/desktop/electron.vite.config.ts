import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import type { Plugin } from "vite";

/**
 * A sandboxed preload can't load a second file, and rollup puts what several entries share in a chunk the entry then
 * requires. This gives each preload its own copy of what it imports from `electron/shared` (the tables of commands):
 * a module under another query is another module, so nothing is shared and each `.cjs` stands alone.
 */
function ownCopyOfShared(): Plugin {
  return {
    name: "talos-own-copy-of-shared",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer || !/\/shared\/[\w-]+$/.test(source) || importer.includes("?copy=")) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved || resolved.external) return null;
      const entry = /\/([\w-]+)\.ts$/.exec(importer)?.[1] ?? "preload";
      return `${resolved.id}?copy=${entry}`;
    },
  };
}

/**
 * The desktop app's three builds (ADR 0036): the main process (Node, ESM), the preloads (sandboxed, CommonJS: a
 * sandboxed preload can't load anything of its own, so each is one file with nothing but `electron` required), and the
 * renderer (the app's own pages: the windows' `index.html` and the main window's cover). `bun run dev` serves the same
 * renderer in a normal browser against the fake runner (vite.config.ts); `electron-vite dev` runs the real app.
 */
export default defineConfig({
  main: {
    // The workspace's own packages are bundled in (they ship as source); every other dependency stays a `require`.
    plugins: [externalizeDepsPlugin({ exclude: ["@talos/adapters", "@talos/client", "@talos/i18n", "@talos/ui"] })],
    build: {
      outDir: "out/main",
      target: "node24",
      rollupOptions: {
        input: { start: resolve("electron/main/start.ts"), index: resolve("electron/main/index.ts") },
        output: { format: "es", entryFileNames: "[name].js", chunkFileNames: "chunks/[name]-[hash].js" },
      },
    },
  },
  preload: {
    // Bundled whole: nothing a sandboxed preload may not load is left as a `require`.
    plugins: [ownCopyOfShared(), externalizeDepsPlugin({ exclude: [] })],
    build: {
      outDir: "out/preload",
      rollupOptions: {
        input: {
          app: resolve("electron/preload/app.ts"),
          "main-window": resolve("electron/preload/main-window.ts"),
          "local-app-window": resolve("electron/preload/local-app-window.ts"),
          cover: resolve("electron/preload/cover.ts"),
        },
        output: { format: "cjs", entryFileNames: "[name].cjs" },
      },
    },
  },
  renderer: {
    root: ".",
    base: "./",
    plugins: [react()],
    server: { port: 1420, strictPort: true },
    build: {
      outDir: "out/renderer",
      target: "chrome140",
      sourcemap: false,
      // The windows' app (index.html) and the main window's cover (cover.html), on its own: small, and it opens
      // without the rest.
      rollupOptions: { input: { main: resolve("index.html"), cover: resolve("cover.html") } },
    },
  },
});
