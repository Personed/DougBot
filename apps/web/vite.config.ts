import { fileURLToPath } from "node:url";
import babel from "@rolldown/plugin-babel";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { bootStyles } from "./vite-boot-styles";
import { headOrder } from "./vite-head-order";
import { htmlIntegrity } from "./vite-html-integrity";
import { preloadLocale } from "./vite-locale-preload";
import { precompress } from "./vite-precompress";
import { releaseNotes } from "./vite-release-notes";
import { preloadRoutes } from "./vite-route-preload";
import { screenAlone } from "./vite-screen-alone";
import { splitCss } from "./vite-split-css";

// In development the web app runs on Vite (port 5173) and proxies /api,
// including the WebSocket at /api/ws, to the server (port 3000). In
// production the server serves the built files itself (WEB_DIR), so one
// process serves the API, the WebSocket and the app.
// React Compiler: components and hooks are memoized at build time (what doesn't follow the rules of
// React is left as written; `"use no memo"` opts a file out).
export default defineConfig(({ mode }) => {
  const lowMemoryBuild = mode === "vertra";

  return {
    plugins: [
      // Vertra trades lazy route splitting for one large application chunk: a few large parallel requests pass
      // its edge rate limit while dozens of small route chunks were answered 429 before the app could boot.
      tanstackRouter({ target: "react", autoCodeSplitting: !lowMemoryBuild }),
      react(),
      babel({
        presets: [reactCompilerPreset()],
        // Type-only TypeScript has no components for the React Compiler; memory-limited deploy builds keep it out of Babel.
        ...(lowMemoryBuild ? { include: /\.tsx(?:$|\?)/, exclude: /node_modules/ } : {}),
      }),
      preloadLocale(),
      // The pages the address opens load beside the app, not after it (vite-route-preload.ts). Vertra's edge
      // rate-limits a visitor who starts dozens of asset requests at once, so its build lets routes load naturally.
      ...(lowMemoryBuild ? [] : [preloadRoutes()]),
      // Doug: the first paint keeps its stylesheets and their order (vite-boot-styles.ts).
      bootStyles(),
      // What a new version brings, for the card an open tab shows after an update (vite-release-notes.ts).
      releaseNotes(),
      splitCss(),
      headOrder(),
      precompress(),
      // The phone's screen page never runs the web app (vite-screen-alone.ts, ADR 0098).
      screenAlone(),
      // Every page the build writes loads its entry and files, or the build fails (vite-html-integrity.ts).
      htmlIntegrity(),
    ],
    // One copy of Yjs: it checks its own types with instanceof (live files, ADR 0196).
    resolve: {
      alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
      dedupe: ["yjs", "lib0", "y-protocols", "prosemirror-model", "prosemirror-state", "prosemirror-view"],
    },
    server: {
      port: 5173,
      proxy: {
        "/api": { target: "http://localhost:3000", ws: true },
        "/p/api": { target: "http://localhost:3000" },
      },
    },
    // `screen.html`: the agent's screen for the phone app (ADR 0098), a small page of its own, not the web app.
    // Production builds omit source maps so the server never ships them into WEB_DIR without authentication.
    build: {
      outDir: "dist",
      sourcemap: false,
      // Vertra Shield answers 429 when one visitor opens too many asset requests at once. Its build keeps Vite's
      // entry preloads, but lets a dynamic import's static JavaScript dependencies load through the module graph
      // instead of preloading their whole transitive asset tree in parallel.
      ...(lowMemoryBuild
        ? {
            modulePreload: {
              resolveDependencies: (_filename: string, deps: string[], context: { hostType: "html" | "js" }) =>
                context.hostType === "js" ? [] : deps,
            },
          }
        : {}),
      // Vertra also cannot pay one request per route stylesheet: the whole app shares the critical/deferred
      // CSS pair instead of exposing dozens of per-feature stylesheets to the edge.
      ...(lowMemoryBuild ? { cssCodeSplit: false } : {}),
      // Keep unused woff2 unicode subsets (e.g. cyrillic-ext) and grain texture out of inline base64 data URIs.
      assetsInlineLimit: (filePath) => {
        const clean = filePath.split("?")[0] ?? "";
        return clean.endsWith(".woff2") || clean.endsWith("vidro-grain.png") ? false : undefined;
      },
      rolldownOptions: {
        // This is an application, not a library: dynamic entries may merge with the chunks that already carry
        // their implementation instead of paying a second tiny facade request for an exact export signature.
        preserveEntrySignatures: false,
        input: {
          main: fileURLToPath(new URL("./index.html", import.meta.url)),
          screen: fileURLToPath(new URL("./screen.html", import.meta.url)),
        },
        output: {
          // Merged and inlined modules still run in static-import order (required by the small-chunk inliner).
          strictExecutionOrder: true,
          codeSplitting: {
            experimentalInlineCommonChunks: {
              // Dozens of sub-8 KiB common shards otherwise cost one request each on the conversation's first load.
              // Styles stay files: copying a style module into every reader would duplicate its stylesheet.
              maxSize: 8 * 1024,
              exclude: /\.(?:css|scss|sass|less|styl|stylus|pcss|postcss|sss)(?:\?|$)/,
            },
            groups: [
              {
                name: "vendor-react",
                tags: ["$initial"],
                test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
                priority: 30,
              },
              { name: "vendor-tanstack", tags: ["$initial"], test: /node_modules[\\/]@tanstack[\\/]/, priority: 25 },
              {
                name: "vendor-i18n",
                includeDependenciesRecursively: false,
                test: /node_modules[\\/](?:i18next|react-i18next|html-parse-stringify|void-elements)[\\/]/,
                priority: 20,
              },
              {
                // Pure helpers shared by `/screen.html` (ADR 0098) and the web app: kept out of `app-initial` and `org-shell`
                // so the phone's WebView never pulls `main.tsx` (which throws without `#root`) or React/CSS.
                name: "screen-shared",
                includeDependenciesRecursively: false,
                test: (id) =>
                  !/\.css(?:\?|$)/.test(id) &&
                  /(?:apps[\\/]web[\\/]src[\\/](?:components[\\/]desktop[\\/](?:link|paste)|lib[\\/]canvas)|packages[\\/]client[\\/]src[\\/](?:desktop[\\/]protocol|realtime[\\/]socket-url|lib[\\/]seat))\.(?:ts|tsx)(?:\?|$)/.test(
                    id,
                  ),
                priority: 22,
              },
              {
                // Collapse remaining static entry shards ($initial) of `index.html`, their stylesheets included, into one chunk
                // BEFORE non-initial groups. Exclude virtual helpers (`\0…`) and `/screen.html`'s graph so `screen.html` never
                // imports `main.tsx`. The pages and `main.tsx` stay in their entry chunks: an entry chunk left with nothing
                // but stylesheets is deleted by Vite as pure CSS, and index.html then ships with no script and no stylesheet.
                name: "app-initial",
                tags: ["$initial"],
                includeDependenciesRecursively: false,
                test: (id) =>
                  !/^\0|apps[\\/]web[\\/](?:(?:index|screen)\.html|src[\\/]main\.tsx(?:\?|$)|src[\\/]screen[\\/]|src[\\/]lib[\\/]canvas|src[\\/]components[\\/]desktop[\\/](?:link|paste))|packages[\\/]client[\\/]src[\\/](?:desktop[\\/]|realtime[\\/]socket-url|lib[\\/]seat\b)/.test(
                    id,
                  ),
                priority: 15,
              },
              {
                // Coalesce tiny universal boot leaves (Logo + SVG data, navigate) shared by login and app shell into one chunk.
                name: "boot-shared",
                includeDependenciesRecursively: false,
                test: /(?:apps[\\/]web[\\/]src[\\/]lib[\\/]navigate|packages[\\/]ui[\\/]src[\\/](?:components[\\/]Logo|brand[\\/]doug-logo\.gen))\.(?:ts|tsx)(?:\?|$)/,
                priority: 15,
              },
              {
                name: "vendor-radix",
                test: /node_modules[\\/](?:@radix-ui[\\/](?!react-slot|react-compose-refs)|@floating-ui)[\\/]/,
                priority: 12,
              },
              {
                name: "vendor-markdown",
                test: /node_modules[\\/](?:marked|dompurify|lowlight|remark|rehype|unified|micromark|mdast|hast)[\\/]/,
                priority: 12,
              },
              {
                // Consolidate tiny non-login org.$orgId shell leaves into one chunk to eliminate HTTP/1.1 RTT stalls on mobile.
                // The resizer and drawer must not pull the workspace route into the login entry through
                // their shared sidebar helpers. Keep the helpers with the components that use them.
                name: "org-shell",
                includeDependenciesRecursively: false,
                test: (id) =>
                  !/\.css(?:\?|$)/.test(id) &&
                  /(?:apps[\\/]web[\\/]src[\\/](?:components[\\/](?:NavDrawer|nav-id|PlacesTabBar|mobile-tab-items|PhoneNotices|phone-places|WorkspaceSwitcher|ProfilePhotoView|ConnectAiProvider|RemoveMember|LoadingPrimitives|DetailsHost|details-link|SidebarResizer|ShellGhost|shell-events|org-context|web-push-hooks|new-agent[\\/](?:NewAgentDialog|new-agent-resume)|artifacts[\\/]artifact-viewer-context|invite[\\/]InviteDialog|computer[\\/](?:ComputerDialogProvider|open))|realtime[\\/](?:DeferredRealtimeProvider|live-context)|live-voice[\\/](?:DeferredLiveVoiceProvider|live-voice-context)|hooks[\\/](?:DeferredHeaderSearchProvider|header-search-context)|chat[\\/]page-text-size|lib[\\/](?:extension-env|return-to|open-param|sidebar-width|navigation-side))|packages[\\/]client[\\/]src[\\/](?:api[\\/]types|lib[\\/](?:workspace-mode|permissions|seat-context|places|channel-name))|packages[\\/]ui[\\/]src[\\/](?:names|components[\\/]MobileTabBar)|packages[\\/]tokens[\\/]src[\\/]names)\.(?:ts|tsx)(?:\?|$)/.test(
                    id,
                  ),
                priority: 10,
              },
              {
                // Consolidate login/signup UI leaves into one chunk without touching TanStack Router route facades.
                name: "auth-ui",
                includeDependenciesRecursively: false,
                test: (id) =>
                  !/\.css(?:\?|$)/.test(id) &&
                  /(?:apps[\\/]web[\\/]src[\\/](?:pages[\\/](?:AuthPage|auth-redirect)|components[\\/](?:AuthLayout|SocialButtons|GitHubMark)|lib[\\/]human-check)|packages[\\/]client[\\/]src[\\/]lib[\\/](?:human-check|legal-links|auth-text)|packages[\\/]ui[\\/]src[\\/]components[\\/](?:FieldCore|BootChip))\.(?:ts|tsx)(?:\?|$)/.test(
                    id,
                  ),
                priority: 10,
              },
            ],
          },
        },
      },
    },
  };
});
