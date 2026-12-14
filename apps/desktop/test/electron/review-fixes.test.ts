/**
 * Regression tests for the review of the Electron migration: an update that quits with its windows holding their close,
 * a cover shown again while it fades, the Mac's version in the details line, the notch on a Mac whose lid was closed at
 * start, and the main window's navigation state.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { provideApi } from "../../electron/main/api";
import { appInfo } from "../../electron/main/commands";
import * as cover from "../../electron/main/cover";
import * as graphics from "../../electron/main/graphics";
import { hooks, registerHooks, resetHooks } from "../../electron/main/hooks";
import { beforeQuit, updateStopper } from "../../electron/main/lifecycle";
import {
  coverForNavigation,
  loadStatus,
  pageAnswered,
  resetMainWindow,
  setMaking,
} from "../../electron/main/main-window";
import * as notch from "../../electron/main/notch";
import { configurePaths } from "../../electron/main/paths";
import {
  installUpdate,
  provideUpdater,
  setStopChildrenBeforeUpdate,
  stopChildrenBeforeUpdate,
} from "../../electron/main/updater";

const SRC = join(import.meta.dir, "../../electron/main");
const read = (file: string) => readFileSync(join(SRC, file), "utf8");
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "talos-review-"));
});
afterEach(() => {
  resetHooks();
  configurePaths(null);
  provideApi(null);
  provideUpdater(null);
  setStopChildrenBeforeUpdate(async () => {});
  rmSync(root, { recursive: true, force: true });
});

// ───────────────────────────── 1. the update's quit ─────────────────────────────

describe("an update installs by quitting, with the windows let go first", () => {
  function fakeUpdater(order: string[]) {
    class CancellationToken {
      cancel() {}
    }
    const autoUpdater = {
      autoDownload: true,
      autoInstallOnAppQuit: true,
      setFeedURL() {},
      on() {},
      removeListener() {},
      checkForUpdates: async () => ({ isUpdateAvailable: true }),
      downloadUpdate: async () => {
        order.push("download");
      },
      quitAndInstall: () => {
        order.push("quitAndInstall");
      },
    };
    return { autoUpdater, CancellationToken } as never;
  }

  test("the windows are let go (prepareToLeave) and the children stop before quitAndInstall asks the app to quit", async () => {
    const order: string[] = [];
    registerHooks({ prepareToLeave: () => void order.push("prepareToLeave") });
    provideUpdater(fakeUpdater(order));
    setStopChildrenBeforeUpdate(
      updateStopper(async (handoff) => {
        order.push(`stopChildren(handoff=${handoff})`);
      }),
    );
    expect(await installUpdate()).toBe(true);
    expect(order).toEqual(["download", "prepareToLeave", "stopChildren(handoff=false)", "quitAndInstall"]);
  });

  test("the update's stop is the entry's one: lifecycle registers the stopper that lets the windows go", () => {
    expect(read("lifecycle.ts")).toContain("setStopChildrenBeforeUpdate(updateStopper(stopChildren));");
    expect(typeof stopChildrenBeforeUpdate).toBe("function");
  });

  test("a quit that finds the children already stopped (the update's) lets the windows go and is not held back", () => {
    const calls: string[] = [];
    registerHooks({ prepareToLeave: () => void calls.push("prepareToLeave") });
    let prevented = 0;
    let quits = 0;
    const event = {
      preventDefault: () => {
        prevented += 1;
      },
    };
    const app = { exit() {}, relaunch() {} };
    beforeQuit(
      event,
      app,
      () => true,
      async () => {
        quits += 1;
      },
    );
    expect(calls).toEqual(["prepareToLeave"]);
    expect(prevented).toBe(0);
    expect(quits).toBe(0);
  });

  test("a quit with the children still running is held while they stop (beginQuit lets the windows go itself)", () => {
    const calls: string[] = [];
    registerHooks({ prepareToLeave: () => void calls.push("prepareToLeave") });
    let prevented = 0;
    let quits = 0;
    beforeQuit(
      {
        preventDefault: () => {
          prevented += 1;
        },
      },
      { exit() {}, relaunch() {} },
      () => false,
      async () => {
        quits += 1;
      },
    );
    expect(prevented).toBe(1);
    expect(quits).toBe(1);
    expect(calls).toEqual([]);
  });

  test("what the windows' close guards read is what prepareToLeave sets, on both window layers", () => {
    const shell = read("shell.ts");
    const body = shell.slice(shell.indexOf("prepareToLeave: () => {"));
    expect(body.slice(0, body.indexOf("details:"))).toContain("main.setLeaving()");
    expect(body.slice(0, body.indexOf("details:"))).toContain("ui.setLeaving()");
    expect(read("main-window.ts")).toMatch(/win\.on\("close", \(event\) => \{\s+if \(leaving\) return;/);
    expect(read("ui-windows.ts")).toMatch(/win\.on\("close", \(event\) => \{\s+if \(leaving\) return;/);
    // The entry's own quit hook is the one that lets them go.
    expect(read("index.ts")).toContain('app.on("before-quit", (event) => beforeQuit(event, app));');
  });
});

// ───────────────────────────── 2. the cover shown again while it fades ─────────────────────────────

describe("the cover shown again while it fades out wakes up", () => {
  function fakeView() {
    const calls: string[] = [];
    const backgrounds: string[] = [];
    let destroyed = false;
    let closed = 0;
    const contents = {
      id: 77,
      calls,
      isDestroyed: () => destroyed,
      isLoading: () => false,
      once() {},
      on() {},
      removeListener() {},
      send() {},
      stop() {},
      setWindowOpenHandler() {},
      loadURL: async () => {},
      focus() {},
      executeJavaScript: async (js: string) => {
        calls.push(js);
      },
      close: () => {
        destroyed = true;
        closed += 1;
      },
    };
    const view = {
      webContents: contents,
      backgrounds,
      setBackgroundColor(color: string) {
        backgrounds.push(color);
      },
      setBounds() {},
      setVisible() {},
    };
    return { view, contents, backgrounds, closed: () => closed };
  }

  test("show() mid-fade runs __coverShown again, and the pending close is cancelled: the cover is never left faded and inert", async () => {
    configurePaths({ home: root, platform: "linux", env: {}, resources: null });
    const made = fakeView();
    class FakeView {
      webContents = made.contents;
      setBackgroundColor(color: string) {
        made.backgrounds.push(color);
      }
      setBounds() {}
      setVisible() {}
    }
    const children: unknown[] = [];
    provideApi({
      WebContentsView: FakeView as never,
      nativeTheme: { shouldUseDarkColors: true } as never,
    });
    const covering = cover.createCover({
      id: 7,
      site: () => new URL("https://app.example.com"),
      partition: "",
      window: {
        isDestroyed: () => false,
        isFocused: () => false,
        getContentSize: () => [800, 600],
        contentView: {
          children,
          addChildView(child: unknown) {
            children.push(child);
          },
          removeChildView(child: unknown) {
            const i = children.indexOf(child);
            if (i >= 0) children.splice(i, 1);
          },
        },
        on() {},
        removeListener() {},
        webContents: { focus() {} },
      } as never,
    });
    try {
      cover.resetCover();
      covering.show(0);
      expect(made.contents.calls.filter((c) => c.startsWith("window.__coverShown"))).toHaveLength(1);
      // Starts with a solid backdrop matching the dark ground, never transparent.
      expect(made.backgrounds.at(-1)).toBe("#050505");

      // The site painted: the cover is told to fade (its timers stop, `data-fading` is set, and backdrop turns transparent for the cross-fade).
      covering.hide();
      await sleep(40);
      expect(made.contents.calls).toContain("window.__coverFade?.()");
      expect(made.backgrounds.at(-1)).toBe("#00000000");
      expect(covering.covering()).toBe(true);

      // A reload starts during the fade: the cover must show again with a solid backdrop, not stay faded and transparent.
      covering.show(0);
      expect(made.contents.calls.filter((c) => c.startsWith("window.__coverShown"))).toHaveLength(2);
      expect(made.backgrounds.at(-1)).toBe("#050505");

      // Past the fade's own length: the close it had planned was cancelled.
      await sleep(cover.FADE_MS + 120);
      expect(made.closed()).toBe(0);
      expect(covering.covering()).toBe(true);

      // A second show with no fade between them is the same showing: nothing is told twice.
      covering.show(0);
      expect(made.contents.calls.filter((c) => c.startsWith("window.__coverShown"))).toHaveLength(2);

      // And a fade nobody interrupts still closes it after the deferred tick.
      covering.hide();
      await sleep(40 + cover.FADE_MS + 140);
      expect(made.closed()).toBe(1);
      expect(covering.covering()).toBe(false);
    } finally {
      cover.resetCover();
    }
  });

  test("attach() uses a solid initial backdrop and switches to transparent only on fade", async () => {
    configurePaths({ home: root, platform: "darwin", env: {}, resources: null });
    const made = fakeView();
    class FakeView {
      webContents = made.contents;
      setBackgroundColor(color: string) {
        made.backgrounds.push(color);
      }
      setBounds() {}
      setVisible() {}
    }
    const children: unknown[] = [];
    provideApi({
      WebContentsView: FakeView as never,
      nativeTheme: { shouldUseDarkColors: true } as never,
    });
    const covering = cover.createCover({
      id: 7,
      site: () => new URL("https://app.example.com"),
      partition: "",
      window: {
        isDestroyed: () => false,
        isFocused: () => false,
        getContentSize: () => [800, 600],
        contentView: {
          children,
          addChildView(child: unknown) {
            children.push(child);
          },
          removeChildView(child: unknown) {
            const i = children.indexOf(child);
            if (i >= 0) children.splice(i, 1);
          },
        },
        on() {},
        removeListener() {},
        webContents: { focus() {} },
      } as never,
    });
    try {
      cover.resetCover();
      await covering.attach();
      expect(made.backgrounds).toEqual(["#050505"]);
      covering.hide();
      await sleep(cover.OPENING_MS + 40);
      expect(made.backgrounds.at(-1)).toBe("#00000000");
      await sleep(cover.FADE_LONG_MS + 80);
      expect(made.closed()).toBe(1);
    } finally {
      cover.resetCover();
    }
  });

  test("the cover's page clears its fade and restarts its timers when shown again", () => {
    const page = read("../../src/cover/main.ts");
    const shown = page.slice(page.indexOf("function shown("), page.indexOf("function fade("));
    expect(shown).toContain('root?.removeAttribute("data-fading")');
    expect(shown).toContain("startTimers()");
  });
});

// ───────────────────────────── 3. the Mac's version in the details ─────────────────────────────

describe("the details line names the Mac's version", () => {
  test("a version read for app_info, or by warmDetails, is in details() and in the line app_info answers", () => {
    configurePaths({ home: root, platform: "darwin", env: {}, resources: null });
    graphics.resetGraphics();
    try {
      expect(graphics.details()).toMatch(/· macOS$/);
      const info = appInfo(() => "15.1");
      expect(info.system).toBe("15.1");
      expect(graphics.details()).toMatch(/· macOS 15\.1$/);
      // The line app_info answers comes from the hook the window layer registers: the same one.
      registerHooks({ details: graphics.details });
      expect(appInfo(() => "15.1").details).toBe(graphics.details());
      expect(appInfo(() => "15.1").details).toContain("macOS 15.1");
      // A later empty read never wipes what is known.
      graphics.rememberMacVersion(null);
      expect(graphics.details()).toContain("macOS 15.1");
    } finally {
      graphics.resetGraphics();
    }
  });

  test("warmDetails resolves (off a Mac it reads nothing), and the entry asks for it after the first window, never before", async () => {
    configurePaths({ home: root, platform: "linux", env: {}, resources: null });
    graphics.resetGraphics();
    await graphics.warmDetails();
    expect(graphics.details()).toMatch(/^TALOS \S+ · Linux/);
    const entry = read("index.ts");
    const late = entry.slice(entry.indexOf("export async function bootLate"), entry.indexOf("function wireApp"));
    expect(late).toContain("void warmDetails();");
    expect(
      entry.slice(entry.indexOf("export function bootEarly"), entry.indexOf("export async function bootLate")),
    ).not.toContain("warmDetails");
    graphics.resetGraphics();
  });
});

// ───────────────────────────── 4. the notch with the lid closed at start ─────────────────────────────

describe("the notch's island follows the screens even from a start with no notch", () => {
  class FakeWindow extends EventEmitter {
    static made: FakeWindow[] = [];
    static focused: FakeWindow | null = null;
    static getFocusedWindow = () => FakeWindow.focused;
    destroyed = false;
    excludedFromShownWindowsMenu = false;
    visible = false;
    focusable = false;
    focusCalls = 0;
    blurCalls = 0;
    bounds: { x: number; y: number; width: number; height: number } = { x: 0, y: 0, width: 0, height: 0 };
    showInactiveCalls = 0;
    hideCalls = 0;
    ignoreMouseCalls: Array<{ ignore: boolean; options?: { forward?: boolean } }> = [];
    options: Record<string, unknown>;
    webContents = {
      id: 31,
      isDestroyed: () => this.destroyed,
      send() {},
      setWindowOpenHandler() {},
      on() {},
    };
    constructor(options: Record<string, unknown> = {}) {
      super();
      this.options = options;
      if (typeof options.width === "number" && typeof options.height === "number") {
        this.bounds = {
          x: typeof options.x === "number" ? options.x : 0,
          y: typeof options.y === "number" ? options.y : 0,
          width: options.width,
          height: options.height,
        };
      }
      FakeWindow.made.push(this);
    }
    isDestroyed = () => this.destroyed;
    destroy = () => {
      this.destroyed = true;
      if (FakeWindow.focused === this) FakeWindow.focused = null;
      this.emit("closed");
    };
    isVisible = () => this.visible;
    isMinimized = () => false;
    isFocused = () => FakeWindow.focused === this;
    getBounds = () => ({ ...this.bounds });
    setBounds = (next: { x: number; y: number; width: number; height: number }) => {
      this.bounds = next;
    };
    showInactive = () => {
      this.visible = true;
      this.showInactiveCalls += 1;
    };
    hide = () => {
      this.visible = false;
      this.hideCalls += 1;
    };
    focus = () => {
      FakeWindow.focused = this;
      this.focusCalls += 1;
    };
    blur = () => {
      if (FakeWindow.focused === this) FakeWindow.focused = null;
      this.blurCalls += 1;
    };
    setFocusable = (value: boolean) => {
      this.focusable = value;
    };
    setIgnoreMouseEvents = (ignore: boolean, options?: { forward?: boolean }) => {
      this.ignoreMouseCalls.push({ ignore, options });
    };
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setHiddenInMissionControl() {}
    setHasShadow() {}
    setWindowButtonVisibility() {}
    getNativeWindowHandle = () => Buffer.alloc(8);
    loadURL = async () => {};
  }

  test("enabled with no notched display: no window, the screens watched; a notched display attaches: the window is made; off: gone, unwatched", async () => {
    configurePaths({ home: root, platform: "darwin", env: {}, resources: null });
    FakeWindow.made = [];
    const screen = new EventEmitter();
    provideApi({ BrowserWindow: FakeWindow as never, screen: screen as never });
    let hasNotch = false;
    notch.resetNotch();
    notch.provideNative({
      findNotch: () =>
        hasNotch
          ? ({ screen: { x: 0, y: 0, width: 1512, height: 982 }, top: 0, width: 200, height: 32 } as const)
          : null,
    });
    try {
      await notch.setEnabled(true);
      // Clamshell: nothing to draw on yet, but the screens are watched already.
      expect(notch.exists()).toBe(false);
      expect(FakeWindow.made).toHaveLength(0);
      for (const event of ["display-metrics-changed", "display-added", "display-removed"]) {
        expect(screen.listenerCount(event)).toBe(1);
      }
      // Turned on again: not watched twice.
      await notch.setEnabled(true);
      expect(screen.listenerCount("display-added")).toBe(1);

      // The lid opens: the built-in display is added, with its notch.
      hasNotch = true;
      screen.emit("display-added");
      await sleep(250);
      expect(notch.exists()).toBe(true);
      expect(FakeWindow.made).toHaveLength(1);
      expect(FakeWindow.made[0]?.excludedFromShownWindowsMenu).toBe(true);
      expect(FakeWindow.made[0]?.options.enableLargerThanScreen).toBe(true);
      expect(FakeWindow.made[0]?.options.roundedCorners).toBe(false);
      // A burst of events makes the one window.
      screen.emit("display-metrics-changed");
      screen.emit("display-added");
      await sleep(250);
      expect(FakeWindow.made).toHaveLength(1);

      // Off: the window goes and nothing listens.
      await notch.setEnabled(false);
      expect(notch.exists()).toBe(false);
      for (const event of ["display-metrics-changed", "display-added", "display-removed"]) {
        expect(screen.listenerCount(event)).toBe(0);
      }
      // A screen change while off makes nothing.
      screen.emit("display-added");
      await sleep(150);
      expect(FakeWindow.made).toHaveLength(1);
    } finally {
      notch.resetNotch();
    }
  });

  test("place() uses native Electron setBounds + showInactive, caches findNotch(), and invalidates on display changes", async () => {
    configurePaths({ home: root, platform: "darwin", env: {}, resources: null });
    FakeWindow.made = [];
    const screen = new EventEmitter();
    provideApi({ BrowserWindow: FakeWindow as never, screen: screen as never });
    let findCalls = 0;
    let currentNotch = {
      screen: { x: 0, y: 0, width: 1512, height: 982 },
      top: 0,
      width: 200,
      height: 32,
    };
    notch.resetNotch();
    notch.provideNative({
      findNotch: () => {
        findCalls += 1;
        return currentNotch;
      },
    });
    try {
      await notch.setEnabled(true);
      expect(FakeWindow.made).toHaveLength(1);
      const win = FakeWindow.made[0];
      expect(win).toBeDefined();
      if (!win) throw new Error("expected notch window");
      expect(findCalls).toBe(1);

      // Primary screen placement (top: 0) reuses cached notch geometry without calling findNotch() again.
      await notch.place(400, 40);
      expect(findCalls).toBe(1);
      expect(win.bounds).toEqual({ x: 556, y: 0, width: 400, height: 40 });
      expect(win.visible).toBe(true);
      expect(win.showInactiveCalls).toBe(1);

      // Repeated info() / place() stay cached and do not re-call showInactive while already visible.
      await notch.info();
      await notch.place(420, 48);
      expect(findCalls).toBe(1);
      expect(win.bounds).toEqual({ x: 546, y: 0, width: 420, height: 48 });
      expect(win.showInactiveCalls).toBe(1);

      // Zero size hides the window natively.
      await notch.place(0, 0);
      expect(win.visible).toBe(false);
      expect(win.hideCalls).toBe(1);

      // Display change invalidates the cached notch geometry and recomputes secondary-monitor top coordinate.
      currentNotch = {
        screen: { x: -1512, y: 0, width: 1512, height: 982 },
        top: 458,
        width: 210,
        height: 38,
      };
      screen.emit("display-metrics-changed");
      await sleep(180);
      await notch.place(400, 40);
      expect(findCalls).toBe(2);
      expect(win.bounds).toEqual({ x: -956, y: 458, width: 400, height: 40 });
      expect(win.visible).toBe(true);
      expect(win.showInactiveCalls).toBe(2);
    } finally {
      notch.resetNotch();
    }
  });

  test("panel window boots compact non-focusable, toggles interactive/keyboard focus, returns focus, and settles collapse", async () => {
    configurePaths({ home: root, platform: "darwin", env: {}, resources: null });
    FakeWindow.made = [];
    const prevWin = new FakeWindow();
    prevWin.visible = true;
    FakeWindow.focused = prevWin;
    FakeWindow.made = [];
    const screen = new EventEmitter();
    provideApi({ BrowserWindow: FakeWindow as never, screen: screen as never });
    const panelCalls: string[] = [];
    notch.resetNotch();
    notch.provideNative({
      findNotch: () => ({ screen: { x: 0, y: 0, width: 1512, height: 982 }, top: 0, width: 185, height: 32 }),
      preventPanelActivation: (handle) => {
        if (Buffer.isBuffer(handle)) panelCalls.push("preventActivation");
      },
      hidePanelFromWindowSwitchers: (handle) => {
        if (Buffer.isBuffer(handle)) panelCalls.push("hideFromSwitchers");
      },
      keepPanelThroughAppHide: (handle) => {
        if (Buffer.isBuffer(handle)) panelCalls.push("keepThroughHide");
      },
    });
    try {
      await notch.setEnabled(true);
      const win = FakeWindow.made[0];
      expect(win).toBeDefined();
      if (!win) throw new Error("expected notch panel");

      expect(panelCalls).toEqual(["preventActivation", "hideFromSwitchers", "keepThroughHide"]);
      expect(win.options.type).toBe("panel");
      expect(win.options.focusable).toBe(false);
      expect(win.options.backgroundColor).toBe("#00000000");
      expect(win.bounds).toEqual({
        x: Math.round((1512 - notch.WINDOW_SIZE.width) / 2),
        y: 0,
        width: notch.WINDOW_SIZE.width,
        height: notch.COMPACT_MIN_HEIGHT,
      });
      expect(win.ignoreMouseCalls[0]).toEqual({ ignore: true, options: { forward: false } });

      win.emit("ready-to-show");
      expect(win.visible).toBe(true);
      expect(win.showInactiveCalls).toBe(1);

      // Hover interaction expands bounds and turns click-through off without stealing keyboard focus.
      await notch.setInteractive(true, false, false);
      expect(win.bounds.height).toBe(notch.WINDOW_SIZE.height);
      expect(win.ignoreMouseCalls.at(-1)).toEqual({ ignore: false, options: undefined });
      expect(win.focusable).toBe(false);
      expect(win.focusCalls).toBe(0);
      expect(FakeWindow.focused).toBe(prevWin);

      // Moving the cursor off an expanded panel re-enables click-through (forwarding off outside panel) WITHOUT clipping height after settle.
      await notch.setInteractive(false, false, true);
      expect(win.ignoreMouseCalls.at(-1)).toEqual({ ignore: true, options: { forward: false } });
      expect(win.bounds.height).toBe(notch.WINDOW_SIZE.height);
      await sleep(notch.COLLAPSE_SETTLE_MS + 60);
      expect(win.bounds.height).toBe(notch.WINDOW_SIZE.height);

      // Clicking a reply input requests keyboard focus and remembers the previous window.
      await notch.setInteractive(true, true, true);
      expect(win.focusable).toBe(true);
      expect(win.focusCalls).toBe(1);
      expect(FakeWindow.focused).toBe(win);

      // Collapsing to compact re-enables click-through, returns focus, and keeps expanded height until settle expires.
      await notch.setInteractive(false, false, false);
      expect(win.ignoreMouseCalls.at(-1)).toEqual({ ignore: true, options: { forward: false } });
      expect(win.focusable).toBe(false);
      expect(prevWin.focusCalls).toBe(1);
      expect(FakeWindow.focused).toBe(prevWin);
      expect(win.bounds.height).toBe(notch.WINDOW_SIZE.height);

      await sleep(notch.COLLAPSE_SETTLE_MS + 60);
      expect(win.bounds.height).toBe(notch.COMPACT_MIN_HEIGHT);

      // With a non-Electron app active prior to typing (`focused = null`), exiting blurs cleanly instead of trapping focus.
      FakeWindow.focused = null;
      await notch.setInteractive(true, true, true);
      expect(FakeWindow.getFocusedWindow()).toBe(win);
      await notch.setInteractive(false, false, false);
      expect(win.blurCalls).toBe(1);
      expect(FakeWindow.getFocusedWindow()).toBeNull();
      await sleep(notch.COLLAPSE_SETTLE_MS + 60);

      // Blurring while pinned (`expanded === true`) disables focus and restores click-through without shrinking bounds.
      FakeWindow.focused = prevWin;
      await notch.setInteractive(true, true, true);
      expect(win.bounds.height).toBe(notch.WINDOW_SIZE.height);
      win.emit("blur");
      await sleep(10);
      expect(win.focusable).toBe(false);
      expect(win.ignoreMouseCalls.at(-1)).toEqual({ ignore: true, options: { forward: false } });
      expect(win.bounds.height).toBe(notch.WINDOW_SIZE.height);
      await sleep(notch.COLLAPSE_SETTLE_MS + 60);
      expect(win.bounds.height).toBe(notch.WINDOW_SIZE.height);
    } finally {
      FakeWindow.focused = null;
      notch.resetNotch();
    }
  });

  test("the dead observer is gone from mac-native", () => {
    const native = read("mac-native.ts");
    expect(native).not.toContain("watchScreens");
    expect(native).not.toContain("forgetWatch");
    expect(native).not.toContain("_NSConcreteGlobalBlock");
  });
});

// ───────────────────────────── 6. the main window's navigation state ─────────────────────────────

describe("the main window's navigation state", () => {
  const nav = (
    url = "https://app.example.com/",
    over: Partial<{ isMainFrame: boolean; isSameDocument: boolean }> = {},
  ) => ({
    isMainFrame: true,
    isSameDocument: false,
    url,
    ...over,
  });

  afterEach(() => resetMainWindow());

  test("a new page's navigation forgets the last page's status; frames and same-document moves leave it", () => {
    pageAnswered(503);
    expect(loadStatus()).toBe(503);
    expect(coverForNavigation(nav("https://app.example.com/a", { isMainFrame: false }), () => "stay")).toBe(false);
    expect(coverForNavigation(nav("https://app.example.com/a", { isSameDocument: true }), () => "stay")).toBe(false);
    expect(loadStatus()).toBe(503);
    expect(coverForNavigation(nav(), () => "stay")).toBe(true);
    expect(loadStatus()).toBeNull();
  });

  test("the first navigation of a window just made is not a page loading again, and the next one is", () => {
    // `loadURL` was asked and its navigation has not started: the start event comes after the window's own setup ends.
    setMaking(true);
    expect(coverForNavigation(nav(), () => "stay")).toBe(false);
    expect(coverForNavigation(nav("https://app.example.com/next"), () => "stay")).toBe(true);
  });

  test("only a page that will load is covered: one sent to the browser or dropped is not, and neither is a bad address", () => {
    expect(coverForNavigation(nav(), () => "front")).toBe(true);
    expect(coverForNavigation(nav(), () => "outside")).toBe(false);
    expect(coverForNavigation(nav(), () => "drop")).toBe(false);
    expect(coverForNavigation(nav("not an address"), () => "stay")).toBe(false);
  });

  test("the window's own setup no longer clears the guard before its navigation starts", () => {
    const source = read("main-window.ts");
    const made = source.slice(source.indexOf("making = true;"), source.indexOf("function wirePage"));
    expect(made).toContain(".finally(");
    expect(made).not.toMatch(/cover\.attach\(\);\s*making = false;/);
  });
});

test("hooks stay what the window layer registers", () => {
  expect(typeof hooks.prepareToLeave).toBe("function");
});
