/**
 * The notch: a transparent floating `type: "panel"` window over the MacBook's camera housing that shows what the agents
 * are doing and lets the person answer inline without activating TALOS or stealing focus from the app in front.
 * On by default on a Mac (Preferences → General): the window only exists while it's on. It stays at a compact height
 * with click-through forwarding while idle or collapsed (`setIgnoreMouseEvents(true, { forward: true })`), expands its
 * bounds on pointer hover or open panels, and enables keyboard focus only while a reply field inside it is clicked,
 * returning focus to the previous window on exit (`dynamic-island-window.ts`).
 *
 * All window configuration and placement use Electron's own `BrowserWindow` APIs directly (`type: "panel"`,
 * `setAlwaysOnTop(true, "status")`, `setVisibleOnAllWorkspaces`, `setHiddenInMissionControl`, `setHasShadow`,
 * `excludedFromShownWindowsMenu`, `enableLargerThanScreen`, `setIgnoreMouseEvents`, `setFocusable`, `setBounds`,
 * `showInactive`) so no `koffi` FFI call ever mutates an `NSWindow`. `mac-native.ts` is only used read-only for
 * `findNotch()` (cached until screen geometry changes) and `haptic()`. A change of screens (a display plugged in or
 * taken away, a resolution or the notch's topology changing) uses Electron's own `screen` events: no polling.
 */
import { join } from "node:path";
import type { BrowserWindow } from "electron";
import { api } from "./api";
import { register } from "./ipc";
import type { Notch } from "./mac-native";
import { appRoot, inspectorBuild, isMac } from "./paths";
import { appPage, isAppPage } from "./protocol";
import { emitTo, registerPage, unregisterPage } from "./windows";

export const LABEL = "notch";
export const WINDOW_SIZE = { width: 640, height: 590 } as const;
export const COMPACT_MIN_HEIGHT = 50;
export const COMPACT_HOVER_ROOM = 18;
export const COLLAPSE_SETTLE_MS = 700;
/** @deprecated Kept for callers/tests inspecting compact default bounds. */
export const SIZE = { width: WINDOW_SIZE.width, height: COMPACT_MIN_HEIGHT } as const;
/** The event the page listens to when the screens change. */
export const SCREEN_EVENT = "notch://screen";

/** The notch's size in points (it varies by model and with the menu bar's height). */
export interface NotchInfo {
  width: number;
  height: number;
}

let win: BrowserWindow | null = null;
let stopWatching: (() => void) | null = null;
/** The island is on (Preferences): its window is made whenever a screen with a notch is there, now or later. */
let wanted = false;
let cachedNotch: Notch | null | undefined;
let interactive = false;
let expanded = false;
let collapseTimer: ReturnType<typeof setTimeout> | null = null;
let keyboardReturn: BrowserWindow | null = null;

export const window = (): BrowserWindow | null => (win && !win.isDestroyed() ? win : null);

/** Whether the island's window exists now. */
export const exists = (): boolean => window() !== null;

/** Compact or expanded panel geometry centered on the MacBook's notch (the lab window's own frame math). */
export function boundsFor(notch: Notch, expanded: boolean): { x: number; y: number; width: number; height: number } {
  return {
    x: Math.round(notch.screen.x + (notch.screen.width - WINDOW_SIZE.width) / 2),
    y: Math.round(notch.top),
    width: WINDOW_SIZE.width,
    height: expanded ? WINDOW_SIZE.height : Math.max(COMPACT_MIN_HEIGHT, Math.round(notch.height) + COMPACT_HOVER_ROOM),
  };
}

function cancelCollapse(): void {
  if (collapseTimer === null) return;
  clearTimeout(collapseTimer);
  collapseTimer = null;
}

type Native = Pick<typeof import("./mac-native"), "findNotch"> &
  Partial<
    Pick<
      typeof import("./mac-native"),
      "preventPanelActivation" | "hidePanelFromWindowSwitchers" | "keepPanelThroughAppHide"
    >
  >;
let native: Native | null = null;

/** For tests: stands in for the AppKit calls (`mac-native.ts`); null puts them back. */
export function provideNative(fake: Native | null): void {
  native = fake;
  cachedNotch = undefined;
}

async function mac(): Promise<typeof import("./mac-native")> {
  return import("./mac-native");
}

const appKit = async (): Promise<Native> => native ?? (await mac());

async function readNotch(): Promise<Notch | null> {
  if (cachedNotch !== undefined) return cachedNotch;
  const kit = await appKit();
  cachedNotch = kit.findNotch();
  return cachedNotch;
}

function invalidateNotch(): void {
  cachedNotch = undefined;
}

/**
 * The screens changed: the page asks for the notch again, once per burst (a change sends several events), and an island
 * that is on but has no window yet (the lid was closed at start, no notched display) gets its window as soon as a
 * screen with a notch is there.
 */
function watchScreens(): void {
  if (stopWatching) return;
  const { screen } = api();
  let pending = false;
  const changed = () => {
    if (pending) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      invalidateNotch();
      if (wanted) {
        const existing = window();
        if (!existing) {
          void makeWindow().catch(() => {});
        } else {
          void readNotch()
            .then((next) => {
              if (existing.isDestroyed() || window() !== existing) return;
              if (next) {
                existing.setBounds(boundsFor(next, interactive || expanded || collapseTimer !== null), false);
                if (!existing.isVisible()) existing.showInactive();
              } else if (existing.isVisible()) {
                existing.hide();
              }
            })
            .catch(() => {});
        }
      }
      emitTo(LABEL, SCREEN_EVENT, null);
    }, 100).unref?.();
  };
  screen.on("display-metrics-changed", changed);
  screen.on("display-added", changed);
  screen.on("display-removed", changed);
  stopWatching = () => {
    screen.removeListener("display-metrics-changed", changed);
    screen.removeListener("display-added", changed);
    screen.removeListener("display-removed", changed);
  };
}

/**
 * Turns the island on or off. On: the screens are watched from now on, and the window is made once a screen has a notch
 * (now, or when one is plugged in or the lid opens). Off: the window goes and the screens are no longer watched. Only a
 * Mac with a notch ever has a window.
 */
export async function setEnabled(on: boolean): Promise<void> {
  wanted = on;
  if (!on) {
    cancelCollapse();
    interactive = false;
    expanded = false;
    keyboardReturn = null;
    window()?.destroy();
    stopWatching?.();
    stopWatching = null;
    invalidateNotch();
    return;
  }
  if (!isMac()) return;
  watchScreens();
  await makeWindow();
}

/** Makes the island's non-activating panel window when there is none and a screen has a notch. */
async function makeWindow(): Promise<void> {
  if (window() || !isMac()) return;
  const found = await readNotch();
  if (!wanted || window() || !found) return;
  const { BrowserWindow } = api();
  const compact = boundsFor(found, false);
  const made = new BrowserWindow({
    ...compact,
    title: "TALOS",
    type: "panel",
    show: false,
    useContentSize: true,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    roundedCorners: false,
    enableLargerThanScreen: true,
    movable: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    focusable: false,
    acceptFirstMouse: true,
    hiddenInMissionControl: true,
    webPreferences: {
      preload: join(appRoot(), "out", "preload", "app.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
      devTools: inspectorBuild(),
      backgroundThrottling: false,
    },
  });
  win = made;
  const contents = made.webContents;
  // Before the page loads: its preload asks who it is at once.
  registerPage(LABEL, contents);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, url) => {
    if (!isAppPage(url)) event.preventDefault();
  });
  made.once("ready-to-show", () => {
    if (win !== made || made.isDestroyed()) return;
    made.showInactive();
  });
  made.on("blur", () => {
    void setInteractive(false, false, expanded).catch(() => {});
  });
  made.on("move", () => {
    if (win !== made || made.isDestroyed() || !cachedNotch) return;
    const want = boundsFor(cachedNotch, interactive || expanded || collapseTimer !== null);
    const cur = made.getBounds?.();
    if (cur && cur.x === want.x && cur.y === want.y) return;
    made.setBounds(want, false);
  });
  made.on("closed", () => {
    cancelCollapse();
    interactive = false;
    expanded = false;
    keyboardReturn = null;
    unregisterPage(LABEL, contents);
    if (win === made) win = null;
  });
  // Above the menu bar and full-screen apps as a non-activating panel, out of Mission Control and Switcher.
  const kit = await appKit();
  const handle = made.getNativeWindowHandle?.();
  if (handle) {
    kit.preventPanelActivation?.(handle);
    kit.hidePanelFromWindowSwitchers?.(handle);
    kit.keepPanelThroughAppHide?.(handle);
  }
  made.setAlwaysOnTop(true, "status");
  made.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  made.setHiddenInMissionControl(true);
  made.setHasShadow(false);
  made.setWindowButtonVisibility?.(false);
  made.excludedFromShownWindowsMenu = true;
  made.setIgnoreMouseEvents?.(true, { forward: true });
  made.setFocusable?.(false);
  void made.loadURL(appPage("index.html")).catch(() => {});
}

/**
 * Switches click-through and keyboard focus on the notch panel as the pointer enters/leaves or a reply field is clicked.
 * Keeps expanded bounds whenever the pointer/keyboard is inside OR the panel itself is `isExpanded`, and keeps them for
 * `COLLAPSE_SETTLE_MS` when returning to compact while the spring animation finishes so nothing is clipped.
 */
export async function setInteractive(on: boolean, keyboard = false, isExpanded = false): Promise<void> {
  const found = window();
  if (!found || !isMac()) return;
  const notch = await readNotch();
  interactive = on;
  expanded = isExpanded;
  cancelCollapse();
  const needsTall = interactive || expanded;
  if (needsTall && notch) {
    found.setBounds(boundsFor(notch, true), false);
    if (!found.isVisible()) found.showInactive();
  }
  found.setIgnoreMouseEvents?.(!on, { forward: true });
  const wantsKeyboard = on && keyboard;
  if (wantsKeyboard && keyboardReturn === null) {
    const focused = api().BrowserWindow.getFocusedWindow?.() ?? null;
    if (focused && focused !== found) keyboardReturn = focused;
  }
  const returnTo = on ? null : keyboardReturn;
  if (!on) keyboardReturn = null;
  const wasFocused = found.isFocused?.() === true;
  found.setFocusable?.(wantsKeyboard);
  if (wantsKeyboard && !wasFocused) found.focus?.();
  if (!needsTall && notch) {
    collapseTimer = setTimeout(() => {
      collapseTimer = null;
      if (interactive || expanded || found.isDestroyed() || !cachedNotch) return;
      found.setBounds(boundsFor(cachedNotch, false), false);
    }, COLLAPSE_SETTLE_MS);
    collapseTimer.unref?.();
  }
  if (wasFocused && !wantsKeyboard) {
    if (returnTo && returnTo !== found && !returnTo.isDestroyed() && returnTo.isVisible() && !returnTo.isMinimized()) {
      returnTo.focus?.();
    } else {
      found.blur?.();
    }
  }
}

/** The notch of the screen that has one, if any (an external display alone has none). */
export async function info(): Promise<NotchInfo | null> {
  if (!isMac()) return null;
  const found = await readNotch();
  return found ? { width: found.width, height: found.height } : null;
}

/** Places the window, `width` × `height` points, centered on the notch and hanging from the top of its screen; a zero size (or no notch) hides it. Returns the notch it was placed on. */
export async function place(width: number, height: number): Promise<NotchInfo | null> {
  const found = window();
  if (!found) throw "notch window not found";
  if (!isMac()) return null;
  const notch = await readNotch();
  if (
    notch &&
    width > 0 &&
    height > 0 &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    Number.isFinite(notch.screen.x) &&
    Number.isFinite(notch.screen.width) &&
    Number.isFinite(notch.top)
  ) {
    const w = Math.round(width);
    const h = Math.round(height);
    const x = Math.round(notch.screen.x + (notch.screen.width - w) / 2);
    const y = Math.round(notch.top);
    found.setBounds({ x, y, width: w, height: h }, false);
    if (!found.isVisible()) found.showInactive();
  } else if (found.isVisible()) {
    found.hide();
  }
  return notch ? { width: notch.width, height: notch.height } : null;
}

/** A light tap of the trackpad, as the island opens or a button acts; nothing where there's no Force Touch trackpad. */
export async function haptic(): Promise<void> {
  if (!isMac()) return;
  (await mac()).haptic();
}

/** Registers the notch's commands. */
export function registerCommands(): void {
  register("notch_set", (args) => setEnabled(args.on === true));
  register("notch_info", () => info());
  register("notch_place", (args) => place(Number(args.width), Number(args.height)));
  register("notch_haptic", () => haptic());
  register("notch_interactive", (args) =>
    setInteractive(args.interactive === true, args.keyboard === true, args.expanded === true),
  );
}

/** For tests. */
export function resetNotch(): void {
  cancelCollapse();
  interactive = false;
  expanded = false;
  keyboardReturn = null;
  stopWatching?.();
  stopWatching = null;
  win = null;
  wanted = false;
  native = null;
  cachedNotch = undefined;
}
