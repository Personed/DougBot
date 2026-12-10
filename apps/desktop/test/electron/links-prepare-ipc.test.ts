import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isAboutUrl,
  isAppDownload,
  isHelpPage,
  isSignInUrl,
  isSourceArchive,
  openExternal,
} from "../../electron/main/commands";
import * as d from "../../electron/main/deep-link";
import { type AppHooks, hooks, registerHooks, resetHooks } from "../../electron/main/hooks";
import { answerFor, capabilityAllows, dispatch, register, registeredCommands, respond } from "../../electron/main/ipc";
import * as mac from "../../electron/main/mac-native";
import { markNotice, takeNoticeClick } from "../../electron/main/notify";
import { configurePaths } from "../../electron/main/paths";
import * as p from "../../electron/main/prepare";
import { progressStep } from "../../electron/main/updater";
import { emit, emitTo, labelOf, pageOf, registerPage, unregisterPage } from "../../electron/main/windows";
import {
  APP_EVENTS,
  APP_WINDOWS,
  COVER_COMMANDS,
  MAIN_COMMANDS,
  WINDOW_COMMANDS,
} from "../../electron/shared/commands";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dougbot-misc-"));
});
afterEach(() => {
  configurePaths(null);
  resetHooks();
  rmSync(root, { recursive: true, force: true });
});

describe("links the app opens from", () => {
  const u = (s: string) => new URL(s);

  test("only our links", () => {
    expect(d.accept(u("agenteschat://connect?server=https%3A%2F%2Fagentes.tail1234.ts.net"))).toBe(true);
    expect(d.accept(u("dougbot://connect?server=x"))).toBe(true);
    expect(d.accept(u("https://app.agentes.chat/connect"))).toBe(false);
    expect(d.accept(u(`agenteschat://connect?server=x&pad=${"a".repeat(2048)}`))).toBe(false);
    expect(d.inArgs(["/usr/bin/agentes", "agenteschat://connect?server=x"])).toBe(true);
    expect(d.inArgs(["/usr/bin/agentes", "dougbot://pair?server=x"])).toBe(true);
    expect(d.inArgs(["/usr/bin/agentes", "--autostart"])).toBe(false);
    expect(d.urlsIn(["x", "dougbot://open", "--y"])).toEqual(["dougbot://open"]);
    expect(d.isOpenApp(u("dougbot://open"))).toBe(true);
    expect(d.isOpenApp(u("dougbot://open/x"))).toBe(false);
    expect(d.isOpenApp(u("dougbot://pair?server=x"))).toBe(false);
  });

  test("pair links", () => {
    const pair = (s: string) => d.pairLink(u(s));
    const ok = { server: "https://app.agentes.chat", code: "ABCDEFGH" };
    expect(pair("agenteschat://pair?server=https%3A%2F%2Fapp.agentes.chat&link=ABCD-EFGH")).toEqual(ok);
    expect(pair("dougbot://pair?server=https%3A%2F%2Fapp.agentes.chat&link=ABCD-EFGH")).toEqual(ok);
    expect(pair("agenteschat://pair/?link=abcdefgh&server=https://app.agentes.chat/&utm=x")).toEqual(ok);
    expect(pair("agenteschat://pair?server=http%3A%2F%2F127.0.0.1%3A4310&link=ABCD-EFGH")?.server).toBe(
      "http://127.0.0.1:4310",
    );
    for (const bad of [
      "agenteschat://pair?server=http%3A%2F%2Fagentes.example.com&link=ABCD-EFGH",
      "agenteschat://pair?server=https%3A%2F%2Fu%3Ap%40agentes.example.com&link=ABCD-EFGH",
      "agenteschat://pair?server=agentes.example.com&link=ABCD-EFGH",
      "agenteschat://pair?server=https%3A%2F%2Fapp.agentes.chat&link=ABCD-EFG",
      "agenteschat://pair?server=https%3A%2F%2Fapp.agentes.chat&link=ABCD-EFGHJ",
      "agenteschat://pair?server=https%3A%2F%2Fapp.agentes.chat&link=ABC-DEFGH",
      "agenteschat://pair?server=https%3A%2F%2Fapp.agentes.chat&link=ABCD-EFG1",
      "agenteschat://pair?server=https%3A%2F%2Fapp.agentes.chat&link=ABCD-ÉFGH",
      "agenteschat://pair?server=https%3A%2F%2Fapp.agentes.chat",
      "agenteschat://pair?link=ABCD-EFGH",
      "agenteschat://pair/x?server=https%3A%2F%2Fapp.agentes.chat&link=ABCD-EFGH",
      "agenteschat://connect?server=https%3A%2F%2Fapp.agentes.chat&link=ABCD-EFGH",
    ]) {
      expect({ bad, pair: pair(bad) }).toEqual({ bad, pair: null });
    }
    // The window gets only the two fields, as the server stores the code.
    expect(d.pairUrl(ok)).toBe("dougbot://pair?server=https%3A%2F%2Fapp.agentes.chat&link=ABCDEFGH");
  });

  test("the live link's answer", () => {
    const live =
      '{ "org": { "name": " Acme " }, "by": { "name": "Sam Rivera" }, "kind": "computer", "expiresAt": "2026-11-09T12:10:00.000Z" }';
    expect(d.readLinkInfo(200, live)).toEqual({
      org: "Acme",
      by: "Sam Rivera",
      kind: "computer",
      expiresAt: "2026-11-09T12:10:00.000Z",
      computer: null,
    });
    expect(() => d.readLinkInfo(404, '{ "error": "link_expired" }')).toThrow();
    for (const [status, body, why] of [
      [404, "{}", "link_expired"],
      [429, "", "unreachable"],
      [200, "<html>", "unreachable"],
      [200, live.replace("computer", "phone"), "unreachable"],
      [200, live.replace("Sam Rivera", ""), "unreachable"],
    ] as const) {
      let thrown: unknown;
      try {
        d.readLinkInfo(status, body);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBe(why);
    }
  });

  test("a connector's sign-in goes to the site open now", () => {
    const site = u("https://app.agentes.chat");
    const back = u("agenteschat://desktop/connectors/oauth?org=o1&state=s1&code=c%202&other=x");
    expect(d.connectorPage(back, site)?.toString()).toBe(
      "https://app.agentes.chat/desktop/connector?org=o1&state=s1&code=c+2",
    );
    expect(
      d.connectorPage(u("agenteschat://desktop/connectors/oauth?org=o1&error=access_denied"), site)?.toString(),
    ).toBe("https://app.agentes.chat/desktop/connector?org=o1&error=access_denied");
    expect(d.connectorPage(back, u("http://127.0.0.1:4310/"))?.toString()).toStartWith(
      "http://127.0.0.1:4310/desktop/connector?",
    );
    expect(d.connectorPage(u("agenteschat://connectors/oauth?state=s&code=c"), site)).toBeNull();
    expect(d.connectorPage(u("agenteschat://connect?server=x"), site)).toBeNull();
  });

  test("a link that arrives is held for the welcome window, and a connector's goes to the main window", async () => {
    const shown: string[] = [];
    const presented: string[] = [];
    registerHooks({
      mainPageUrl: () => "https://dougbot.app/org/o-1",
      showUrl: (url) => void shown.push(url),
      present: (name) => void presented.push(name),
    });
    await d.receive(["https://example.com/x"]);
    expect(d.takeLink()).toBeNull();
    await d.receive(["dougbot://desktop/connectors/oauth?org=o1&state=s&code=c"]);
    expect(shown).toEqual(["https://dougbot.app/desktop/connector?org=o1&state=s&code=c"]);
    expect(presented).toEqual([]);
    await d.receive(["dougbot://connect?server=https%3A%2F%2Fx.example.com"]);
    expect(d.takeLink()).toBe("dougbot://connect?server=https%3A%2F%2Fx.example.com");
    expect(d.takeLink()).toBeNull();
    expect(presented).toEqual(["welcome"]);
    // A pair link for a server on this computer is left out.
    await d.receive(["dougbot://pair?server=http%3A%2F%2F127.0.0.1%3A4310&link=ABCD-EFGH"]);
    expect(d.takeLink()).toBeNull();
    await d.receive(["dougbot://pair?server=https%3A%2F%2Fapp.agentes.chat&link=ABCD-EFGH"]);
    expect(d.takeLink()).toBe("dougbot://pair?server=https%3A%2F%2Fapp.agentes.chat&link=ABCDEFGH");
  });
});

describe("what opens in the browser", () => {
  test("the providers' sign-in, the app's own downloads and the help pages", () => {
    expect(isSignInUrl("https://claude.ai/oauth/authorize?client_id=x")).toBe(true);
    expect(isSignInUrl("https://claude.ai.evil.com/oauth/authorize?")).toBe(false);
    expect(isAppDownload("https://dougbot.app/api/desktop/download/0.6.0/DougBot_0.6.0_universal.dmg")).toBe(true);
    expect(isAppDownload("https://dougbot.app.evil.com/api/desktop/download/x")).toBe(false);
    expect(isAppDownload("https://app.agentes.chat/api/desktop/download/0.6.0/agentes_0.6.0_universal.dmg")).toBe(
      false,
    );
    expect(isHelpPage("https://dougbot.app/docs/run-on-your-computer#who")).toBe(true);
    expect(isHelpPage("https://dougbot.app.evil.com/docs/x")).toBe(false);
    expect(isHelpPage("https://agentes.chat/docs/run-on-your-computer#who")).toBe(true);
    expect(isHelpPage("https://agentes.chat/pt/docs/computers#folders")).toBe(true);
    for (const bad of [
      "https://agentes.chat.evil.com/docs/x",
      "https://agentes.chat@evil.com/docs/x",
      "https://agentes.chat/docsx",
      "https://agentes.chat/pricing",
      "https://agentes.chat/a/b/docs/x",
    ]) {
      expect(isHelpPage(bad)).toBe(false);
    }
    expect(isSourceArchive("https://dougbot.app/source/dougbot-source-abcdef1.tar.gz", [])).toBe(true);
    expect(
      isSourceArchive("https://srv.example.com/source/dougbot-source-abcdef1.tar.gz", ["https://srv.example.com"]),
    ).toBe(true);
    for (const bad of [
      "https://dougbot.app.evil.com/source/dougbot-source-abcdef1.tar.gz",
      "https://unknown.example.com/source/dougbot-source-abcdef1.tar.gz",
      "https://dougbot.app/docs/source",
      "ftp://dougbot.app/source/dougbot-source-abcdef1.tar.gz",
      "not a url",
    ]) {
      expect(isSourceArchive(bad, ["https://srv.example.com"])).toBe(false);
    }
    expect(isAboutUrl("https://www.gnu.org/licenses/agpl-3.0.html")).toBe(true);
    expect(isAboutUrl("https://agentes.chat")).toBe(true);
    expect(isAboutUrl("https://github.com/DougBotAPP/dougbot")).toBe(true);
    expect(isAboutUrl("https://github.com/DougBotAPP/dougbot/issues")).toBe(false);
  });

  test("anything else goes to the main window, and what is no link opens nothing", async () => {
    const shown: string[] = [];
    registerHooks({ showUrl: (url) => void shown.push(url) });
    await openExternal("https://chat.example.com/org/o-1");
    expect(shown).toEqual(["https://chat.example.com/org/o-1"]);
    await expect(openExternal("not a url")).rejects.toBe("not a link the app opens");
    await expect(openExternal(`https://x.example.com/${"a".repeat(5000)}`)).rejects.toBe("not a link the app opens");
    await expect(openExternal("nothing")).rejects.toBe("not a URL");
  });
});

describe("Prepare this Mac", () => {
  test("a setup left minutes ago comes back in its window, and an old or odd one doesn't", () => {
    const at = 1_000_000;
    const prepare = { step: "prepare", org: "Acme", at, page: "https://app.agentes.chat/org/o1" };
    expect(p.resumeOf(prepare, at + 60)).toEqual({ window: "welcome", page: "https://app.agentes.chat/org/o1" });
    expect(p.resumeOf({ step: "prefs", at }, at)).toEqual({ window: "prefs", page: null });
    expect(p.resumeOf({ step: "permission", permission: "screen", at }, at + 5)).toEqual({
      window: "welcome",
      page: null,
    });
    expect(p.resumeOf(prepare, at + p.RESUME_WITHIN_SECS + 1)).toBeNull();
    expect(p.resumeOf(prepare, at - 1)).toBeNull();
    expect(p.resumeOf({ step: "other", at }, at)).toBeNull();
    expect(p.resumeOf({ step: "prepare" }, at)).toBeNull();
  });

  test("a kept setup is read once resumed, forgotten when it isn't, and never kept too large", () => {
    configurePaths({ home: root, platform: "linux", env: { XDG_DATA_HOME: root }, resources: null });
    registerHooks({ mainPageUrl: () => null });
    p.setupStateSet({ step: "prepare", org: "Acme" });
    expect(p.setupStateGet()).toMatchObject({ step: "prepare", org: "Acme", resumed: false });
    // A start at login keeps it in the background and forgets it.
    expect(p.resume(true)).toBeNull();
    expect(p.setupStateGet()).toBeNull();
    p.setupStateSet({ step: "prefs" });
    expect(p.resume(false)).toEqual({ window: "prefs", page: null });
    expect(p.setupStateGet()).toMatchObject({ step: "prefs", resumed: true });
    p.closed("welcome");
    expect(p.setupStateGet()).not.toBeNull();
    p.closed("prefs");
    expect(p.setupStateGet()).toBeNull();
    expect(() => p.setupStateSet({ step: "prepare", pad: "a".repeat(5000) })).toThrow("setup too large");
    expect(() => p.setupStateSet(["not", "a", "setup"])).toThrow("not a setup");
    p.setupStateSet(null);
    expect(p.setupStateGet()).toBeNull();
  });

  test("full disk access reads from the first probe that is there", () => {
    const there = join(root, "there");
    writeFileSync(there, "x");
    const missing = join(root, "missing");
    expect(p.opensFirst([missing, there])).toBe(true);
    expect(p.opensFirst([missing])).toBe(false);
    if (process.platform !== "win32" && process.getuid?.() !== 0) {
      chmodSync(there, 0o000);
      // A refusal is the answer, not a reason to look on.
      expect(p.opensFirst([there, root])).toBe(false);
      expect(p.opensFirst([missing, there])).toBe(false);
      chmodSync(there, 0o600);
    }
  });

  test("only the known privacy panes open", () => {
    const base = "x-apple.systempreferences:com.apple.preference.security?";
    expect(p.paneUrl("screen")).toBe(`${base}Privacy_ScreenCapture`);
    expect(p.paneUrl("disk")).toBe(`${base}Privacy_AllFiles`);
    expect(p.paneUrl("network")).toBe(`${base}Privacy_LocalNetwork`);
    expect(p.paneUrl("microphone")).toBe(`${base}Privacy_Microphone`);
    expect(p.paneUrl("accessibility")).toBe(`${base}Privacy_Accessibility`);
    expect(p.paneUrl("automation")).toBe(`${base}Privacy_Automation`);
    expect(p.paneUrl("app_management")).toBe(`${base}Privacy_AppManagement`);
    expect(p.paneUrl("camera")).toBe(`${base}Privacy_Camera`);
    expect(p.paneUrl("files")).toBeNull();
    expect(p.paneUrl("constructor")).toBeNull();
    expect(p.paneUrl("x-apple.systempreferences:com.apple.Accounts")).toBeNull();
  });

  test("Screen Recording asks macOS once per run after forgetting the old entry, then opens Settings", async () => {
    const calls: string[] = [];
    const asked = { current: false };
    let on = false;
    const ask = () =>
      p.screenAsk({
        allowed: () => on,
        asked,
        reset: () => {
          calls.push("reset");
        },
        prompt: () => {
          calls.push("prompt");
          return false;
        },
        pane: () => {
          calls.push("pane");
        },
      });
    expect(await ask()).toBe(false);
    expect(await ask()).toBe(false);
    expect(await ask()).toBe(false);
    expect(calls).toEqual(["reset", "prompt", "pane", "pane"]);
    on = true;
    expect(await ask()).toBe(true);
    expect(calls).toHaveLength(4);
  });

  test("off a Mac there is nothing to ask and every answer is yes", async () => {
    configurePaths({ home: root, platform: "linux", env: {}, resources: null });
    expect(p.screenAccess() && (await p.screenRequest()) && p.accessibilityAccess() && p.diskAccess()).toBe(true);
    expect(p.systemVersion()).toBeNull();
    await p.askLocalNetwork();
    expect(mac.findNotch()).toBeNull();
    expect(() => mac.haptic()).not.toThrow();
  });
});

describe("the door the pages knock on", () => {
  const page = (id: number) => ({
    id,
    isDestroyed: () => false,
    send: (...args: unknown[]) => void sent.push([id, ...args]),
  });
  let sent: unknown[][] = [];
  beforeEach(() => {
    sent = [];
  });

  test("a call is checked against the window's table and the command's own check", async () => {
    register("probe_any", (args, { label }) => ({ got: args.value, from: label }));
    register("probe_welcome", () => "ok", ["welcome"]);
    // Neither is in a table yet: no window may call them.
    await expect(dispatch("probe_any", {}, "popover")).rejects.toBe("probe_any not allowed for popover");
    const tables = WINDOW_COMMANDS as Record<string, readonly string[]>;
    tables.popover = [...WINDOW_COMMANDS.popover, "probe_any", "probe_welcome"];
    tables.welcome = [...WINDOW_COMMANDS.welcome, "probe_welcome"];
    try {
      expect(await dispatch("probe_any", { value: 7 }, "popover")).toEqual({ got: 7, from: "popover" });
      await expect(dispatch("probe_welcome", {}, "popover")).rejects.toBe("only the app's own windows ask this");
      expect(await dispatch("probe_welcome", {}, "welcome")).toBe("ok");
      // Not a window the app made, an unknown command, the main window (it has channels of its own).
      await expect(dispatch("probe_any", {}, null)).rejects.toBe("unknown window");
      await expect(dispatch("no_such_command", {}, "popover")).rejects.toBe("unknown command: no_such_command");
      await expect(dispatch("probe_any", {}, "main")).rejects.toContain("not allowed");
      // Arguments that aren't an object are an empty one.
      expect(await dispatch("probe_any", "x", "popover")).toEqual({ got: undefined, from: "popover" });
      // The answer a preload takes apart.
      expect(await answerFor("probe_any", { value: 1 }, "popover")).toEqual({
        ok: true,
        value: { got: 1, from: "popover" },
      });
      expect(await answerFor("probe_welcome", {}, "popover")).toEqual({
        ok: false,
        error: "only the app's own windows ask this",
      });
    } finally {
      tables.popover = WINDOW_COMMANDS.popover.filter((c) => !c.startsWith("probe_"));
      tables.welcome = WINDOW_COMMANDS.welcome.filter((c) => !c.startsWith("probe_"));
    }
    expect(registeredCommands()).toContain("probe_any");
  });

  test("a rejection is the plain string, whatever was thrown", async () => {
    expect(await respond(() => Promise.reject("cancelled"))).toEqual({ ok: false, error: "cancelled" });
    expect(await respond(() => Promise.reject(new Error("boom")))).toEqual({ ok: false, error: "boom" });
    expect(await respond(() => undefined)).toEqual({ ok: true, value: null });
  });

  test("the cover and the main window's tables", () => {
    expect(COVER_COMMANDS).toHaveLength(14);
    expect(Object.keys(MAIN_COMMANDS)).toHaveLength(6);
    expect(capabilityAllows("main-cover", "cover_retry")).toBe(true);
    expect(capabilityAllows("main-cover", "cover_check_page")).toBe(true);
    expect(capabilityAllows("main-cover", "runners_list")).toBe(false);
    expect(capabilityAllows("main", "this_mac")).toBe(false);
    for (const label of APP_WINDOWS) {
      // Nothing the cover or the site's own calls are in an app window's table.
      expect(WINDOW_COMMANDS[label].filter((c) => c.startsWith("cover_") || c in MAIN_COMMANDS)).toEqual([]);
    }
  });

  test("events go to the app's windows, never to the main window or its cover", () => {
    registerPage("popover", page(1));
    registerPage("welcome", page(2));
    registerPage("main", page(3));
    registerPage("main-cover", page(4));
    try {
      expect(labelOf({ id: 2 })).toBe("welcome");
      expect(labelOf({ id: 2_000_000_099 })).toBeNull();
      emit("runner://state", { homeId: "a" });
      expect(sent.map(([id]) => id)).toEqual([1, 2]);
      sent = [];
      emitTo("welcome", "link://pending");
      emitTo("prefs", "link://pending");
      expect(sent).toEqual([[2, "app:event", { event: "link://pending", payload: null }]]);
    } finally {
      for (const label of ["popover", "welcome", "main", "main-cover"] as const) unregisterPage(label);
    }
    expect(pageOf("popover")).toBeNull();
    expect(APP_EVENTS).toContain("workspaces://changed");
  });

  test("a notice's click brings the popover forward only within thirty seconds, once", () => {
    markNotice(1_000);
    expect(takeNoticeClick(20_000)).toBe(true);
    expect(takeNoticeClick(21_000)).toBe(false);
    markNotice(1_000);
    expect(takeNoticeClick(40_000)).toBe(false);
    expect(takeNoticeClick()).toBe(false);
  });

  test("hooks do nothing until the window layer registers them, and only the ones it names change", () => {
    const calls: string[] = [];
    expect(hooks.mainPageUrl()).toBeNull();
    expect(hooks.welcomeHidden()).toBe(false);
    registerHooks({
      mainPageUrl: () => "https://x.example.com",
      refreshTray: () => void calls.push("tray"),
    } satisfies Partial<AppHooks>);
    expect(hooks.mainPageUrl()).toBe("https://x.example.com");
    hooks.refreshTray();
    expect(calls).toEqual(["tray"]);
    expect(hooks.welcomeHidden()).toBe(false);
  });
});

describe("the update's progress", () => {
  test("said once per percent, or per megabyte without a size", () => {
    expect(progressStep(0, 1000)).toBe(0);
    expect(progressStep(5, 1000)).toBe(0);
    expect(progressStep(10, 1000)).toBe(1);
    expect(progressStep(1000, 1000)).toBe(100);
    expect(progressStep(3 * 1_048_576 + 5, null)).toBe(3);
  });
});

describe("links that arrive while the app starts", () => {
  test("held until the windows exist, then the newest is handled once; afterwards at once", async () => {
    d.resetReady();
    const presented: string[] = [];
    registerHooks({
      present: (name) => {
        presented.push(`${name}:${d.takeLink()}`);
      },
    });
    const a = "dougbot://connect?server=https%3A%2F%2Fa.example";
    const b = "dougbot://connect?server=https%3A%2F%2Fb.example";
    await d.receiveWhenReady([a]);
    expect(presented).toEqual([]);
    await d.markReady([b]);
    expect(presented).toEqual([`welcome:${b}`]);
    await d.receiveWhenReady([a]);
    expect(presented).toEqual([`welcome:${b}`, `welcome:${a}`]);
    d.resetReady();
  });
});
