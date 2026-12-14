import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { about, picture } from "../electron/main/app-icon";
import { registerCommands } from "../electron/main/commands";
import { cookieFor, isLoopbackHost } from "../electron/main/cookies";
import { hasControl } from "../electron/main/ids";
import { answerFor, dispatch, installIpc, onlyOf, registeredCommands } from "../electron/main/ipc";
import {
  answerBody,
  currentWorking,
  decideBody,
  firstTime,
  fromPage,
  grew,
  holdsNote,
  openUrl as islandOpenUrl,
  markRead,
  pick,
  READ_EVENT,
  replyBody,
  resetIsland,
  setWorkingFromPage,
  stillUnread,
  WORKING_EVENT,
  workingFromPage,
} from "../electron/main/island";
import {
  type Caller,
  checked,
  downloadTarget,
  filesGate,
  framePlays,
  MAX_WAITING,
  noticeFits,
  openOutside,
  opensAsDownload,
  outsideOrDrop,
  PDF_VIEWER_ID,
  quarantineValue,
  replyTo,
  resetMainWindow,
  route,
  setListening,
  thisMac,
  verifiedCaller,
  windowTitle,
} from "../electron/main/main-window";
import { check, contextTemplate, resetMenus, setLabels, validId } from "../electron/main/menus";
import { answer, appPage, assetPath, DEV_CSP, LOCAL_CSP } from "../electron/main/protocol";
import { registerWindowCommands } from "../electron/main/shell";
import { popoverSpot } from "../electron/main/ui-windows";
import { placeOn } from "../electron/main/window-state";
import { registerPage, unregisterPage } from "../electron/main/windows";
import { sitePathAllowed } from "../electron/main/workspaces";
import {
  APP_EVENTS,
  APP_WINDOWS,
  CHANNELS,
  COVER_COMMANDS,
  COVER_LABEL,
  MAIN_LABEL,
  type PageLabel,
  WINDOW_COMMANDS,
} from "../electron/shared/commands";

const ALL_LABELS: PageLabel[] = [...APP_WINDOWS, MAIN_LABEL, COVER_LABEL];

beforeAll(() => {
  registerCommands();
  registerWindowCommands({ exit: () => {}, relaunch: () => {} });
});

describe("the door the pages knock on checks every call against its window", () => {
  test("a command a window's table doesn't list is refused for that window, whatever the command does", async () => {
    let refused = 0;
    for (const command of registeredCommands()) {
      for (const label of ALL_LABELS) {
        const listed =
          label === COVER_LABEL
            ? COVER_COMMANDS.includes(command)
            : label === MAIN_LABEL
              ? false
              : ((WINDOW_COMMANDS as Readonly<Record<string, readonly string[]>>)[label] ?? []).includes(command);
        if (listed) continue;
        // Never run: the table says no before the command is looked at.
        await expect(dispatch(command, {}, label)).rejects.toBe(`${command} not allowed for ${label}`);
        refused += 1;
      }
    }
    expect(refused).toBeGreaterThan(300);
  });

  test("a command that names its windows is refused for the others its table lists", async () => {
    const checks: Array<[string, PageLabel]> = [
      ["link_take", "prefs"],
      ["local_server_install", "prefs"],
      ["local_server_erase", "prefs"],
      ["site_fetch", "popover"],
      ["notify_site_set", "welcome"],
    ];
    for (const [command, label] of checks) {
      const only = onlyOf(command);
      if (
        only &&
        !only.includes(label) &&
        (WINDOW_COMMANDS[label as (typeof APP_WINDOWS)[number]] ?? []).includes(command)
      ) {
        await expect(dispatch(command, {}, label)).rejects.toBe("only the app's own windows ask this");
      }
    }
    // Every command with a restriction is refused for each of its table's windows outside it.
    for (const command of registeredCommands()) {
      const only = onlyOf(command);
      if (!only) continue;
      for (const label of ALL_LABELS) {
        const listed =
          label === COVER_LABEL
            ? COVER_COMMANDS.includes(command)
            : (WINDOW_COMMANDS[label as (typeof APP_WINDOWS)[number]] ?? []).includes(command);
        if (listed && !only.includes(label)) {
          await expect(dispatch(command, {}, label)).rejects.toBe("only the app's own windows ask this");
        }
      }
    }
  });

  test("the notch commands are allowed for notch and refused for all other windows", async () => {
    expect(WINDOW_COMMANDS.notch).toContain("notch_interactive");
    expect(WINDOW_COMMANDS.notch).toContain("notch_open_app");
    for (const command of ["notch_interactive", "notch_open_app"]) {
      for (const label of ALL_LABELS) {
        if (label === "notch") continue;
        await expect(dispatch(command, {}, label)).rejects.toBe(`${command} not allowed for ${label}`);
      }
    }
  });

  test("a call with no window of ours, or for a command that isn't there, is refused with a plain string", async () => {
    await expect(dispatch("servers_get", {}, null)).rejects.toBe("unknown window");
    await expect(dispatch("shell_exec", {}, "popover")).rejects.toBe("unknown command: shell_exec");
    for (const label of ALL_LABELS) {
      const answer = await answerFor("not_a_command", {}, label);
      expect(answer).toEqual({ ok: false, error: "unknown command: not_a_command" });
    }
    const refused = await answerFor("quit_app", {}, "main");
    expect(refused).toEqual({ ok: false, error: "quit_app not allowed for main" });
  });

  // What Electron gives a handler: the sender, and the frame it spoke from (the sender's top frame, or one inside it).
  const SITE = "https://app.example.com/org/x";
  const frameOf = (url: string) => ({ url });
  const topEvent = (id: number, url: string) => {
    const top = frameOf(url);
    return { sender: { id, mainFrame: top }, senderFrame: top, returnValue: undefined as unknown };
  };
  const subframeEvent = (id: number, url: string) => ({
    sender: { id, mainFrame: frameOf(url) },
    senderFrame: frameOf(url),
    returnValue: undefined as unknown,
  });
  const goneEvent = (id: number) => ({
    sender: { id, mainFrame: frameOf(appPage()) },
    senderFrame: null,
    returnValue: undefined as unknown,
  });

  function door() {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const sync = new Map<string, (event: { returnValue?: unknown }, ...args: unknown[]) => void>();
    const resized: unknown[][] = [];
    installIpc(
      {
        handle: (channel, listener) => void handlers.set(channel, listener as never),
        on: (channel, listener) => void sync.set(channel, listener as never),
      },
      () => ({ version: "1", platform: "linux", renderer: "cpu", system: null }),
      (...args) => void resized.push(args),
    );
    const page = (id: number) => ({ id, isDestroyed: () => false, send: () => {} });
    registerPage("popover", page(1));
    registerPage("main", page(2));
    registerPage("main-cover", page(3));
    registerPage("prefs", page(4));
    const done = () => {
      for (const label of ["popover", "main", "main-cover", "prefs"] as const) unregisterPage(label);
    };
    return { handlers, sync, resized, done };
  }

  test("the channels: the cover's own door answers only the cover, the boot facts only the main window, the popover alone resizes", async () => {
    const { handlers, sync, resized, done } = door();
    try {
      const invoke = CHANNELS.invoke;
      // The app's own door answers any page it made, by that page's own label: never by what the page says.
      expect(await handlers.get(invoke)?.(topEvent(99, appPage()), "app_info", {})).toEqual({
        ok: false,
        error: "unknown window",
      });
      // The cover's door answers the cover alone.
      expect(
        await handlers.get(CHANNELS.coverInvoke)?.(topEvent(1, appPage("cover.html")), "cover_server", {}),
      ).toEqual({
        ok: false,
        error: "unknown window",
      });
      expect(
        await handlers.get(CHANNELS.coverInvoke)?.(topEvent(4, appPage("cover.html")), "cover_server", {}),
      ).toEqual({
        ok: false,
        error: "unknown window",
      });
      const fromCover = (await handlers.get(CHANNELS.coverInvoke)?.(
        topEvent(3, appPage("cover.html")),
        "quit_app",
        {},
      )) as { ok: boolean };
      expect(fromCover.ok).toBe(false);
      // The boot facts are for the main window's page, and nobody else's.
      for (const [id, url, expected] of [
        [2, SITE, "linux"],
        [1, appPage(), null],
        [3, appPage("cover.html"), null],
        [99, SITE, null],
      ] as const) {
        const event = topEvent(id, url);
        sync.get(CHANNELS.bootInfo)?.(event);
        expect((event.returnValue as { platform?: string } | null)?.platform ?? null).toBe(expected);
      }
      const asked = (id: number, w: unknown, h: unknown) => sync.get(CHANNELS.resize)?.(topEvent(id, appPage()), w, h);
      asked(2, 400, 400);
      asked(4, 400, 400);
      expect(resized).toEqual([]);
      asked(1, 0, 400);
      asked(1, 5000, 400);
      asked(1, Number.NaN, 400);
      asked(1, "400", 400);
      asked(1, 400, "400");
      expect(resized).toEqual([]);
      asked(1, 380.4, 520.6);
      expect(resized).toEqual([["popover", 380, 521]]);
    } finally {
      done();
    }
  });

  test("a call from a subframe, from a frame already gone or from a page that isn't the app's is refused on every channel", async () => {
    const { handlers, sync, resized, done } = door();
    try {
      const refused = { ok: false, error: "unknown window" };
      // The popover's own label and own page, but spoken from a frame inside it (or one that went), or from another page.
      for (const event of [
        subframeEvent(1, appPage()),
        goneEvent(1),
        topEvent(1, "https://evil.example/"),
        topEvent(1, "talos-desktop://other/index.html"),
        topEvent(1, ""),
      ]) {
        expect(await handlers.get(CHANNELS.invoke)?.(event, "app_info", {})).toEqual(refused);
        const label = { returnValue: undefined as unknown };
        sync.get(CHANNELS.windowLabel)?.(Object.assign(event, label));
        expect(event.returnValue).toBeNull();
        sync.get(CHANNELS.resize)?.(event, 380, 520);
      }
      expect(resized).toEqual([]);
      // The cover answers only its own page's top frame.
      for (const event of [
        subframeEvent(3, appPage("cover.html")),
        goneEvent(3),
        topEvent(3, "https://evil.example/cover.html"),
      ]) {
        expect(await handlers.get(CHANNELS.coverInvoke)?.(event, "cover_server", {})).toEqual(refused);
      }
      // The boot facts: only the main window, only its top frame, only a web page with an origin.
      for (const event of [
        subframeEvent(2, SITE),
        goneEvent(2),
        topEvent(2, "about:blank"),
        topEvent(2, ""),
        topEvent(2, "file:///etc/passwd"),
        topEvent(2, "data:text/html,x"),
        topEvent(2, appPage()),
      ]) {
        sync.get(CHANNELS.bootInfo)?.(event);
        expect(event.returnValue).toBeNull();
      }
      // The same window, its own page, its top frame: answered.
      const label = topEvent(1, appPage());
      sync.get(CHANNELS.windowLabel)?.(label);
      expect(label.returnValue).toBe("popover");
      const site = topEvent(2, SITE);
      sync.get(CHANNELS.bootInfo)?.(site);
      expect((site.returnValue as { platform: string }).platform).toBe("linux");
    } finally {
      done();
    }
  });
});

describe("cookies go with a request by the browser's rule", () => {
  test("an IP is matched whole, a suffix only as a parent domain, and the loopback is the one place a secure cookie goes over http", () => {
    expect(cookieFor("127.0.0.1", true, "/", new URL("http://127.0.0.1:4310/"))).toBe(true);
    expect(cookieFor("0.0.1", false, "/", new URL("http://127.0.0.1/"))).toBe(false);
    expect(cookieFor("example.com", false, "/", new URL("https://evilexample.com/"))).toBe(false);
    expect(cookieFor(".example.com", false, "/", new URL("https://a.example.com/"))).toBe(true);
    expect(cookieFor("example.com", true, "/", new URL("http://example.com/"))).toBe(false);
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("10.0.0.1")).toBe(false);
  });
});

describe("what an app window may ask a server with the window's session", () => {
  test("only the paths the app reads: devices, members, roles, the island's, a phone's Stop, a computer's code", () => {
    const org = "0b7a1c9e-0000-4000-8000-000000000001";
    const base = `/api/app/organizations/${org}`;
    for (const [method, path] of [
      ["GET", "/api/app/me"],
      ["GET", `${base}/devices`],
      ["GET", `${base}/members`],
      ["GET", `${base}/roles`],
      ["GET", `${base}/notifications`],
      ["GET", `${base}/agents`],
      ["POST", `${base}/channels/c1/messages`],
      ["GET", `${base}/approvals/a1`],
      ["POST", `${base}/approvals/decide`],
      ["POST", `${base}/questions/q1/answer`],
      ["POST", `${base}/runs/r1/cancel`],
      ["PATCH", `${base}/devices/phones/p1`],
      ["POST", `${base}/devices/phones/p1/stop`],
      ["POST", `${base}/machines/device/ABCD1234/confirm`],
    ] as const) {
      expect({ method, path, allowed: sitePathAllowed(method, path) }).toEqual({ method, path, allowed: true });
    }
    for (const [method, path] of [
      ["DELETE", `${base}/devices`],
      ["POST", `${base}/members`],
      ["GET", `${base}/secrets`],
      ["GET", `${base}/notifications?limit=1`],
      ["GET", `${base}/notifications#x`],
      ["GET", `/api/app/organizations/../x/notifications`],
      ["GET", `/api/app/organizations/${org}%2f/members`],
      ["POST", `${base}/channels/c1/messages/extra`],
      ["POST", `${base}/channels/..%2f/messages`],
      ["POST", `${base}/questions/..%2f/answer`],
      ["POST", `${base}/runs/..%2f/cancel`],
      ["POST", `${base}/machines/device/ab/confirm`],
      ["GET", "/api/admin"],
      ["GET", `/api/app/organizations/${"x".repeat(600)}/members`],
    ] as const) {
      expect({ method, path: path.slice(0, 60), allowed: sitePathAllowed(method, path) }).toEqual({
        method,
        path: path.slice(0, 60),
        allowed: false,
      });
    }
  });
});

describe("the main window's navigation: where a link goes", () => {
  const site = new URL("https://app.example");
  const go = (url: string, at = site) => route(new URL(url), at);

  test("the server's own pages stay; sign-in, the GitHub manifest and help open in the browser; signed-in comes forward", () => {
    expect(go("https://app.example/org/x/c/y")).toBe("stay");
    expect(go("https://app.example/desktop/sign-in?provider=google")).toBe("outside");
    expect(go("https://app.example/api/app/github-app/manifest/start?state=s")).toBe("outside");
    expect(go("https://app.example/help/memory")).toBe("outside");
    expect(go("https://app.example/docs")).toBe("outside");
    expect(go("https://app.example/docs/install-on-a-server")).toBe("outside");
    expect(go("https://app.example/docsx")).toBe("stay");
    expect(go("https://app.example/desktop/signed-in?to=%2F")).toBe("front");
    expect(go("https://app.example:443/org/x")).toBe("stay");
    expect(go("http://app.example/")).toBe("outside");
    expect(go("https://app.example.evil.com/")).toBe("outside");
    expect(go("https://other.example/")).toBe("outside");
    expect(go("http://127.0.0.1:4311/", new URL("http://127.0.0.1:4310"))).toBe("outside");
    expect(go("http://127.0.0.1:4310/desktop/sign-in", new URL("http://127.0.0.1:4310"))).toBe("outside");
  });

  test("the site's own previews load in place", () => {
    for (const url of ["blob:https://app.example/abc", "data:text/html,<p>x</p>", "about:blank"]) {
      expect(go(url)).toBe("stay");
    }
  });

  test("a new window for one of the server's files downloads it; its pages, the GitHub manifest and other sites don't", () => {
    const at = (url: string) => opensAsDownload(new URL(url), site);
    expect(at("https://app.example/api/app/orgs/o/artifacts/a/file")).toBe(true);
    expect(at("https://app.example/api/app/github-app/manifest/start?state=s")).toBe(false);
    expect(at("https://app.example/org/x/drive")).toBe(false);
    expect(at("https://other.example/api/app/x")).toBe(false);
    expect(at("http://app.example/api/app/x")).toBe(false);
    expect(at("blob:https://app.example/abc")).toBe(false);
  });

  test("a frame inside the page plays only YouTube's player and the PDF viewer's pages, never as the window's page", () => {
    expect(framePlays("https://www.youtube-nocookie.com/embed/abc")).toBe(true);
    expect(framePlays("https://www.youtube-nocookie.com/watch?v=abc")).toBe(false);
    expect(framePlays(`chrome-extension://${PDF_VIEWER_ID}/0b7c9f2e-1d1a-4c5e-9d55-2f1f3c1a7b10`)).toBe(true);
    expect(framePlays("chrome-extension://aaaabbbbccccddddeeeeffffgggghhhh/index.html")).toBe(false);
    expect(framePlays(`https://${PDF_VIEWER_ID}/x`)).toBe(false);
    expect(go(`chrome-extension://${PDF_VIEWER_ID}/x`)).toBe("drop");
  });

  test("the bot check's frame stays in the window, on its own host and default port, and nothing else of that host", () => {
    const frame = "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv/x";
    expect(go(frame)).toBe("stay");
    expect(go("https://challenges.cloudflare.com:443/turnstile/v0/api.js")).toBe("stay");
    expect(go("http://challenges.cloudflare.com/turnstile/v0/api.js")).toBe("outside");
    expect(go("https://challenges.cloudflare.com:8443/x")).toBe("outside");
    expect(go("https://challenges.cloudflare.com.evil.example/x")).toBe("outside");
    expect(go("https://evil.example/challenges.cloudflare.com")).toBe("outside");
    expect(go("https://www.cloudflare.com/turnstile-privacy-policy/")).toBe("outside");
  });

  test("a scheme the system would hand to some other app is dropped: it never leaves the window", () => {
    for (const url of [
      "file:///etc/passwd",
      "smb://host/share",
      "tel:+5511",
      "vscode://file/x",
      "javascript:alert(1)",
      "ms-msdt:/id",
      "ssh://host",
    ]) {
      expect({ url, route: go(url) }).toEqual({ url, route: "drop" });
      expect(outsideOrDrop(new URL(url))).toBe("drop");
    }
    for (const url of [
      "mailto:a@b.c",
      "talos://desktop/sign-in?code=x",
      "agenteschat://desktop/sign-in?code=x",
      "https://x.example/",
    ]) {
      expect(outsideOrDrop(new URL(url))).toBe("outside");
    }
    // `openOutside` itself never reaches the system for what is dropped or too long.
    expect(() => openOutside(new URL("file:///etc/passwd"))).not.toThrow();
    expect(() => openOutside(new URL(`https://x.example/${"a".repeat(9000)}`))).not.toThrow();
  });

  test("the window is named after the page, and the site's long titles are the app's name", () => {
    expect(windowTitle("#loja · Acme")).toBe("#loja · Acme");
    expect(windowTitle("TALOS · Your team and your agents")).toBe("TALOS");
    expect(windowTitle("agentes.chat · x")).toBe("TALOS");
    expect(windowTitle("   ")).toBe("TALOS");
  });
});

describe("downloads land in Downloads, never over a file, and a Mac marks them as a browser does", () => {
  test("the name is the file's own, numbered when taken, and never a path", () => {
    const taken = new Set(["/d/a.pdf", "/d/a (1).pdf", "/d/b"]);
    const free = (p: string) => taken.has(p);
    expect(downloadTarget("/d", "new.pdf", free)).toBe("/d/new.pdf");
    expect(downloadTarget("/d", "a.pdf", free)).toBe("/d/a (2).pdf");
    expect(downloadTarget("/d", "b", free)).toBe("/d/b (1)");
    expect(downloadTarget("/d", "../../etc/passwd", free)).toBe("/d/passwd");
    expect(downloadTarget("/d", "..\\..\\x.txt", free)).toBe("/d/x.txt");
    expect(downloadTarget("/d", "..", free)).toBeNull();
    expect(downloadTarget("/d", "", free)).toBeNull();
    expect(downloadTarget("/d", "x.pdf", () => true)).toBeNull();
    expect(quarantineValue(0x6743a1b0)).toBe("0081;6743a1b0;TALOS;");
  });
});

describe("what the site may ask of this computer: every request rebuilt from the keys it may have", () => {
  test("badge, orgs, status and the like carry nothing the page added", () => {
    expect(checked({ kind: "badge", waiting: 3, unread: 9, x: 1 })).toEqual({ kind: "badge", waiting: 3, unread: 9 });
    expect(checked({ kind: "badge", waiting: -1, unread: 1e9 })).toEqual({
      kind: "badge",
      waiting: 0,
      unread: 100_000,
    });
    expect(checked({ kind: "orgs", orgs: [{ id: "o-1", name: " Acme ", x: 1 }] })).toEqual({
      kind: "orgs",
      orgs: [{ id: "o-1", name: "Acme" }],
    });
    expect(() => checked({ kind: "orgs", orgs: [{ id: "../x", name: "A" }] })).toThrow("bad organization");
    expect(() => checked({ kind: "orgs" })).toThrow("bad organizations");
    expect(
      (
        checked({ kind: "orgs", orgs: Array.from({ length: 40 }, (_, n) => ({ id: `o${n}`, name: "A" })) })
          .orgs as unknown[]
      ).length,
    ).toBe(20);
    expect(checked({ kind: "status", extra: 1 })).toEqual({ kind: "status" });
    expect(checked({ kind: "requests", x: 1 })).toEqual({ kind: "requests" });
    expect(checked({ kind: "signIn", key: "x" })).toEqual({ kind: "signIn" });
    expect(checked({ kind: "servers", url: "https://evil.example" })).toEqual({ kind: "servers" });
    expect(checked({ kind: "workspaces", server: "x" })).toEqual({ kind: "workspaces" });
    expect(checked({ kind: "addWorkspace", page: "/x" })).toEqual({ kind: "addWorkspace" });
    // The page can't name a folder, or say it is the server here.
    expect(checked({ kind: "files", path: "/etc", local: true })).toEqual({ kind: "files" });
    for (const bad of [null, "status", [], 3, {}, { kind: "runner_send" }, { kind: "exec", cmd: "ls" }]) {
      expect(() => checked(bad)).toThrow("unknown request");
    }
  });

  test("connect, reconnect, prefs and the servers: ids, names and origins are checked", () => {
    expect(checked({ kind: "connect", orgId: "org_1-a", origin: "https://evil.example" })).toEqual({
      kind: "connect",
      orgId: "org_1-a",
    });
    expect(checked({ kind: "connect", orgId: "o1", orgName: "  Acme  " })).toEqual({
      kind: "connect",
      orgId: "o1",
      orgName: "Acme",
    });
    expect((checked({ kind: "connect", orgId: "o1", orgName: "a".repeat(200) }).orgName as string).length).toBe(80);
    expect(() => checked({ kind: "connect", orgId: "../x" })).toThrow("bad organization id");
    expect(() => checked({ kind: "connect" })).toThrow("bad organization id");
    expect(() => checked({ kind: "reconnect" })).toThrow("bad organization id");
    expect(checked({ kind: "prefs", tab: "folders" })).toEqual({ kind: "prefs", tab: "folders" });
    expect(() => checked({ kind: "prefs", tab: "advanced" })).toThrow("unknown tab");
    expect(checked({ kind: "openServer", server: "https://agentes.example.com.br", path: "/x" })).toEqual({
      kind: "openServer",
      server: "https://agentes.example.com.br",
    });
    expect(() => checked({ kind: "openServer", server: "https://agentes.example.com.br/login" })).toThrow("bad server");
    expect(() => checked({ kind: "openServer", server: "http://evil.example/../" })).toThrow("bad server");
    expect(
      checked({
        kind: "openWorkspace",
        server: "https://agentes.example.com.br",
        orgId: "o-1",
        account: "a_2",
        path: "/x",
      }),
    ).toEqual({ kind: "openWorkspace", server: "https://agentes.example.com.br", orgId: "o-1", account: "a_2" });
    for (const bad of [
      { kind: "openWorkspace", server: "https://agentes.example.com.br/org/x", orgId: "o-1" },
      { kind: "openWorkspace", server: "https://agentes.example.com.br", orgId: "../x" },
      { kind: "openWorkspace", orgId: "o-1" },
      { kind: "openWorkspace", server: "https://agentes.example.com.br", orgId: "o-1", account: "../x" },
    ]) {
      expect(() => checked(bad)).toThrow();
    }
  });

  test("a notification is short plain text, with a path of the same server and, for a phone, the ids its Stop needs", () => {
    expect(checked({ kind: "notify", title: "Ana mentioned you", body: "in #general", path: "/org/o1/c/c1" })).toEqual({
      kind: "notify",
      title: "Ana mentioned you",
      body: "in #general",
      path: "/org/o1/c/c1",
    });
    expect(
      checked({ kind: "notify", title: "Lia is using Pixel 8", body: "", orgId: "o1", phoneId: "p-1" }).stop,
    ).toEqual({
      orgId: "o1",
      phoneId: "p-1",
    });
    for (const bad of [
      { kind: "notify", title: "", body: "x" },
      { kind: "notify", title: "a".repeat(81), body: "x" },
      { kind: "notify", title: "x", body: "b".repeat(181) },
      { kind: "notify", title: "x", body: "", path: "//evil.example/x" },
      { kind: "notify", title: "x", body: "", path: "https://evil.example/x" },
      { kind: "notify", title: "x", body: "", path: "/a\\b" },
      { kind: "notify", title: "x\u0007", body: "" },
      { kind: "notify", title: "x", body: "", orgId: "o1", phoneId: "../p" },
    ]) {
      expect(() => checked(bad)).toThrow("bad notification");
    }
    // A phone's Stop needs its workspace's id too.
    expect(() => checked({ kind: "notify", title: "x", body: "", phoneId: "p-1" })).toThrow("bad organization id");
    expect(hasControl("x\u0007")).toBe(true);
  });

  test("a workspace switch's words are two lines of text, the app icon is one of ours or an agent with two PNGs, the island's keys are few and small", () => {
    expect(checked({ kind: "coverNote", title: " Trocando de workspace ", name: "Abrindo Zim", x: 1 })).toEqual({
      kind: "coverNote",
      title: "Trocando de workspace",
      name: "Abrindo Zim",
    });
    expect(checked({ kind: "coverNote", title: "Trocando" })).toEqual({
      kind: "coverNote",
      title: "Trocando",
      name: "",
    });
    for (const bad of [{ kind: "coverNote" }, { kind: "coverNote", title: "a\nb" }])
      expect(() => checked(bad)).toThrow("bad title");
    expect(checked({ kind: "appIcon", icon: "moon" })).toEqual({ kind: "appIcon", icon: "moon" });
    expect(checked({ kind: "appIcon" })).toEqual({ kind: "appIcon" });
    expect(() => checked({ kind: "appIcon", icon: "../x" })).toThrow("unknown icon");
    const png = "iVBORw0KGgoAAAAA";
    const agent = {
      orgId: "o",
      id: "a",
      name: "Dev",
      look: { color: "violet", other: "y" },
      dock: png,
      window: png,
      secret: "x",
    };
    expect(checked({ kind: "appIcon", agent })).toEqual({
      kind: "appIcon",
      agent: { orgId: "o", id: "a", name: "Dev", look: { color: "violet" } },
      dock: png,
      window: png,
    });
    expect(() => checked({ kind: "appIcon", agent: { ...agent, dock: "R0lGODlh" } })).toThrow("bad picture");
    expect(() => checked({ kind: "appIcon", agent: { ...agent, name: " " } })).toThrow("bad agent");
    const note = { id: "n1", kind: "agent_reply", source: {} };
    expect(
      checked({
        kind: "island",
        orgId: "o1",
        notification: note,
        unread: 2,
        agent: { name: " Dev ", appearance: { color: "x" }, x: 1 },
        y: 1,
      }),
    ).toEqual({
      kind: "island",
      orgId: "o1",
      notification: note,
      unread: 2,
      agent: { name: "Dev", appearance: { color: "x" } },
    });
    expect(() => checked({ kind: "island", orgId: "o1", notification: "x" })).toThrow("bad notification");
    expect(() => checked({ kind: "island", orgId: "o1", notification: { text: "x".repeat(20_000) } })).toThrow(
      "bad notification",
    );
  });

  test("the server's own files are named only by it: the folder request is for the server here alone", () => {
    expect(() => filesGate({ kind: "files" }, false)).toThrow("not_here");
    expect(filesGate({ kind: "files" }, true)).toEqual({ kind: "files", local: true });
    expect(filesGate({ kind: "status" }, false)).toEqual({ kind: "status" });
  });

  test("a notification shows at most once every 3 seconds and 60 an hour", () => {
    const sent: number[] = [];
    expect(noticeFits(sent, 0)).toBe(true);
    expect(noticeFits(sent, 1_000)).toBe(false);
    let at = 0;
    for (let n = 1; n < 60; n += 1) {
      at += 4_000;
      expect(noticeFits(sent, at)).toBe(true);
    }
    expect(noticeFits(sent, at + 10_000)).toBe(false);
    expect(noticeFits(sent, 3_601_000)).toBe(true);
  });
});

describe("the bridge: who may call it, and what it relays", () => {
  afterEach(() => resetMainWindow());

  const list = ["https://app.example", "http://127.0.0.1:4310"];
  const caller = (patch: Partial<Caller> = {}): Caller => ({
    label: "main",
    url: "https://app.example/org/x",
    mainFrame: true,
    ...patch,
  });

  function env(patch: Record<string, unknown> = {}) {
    const relayed: Array<{ id: number; request: Record<string, unknown> }> = [];
    const calls: string[] = [];
    const base = {
      servers: () => list,
      isHere: (origin: string) => origin === "http://127.0.0.1:4310",
      answersWithin: async () => true,
      servedHere: async () => false,
      loopback: () => "http://127.0.0.1:4310",
      relay: (id: number, request: Record<string, unknown>) => {
        relayed.push({ id, request });
        return true;
      },
      ask: async () => true,
      now: () => 1_000_000,
      actions: {
        badge: () => calls.push("badge"),
        appIcon: () => ({ icon: "moon" }),
        orgs: () => calls.push("orgs"),
        signIn: async () => void calls.push("signIn"),
        notify: () => calls.push("notify"),
        island: () => calls.push("island"),
        islandRead: () => calls.push("islandRead"),
        islandWorking: () => calls.push("islandWorking"),
        servers: () => calls.push("servers"),
        workspaces: async () => ({ servers: [] }),
        coverNote: () => calls.push("coverNote"),
        addWorkspace: () => calls.push("addWorkspace"),
        openWorkspace: async () => void calls.push("openWorkspace"),
        openServer: async () => void calls.push("openServer"),
      },
      ...patch,
    };
    return { relayed, calls, env: base as unknown as Parameters<typeof thisMac>[2] };
  }

  test("only the main window's own top frame, on a server of the app's list", async () => {
    const { env: e } = env();
    expect(verifiedCaller(caller(), list)).toBe("https://app.example");
    // The cover, the app's windows and a page the app never made are not the main window.
    for (const label of ["main-cover", "popover", "welcome", "prefs", "notch", null]) {
      await expect(thisMac(caller({ label }), { kind: "status" }, e)).rejects.toBe("only the main window asks this");
    }
    // A frame inside the page is not the page.
    await expect(thisMac(caller({ mainFrame: false }), { kind: "status" }, e)).rejects.toBe(
      "only the main window asks this",
    );
    // The page must be one of the servers the app opens: no other address, no opaque origin.
    for (const url of [
      "https://evil.example/",
      "http://app.example/",
      "about:blank",
      "blob:https://app.example/x",
      "",
      "not a url",
      "https://app.example.evil.com/",
    ]) {
      await expect(thisMac(caller({ url }), { kind: "status" }, e)).rejects.toBe("not a server of this app");
    }
    await expect(thisMac(caller(), { kind: "exec" }, e)).rejects.toBe("unknown request");
  });

  test("the server here's pages count only while its own child answers there", async () => {
    const { env: e } = env({ answersWithin: async () => false });
    await expect(thisMac(caller({ url: "http://127.0.0.1:4310/org/x" }), { kind: "status" }, e)).rejects.toBe(
      "not_ready",
    );
    // A server elsewhere never waits for it.
    const elsewhere = env({ answersWithin: async () => false });
    setListening();
    const pending = thisMac(caller(), { kind: "status" }, elsewhere.env);
    await Promise.resolve();
    await new Promise((done) => setTimeout(done, 5));
    expect(elsewhere.relayed.length).toBe(1);
    replyTo(elsewhere.relayed[0]?.id, true, { ok: 1 });
    await expect(pending).resolves.toEqual({ ok: 1 });
  });

  test("a request that asks agents to work here is told where the page is, whether agents may, and whether it is the server here", async () => {
    setListening();
    const there = env();
    const first = thisMac(caller(), { kind: "status" }, there.env);
    await new Promise((done) => setTimeout(done, 5));
    expect(there.relayed[0]?.request).toEqual({ kind: "status", origin: "https://app.example", agentsHere: true });
    replyTo(there.relayed[0]?.id, true, { orgs: [] });
    await first;

    const local = env();
    const second = thisMac(caller({ url: "http://127.0.0.1:4310/" }), { kind: "status" }, local.env);
    await new Promise((done) => setTimeout(done, 5));
    // A server on this computer is never one agents work for; its own homes point at its loopback address.
    expect(local.relayed[0]?.request).toMatchObject({
      kind: "status",
      agentsHere: false,
      local: true,
      also: "http://127.0.0.1:4310",
    });
    replyTo(local.relayed[0]?.id, false, "boom");
    await expect(second).rejects.toBe("boom");

    // Another server on this computer (served here) at an address for people: agents don't work for it either.
    const served = env({ servedHere: async () => true });
    const third = thisMac(caller(), { kind: "reconnect", orgId: "o1" }, served.env);
    await new Promise((done) => setTimeout(done, 5));
    expect(served.relayed[0]?.request).toMatchObject({ agentsHere: false });
    replyTo(served.relayed[0]?.id, true, {});
    await third;
  });

  test("connecting asks the person first with the system's dialog; a page can't skip it", async () => {
    const asked: string[][] = [];
    const none = env({ servedHere: async () => true });
    await expect(thisMac(caller(), { kind: "connect", orgId: "o1" }, none.env)).rejects.toBe("not_here");
    const declined = env({
      ask: async (org: string, host: string) => {
        asked.push([org, host]);
        return false;
      },
    });
    await expect(thisMac(caller(), { kind: "connect", orgId: "o1", orgName: "Acme" }, declined.env)).rejects.toBe(
      "declined",
    );
    expect(asked).toEqual([["Acme", "app.example"]]);
    expect(declined.relayed).toEqual([]);
  });

  test("the folder of the server's files, and signing in, are the server here's alone, and signing in no more than once in ten seconds", async () => {
    const { env: e, calls } = env();
    await expect(thisMac(caller(), { kind: "files" }, e)).rejects.toBe("not_here");
    await expect(thisMac(caller(), { kind: "signIn" }, e)).rejects.toBe("not_here");
    const here = caller({ url: "http://127.0.0.1:4310/" });
    await expect(thisMac(here, { kind: "signIn" }, e)).resolves.toEqual({});
    await expect(thisMac(here, { kind: "signIn" }, e)).rejects.toBe("too_soon");
    expect(calls).toEqual(["signIn"]);
    const later = env({ now: () => 1_000_000 + 10_001 });
    await expect(thisMac(here, { kind: "signIn" }, later.env)).resolves.toEqual({});
  });

  test("another server or workspace opens only if the server is one of the app's", async () => {
    const { env: e, calls } = env();
    await expect(thisMac(caller(), { kind: "openServer", server: "https://other.example" }, e)).rejects.toBe(
      "not a server of this app",
    );
    await expect(thisMac(caller(), { kind: "openServer", server: "http://127.0.0.1:4310" }, e)).resolves.toEqual({});
    await expect(
      thisMac(caller(), { kind: "openWorkspace", server: "https://other.example", orgId: "o1" }, e),
    ).rejects.toBe("not a server of this app");
    expect(calls).toEqual(["openServer"]);
  });

  test("at most 16 requests wait at once for the popover; one that gets no answer fails by itself", async () => {
    setListening();
    const full = env();
    const waiting = Array.from({ length: MAX_WAITING }, () => thisMac(caller(), { kind: "status" }, full.env));
    for (const pending of waiting) pending.catch(() => {});
    await new Promise((done) => setTimeout(done, 5));
    expect(full.relayed.length).toBe(MAX_WAITING);
    await expect(thisMac(caller(), { kind: "status" }, full.env)).rejects.toBe("this computer is busy");
    // An answer for an id nobody waits for does nothing, and one for a waiting id frees its place.
    replyTo(9999, true, {});
    replyTo("1", true, {});
    replyTo(full.relayed[0]?.id, true, { ok: true });
    await expect(waiting[0]).resolves.toEqual({ ok: true });
    const next = thisMac(caller(), { kind: "status" }, full.env);
    await new Promise((done) => setTimeout(done, 5));
    expect(full.relayed.length).toBe(MAX_WAITING + 1);
    replyTo(full.relayed.at(-1)?.id, true, {});
    await next;
  });

  test("with no popover to hand the request to, it fails instead of waiting for nobody", async () => {
    setListening();
    const none = env({ relay: () => false });
    await expect(thisMac(caller(), { kind: "status" }, none.env)).rejects.toBe("this computer didn't answer");
  });

  test("islandRead and islandWorking requests validate ids, workspace links, appearance size, and agent count", () => {
    const ORG = "0b7a1c9e-0000-4000-8000-000000000001";
    const ID = "0b7a1c9e-0000-4000-8000-000000000101";
    expect(checked({ kind: "islandRead", orgId: ORG, id: ID })).toEqual({ kind: "islandRead", orgId: ORG, id: ID });
    expect(() => checked({ kind: "islandRead", orgId: ORG, id: "../x" })).toThrow("bad notification");

    const ok = checked({
      kind: "islandWorking",
      orgId: ORG,
      agents: Array.from({ length: 5 }, (_, i) => ({
        runId: `run-${i}`,
        agentId: `ag-${i}`,
        name: `Agent ${i}`,
        task: "  Checking deployment  ",
        link: `/org/${ORG}/c/c1`,
        appearance: { color: "green" },
      })),
    }) as { kind: string; agents: Array<{ runId: string; task: string }> };
    expect(ok.kind).toBe("islandWorking");
    expect(ok.agents).toHaveLength(3);
    expect(ok.agents[0]?.task).toBe("Checking deployment");

    expect(() =>
      checked({
        kind: "islandWorking",
        orgId: ORG,
        agents: [{ runId: "r1", agentId: "a1", name: "Ada", task: "x", link: "/org/other-org/c/c1" }],
      }),
    ).toThrow("bad working");
    expect(() =>
      checked({
        kind: "islandWorking",
        orgId: ORG,
        agents: [{ runId: "r1", agentId: "a1", name: "Ada", task: "x\u0007", link: `/org/${ORG}/c/c1` }],
      }),
    ).toThrow("bad working");
    expect(() =>
      checked({
        kind: "islandWorking",
        orgId: ORG,
        agents: [
          {
            runId: "r1",
            agentId: "a1",
            name: "Ada",
            task: "ok",
            link: `/org/${ORG}/c/c1`,
            appearance: { blob: "x".repeat(1100) },
          },
        ],
      }),
    ).toThrow("bad working");

    const okAgents = checked({
      kind: "islandAgents",
      orgId: ORG,
      agents: Array.from({ length: 30 }, (_, i) => ({
        agentId: `ag-${i}`,
        name: `Bot ${i}`,
        link: `/org/${ORG}/dm/agent/ag-${i}`,
        appearance: { color: "green" },
      })),
    }) as { kind: string; agents: Array<{ agentId: string; name: string }> };
    expect(okAgents.kind).toBe("islandAgents");
    expect(okAgents.agents).toHaveLength(24);

    expect(() =>
      checked({
        kind: "islandAgents",
        orgId: ORG,
        agents: [{ agentId: "ag1", name: "Doug", link: "/org/other-org/dm/agent/ag1" }],
      }),
    ).toThrow("bad agents");
    expect(() =>
      checked({
        kind: "islandAgents",
        orgId: ORG,
        agents: [{ agentId: "../bad", name: "Doug", link: `/org/${ORG}/dm/agent/ag1` }],
      }),
    ).toThrow("bad agents");
    expect(() =>
      checked({
        kind: "islandAgents",
        orgId: ORG,
        agents: [
          {
            agentId: "ag1",
            name: "Doug",
            link: `/org/${ORG}/dm/agent/ag1`,
            appearance: { blob: "x".repeat(1100) },
          },
        ],
      }),
    ).toThrow("bad agents");
  });
});

describe("the right-click menu the page asks for is small, plain and one level deep", () => {
  afterEach(() => resetMenus());
  const item = (id: string) => ({ type: "item", id, label: "Copiar" });

  test("the items are checked: their number, ids, labels and depth", () => {
    expect(check([item("copy"), { type: "separator" }, item("reply")])).toHaveLength(3);
    for (const bad of [
      item("bad id!"),
      item(""),
      { type: "item", id: "a", label: "" },
      { type: "item", id: "a", label: "x".repeat(121) },
      { type: "exec" },
      "x",
      null,
    ]) {
      expect(() => check([bad])).toThrow();
    }
    expect(() => check("items")).toThrow();
    expect(() =>
      check([{ type: "submenu", label: "Reagir", items: [{ type: "submenu", label: "x", items: [item("a")] }] }]),
    ).toThrow("bad submenu");
    expect(check([{ type: "submenu", label: "Reagir", items: [item("a")] }])).toHaveLength(1);
    expect(() => check(Array.from({ length: 61 }, (_, n) => item(`i${n}`)))).toThrow("too many items");
    expect(check(Array.from({ length: 60 }, (_, n) => item(`i${n}`)))).toHaveLength(60);
    expect(validId("a.b_c-1")).toBe(true);
    expect(validId("a:b")).toBe(false);
    expect(validId("x".repeat(65))).toBe(false);
  });

  test("a choice goes back as the token and the id, and nothing the page could run", () => {
    const template = contextTemplate(7, check([item("copy"), { type: "header", label: "H" }, { type: "separator" }]));
    expect(template.map((t) => t.label ?? t.type)).toEqual(["Copiar", "H", "separator"]);
    expect(template[1]?.enabled).toBe(false);
  });

  test("the app menu's labels: at most 100, short keys, short values", () => {
    expect(() => setLabels({ a: "b" })).not.toThrow();
    expect(() => setLabels(Object.fromEntries(Array.from({ length: 101 }, (_, n) => [`k${n}`, "v"])))).toThrow(
      "bad labels",
    );
    expect(() => setLabels({ ["k".repeat(41)]: "v" })).toThrow("bad labels");
    expect(() => setLabels({ k: "v".repeat(121) })).toThrow("bad labels");
    expect(() => setLabels({ k: 3 })).toThrow("bad labels");
    expect(() => setLabels(null)).toThrow("bad labels");
    expect(() => setLabels(["a"])).toThrow("bad labels");
  });
});

describe("the island: an approval is decided only as routine, a reply is a plain message of the person's", () => {
  afterEach(() => resetIsland());
  const ORG = "0b7a1c9e-0000-4000-8000-000000000001";
  const AGENT = "0b7a1c9e-0000-4000-8000-0000000000a1";
  const CH = "0b7a1c9e-0000-4000-8000-0000000000c1";
  const TH = "0b7a1c9e-0000-4000-8000-0000000000d1";

  test("approving carries `only: routine` and refusing doesn't; a bad id is no decision", () => {
    expect(JSON.parse(decideBody(TH, true))).toEqual({ ids: [TH], decision: "approve", only: "routine" });
    expect(JSON.parse(decideBody(TH, false))).toEqual({ ids: [TH], decision: "refuse" });
    expect(() => decideBody("x/../y", true)).toThrow("bad_approval");
    expect(() => decideBody("", false)).toThrow("bad_approval");
  });

  test("a reply is the text, trimmed, with the thread when there is one", () => {
    expect(JSON.parse(replyBody("  ok, manda  ", null))).toEqual({ body: "ok, manda" });
    expect(JSON.parse(replyBody("sim", TH))).toEqual({ body: "sim", threadId: TH });
    expect(() => replyBody("   ", null)).toThrow("bad_reply");
    expect(() => replyBody("sim", "../x")).toThrow("bad_thread");
    expect(() => replyBody("a".repeat(4001), null)).toThrow("bad_reply");
  });

  test("only a conversation of a listed server opens", () => {
    const servers = ["https://app.example"];
    const link = `/org/${ORG}/c/${CH}`;
    expect(islandOpenUrl(servers, "https://app.example", link)?.href).toBe(`https://app.example${link}`);
    expect(islandOpenUrl(servers, "https://evil.example", link)).toBeNull();
    expect(islandOpenUrl(servers, "https://app.example", "/settings")).toBeNull();
    expect(islandOpenUrl(servers, "https://app.example", "/org//evil.example")).toBeNull();
    expect(islandOpenUrl(servers, "https://app.example", `/org/${"x".repeat(500)}`)).toBeNull();
  });

  test("what grew, what an agent said, and each notification once", () => {
    const org = (unread: number) => ({ id: ORG, name: "Acme", logo: null, unread, waiting: 0, pair: false });
    const ws = (unread: number) => ({
      server: "https://app.example",
      signedIn: true,
      orgs: [org(unread)],
      here: false,
      agentsHere: false,
    });
    expect(grew([ws(2)], [ws(5)])).toEqual([["https://app.example", ORG, "Acme", 5]]);
    expect(grew([ws(5)], [ws(5)])).toEqual([]);
    expect(grew([], [ws(5)])).toEqual([]);
    const note = {
      id: "0b7a1c9e-0000-4000-8000-000000000101",
      kind: "agent_reply",
      actors: [{ type: "agent", id: AGENT }],
      source: { channelId: CH },
      latest: { text: "Pronto." },
      readAt: null,
      doneAt: null,
      updatedAt: "2026-11-28T10:00:00Z",
    };
    const found = pick({ items: [note] }, "https://app.example", ORG, "Acme", 3);
    expect(found).toMatchObject({ mode: "message", channelId: CH, link: `/org/${ORG}/c/${CH}`, unread: 3 });
    // A person's message, a read one and another kind are not the island's.
    expect(pick({ items: [{ ...note, actors: [{ type: "user", id: AGENT }] }] }, "s", ORG, "A", 1)).toBeNull();
    expect(pick({ items: [{ ...note, readAt: "2026-11-28T10:01:00Z" }] }, "s", ORG, "A", 1)).toBeNull();
    expect(pick({ items: [{ ...note, kind: "reaction" }] }, "s", ORG, "A", 1)).toBeNull();
    // The page's own notification gets the name it knows, and a bad workspace id gets nothing.
    expect(
      fromPage("https://app.example", "Acme", 1, { orgId: ORG, notification: note, agent: { name: "Dev" } })?.agent
        ?.name,
    ).toBe("Dev");
    expect(fromPage("https://app.example", "Acme", 0, { orgId: "../x", notification: {} })).toBeNull();
    expect(firstTime("n-1")).toBe(true);
    expect(firstTime("n-1")).toBe(false);
  });

  test("a note read or gone is no longer unread, and the island starts empty", () => {
    resetIsland();
    expect(holdsNote()).toBe(false);
    expect(APP_EVENTS).toContain(READ_EVENT);
    expect(READ_EVENT).toBe("notch-message-read");
    const id = "0b7a1c9e-0000-4000-8000-000000000101";
    const note = {
      id,
      kind: "agent_reply",
      actors: [{ type: "agent", id: AGENT }],
      source: { channelId: CH },
      latest: { text: "Pronto." },
      readAt: null,
      doneAt: null,
      updatedAt: "2026-11-28T10:00:00Z",
    };
    expect(stillUnread({ items: [note] }, id)).toBe(true);
    expect(stillUnread({ items: [{ ...note, readAt: "2026-11-28T10:05:00Z" }] }, id)).toBe(false);
    expect(stillUnread({ items: [{ ...note, doneAt: "2026-11-28T10:05:00Z" }] }, id)).toBe(false);
    expect(stillUnread({ items: [] }, id)).toBe(false);
    // An answer that isn't the list says nothing.
    expect(stillUnread({ error: "x" }, id)).toBe(true);
  });

  test("question choices, live working agents across servers, and immediate markRead", () => {
    resetIsland();
    expect(APP_EVENTS).toContain(WORKING_EVENT);
    expect(JSON.parse(answerBody("  Publicar agora  ", true))).toEqual({ choice: "Publicar agora" });
    expect(JSON.parse(answerBody("  Revisar primeiro  ", false))).toEqual({ text: "Revisar primeiro" });
    expect(() => answerBody("   ", false)).toThrow("bad_answer");
    expect(() => answerBody("a".repeat(4001), false)).toThrow("bad_answer");

    const qNote = {
      id: "0b7a1c9e-0000-4000-8000-000000000202",
      kind: "agent_question",
      actors: [{ type: "agent", id: AGENT }],
      source: { questionId: CH, channelId: CH },
      latest: { text: "Qual ambiente?", suggestions: ["Produção", "Produção", "Staging"] },
      readAt: null,
      doneAt: null,
      updatedAt: "2026-12-10T10:00:00Z",
    };
    const picked = pick({ items: [qNote] }, "https://app.example", ORG, "Acme", 1);
    expect(picked?.question).toEqual({ id: CH, suggestions: ["Produção", "Staging"] });

    const parsed = workingFromPage("https://cloud.example", {
      orgId: ORG,
      agents: [
        {
          runId: "r1",
          agentId: "ag1",
          name: "Ada",
          task: "Deploy",
          link: `/org/${ORG}/c/${CH}`,
          appearance: { color: "green" },
        },
        { runId: "r2", agentId: "ag1", name: "Ada dup", task: "Dup", link: `/org/${ORG}/c/${CH}` },
      ],
    });
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.agent).toEqual({ id: "ag1", name: "Ada", look: { color: "green" } });

    setWorkingFromPage("https://cloud.example", parsed);
    expect(currentWorking()).toHaveLength(1);
    markRead(qNote.id);
    expect(holdsNote()).toBe(false);
  });
});

describe("the app's own pages are served from the packed app, inside it", () => {
  const root = "/app/out/renderer";
  const asset = (path: string) => assetPath(root, `talos-desktop://app${path}`);

  test("a path stays under the folder: `..`, encoded or not, and a backslash or NUL name nothing", () => {
    expect(asset("/index.html")).toBe(`${root}/index.html`);
    expect(asset("/")).toBe(`${root}/index.html`);
    expect(asset("/assets/main-abc.js")).toBe(`${root}/assets/main-abc.js`);
    // The browser's own rules read `%2e%2e` as `..` and fold it into the folder; an encoded slash is kept and decoded here.
    expect(asset("/%2e%2e/package.json")).toBe(`${root}/package.json`);
    expect(asset("/..%2f..%2fetc/passwd")).toBeNull();
    expect(asset("/%252e%252e/x")).toBe(`${root}/%2e%2e/x`);
    expect(asset("/assets/..%2f..%2f..%2fpackage.json")).toBeNull();
    expect(asset("/a%5c..%5cb")).toBeNull();
    expect(asset("/a%00.js")).toBeNull();
    expect(asset("/%zz")).toBeNull();
    // The browser's own path rules fold a plain `..` into the folder.
    expect(asset("/../../etc/passwd")).toBe(`${root}/etc/passwd`);
    // The host is `app` and the scheme ours.
    expect(assetPath(root, "talos-desktop://evil/index.html")).toBeNull();
    expect(assetPath(root, "talos-desktop://app.evil/index.html")).toBeNull();
    expect(assetPath(root, "https://app/index.html")).toBeNull();
    expect(assetPath(root, "file:///etc/passwd")).toBeNull();
    expect(assetPath(root, "not a url")).toBeNull();
  });

  test("every answer says it can't be cached, can't be sniffed, and carries the page's strict CSP; only GET and HEAD", async () => {
    const read = async (file: string) =>
      Buffer.from(file.endsWith("index.html") ? '<html lang="en"><body>x' : "console.log(1)");
    const html = await answer({ url: "talos-desktop://app/index.html" }, { root, read, theme: () => "dark" });
    expect(html.status).toBe(200);
    expect(html.headers.get("cache-control")).toBe("no-store");
    expect(html.headers.get("x-content-type-options")).toBe("nosniff");
    expect(html.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(html.headers.get("content-security-policy")).toBe(LOCAL_CSP);
    expect(await html.text()).toBe('<html data-theme="dark" lang="en"><body>x');
    const js = await answer({ url: "talos-desktop://app/assets/a.js" }, { root, read });
    expect(js.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await js.text()).toBe("console.log(1)");
    expect((await answer({ url: "talos-desktop://app/x.bin" }, { root, read })).headers.get("content-type")).toBe(
      "application/octet-stream",
    );
    expect((await answer({ url: "talos-desktop://app/..%2f..%2fx" }, { root, read })).status).toBe(403);
    expect((await answer({ url: "talos-desktop://evil/index.html" }, { root, read })).status).toBe(403);
    expect((await answer({ url: "talos-desktop://app/index.html", method: "POST" }, { root, read })).status).toBe(405);
    expect((await answer({ url: "talos-desktop://app/index.html", method: "HEAD" }, { root, read })).status).toBe(200);
    expect(
      (
        await answer(
          { url: "talos-desktop://app/missing.js" },
          { root, read: async () => Promise.reject(new Error("ENOENT")) },
        )
      ).status,
    ).toBe(404);
    // The strict CSP is the app's own pages' only: scripts of ours, nothing embedded, no forms, no base.
    for (const part of [
      "default-src 'self'",
      "script-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-src 'none'",
      "form-action 'none'",
    ]) {
      expect(LOCAL_CSP).toContain(part);
    }
    expect(LOCAL_CSP).not.toMatch(/unsafe-eval|script-src[^;]*unsafe-inline/);
    expect(DEV_CSP).toContain("ws://");
  });

  test("the CSP is set on these answers and on the development server's alone: the remote main window is never touched", () => {
    const src = require("node:fs").readFileSync(
      require("node:path").join(import.meta.dir, "../electron/main/protocol.ts"),
      "utf8",
    ) as string;
    // The only header hook filters by the development server's own address.
    // biome-ignore lint/suspicious/noTemplateCurlyInString: source text, written as it is
    expect(src).toContain("onHeadersReceived({ urls: [`${dev}/*`] }");
    expect(src.match(/onHeadersReceived/g)).toHaveLength(1);
    expect(src).not.toMatch(/onHeadersReceived\(\s*(?:\(|\{ urls: \[\s*["'`]\*)/);
  });
});

describe("the app icon the site sends is checked before it is kept", () => {
  test("a PNG of a bounded size, as strict base64; an agent is who it is and nothing else", () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
    expect(picture(png.toString("base64"))?.equals(png)).toBe(true);
    expect(picture(Buffer.from("GIF89a....").toString("base64"))).toBeNull();
    expect(picture("not base64!")).toBeNull();
    expect(picture("iVBORw0KGgo=\n")).toBeNull();
    expect(picture(3)).toBeNull();
    expect(picture(Buffer.concat([png, Buffer.alloc(1 << 20)]).toString("base64"))).toBeNull();
    expect(
      about({
        orgId: "o-1",
        id: "a_2",
        name: " Dev ",
        secret: "x",
        look: { color: "violet", eyes: "wide", accessory: "headphones", other: "y" },
      }),
    ).toEqual({
      orgId: "o-1",
      id: "a_2",
      name: "Dev",
      look: { color: "violet", eyes: "wide", accessory: "headphones" },
    });
    expect(about({ orgId: "o", id: "a", name: "A", look: { color: "#a1b2c3", eyes: "<b>" } })?.look).toEqual({
      color: "#a1b2c3",
    });
    for (const bad of [
      { orgId: "../o", id: "a", name: "A", look: {} },
      { orgId: "o", id: "a", name: " ", look: {} },
      { orgId: "o", id: "a", name: "A".repeat(81), look: {} },
      { orgId: "o", id: "a", name: "A" },
      null,
      "x",
    ]) {
      expect(about(bad)).toBeNull();
    }
  });
});

describe("where windows open", () => {
  test("a kept place that no screen shows enough of is dropped (centered), and a size is never bigger than the biggest screen", () => {
    const screens = [
      { x: 0, y: 0, width: 1440, height: 900 },
      { x: 1440, y: 0, width: 1920, height: 1080 },
    ];
    const kept = { x: 100, y: 80, width: 1240, height: 800, maximized: false, zoom: null };
    expect(placeOn(kept, screens, { width: 1240, height: 800 })).toEqual({ x: 100, y: 80, width: 1240, height: 800 });
    // A second screen that is gone: its place is no one's.
    expect(
      placeOn({ ...kept, x: 2400 }, [screens[0] as (typeof screens)[number]], { width: 1240, height: 800 }),
    ).toEqual({
      width: 1240,
      height: 800,
    });
    // A place with only a sliver on a screen can't be grabbed.
    expect(placeOn({ ...kept, x: 1430, y: 2000 }, screens, { width: 1240, height: 800 }).x).toBeUndefined();
    expect(placeOn({ ...kept, width: 5000, height: 4000 }, screens, { width: 1240, height: 800 })).toMatchObject({
      width: 1920,
      height: 1080,
    });
    expect(
      placeOn({ x: null, y: null, width: null, height: null, maximized: false, zoom: null }, screens, {
        width: 1240,
        height: 800,
      }),
    ).toEqual({
      width: 1240,
      height: 800,
    });
  });

  test("the popover opens under its tray icon, above one in the lower half, or by the pointer, always inside the screen", () => {
    const area = { x: 0, y: 25, width: 1440, height: 875 };
    const size = { width: 380, height: 520 };
    // A Mac's menu bar: right under the icon.
    expect(popoverSpot({ x: 1200, y: 0, width: 24, height: 24 }, size, area, null)).toEqual({ x: 1022, y: 25 });
    // Windows' taskbar, at the bottom: above it.
    expect(popoverSpot({ x: 1300, y: 860, width: 24, height: 40 }, size, area, null)).toEqual({ x: 1056, y: 340 });
    // Near the edge: kept inside.
    expect(popoverSpot({ x: 1430, y: 0, width: 10, height: 24 }, size, area, null).x).toBe(1056);
    // Linux: no icon place, the pointer's.
    expect(popoverSpot(null, size, area, { x: 700, y: 10 })).toEqual({ x: 510, y: 25 });
    expect(popoverSpot({ x: 0, y: 0, width: 0, height: 0 }, size, area, null)).toEqual({ x: 1052, y: 33 });
  });
});
