import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setupDom } from "@talos/ui/testing/dom";
import { QueryClient } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";

setupDom();

import { type ApiClient, keys, pickSnapshotQueries, prefetchDmRoute } from "@talos/client";
import { Avatar, installLiquidGlass } from "@talos/ui";
import { BotVivo } from "@talos/ui/components/BotVivo";
import { SETTLE_CAP_MS, SETTLE_QUIET_MS } from "@/lib/desktop";
import { mermaidRunsApart } from "@/lib/mermaid";
import { ALIVE_MAX, GLASS_ALIVE, MAC_ALIVE_MAX, MAC_GLASS_ALIVE } from "../../../packages/ui/src/components/bot-budget";

const ROOT = path.join(import.meta.dir, "../../..");

afterEach(() => {
  cleanup();
  (window as { __agentesDesktop?: unknown }).__agentesDesktop = undefined;
  delete document.documentElement.dataset.desktop;
  delete document.documentElement.dataset.shape;
  delete document.documentElement.dataset.glassLens;
  document.body.innerHTML = "";
});

describe("Mac desktop web performance regressions", () => {
  test("DM route prefetcher seeds DM lookup synchronously from cached DM list and prefetches messages", () => {
    const qc = new QueryClient();
    const orgId = "org-1";
    const dm = {
      channelId: "ch-dm-rosa",
      with: { type: "agent" as const, id: "a-rosa", name: "Rosa", handle: "rosa" },
      lastMessage: null,
      unread: 0,
      lastReadAt: null,
      everRead: true,
    };
    qc.setQueryData(keys.dms(orgId), [dm]);

    let messagesFetched = 0;
    let membersFetched = 0;
    let dmOpenCalled = 0;
    const api = {
      dms: {
        list: async () => [dm],
        open: async () => {
          dmOpenCalled += 1;
          return { channelId: dm.channelId, dm };
        },
      },
      chat: {
        messages: async () => {
          messagesFetched += 1;
          return [];
        },
        members: async () => {
          membersFetched += 1;
          return [];
        },
      },
    } as unknown as ApiClient;

    prefetchDmRoute(qc, api, orgId, "agent", "a-rosa");

    expect(dmOpenCalled).toBe(0);
    expect(qc.getQueryData(["org", orgId, "dm", "agent", "a-rosa"])).toEqual({ channelId: "ch-dm-rosa", dm });
    expect(messagesFetched).toBe(1);
    expect(membersFetched).toBe(1);
  });

  test("snapshot persists DM lookup entries alongside org lists", () => {
    const qc = new QueryClient();
    qc.setQueryData(["org", "org-1", "dm", "agent", "a-rosa"], { channelId: "ch-1" });
    qc.setQueryData(["org", "org-1", "dm", "person", "u-1"], { channelId: "ch-2" });
    const kept = pickSnapshotQueries(qc.getQueryCache().getAll()).map((q) => q.queryKey);
    expect(kept).toContainEqual(["org", "org-1", "dm", "agent", "a-rosa"]);
    expect(kept).toContainEqual(["org", "org-1", "dm", "person", "u-1"]);
  });

  test("ChannelSkeleton hides composer pill before reveal delay and settles faster on desktop", () => {
    const layoutCss = readFileSync(path.join(ROOT, "apps/web/src/layout.css"), "utf8");
    expect(layoutCss).toContain(".ac-skeleton-group:not([data-visible]) .ac-composer.channel__composer-skeleton");
    expect(SETTLE_QUIET_MS).toBeLessThanOrEqual(40);
    expect(SETTLE_CAP_MS).toBeLessThanOrEqual(600);
  });

  test("useOverflows shares a single ResizeObserver without flushSync", () => {
    const src = readFileSync(path.join(ROOT, "apps/web/src/hooks/useOverflows.ts"), "utf8");
    expect(src).not.toContain("flushSync");
    expect(src).toContain("sharedObserver");
    expect(src).toContain("requestAnimationFrame");
    expect(src).toContain("isNativeResizeObserver");
    expect(src).toMatch(/if\s*\(\s*!ro\s*\|\|\s*!isNativeResizeObserver\(\)\s*\)/);
  });

  test("bot budget defines tighter macOS live WebGL limits while keeping standard caps intact", () => {
    expect(GLASS_ALIVE).toBe(24);
    expect(ALIVE_MAX).toBe(96);
    expect(MAC_GLASS_ALIVE).toBe(4);
    expect(MAC_ALIVE_MAX).toBe(12);
    expect(MAC_GLASS_ALIVE).toBeLessThanOrEqual(GLASS_ALIVE / 4);
  });

  test("desktop.css disables heavy blur on all desktop platforms with -webkit prefix first and preserves auto content-visibility", () => {
    const css = readFileSync(path.join(ROOT, "apps/web/src/desktop.css"), "utf8");
    expect(css).toContain("html[data-desktop][data-theme] .ac-composer");
    expect(css).not.toMatch(
      /html\[data-desktop(?:="mac")?\]\s*\.channel__messages\s*\.ac-msg\s*\{\s*content-visibility:\s*visible;/,
    );
    expect(css).toMatch(/-webkit-backdrop-filter:\s*none;\s*backdrop-filter:\s*none;/);
  });

  test("installLiquidGlass is a no-op on macOS desktop without attaching lens attributes or SVG defs", () => {
    document.documentElement.dataset.desktop = "mac";
    const beforeSvgs = document.body.querySelectorAll("svg").length;
    const stop = installLiquidGlass(document);
    expect(document.documentElement.dataset.glassLens).toBeUndefined();
    expect(document.body.querySelectorAll("svg").length).toBe(beforeSvgs);
    stop();
  });

  test("idle agents on macOS desktop render static BotFace without mounting canvas elements", () => {
    document.documentElement.dataset.desktop = "mac";
    const avatarView = render(createElement(Avatar, { kind: "agent", name: "Rosa", size: "md", state: "idle" }));
    expect(avatarView.container.querySelectorAll("canvas").length).toBe(0);
    expect(avatarView.container.querySelector(".ac-bot")).toBeTruthy();

    const stillVivo = render(createElement(BotVivo, { bot: { bot: "rosa" }, parado: true }));
    expect(stillVivo.container.querySelectorAll("canvas").length).toBe(0);
    expect(stillVivo.container.querySelector(".ac-bot__img")).toBeTruthy();
  });

  test("mermaidRunsApart short-circuits on all desktop platforms without probing via busy-wait iframe", async () => {
    for (const platform of ["mac", "windows", "linux"] as const) {
      (window as { __agentesDesktop?: object }).__agentesDesktop = { platform, renderer: "gpu" };
      const beforeIframes = document.querySelectorAll("iframe").length;
      const runsApart = await mermaidRunsApart();
      expect(runsApart).toBe(false);
      expect(document.querySelectorAll("iframe").length).toBe(beforeIframes);
    }
  });

  test("installLiquidGlass is a no-op on Windows, Linux, and web lab shape even when CSS lens filters are supported", () => {
    const css = (window.CSS ?? {}) as { supports?: (p: string, v: string) => boolean };
    const originalCss = window.CSS;
    const originalSupports = css.supports;
    Object.defineProperty(window, "CSS", {
      value: { ...css, supports: () => true },
      configurable: true,
    });
    try {
      for (const setup of [
        () => {
          document.documentElement.dataset.desktop = "windows";
        },
        () => {
          document.documentElement.dataset.desktop = "linux";
        },
        () => {
          delete document.documentElement.dataset.desktop;
          document.documentElement.dataset.shape = "lab";
        },
      ]) {
        delete document.documentElement.dataset.desktop;
        delete document.documentElement.dataset.shape;
        setup();
        const beforeSvgs = document.body.querySelectorAll("svg").length;
        const stop = installLiquidGlass(document);
        expect(document.documentElement.dataset.glassLens).toBeUndefined();
        expect(document.body.querySelectorAll("svg").length).toBe(beforeSvgs);
        stop();
      }
    } finally {
      Object.defineProperty(window, "CSS", { value: originalCss, configurable: true });
      if (originalSupports) css.supports = originalSupports;
    }
  });

  test("desktop.css scopes control no-drag under [data-tauri-drag-region], excludes top overlays, and doug.css avoids background-size keyframes", () => {
    const desktopCss = readFileSync(path.join(ROOT, "apps/web/src/desktop.css"), "utf8");
    expect(desktopCss).toMatch(
      /html\[data-desktop\]\s+\[data-tauri-drag-region\]\s+:is\([^)]+\)\s*\{\s*-webkit-app-region:\s*no-drag;/,
    );
    expect(desktopCss).not.toMatch(
      /html\[data-desktop\]\s*:is\([^)]*\bbutton\b[^)]*\)\s*\{\s*-webkit-app-region:\s*no-drag/,
    );
    const overlayMatch = desktopCss.match(
      /html\[data-desktop\]\s+:is\(([^)]+)\)\s*\{\s*-webkit-app-region:\s*no-drag;/,
    );
    expect(overlayMatch).not.toBeNull();
    const overlayBody = overlayMatch?.[1] ?? "";
    for (const sel of [
      ".ni",
      ".thread-panel",
      ".thread-panel__scrim",
      ".members-sheet__scrim",
      ".brw-ac.is-full",
      ".wiki-nav",
      ".wiki__scrim",
      ".shell__scrim",
      '.sidebar[data-open="true"]',
      ".t3-side",
      ".t3-scrim",
      '[role="dialog"]',
      '[role="alertdialog"]',
      '[role="menu"]',
      '[role="listbox"]',
      "dialog[open]",
      "[data-radix-popper-content-wrapper]",
    ]) {
      expect(overlayBody).toContain(sel);
    }
    expect(overlayBody).not.toContain(".ni-wrap");

    const dougCss = readFileSync(path.join(ROOT, "packages/ui/src/styles/doug.css"), "utf8");
    const dbBolhaBlocks = [...dougCss.matchAll(/@keyframes\s+db-bolha\s*\{[\s\S]*?\n\}/g)].map((m) => m[0]);
    expect(dbBolhaBlocks).toHaveLength(1);
    expect(dbBolhaBlocks[0]).not.toContain("background-size");
    expect(dbBolhaBlocks[0]).toContain("opacity");
    expect(dbBolhaBlocks[0]).toContain("transform");
  });

  test("service worker caches only immutable hashed /assets/* while keeping push listeners intact", () => {
    const sw = readFileSync(path.join(ROOT, "apps/web/public/sw.js"), "utf8");
    expect(sw).toContain('self.addEventListener("push"');
    expect(sw).toContain('self.addEventListener("notificationclick"');
    expect(sw).toContain('self.addEventListener("fetch"');
    expect(sw).toContain("talos-assets-v1");
    expect(sw).toContain("IMMUTABLE_ASSET");
  });

  test("desktop overrides disable ::before glass blurs, drop root/composer :has(), and gate specular pointer & closed-sessions usage", () => {
    const desktopCss = readFileSync(path.join(ROOT, "apps/web/src/desktop.css"), "utf8");
    expect(desktopCss).toContain("html[data-desktop][data-shape] .ac-composer::before");
    expect(desktopCss).toContain('html[data-desktop="mac"][data-theme] .ac-composer::before');
    expect(desktopCss).toContain("html[data-desktop][data-theme] :is(.sidebar, .shell__pages, .vd-glass)::before");
    expect(desktopCss).toContain("background-attachment: scroll;");

    const labCss = readFileSync(path.join(ROOT, "apps/web/src/lab.css"), "utf8");
    expect(labCss).not.toContain('html[data-desktop][data-shape="lab"]:has(');
    expect(labCss).not.toContain(".ac-composer:has(.ac-composer__send[data-ready])");
    expect(labCss).toContain('html[data-shape="lab"] .ac-composer[data-sendable]');

    const labShell = readFileSync(path.join(ROOT, "apps/web/src/components/lab/LabShell.tsx"), "utf8");
    expect(labShell).toContain("useSpecularPointer(!compact && !inDesktopApp())");

    const sessionTabs = readFileSync(path.join(ROOT, "apps/web/src/components/lab/SessionTabs.tsx"), "utf8");
    expect(sessionTabs).toContain("enabled: closedMenuOpen && closed.length > 0");
  });

  test("Desktop platforms (Mac/Windows/Linux) disable ::before GPU backdrop-filter layers, uncovered chrome blurs, and pointer-tracking rAF", () => {
    const desktopCss = readFileSync(path.join(ROOT, "apps/web/src/desktop.css"), "utf8");
    expect(desktopCss).toContain("html[data-desktop][data-theme] .ac-composer::before");
    expect(desktopCss).toContain('html[data-desktop][data-shape="lab"] .ac-composer::before');
    expect(desktopCss).toContain("html[data-desktop] .vd-glass::before");
    expect(desktopCss).toContain("html[data-desktop][data-theme] .thread-panel--docked");
    expect(desktopCss).toContain("html[data-desktop][data-theme] .dm-side:not(.dm-side--float)");
    expect(desktopCss).toContain("html[data-desktop] .portal-pipeline .portal-card[data-client-color]");

    const labMotion = readFileSync(path.join(ROOT, "apps/web/src/components/lab/lab-motion.ts"), "utf8");
    expect(labMotion).toContain("document.documentElement.dataset.desktop");
  });

  test("Phase 3 idle timers, boot prefetch gates, scoped title observer, and streaming markdown split hold", async () => {
    const sidebar = readFileSync(path.join(ROOT, "apps/web/src/components/Sidebar.tsx"), "utf8");
    const labShell = readFileSync(path.join(ROOT, "apps/web/src/components/lab/LabShell.tsx"), "utf8");
    expect(sidebar).toContain("{ enabled: booted }");
    expect(labShell).toContain("{ enabled: booted }");
    expect(sidebar).not.toContain("booted || inDesktopApp()");
    expect(labShell).not.toContain("booted || inDesktopApp()");

    const noticeIsland = readFileSync(path.join(ROOT, "apps/web/src/components/NoticeIsland.tsx"), "utf8");
    expect(noticeIsland).toContain("if (!hasItems) return;");

    const unreadTitle = readFileSync(path.join(ROOT, "apps/web/src/hooks/useUnreadTitle.ts"), "utf8");
    const i18nIdx = readFileSync(path.join(ROOT, "apps/web/src/i18n/index.ts"), "utf8");
    expect(unreadTitle).toContain("observeDocumentTitle");
    expect(i18nIdx).toContain("observeDocumentTitle");
    expect(i18nIdx).not.toContain(".observe(document.head, { subtree: true");

    const wikiLinks = readFileSync(path.join(ROOT, "apps/web/src/components/WikiLinks.tsx"), "utf8");
    expect(wikiLinks).toContain("pages === undefined && booted");

    const { parseMarkdown, splitStreamingMarkdown } = await import("../src/lib/markdown");
    // Splits at completed top-level blank-line boundary.
    expect(splitStreamingMarkdown("Para 1\n\nPara 2\n\nTyping...")).toEqual(["Para 1\n\nPara 2", "Typing..."]);
    // Never splits across open code fence blank lines.
    expect(splitStreamingMarkdown("Intro\n\n```ts\nconst a = 1;\n\nconst b = 2;")).toEqual([
      "Intro",
      "```ts\nconst a = 1;\n\nconst b = 2;",
    ]);
    // Never splits inside an unclosed <details> block.
    expect(splitStreamingMarkdown("Done\n\n<details><summary>Hi</summary>\n\nInside")).toEqual([
      "Done",
      "<details><summary>Hi</summary>\n\nInside",
    ]);
    // Split blocks reconstruct identical AST to full parseMarkdown across closed fences & details.
    const sample =
      "# H1\n\n```js\nlet x = 1;\n\nlet y = 2;\n```\n\n<details><summary>S</summary>\n\nBody\n\n</details>\n\nTail";
    const [prefix, tail] = splitStreamingMarkdown(sample);
    expect(prefix).toBe(
      "# H1\n\n```js\nlet x = 1;\n\nlet y = 2;\n```\n\n<details><summary>S</summary>\n\nBody\n\n</details>",
    );
    expect(tail).toBe("Tail");
    expect([...parseMarkdown(prefix, { details: true }), ...parseMarkdown(tail, { details: true })]).toEqual(
      parseMarkdown(sample, { details: true }),
    );
  });
});
