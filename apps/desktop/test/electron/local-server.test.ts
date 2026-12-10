import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as ls from "../../electron/main/local-server";
import { dechunk, httpWithin } from "../../electron/main/loopback-http";
import { configurePaths } from "../../electron/main/paths";
import { runProgram } from "../../electron/main/process";
import * as f from "../../electron/main/server-folder";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dougbot-here-"));
});
afterEach(() => {
  configurePaths(null);
  ls.resetLocalServer();
  rmSync(root, { recursive: true, force: true });
});

const folder = () => new f.Folder(join(root, ".agentes"));
/** A bundle of the app's server files, marked so a copy can be told from another. */
function fakeBundle(mark: string): string {
  const bundle = join(root, `bundle-${mark}`);
  mkdirSync(join(bundle, "server"), { recursive: true });
  mkdirSync(join(bundle, "web"), { recursive: true });
  writeFileSync(join(bundle, "server", "native.js"), mark);
  writeFileSync(join(bundle, "web", "index.html"), mark);
  return bundle;
}

describe("settings (.env), as the server reads them", () => {
  test("lines", () => {
    const text = '# comment\nexport PORT=4311\nPUBLIC_URL=\'http://127.0.0.1:4311\'\nNAME="a \\"b\\""\nX=1 # note\n';
    expect(f.envGet(text, "PORT")).toBe("4311");
    expect(f.envGet(text, "PUBLIC_URL")).toBe("http://127.0.0.1:4311");
    expect(f.envGet(text, "NAME")).toBe('a "b"');
    expect(f.envGet(text, "X")).toBe("1");
    expect(f.envGet(text, "MISSING")).toBeNull();
    expect(f.envGet('A="x \\"y\\" \\\\z"', "A")).toBe('x "y" \\z');
    expect(
      f.envSet(text, [
        ["PORT", "4312"],
        ["TELEMETRY", "off"],
      ]),
    ).toBe('# comment\nPORT=4312\nPUBLIC_URL=\'http://127.0.0.1:4311\'\nNAME="a \\"b\\""\nX=1 # note\nTELEMETRY=off\n');
  });

  test("rewriting keeps comments and every other line, and appends what's missing", () => {
    expect(
      f.envSet("# c\nA=1\nB=2\n", [
        ["A", "9"],
        ["C", "3"],
      ]),
    ).toBe("# c\nA=9\nB=2\nC=3\n");
    expect(f.envSet("A=1\nA=2\n", [["A", "3"]])).toBe("A=3\n");
    expect(f.envSet("", [["A", "a b"]])).toBe("A='a b'\n");
    expect(f.envValue("a b")).toBe("'a b'");
    expect(f.envValue("http://127.0.0.1:4310")).toBe("http://127.0.0.1:4310");
    expect(f.envValue("it's")).toBe("'its'");
  });

  test("usage statistics as the server reads them", () => {
    expect(f.telemetryOn(null)).toBe(true);
    expect(f.telemetryOn("on")).toBe(true);
    for (const off of ["off", "OFF", " false ", "0", "no", "n", "disabled"]) expect(f.telemetryOn(off)).toBe(false);
  });
});

describe("a new folder", () => {
  test("gets its secrets once, with files only this person reads", async () => {
    const dir = folder();
    await f.prepare(dir, true, async () => 4317);
    const key = readFileSync(dir.ownerKey(), "utf8");
    const env = f.readEnv(dir);
    expect(f.envGet(env, "OWNER_KEY_SHA256")).toBe(f.sha256Hex(key));
    expect(f.envGet(env, "PORT")).toBe("4317");
    expect(f.envGet(env, "PUBLIC_URL")).toBe("http://127.0.0.1:4317");
    expect(f.envGet(env, "TELEMETRY")).toBe("on");
    expect(f.envGet(env, "INSTALL_MODE")).toBe("desktop");
    expect(f.envGet(env, "HOST_COMPUTER_TOKEN")).toBe(readFileSync(dir.hostToken(), "utf8"));
    expect(f.envGet(env, "AGENTES_SECRET")?.length).toBe(64);
    expect(key.length).toBeGreaterThanOrEqual(43);
    expect(key).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(env.startsWith("# DougBot on this computer")).toBe(true);
    if (process.platform !== "win32") {
      expect(statSync(dir.path).mode & 0o777).toBe(0o700);
      for (const file of [dir.ownerKey(), dir.hostToken(), dir.env()]) expect(statSync(file).mode & 0o777).toBe(0o600);
    }
    // Again, with the usage switch off: nothing it made is replaced.
    const secret = f.envGet(env, "AGENTES_SECRET");
    await f.prepare(dir, false, async () => 4999);
    const again = f.readEnv(dir);
    expect(f.envGet(again, "AGENTES_SECRET")).toBe(secret);
    expect(f.envGet(again, "PORT")).toBe("4317");
    expect(f.envGet(again, "TELEMETRY")).toBe("off");
    expect(readFileSync(dir.ownerKey(), "utf8")).toBe(key);
    expect(f.installed(dir)).toBe("app");
  });

  test("no port to take stops the setup with the words the page reads", async () => {
    await expect(f.prepare(folder(), true, async () => null)).rejects.toThrow("no free port between 4310 and 4329");
  });

  test("what the folder holds", () => {
    const dir = folder();
    expect(f.installed(dir)).toBe("none");
    mkdirSync(dir.path, { recursive: true });
    writeFileSync(dir.env(), "PORT=3000\n");
    // A terminal install's folder is never the app's.
    expect(f.installed(dir)).toBe("terminal");
    writeFileSync(dir.ownerKey(), "k");
    expect(f.installed(dir)).toBe("app");
  });

  test("a port is free only when nothing answers there", async () => {
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    const port = (taken.address() as { port: number }).port;
    expect(await f.portFree(port)).toBe(false);
    await new Promise<void>((resolve) => taken.close(() => resolve()));
    expect(await f.portFree(port)).toBe(true);
  });
});

describe("the app's copies of the server", () => {
  test("each version is copied once and the previous one stays", () => {
    const dir = folder();
    mkdirSync(dir.db(), { recursive: true });
    writeFileSync(join(dir.db(), "PG_VERSION"), "17");
    expect(f.installVersion(dir, fakeBundle("one"), "0.6.0")).toEqual({ kind: "first" });
    expect(f.currentVersion(dir)).toBe("0.6.0");
    expect(f.installVersion(dir, fakeBundle("one"), "0.6.0")).toEqual({ kind: "same" });
    expect(f.installVersion(dir, fakeBundle("two"), "0.7.0")).toEqual({ kind: "update", from: "0.6.0" });
    expect(f.currentVersion(dir)).toBe("0.7.0");
    expect(readFileSync(dir.entry("0.7.0"), "utf8")).toBe("two");
    expect(readFileSync(dir.entry("0.6.0"), "utf8")).toBe("one");
    expect(readFileSync(join(dir.backups(), "db-0.6.0", "PG_VERSION"), "utf8")).toBe("17");
    if (process.platform !== "win32")
      expect(lstatSync(dir.current()).isSymbolicLink() && readlinkSync(dir.current())).toBe("0.7.0");
    // Only the current copy and the one before it stay.
    f.installVersion(dir, fakeBundle("three"), "0.8.0");
    expect(existsSync(dir.copy("0.6.0"))).toBe(false);
    expect(existsSync(dir.copy("0.7.0"))).toBe(true);
    expect(existsSync(dir.copy("0.8.0"))).toBe(true);
  });

  test("an update that doesn't start goes back with its database", () => {
    const dir = folder();
    mkdirSync(dir.db(), { recursive: true });
    writeFileSync(join(dir.db(), "data"), "before");
    f.installVersion(dir, fakeBundle("one"), "0.6.0");
    f.installVersion(dir, fakeBundle("two"), "0.7.0");
    // The new version migrated the database, then failed.
    writeFileSync(join(dir.db(), "data"), "migrated");
    f.goBack(dir, "0.7.0", "0.6.0");
    expect(f.currentVersion(dir)).toBe("0.6.0");
    expect(readFileSync(join(dir.db(), "data"), "utf8")).toBe("before");
    expect(readdirNames(dir.backups()).some((n) => n.startsWith("failed-db-0.7.0-"))).toBe(true);
  });

  test("an update cut short is still an update", () => {
    const has = (v: string) => v === "0.6.0";
    expect(f.updateFromAfter({ kind: "update", from: "0.6.0" }, null, "0.7.0", has)).toBe("0.6.0");
    // Quit before it answered: the copy is in place now, the record still names where it came from.
    expect(f.updateFromAfter({ kind: "same" }, "0.6.0", "0.7.0", has)).toBe("0.6.0");
    // Nothing under way, that copy gone, or a record naming this very version: no update.
    expect(f.updateFromAfter({ kind: "same" }, null, "0.7.0", has)).toBeNull();
    expect(f.updateFromAfter({ kind: "same" }, "0.5.0", "0.7.0", has)).toBeNull();
    expect(f.updateFromAfter({ kind: "same" }, "0.7.0", "0.7.0", () => true)).toBeNull();
    expect(f.updateFromAfter({ kind: "first" }, "0.6.0", "0.7.0", has)).toBeNull();
    expect(ls.parseHere('{"run":true,"owner":true}').updating_from).toBeUndefined();
  });

  test("a setup that didn't finish leaves no database, and one that did is never touched", async () => {
    const dir = folder();
    mkdirSync(join(dir.path, "files"), { recursive: true });
    mkdirSync(dir.db(), { recursive: true });
    writeFileSync(join(dir.db(), "PG_VERSION"), "17");
    writeFileSync(dir.env(), "PORT=4310\n");
    writeFileSync(dir.ownerKey(), "k");
    // No mark: the database is somebody's.
    await ls.discardUnowned(dir);
    expect(existsSync(dir.db())).toBe(true);
    writeFileSync(dir.pending(), "");
    await ls.discardUnowned(dir);
    expect(existsSync(dir.db()) || existsSync(join(dir.path, "files")) || existsSync(dir.pending())).toBe(false);
    // The folder's settings and secrets stay.
    expect(existsSync(dir.env()) && existsSync(dir.ownerKey())).toBe(true);
  });
});

const readdirNames = (dir: string): string[] => require("node:fs").readdirSync(dir) as string[];

describe("what to do after the server exits", () => {
  const next = ls.nextAfter;
  test("the supervisor's rule", () => {
    expect(next(true, 0, true, 0, null)).toEqual({ kind: "nothing" });
    expect(next(false, 1, true, 0, null)).toEqual({ kind: "restart", delayMs: 1000 });
    expect(next(false, 1, false, 1, null)).toEqual({ kind: "restart", delayMs: 2000 });
    expect(next(false, 1, false, 2, null)).toEqual({ kind: "restart", delayMs: 4000 });
    expect(next(false, null, false, ls.MAX_FAILED_STARTS, null)).toEqual({ kind: "giveUp" });
    expect(next(false, 4, false, 1, "0.6.0")).toEqual({ kind: "upgrade", from: "0.6.0" });
    expect(next(false, 5, false, 1, null)).toEqual({ kind: "newPort" });
    expect(next(false, 1, false, ls.MAX_FAILED_STARTS, "0.6.0")).toEqual({ kind: "goBack", to: "0.6.0" });
    // It had answered before: a crash restarts, whatever the count.
    expect(next(false, 1, true, 5, "0.6.0")).toEqual({ kind: "restart", delayMs: 1000 });
    // A port or a folder another program holds says nothing about the version.
    expect(next(false, 5, false, ls.MAX_FAILED_STARTS, null)).toEqual({ kind: "giveUp" });
    expect(next(false, 5, false, ls.MAX_FAILED_STARTS, "0.6.0")).toEqual({ kind: "giveUp" });
    expect(next(false, 3, false, ls.MAX_FAILED_STARTS, "0.6.0")).toEqual({ kind: "giveUp" });
  });

  test("starts that never answered count once their wait ran out as all of them", () => {
    expect(ls.failedStarts(0, false)).toBe(1);
    expect(ls.failedStarts(1, false)).toBe(2);
    expect(ls.failedStarts(0, true)).toBe(ls.MAX_FAILED_STARTS);
  });

  test("the owner key's refusal says whether an account is left", () => {
    const says = (code: string) => JSON.stringify({ code, message: "x" });
    expect(ls.ownerRefusal(409, says("OWNER_NONE"))).toBe("owner_none");
    expect(ls.ownerRefusal(409, says("OWNER_GONE"))).toBe("owner_gone");
    expect(ls.ownerRefusal(409, says("SOMETHING_ELSE"))).toBeNull();
    // Only the server's conflict carries it.
    expect(ls.ownerRefusal(401, says("OWNER_GONE"))).toBeNull();
    expect(ls.ownerRefusal(400, '{"message":"The owner\'s name and email are needed"}')).toBeNull();
    expect(ls.ownerRefusal(409, "not json")).toBeNull();
  });

  test("the window follows as the owner only when it was", () => {
    expect(ls.signInOwner("u-1", "u-1")).toBe(true);
    expect(ls.signInOwner("u-2", "u-1")).toBe(false);
    expect(ls.signInOwner(null, "u-1")).toBe(false);
    expect(ls.signInOwner("u-1", null)).toBe(true);
  });

  test("a kept stop and its end", () => {
    expect(ls.holdLeft(null, 1_000)).toEqual({ kind: "untilStart" });
    expect(ls.holdLeft(1_060, 1_000)).toEqual({ kind: "for", seconds: 60 });
    expect(ls.holdLeft(1_000, 1_000)).toEqual({ kind: "over" });
    expect(ls.holdLeft(900, 1_000)).toEqual({ kind: "over" });
    // What the app saved before: no hold, and the keys it has always written.
    expect(
      ls.parseHere(
        '{"run":true,"owner":false,"hold":{"until":1060},"updating_from":"0.6.0","nightly":false,"backup_copy":"/b"}',
      ),
    ).toEqual({
      run: true,
      owner: false,
      hold: { until: 1060 },
      updating_from: "0.6.0",
      nightly: false,
      backup_copy: "/b",
    });
    expect(ls.parseHere('{"run":true,"owner":true,"hold":{}}').hold).toEqual({});
    expect(ls.parseHere('{"run":true,"owner":true}').hold).toBeUndefined();
    expect(ls.parseHere("garbage")).toEqual({ run: false, owner: false });
  });

  test("a page of the server at its loopback address opens at its address for people", () => {
    const moved = ls.movedPage(
      new URL("http://127.0.0.1:4310/org/o-1?x=1#top"),
      "http://127.0.0.1:4310",
      "https://mac.tail1234.ts.net",
    );
    expect(moved.toString()).toBe("https://mac.tail1234.ts.net/org/o-1?x=1#top");
    const other = new URL("https://dougbot.app/x");
    expect(ls.movedPage(other, "http://127.0.0.1:4310", "https://mac.tail1234.ts.net")).toBe(other);
  });
});

describe("backups and the night", () => {
  test("a backup holds the SQLite database with the files and settings", () => {
    expect(f.DATA_PARTS).toEqual(["data", "files", ".env"]);
  });

  test("the nightly backup once a night, after three", () => {
    const due = f.nightlyDue;
    expect(due("2026-11-11-025900", null, null)).toBe(false);
    expect(due("2026-11-11-030000", null, null)).toBe(true);
    expect(due("2026-11-11-030100", "2026-11-10-030012", null)).toBe(true);
    // A computer that slept at 3:00 backs up when it's back.
    expect(due("2026-11-11-091500", "2026-11-11-010000", null)).toBe(true);
    expect(due("2026-11-11-091500", "2026-11-11-030005", null)).toBe(false);
    // Tried tonight (and failed): not again.
    expect(due("2026-11-11-091500", "2026-11-10-030012", "2026-11-11")).toBe(false);
    expect(due("nonsense", null, null)).toBe(false);
  });

  test("power failure restart from pmset", () => {
    expect(f.autoRestartIn("System-wide power settings:\n Sleep On Power Button 1\n autorestart          1\n")).toBe(
      true,
    );
    expect(f.autoRestartIn(" autorestart          0\n")).toBe(false);
    expect(f.autoRestartIn(" womp                 1\n")).toBeNull();
  });

  test("backups are listed newest first, and only the app's own", () => {
    const dir = join(root, "b");
    mkdirSync(dir);
    for (const [name, at] of [
      ["agentes-2026-11-10-030000.tar.gz", 1],
      ["agentes-2026-11-11-030000.tar.gz", 2],
      ["other.tar.gz", 3],
      ["agentes-x.zip", 4],
    ] as const) {
      writeFileSync(join(dir, name), "x");
      require("node:fs").utimesSync(join(dir, name), at, at);
    }
    expect(f.backupFiles(dir).map((b) => b.path.slice(dir.length + 1))).toEqual([
      "agentes-2026-11-11-030000.tar.gz",
      "agentes-2026-11-10-030000.tar.gz",
    ]);
    expect(f.localStamp(new Date(2026, 10, 9, 7, 5, 3))).toBe("2026-11-09-070503");
  });

  test("a restore that failed puts back what was there", () => {
    const dir = join(root, "folder");
    const aside = join(root, "aside");
    const failed = join(root, "failed");
    for (const d of [dir, aside, failed]) mkdirSync(d, { recursive: true });
    mkdirSync(join(dir, "data"));
    writeFileSync(join(dir, "data/mark"), "old");
    writeFileSync(join(dir, ".env"), "old");
    f.moveParts(dir, aside);
    expect(existsSync(join(dir, "data"))).toBe(false);
    // The backup brought its own, with a part the folder never had.
    mkdirSync(join(dir, "data"));
    writeFileSync(join(dir, "data/mark"), "new");
    mkdirSync(join(dir, "files"));
    writeFileSync(join(dir, ".env"), "new");
    // Never over a part that is there.
    expect(() => f.moveParts(aside, dir)).toThrow();
    f.putBack(dir, aside, failed, ["data", ".env"]);
    expect(readFileSync(join(dir, "data/mark"), "utf8")).toBe("old");
    expect(readFileSync(join(dir, ".env"), "utf8")).toBe("old");
    expect(existsSync(join(dir, "files"))).toBe(false);
    expect(existsSync(join(failed, "files")) && existsSync(join(failed, "data"))).toBe(true);
  });
});

describe("erase and start over", () => {
  test("only on the app's own folder, never during a setup or a start", () => {
    expect(f.eraseRefusal("app", false, false)).toBeNull();
    expect(f.eraseRefusal("terminal", false, false)).toBe("not set up here");
    expect(f.eraseRefusal("none", false, false)).toBe("not set up here");
    expect(f.eraseRefusal("app", true, false)).toBe("setting up");
    expect(f.eraseRefusal("terminal", true, false)).toBe("setting up");
    expect(f.eraseRefusal("app", false, true)).toBe("starting");
  });

  test("a start or an update may be moving files with no server to stop", () => {
    expect(ls.filesMoving(true, null, "starting")).toBe(true);
    expect(ls.filesMoving(false, null, "updating")).toBe(true);
    expect(ls.filesMoving(false, null, "restarting")).toBe(true);
    expect(ls.filesMoving(false, 42, "updating")).toBe(false);
    expect(ls.filesMoving(false, 42, "running")).toBe(false);
    expect(ls.filesMoving(false, null, "stopped")).toBe(false);
    expect(ls.filesMoving(false, null, "failing")).toBe(false);
    expect(ls.filesMoving(false, null, null)).toBe(false);
  });

  test("an erased folder is named with the day and a number when that name is taken", () => {
    const first = "/home/ana/DougBot erased 2026-11-14";
    expect(f.erasedFolder("/home/ana", "2026-11-14", () => false)).toBe(first);
    expect(f.erasedFolder("/home/ana", "2026-11-14", (p) => p === first)).toBe(`${first} 2`);
    expect(f.erasedFolder("/home/ana", "2026-11-14", (p) => p === first || p === `${first} 2`)).toBe(`${first} 3`);
    expect(f.erasedFolder("/home/ana", "2026-11-14", () => true)).toBeNull();
  });

  test("erasing moves the folder whole and never over another", () => {
    const data = join(root, "agentes");
    mkdirSync(join(data, "db"), { recursive: true });
    writeFileSync(join(data, "owner-key"), "k");
    const to = f.moveAway(data, root, "2026-11-14");
    expect(to).toBe(join(root, "DougBot erased 2026-11-14"));
    expect(existsSync(data)).toBe(false);
    expect(readFileSync(join(to, "owner-key"), "utf8")).toBe("k");
    mkdirSync(data);
    expect(f.moveAway(data, root, "2026-11-14")).toBe(join(root, "DougBot erased 2026-11-14 2"));
    expect(readFileSync(join(to, "owner-key"), "utf8")).toBe("k");
    // A folder that isn't there doesn't move, and no name is made for it.
    expect(() => f.moveAway(data, root, "2026-11-15")).toThrow();
    expect(existsSync(join(root, "DougBot erased 2026-11-15"))).toBe(false);
  });

  test("it stops first and cleans up only once the folder moved", async () => {
    const steps: string[] = [];
    const done = await f.eraseInOrder(
      () => void steps.push("stop"),
      () => {
        steps.push("move");
        return { ok: true as const, to: "/home/ana/DougBot erased 2026-11-14" };
      },
      () => void steps.push("clean up"),
    );
    expect(done).toEqual({ ok: true, to: "/home/ana/DougBot erased 2026-11-14" });
    expect(steps).toEqual(["stop", "move", "clean up"]);
    steps.length = 0;
    const failed = await f.eraseInOrder(
      () => void steps.push("stop"),
      () => {
        steps.push("move");
        return { ok: false as const, error: "held" };
      },
      () => void steps.push("clean up"),
    );
    expect(failed).toEqual({ ok: false, error: "held" });
    expect(steps).toEqual(["stop", "move"]);
  });
});

describe("a database another build migrated", () => {
  test("the supervisor stops at once: no tries, and never back to a previous copy", () => {
    expect(ls.nextAfter(false, 6, false, 1, null)).toEqual({ kind: "otherBuild" });
    expect(ls.nextAfter(false, 6, false, 1, "0.6.0")).toEqual({ kind: "otherBuild" });
    expect(ls.nextAfter(false, 6, false, ls.MAX_FAILED_STARTS, "0.6.0")).toEqual({ kind: "otherBuild" });
    // Stopped on purpose, or after it answered: as any other exit.
    expect(ls.nextAfter(true, 6, false, 1, null)).toEqual({ kind: "nothing" });
    expect(ls.nextAfter(false, 6, true, 0, null)).toEqual({ kind: "restart", delayMs: 1000 });
  });

  test("its database is kept beside the new one, named with the day and a number when that name is taken", () => {
    const first = "/home/ana/.agentes/db-other-app-2026-12-06";
    expect(f.otherAppFolder("/home/ana/.agentes", "2026-12-06", () => false)).toBe(first);
    expect(f.otherAppFolder("/home/ana/.agentes", "2026-12-06", (p) => p === first)).toBe(`${first}-2`);
    expect(f.otherAppFolder("/home/ana/.agentes", "2026-12-06", () => true)).toBeNull();
  });

  /** The app's own server here on a database another build migrated: its server program exits 6 at every start. */
  async function failingHere(): Promise<f.Folder> {
    const resources = join(root, "resources");
    for (const part of ["server", "web", "bin"]) mkdirSync(join(resources, part), { recursive: true });
    writeFileSync(join(resources, "server", "native.js"), "");
    writeFileSync(join(resources, "web", "index.html"), "");
    writeFileSync(join(resources, "bin", "agentes-runner"), "#!/bin/sh\nexit 6\n", { mode: 0o755 });
    configurePaths({ home: root, platform: "linux", env: { XDG_CONFIG_HOME: join(root, "config") }, resources });
    const dir = folder();
    await f.prepare(dir, true, async () => 4391);
    mkdirSync(dir.db());
    writeFileSync(join(dir.db(), "PG_VERSION"), "17");
    ls.startFromWindow();
    const deadline = Date.now() + 10_000;
    while (!ls.status(false).otherBuild && Date.now() < deadline) await Bun.sleep(50);
    return dir;
  }

  test("a start that meets one asks once, and a new database leaves the other whole beside it", async () => {
    if (process.platform === "win32") return;
    const dir = await failingHere();
    const status = ls.status(false);
    expect([status.otherBuild, status.phase, status.keptDb]).toEqual([true, "failing", null]);
    // One start, not three.
    expect(ls.notes().filter((l) => l === "agentes-server exited with 6")).toHaveLength(1);
    expect(ls.otherBuild()).toBe(true);
    const to = await ls.otherBuildFromWindow("fresh");
    expect(to).toMatch(/db-other-app-\d{4}-\d{2}-\d{2}$/);
    expect(to?.startsWith(dir.path)).toBe(true);
    expect(readFileSync(join(to ?? "", "PG_VERSION"), "utf8")).toBe("17");
    expect(existsSync(dir.db())).toBe(false);
    const after = ls.status(false);
    // The setup makes a new owner on the new database.
    expect([after.otherBuild, after.keptDb, after.owner, after.run, after.phase]).toEqual([
      false,
      to,
      false,
      true,
      "stopped",
    ]);
    await expect(ls.otherBuildFromWindow("fresh")).rejects.toBe("none");
  });

  test("keeping it for the other app stops running a server here and touches nothing", async () => {
    if (process.platform === "win32") return;
    const dir = await failingHere();
    expect(await ls.otherBuildFromWindow("keep")).toBeNull();
    const after = ls.status(false);
    expect([after.otherBuild, after.run, after.phase, after.keptDb]).toEqual([false, false, "off", null]);
    expect(readFileSync(join(dir.db(), "PG_VERSION"), "utf8")).toBe("17");
  });
});

describe("what the windows ask", () => {
  test("the setup's name and email come together or not at all", () => {
    const ok = (name: string | null, email: string | null) =>
      ls.validChoice({ name, email, reach: false, usage: true });
    expect(ok(null, null)).toBe(true);
    expect(ok("Ana", "ana@example.com")).toBe(true);
    expect(ok("Ana", null)).toBe(false);
    expect(ok(null, "ana@example.com")).toBe(false);
    expect(ok("  ", "ana@example.com")).toBe(false);
    expect(ok("a".repeat(101), "ana@example.com")).toBe(false);
  });

  test("a server not set up is off, with the folder it would use", () => {
    configurePaths({ home: root, platform: "linux", env: {}, resources: null });
    const status = ls.status(false);
    expect(status.phase).toBe("off");
    expect(status.installed).toBe("none");
    expect(status.run).toBe(false);
    expect(status.dir).toBe(join(root, ".agentes"));
    expect(status.backups).toEqual({ nightly: true, files: [], copyTo: null, problem: null });
    expect(status.usage).toBe(true);
    expect(status.eraseTo).toBeNull();
    expect(ls.phase()).toBe("off");
    expect(ls.loopback()).toBeNull();
    expect(ls.isHere("http://127.0.0.1:4310")).toBe(false);
  });

  test("installed and internal versions stay distinct through a restart", () => {
    const dir = folder();
    f.installVersion(dir, fakeBundle("one"), "0.8.5");
    const ready = { version: "0.1.1" };
    expect(ls.serverVersions(dir, ready, "running")).toEqual(["0.8.5", "0.1.1"]);
    expect(ls.serverVersions(dir, ready, "stopped")).toEqual(["0.8.5", null]);
    expect(ls.serverVersions(dir, null, "starting")).toEqual(["0.8.5", null]);
    expect(ls.serverVersions(dir, ready, "starting")).toEqual(["0.8.5", null]);
  });
});

describe("running a program, and the server on the loopback", () => {
  test("a program ends on its own, runs out of time or is stopped", async () => {
    if (process.platform === "win32") return;
    // On its own: its code and both outputs, read while it runs (more than a pipe holds).
    const ran = await runProgram(
      "/bin/sh",
      ["-c", "head -c 200000 /dev/zero | tr '\\000' a; echo done >&2; exit 3"],
      5000,
      () => false,
    );
    expect([ran.code, ran.cut, ran.out.length, ran.err]).toEqual([3, null, 200_000, "done\n"]);
    // Out of time: ended, what it printed kept.
    let started = Date.now();
    const slow = await runProgram("/bin/sh", ["-c", "echo early; exec sleep 5"], 300, () => false);
    expect([slow.code, slow.cut, slow.out]).toEqual([null, "tooLong", "early\n"]);
    expect(Date.now() - started).toBeLessThan(2000);
    // Stopped (Cancel, quitting): at once, whatever its limit.
    started = Date.now();
    let stop = false;
    setTimeout(() => {
      stop = true;
    }, 150);
    const stopped = await runProgram("/bin/sh", ["-c", "exec sleep 5"], 60_000, () => stop);
    expect(stopped.cut).toBe("stopped");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test("a program that isn't there rejects", async () => {
    await expect(runProgram(join(root, "nothing"), [], 1000, () => false)).rejects.toBeDefined();
  });

  test("migrate ends at its limit or on cancel", async () => {
    if (process.platform === "win32") return;
    const sleeper = join(root, "bun");
    writeFileSync(sleeper, "#!/bin/sh\nexec sleep 5\n", { mode: 0o755 });
    const launch = { bun: sleeper, folder: folder(), version: "0.1.0" };
    const limited = await ls.launchRun(launch, ["migrate"], 300, () => false);
    expect([limited.code, limited.cut]).toEqual([null, "tooLong"]);
    const cancelled = await ls.launchRun(launch, ["migrate"], 60_000, () => true);
    expect([cancelled.code, cancelled.cut]).toEqual([null, "stopped"]);
  });

  test("the server answered over a socket: status and body, chunked or not", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) =>
        new URL(request.url).pathname === "/api/health"
          ? Response.json({ ok: true })
          : new Response("no", { status: 404 }),
    });
    try {
      const port = server.port ?? 0;
      expect(await httpWithin(port, "GET", "/api/health", null, 2000)).toEqual({ status: 200, body: '{"ok":true}' });
      expect((await httpWithin(port, "GET", "/nothing", null, 2000))?.status).toBe(404);
    } finally {
      server.stop(true);
    }
    expect(await httpWithin(1, "GET", "/", null, 300)).toBeNull();
    expect(dechunk(Buffer.from("5\r\nhello\r\n3;x=1\r\n é\r\n0\r\n\r\n")).toString("utf8")).toBe("hello é");
    // Sizes count bytes: a character cut between two chunks comes back whole.
    const bytes = Buffer.from("é");
    const split = Buffer.concat([
      Buffer.from("1\r\n"),
      bytes.subarray(0, 1),
      Buffer.from("\r\n1\r\n"),
      bytes.subarray(1),
      Buffer.from("\r\n0\r\n\r\n"),
    ]);
    expect(dechunk(split).toString("utf8")).toBe("é");
  });
});

describe("a server left by an app that ended", () => {
  test("Windows finds the folder in its command line whatever the case and the slashes", () => {
    const line =
      '"C:\\Users\\Ana\\AppData\\Local\\bun.exe" C:\\Users\\ana\\.agentes\\versions\\0.8.29\\server\\native.js --until-stdin-ends --data C:/Users/Ana/.agentes';
    expect(ls.namesFolder(line, "C:\\Users\\Ana\\.agentes", true)).toBe(true);
    expect(ls.namesFolder(line, "C:\\Users\\Other\\.agentes", true)).toBe(false);
  });

  test("a Mac and Linux compare the path as it is", () => {
    const line = "/x/bun /home/a/.agentes/versions/1/server/native.js --data /home/a/.agentes";
    expect(ls.namesFolder(line, "/home/a/.agentes", false)).toBe(true);
    expect(ls.namesFolder(line, "/home/A/.agentes", false)).toBe(false);
  });
});
