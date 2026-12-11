import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  arrived,
  backdrop,
  ground,
  liftedLine,
  PAGE_LOOK_SCRIPT,
  pageLook,
  rememberTheme,
  savedTheme,
  siteLoaded,
  themeScript,
  unpaintedOnGpu,
  windowDetails,
} from "../electron/main/cover";
import { GPU_LOADED, GPU_LOADING } from "../electron/main/graphics";
import { withTheme } from "../electron/main/protocol";
import { coverTailnet } from "../src/control/local-server";
import { STUCK_STEPS_MS, stuckAction } from "../src/cover/stuck";
import { desktopEn } from "../src/i18n/keys.en";
import { desktopPtBR } from "../src/i18n/keys.pt-BR";

const COVER = join(import.meta.dir, "../src/cover");
const MAIN = join(import.meta.dir, "../electron/main");
const read = (file: string) => readFileSync(file, "utf8");

test("the cover names only fonts its own page loads (it doesn't load the app's styles)", () => {
  const sheets = [...read(join(COVER, "main.ts")).matchAll(/^import "([^"]+\.css)";$/gm)].map((m) =>
    read(Bun.resolveSync(m[1] as string, COVER)),
  );
  const loaded = sheets.flatMap((css) =>
    [...css.matchAll(/@font-face\s*{[^}]*?font-family:\s*['"]([^'"]+)['"]/g)].map((m) => m[1]),
  );
  const named = [...read(join(COVER, "cover.css")).matchAll(/font(?:-family)?:([^;]+);/g)].flatMap((m) =>
    [...(m[1] as string).matchAll(/"([^"]+)"/g)].map((q) => q[1]),
  );
  expect(named.length).toBeGreaterThan(0);
  for (const family of named) expect(loaded).toContain(family);
});

test("Tailscale off over the server here: the Mac's app, Windows' icon by the clock, the terminal elsewhere", () => {
  for (const app of [true, false]) {
    expect(coverTailnet("windows", { state: "off", app })).toBe("tailnetTray");
    expect(coverTailnet("linux", { state: "off", app })).toBe("tailnetUp");
  }
  expect(coverTailnet("mac", { state: "off", app: true })).toBe("openTailscale");
  // Only the command-line tool (Homebrew's): nothing to open, the command instead.
  expect(coverTailnet("mac", { state: "off", app: false })).toBe("tailnetUp");
  // Not read: its app.
  expect(coverTailnet("mac", null)).toBe("openTailscale");
  // Connected here and the address still doesn't answer: never "connect Tailscale", on any system.
  for (const platform of ["mac", "windows", "linux"] as const) {
    expect(coverTailnet(platform, { state: "on", device: "ana-pc.tail1234.ts.net" })).toBe("tailnetDns");
  }
  for (const { cover } of [desktopEn, desktopPtBR]) {
    expect(cover.tailnetSilent).toContain("{{device}}");
    expect(cover.tailnetSilent).not.toBe(cover.tailnetOff);
    expect(cover.tailnetDns).toMatch(/DNS/);
  }
  // What follows "Connect Tailscale on this PC to open TALOS.": no sudo on Windows, the command elsewhere.
  for (const { cover } of [desktopEn, desktopPtBR]) {
    expect(cover.openTailscale).toBeTruthy();
    expect(cover.tailnetTray).not.toMatch(/sudo|terminal/);
    expect(cover.tailnetUp).toContain("sudo tailscale up");
  }
});

test("a page that never paints while its server answers: loaded again, then with the cache cleared, then said", () => {
  const [reload, fresh, say] = STUCK_STEPS_MS;
  expect(stuckAction(reload - 1, 0)).toBeNull();
  expect(stuckAction(reload + 1, 0)).toEqual({ step: 1, action: "reload" });
  // Each step once per showing.
  expect(stuckAction(reload + 2, 1)).toBeNull();
  expect(stuckAction(fresh + 1, 1)).toEqual({ step: 2, action: "fresh" });
  expect(stuckAction(say + 1, 2)).toEqual({ step: 3, action: "say" });
  expect(stuckAction(say + 60_000, 3)).toBeNull();
  // A check that comes late still goes one step at a time: it loads again before it says anything.
  expect(stuckAction(say + 1, 0)).toEqual({ step: 1, action: "reload" });
  expect(stuckAction(say + 4_000, 1)).toEqual({ step: 2, action: "fresh" });
  for (const { cover } of [desktopEn, desktopPtBR]) {
    expect(cover.stuck).toBeTruthy();
    expect(cover.showAnyway).toBeTruthy();
  }
});

test("the cover never steps aside on its own while the page hasn't painted", () => {
  const main = read(join(COVER, "main.ts"));
  // Only the person's "Show it anyway" hides it; the old 15 s give-up left a blank window.
  expect(main.match(/invoke\("cover_hide"\)/g)).toHaveLength(1);
  expect(main).toContain('words.showAnyway, () => void invoke("cover_hide")');
  // Once the server answers, every check asks whether the page shows after all, before any step (load again, with
  // the cache cleared, say it): a page whose signal was lost is shown in seconds, and "Try again" never loops.
  const check = main.slice(main.indexOf("async function check("), main.indexOf("async function stuck("));
  expect(check.indexOf('invoke<boolean>("cover_check_page"')).toBeGreaterThan(-1);
  expect(check.indexOf('invoke<boolean>("cover_check_page"')).toBeLessThan(check.indexOf("await stuck(waited)"));
  expect(check.indexOf("if (!(await reachable(server)))")).toBeLessThan(check.indexOf('"cover_check_page"'));
});

describe("a page that shows but never said so", () => {
  const server = new URL("https://acme.example");
  const page = (url: string, answer: () => Promise<unknown>) => ({
    getURL: () => url,
    executeJavaScript: (_code: string) => answer(),
  });
  const look =
    (shows: unknown, app: unknown = true, bridge: unknown = true) =>
    async () => ({ shows, app, bridge });

  test("the server's own page answers whether it shows, and what it sees of the app", async () => {
    expect(await pageLook(page("https://acme.example/org/1", look(true)), server)).toEqual({
      shows: true,
      app: true,
      bridge: true,
    });
    expect(await pageLook(page("https://acme.example/", look(false, false, true)), server)).toEqual({
      shows: false,
      app: false,
      bridge: true,
    });
    // Anything but `true` is no.
    expect(await pageLook(page("https://acme.example/", look("true", 1, "yes")), server)).toEqual({
      shows: false,
      app: false,
      bridge: false,
    });
    expect(
      await pageLook(
        page("https://acme.example/", async () => true),
        server,
      ),
    ).toBeNull();
    // What the page is asked: its React root has something, or index.html's box said a file didn't load.
    expect(PAGE_LOOK_SCRIPT).toContain('document.getElementById("root")');
    expect(PAGE_LOOK_SCRIPT).toContain(".boot__box");
    expect(PAGE_LOOK_SCRIPT).toContain("window.__agentesDesktop");
    expect(PAGE_LOOK_SCRIPT).toContain("window.__TAURI_INTERNALS__");
  });

  test("another site's page, a page that fails, or one that doesn't answer in time has no answer", async () => {
    expect(await pageLook(page("https://challenges.cloudflare.com/x", look(true)), server)).toBeNull();
    expect(await pageLook(page("about:blank", look(true)), server)).toBeNull();
    expect(await pageLook(page("not a url", look(true)), server)).toBeNull();
    expect(
      await pageLook(
        page("https://acme.example/", () => Promise.reject(new Error("gone"))),
        server,
      ),
    ).toBeNull();
    expect(
      await pageLook(
        page("https://acme.example/", () => new Promise(() => {})),
        server,
        20,
      ),
    ).toBeNull();
    expect(await pageLook(null, server)).toBeNull();
    expect(await pageLook(page("https://acme.example/", look(true)), null)).toBeNull();
  });

  test("the window's log says how long it waited and whether the page saw the app and its bridge", () => {
    expect(liftedLine({ shows: true, app: true, bridge: false }, 4)).toBe(
      "the page shows but never said it painted after 4 s (app seen, bridge unseen): the cover lifts",
    );
    expect(liftedLine({ shows: true, app: false, bridge: false }, null)).toBe(
      "the page shows but never said it painted (app unseen, bridge unseen): the cover lifts",
    );
    // A refused page_ready is written there too.
    expect(read(join(MAIN, "main-window.ts"))).toContain("cover.logLine(`page_ready refused: ");
  });

  test("the window wires it: a new document hasn't painted, a load that ends lifts a cover over a painted one", () => {
    const window = read(join(MAIN, "main-window.ts"));
    expect(window).toMatch(/"did-navigate",[\s\S]*?state\.cover\.newDocument\(\);/);
    expect(window).toContain('contents.on("did-stop-loading", () => state.cover.loadSettled());');
    const cover = read(join(MAIN, "cover.ts"));
    const settled = cover.slice(cover.indexOf("loadSettled(): void {"));
    expect(settled).toMatch(/if \(!this\.documentPainted \|\| !this\.shown\.since \|\| this\.shown\.fading\) return;/);
    // Only `page_ready` says the page painted, and only it clears the opening's marker.
    const ready = cover.slice(
      cover.indexOf("pageReady(theme: unknown): void {"),
      cover.indexOf("newDocument(): void {"),
    );
    expect(ready).toContain("this.documentPainted = true;");
    expect(ready).toContain("rmSync(path, { force: true });");
    expect(settled.slice(0, settled.indexOf("\n  }\n"))).not.toContain("rmSync");
  });
});

test("the cover and the window's ground follow the person's own theme, then the system's", () => {
  const css = read(join(COVER, "cover.css"));
  // Light when the person chose it, whatever the system says; the system's only when they follow it.
  expect(css).toContain(':root[data-theme="light"] .cover {');
  expect(css).toMatch(/@media \(prefers-color-scheme: light\) \{\s*:root:not\(\[data-theme\]\) \.cover \{/);
  const cover = read(join(MAIN, "cover.ts"));
  // `page_ready` takes the site's choice and keeps it; the cover page gets it before it paints, its ground too.
  expect(cover).toContain("  pageReady(theme: unknown): void {\n    rememberTheme(theme);");
  expect(cover).toContain('register(\n    "cover_hide"');
  // The script runs where `<html>` doesn't exist yet and sets it once parsed; where it exists, at once.
  const script = themeScript("light");
  expect(script).toContain("DOMContentLoaded");
  const attrs = new Map<string, string>();
  const root = { setAttribute: (k: string, v: string) => void attrs.set(k, v) };
  let parsed: (() => void) | null = null;
  const early = {
    documentElement: null as null | typeof root,
    addEventListener: (type: string, fn: () => void) => {
      if (type === "DOMContentLoaded") parsed = fn;
    },
  };
  expect(() => new Function("document", script)(early)).not.toThrow();
  expect(attrs.get("data-theme")).toBeUndefined();
  early.documentElement = root;
  (parsed as (() => void) | null)?.();
  expect(attrs.get("data-theme")).toBe("light");
  const ready = { documentElement: root, addEventListener: () => {} };
  attrs.clear();
  new Function("document", script)(ready);
  expect(attrs.get("data-theme")).toBe("light");
  // The packed page has it from its first byte, too: the page the app serves carries the attribute on `<html>`.
  expect(withTheme('<!doctype html><html lang="pt-BR"><head>', "dark")).toBe(
    '<!doctype html><html data-theme="dark" lang="pt-BR"><head>',
  );
  expect(withTheme('<html data-theme="light">', "dark")).toBe('<html data-theme="light">');
  expect(withTheme("<html>", null)).toBe("<html>");
  expect(read(join(MAIN, "protocol.ts"))).toContain('withTheme(bytes.toString("utf8"), options.theme?.() ?? null)');
  expect(read(join(MAIN, "shell.ts"))).toContain("installProtocol({ theme: () => cover.savedTheme() })");
  // The window's ground at its making follows the person's theme, and the system's change only moves it for whom follows it.
  const mainWindow = read(join(MAIN, "main-window.ts"));
  expect(mainWindow).toContain('cover.savedTheme() ? cover.savedTheme() === "dark" : nativeTheme.shouldUseDarkColors');
  expect(mainWindow).toContain("cover.savedTheme() !== null");
  expect(cover).toContain(
    'transparent && process.platform !== "win32" ? "#00000000" : ground(nativeTheme.shouldUseDarkColors)',
  );
  expect(cover).toContain("setBackdrop(made, false)");
  expect(cover).toContain("setBackdrop(closing, true)");
  // The site says it: its own choice, "dark" when none (apps/web src/lib/desktop-env.ts `themeChoice`).
  const site = read(join(import.meta.dir, "../../web/src/lib/desktop-env.ts"));
  expect(site).toContain('tauri.invoke("page_ready", { theme: themeChoice() })');
  // And the preload makes it the main window's own channel, with the theme as its only field.
  expect(read(join(import.meta.dir, "../electron/preload/main-window.ts"))).toContain("return args.theme;");
});

describe("what the cover keeps of a theme and of a page that never painted", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "talos-cover-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("the theme: light, dark or system are kept (only when changed); anything else is ignored; system reads as none", () => {
    expect(savedTheme(dir)).toBeNull();
    rememberTheme("dark", dir);
    expect(savedTheme(dir)).toBe("dark");
    rememberTheme("system", dir);
    expect(readFileSync(join(dir, "theme"), "utf8")).toBe("system");
    expect(savedTheme(dir)).toBeNull();
    rememberTheme("light", dir);
    expect(savedTheme(dir)).toBe("light");
    for (const bad of ["purple", "", null, 3, { theme: "dark" }, "dark\n../x"]) rememberTheme(bad, dir);
    expect(savedTheme(dir)).toBe("light");
    expect(ground(true, dir)).toBe("#FAFAFA");
    expect(backdrop(true)).toBe("#050505");
    rmSync(join(dir, "theme"));
    expect(ground(true, dir)).toBe("#050505");
    expect(ground(false, dir)).toBe("#FAFAFA");
  });

  test("a Linux opening that never painted on the graphics card falls back; one that didn't reach its page doesn't", () => {
    const marker = join(dir, "page-pending");
    writeFileSync(marker, GPU_LOADING);
    // An error page (a proxy's 502, a server that is down) is a page too, but never the site's.
    siteLoaded(502, marker);
    expect(readFileSync(marker, "utf8")).toBe(GPU_LOADING);
    expect(unpaintedOnGpu(marker)).toBe(false);
    siteLoaded(null, marker);
    expect(readFileSync(marker, "utf8")).toBe(GPU_LOADING);
    siteLoaded(200, marker);
    expect(readFileSync(marker, "utf8")).toBe(GPU_LOADED);
    expect(unpaintedOnGpu(marker)).toBe(true);
    // Said once: a later page of the same opening says nothing more.
    siteLoaded(502, marker);
    expect(unpaintedOnGpu(marker)).toBe(true);
    expect([undefined, null, 0, 199, 200, 304, 399, 400, 404, 502].map(arrived)).toEqual([
      false,
      false,
      false,
      false,
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
    // No marker at all: nothing to say, nothing thrown.
    rmSync(marker);
    expect(() => siteLoaded(200, marker)).not.toThrow();
    expect(unpaintedOnGpu(marker)).toBe(false);
  });

  test("the window's own details: the system line, the server, the last 40 lines of window.log", () => {
    const log = Array.from({ length: 50 }, (_, n) => `${n + 1} 0.6.0 step ${n + 1}\n`).join("");
    const text = windowDetails("TALOS 0.6.0 · macOS 15.1", "https://chat.example.com", log);
    expect(text.startsWith("TALOS 0.6.0 · macOS 15.1\nserver: https://chat.example.com\n")).toBe(true);
    // The last 40 lines only.
    expect(text).toContain("11 0.6.0 step 11");
    expect(text).not.toContain("\n10 0.6.0 step 10");
    expect(windowDetails("TALOS 0.6.0 · macOS 15.1", "", "").endsWith("window.log:\n\n")).toBe(true);
  });

  test("a retry clears the web cache and nothing the person signed in with or typed", () => {
    const cover = read(join(MAIN, "cover.ts"));
    // `cover_retry` with `fresh` empties the HTTP cache of the window's own session and the service worker's copies of
    // the built files (Cache Storage), and only that (ADR doug-0156).
    expect(cover).toMatch(/sessionOf\(partition\)[\s\S]*?session\.clearCache\(\)/);
    expect(cover.match(/clearStorageData\(/g)).toHaveLength(1);
    expect(cover).toContain('clearStorageData({ storages: ["cachestorage"] })');
    expect(cover).not.toMatch(/clearData|cookies\.(remove|set)|clearAuthCache|clearHostResolverCache/);
    const retry = cover.slice(cover.indexOf('"cover_retry"'), cover.indexOf('register("cover_server"'));
    expect(retry).toContain("const fresh = args.fresh === true;");
    expect(retry).toMatch(
      /if \(fresh\) \{\s+clearHttpCache\(\(\) => cover\.loadAgain\(\), cover\.owner\.partition\);\s+return;/,
    );
    // Only the cover asks it, and the log says why (80 characters at most).
    expect(retry).toContain("args.why.length <= 80");
    expect(cover).toContain("const only = [LABEL] as const;");
    // The opening's cache step: the marker of an opening that never painted clears the cache on the next one.
    expect(cover).toContain('logLine("the last opening never painted: clearing the web cache");');
    // The site's own page can't be shown as a cover (a page of the app only).
    expect(cover).toContain("will-navigate");
  });

  test("the cover page asks the shell through the cover's own bridge only", () => {
    const main = read(join(COVER, "main.ts"));
    expect(main).toContain("__talosCover?: CoverBridge");
    expect(main).toContain(
      'shell ? shell.invoke<T>(cmd, args) : Promise.reject(new Error("not inside the TALOS app"))',
    );
    expect(main).not.toMatch(/__talosElectron|__TAURI_INTERNALS__|@tauri-apps/);
  });
});
