/**
 * The app's menus: the menu bar (with the servers it opens), the tray's own menu on Windows and Linux (tray.ts), and the
 * site's right-click menu when the person chose the system's look. The popover sends every label in the app's language
 * (`app_menu_set`, the pairing dialog's too); the site sends what its right-click menu has (`context_menu`) and the
 * system draws it. What the site handles goes back to it through `window.__agentesMenu(action)` and
 * `window.__agentesContextMenu(token, id)`, a call into the page, never a command the page can make; the rest stays here
 * (servers, Preferences, updates, zoom, quit).
 *
 * This file holds the rules (what a menu has, what it checks, the labels and the zoom the menus show) and builds the
 * menus as Electron's templates; what a choice does is `menu-actions.ts`, which the entry hands to `setChooser`.
 */
import type { MenuItemConstructorOptions } from "electron";
import { api } from "./api";
import { isHere, phase } from "./local-server";
import { currentServerWindow, openServerOrigins } from "./main-ref";
import { systemNotify } from "./notify";
import { isMac } from "./paths";
import { runners } from "./runners";
import * as servers from "./servers";
import { serverName } from "./workspaces";

/** Menu bar items the site handles, with their shortcut (the site's own keys win: it handles them first). */
export const SITE_ACTIONS: ReadonlyArray<readonly [string, string | null]> = [
  ["newChannel", "CmdOrCtrl+Shift+N"],
  ["newAgent", null],
  ["search", "CmdOrCtrl+K"],
  ["back", "CmdOrCtrl+["],
  ["forward", "CmdOrCtrl+]"],
  ["toggleSidebar", "CmdOrCtrl+\\"],
  ["goHome", "CmdOrCtrl+1"],
  ["goWaiting", "CmdOrCtrl+2"],
  ["goTasks", "CmdOrCtrl+3"],
  ["goWiki", "CmdOrCtrl+4"],
  ["goDrive", "CmdOrCtrl+5"],
  ["orgSettings", "CmdOrCtrl+Shift+,"],
];

/** Zoom steps of the main window (⌘+ / ⌘− / ⌘0). */
export const ZOOM_STEPS: readonly number[] = [0.67, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75];
const BASE_ZOOM = ZOOM_STEPS.indexOf(1.0);

export const MAX_LABEL = 120;
export const MAX_LABELS = 100;
export const MAX_LABEL_KEY = 40;
export const MAX_ITEMS = 60;

// ───────────────────────────── state the menus show ─────────────────────────────

/**
 * Each server window's own zoom and organizations, by its web contents id (docs/adr/doug-0156-desktop-multi-server-windows.md):
 * the menu bar shows the ones of the window in front, and a choice there acts on that window. `NO_WINDOW` holds them
 * while no window is open (the zoom kept from the last run, before its window is made).
 */
export const NO_WINDOW = -1;
const zoomByWindow = new Map<number, number>();
const orgsByWindow = new Map<number, Array<[string, string]>>();
let labelsNow: Record<string, string> = {};

/** The window the menus speak to now: the one in front, else the last to come forward. */
const windowNow = (): number => currentServerWindow()?.webContentsId ?? NO_WINDOW;
const orgsOf = (window: number = windowNow()): Array<[string, string]> =>
  orgsByWindow.get(window) ?? orgsByWindow.get(NO_WINDOW) ?? [];

/** What a choice does (`menu-actions.ts`); nothing until the entry says. */
let choose: (id: string) => void = () => {};
export function setChooser(next: (id: string) => void): void {
  choose = next;
}

/** What changed in the menus: the tray lists the same labels and servers. */
let onChanged: () => void = () => {};
export function setOnChanged(next: () => void): void {
  onChanged = next;
}

const labelListeners: Array<(next: Record<string, string>) => void> = [];
/** Called with each new set of labels, for what waits on the app's language (a system dialog). */
export function onLabels(listener: (next: Record<string, string>) => void): void {
  labelListeners.push(listener);
}

/** The labels the popover sent last (empty before it did). */
export const labels = (): Record<string, string> => ({ ...labelsNow });

/** An organization's name from the site's last lists (the Go menu's): the window in front's first, then any window's. */
export function orgName(id: string): string | null {
  const mine = orgsOf().find(([org]) => org === id)?.[1];
  if (mine) return mine;
  for (const orgs of orgsByWindow.values()) {
    const found = orgs.find(([org]) => org === id)?.[1];
    if (found) return found;
  }
  return null;
}

/** The zoom kept from last time (window-state.ts): applied when `window` is made. */
export function restoreZoom(step: number, window: number = windowNow()): number {
  const at = Math.min(Math.max(0, Math.floor(step)), ZOOM_STEPS.length - 1);
  zoomByWindow.set(window, at);
  return ZOOM_STEPS[at] ?? 1;
}

const zoomStepOf = (window: number): number => zoomByWindow.get(window) ?? zoomByWindow.get(NO_WINDOW) ?? BASE_ZOOM;

/** The zoom of `window` (the one in front when none is named). */
export const currentZoom = (window: number = windowNow()): number => ZOOM_STEPS[zoomStepOf(window)] ?? 1;

/** One step in or out (`by` ±1), or back to 100% (`by` 0), for `window`. Returns the new scale. */
export function stepZoom(by: number, window: number = windowNow()): number {
  const next = by === 0 ? BASE_ZOOM : Math.min(Math.max(zoomStepOf(window) + by, 0), ZOOM_STEPS.length - 1);
  zoomByWindow.set(window, next);
  return ZOOM_STEPS[next] ?? 1;
}

/** A server window came to the front: the menu bar shows its organizations. */
export function windowFocused(_window: number): void {
  rebuild();
}

/** A server window closed for good: its zoom and organizations go, and the menu bar shows the next one's. */
export function windowClosed(window: number): void {
  zoomByWindow.delete(window);
  orgsByWindow.delete(window);
  rebuild();
}

/** The page's own call for `fn` (a fixed id, its arguments quoted as JSON): a script, never a command the page can make. */
export function siteCall(fn: string, args: readonly string[]): string {
  return `window.${fn}?.(${args.map((a) => JSON.stringify(a)).join(",")})`;
}

// ───────────────────────────── the popover's labels ─────────────────────────────

/** The popover's labels for the menu bar (it knows the app's language); only the popover sets them. */
export function setLabels(next: unknown): void {
  if (typeof next !== "object" || next === null || Array.isArray(next)) throw "bad labels";
  const entries = Object.entries(next as Record<string, unknown>);
  if (
    entries.length > MAX_LABELS ||
    entries.some(
      ([key, value]) => key.length > MAX_LABEL_KEY || typeof value !== "string" || Array.from(value).length > MAX_LABEL,
    )
  ) {
    throw "bad labels";
  }
  labelsNow = Object.fromEntries(entries as Array<[string, string]>);
  onChanged();
  for (const listener of labelListeners) listener(labels());
  rebuild();
}

/** One window's site's organizations (`this_mac` `orgs`, already checked), for the Go menu; whether they changed. */
export function setOrgs(orgs: ReadonlyArray<{ id: string; name: string }>, window: number = windowNow()): boolean {
  const next = orgs.map((o): [string, string] => [o.id, o.name]);
  if (JSON.stringify(next) === JSON.stringify(orgsByWindow.get(window) ?? [])) return false;
  orgsByWindow.set(window, next);
  rebuild();
  return true;
}

/** A download finished: a notification with its name and its folder, in the app's language; a click shows the file. */
export function downloaded(name: string, folder: string, show: () => void): void {
  void systemNotify(labelsNow.downloaded ?? "Download", `${name}\n${folder}`, show);
}

/** The server list changed (chosen, removed): the menus that list them. */
export function serversChanged(): void {
  rebuild();
  onChanged();
}

// ───────────────────────────── the menus' templates ─────────────────────────────

type Template = MenuItemConstructorOptions;
type Say = (key: string) => string;

const say =
  (labelsIn: Record<string, string>): Say =>
  (key) =>
    labelsIn[key] ?? key;

const item = (id: string, label: string, accelerator?: string | null, extra: Template = {}): Template => ({
  label,
  ...(accelerator ? { accelerator } : {}),
  click: () => choose(id),
  ...extra,
});

/** What the server here's submenu says of it: its state, and whether Stop (running or on its way) or Start fits. */
export function hereState(now: string): { state: string; up: boolean } {
  switch (now) {
    case "running":
      return { state: "serverRunning", up: true };
    case "starting":
    case "updating":
    case "restarting":
      return { state: "serverStarting", up: true };
    case "failing":
      return { state: "serverFailing", up: false };
    default:
      return { state: "serverStopped", up: false };
  }
}

/**
 * "Servers › TALOS on this Mac ›" (ADR 0158): its state, Open (✓ when a window is on it) and Open in a new window,
 * then Restart, Stop for an hour and Stop until Start, or Start now.
 */
function hereMenu(l: Say, name: string, n: number, open: boolean): Template {
  const { state, up } = hereState(phase());
  const submenu: Template[] = [
    { label: l(state), enabled: false },
    { label: l("serverOpen"), type: "checkbox", checked: open, click: () => choose(`server:${n}`) },
    { label: l("serverOpenNewWindow"), click: () => choose(`serverNew:${n}`) },
    { type: "separator" },
  ];
  if (up) {
    submenu.push(
      item("app:hereRestart", l("serverRestart")),
      item("app:hereStop1h", l("serverStop1h")),
      item("app:hereStop", l("serverStopHeld")),
    );
  } else {
    submenu.push(item("app:hereStart", l("serverStartNow")));
  }
  return { label: name, submenu };
}

/**
 * "Servers ›": the servers this app opens (✓ each one a window shows now: a click brings that window forward, or opens
 * the server in the window in front), "Open in a new window ›" with each of them beside the others, then Add a
 * server… and Manage servers…. `open`: the servers some window shows (docs/adr/doug-0156-desktop-multi-server-windows.md).
 */
export function serversMenu(l: Say = say(labelsNow), open: ReadonlySet<string> = openServerOrigins()): Template {
  const file = servers.get();
  const submenu: Template[] = [];
  const named: Array<[string, number]> = [];
  file.servers.forEach((server, n) => {
    // Named as everywhere else in the app: TALOS, the server here by what it is, any other by its host.
    const here = isHere(server) ? l("serverTitle") : null;
    const name = serverName(server, "TALOS", here);
    named.push([name, n]);
    const shown = open.has(server) || (open.size === 0 && file.current === server);
    if (here !== null) {
      submenu.push(hereMenu(l, name, n, shown));
      return;
    }
    submenu.push({ label: name, type: "checkbox", checked: shown, click: () => choose(`server:${n}`) });
  });
  if (file.servers.length > 0) {
    submenu.push({
      label: l("serversNewWindow"),
      submenu: named.map(([name, n]) => ({ label: name, click: () => choose(`serverNew:${n}`) })),
    });
    submenu.push({ type: "separator" });
  }
  submenu.push(item("app:serversAdd", l("serversAdd")), item("app:servers", l("serversManage")));
  return { label: l("servers"), submenu };
}

/** The menu bar, with the popover's labels (a missing one falls back to the key, never empty). */
export function appMenuTemplate(
  labelsIn: Record<string, string>,
  orgs: ReadonlyArray<readonly [string, string]>,
  agentsWork: boolean,
  appName = "TALOS",
): Template[] {
  const l = say(labelsIn);
  const site = (key: string): Template => {
    const shortcut = SITE_ACTIONS.find(([action]) => action === key)?.[1] ?? null;
    return item(`app:${key}`, l(key), shortcut);
  };
  const own = (key: string, shortcut: string | null = null): Template => item(`app:${key}`, l(key), shortcut);
  const sep: Template = { type: "separator" };
  const app: Template = {
    label: appName,
    submenu: [
      { role: "about", label: l("about") },
      own("updates"),
      sep,
      own("prefs", "CmdOrCtrl+,"),
      serversMenu(l),
      site("orgSettings"),
      sep,
      { role: "services", label: l("services") },
      sep,
      { role: "hide", label: l("hide") },
      { role: "hideOthers", label: l("hideOthers") },
      { role: "unhide", label: l("showAll") },
      sep,
      own("quit", "CmdOrCtrl+Q"),
    ],
  };
  const file: Template = {
    label: l("file"),
    submenu: [
      own("newWindow", "CmdOrCtrl+Alt+N"),
      sep,
      site("newChannel"),
      site("newAgent"),
      sep,
      site("search"),
      sep,
      own("print", "CmdOrCtrl+P"),
      sep,
      { role: "close", label: l("closeWindow") },
    ],
  };
  const edit: Template = {
    label: l("edit"),
    submenu: [
      { role: "undo", label: l("undo") },
      { role: "redo", label: l("redo") },
      sep,
      { role: "cut", label: l("cut") },
      { role: "copy", label: l("copy") },
      { role: "paste", label: l("paste") },
      { role: "selectAll", label: l("selectAll") },
    ],
  };
  const view: Template = {
    label: l("view"),
    submenu: [
      site("back"),
      site("forward"),
      own("reload", "CmdOrCtrl+R"),
      sep,
      site("toggleSidebar"),
      sep,
      own("zoomIn", "CmdOrCtrl+="),
      own("zoomOut", "CmdOrCtrl+-"),
      own("zoomReset", "CmdOrCtrl+0"),
      sep,
      { role: "togglefullscreen", label: l("fullscreen") },
    ],
  };
  const goItems: Template[] = [site("goHome"), site("goWaiting"), site("goTasks"), site("goWiki"), site("goDrive")];
  // The person's organizations, ⌘⌥1–9 for the first nine (Slack's ⌘1–9 for workspaces; ⌘1–5 are sections).
  if (orgs.length > 0) {
    goItems.push(sep);
    orgs.forEach(([id, name], n) => {
      goItems.push({
        label: name,
        ...(n < 9 ? { accelerator: `CmdOrCtrl+Alt+${n + 1}` } : {}),
        click: () => choose(`org:${id}`),
      });
    });
  }
  const go: Template = { label: l("go"), submenu: goItems };
  const windowItems: Template[] = [{ role: "minimize", label: l("minimize") }, { role: "zoom", label: l("zoom") }, sep];
  // This computer's own items only while agents work on it.
  if (agentsWork) windowItems.push(own("thisMac"), own("requests"), sep);
  windowItems.push({ role: "front", label: l("bringAllToFront") });
  const window: Template = { label: l("window"), role: "window", submenu: windowItems };
  // Empty on purpose: the Mac puts its search of every menu item there.
  const help: Template = { label: l("help"), role: "help", submenu: [] };
  return [app, file, edit, view, go, window, help];
}

/** The menu bar again, with the labels, servers and organizations it has now. The Mac's only. */
let lastMenuSignature: string | null = null;

export function rebuild(): void {
  // Windows and Linux would show it inside every window, the popover too: the menu bar is the Mac's.
  if (!isMac()) return;
  if (Object.keys(labelsNow).length === 0) return; // the popover hasn't sent them yet
  const { Menu, app } = api();
  if (!Menu || !app) return;
  const orgs = orgsOf();
  const agentsWork = runners.anyPaired();
  const appName = app.getName();
  const appVer = app.getVersion();
  const file = servers.get();
  const open = [...openServerOrigins()].sort().join(",");
  const srvSig = file.servers.map((s) => `${s}:${isHere(s) ? "1" : "0"}`).join(",");
  const orgSig = orgs.map(([id, name]) => `${id}:${name}`).join("\u0001");
  const signature = [
    appName,
    appVer,
    file.current ?? "",
    srvSig,
    open,
    orgSig,
    agentsWork ? "1" : "0",
    JSON.stringify(hereState(phase())),
    JSON.stringify(labelsNow),
  ].join("\u0002");
  if (lastMenuSignature === signature) return;
  lastMenuSignature = signature;

  app.setAboutPanelOptions({
    applicationName: appName,
    applicationVersion: appVer,
    // The license's required attribution (NOTICE, AGPL-3.0 section 7(b)); never removed.
    copyright:
      "Based on agentes.chat by Codari Global, LLC\nCopyright © 2026 Codari Global, LLC and contributors\nAGPL-3.0-only, with no warranty",
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate(labelsNow, orgs, agentsWork, appName)));
}

/** The server here changed phase: the Mac's menu bar says so (rebuilt only when what it shows changed). */
let shown: string | null = null;
export function hereChanged(): void {
  const now = JSON.stringify(hereState(phase()));
  if (shown === now) return;
  shown = now;
  rebuild();
}

/** Windows and Linux show no menu bar of the app. At start. */
export function removeMenuBar(): void {
  if (isMac()) return;
  api().Menu.setApplicationMenu(null);
}

// ───────────────────────────── the site's right-click menu ─────────────────────────────

/** One choice of the site's right-click menu. */
export type ContextItem =
  | { type: "item"; id: string; label: string; disabled?: boolean }
  | { type: "header"; label: string }
  | { type: "separator" }
  | { type: "submenu"; label: string; items: ContextItem[] };

export const validId = (id: unknown): id is string =>
  typeof id === "string" && id.length > 0 && id.length <= 64 && /^[A-Za-z0-9._-]+$/.test(id);

const labelOk = (label: unknown, empty: boolean): label is string =>
  typeof label === "string" && (empty || label.length > 0) && Array.from(label).length <= MAX_LABEL;

/** The menu checked: few items, short labels, plain ids, one level of submenus. Throws the word. */
export function check(items: unknown, depth = 0, count: { n: number } = { n: 0 }): ContextItem[] {
  if (!Array.isArray(items)) throw "bad item";
  const out: ContextItem[] = [];
  for (const raw of items as unknown[]) {
    count.n += 1;
    if (count.n > MAX_ITEMS) throw "too many items";
    if (typeof raw !== "object" || raw === null) throw "bad item";
    const entry = raw as Record<string, unknown>;
    switch (entry.type) {
      case "item":
        if (!validId(entry.id) || !labelOk(entry.label, false)) throw "bad item";
        out.push({ type: "item", id: entry.id, label: entry.label as string, disabled: entry.disabled === true });
        break;
      case "header":
        if (!labelOk(entry.label, true)) throw "bad header";
        out.push({ type: "header", label: entry.label as string });
        break;
      case "separator":
        out.push({ type: "separator" });
        break;
      case "submenu":
        if (depth > 0 || !labelOk(entry.label, false)) throw "bad submenu";
        out.push({ type: "submenu", label: entry.label as string, items: check(entry.items, depth + 1, count) });
        break;
      default:
        throw "bad item";
    }
  }
  return out;
}

/**
 * The right-click menu as Electron's template: each choice is `ctx:<token>:<id>`, or `ctx@<window>:<token>:<id>` with
 * the asking page's window (its web contents id), so the choice goes back to that page alone.
 */
export function contextTemplate(token: number, items: readonly ContextItem[], source?: number): Template[] {
  const prefix = source === undefined ? "ctx:" : `ctx@${source}:`;
  return items.map((entry): Template => {
    if (entry.type === "item") {
      return { label: entry.label, enabled: !entry.disabled, click: () => choose(`${prefix}${token}:${entry.id}`) };
    }
    if (entry.type === "header") return { label: entry.label, enabled: false };
    if (entry.type === "submenu") return { label: entry.label, submenu: contextTemplate(token, entry.items, source) };
    return { type: "separator" };
  });
}

/** The token the page chose for one menu: a whole number. */
export const goodToken = (token: unknown): token is number =>
  typeof token === "number" && Number.isInteger(token) && token >= 0 && token <= 4_294_967_295;

/** For tests. */
export function resetMenus(): void {
  zoomByWindow.clear();
  orgsByWindow.clear();
  labelsNow = {};
  shown = null;
  lastMenuSignature = null;
  choose = () => {};
  onChanged = () => {};
}
