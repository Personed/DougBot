import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BrowserWindow, Event as ElectronEvent, IpcMainInvokeEvent } from "electron";
import { LOCAL_APP_CHANNELS } from "../../shared/local-apps";
import { api } from "../api";
import { hooks } from "../hooks";
import { goodId } from "../ids";
import { respond } from "../ipc";
import { currentServerWindow } from "../main-ref";
import { appConfigDir, appRoot, inspectorBuild, isMac } from "../paths";
import * as servers from "../servers";
import { DEFAULT_PARTITION, partitionFor, prepare as prepareSession } from "../sessions";
import { placeOn, type Saved } from "../window-state";
import {
  addLocalAppToDesktop,
  installLocalApp,
  listInstalledApps,
  removeLocalAppFromDesktop,
  uninstallLocalApp,
} from "./installer";
import { buildLocalAppPageUrl, LOCAL_APP_ID } from "./link";
import { appBundleId } from "./names";

/**
 * Standalone window manager and guarded IPC channels for installed Mini-Apps.
 * Adapted from OpenMausBot (`electron/local-app-windows.mjs`, Copyright 2026 Milind Soni and OpenMausBot
 * contributors, Apache-2.0).
 */

export const DEFAULT_WIDTH = 1040;
export const DEFAULT_HEIGHT = 740;
export const MIN_WIDTH = 480;
export const MIN_HEIGHT = 360;
const BOUNDS_LIMIT = 40;

interface StoredWindowEntry {
  x: number | null;
  y: number | null;
  width: number | null;
  height: number | null;
  maximized: boolean;
  updatedAt: number;
}

const openWindows = new Map<string, BrowserWindow>();
/** Each Mini-App window's workspace and app, and the server it belongs to (with several open side by side). */
const windowMeta = new Map<number, { key: string; orgId: string; appId: string; origin: string }>();

const keyOf = (orgId: string, appId: string) => `${orgId}:${appId}`;

/**
 * The server a Mini-App opens on: the asking page's own (`origin`, a server of the list), else the server of the
 * window in front, else the one last chosen (docs/adr/doug-0156-desktop-multi-server-windows.md).
 */
export function appServer(
  origin: string | undefined,
  front: string | null,
  chosen: URL | null,
  list: readonly string[],
): URL | null {
  for (const candidate of [origin, front]) {
    if (candidate && list.includes(candidate)) {
      try {
        return new URL(candidate);
      } catch {
        // Not an address: the next one.
      }
    }
  }
  return chosen;
}

function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function effectivePort(url: URL): string {
  if (url.port) return url.port;
  return url.protocol === "https:" ? "443" : url.protocol === "http:" ? "80" : "";
}

function sameOriginUrl(a: URL, b: URL): boolean {
  return a.protocol === b.protocol && a.hostname === b.hostname && effectivePort(a) === effectivePort(b);
}

/** Allowed navigation targets inside a standalone Mini-App window. */
export function routeLocalAppUrl(target: URL, site: URL, orgId: string, appId: string): "stay" | "outside" | "drop" {
  switch (target.protocol) {
    case "blob:":
    case "data:":
    case "about:":
      return "stay";
    case "http:":
    case "https:": {
      const expected = buildLocalAppPageUrl(site, orgId, appId, true);
      if (sameOriginUrl(target, site) && target.pathname === expected.pathname) return "stay";
      return "outside";
    }
    case "mailto:":
      return "outside";
    default:
      return "drop";
  }
}

function boundsFile(): string {
  return join(appConfigDir(), "local-app-windows.json");
}

function loadAllBounds(): Record<string, StoredWindowEntry> {
  const file = boundsFile();
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, StoredWindowEntry>)
      : {};
  } catch {
    return {};
  }
}

function saveBounds(key: string, entry: StoredWindowEntry): void {
  const all = loadAllBounds();
  all[key] = entry;
  const entries = Object.entries(all)
    .sort(([, a], [, b]) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
    .slice(0, BOUNDS_LIMIT);
  const file = boundsFile();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(Object.fromEntries(entries), null, 2));
}

function rememberBounds(key: string, win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  const [x, y] = win.getPosition();
  const [width, height] = win.getContentSize();
  saveBounds(key, {
    x: x ?? null,
    y: y ?? null,
    width: width ?? DEFAULT_WIDTH,
    height: height ?? DEFAULT_HEIGHT,
    maximized: win.isMaximized(),
    updatedAt: Date.now(),
  });
}

function openExternalSafe(url: URL): void {
  if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "mailto:") return;
  if (url.href.length > 8192) return;
  void api()
    .shell.openExternal(url.href)
    .catch(() => {});
}

export async function openLocalAppWindow(input: {
  orgId: string;
  appId: string;
  title?: string;
  /** The asking page's server; the window in front's when none is named. */
  origin?: string;
}): Promise<void> {
  if (!goodId(input.orgId)) throw "bad organization id";
  if (!LOCAL_APP_ID.test(input.appId)) throw "bad app id";
  const site = appServer(
    input.origin,
    currentServerWindow()?.serverOrigin ?? null,
    servers.current(),
    servers.get().servers,
  );
  if (!site) throw "no server chosen yet";
  // Its pages load in the session of its server's windows, where that server's sign-in is.
  const partition = partitionFor(site.origin);
  prepareSession(partition);

  const key = keyOf(input.orgId, input.appId);
  const existing = openWindows.get(key);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    if (isMac()) api().app.focus({ steal: true });
    existing.focus();
    return;
  }

  const { BrowserWindow, screen } = api();
  const all = loadAllBounds();
  const stored = all[key];
  const saved: Saved = stored
    ? {
        x: stored.x,
        y: stored.y,
        width: stored.width,
        height: stored.height,
        maximized: stored.maximized,
        zoom: null,
      }
    : { x: null, y: null, width: null, height: null, maximized: false, zoom: null };

  const place = placeOn(
    saved,
    screen.getAllDisplays().map((d) => d.workArea),
    { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT },
  );

  const win = new BrowserWindow({
    title: input.title?.trim() || "TALOS",
    useContentSize: true,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    ...place,
    show: true,
    webPreferences: {
      preload: join(appRoot(), "out", "preload", "local-app-window.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: inspectorBuild(),
      spellcheck: true,
      ...(partition !== DEFAULT_PARTITION ? { partition } : {}),
    },
  });

  if (saved.maximized) win.maximize();
  openWindows.set(key, win);
  const senderId = win.webContents.id;
  windowMeta.set(senderId, { key, orgId: input.orgId, appId: input.appId, origin: site.origin });

  if (!isMac() && process.platform === "win32") {
    win.setAppDetails?.({ appId: appBundleId(input.orgId, input.appId) });
  }

  const contents = win.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    const parsed = parseUrl(url);
    if (parsed) openExternalSafe(parsed);
    return { action: "deny" };
  });

  const guard = (event: ElectronEvent, rawUrl: string, mainFrame: boolean) => {
    const parsed = parseUrl(rawUrl);
    if (!parsed) {
      event.preventDefault();
      return;
    }
    const where = routeLocalAppUrl(parsed, site, input.orgId, input.appId);
    if (where === "stay") return;
    event.preventDefault();
    if (mainFrame && where === "outside") openExternalSafe(parsed);
  };

  contents.on("will-navigate", (event, url) => guard(event, url, true));
  contents.on("will-redirect", (event, url, _inPlace, isMainFrame) => guard(event, url, isMainFrame));
  contents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame) guard(event as unknown as ElectronEvent, event.url, false);
  });

  contents.on("page-title-updated", (event, pageTitle) => {
    event.preventDefault();
    const clean = pageTitle.trim();
    if (!win.isDestroyed()) win.setTitle(clean || input.title?.trim() || "TALOS");
  });

  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleBounds = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      rememberBounds(key, win);
    }, 300);
    saveTimer.unref?.();
  };

  win.on("move", scheduleBounds);
  win.on("resize", scheduleBounds);
  win.on("close", () => rememberBounds(key, win));
  win.on("closed", () => {
    if (saveTimer) clearTimeout(saveTimer);
    openWindows.delete(key);
    windowMeta.delete(senderId);
  });

  const targetUrl = buildLocalAppPageUrl(site, input.orgId, input.appId, true);
  await contents.loadURL(targetUrl.href).catch(() => {});
}

export function closeAllLocalAppWindows(): void {
  for (const win of [...openWindows.values()]) {
    if (!win.isDestroyed()) win.close();
  }
  openWindows.clear();
  windowMeta.clear();
}

export function isLocalAppSender(event: IpcMainInvokeEvent): { orgId: string; appId: string; origin: string } | null {
  const meta = windowMeta.get(event.sender.id);
  if (!meta) return null;
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return null;
  const parsed = parseUrl(event.senderFrame.url);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return null;
  if (!servers.get().servers.includes(parsed.origin) || parsed.origin !== meta.origin) return null;
  return { orgId: meta.orgId, appId: meta.appId, origin: meta.origin };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function installLocalAppIpc(): void {
  const { ipcMain } = api();

  const checked = (event: IpcMainInvokeEvent, raw: unknown) => {
    const sender = isLocalAppSender(event);
    if (!sender) throw "forbidden window";
    const body = isRecord(raw) ? raw : {};
    return { sender, body };
  };

  ipcMain.handle(LOCAL_APP_CHANNELS.openChat, (event, raw) =>
    respond(async () => {
      const { sender, body } = checked(event, raw);
      // The Mini-App's own server: its conversation opens in that server's window.
      const site = new URL(sender.origin);
      const channelId = typeof body.channelId === "string" ? body.channelId : "";
      const threadId = typeof body.threadId === "string" && goodId(body.threadId) ? body.threadId : null;
      if (!goodId(channelId)) throw "bad channel id";
      const query = threadId ? `?thread=${encodeURIComponent(threadId)}` : "";
      const url = new URL(
        `/org/${encodeURIComponent(sender.orgId)}/c/${encodeURIComponent(channelId)}${query}`,
        site.origin,
      );
      await hooks.showUrl(url.toString());
    }),
  );

  ipcMain.handle(LOCAL_APP_CHANNELS.install, (event, raw) =>
    respond(() => {
      const { sender, body } = checked(event, raw);
      const name = typeof body.name === "string" ? body.name : "TALOS App";
      return installLocalApp({ orgId: sender.orgId, appId: sender.appId, name });
    }),
  );

  ipcMain.handle(LOCAL_APP_CHANNELS.uninstall, (event, raw) =>
    respond(() => {
      const { sender } = checked(event, raw);
      return uninstallLocalApp(sender.orgId, sender.appId);
    }),
  );

  ipcMain.handle(LOCAL_APP_CHANNELS.addToDesktop, (event, raw) =>
    respond(() => {
      const { sender, body } = checked(event, raw);
      const name = typeof body.name === "string" ? body.name : "TALOS App";
      return addLocalAppToDesktop({ orgId: sender.orgId, appId: sender.appId, name });
    }),
  );

  ipcMain.handle(LOCAL_APP_CHANNELS.removeFromDesktop, (event, raw) =>
    respond(() => {
      const { sender } = checked(event, raw);
      return removeLocalAppFromDesktop(sender.orgId, sender.appId);
    }),
  );

  ipcMain.handle(LOCAL_APP_CHANNELS.listInstalled, (event, raw) =>
    respond(() => {
      const { sender } = checked(event, raw);
      return listInstalledApps(sender.orgId);
    }),
  );
}
