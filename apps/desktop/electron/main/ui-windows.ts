/**
 * The app's own small windows: the menu bar's popover, Welcome (the first run and "Add a workspace") and Preferences.
 * Each loads the app's own page (`index.html`, served by `protocol.ts`) with the `app` preload, and registers its page
 * (`registerPage`) before the page loads, so every call from it is answered as that window's.
 *
 *  - the popover (380×520, frameless, transparent, no shadow, always on top, off the taskbar; on a Mac the system's popover
 *    vibrancy) is made once, hidden, shortly after the app starts so the first click on the tray opens it at once; it
 *    hides when it loses focus, and a click on the tray icon that blurred it must not open it again (`POPOVER_DEBOUNCE_MS`);
 *  - Welcome (720×600, not resizable) and Preferences (860×600, at least 720×520) are made when they open and go when they
 *    close: each is a whole web page, kept alive for nothing otherwise. Closing Welcome while the server here is being set
 *    up only hides it: the setup goes on (Cancel stops it).
 */
import { join } from "node:path";
import type { BrowserWindow, Rectangle } from "electron";
import { api } from "./api";
import { show as showAppIcon } from "./app-icon";
import { register } from "./ipc";
import { settingUp } from "./local-server";
import { labels } from "./menus";
import { appRoot, inspectorBuild, isMac } from "./paths";
import * as prepare from "./prepare";
import { appPage, isAppPage } from "./protocol";
import { emit, registerPage, unregisterPage } from "./windows";

export type UiWindow = "popover" | "welcome" | "prefs";

/** The windows the app can present. */
export const WINDOWS: readonly UiWindow[] = ["popover", "welcome", "prefs"];
/** Welcome and Preferences are made when they open and go when they close. */
export const MADE_ON_OPEN: readonly UiWindow[] = ["welcome", "prefs"];

/** A click on the tray icon blurs the popover first, and that same click must not open it again. */
export const POPOVER_DEBOUNCE_MS = 300;
/** How long after the app starts the popover is made (hidden), deferred past first hydration & paint so warm startup stays uncontended. */
export const PREWARM_MS = 2500;

export const POPOVER_SIZE = { width: 380, height: 520 } as const;

const windows = new Map<UiWindow, BrowserWindow>();
let popoverClosedAt = 0;
let anchor: () => Rectangle | null = () => null;
let leaving = false;

/** Where the tray icon is (tray.ts), for the popover to open under it. */
export function setAnchor(next: () => Rectangle | null): void {
  anchor = next;
}

/** The app is leaving: nothing keeps a window from closing. */
export function setLeaving(): void {
  leaving = true;
}

export const windowOf = (name: UiWindow): BrowserWindow | null => {
  const found = windows.get(name);
  return found && !found.isDestroyed() ? found : null;
};

// ───────────────────────────── where the popover opens ─────────────────────────────

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(value, Math.max(low, high)));

/**
 * Where the popover's top-left goes: centered under the tray icon (above it when the icon is in the lower half of the
 * screen, a Windows taskbar's), else under the pointer (Linux's tray gives no place), else the top right corner. Always
 * inside the screen's work area.
 */
export function popoverSpot(
  icon: Box | null,
  size: { width: number; height: number },
  area: Box,
  pointer: { x: number; y: number } | null,
): { x: number; y: number } {
  const margin = 4;
  const below = (y: number) => y < area.y + area.height / 2;
  let x: number;
  let y: number;
  if (icon && icon.width > 0 && icon.height > 0) {
    x = icon.x + icon.width / 2 - size.width / 2;
    y = below(icon.y) ? icon.y + icon.height : icon.y - size.height;
  } else if (pointer) {
    x = pointer.x - size.width / 2;
    y = below(pointer.y) ? pointer.y : pointer.y - size.height;
  } else {
    x = area.x + area.width - size.width - 8;
    y = area.y + 8;
  }
  // Flush with the top of the work area (the menu bar's bottom), a margin elsewhere.
  return {
    x: Math.round(clamp(x, area.x + margin, area.x + area.width - size.width - margin)),
    y: Math.round(clamp(y, area.y, area.y + area.height - size.height - margin)),
  };
}

/**
 * Where the popover goes when its content changes height while it shows: the edge by the tray icon stays put, so a
 * popover opened above a Windows taskbar grows and shrinks upward and never leaves a gap below it or runs under the
 * taskbar; one under a menu bar keeps its top. Always inside the screen's work area.
 */
export function resizedSpot(current: Box, size: { width: number; height: number }, area: Box): Box {
  const margin = 4;
  const toTop = current.y - area.y;
  const toBottom = area.y + area.height - (current.y + current.height);
  const y = toBottom < toTop ? current.y + current.height - size.height : current.y;
  return {
    x: Math.round(clamp(current.x, area.x + margin, area.x + area.width - size.width - margin)),
    y: Math.round(clamp(y, area.y, area.y + area.height - size.height - margin)),
    width: Math.round(size.width),
    height: Math.round(size.height),
  };
}

function placePopover(win: BrowserWindow): void {
  const { screen } = api();
  const icon = anchor();
  const pointer = screen.getCursorScreenPoint();
  const display = icon ? screen.getDisplayMatching(icon) : screen.getDisplayNearestPoint(pointer);
  const [width, height] = win.getSize();
  const spot = popoverSpot(
    icon,
    { width: width ?? POPOVER_SIZE.width, height: height ?? POPOVER_SIZE.height },
    display.workArea,
    icon ? null : pointer,
  );
  win.setPosition(spot.x, spot.y);
}

// ───────────────────────────── making them ─────────────────────────────

const titleKey: Partial<Record<UiWindow, string>> = { welcome: "windowWelcome", prefs: "windowPrefs" };

function create(name: UiWindow): BrowserWindow {
  const { BrowserWindow, nativeTheme } = api();
  const dark = nativeTheme.shouldUseDarkColors;
  const web = {
    preload: join(appRoot(), "out", "preload", "app.cjs"),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    webSecurity: true,
    spellcheck: false,
    devTools: inspectorBuild(),
    v8CacheOptions: "bypassHeatCheck" as const,
    paintWhenInitiallyHidden: false,
    // The popover owns the computers' bridge: its page keeps answering while it is hidden.
    backgroundThrottling: name !== "popover",
  };
  const base = { show: false, useContentSize: true, title: "TALOS", webPreferences: web } as const;
  const ground = dark ? "#050505" : "#FAFAFA";
  let win: BrowserWindow;
  if (name === "popover") {
    win = new BrowserWindow({
      ...base,
      ...POPOVER_SIZE,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      acceptFirstMouse: true,
      ...(isMac() ? { vibrancy: "popover" as const, visualEffectState: "followWindow" as const } : {}),
    });
    if (isMac()) win.setAlwaysOnTop(true, "pop-up-menu");
  } else if (name === "welcome") {
    win = new BrowserWindow({
      ...base,
      width: 720,
      height: 600,
      resizable: false,
      maximizable: false,
      center: true,
      backgroundColor: ground,
    });
  } else {
    win = new BrowserWindow({
      ...base,
      width: 860,
      height: 600,
      minWidth: 720,
      minHeight: 520,
      maximizable: false,
      center: true,
      backgroundColor: ground,
    });
  }
  windows.set(name, win);
  const contents = win.webContents;
  // Before the page loads: its preload asks who it is at once.
  registerPage(name, contents);
  // The app's own pages stay on the app's own pages; everything else opens through `open_external`, which checks it.
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, url) => {
    if (!isAppPage(url)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  // A page the system ended loads again.
  contents.on("render-process-gone", (_event, details) => {
    if (details.reason !== "clean-exit" && !contents.isDestroyed()) contents.reload();
  });
  win.on("blur", () => {
    if (name !== "popover" || win.isDestroyed()) return;
    win.hide();
    popoverClosedAt = Date.now();
  });
  if (name === "popover") {
    // Another of the app's windows came forward: the popover goes, as it does on blur. Windows may refuse the popover
    // focus when it opens (it then never blurs), and without this it would stay in the screen's corner over the app.
    const onOtherFocus = (_event: unknown, other: BrowserWindow) => {
      if (other === win || win.isDestroyed() || !win.isVisible()) return;
      win.hide();
      popoverClosedAt = Date.now();
    };
    const { app } = api();
    app.on("browser-window-focus", onOtherFocus);
    win.once("closed", () => app.removeListener("browser-window-focus", onOtherFocus));
  }
  win.on("close", (event) => {
    if (leaving) return;
    if (name === "popover") {
      // Made once and only hidden; quitting goes through "Quit".
      event.preventDefault();
      win.hide();
      return;
    }
    // Closing it while TALOS is being set up only hides it: the setup goes on (Cancel stops it).
    if (name === "welcome" && settingUp()) {
      event.preventDefault();
      win.hide();
      return;
    }
    // Welcome and Preferences really close (made again when they open), and a setup on screen ends with them.
    prepare.closed(name);
  });
  win.on("closed", () => {
    unregisterPage(name, contents);
    if (windows.get(name) === win) windows.delete(name);
  });
  // The Dock's list and the Window menu name only the app's real windows: the popover is a panel.
  if (name === "popover" && isMac()) {
    win.excludedFromShownWindowsMenu = true;
  }
  // Named in the app's language (the Dock's list, the Window menu): never a second "TALOS".
  const key = titleKey[name];
  const title = key ? labels()[key] : undefined;
  if (title) win.setTitle(title);
  void win.loadURL(appPage("index.html")).catch(() => {});
  // On Windows and Linux a new window starts with the bundle's icon: the person's pick (ADR 0179).
  showAppIcon();
  return win;
}

/** The popover, made (hidden) if it isn't there: the computers' bridge and the menus' labels live in its page. */
export function ensurePopover(): BrowserWindow {
  return windowOf("popover") ?? create("popover");
}

/** Made shortly after the app starts, so the tray's first click opens it at once. */
export function prewarmPopover(after: number = PREWARM_MS): void {
  setTimeout(() => {
    try {
      ensurePopover();
    } catch {
      // The windows aren't up yet (a quit): nothing to warm.
    }
  }, after).unref?.();
}

// ───────────────────────────── showing and hiding ─────────────────────────────

/** Opens or brings back one of the app's windows. */
export function present(name: string): void {
  if (!(WINDOWS as readonly string[]).includes(name)) throw `unknown window: ${name}`;
  const which = name as UiWindow;
  const existing = windowOf(which);
  const win = existing ?? create(which);
  let revealed = false;
  const reveal = () => {
    if (revealed || win.isDestroyed()) return;
    revealed = true;
    if (which === "popover") placePopover(win);
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    emit("window://shown", which);
  };
  // A window just made shows once its first paint is ready (never a white flash); one that exists shows at once.
  if (existing || win.webContents.isLoading() === false) reveal();
  else {
    win.once("ready-to-show", reveal);
    // A page that never gets to its first paint (its file is gone) still shows its window, never nothing.
    setTimeout(reveal, 3000).unref?.();
  }
}

/** Hides one (the popover) or closes it (Welcome and Preferences). */
export function hide(name: string): void {
  if (!(WINDOWS as readonly string[]).includes(name)) throw `unknown window: ${name}`;
  const which = name as UiWindow;
  const win = windowOf(which);
  if (!win) return;
  if (MADE_ON_OPEN.includes(which)) {
    // `destroy` skips the close request, where a setup on screen ends with its window.
    prepare.closed(which);
    win.destroy();
    return;
  }
  win.hide();
}

/** A click on the tray icon: the popover hides when it shows, opens when it doesn't (unless that very click just blurred it). */
export function togglePopover(now: number = Date.now()): void {
  const win = windowOf("popover");
  if (win?.isVisible()) {
    win.hide();
    return;
  }
  if (now - popoverClosedAt < POPOVER_DEBOUNCE_MS) return;
  present("popover");
}

/** For the tests: when the popover last hid because it lost focus. */
export const closedAt = (): number => popoverClosedAt;
export function markPopoverClosed(at: number): void {
  popoverClosedAt = at;
}

/** The popover follows its content: its window takes this size, in points. */
export function resizePage(label: string, width: number, height: number): void {
  if (label !== "popover") return;
  const win = windowOf("popover");
  if (!win) return;
  // Hidden, it only takes the size: where it goes is decided when it opens (`placePopover`).
  if (!win.isVisible()) {
    win.setContentSize(Math.round(width), Math.round(height));
    return;
  }
  const current = win.getBounds();
  const area = api().screen.getDisplayMatching(current).workArea;
  win.setBounds(resizedSpot(current, { width, height }, area));
}

/** The welcome window exists but is hidden (a setup runs behind it). */
export const welcomeHidden = (): boolean => {
  const win = windowOf("welcome");
  return win !== null && !win.isVisible();
};

/** Takes the welcome window away. */
export function destroyWelcome(): void {
  windowOf("welcome")?.destroy();
}

/** The app is leaving: every window hides. */
export function hideAll(): void {
  for (const win of windows.values()) if (!win.isDestroyed()) win.hide();
}

/** Registers the commands that are about these windows. */
export function registerCommands(quit: () => void): void {
  register("show_window", (args) => present(String(args.name ?? "")));
  register("hide_window", (args) => hide(String(args.name ?? "")));
  register("quit_app", () => quit());
}

/** For tests. */
export function resetUiWindows(): void {
  windows.clear();
  popoverClosedAt = 0;
  anchor = () => null;
  leaving = false;
}
