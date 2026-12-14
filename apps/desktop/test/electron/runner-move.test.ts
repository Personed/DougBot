import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appConfigDir, appDataDir, configurePaths, orgsRoot, sharedOrgsRoot } from "../../electron/main/paths";
import {
  heldNow,
  listedServers,
  moveHomes,
  moveTalosHomes,
  type Owners,
  PLAN_FILE,
  talosHomes,
  talosServer,
} from "../../electron/main/runner-move";

// Issue #527: with the agentes.chat app on the same computer, the app that opened first ran both apps' homes.

let home = "";
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "talos-runner-move-"));
  configurePaths({ home, platform: "darwin", env: {}, resources: null });
});
afterEach(() => {
  configurePaths(null);
  rmSync(home, { recursive: true, force: true });
});

const homeIn = (root: string, id: string, config: Record<string, unknown> | null) => {
  mkdirSync(join(root, id), { recursive: true });
  if (config) writeFileSync(join(root, id, "config.json"), JSON.stringify(config));
};
const serversOf = (dir: string, servers: string[]) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "servers.json"), JSON.stringify({ current: servers[0] ?? null, servers }));
};
const agentesConfig = () => join(home, "Library", "Application Support", "chat.agentes.desktop");

describe("whose a home is", () => {
  const owners: Owners = {
    talos: ["https://doug.acme.com", "http://127.0.0.1:4310"],
    agentes: ["https://agentes.acme.com", "https://shared.acme.com"],
    agentesHere: true,
  };

  test("a server TALOS opens, TALOS Cloud and the server here are TALOS's", () => {
    expect(talosServer("https://doug.acme.com", owners)).toBe(true);
    expect(talosServer("https://doug.acme.com/", owners)).toBe(true);
    expect(talosServer("https://talos.app", owners)).toBe(true);
    expect(talosServer("https://eu.talos.app", owners)).toBe(true);
    expect(talosServer("http://127.0.0.1:4310", owners)).toBe(true);
    // Both apps open it: TALOS's, as it is in TALOS's list.
    expect(talosServer("https://shared.acme.com", { ...owners, talos: ["https://shared.acme.com"] })).toBe(true);
  });

  test("agentes.chat's cloud, its servers and an unknown one stay where the agentes.chat app is", () => {
    expect(talosServer("https://app.agentes.chat", owners)).toBe(false);
    expect(talosServer("https://agentes.acme.com", owners)).toBe(false);
    expect(talosServer("https://unknown.example", owners)).toBe(false);
    expect(talosServer(undefined, owners)).toBe(false);
    expect(talosServer("https://nottalos.app", owners)).toBe(false);
  });

  test("without the agentes.chat app, every home but agentes.chat's own was TALOS's", () => {
    const alone = { ...owners, agentesHere: false };
    expect(talosServer("https://unknown.example", alone)).toBe(true);
    expect(talosServer(undefined, alone)).toBe(true);
    expect(talosServer("https://app.agentes.chat", alone)).toBe(false);
  });

  test("the servers an app opens, from its servers.json", () => {
    serversOf(appConfigDir(), ["https://doug.acme.com", "javascript:alert(1)", "http://127.0.0.1:4310"]);
    expect(listedServers(appConfigDir())).toEqual(["https://doug.acme.com", "http://127.0.0.1:4310"]);
    expect(listedServers(join(home, "nowhere"))).toEqual([]);
  });

  test("only signed-in homes of TALOS's servers", () => {
    const shared = sharedOrgsRoot();
    homeIn(shared, "a1b2c3d4", { server: "https://doug.acme.com", token: "agm_x" });
    homeIn(shared, "b1b2c3d4", { server: "https://agentes.acme.com", token: "agm_y" });
    homeIn(shared, "c1b2c3d4", null);
    homeIn(shared, "..bad", { server: "https://doug.acme.com" });
    expect(talosHomes(shared, owners)).toEqual(["a1b2c3d4"]);
    expect(talosHomes(join(home, "none"), owners)).toEqual([]);
  });
});

describe("moving the homes", () => {
  test("a free home moves whole; one already in the new folder and one gone are done", () => {
    const shared = sharedOrgsRoot();
    homeIn(shared, "a1b2c3d4", { server: "https://doug.acme.com", token: "agm_x" });
    writeFileSync(join(shared, "a1b2c3d4", "state.json"), "{}");
    homeIn(shared, "b1b2c3d4", { server: "https://doug.acme.com" });
    homeIn(orgsRoot(), "b1b2c3d4", { server: "https://doug.acme.com", token: "new" });
    expect(moveHomes(shared, orgsRoot(), ["a1b2c3d4", "b1b2c3d4", "c1b2c3d4"], () => false)).toEqual([]);
    expect(existsSync(join(shared, "a1b2c3d4"))).toBe(false);
    expect(readFileSync(join(orgsRoot(), "a1b2c3d4", "state.json"), "utf8")).toBe("{}");
    // Nothing is overwritten: the new folder's home stays, the old one too.
    expect(JSON.parse(readFileSync(join(orgsRoot(), "b1b2c3d4", "config.json"), "utf8")).token).toBe("new");
    expect(existsSync(join(shared, "b1b2c3d4"))).toBe(true);
  });

  test("a home another process's runner runs now waits", () => {
    const shared = sharedOrgsRoot();
    homeIn(shared, "a1b2c3d4", { server: "https://doug.acme.com" });
    expect(moveHomes(shared, orgsRoot(), ["a1b2c3d4"], () => true)).toEqual(["a1b2c3d4"]);
    expect(existsSync(join(shared, "a1b2c3d4"))).toBe(true);
  });

  test("a lock is held while its process lives in this boot", () => {
    const dir = join(home, "h");
    mkdirSync(dir);
    expect(heldNow(dir, "boot-1")).toBe(false);
    writeFileSync(join(dir, "runner.lock"), JSON.stringify({ pid: process.pid, mode: "app", boot: "boot-1" }));
    expect(heldNow(dir, "boot-1")).toBe(true);
    // An earlier boot's lock: its pid may be anyone's now.
    expect(heldNow(dir, "boot-2")).toBe(false);
    writeFileSync(join(dir, "runner.lock"), JSON.stringify({ pid: 2 ** 22 + 12345, mode: "app" }));
    expect(heldNow(dir, "boot-1")).toBe(false);
    writeFileSync(join(dir, "runner.lock"), "not json");
    expect(heldNow(dir, "boot-1")).toBe(false);
  });

  test("decided once: a home the agentes.chat app pairs later for a server both open stays", () => {
    const shared = sharedOrgsRoot();
    serversOf(appConfigDir(), ["https://doug.acme.com"]);
    serversOf(agentesConfig(), ["https://agentes.acme.com"]);
    homeIn(shared, "a1b2c3d4", { server: "https://doug.acme.com", token: "agm_x" });
    homeIn(shared, "b1b2c3d4", { server: "https://agentes.acme.com", token: "agm_y" });
    homeIn(shared, "c1b2c3d4", { server: "https://talos.app", token: "agm_z" });
    expect(moveTalosHomes(null)).toEqual({ moved: 2, waiting: 0 });
    expect(existsSync(join(orgsRoot(), "a1b2c3d4"))).toBe(true);
    expect(existsSync(join(orgsRoot(), "c1b2c3d4"))).toBe(true);
    expect(existsSync(join(shared, "b1b2c3d4"))).toBe(true);
    expect(JSON.parse(readFileSync(join(appDataDir(), PLAN_FILE), "utf8"))).toEqual({ pending: [] });
    // Later, the agentes.chat app pairs a home for a server TALOS opens too: it is that app's.
    homeIn(shared, "d1b2c3d4", { server: "https://doug.acme.com", token: "agm_w" });
    expect(moveTalosHomes(null)).toEqual({ moved: 0, waiting: 0 });
    expect(existsSync(join(shared, "d1b2c3d4"))).toBe(true);
  });

  test("the server here's own host homes move by its loopback address", () => {
    mkdirSync(agentesConfig(), { recursive: true });
    homeIn(sharedOrgsRoot(), "0e7c1d2a-0000-4000-8000-000000000001", {
      server: "http://127.0.0.1:4310",
      managedBy: "host",
      token: "agm_h",
    });
    homeIn(sharedOrgsRoot(), "0e7c1d2a-0000-4000-8000-000000000002", {
      server: "http://127.0.0.1:4320",
      managedBy: "host",
    });
    expect(moveTalosHomes("http://127.0.0.1:4310")).toEqual({ moved: 1, waiting: 0 });
    expect(existsSync(join(orgsRoot(), "0e7c1d2a-0000-4000-8000-000000000001"))).toBe(true);
    expect(existsSync(join(sharedOrgsRoot(), "0e7c1d2a-0000-4000-8000-000000000002"))).toBe(true);
  });

  test("a home whose runner runs elsewhere moves on a later try", () => {
    const shared = sharedOrgsRoot();
    homeIn(shared, "a1b2c3d4", { server: "https://talos.app", token: "agm_x" });
    writeFileSync(join(shared, "a1b2c3d4", "runner.lock"), JSON.stringify({ pid: process.pid, mode: "app" }));
    expect(moveTalosHomes(null)).toEqual({ moved: 0, waiting: 1 });
    expect(JSON.parse(readFileSync(join(appDataDir(), PLAN_FILE), "utf8"))).toEqual({ pending: ["a1b2c3d4"] });
    rmSync(join(shared, "a1b2c3d4", "runner.lock"));
    expect(moveTalosHomes(null)).toEqual({ moved: 1, waiting: 0 });
    expect(existsSync(join(orgsRoot(), "a1b2c3d4", "config.json"))).toBe(true);
  });

  test("a local host home still moves once ownServer comes up even if the initial plan ran with null", () => {
    mkdirSync(agentesConfig(), { recursive: true });
    homeIn(sharedOrgsRoot(), "0e7c1d2a-0000-4000-8000-000000000011", {
      server: "http://127.0.0.1:4310",
      managedBy: "host",
      token: "agm_h",
    });
    expect(moveTalosHomes(null)).toEqual({ moved: 0, waiting: 0 });
    expect(existsSync(join(sharedOrgsRoot(), "0e7c1d2a-0000-4000-8000-000000000011"))).toBe(true);
    expect(moveTalosHomes("http://127.0.0.1:4310")).toEqual({ moved: 1, waiting: 0 });
    expect(existsSync(join(orgsRoot(), "0e7c1d2a-0000-4000-8000-000000000011", "config.json"))).toBe(true);
  });
});
