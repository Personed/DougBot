/**
 * Several server windows open at once, each on a server of its own (docs/adr/doug-0156-desktop-multi-server-windows.md):
 * the registry, where a page opens, each window's own route, sessions, badge, notifications, frames and menus.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { provideApi } from "../../electron/main/api";
import { connectorServer } from "../../electron/main/deep-link";
import { countsFor, forgetWindow, resetDock, totals } from "../../electron/main/dock";
import { resetHooks } from "../../electron/main/hooks";
import { appServer } from "../../electron/main/local-apps/windows";
import {
  addServerWindow,
  allServerWindows,
  currentServerWindow,
  focusedServerWindow,
  noteFocused,
  openServerOrigins,
  removeServerWindow,
  resetServerWindows,
  serverWindowFor,
  serverWindowForOrigin,
  setServerOrigin,
} from "../../electron/main/main-ref";
import { type Caller, checked, openPlan, routeNow, thisMac } from "../../electron/main/main-window";
import { contextTemplate, resetMenus, serversMenu, setChooser } from "../../electron/main/menus";
import { configurePaths } from "../../electron/main/paths";
import * as servers from "../../electron/main/servers";
import {
  DEFAULT_PARTITION,
  isServerPartition,
  partitionFor,
  prepare,
  preparedPartitions,
  resetSessions,
  SERVER_PARTITION_PREFIX,
  setSessionPreparer,
} from "../../electron/main/sessions";
import { CASCADE_STEP, cascade, forServer, load, remember, resetWindowState } from "../../electron/main/window-state";
import { news, shownServers } from "../../electron/main/workspaces";
import { baseLabel, isCoverLabel, isMainLabel, mainLabelFor, windowIdOf } from "../../electron/shared/commands";
import type { Org, ServerWorkspaces } from "../../electron/shared/types";
import { serverShown } from "../../src/control/server";

const CLOUD = "https://talos.app";
const OWN = "https://agentes.exemplo.com.br";
const HERE = "http://127.0.0.1:4310";
const DEV = "http://127.0.0.1:5173";

/** A window as the registry sees it: whether it is gone and whether it has the focus. */
function fakeWindow(focused = false) {
  const w = { gone: false, focused, isDestroyed: () => w.gone, isFocused: () => w.focused };
  return w;
}

function open(id: number, origin: string, focused = false) {
  const window = fakeWindow(focused);
  addServerWindow({ window, webContentsId: id, label: mainLabelFor(id), serverOrigin: origin, partition: "" });
  return window;
}

afterEach(() => {
  resetServerWindows();
  resetSessions();
  resetDock();
  resetMenus();
  resetHooks();
});

describe("the open server windows", () => {
  test("two servers, each in a window of its own, found by origin and by page", () => {
    open(11, CLOUD);
    open(12, OWN);
    expect(allServerWindows().map((e) => e.serverOrigin)).toEqual([CLOUD, OWN]);
    expect(serverWindowForOrigin(OWN)?.webContentsId).toBe(12);
    expect(serverWindowForOrigin(HERE)).toBeNull();
    expect(serverWindowFor({ id: 11 })?.label).toBe("main:11");
    expect(serverWindowFor({ id: 99 })).toBeNull();
    expect([...openServerOrigins()]).toEqual([CLOUD, OWN]);
  });

  test("the window in front is the focused one, else the last one to come forward", () => {
    const a = open(11, CLOUD);
    open(12, OWN);
    // None focused: the last to come forward (the last made, here).
    expect(focusedServerWindow()).toBeNull();
    expect(currentServerWindow()?.webContentsId).toBe(12);
    noteFocused(11);
    expect(currentServerWindow()?.webContentsId).toBe(11);
    a.focused = false;
    noteFocused(12);
    a.focused = true;
    // The system's focus wins over the last noted.
    expect(currentServerWindow()?.webContentsId).toBe(11);
  });

  test("two windows on one server: the one that came forward last answers for it", () => {
    open(11, CLOUD);
    open(12, CLOUD);
    noteFocused(11);
    expect(serverWindowForOrigin(CLOUD)?.webContentsId).toBe(11);
    expect([...openServerOrigins()]).toEqual([CLOUD]);
  });

  test("a closed or destroyed window is no longer open; a moved one is on its new server", () => {
    const a = open(11, CLOUD);
    open(12, OWN);
    setServerOrigin(12, HERE);
    expect(serverWindowForOrigin(HERE)?.webContentsId).toBe(12);
    a.gone = true;
    expect(serverWindowFor({ id: 11 })).toBeNull();
    removeServerWindow(12);
    expect(allServerWindows()).toEqual([]);
    expect(currentServerWindow()).toBeNull();
  });

  test("each window's page has a numbered label of its own, read as the main window's by the tables", () => {
    expect(mainLabelFor(7)).toBe("main:7");
    expect(isMainLabel("main:7")).toBe(true);
    expect(isMainLabel("main")).toBe(true);
    expect(isMainLabel("main-cover:7")).toBe(false);
    expect(isCoverLabel("main-cover:7")).toBe(true);
    expect(isMainLabel("main:x")).toBe(false);
    expect(baseLabel("main:7")).toBe("main");
    expect(baseLabel("main-cover:7")).toBe("main-cover");
    expect(baseLabel("prefs")).toBe("prefs");
    expect(windowIdOf("main:7")).toBe(7);
    expect(windowIdOf("main")).toBeNull();
  });
});

describe("where a page opens", () => {
  const url = new URL(`${OWN}/org/o-1`);

  test("a server with no window gets a new one; one that has a window comes forward", () => {
    expect(openPlan(url, null, null)).toEqual({ kind: "make" });
    // Its window already on that server: in place, through the site's router.
    expect(openPlan(url, OWN, `${OWN}/org/o-2`)).toEqual({ kind: "focus", load: false });
    // Its window not loaded yet, or a one-time secret in the fragment: a whole load.
    expect(openPlan(url, OWN, null)).toEqual({ kind: "focus", load: true });
    expect(openPlan(new URL(`${OWN}/desktop/sign-in#code=x`), OWN, `${OWN}/`)).toEqual({ kind: "focus", load: true });
  });

  test("a new window side by side when asked, even on a server already open", () => {
    expect(openPlan(url, OWN, `${OWN}/`, { newWindow: true })).toEqual({ kind: "make" });
  });

  test("each window routes against its own server, never the one another window shows", () => {
    const page = new URL(`${OWN}/org/o-1`);
    expect(routeNow(page, OWN)).toBe("stay");
    expect(routeNow(page, CLOUD)).toBe("outside");
    expect(routeNow(new URL(`${HERE}/org/o-1`), HERE)).toBe("stay");
    expect(routeNow(new URL(`${DEV}/org/o-1`), HERE)).toBe("outside");
  });
});

describe("a session per server on this computer", () => {
  const here = (origin: string) => origin === HERE;

  test("addresses of their own and the server here keep the default session", () => {
    expect(partitionFor(CLOUD, here)).toBe(DEFAULT_PARTITION);
    expect(partitionFor(OWN, here)).toBe(DEFAULT_PARTITION);
    expect(partitionFor(HERE, here)).toBe(DEFAULT_PARTITION);
    expect(partitionFor("not a url", here)).toBe(DEFAULT_PARTITION);
  });

  test("another loopback port gets a partition of its own, the same every time, one per origin", () => {
    const dev = partitionFor(DEV, here);
    expect(dev.startsWith(SERVER_PARTITION_PREFIX)).toBe(true);
    expect(isServerPartition(dev)).toBe(true);
    expect(partitionFor(`${DEV}/org/x`, here)).toBe(dev);
    expect(partitionFor("http://localhost:3000", here)).not.toBe(dev);
    expect(partitionFor("http://127.0.0.1:3000", here)).not.toBe(dev);
    expect(isServerPartition("persist:other")).toBe(false);
  });

  test("each session gets the app's policy once, before its first page", () => {
    const fromPartition: string[] = [];
    const prepared: string[] = [];
    const fake = (name: string) => ({ name });
    // `sessionOf` reads Electron's session through the api: a fake one here.
    provideApi({
      session: {
        defaultSession: fake("default"),
        fromPartition: (p: string) => {
          fromPartition.push(p);
          return fake(p);
        },
      },
    } as never);
    try {
      setSessionPreparer((_target, partition) => prepared.push(partition));
      const dev = partitionFor(DEV, here);
      prepare(DEFAULT_PARTITION);
      prepare(dev);
      prepare(dev);
      expect(prepared).toEqual([DEFAULT_PARTITION, dev]);
      expect(preparedPartitions()).toEqual([DEFAULT_PARTITION, dev]);
      expect(fromPartition).toEqual([dev, dev]);
    } finally {
      provideApi(null);
    }
  });
});

describe("one badge for every window", () => {
  test("the counts of each window add up, and a closed window's leave with it", () => {
    expect(countsFor(11, 2, 5)).toEqual({ waiting: 2, unread: 5 });
    expect(countsFor(12, 1, 0)).toEqual({ waiting: 3, unread: 5 });
    // A window saying its counts again replaces its own, never adds to them.
    expect(countsFor(12, 4, 1)).toEqual({ waiting: 6, unread: 6 });
    expect(forgetWindow(11)).toBe(true);
    expect(totals()).toEqual({ waiting: 4, unread: 1 });
    expect(forgetWindow(11)).toBe(false);
    // A page that leaves says 0 and 0: its part goes, the other window's stays.
    expect(countsFor(12, 0, 0)).toEqual({ waiting: 0, unread: 0 });
  });
});

describe("notifications of servers no window shows", () => {
  const org = (id: string, unread: number): Org => ({ id, name: id, logo: null, unread, waiting: 0 }) as Org;
  const server = (s: string, orgs: Org[]): ServerWorkspaces =>
    ({ server: s, signedIn: true, orgs }) as ServerWorkspaces;

  test("every server a window shows tells its own news; only the others are told by the app", () => {
    const before = [server(CLOUD, [org("a", 1)]), server(OWN, [org("b", 1)]), server(HERE, [org("c", 1)])];
    const after = [server(CLOUD, [org("a", 4)]), server(OWN, [org("b", 3)]), server(HERE, [org("c", 2)])];
    const told = news(before, after, new Set([CLOUD, OWN]));
    expect(told.map(([s, o, n]) => [s, o.id, n])).toEqual([[HERE, "c", 1]]);
    expect(news(before, after, new Set())).toEqual([]);
  });

  test("the servers shown: every window's, and the page in front's", () => {
    expect([...shownServers([CLOUD, OWN], `${HERE}/org/x`)].sort()).toEqual([CLOUD, HERE, OWN].sort());
    expect([...shownServers([CLOUD], "not a url")]).toEqual([CLOUD]);
    expect([...shownServers([], null)]).toEqual([]);
  });
});

describe("each server's window comes back where it was", () => {
  let home = "";
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "talos-frames-"));
    configurePaths({ home, platform: "darwin", env: {}, resources: null });
    resetWindowState();
  });
  afterEach(() => {
    resetWindowState();
    configurePaths(null);
    rmSync(home, { recursive: true, force: true });
  });

  const frame = (x: number, y: number, maximized = false) => ({
    isFullScreen: () => false,
    isMinimized: () => false,
    isMaximized: () => maximized,
    getPosition: () => [x, y],
    getContentSize: () => [1200, 800],
  });

  test("a frame per server, the last moved as the default for a server never opened", () => {
    remember(frame(10, 20) as never, false, 1, CLOUD);
    remember(frame(300, 40) as never, false, 2, OWN);
    const saved = load();
    expect(forServer(saved, CLOUD)).toMatchObject({ x: 10, y: 20, width: 1200, height: 800 });
    expect(forServer(saved, OWN)).toMatchObject({ x: 300, y: 40 });
    // A server never opened: the last frame moved.
    expect(forServer(saved, HERE)).toMatchObject({ x: 300, y: 40 });
    expect(Object.keys(saved.byServer ?? {})).toEqual([CLOUD, OWN]);
  });

  test("throttled per server: a move of one never holds another's", () => {
    remember(frame(10, 20) as never, true, 1_000, CLOUD);
    remember(frame(30, 40) as never, true, 1_100, OWN);
    remember(frame(50, 60) as never, true, 1_200, CLOUD);
    const saved = load();
    expect(forServer(saved, CLOUD)).toMatchObject({ x: 10, y: 20 });
    expect(forServer(saved, OWN)).toMatchObject({ x: 30, y: 40 });
  });

  test("a new window on top of another's moves down and to the right until clear", () => {
    const screen = { x: 0, y: 0, width: 1920, height: 1080 };
    const place = { x: 100, y: 100, width: 1200, height: 800 };
    expect(cascade(place, [], [screen])).toEqual(place);
    const one = cascade(place, [{ x: 100, y: 100, width: 1200, height: 800 }], [screen]);
    expect([one.x, one.y]).toEqual([100 + CASCADE_STEP, 100 + CASCADE_STEP]);
    const two = cascade(
      place,
      [
        { x: 100, y: 100, width: 1200, height: 800 },
        { x: 128, y: 128, width: 1200, height: 800 },
      ],
      [screen],
    );
    expect([two.x, two.y]).toEqual([100 + 2 * CASCADE_STEP, 100 + 2 * CASCADE_STEP]);
    // Clear already: where it was.
    expect(cascade(place, [{ x: 600, y: 200, width: 1200, height: 800 }], [screen])).toEqual(place);
  });
});

describe("the menus speak of every open server", () => {
  let home = "";
  const chosen: string[] = [];
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "talos-menus-"));
    const dir = join(home, "Library", "Application Support", "app.talos.desktop");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "servers.json"), JSON.stringify({ current: CLOUD, servers: [CLOUD, OWN, DEV] }));
    configurePaths({ home, platform: "darwin", env: {}, resources: null });
    servers.load();
    chosen.length = 0;
    setChooser((id) => chosen.push(id));
  });
  afterEach(() => {
    setChooser(() => {});
    configurePaths(null);
    rmSync(home, { recursive: true, force: true });
  });

  type Item = { label?: string; checked?: boolean; submenu?: Item[]; click?: () => void };
  const say = (key: string) => key;

  test("✓ on each server a window shows, and Open in a new window for each", () => {
    const menu = serversMenu(say, new Set([CLOUD, OWN])) as Item;
    const items = menu.submenu ?? [];
    expect(items.slice(0, 3).map((i) => i.checked)).toEqual([true, true, false]);
    const fresh = items.find((i) => i.label === "serversNewWindow");
    expect(fresh?.submenu?.length).toBe(3);
    fresh?.submenu?.[1]?.click?.();
    items[2]?.click?.();
    expect(chosen).toEqual(["serverNew:1", "server:2"]);
  });

  test("with no window open, the server last chosen is the one checked", () => {
    const items = (serversMenu(say, new Set()) as Item).submenu ?? [];
    expect(items.slice(0, 3).map((i) => i.checked)).toEqual([true, false, false]);
  });

  test("a right-click choice goes back to the window that asked", () => {
    const [entry] = contextTemplate(4, [{ type: "item", id: "copy", label: "Copy" }], 12) as Item[];
    entry?.click?.();
    const [plain] = contextTemplate(4, [{ type: "item", id: "copy", label: "Copy" }]) as Item[];
    plain?.click?.();
    expect(chosen).toEqual(["ctx@12:4:copy", "ctx:4:copy"]);
  });
});

describe("links that come back to the app find their server's window", () => {
  test("a connector's return finishes on the server that holds its workspace", () => {
    const list = [
      { server: CLOUD, orgs: [{ id: "o-1" }] },
      { server: OWN, orgs: [{ id: "o-2" }] },
    ];
    const back = (org: string) => new URL(`agenteschat://desktop/connectors/oauth?org=${org}`);
    expect(connectorServer(back("o-2"), CLOUD, list)).toBe(OWN);
    expect(connectorServer(back("o-9"), `${CLOUD}/org/o-1`, list)).toBe(CLOUD);
    expect(connectorServer(back("o-9"), null, list)).toBeNull();
  });

  test("a Mini-App opens on the asking page's server, else the window in front's, else the one last chosen", () => {
    const list = [CLOUD, OWN];
    expect(appServer(OWN, CLOUD, new URL(CLOUD), list)?.origin).toBe(OWN);
    expect(appServer(undefined, OWN, new URL(CLOUD), list)?.origin).toBe(OWN);
    expect(appServer("https://evil.example", null, new URL(CLOUD), list)?.origin).toBe(CLOUD);
    expect(appServer(undefined, null, null, list)).toBeNull();
  });
});

describe("what a page may ask of its windows", () => {
  test("open a server in a new window, or another window on its own server", () => {
    expect(checked({ kind: "openServer", server: OWN, newWindow: true, x: 1 })).toEqual({
      kind: "openServer",
      server: OWN,
      newWindow: true,
    });
    expect(checked({ kind: "openServer", server: OWN, newWindow: "yes" })).toEqual({ kind: "openServer", server: OWN });
    expect(checked({ kind: "newWindow", server: CLOUD })).toEqual({ kind: "newWindow" });
  });

  test("the asking window is the one its counts and its new window are about", async () => {
    const calls: unknown[][] = [];
    const env = {
      servers: () => [CLOUD, OWN],
      isHere: () => false,
      answersWithin: async () => true,
      servedHere: async () => false,
      loopback: () => null,
      relay: () => true,
      ask: async () => true,
      now: () => 1,
      actions: {
        badge: (...args: unknown[]) => calls.push(["badge", ...args]),
        openServer: async (...args: unknown[]) => void calls.push(["openServer", ...args]),
        newWindow: async (...args: unknown[]) => void calls.push(["newWindow", ...args]),
      },
    } as unknown as Parameters<typeof thisMac>[2];
    const caller: Caller = { label: "main:12", url: `${OWN}/org/o-2`, mainFrame: true, id: 12 };
    await thisMac(caller, { kind: "badge", waiting: 2, unread: 1 }, env);
    await thisMac(caller, { kind: "openServer", server: CLOUD, newWindow: true }, env);
    await thisMac(caller, { kind: "newWindow" }, env);
    expect(calls).toEqual([
      ["badge", 2, 1, 12],
      ["openServer", CLOUD, true],
      ["newWindow", OWN],
    ]);
    // The cover over a window is never the window.
    await expect(thisMac({ ...caller, label: "main-cover:12" }, { kind: "newWindow" }, env)).rejects.toBe(
      "only the main window asks this",
    );
  });
});

describe("Preferences › Servers: open is every server a window shows", () => {
  test("the app's list of open windows, else the one last chosen (an older shell)", () => {
    const list = { current: CLOUD, servers: [CLOUD, OWN, HERE], open: [CLOUD, OWN] };
    expect(serverShown(list, CLOUD)).toBe(true);
    expect(serverShown(list, OWN)).toBe(true);
    expect(serverShown(list, HERE)).toBe(false);
    expect(serverShown({ current: OWN, servers: [CLOUD, OWN] }, OWN)).toBe(true);
    expect(serverShown({ current: OWN, servers: [CLOUD, OWN] }, CLOUD)).toBe(false);
  });
});
