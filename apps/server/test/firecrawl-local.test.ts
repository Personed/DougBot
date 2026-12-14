import { afterEach, expect, spyOn, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { startFirecrawlLocal } from "../src/firecrawl-local";
import {
  findFirecrawlChrome,
  findFirecrawlLocal,
  firecrawlHome,
  firecrawlLocalEnv,
  freePort,
} from "../src/firecrawl-local/driver";
import { createTestServer } from "./harness";

/** Firecrawl Local on the server (docs/adr/doug-0113-firecrawl-local.md): its program's life, and who sees it is on. */

const cleanup: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0).reverse()) await c();
});

function logger() {
  const lines: string[] = [];
  const add = (message: string) => void lines.push(message);
  return { lines, info: add, warn: add };
}

const config = (over: Partial<Parameters<typeof startFirecrawlLocal>[0]> = {}) => ({
  FIRECRAWL_LOCAL: "on" as const,
  FIRECRAWL_LOCAL_BIN: undefined,
  FIRECRAWL_LOCAL_PORT: 0,
  FIRECRAWL_LOCAL_CLOUD: "off" as const,
  FIRECRAWL_CHROME_PATH: undefined,
  ...over,
});

/**
 * A stand-in program: it writes its arguments, pid and whole environment down at each start, and answers `/health`
 * (`mode` deaf: never; stubborn: it ignores SIGTERM).
 */
function fakeBin(mode: "ok" | "deaf" | "stubborn" = "ok") {
  const dir = mkdtempSync(path.join(os.tmpdir(), "fcl-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "firecrawl-local");
  const starts = path.join(dir, "starts.jsonl");
  writeFileSync(
    bin,
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(starts)}, JSON.stringify({ pid: process.pid, args, env: { ...process.env } }) + "\\n");
if (${JSON.stringify(mode)} === "stubborn") process.on("SIGTERM", () => {});
Bun.serve({
  hostname: args[args.indexOf("--host") + 1],
  port: Number(args[args.indexOf("--port") + 1]),
  fetch: (req) => new Response("", { status: ${JSON.stringify(mode)} !== "deaf" && new URL(req.url).pathname === "/health" ? 200 : 404 }),
});
`,
  );
  chmodSync(bin, 0o755);
  return {
    bin,
    started: () =>
      readFileSync(starts, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l) as { pid: number; args: string[]; env: Record<string, string> }),
  };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("off, or with no program: null, said in the log, and the boot goes on", async () => {
  const off = logger();
  expect(await startFirecrawlLocal(config({ FIRECRAWL_LOCAL: "off" }), off)).toBeNull();
  expect(off.lines).toEqual(["firecrawl local off"]);
  const missing = logger();
  expect(await startFirecrawlLocal(config({ FIRECRAWL_LOCAL_BIN: "/nowhere/firecrawl-local" }), missing)).toBeNull();
  expect(missing.lines).toEqual(["firecrawl local off: firecrawl-local not found"]);
  // A path set by the operator is the only place looked in.
  expect(findFirecrawlLocal("/nowhere/firecrawl-local")).toBeNull();
});

test("a program that ends at once, or a port already taken: null, not a crash", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "fcl-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, "broken");
  writeFileSync(bin, "#!/bin/sh\nexit 3\n");
  chmodSync(bin, 0o755);
  const broken = logger();
  expect(await startFirecrawlLocal(config({ FIRECRAWL_LOCAL_BIN: bin }), broken)).toBeNull();
  expect(broken.lines).toEqual(["firecrawl local didn't start"]);

  const taken = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("someone else") });
  cleanup.push(() => taken.stop(true));
  const fake = fakeBin();
  expect(
    await startFirecrawlLocal(
      config({ FIRECRAWL_LOCAL_BIN: fake.bin, FIRECRAWL_LOCAL_PORT: taken.port ?? 0 }),
      logger(),
    ),
  ).toBeNull();
});

test("it serves on loopback, on a port of its own, and sees nothing of this server's environment", async () => {
  const secrets = {
    DATABASE_URL: "postgres://secret@db/x",
    TALOS_SECRET: "s3cret",
    FIRECRAWL_API_KEY: "fc-secret",
    ANTHROPIC_API_KEY: "sk-secret",
  };
  const before = Object.fromEntries(Object.keys(secrets).map((k) => [k, process.env[k]]));
  Object.assign(process.env, secrets);
  cleanup.push(() => {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const fake = fakeBin();
  const local = await startFirecrawlLocal(
    config({ FIRECRAWL_LOCAL_BIN: fake.bin, FIRECRAWL_CHROME_PATH: fake.bin, FIRECRAWL_LOCAL_CLOUD: "search" }),
    logger(),
  );
  if (!local) throw new Error("it didn't start");
  cleanup.push(() => local.close());
  expect(local.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(await local.healthy()).toBe(true);
  const [start] = fake.started();
  expect(start?.args).toEqual(["serve", "--host", "127.0.0.1", "--port", new URL(local.url).port]);
  expect(start?.env).toEqual({
    PATH: process.env.PATH as string,
    HOME: "/tmp/talos-firecrawl-local",
    TMPDIR: "/tmp",
    FIRECRAWL_CLOUD: "search",
    FIRECRAWL_CHROME_PATH: fake.bin,
  });

  // Two servers on one machine never collide.
  const other = await startFirecrawlLocal(config({ FIRECRAWL_LOCAL_BIN: fake.bin }), logger());
  cleanup.push(() => other?.close());
  expect(other?.url).not.toBe(local.url);

  await local.close();
  expect(await local.healthy()).toBe(false);
  expect(alive(start?.pid ?? 0)).toBe(false);
  expect(await other?.healthy()).toBe(true);
});

test("one that crashes starts again by itself; a closed one never does", async () => {
  const fake = fakeBin();
  const log = logger();
  const local = await startFirecrawlLocal(config({ FIRECRAWL_LOCAL_BIN: fake.bin }), log);
  if (!local) throw new Error("it didn't start");
  cleanup.push(() => local.close());
  const first = fake.started()[0]?.pid as number;
  process.kill(first, "SIGKILL");
  for (let i = 0; i < 80 && !(fake.started().length === 2 && (await local.healthy())); i++) await Bun.sleep(100);
  expect(await local.healthy()).toBe(true);
  const second = fake.started()[1]?.pid as number;
  expect(second).not.toBe(first);
  expect(log.lines).toContain("firecrawl local stopped: starting it again");

  // Closed while it waits to start again: that start never comes.
  process.kill(second, "SIGKILL");
  for (let i = 0; i < 40 && alive(second); i++) await Bun.sleep(25);
  await local.close();
  await Bun.sleep(1500);
  expect(fake.started()).toHaveLength(2);
  expect(await local.healthy()).toBe(false);
});

test("one that ignores the request to end is killed", async () => {
  const fake = fakeBin("stubborn");
  const local = await startFirecrawlLocal(config({ FIRECRAWL_LOCAL_BIN: fake.bin }), logger());
  const pid = fake.started()[0]?.pid as number;
  expect(alive(pid)).toBe(true);
  await local?.close();
  expect(alive(pid)).toBe(false);
}, 10_000);

test("one that never answers is ended, and the server goes on without it", async () => {
  const fake = fakeBin("deaf");
  const log = logger();
  expect(await startFirecrawlLocal(config({ FIRECRAWL_LOCAL_BIN: fake.bin }), log)).toBeNull();
  expect(log.lines).toEqual(["firecrawl local didn't start"]);
  expect(alive(fake.started()[0]?.pid as number)).toBe(false);
}, 20_000);

test("the Chromium: the one set, else the Doug's browser's, else one on the PATH", () => {
  const fake = fakeBin();
  expect(findFirecrawlChrome(fake.bin)).toBe(fake.bin);
  const which = spyOn(Bun, "which").mockImplementation((name) => (name === "chromium" ? "/x/chromium" : null));
  const env = { own: process.env.FIRECRAWL_CHROME_PATH, doug: process.env.AGENT_BROWSER_EXECUTABLE_PATH };
  cleanup.push(() => {
    which.mockRestore();
    if (env.own === undefined) delete process.env.FIRECRAWL_CHROME_PATH;
    else process.env.FIRECRAWL_CHROME_PATH = env.own;
    if (env.doug === undefined) delete process.env.AGENT_BROWSER_EXECUTABLE_PATH;
    else process.env.AGENT_BROWSER_EXECUTABLE_PATH = env.doug;
  });
  delete process.env.FIRECRAWL_CHROME_PATH;
  process.env.AGENT_BROWSER_EXECUTABLE_PATH = fake.bin;
  expect(findFirecrawlChrome("/nowhere/chrome")).toBe(fake.bin);
  delete process.env.AGENT_BROWSER_EXECUTABLE_PATH;
  expect(findFirecrawlChrome()).toBe("/x/chromium");
});

test("a free port is free, and a taken one is refused", async () => {
  expect(await freePort()).toBeGreaterThan(0);
  const taken = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("") });
  cleanup.push(() => taken.stop(true));
  expect(freePort(taken.port)).rejects.toThrow();
});

test("the instance says whether agents have it", async () => {
  const on = await createTestServer({ firecrawlLocal: { url: "http://127.0.0.1:4567" } });
  cleanup.push(() => on.close());
  const answer = await (await on.app.request("/api/instance")).json();
  expect(answer).toMatchObject({ firecrawlLocal: true });
  // Whether, never where.
  expect(JSON.stringify(answer)).not.toContain("4567");
  const off = await createTestServer();
  cleanup.push(() => off.close());
  expect(await (await off.app.request("/api/instance")).json()).toMatchObject({ firecrawlLocal: false });
}, 30_000);

test("the image builds the pinned release and starts its Chromium without a sandbox", async () => {
  const dockerfile = await Bun.file(path.join(import.meta.dir, "../../../Dockerfile")).text();
  expect(dockerfile).toContain("cargo install firecrawl-local --version 0.1.1 --locked");
  expect(dockerfile).toContain(
    "COPY --from=firecrawl-local /usr/local/cargo/bin/firecrawl-local /usr/local/bin/firecrawl-local",
  );
  expect(dockerfile).toContain("ENV FIRECRAWL_CHROME_PATH=/usr/local/bin/firecrawl-chromium");
});

test("its home is in the system's temporary folder, and on Windows so are its per-user folders", () => {
  const secrets = { DATABASE_URL: "postgres://secret", FIRECRAWL_API_KEY: "fc-secret", PATH: "/usr/bin" };
  expect(
    firecrawlLocalEnv({ chrome: null, cloud: "off" }, { platform: "darwin", env: secrets, tmp: "/var/t" }),
  ).toEqual({ PATH: "/usr/bin", HOME: "/var/t/dougbot-firecrawl-local", TMPDIR: "/var/t", FIRECRAWL_CLOUD: "off" });
  const tmp = "C:\\Users\\ana\\AppData\\Local\\Temp";
  const home = `${tmp}\\dougbot-firecrawl-local`;
  const win = firecrawlLocalEnv(
    { chrome: "C:\\Chrome\\chrome.exe", cloud: "auto" },
    {
      platform: "win32",
      tmp,
      env: { ...secrets, Path: "C:\\Windows", SystemRoot: "C:\\Windows", ComSpec: "C:\\Windows\\cmd.exe" },
    },
  );
  expect(win).toEqual({
    PATH: "/usr/bin",
    HOME: home,
    TMPDIR: tmp,
    FIRECRAWL_CLOUD: "auto",
    FIRECRAWL_CHROME_PATH: "C:\\Chrome\\chrome.exe",
    USERPROFILE: home,
    LOCALAPPDATA: `${home}\\AppData\\Local`,
    TEMP: tmp,
    TMP: tmp,
    SYSTEMROOT: "C:\\Windows",
    COMSPEC: "C:\\Windows\\cmd.exe",
  });
  expect(Object.values(win)).not.toContain("fc-secret");
});

test("the program: the PATH, a copy beside the running program, the image's, then cargo's (.exe on Windows)", () => {
  const on = (files: string[], programs: Record<string, string> = {}, platform: NodeJS.Platform = "linux") => ({
    platform,
    exists: (file: string) => files.includes(file),
    which: (name: string) => programs[name] ?? null,
  });
  const mac = { execPath: "/Applications/DougBot.app/Contents/Resources/bin/agentes-runner", argv1: undefined };
  expect(
    findFirecrawlLocal(undefined, {
      ...mac,
      homeDir: "/Users/ana",
      ...on(["/Applications/DougBot.app/Contents/Resources/bin/firecrawl-local"], {}, "darwin"),
    }),
  ).toBe("/Applications/DougBot.app/Contents/Resources/bin/firecrawl-local");
  expect(
    findFirecrawlLocal(undefined, {
      ...mac,
      homeDir: "/Users/ana",
      ...on(
        ["/Users/ana/.cargo/bin/firecrawl-local"],
        { "firecrawl-local": "/opt/homebrew/bin/firecrawl-local" },
        "darwin",
      ),
    }),
  ).toBe("/opt/homebrew/bin/firecrawl-local");
  expect(
    findFirecrawlLocal(undefined, {
      ...mac,
      homeDir: "/Users/ana",
      ...on(["/Users/ana/.cargo/bin/firecrawl-local"], {}, "darwin"),
    }),
  ).toBe("/Users/ana/.cargo/bin/firecrawl-local");
  expect(
    findFirecrawlLocal(undefined, {
      execPath: "/usr/local/bin/bun",
      argv1: undefined,
      homeDir: "/root",
      ...on(["/usr/local/bin/firecrawl-local"]),
    }),
  ).toBe("/usr/local/bin/firecrawl-local");
  expect(
    findFirecrawlLocal(undefined, {
      execPath: "C:\\bun\\bun.exe",
      argv1: undefined,
      homeDir: "C:\\Users\\ana",
      ...on(["C:\\Users\\ana\\.cargo\\bin\\firecrawl-local.exe"], {}, "win32"),
    }),
  ).toBe("C:\\Users\\ana\\.cargo\\bin\\firecrawl-local.exe");
  expect(findFirecrawlLocal(undefined, { execPath: "/x/bun", argv1: undefined, homeDir: "/h", ...on([]) })).toBeNull();
});
