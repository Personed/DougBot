import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resetHooks } from "../../electron/main/hooks";
import {
  agentesAppConfigDir,
  appConfigDir,
  appDataDir,
  appLogDir,
  binDir,
  configurePaths,
  hostOrgsRoots,
  orgsRoot,
  resourcesDir,
  serverFolder,
  sharedOrgsRoot,
  sitePlatform,
} from "../../electron/main/paths";
import * as servers from "../../electron/main/servers";
import type { ServerFile } from "../../electron/shared/types";

let home = "";
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "talos-paths-"));
});
afterEach(() => {
  configurePaths(null);
  resetHooks();
  rmSync(home, { recursive: true, force: true });
});

describe("where the app keeps things, as it always has", () => {
  test("a Mac: one folder named after the identifier for settings and data, the system's log folder", () => {
    configurePaths({ home: "/Users/ana", platform: "darwin", env: {}, resources: null });
    expect(appConfigDir()).toBe("/Users/ana/Library/Application Support/app.talos.desktop");
    expect(appDataDir()).toBe(appConfigDir());
    expect(appLogDir()).toBe("/Users/ana/Library/Logs/app.talos.desktop");
    expect(serverFolder()).toBe("/Users/ana/.agentes");
    // The runners' homes are DougBot's own: the agentes.chat app reads `~/.agentes-runner/orgs` (issue #527).
    expect(orgsRoot()).toBe("/Users/ana/.dougbot-runner/orgs");
    expect(sharedOrgsRoot()).toBe("/Users/ana/.agentes-runner/orgs");
    expect(agentesAppConfigDir()).toBe("/Users/ana/Library/Application Support/chat.agentes.desktop");
    expect(hostOrgsRoots()).toEqual(["/Users/ana/.agentes-runner/host/orgs", "/Users/ana/.dougbot-runner/host/orgs"]);
    expect(sitePlatform()).toBe("mac");
  });

  test("Windows: Roaming for both, Local for the logs", () => {
    configurePaths({
      home: "C:\\Users\\ana",
      platform: "win32",
      env: { APPDATA: "C:\\Users\\ana\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\ana\\AppData\\Local" },
      resources: null,
    });
    expect(appConfigDir()).toContain("app.talos.desktop");
    expect(appConfigDir()).toStartWith("C:\\Users\\ana\\AppData\\Roaming");
    expect(appDataDir()).toBe(appConfigDir());
    expect(appLogDir()).toContain("Local");
    expect(sitePlatform()).toBe("windows");
  });

  test("Linux: the XDG config and data folders, apart", () => {
    configurePaths({ home: "/home/ana", platform: "linux", env: {}, resources: null });
    expect(appConfigDir()).toBe("/home/ana/.config/app.talos.desktop");
    expect(appDataDir()).toBe("/home/ana/.local/share/app.talos.desktop");
    expect(appLogDir()).toBe("/home/ana/.local/share/app.talos.desktop/logs");
    configurePaths({
      home: "/home/ana",
      platform: "linux",
      env: { XDG_CONFIG_HOME: "/c", XDG_DATA_HOME: "/d" },
      resources: null,
    });
    expect(appConfigDir()).toBe("/c/app.talos.desktop");
    expect(appDataDir()).toBe("/d/app.talos.desktop");
    expect(sitePlatform()).toBe("linux");
  });

  test("packaged, the programs and the server's files are among the resources; from the source, in resources/", () => {
    configurePaths({
      home: "/h",
      platform: "darwin",
      env: {},
      resources: "/Applications/TALOS.app/Contents/Resources",
    });
    expect(resourcesDir()).toBe("/Applications/TALOS.app/Contents/Resources");
    expect(binDir()).toBe("/Applications/TALOS.app/Contents/Resources/bin");
    configurePaths({ home: "/h", platform: "darwin", env: {}, resources: null, appRoot: "/src/apps/desktop" });
    expect(binDir()).toBe("/src/apps/desktop/resources/binaries");
    expect(resourcesDir()).toBe("/src/apps/desktop/resources");
  });
});

describe("the addresses the app may open", () => {
  test("https, or plain http only on this computer's own loopback", () => {
    const origin = servers.originOf;
    expect(origin("https://agentes.tail1234.ts.net/login?x=1")).toBe("https://agentes.tail1234.ts.net");
    expect(origin("https://chat.example.com:8443")).toBe("https://chat.example.com:8443");
    expect(origin("http://127.0.0.1:4310")).toBe("http://127.0.0.1:4310");
    expect(origin("http://localhost:3000/")).toBe("http://localhost:3000");
    expect(origin("http://[::1]:4310")).toBe("http://[::1]:4310");
    expect(origin("http://127.0.0.2:4310")).toBe("http://127.0.0.2:4310");
    for (const bad of [
      "http://127.evil.example:4310",
      "http://127.0.0.1.evil.example",
      "http://[::2]:4310",
      "http://192.168.1.20:3000",
      "http://chat.example.com",
      "https://ana:secret@chat.example.com",
      "ftp://files.example.com",
      "agenteschat://connect?server=x",
      "https://app.agentes.chat/ x",
      "",
    ]) {
      expect(origin(bad)).toBeNull();
    }
    expect(servers.isLoopback("http://127.0.0.1:4310")).toBe(true);
    expect(servers.isLoopback(servers.CLOUD_SERVER)).toBe(false);
  });

  test("the pages that may follow a server", () => {
    const token = "Ab0-_".repeat(8);
    for (const ok of [
      "/login",
      "/signup",
      "/onboarding",
      "/login?add=1",
      "/?as=u_1-a",
      `/desktop/handover#token=${token}`,
      `/owner#claim=${token}`,
    ]) {
      expect(servers.pagePathAllowed(ok)).toBe(true);
    }
    for (const bad of [
      "/?as=",
      "/?as=u1&next=//evil.example",
      "/desktop/handover#token=short",
      `/owner#claim=${token}&x=<script>`,
      "/org/x",
      "//evil.example/login",
      "",
    ]) {
      expect(servers.pagePathAllowed(bad)).toBe(false);
    }
  });

  test("agents work on this computer for any server elsewhere, never for one on it", () => {
    expect(servers.agentsHere(servers.CLOUD_SERVER, false)).toBe(true);
    expect(servers.agentsHere("http://127.0.0.1:4310", false)).toBe(false);
    expect(servers.agentsHere("https://mac.tail1234.ts.net", true)).toBe(false);
  });
});

describe("the list of servers", () => {
  const CLOUD = servers.CLOUD_SERVER;
  const TAIL = "https://agentes.tail1234.ts.net";

  test("choosing and removing", () => {
    let file: ServerFile = servers.chooseIn(
      servers.chooseIn(servers.chooseIn(servers.emptyFile(), CLOUD), TAIL),
      CLOUD,
    );
    expect(file).toEqual({ current: CLOUD, servers: [CLOUD, TAIL] });
    file = servers.removeFrom(file, CLOUD);
    expect(file.current).toBe(TAIL);
    expect(servers.removeFrom(file, TAIL)).toEqual(servers.emptyFile());
    let many = servers.emptyFile();
    for (let n = 0; n < 30; n += 1) many = servers.chooseIn(many, `https://s${n}.example.com`);
    expect(many.servers).toHaveLength(servers.MAX_SERVERS);
    expect(many.current).toBe("https://s29.example.com");
  });

  test("the server here moves with reach, once, in its first place", () => {
    const here = "http://127.0.0.1:4310";
    let file: ServerFile = { current: here, servers: [CLOUD, here] };
    file = servers.replaceIn(file, here, TAIL);
    expect(file).toEqual({ current: TAIL, servers: [CLOUD, TAIL] });
    file = servers.replaceIn(file, TAIL, here);
    expect(file.servers).toEqual([CLOUD, here]);
    expect(
      servers.replaceIn({ current: CLOUD, servers: [CLOUD, here] }, "https://unknown.example.com", TAIL).servers,
    ).toEqual([CLOUD, here]);
    expect(servers.replaceIn({ current: null, servers: [here, CLOUD, TAIL] }, here, TAIL).servers).toEqual([
      TAIL,
      CLOUD,
    ]);
  });

  test("kept in servers.json, written whole, and read back without what the app may not open", () => {
    configurePaths({ home, platform: "linux", env: { XDG_CONFIG_HOME: join(home, "cfg") }, resources: null });
    servers.load();
    const path = join(home, "cfg", "app.talos.desktop", "servers.json");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ current: null, servers: [] });
    servers.choose(CLOUD);
    servers.choose(TAIL);
    expect(servers.current()?.origin).toBe(TAIL);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ current: TAIL, servers: [CLOUD, TAIL] });
    expect(existsSync(`${path}.tmp`)).toBe(false);
    // Anything somebody wrote that isn't an address the app may open is dropped.
    writeFileSync(
      path,
      JSON.stringify({ current: "http://evil.example", servers: [CLOUD, "http://evil.example", "ftp://x"] }),
    );
    servers.load();
    expect(servers.get()).toEqual({ current: null, servers: [CLOUD] });
    mkdirSync(join(home, "cfg"), { recursive: true });
    writeFileSync(path, "not json");
    servers.load();
    expect(servers.get()).toEqual(servers.emptyFile());
  });

  test("choosing a server refuses what isn't one and a page that isn't allowed", async () => {
    configurePaths({ home, platform: "linux", env: { XDG_CONFIG_HOME: join(home, "cfg") }, resources: null });
    servers.load();
    await expect(servers.chooseServer("http://chat.example.com", null)).rejects.toBe("not a server address");
    await expect(servers.chooseServer("https://chat.example.com/login", null)).rejects.toBe("not a server address");
    await expect(servers.chooseServer(CLOUD, "/org/x")).rejects.toBe("not a page to open");
    await servers.chooseServer(CLOUD, "/login");
    expect(servers.get().current).toBe(CLOUD);
  });
});
