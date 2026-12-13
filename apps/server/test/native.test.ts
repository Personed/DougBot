import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { deriveSecret } from "@talos/engine/crypto";
import { launchdPlistText, systemdUnitText } from "../runner/service";
import { serviceDefinition } from "../src/native";
import { version } from "../src/version";

/**
 * `agentes-server` as people run it: a real process on a folder of its own, its database built in.
 * Each start migrates the folder on SQLite, so the steps share one folder and run in order.
 */

const NATIVE = join(import.meta.dir, "../src/native.ts");
let root = "";
let data = "";
let port = 0;
let url = "";
beforeAll(() => {
  root = mkdtempSync(join(os.tmpdir(), "agentes-native-"));
  data = join(root, "data");
  port = freePort();
  url = `http://127.0.0.1:${port}`;
});
const children: Bun.Subprocess[] = [];
afterAll(async () => {
  for (const child of children) child.kill("SIGKILL");
  await Promise.all(children.map((child) => child.exited));
  rmSync(root, { recursive: true, force: true });
});

function freePort(): number {
  const probe = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const found = probe.port ?? 0;
  void probe.stop(true);
  return found;
}

function start(dir = data, env: Record<string, string> = {}) {
  const child = Bun.spawn([process.execPath, NATIVE, "--data", dir], {
    env: { ...process.env, PORT: String(port), WEB_DIR: join(root, "no-web"), ...env },
    stdout: "ignore",
    stderr: "pipe",
  });
  children.push(child);
  return { child, stderr: () => new Response(child.stderr).text() };
}

async function healthy(base = url, timeoutMs = 60_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const res = await fetch(`${base}/api/health`).catch(() => null);
    if (res?.ok) return (await res.json()) as { status: string; database: string };
    await Bun.sleep(250);
  }
  throw new Error("the server didn't answer /api/health");
}

async function stop(child: ReturnType<typeof start>["child"]) {
  child.kill("SIGTERM");
  return child.exited;
}

/** The status and `Location` of a GET with this Host, over a plain socket (fetch sets its own Host). */
async function getWithHost(host: string, path = "/api/health", accept = "*/*") {
  let text = "";
  const done = Promise.withResolvers<void>();
  const socket = await Bun.connect({
    hostname: "127.0.0.1",
    port,
    socket: {
      data(_s, chunk) {
        text += Buffer.from(chunk).toString();
        if (text.includes("\r\n\r\n")) done.resolve();
      },
      close: () => done.resolve(),
    },
  });
  socket.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nAccept: ${accept}\r\nConnection: close\r\n\r\n`);
  await done.promise;
  socket.end();
  return { status: Number(text.split(" ")[1]), location: /^location: (.*)$/im.exec(text)?.[1]?.trim() ?? null };
}

/** `agentes-server <args> --data <dir>` to its end. */
async function command(args: string[], dir = data, env: Record<string, string> = {}) {
  const child = Bun.spawn([process.execPath, NATIVE, ...args, "--data", dir], {
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, out, err };
}

let cookie = "";
const call = async (path: string, init: { json?: unknown; headers?: Record<string, string> } = {}) => {
  const headers = new Headers({ origin: url, ...init.headers });
  if (cookie) headers.set("cookie", cookie);
  if (init.json !== undefined) headers.set("content-type", "application/json");
  const res = await fetch(`${url}${path}`, {
    method: init.json === undefined ? "GET" : "POST",
    headers,
    body: init.json === undefined ? undefined : JSON.stringify(init.json),
  });
  const set = res.headers.getSetCookie().map((c) => c.split(";")[0]);
  if (set.length > 0) cookie = set.join("; ");
  return res;
};

test("a new folder: it starts, migrates and answers only on its own loopback address", async () => {
  const server = start();
  const health = await healthy();
  expect(health).toMatchObject({ status: "ok", database: "ok" });
  // The folder it made: private, its settings generated once, and what wrote the database.
  expect(statSync(data).mode & 0o777).toBe(0o700);
  expect(statSync(join(data, ".env")).mode & 0o777).toBe(0o600);
  const env = readFileSync(join(data, ".env"), "utf8");
  expect(env).toMatch(/^TALOS_SECRET=\S{40,}$/m);
  expect(env).toContain(`PORT=${port}`);
  expect(existsSync(join(data, "data", "talos.db"))).toBe(true);
  expect(JSON.parse(readFileSync(join(data, "server.json"), "utf8"))).toMatchObject({
    pid: server.child.pid,
    url,
    publicUrl: url,
    storage: "sqlite",
  });
  expect(readFileSync(join(data, "logs", "server.log"), "utf8")).toContain('"msg":"listening"');

  expect((await getWithHost(`127.0.0.1:${port}`)).status).toBe(200);
  expect((await getWithHost(`localhost:${port}`)).status).toBe(200);
  // A page opened at its other name goes to PUBLIC_URL, the one origin sign-in and saving accept.
  expect(await getWithHost(`localhost:${port}`, "/owner?from=typed", "text/html,*/*")).toEqual({
    status: 302,
    location: `${url}/owner?from=typed`,
  });
  expect((await getWithHost(`127.0.0.1:${port}`, "/owner", "text/html,*/*")).location).toBeNull();
  // A web page whose own name points at 127.0.0.1 (DNS rebinding) gets nothing.
  expect((await getWithHost(`attacker.example:${port}`)).status).toBe(421);
  expect((await getWithHost(`attacker.example:${port}`, "/", "text/html")).status).toBe(421);
  // Only loopback listens: this computer's other addresses refuse the connection.
  const lan = Object.values(os.networkInterfaces())
    .flat()
    .find((a) => a && a.family === "IPv4" && !a.internal);
  if (lan) expect(await fetch(`http://${lan.address}:${port}/api/health`).catch(() => null)).toBeNull();

  // The first account owns the installation after proving the setup token derived from the folder's secret.
  const secret = /^TALOS_SECRET=(\S+)$/m.exec(env)?.[1] ?? "";
  const signUp = await call("/api/auth/sign-up/email", {
    json: { name: "Ana", email: "ana@example.com", password: "correct horse battery" },
    headers: { "x-talos-owner-token": deriveSecret(secret, "owner-setup") },
  });
  expect(signUp.status).toBe(200);
  const org = await call("/api/app/organizations", { json: { name: "Acme" } });
  expect(org.status).toBe(201);

  // One server per folder: a second one says who holds it and exits 3.
  const second = start();
  expect(await second.child.exited).toBe(3);
  expect(await second.stderr()).toContain(`pid ${server.child.pid}`);

  expect(await stop(server.child)).toBe(0);
  expect(existsSync(join(data, "server.json"))).toBe(false);
  expect(existsSync(join(data, "server.lock"))).toBe(false);
}, 120_000);

test("the data survives a restart, and a lock whose process is gone is taken over", async () => {
  // A crash leaves its lock behind: the pid of a process that has exited.
  const gone = Bun.spawn(["true"]);
  await gone.exited;
  writeFileSync(join(data, "server.lock"), JSON.stringify({ pid: gone.pid, mode: "server", startedAt: "" }));
  expect(JSON.parse((await command(["db", "check"])).out)).toMatchObject({ ok: true });
  // A power cut leaves one whose pid another process has after the restart (here, the system's first).
  writeFileSync(
    join(data, "server.lock"),
    JSON.stringify({ pid: 1, mode: "server", startedAt: "2026-10-20T08:00:00.000Z", boot: "an-earlier-boot" }),
  );
  const server = start();
  await healthy();
  const me = await call("/api/app/me");
  expect(me.status).toBe(200);
  const body = (await me.json()) as { user: { email: string }; organizations: { name: string }[] };
  expect(body.user.email).toBe("ana@example.com");
  expect(body.organizations.map((o) => o.name)).toEqual(["Acme"]);
  expect(await stop(server.child)).toBe(0);
}, 120_000);

test("a taken port exits 5", async () => {
  const other = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response("not agentes.chat") });
  try {
    const taken = start();
    expect(await taken.child.exited).toBe(5);
    expect(await taken.stderr()).toContain(`Port ${port} is taken`);
  } finally {
    await other.stop(true);
  }
}, 60_000);

test("db check, dump, and restore", async () => {
  const run = (...args: string[]) => command(args);
  expect(JSON.parse((await run("db", "check")).out)).toEqual({ ok: true, storage: "sqlite" });
  const dumpFile = join(root, "dump.db");
  expect((await run("db", "dump", "--out", dumpFile)).code).toBe(0);
  expect(statSync(dumpFile).size).toBeGreaterThan(0);
  if (process.platform !== "win32") expect(statSync(dumpFile).mode & 0o777).toBe(0o600);
  // This version can open it: a restore never writes over it.
  expect((await run("db", "restore", "--in", dumpFile)).code).toBe(1);

  const restored = join(root, "restored");
  expect((await command(["db", "restore", "--in", dumpFile], restored)).code).toBe(0);
  expect((await command(["db", "check"], restored)).code).toBe(0);

  const server = start(restored, { PORT: String(port) });
  await healthy();
  // The installation secret is outside the database backup, so the restored folder signs in again.
  cookie = "";
  const signIn = await call("/api/auth/sign-in/email", {
    json: { email: "ana@example.com", password: "correct horse battery" },
  });
  expect(signIn.status).toBe(200);
  const meResponse = await call("/api/app/me");
  const meText = await meResponse.text();
  if (meResponse.status !== 200) throw new Error(`me failed ${meResponse.status}: ${meText}`);
  const me = JSON.parse(meText) as { organizations: { name: string }[] };
  expect(me.organizations.map((o) => o.name)).toEqual(["Acme"]);
  expect(await stop(server.child)).toBe(0);
}, 120_000);

test("a restore that fails leaves no database behind", async () => {
  const fresh = join(root, "fresh");
  const bad = join(root, "bad.db");
  writeFileSync(bad, "this is not a sqlite database\n");
  expect((await command(["db", "restore", "--in", bad], fresh)).code).toBe(1);
  expect(existsSync(join(fresh, "data", "talos.db"))).toBe(false);
  expect((await command(["db", "check"], fresh)).code).toBe(1);
}, 60_000);

test("telemetry prints the next usage report, sends nothing, and waits while the server runs", async () => {
  const report = await command(["telemetry"]);
  if (report.code !== 0) throw new Error(`telemetry failed ${report.code}: ${report.err}\n${report.out}`);
  expect(report.code).toBe(0);
  expect(JSON.parse(report.out)).toMatchObject({
    report: 1,
    edition: "selfhost",
    install: "native",
    people: { total: 1 },
  });
  expect(report.err).toContain("TELEMETRY=off");
  const off = await command(["telemetry"], data, { TELEMETRY: "off" });
  expect(off.err).toContain("Off (TELEMETRY=off)");
  const server = start();
  await healthy();
  expect((await command(["telemetry"])).code).toBe(3);
  expect(await stop(server.child)).toBe(0);
}, 120_000);

test("as a service it isn't started again after an exit that retrying can't fix", () => {
  // systemd skips the codes; launchd starts again after anything but 0, so the server exits 0 under it.
  expect(systemdUnitText(serviceDefinition("/home/ana/.agentes", "systemd"), "default.target")).toContain(
    "RestartPreventExitStatus=0 4 6",
  );
  expect(launchdPlistText(serviceDefinition("/Users/ana/.agentes", "launchd"))).toContain(
    "<key>AGENTES_SERVER_SERVICE</key>\n    <string>launchd</string>",
  );
});

test("version names what it runs", async () => {
  const child = Bun.spawn([process.execPath, NATIVE, "version"], { stdout: "pipe" });
  const out = JSON.parse(await new Response(child.stdout).text());
  expect(await child.exited).toBe(0);
  expect(out).toMatchObject({ version, storage: "sqlite" });
});
