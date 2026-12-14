import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { WALK } from "@talos/ui/motion/doug-walk";
import { FADE_LONG_MS, FADE_MS, OPENING_MS } from "../electron/main/cover";
import { SERVED_HERE_TTL_MS } from "../electron/main/discover";
import { physicalNotchSize } from "../electron/main/mac-native";
import { DRAG_CSS, windowOptions } from "../electron/main/main-window";
import { configurePaths } from "../electron/main/paths";
import { COALESCE_MS, load, resetWindowState, update, writeGeneration } from "../electron/main/window-state";

const ROOT = path.join(import.meta.dir, "..");
const readSrc = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const MAIN = path.join(ROOT, "electron/main");
const mains = readdirSync(MAIN).filter((f) => f.endsWith(".ts"));

describe("native shell performance & vibrancy guards (Electron)", () => {
  test("main-window.ts: the Mac's sidebar vibrancy, a hidden title bar with its buttons placed natively, no throttling, V8 code cache, back/forward swipe", () => {
    const options = windowOptions({ width: 1240, height: 800 }, true, "darwin");
    expect(options.vibrancy).toBeUndefined();
    expect(options.visualEffectState).toBeUndefined();
    expect(options.titleBarStyle).toBe("hidden");
    expect(options.trafficLightPosition).toEqual({ x: 16, y: 16 });
    expect(options.backgroundColor).toMatch(/^#[0-9a-f]{6}$/i);
    expect(options.backgroundColor).not.toBe("#00000000");
    expect(options.useContentSize).toBe(true);
    expect({ minWidth: options.minWidth, minHeight: options.minHeight }).toEqual({ minWidth: 960, minHeight: 600 });
    const web = options.webPreferences;
    expect(web?.backgroundThrottling).toBe(false);
    expect(web?.v8CacheOptions).toBe("bypassHeatCheck");
    expect(web?.sandbox).toBe(true);
    expect(web?.contextIsolation).toBe(true);
    expect(web?.nodeIntegration).toBe(false);
    expect(web?.webSecurity).toBe(true);
    expect(String(web?.preload)).toMatch(/out\/preload\/main-window\.cjs$/);

    // Windows draws its own caption buttons (no frame); Linux keeps the system's frame; neither has vibrancy.
    const windows = windowOptions({ width: 1240, height: 800 }, false, "win32");
    expect(windows.frame).toBe(false);
    expect(windows.vibrancy).toBeUndefined();
    expect(windows.backgroundColor).toBe("#FAFAFA");
    const linux = windowOptions({ width: 1240, height: 800 }, true, "linux");
    expect(linux.frame).toBeUndefined();
    expect(linux.titleBarStyle).toBeUndefined();

    const src = readSrc("electron/main/main-window.ts");
    expect(src).toContain('win.on("swipe"');
    expect(src).toContain("navigationHistory");
    // The page's own sizes are told once per zoom and full-screen pair: the same again tells nothing.
    expect(src).toMatch(/lastFit\.zoom === next\.zoom && state\.lastFit\.full === next\.full/);
    // Drag exclusions stay scoped to the drag region plus top overlay containers, and hidden/minimized windows pause animations.
    expect(DRAG_CSS).toContain("[data-tauri-drag-region] :is(");
    expect(DRAG_CSS).not.toMatch(/\{-webkit-app-region:drag\}button,/);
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
      expect(DRAG_CSS).toContain(sel);
    }
    expect(DRAG_CSS).not.toContain(".ni-wrap");
    expect(DRAG_CSS).toMatch(/:is\([^)]*\.thread-panel[^)]*\)\{-webkit-app-region:no-drag\}/);
    for (const ev of ["hide", "minimize", "show", "restore"]) expect(src).toContain(`win.on("${ev}"`);
    expect(src).toContain("syncWindowHidden(");
  });

  test("ui-windows.ts: the popover uses followWindow vibrancy to avoid hidden GPU wakeups, and is made hidden shortly after start", () => {
    const src = readSrc("electron/main/ui-windows.ts");
    expect(src).toContain('vibrancy: "popover"');
    expect(src).toContain('visualEffectState: "followWindow"');
    expect(src).toContain("PREWARM_MS");
    expect(readSrc("electron/main/shell.ts")).toContain("ui.prewarmPopover()");
    // Hidden, its page keeps answering the computers' bridge.
    expect(src).toContain('backgroundThrottling: name !== "popover"');
  });

  test("the first window is made before the slow work starts, and the connection to its server before the window", () => {
    const index = readSrc("electron/main/index.ts");
    expect(index).toContain("preconnect({ url: site.origin, numSockets: 4 })");
    const ready = index.slice(index.indexOf("app\n  .whenReady()"));
    // In order: the early boot (the list and the server here), the connection, the session, the windows, then the rest.
    const order = ["bootEarly()", "preconnect(", "prepareSession()", "hooks.ready(started)", "bootLate()"].map(
      (token) => ready.indexOf(token),
    );
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // The rest is deferred, never awaited before a window.
    expect(ready).toContain("setImmediate(() => void bootLate())");
    expect(index).not.toMatch(/await (migrateLoginItem|refreshLoginItem)\(\)/);
    const early = index.slice(
      index.indexOf("export function bootEarly"),
      index.indexOf("export async function bootLate"),
    );
    expect(early).toContain("servers.load()");
    expect(early).toContain("local.load()");
    expect(early).not.toMatch(
      /await|runners\.startAll|hostSync\.start|workspaces\.start|migrateLoginItem|refreshLoginItem/,
    );
    const late = index.slice(index.indexOf("export async function bootLate"), index.indexOf("function wireApp"));
    for (const call of ["migrateLoginItem()", "runners.startAll()", "hostSync.start()", "workspaces.start()"]) {
      expect(late).toContain(call);
    }
    expect(ready).not.toContain("registerLinkHandler()");
    expect(late).toContain("registerLinkHandler()");
    // The page's boot facts come from memory.
    expect(readSrc("electron/main/boot-info.ts")).not.toMatch(/readFileSync|execFile|spawn|existsSync/);
    // Never `await app.whenReady()` at the top level (it deadlocks the module load).
    const code = (file: string) =>
      readSrc(`electron/main/${file}`)
        .split("\n")
        .filter((line) => !/^\s*(\/\/|\/?\*)/.test(line))
        .join("\n");
    for (const file of mains) {
      expect({ file, awaited: /await\s+app\.whenReady\(\)/.test(code(file)) }).toEqual({
        file,
        awaited: false,
      });
    }
  });

  test("koffi and the updater load on demand, never at start", () => {
    for (const file of mains) {
      const src = readSrc(`electron/main/${file}`);
      expect({ file, eager: /^import[^\n]*from "(koffi|electron-updater)"/m.test(src) }).toEqual({
        file,
        eager: false,
      });
    }
    const native = readSrc("electron/main/mac-native.ts");
    expect(native).toContain('requireModule("koffi")');
    expect(native).not.toMatch(/^import[^\n]*koffi/m);
    // `require` at the first install, never an import at start: `import()` can't see `autoUpdater`'s getter.
    const updater = readSrc("electron/main/updater.ts");
    expect(updater).toContain('requireModule("electron-updater")');
    expect(updater).not.toMatch(/^import(?! type)[^\n]*electron-updater/m);
    // What runs at start doesn't pull the Mac's calls in (they are asked for when the notch or a permission needs them).
    for (const file of ["start.ts", "index.ts", "shell.ts", "main-window.ts", "ui-windows.ts", "tray.ts", "menus.ts"]) {
      expect({ file, eager: /^import[^\n]*from "\.\/mac-native"/m.test(readSrc(`electron/main/${file}`)) }).toEqual({
        file,
        eager: false,
      });
    }
    expect(readSrc("electron/main/notch.ts")).toContain('import("./mac-native")');
  });

  test("cover.ts closes its web contents after the fade to free RAM, and its fade is the Doug's own exit", () => {
    expect(FADE_MS).toBe(WALK.exit);
    expect(FADE_LONG_MS).toBeGreaterThanOrEqual(WALK.fly + WALK.exit);
    expect(FADE_LONG_MS).toBe(600);
    expect(OPENING_MS).toBe(120);
    const src = readSrc("electron/main/cover.ts");
    expect(src).toContain(`export const FADE_MS = ${WALK.exit};`);
    expect(src).toContain("window.__coverFade?.()");
    expect(src).toContain("webContents.close()");
    expect(src).toContain("removeChildView(closing)");
    const coverTs = readSrc("src/cover/main.ts");
    expect(coverTs).toContain("stopTimers()");
    expect(coverTs).toContain("startTimers()");
  });

  describe("window-state.ts keeps the geometry in memory and writes it once for a burst", () => {
    let dir = "";
    afterEach(() => {
      configurePaths(null);
      resetWindowState();
      if (dir) rmSync(dir, { recursive: true, force: true });
    });

    test("cache, a write generation, and no write for a frame that didn't change", async () => {
      const src = readSrc("electron/main/window-state.ts");
      expect(src).toContain("let cached: Saved | null = null;");
      expect(src).toContain("WRITE_GEN");
      expect(src).toContain("COALESCE_MS");
      dir = mkdtempSync(path.join(tmpdir(), "talos-window-"));
      configurePaths({ home: dir, platform: "darwin", env: {}, resources: null });
      const file = path.join(dir, "Library", "Application Support", "app.talos.desktop", "window.json");
      expect(load().width).toBeNull();
      const before = writeGeneration();
      for (let n = 1; n <= 20; n += 1) {
        update((saved) => {
          saved.x = n;
          saved.width = 1000 + n;
        });
      }
      // Twenty moves in memory at once; nothing on the disk yet, one write behind them all.
      expect(writeGeneration() - before).toBe(20);
      expect(existsSync(file)).toBe(false);
      expect(load().width).toBe(1020);
      await new Promise((done) => setTimeout(done, COALESCE_MS + 150));
      expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ x: 20, width: 1020 });
      // The same frame again changes nothing and asks for no write.
      const settled = writeGeneration();
      update((saved) => {
        saved.x = 20;
      });
      expect(writeGeneration()).toBe(settled);
    });
  });

  test("notch.ts follows the screens by Electron's own events, and nothing polls or mutates NSWindow via koffi", () => {
    const notch = readSrc("electron/main/notch.ts");
    for (const event of ["display-metrics-changed", "display-added", "display-removed"]) expect(notch).toContain(event);
    expect(notch).not.toMatch(/setInterval|watchScreens\(\(\)|NSApplicationDidChangeScreenParametersNotification/);
    expect(notch).toContain('type: "panel"');
    expect(notch).toContain("focusable: false");
    expect(notch).toContain('backgroundColor: "#00000000"');
    expect(notch).toContain('setAlwaysOnTop(true, "status")');
    expect(notch).toContain(
      "setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })",
    );
    expect(notch).toContain("setIgnoreMouseEvents?.(");
    expect(notch).toContain("excludedFromShownWindowsMenu = true");
    expect(notch).toContain("enableLargerThanScreen: true");
    expect(notch).toContain("setBounds(");
    expect(notch).toContain("showInactive()");
    expect(notch).toContain("cachedNotch");
    expect(notch).toContain("PointerForwardingGate");
    expect(notch).not.toContain("{ forward: true }");

    const native = readSrc("electron/main/mac-native.ts");
    expect(native).toContain("sendHaptic(performer, sel, 1, 1)");
    const mainWin = readSrc("electron/main/main-window.ts");
    expect(mainWin).not.toContain('vibrancy: "sidebar"');
    const uiWins = readSrc("electron/main/ui-windows.ts");
    expect(uiWins).toContain('visualEffectState: "followWindow"');
    for (const forbidden of [
      "setFrame:display:",
      "orderFrontRegardless",
      "setExcludedFromWindowsMenu:",
      "setLevel:",
      "setCollectionBehavior:",
      "placeNotchWindow",
      "configureNotchWindow",
      "excludeFromWindowsMenu",
    ]) {
      expect(native).not.toContain(forbidden);
    }

    const ui = readSrc("electron/main/ui-windows.ts");
    expect(ui).toContain("excludedFromShownWindowsMenu = true");
    expect(ui).not.toContain("excludeFromWindowsMenu");

    const notchTsx = readSrc("src/windows/Notch.tsx");
    expect(notchTsx).toContain("onNotchScreen");
    expect(notchTsx).not.toContain("setInterval(ask, 10_000)");

    const popoverTsx = readSrc("src/windows/Popover.tsx");
    expect(popoverTsx).toContain('document.visibilityState === "visible"');

    // Physical camera notch sizing clamps AppKit spacing margins and scaled safeAreaInsets.
    expect(physicalNotchSize(1512, 214, 32)).toEqual({ width: 185, height: 32 });
    expect(physicalNotchSize(1728, 232, 37)).toEqual({ width: 211, height: 37 });
    expect(physicalNotchSize(1470, 208, 37)).toEqual({ width: 180, height: 32 });
  });

  test("the backend reuses what it learned: served-here answers, tray icons, and no program for the date", () => {
    expect(SERVED_HERE_TTL_MS).toBe(120_000);
    expect(readSrc("electron/main/discover.ts")).toContain("SERVED_HERE_TTL_MS");

    const tray = readSrc("electron/main/tray.ts");
    expect(tray).toContain("ICON_CACHE");
    expect(tray).toContain("LAST_STATE");
    // An image is read once; a state set again does nothing.
    expect(tray).toMatch(/const cached = ICON_CACHE\.get\(name\);\s+if \(cached\) return cached;/);
    expect(tray).toMatch(/if \(LAST_STATE === next\) return;/);

    // The clock is the process's own: no program runs for the date.
    for (const file of mains) {
      expect({
        file,
        date: /(?:execFile|execFileSync|spawn|spawnSync|runProgram)\(\s*["']date["']/.test(
          readSrc(`electron/main/${file}`),
        ),
      }).toEqual({
        file,
        date: false,
      });
    }
    expect(readSrc("electron/main/server-folder.ts")).toContain("now.getHours()");

    // Every request to a server shares the process's own pooled connections.
    const workspaces = readSrc("electron/main/workspaces.ts");
    expect(workspaces).toMatch(/\bfetch\(/);
    expect(workspaces).not.toMatch(/new (?:http|https)\.Agent|keepAlive:\s*false/);
  });

  test("the app opens its first window without waiting for anything of the disk it can do later", () => {
    const shell = readSrc("electron/main/shell.ts");
    const first = shell.slice(shell.indexOf("export function openFirstWindows"));
    // The server windows are opened with `void`: the call doesn't wait for their pages (ADR doug-0156).
    expect(first).toContain("void main.openAtStart(page)");
    expect(first).not.toMatch(/\bawait\b/);
  });

  test("macOS disables App Nap, guards active runners with powerSaveBlocker, waits on bootout locks, and pauses hidden popover polling", () => {
    expect(readSrc("electron-builder.yml")).toContain("NSAppSleepDisabled: true");
    expect(readSrc("electron/main/index.ts")).toContain('powerSaveBlocker.start("prevent-app-suspension")');
    expect(readSrc("electron/main/runners.ts")).toContain("waitForReleasedLocks(");
    expect(readSrc("electron/main/host-sync.ts")).toContain("runners.moveOwnHomes().waiting > 0");
    const popover = readSrc("src/windows/Popover.tsx");
    const computerUse = popover.slice(popover.indexOf("function useComputerUse"), popover.indexOf("function NowList"));
    expect(computerUse).toContain('document.visibilityState === "visible"');
  });

  test("protocol, lazy i18n, notchLite, GPU override, and Notch entry isolation stay in place", async () => {
    const protocol = await import("../electron/main/protocol");
    expect((protocol.privilegedScheme.privileges as Record<string, unknown>).codeCache).toBe(true);
    expect(protocol.headersFor("/tmp/out/renderer/index.html")["Cache-Control"]).toBe("no-store");
    expect(protocol.headersFor("C:\\app\\out\\renderer\\assets\\Notch-123.js")["Cache-Control"]).toBe(
      "public, max-age=31536000, immutable",
    );

    const runtimeSrc = readSrc("src/i18n/runtime.ts");
    expect(runtimeSrc).toContain("./desktop-strings-lazy");
    expect(runtimeSrc).not.toContain('./desktop-strings"');
    expect(runtimeSrc).toContain("webStrings");

    const coverSrc = readSrc("src/cover/main.ts");
    expect(coverSrc).toContain("../i18n/desktop-strings-lazy");
    expect(coverSrc).not.toContain('../i18n/desktop-strings"');

    const mainSrc = readSrc("src/main.tsx");
    expect(mainSrc).toContain("document.documentElement.dataset.desktop = host.platform");
    expect(mainSrc).toContain("{ webStrings: needWebAssets }");
    expect(mainSrc).toContain('import("./styles.css")');
    expect(mainSrc).toContain('import("./WindowView")');

    const storeSrc = readSrc("src/control/store.ts");
    expect(storeSrc).toContain("if (this.options.notchLite) break;");

    const graphicsSrc = readSrc("electron/main/graphics.ts");
    expect(graphicsSrc).toContain("DOUGBOT_DISABLE_GPU");
  });
});
