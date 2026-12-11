import { afterEach, expect, test } from "bun:test";
import { readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  AUTO_UPDATE_ENV,
  AUTO_UPDATE_FILE,
  autoUpdateRefusal,
  digestOf,
  RETRY_AFTER_MS,
  restartForUpdate,
  updateScript,
} from "../../runner/auto-update";
import { removeDirs, tempDir } from "./helpers";

const dirs: string[] = [];
afterEach(() => removeDirs(dirs));

const SERVICE = { AGENTES_RUNNER_SERVICE: "systemd" };
const OLD = "#!/usr/bin/env node\n// agentes-runner 1\n";
const NEW = "#!/usr/bin/env node\n// agentes-runner 2\n";

function script(text = OLD) {
  const dir = tempDir("runner-");
  dirs.push(dir);
  const file = path.join(dir, "agentes-runner.mjs");
  writeFileSync(file, text, { mode: 0o755 });
  return file;
}

const serving = (body: string, status = 200) => (async () => new Response(body, { status })) as unknown as typeof fetch;

test("only a runner installed with the terminal's command, under its service, updates itself", () => {
  const user = {
    env: SERVICE,
    stored: { mode: "user" as const },
    compiled: false,
    script: "/home/ana/.talos-runner/talos-runner.mjs",
  };
  expect(autoUpdateRefusal(user)).toBeNull();
  expect(autoUpdateRefusal({ ...user, stored: null })).toBeNull();
  expect(autoUpdateRefusal({ ...user, env: {} })).toBe("no service starts it again");
  expect(autoUpdateRefusal({ ...user, stored: { managedBy: "desktop" } })).toBe("the desktop app updates it");
  expect(autoUpdateRefusal({ ...user, stored: { managedBy: "host" } })).toBe("the server's computer updates it");
  expect(autoUpdateRefusal({ ...user, stored: { mode: "system" } })).toBe(
    "a root runner is updated with the installer",
  );
  expect(autoUpdateRefusal({ ...user, compiled: true })).toBe("a single executable is replaced whole");
  expect(autoUpdateRefusal({ ...user, script: "/home/ana/.agentes-runner/agentes-runner.mjs" })).toBeNull();
  const fromSources = "it doesn't run from the installed bundle";
  expect(autoUpdateRefusal({ ...user, script: "/src/apps/server/runner/main.ts" })).toBe(fromSources);
  expect(autoUpdateRefusal({ ...user, script: undefined })).toBe(fromSources);
  for (const off of ["off", "OFF", "0", "false", "no"]) {
    expect(autoUpdateRefusal({ ...user, env: { ...SERVICE, [AUTO_UPDATE_ENV]: off } })).not.toBeNull();
  }
  expect(autoUpdateRefusal({ ...user, env: { ...SERVICE, [AUTO_UPDATE_ENV]: "on" } })).toBeNull();
});

test("a start takes the server's bundle when it differs, executable, and leaves no temporary file", async () => {
  const file = script();
  expect(await updateScript({ server: "https://x.test/", script: file, fetch: serving(NEW) })).toEqual({
    kind: "updated",
    digest: digestOf(NEW),
  });
  expect(readFileSync(file, "utf8")).toBe(NEW);
  expect(statSync(file).mode & 0o111).not.toBe(0);
  expect(() => statSync(`${file}.new`)).toThrow();
  expect(await updateScript({ server: "https://x.test", script: file, fetch: serving(NEW) })).toEqual({ kind: "same" });
});

test("the start asks the server for the file under the name it runs as", async () => {
  const file = script();
  const asked: string[] = [];
  await updateScript({
    server: "https://x.test/",
    script: file,
    fetch: (async (url: string) => {
      asked.push(url);
      return new Response(OLD);
    }) as unknown as typeof fetch,
  });
  expect(asked).toEqual(["https://x.test/runner/agentes-runner.mjs"]);
});

test("a failed or strange download leaves the runner as it was", async () => {
  const file = script();
  expect(await updateScript({ server: "https://x.test", script: file, fetch: serving("", 404) })).toEqual({
    kind: "failed",
    why: "the server answered 404",
  });
  expect(await updateScript({ server: "https://x.test", script: file, fetch: serving("<html>app</html>") })).toEqual({
    kind: "failed",
    why: "what came isn't the runner",
  });
  const down = (async () => {
    throw new TypeError("fetch failed");
  }) as unknown as typeof fetch;
  expect(await updateScript({ server: "https://x.test", script: file, fetch: down })).toEqual({
    kind: "failed",
    why: "unreachable",
  });
  expect(readFileSync(file, "utf8")).toBe(OLD);
});

test("a restart for a new bundle is asked once: the same bundle again within the retry window is no loop", () => {
  const home = tempDir("home-");
  dirs.push(home);
  const own = digestOf(OLD);
  const served = digestOf(NEW);
  expect(restartForUpdate({ home, own, served: own, now: 0 })).toBe(false);
  expect(restartForUpdate({ home, own, served: undefined, now: 0 })).toBe(false);
  expect(restartForUpdate({ home, own: null, served, now: 0 })).toBe(false);
  expect(restartForUpdate({ home, own, served, now: 1000 })).toBe(true);
  expect(JSON.parse(readFileSync(path.join(home, AUTO_UPDATE_FILE), "utf8"))).toEqual({ sha256: served, at: 1000 });
  expect(restartForUpdate({ home, own, served, now: 1000 + RETRY_AFTER_MS - 1 })).toBe(false);
  expect(restartForUpdate({ home, own, served: "b".repeat(64), now: 2000 })).toBe(true);
  expect(restartForUpdate({ home, own, served, now: 2000 + RETRY_AFTER_MS })).toBe(true);
});
