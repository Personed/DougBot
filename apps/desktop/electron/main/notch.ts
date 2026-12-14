/**
 * The notch: a transparent floating `type: "panel"` window over the MacBook's camera housing that shows what the agents
 * are doing and lets the person answer inline without activating TALOS or stealing focus from the app in front.
 * On by default on a Mac (Preferences → General): the window only exists while it's on. It stays at a compact height
 * with click-through forwarding disabled while the cursor is outside (via `PointerForwardingGate`), expands its bounds
 * on pointer hover or open panels, and enables keyboard focus only while a reply field inside it is clicked, returning
 * focus to the previous window on exit.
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
import type { Notch, Rect } from "./mac-native";
import { appRoot, inspectorBuild, isMac } from "./paths";
import { PointerForwardingGate } from "./pointer-forwarding-gate";
import { appPage, isAppPage } from "./protocol";
import { emitTo, registerPage, unregisterPage } from "./windows";

export const LABEL = "notch";
export const WINDOW_SIZE = { width: 614, height: 380 } as const;
export const COMPACT_MIN_HEIGHT = 50;
export const COMPACT_HOVER_ROOM = 18;
export const COLLAPSE_SETTLE_MS = 700;
const HAPTIC_COOLDOWN_MS = 60;
const DEFAULT_ISLAND_NOTCH_WIDTH = 192;
const DEFAULT_ISLAND_NOTCH_HEIGHT = 32;
const ISLAND_TOP_INSET = 8;
/** @deprecated Kept for callers/tests inspecting compact default bounds. */
export const SIZE = { width: WINDOW_SIZE.width, height: COMPACT_MIN_HEIGHT } as const;
/** The event the page listens to when the screens change. */
export const SCREEN_EVENT = "notch://screen";
/** Sent when the adaptive pointer gate sees the cursor leave the panel so Chromium never keeps hover stuck. */
export const HOVER_RESET_EVENT = "notch://hover-reset";

export type NotchDisplayMode = "notch" | "island";

/** The notch's size in points (it varies by model and with the menu bar's height), plus display presentation mode. */
export interface NotchInfo {
  width: number;
  height: number;
  mode: NotchDisplayMode;
}

export interface Placement {
  screen: Rect;
  top: number;
  width: number;
  height: number;
  mode: NotchDisplayMode;
}

let win: BrowserWindow | null = null;
let stopWatching: (() => void) | null = null;
/** The island is on (Preferences): its window is made whenever a display is ready, now or later. */
let wanted = false;
let cachedNotch: Notch | null | undefined;
let cachedPlacement: Placement | null | undefined;
let interactive = false;
let expanded = false;
let collapseTimer: ReturnType<typeof setTimeout> | null = null;
let keyboardReturn: BrowserWindow | null = null;
let pointerGate: PointerForwardingGate | null = null;
let cachedBounds: Rect | null = null;
let stopPowerWatch: (() => void) | null = null;
let lastHapticAt = 0;
let onLoaded: (() => void) | null = null;

export const window = (): BrowserWindow | null => (win && !win.isDestroyed() ? win : null);

/** Whether the island's window exists now. */
export const exists = (): boolean => window() !== null;

/** Callback invoked whenever a freshly loaded notch page is ready to receive initial state. */
export function setOnLoaded(cb: (() => void) | null): void {
  onLoaded = cb;
}

/** Compact or expanded panel geometry centered on the MacBook's notch or primary display pill. */
export function boundsFor(
  placement: Pick<Placement, "screen" | "top" | "height" | "mode">,
  isExpanded: boolean,
): { x: number; y: number; width: number; height: number } {
  return {
    x: Math.round(placement.screen.x + (placement.screen.width - WINDOW_SIZE.width) / 2),
    y: Math.round(placement.top),
    width: WINDOW_SIZE.width,
    height: isExpanded
      ? WINDOW_SIZE.height
      : Math.max(COMPACT_MIN_HEIGHT, Math.round(placement.height) + COMPACT_HOVER_ROOM),
  };
}

function cancelCollapse(): void {
  if (collapseTimer === null) return;
  clearTimeout(collapseTimer);
  collapseTimer = null;
}

function applyNotchBounds(made: BrowserWindow, next: Rect): void {
  cachedBounds = next;
  made.setBounds(next, false);
}

function disposePointerGate(): void {
  stopPowerWatch?.();
  stopPowerWatch = null;
  pointerGate?.dispose();
  pointerGate = null;
  cachedBounds = null;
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
  cachedPlacement = undefined;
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

async function resolvePlacement(): Promise<Placement | null> {
  if (cachedPlacement !== undefined) return cachedPlacement;
  const notch = await readNotch();
  if (notch) {
    cachedPlacement = { ...notch, mode: "notch" };
    return cachedPlacement;
  }
  if (!isMac()) {
    cachedPlacement = null;
    return null;
  }
  try {
    const primary = api().screen?.getPrimaryDisplay?.();
    if (primary && Number.isFinite(primary.bounds?.width) && Number.isFinite(primary.workArea?.y)) {
      cachedPlacement = {
        screen: primary.bounds,
        top: Math.round(primary.workArea.y + ISLAND_TOP_INSET),
        width: DEFAULT_ISLAND_NOTCH_WIDTH,
        height: DEFAULT_ISLAND_NOTCH_HEIGHT,
        mode: "island",
      };
      return cachedPlacement;
    }
  } catch {
    // Ignore display query errors in tests without Electron's screen API.
  }
  cachedPlacement = null;
  return null;
}

function invalidateNotch(): void {
  cachedNotch = undefined;
  cachedPlacement = undefined;
}

/**
 * The screens changed: the page asks for the notch again, once per burst (a change sends several events), and an island
 * that is on but has no window yet gets its window as soon as a display is available.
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
          void resolvePlacement()
            .then((next) => {
              if (existing.isDestroyed() || window() !== existing) return;
              if (next) {
                applyNotchBounds(existing, boundsFor(next, interactive || expanded || collapseTimer !== null));
                if (!existing.isVisible()) existing.showInactive();
                pointerGate?.sync();
              } else if (existing.isVisible()) {
                existing.hide();
                pointerGate?.sync();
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
 * Turns the island on or off. On: the screens are watched from now on, and the window is made once a display is available
 * (now, or when one is plugged in or the lid opens). Off: the window goes and the screens are no longer watched.
 */
export async function setEnabled(on: boolean): Promise<void> {
  wanted = on;
  if (!on) {
    cancelCollapse();
    disposePointerGate();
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

/** Makes the island's non-activating panel window when there is none and a display is available. */
async function makeWindow(): Promise<void> {
  if (window() || !isMac()) return;
  const found = await resolvePlacement();
  if (!wanted || window() || !found) return;
  const { BrowserWindow, screen } = api();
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
      v8CacheOptions: "bypassHeatCheck",
      backgroundThrottling: false,
    },
  });
  win = made;
  disposePointerGate();
  cachedBounds = compact;
  pointerGate = new PointerForwardingGate({
    getCursorScreenPoint: () => screen.getCursorScreenPoint?.() ?? { x: -1_000_000, y: -1_000_000 },
    isWindowVisible: () => !made.isDestroyed() && made.isVisible(),
    getBounds: () => (!made.isDestroyed() ? (cachedBounds ?? made.getBounds?.() ?? null) : null),
    setForwarding: (forward) => {
      if (!made.isDestroyed()) made.setIgnoreMouseEvents?.(true, { forward });
    },
    sendMouseMove: (x, y) => {
      if (!made.isDestroyed()) made.webContents.sendInputEvent?.({ type: "mouseMove", x, y });
    },
    sendMouseLeave: () => {
      if (!made.isDestroyed()) {
        made.webContents.sendInputEvent?.({ type: "mouseLeave", x: -1, y: -1 });
        emitTo(LABEL, HOVER_RESET_EVENT, null);
      }
    },
  });
  const pm = (api() as { powerMonitor?: NodeJS.EventEmitter }).powerMonitor;
  if (pm?.on && pm?.removeListener) {
    const onPause = () => pointerGate?.setPaused(true);
    const onResume = () => pointerGate?.setPaused(false);
    pm.on("lock-screen", onPause);
    pm.on("suspend", onPause);
    pm.on("unlock-screen", onResume);
    pm.on("resume", onResume);
    stopPowerWatch = () => {
      pm.removeListener("lock-screen", onPause);
      pm.removeListener("suspend", onPause);
      pm.removeListener("unlock-screen", onResume);
      pm.removeListener("resume", onResume);
    };
  }
  const contents = made.webContents;
  // Before the page loads: its preload asks who it is at once.
  registerPage(LABEL, contents);
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-navigate", (event, url) => {
    if (!isAppPage(url)) event.preventDefault();
  });
  contents.on("did-finish-load", () => {
    if (win !== made || made.isDestroyed()) return;
    onLoaded?.();
  });
  made.once("ready-to-show", () => {
    if (win !== made || made.isDestroyed()) return;
    made.showInactive();
    pointerGate?.sync();
  });
  made.on("show", () => pointerGate?.sync());
  made.on("hide", () => pointerGate?.sync());
  made.on("blur", () => {
    void setInteractive(false, false, expanded).catch(() => {});
  });
  made.on("move", () => {
    if (win !== made || made.isDestroyed() || !cachedPlacement) return;
    const want = boundsFor(cachedPlacement, interactive || expanded || collapseTimer !== null);
    const cur = made.getBounds?.();
    if (!cur || cur.x !== want.x || cur.y !== want.y) {
      applyNotchBounds(made, want);
    } else {
      cachedBounds = cur;
    }
    pointerGate?.sync();
  });
  made.on("closed", () => {
    cancelCollapse();
    disposePointerGate();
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
  made.setIgnoreMouseEvents?.(true, { forward: false });
  pointerGate.sync();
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
  const placement = await resolvePlacement();
  interactive = on;
  expanded = isExpanded;
  cancelCollapse();
  const needsTall = interactive || expanded;
  if (needsTall && placement) {
    applyNotchBounds(found, boundsFor(placement, true));
    if (!found.isVisible()) found.showInactive();
  }
  if (on) {
    pointerGate?.setInteractive(true);
    found.setIgnoreMouseEvents?.(false);
  } else {
    pointerGate?.setInteractive(false);
  }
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
  if (!needsTall && placement) {
    collapseTimer = setTimeout(() => {
      collapseTimer = null;
      if (interactive || expanded || found.isDestroyed() || !cachedPlacement) return;
      applyNotchBounds(found, boundsFor(cachedPlacement, false));
      pointerGate?.sync();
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

/** The notch of the screen that has one, or the primary display's floating island geometry when unnotched. */
export async function info(): Promise<NotchInfo | null> {
  if (!isMac()) return null;
  const found = await resolvePlacement();
  return found ? { width: found.width, height: found.height, mode: found.mode } : null;
}

/** Places the window, `width` × `height` points, centered on the notch and hanging from the top of its screen; a zero size (or no display) hides it. Returns the geometry it was placed on. */
export async function place(width: number, height: number): Promise<NotchInfo | null> {
  const found = window();
  if (!found) throw "notch window not found";
  if (!isMac()) return null;
  const placement = await resolvePlacement();
  if (
    placement &&
    width > 0 &&
    height > 0 &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    Number.isFinite(placement.screen.x) &&
    Number.isFinite(placement.screen.width) &&
    Number.isFinite(placement.top)
  ) {
    const w = Math.round(width);
    const h = Math.round(height);
    const x = Math.round(placement.screen.x + (placement.screen.width - w) / 2);
    const y = Math.round(placement.top);
    applyNotchBounds(found, { x, y, width: w, height: h });
    if (!found.isVisible()) found.showInactive();
    pointerGate?.sync();
  } else if (found.isVisible()) {
    found.hide();
    pointerGate?.sync();
  }
  return placement ? { width: placement.width, height: placement.height, mode: placement.mode } : null;
}

/** A light tap of the trackpad, throttled so simultaneous hover/click transitions never double-buzz. */
export async function haptic(): Promise<void> {
  if (!isMac()) return;
  const now = Date.now();
  if (now - lastHapticAt < HAPTIC_COOLDOWN_MS) return;
  lastHapticAt = now;
  (await mac()).haptic();
}

/** Registers the notch's commands. */
export function registerCommands(): void {
  register("notch_set", (args) => setEnabled(args.on === true));
  register("notch_info", async () => {
    const found = await info();
    onLoaded?.();
    return found;
  });
  register("notch_place", (args) => place(Number(args.width), Number(args.height)));
  register("notch_haptic", () => haptic());
  register("notch_interactive", (args) =>
    setInteractive(args.interactive === true, args.keyboard === true, args.expanded === true),
  );
}

/** For tests. */
export function resetNotch(): void {
  cancelCollapse();
  disposePointerGate();
  interactive = false;
  expanded = false;
  keyboardReturn = null;
  stopWatching?.();
  stopWatching = null;
  win = null;
  wanted = false;
  native = null;
  cachedNotch = undefined;
  cachedPlacement = undefined;
  lastHapticAt = 0;
  onLoaded = null;
}
