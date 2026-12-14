/**
 * `agentes-server`: TALOS with nothing else to install (native mode, ADR 0060 §2). One program
 * whose database is embedded SQLite (`DATABASE_URL=sqlite:///<file>`), keeping everything in one
 * folder, `--data` (`~/.agentes` by default):
 *
 *   .env             the settings, mode 600; variables already in the environment win over it
 *   data/talos.db  the database
 *   files/           uploaded files (FILES_DIR)
 *   logs/server.log  the log, 5 MB × 3
 *   server.lock      the pid of the one process using the folder
 *   server.json      written once it listens, removed when it stops
 *
 * It listens on 127.0.0.1 only and answers only its own addresses (`ownHostsOnly`).
 */
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import { join, resolve, win32 } from "node:path";
import { format, parseArgs } from "node:util";
import { exeName, sidecarDirs } from "@talos/adapters";
import { loadConfig } from "@talos/config";
import { createDatabase, openSqliteDatabase, sqliteUrl } from "@talos/db";
import { passwordLinkByEmail, passwordLinkNobody, passwordLinkNote } from "@talos/engine/password-link";
import { INSTALL_DOCS_URL } from "@talos/i18n/help";
import { envEntries, upsertEnv } from "@talos/setup/src/lib";
import { expandHome } from "../runner/config";
import { acquireLock, type LockResult } from "../runner/lock";
import { RotatingFile } from "../runner/logfile";
import {
  removeUserService,
  type ServiceDefinition,
  startLaunchAgent,
  startUserUnit,
  systemdUnitText,
  systemdUserAvailable,
  userServiceStatus,
} from "../runner/service";
import { createLogger } from "./logger";
import { EXIT_OTHER_BUILD, prepareDatabase, startServer } from "./start";
import { printTelemetry } from "./telemetry";
import { version } from "./version";

export const EXIT = { ok: 0, error: 1, locked: 3, upgrade: 4, port: 5, otherBuild: EXIT_OTHER_BUILD } as const;
/** The ports a new folder may take, first free one first; not 3000, which the Docker install and dev tools use. */
export const NATIVE_PORTS = { first: 4310, last: 4329 } as const;
const LOCK_FILE = "server.lock";

/**
 * The installed package around this file: `<package>/server/lib/native.js` once bundled, next to
 * `<package>/web` and `<package>/bin/agentes-server` (`scripts/native-package.ts`).
 */
const PACKAGE = resolve(import.meta.dir, "..", "..");

const USAGE = `agentes-server ${version}: TALOS on this computer, with its database built in.

Usage:
  agentes-server [--data <folder>] [--until-stdin-ends]
      Runs TALOS until it's stopped (Ctrl-C, or the end of stdin with --until-stdin-ends).
      The folder (default ~/.agentes) keeps everything. A new one gets its settings, in .env, the
      first time.
  agentes-server migrate [--data <folder>]
      Updates the database to this version, then exits.
  agentes-server db dump [--data <folder>] [--out <file>]
      A binary copy of the SQLite database (to the screen without --out).
  agentes-server db restore [--data <folder>] --in <file>
      Puts a copied SQLite database into a folder with no database yet.
  agentes-server db check [--data <folder>]
      Opens the database and prints what wrote it.
  agentes-server telemetry [--data <folder>]
      Prints the next anonymous usage report, exactly, and sends nothing. TELEMETRY=off in the
      folder's .env turns the report off.
  agentes-server password-link <email> [--data <folder>]
      Prints a link that sets a new password for that account, once, within an hour, for
      whoever forgot theirs on a server that sends no email. Stop the server first.
  agentes-server version
  agentes-server service install|uninstall|status [--data <folder>]
      Starts it with this computer: at login on macOS, and from boot on Linux.

Exit codes: 0 stopped, 1 an error, 3 another agentes-server uses the folder, 4 the database needs
4 reserved for upgrades of older builds, 5 the port is taken,
6 another build (such as agentes.chat) migrated the database, so this one never opens it.`;

/** What a data folder holds. */
export function nativeFiles(dir: string) {
  return {
    env: join(dir, ".env"),
    db: join(dir, "data", "talos.db"),
    files: join(dir, "files"),
    log: join(dir, "logs", "server.log"),
    ready: join(dir, "server.json"),
  };
}

const ENV_HEADER = `# TALOS on this computer, with its database built in (agentes-server). The guide:
# ${INSTALL_DOCS_URL}. TALOS_SECRET encrypts the keys stored in the database: it
# travels with the folder in a backup, and changing it makes them unreadable.
`;

/** Whether something already answers on 127.0.0.1:<port>. */
async function portTaken(port: number): Promise<boolean> {
  try {
    const socket = await Bun.connect({ hostname: "127.0.0.1", port, socket: { data() {} } });
    socket.end();
    return true;
  } catch {
    return false;
  }
}

async function firstFreePort(): Promise<number> {
  for (let port = NATIVE_PORTS.first; port <= NATIVE_PORTS.last; port++) if (!(await portTaken(port))) return port;
  return NATIVE_PORTS.first;
}

/**
 * The settings of the folder: its `.env` (made the first time, with a new secret and a free port),
 * under whatever the environment already sets, then what native mode is: the database and the files
 * in the folder, and only this computer's loopback. `sidecars`: where the running program is, for tests
 * (`nativeSidecars`).
 */
export async function nativeEnv(
  dir: string,
  env: NodeJS.ProcessEnv = process.env,
  sidecars?: Parameters<typeof nativeSidecars>[1],
) {
  const files = nativeFiles(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  if (!existsSync(files.env)) {
    const entries = {
      TALOS_SECRET: randomBytes(48).toString("base64"),
      PORT: env.PORT ?? String(await firstFreePort()),
    };
    writeFileSync(files.env, upsertEnv(ENV_HEADER, entries), { mode: 0o600, flag: "wx" });
  }
  for (const [key, value] of envEntries(readFileSync(files.env, "utf8"))) env[key] ??= value;
  env.PORT ??= String(NATIVE_PORTS.first);
  env.PUBLIC_URL ??= `http://127.0.0.1:${env.PORT}`;
  env.INSTALL_MODE ??= "native";
  env.WEB_DIR ??= join(PACKAGE, "web");
  mkdirSync(join(dir, "data"), { recursive: true, mode: 0o700 });
  env.DATABASE_URL = sqliteUrl(files.db);
  env.FILES_DIR = files.files;
  env.HOST = "127.0.0.1";
  env.NODE_ENV = "production";
  nativeSidecars(env, sidecars);
  return { port: Number(env.PORT), publicUrl: env.PUBLIC_URL };
}

/**
 * What native mode turns on by itself on every system: Firecrawl Local (off with a log line when its program isn't
 * here, docs/adr/doug-0113-firecrawl-local.md), the Doug's browser's folder in Windows' own temporary folder, and the
 * programs a package or the desktop app carries in a `bin/` beside the running program (`agent-browser`,
 * `firecrawl-local`, ffmpeg): that folder goes first on the PATH and each one found is named. What the folder's
 * `.env` or the environment already says wins.
 */
export function nativeSidecars(
  env: NodeJS.ProcessEnv,
  sources: {
    platform?: NodeJS.Platform;
    execPath?: string;
    argv1?: string | undefined;
    exists?: (file: string) => boolean;
    tmp?: string;
  } = {},
): void {
  const platform = sources.platform ?? process.platform;
  const exists = sources.exists ?? existsSync;
  const p = platform === "win32" ? win32 : { join };
  env.FIRECRAWL_LOCAL ??= "on";
  if (platform === "win32") env.SERVER_BROWSER_DIR ??= p.join(sources.tmp ?? os.tmpdir(), "dougbot-browser");
  const dirs = sidecarDirs({
    platform,
    execPath: sources.execPath ?? process.execPath,
    argv1: "argv1" in sources ? sources.argv1 : process.argv[1],
  });
  let folder: string | null = null;
  const found = (name: string) => {
    for (const dir of dirs) {
      const file = p.join(dir, exeName(name, platform));
      if (!exists(file)) continue;
      folder ??= dir;
      return file;
    }
    return null;
  };
  const browser = found("agent-browser");
  const firecrawl = found("firecrawl-local");
  const ffmpeg = found("ffmpeg");
  if (browser) env.SERVER_BROWSER_BIN ??= browser;
  if (firecrawl) env.FIRECRAWL_LOCAL_BIN ??= firecrawl;
  if (ffmpeg) env.FFMPEG_PATH ??= ffmpeg;
  if (!folder) return;
  const sep = platform === "win32" ? ";" : ":";
  // Windows' environment is case-blind: its PATH is often `Path`.
  const key = platform === "win32" ? (Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH") : "PATH";
  const now = env[key] ?? "";
  if (!now.split(sep).includes(folder)) env[key] = now ? `${folder}${sep}${now}` : folder;
}

/** Everything the console prints also goes to `logs/server.log`. */
function teeLogs(file: string) {
  const log = new RotatingFile(file);
  for (const name of ["log", "info", "warn", "error", "debug"] as const) {
    const print = console[name].bind(console);
    console[name] = (...args: unknown[]) => {
      print(...args);
      try {
        log.append(`${format(...args)}\n`);
      } catch {
        // a full disk never stops the server
      }
    };
  }
}

function writeAtomic(file: string, text: string) {
  writeFileSync(`${file}.tmp`, text, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

const fail = (code: number, message: string) => {
  console.error(message);
  return code;
};

/**
 * One process per folder; released when this one exits. Then the folder as the last command left it: a
 * restore stopped between moving the old database aside and putting the new one in its place is finished.
 */
function lockFolder(dir: string): LockResult {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = acquireLock(dir, "server", { file: LOCK_FILE });
  if (!lock.ok) return lock;
  process.once("exit", lock.release);
  return lock;
}

const lockedMessage = (dir: string, pid: number) =>
  `Another agentes-server is using ${dir} (pid ${pid}). Stop it first, or use another folder (--data).`;

const PARENT_CHECK_MS = 2000;

/** Whether a process still runs (one we may not signal still does). */
function parentAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * `--until-stdin-ends` (the desktop app on Windows, which has no SIGTERM): the end of stdin stops the server the
 * way SIGTERM does. The app closes it to stop the server, and it closes by itself when the app ends any other
 * way, so the server never outlives it. An end before the server is up stops it once it is.
 */
function stopWhenStdinEnds(): { up: () => void } {
  let ended = false;
  let up = false;
  const end = () => {
    if (ended) return;
    ended = true;
    if (up) process.emit("SIGTERM");
  };
  process.stdin.on("end", end).on("close", end).on("error", end);
  process.stdin.resume();
  // The app that started it gone without its pipe closing here (seen on Windows: the server outlived the app and
  // held the folder, so the next app's server couldn't start): its parent's end is the same request.
  const parent = process.ppid;
  if (parent > 1) {
    setInterval(() => {
      if (!parentAlive(parent)) end();
    }, PARENT_CHECK_MS).unref();
  }
  return {
    up: () => {
      up = true;
      if (ended) process.emit("SIGTERM");
    },
  };
}

/** `agentes-server [--data <dir>]`: runs until SIGTERM or SIGINT (`startServer` drains and exits). */
async function run(dir: string, untilStdinEnds = false): Promise<number> {
  const stdin = untilStdinEnds ? stopWhenStdinEnds() : null;
  const files = nativeFiles(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // From the start: a service's own output may go nowhere (launchd), and this says why it stopped.
  teeLogs(files.log);
  const lock = lockFolder(dir);
  if (!lock.ok) return fail(EXIT.locked, lockedMessage(dir, lock.holder.pid));
  const { port, publicUrl } = await nativeEnv(dir);
  if (Number.isInteger(port) && (await portTaken(port))) {
    return fail(EXIT.port, `Port ${port} is taken on this computer. Set another PORT in ${files.env}.`);
  }
  try {
    await startServer({ edition: "selfhost", ownHostsOnly: true });
  } catch (error) {
    if ((error as { code?: string }).code === "EADDRINUSE") return fail(EXIT.port, `Port ${port} is taken.`);
    return fail(EXIT.error, `TALOS didn't start: ${error instanceof Error ? error.message : String(error)}`);
  }
  process.once("exit", () => rmSync(files.ready, { force: true }));
  writeAtomic(
    files.ready,
    `${JSON.stringify({
      pid: process.pid,
      version,
      url: `http://127.0.0.1:${port}`,
      publicUrl,
      startedAt: new Date().toISOString(),
      storage: "sqlite",
    })}\n`,
  );
  stdin?.up();
  // Until a signal: startServer stops the server and exits.
  return new Promise<number>(() => {});
}

async function migrate(dir: string): Promise<number> {
  const lock = lockFolder(dir);
  if (!lock.ok) return fail(EXIT.locked, lockedMessage(dir, lock.holder.pid));
  await nativeEnv(dir);
  const database = createDatabase({ url: process.env.DATABASE_URL ?? "", poolMax: 1 });
  try {
    await prepareDatabase(database, createLogger("warn"));
  } finally {
    await database.close();
  }
  return EXIT.ok;
}

async function dump(dir: string, out: string | undefined): Promise<number> {
  const lock = lockFolder(dir);
  if (!lock.ok) return fail(EXIT.locked, lockedMessage(dir, lock.holder.pid));
  const { db } = nativeFiles(dir);
  if (!existsSync(db)) return fail(EXIT.error, `There is no database in ${dir} yet.`);
  const handle = openSqliteDatabase(db);
  try {
    handle.sqlite.exec("pragma wal_checkpoint(truncate)");
  } finally {
    await handle.close();
  }
  if (out) {
    copyFileSync(db, resolve(out));
    if (process.platform !== "win32") chmodSync(resolve(out), 0o600);
  } else await Bun.write(Bun.stdout, readFileSync(db));
  return EXIT.ok;
}

/** Into a folder with no database yet. A database this version can open is never written over. */
async function restore(dir: string, input: string): Promise<number> {
  const lock = lockFolder(dir);
  if (!lock.ok) return fail(EXIT.locked, lockedMessage(dir, lock.holder.pid));
  const files = nativeFiles(dir);
  if (existsSync(files.db)) {
    return fail(EXIT.error, `${files.db} already holds a database. Restore into a new folder (--data) instead.`);
  }
  mkdirSync(join(dir, "data"), { recursive: true, mode: 0o700 });
  copyFileSync(resolve(input), files.db);
  if (process.platform !== "win32") chmodSync(files.db, 0o600);
  try {
    const handle = openSqliteDatabase(files.db);
    try {
      await handle.ping();
    } finally {
      await handle.close();
    }
  } catch (error) {
    rmSync(files.db, { force: true });
    rmSync(`${files.db}-wal`, { force: true });
    rmSync(`${files.db}-shm`, { force: true });
    return fail(
      EXIT.error,
      `That file isn't a SQLite database TALOS can open: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return EXIT.ok;
}

async function check(dir: string): Promise<number> {
  const lock = lockFolder(dir);
  if (!lock.ok) return fail(EXIT.locked, lockedMessage(dir, lock.holder.pid));
  const { db } = nativeFiles(dir);
  if (!existsSync(db)) {
    console.log(JSON.stringify({ ok: false, error: `There is no database in ${dir} yet.` }));
    return EXIT.error;
  }
  const handle = openSqliteDatabase(db);
  try {
    await handle.ping();
  } finally {
    await handle.close();
  }
  console.log(JSON.stringify({ ok: true, storage: "sqlite" }));
  return EXIT.ok;
}

/** `agentes-server telemetry`: the next usage report on stdout, as `main.ts telemetry` prints it; sends nothing. */
async function telemetry(dir: string): Promise<number> {
  const lock = lockFolder(dir);
  if (!lock.ok) return fail(EXIT.locked, lockedMessage(dir, lock.holder.pid));
  if (!existsSync(nativeFiles(dir).db)) return fail(EXIT.error, `There is no database in ${dir} yet.`);
  await nativeEnv(dir);
  const config = loadConfig();
  const database = createDatabase({ url: config.DATABASE_URL, poolMax: 1 });
  try {
    await printTelemetry(database.db, config);
  } finally {
    await database.close();
  }
  // Once stdout has drained: a piped report arrives whole.
  await new Promise((done) => process.stdout.write("", done));
  return EXIT.ok;
}

/**
 * `agentes-server password-link <email>` (ADR 0158): a new-password link for that account, printed. With the server
 * stopped: its database is the folder's, and only one process opens it.
 */
async function passwordLink(dir: string, email: string): Promise<number> {
  const lock = lockFolder(dir);
  if (!lock.ok) return fail(EXIT.locked, lockedMessage(dir, lock.holder.pid));
  if (!existsSync(nativeFiles(dir).db)) return fail(EXIT.error, `There is no database in ${dir} yet.`);
  await nativeEnv(dir);
  const config = loadConfig();
  const database = createDatabase({ url: config.DATABASE_URL, poolMax: 1 });
  try {
    const link = await passwordLinkByEmail(database.db, config.PUBLIC_URL, email);
    if (!link) return fail(EXIT.error, passwordLinkNobody(email));
    console.log(link.url);
    console.error(passwordLinkNote(link, link.locale));
  } finally {
    await database.close();
  }
  await new Promise((done) => process.stdout.write("", done));
  return EXIT.ok;
}

/** The server as a background service of the person's own account (never root). */
export function serviceDefinition(dir: string, manager: "systemd" | "launchd"): ServiceDefinition {
  return {
    unit: "agentes-server",
    label: "chat.agentes.server",
    description: "TALOS",
    program: [join(PACKAGE, "bin", "agentes-server")],
    args: ["--data", dir],
    env: [[SERVICE_ENV, manager]],
    // Stopped on purpose or one another build migrated: starting again
    // can't help. A folder or a port in use can free up, so those start again.
    finalExits: [EXIT.ok, ...FINAL_EXITS],
  };
}

/** Exit codes after which a service isn't started again. */
const FINAL_EXITS: number[] = [EXIT.upgrade, EXIT.otherBuild];
/** Set in the service's environment: which system starts it. */
const SERVICE_ENV = "AGENTES_SERVER_SERVICE";

/** launchd starts a service again after any exit but 0, so under it a final exit is 0 (its message is in the log). */
const serviceExit = (code: number) =>
  process.env[SERVICE_ENV] === "launchd" && FINAL_EXITS.includes(code) ? EXIT.ok : code;

function service(action: string | undefined, dir: string): number {
  const d = serviceDefinition(dir, process.platform === "darwin" ? "launchd" : "systemd");
  const print = (line: string) => console.log(line);
  if (process.platform !== "linux" && process.platform !== "darwin") {
    return fail(EXIT.error, "agentes-server runs as a service on macOS and Linux.");
  }
  if (action === "status") {
    print(userServiceStatus(d) ?? "Not installed.");
    return EXIT.ok;
  }
  if (action === "uninstall") {
    print(`Removed ${removeUserService(d)}.`);
    return EXIT.ok;
  }
  if (action !== "install") return fail(EXIT.error, USAGE);
  const [launcher = ""] = d.program;
  if (!existsSync(launcher)) return fail(EXIT.error, `Install TALOS first: ${launcher} isn't there.`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (process.platform === "darwin") {
    if (!startLaunchAgent(d, { print })) return EXIT.error;
    print(`TALOS starts at login now. Its log: ${nativeFiles(dir).log}`);
    return EXIT.ok;
  }
  if (!systemdUserAvailable()) {
    return fail(EXIT.error, `systemd's user manager isn't running here. Start it yourself: ${launcher} --data ${dir}`);
  }
  if (!startUserUnit(d.unit, systemdUnitText(d, "default.target"), { print })) return EXIT.error;
  // Without it, systemd stops the person's services when they log out, and starts them only at their login.
  const user = os.userInfo().username;
  const linger = Bun.spawnSync(["loginctl", "enable-linger", user], { stdout: "ignore", stderr: "ignore" });
  print(`TALOS starts with this computer now. Its log: ${nativeFiles(dir).log}`);
  if (linger.exitCode !== 0) print(`To keep it running after you log out, run as root: loginctl enable-linger ${user}`);
  return EXIT.ok;
}

/** What the launcher and the desktop app run (`server/native.js`): the command's exit code. */
export async function main(argv: string[]): Promise<number> {
  return serviceExit(await runCommand(argv));
}

async function runCommand(argv: string[]): Promise<number> {
  let parsed: ReturnType<typeof parseCommand>;
  try {
    parsed = parseCommand(argv);
  } catch (error) {
    return fail(EXIT.error, `${(error as Error).message}\n\n${USAGE}`);
  }
  const { command, values } = parsed;
  const dir = expandHome(values.data ?? "~/.agentes");
  try {
    switch (command.join(" ")) {
      case "":
        return await run(dir, values["until-stdin-ends"] === true);
      case "migrate":
        return await migrate(dir);
      case "db dump":
        return await dump(dir, values.out);
      case "db restore":
        return values.in ? await restore(dir, values.in) : fail(EXIT.error, "db restore needs --in <file>.");
      case "db check":
        return await check(dir);
      case "telemetry":
        return await telemetry(dir);
      case "version":
        console.log(JSON.stringify({ version, storage: "sqlite" }));
        return EXIT.ok;
      case "help":
        console.log(USAGE);
        return EXIT.ok;
      default:
        if (command[0] === "service" && command.length <= 2) return service(command[1], dir);
        if (command[0] === "password-link" && command.length === 2) return await passwordLink(dir, command[1] ?? "");
        return fail(EXIT.error, USAGE);
    }
  } catch (error) {
    return fail(EXIT.error, error instanceof Error ? error.message : String(error));
  }
}

function parseCommand(argv: string[]) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      data: { type: "string" },
      out: { type: "string" },
      in: { type: "string" },
      help: { type: "boolean", short: "h" },
      "until-stdin-ends": { type: "boolean" },
    },
  });
  return { command: values.help ? ["help"] : positionals, values };
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
