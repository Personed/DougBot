/**
 * The server here's folder (`~/.agentes`), as `agentes-server` keeps it, and everything the app does to it that
 * needs no running process: its settings (`.env`), its secrets, the copies of the server the app carries (one per
 * app version, the previous one kept so an update that doesn't start goes back), backups, and the erase's order.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { cp, rename, rm } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { basename, join } from "node:path";
import type { Installed } from "../shared/types";

/** The ports a new folder may take (`NATIVE_PORTS`): not 3000, the Docker install's. */
export const PORT_FIRST = 4310;
export const PORT_LAST = 4329;
/** Database copies kept in `backups/` (besides "Back up now"'s, of which the two newest stay too). */
export const KEEP_COPIES = 2;
/** Backups kept, here and in the "Copy to" folder. */
export const KEEP_BACKUPS = 2;
/** The nightly backup's hour, local time. */
export const NIGHTLY_HOUR = "030000";
/** The folder's data, as a backup holds it: database, files, settings. */
export const DATA_PARTS = ["data", "files", ".env"] as const;

/** A data folder, laid out as `agentes-server` keeps it, plus the files only the app writes there. */
export class Folder {
  constructor(readonly path: string) {}
  env = () => join(this.path, ".env");
  ownerKey = () => join(this.path, "owner-key");
  hostToken = () => join(this.path, "host-computer-token");
  /** A terminal install's owner claim, while it waits for its owner (the setup's). */
  claim = () => join(this.path, "owner-claim");
  /** There while a setup makes the database, until its last step is done. */
  pending = () => join(this.path, "setup-pending");
  apps = () => join(this.path, "app");
  copy = (version: string) => join(this.apps(), version);
  current = () => join(this.apps(), "current");
  db = () => join(this.path, "data");
  backups = () => join(this.path, "backups");
  log = () => join(this.path, "logs", "server.log");
  ready = () => join(this.path, "server.json");
  lock = () => join(this.path, "server.lock");
  /** The server's entry in a version's copy. */
  entry = (version: string) => join(this.copy(version), "server", "native.js");
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};
const isDir = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** What `~/.agentes` holds: nothing, the app's own server (its owner key is there), or one installed from the terminal. */
export function installed(folder: Folder): Installed {
  if (isFile(folder.ownerKey())) return "app";
  if (isFile(folder.env()) || isFile(folder.ready())) return "terminal";
  return "none";
}

// ───────────────────────────── settings (.env) ─────────────────────────────

/** One `KEY=value` line as the setup reads it (`export` allowed; quotes taken off; an unquoted ` # …` is a comment). */
export function envLine(line: string): [string, string] | null {
  let rest = line.trimStart();
  if (rest.startsWith("export ")) rest = rest.slice("export ".length).trimStart();
  const eq = rest.indexOf("=");
  if (eq < 0) return null;
  const key = rest.slice(0, eq).trimEnd();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return null;
  const raw = rest.slice(eq + 1).trim();
  const quote = raw[0];
  if ((quote === "'" || quote === '"') && raw.length >= 2 && raw.endsWith(quote)) {
    const inner = raw.slice(1, -1);
    return [key, quote === '"' ? inner.replaceAll('\\"', '"').replaceAll("\\\\", "\\") : inner];
  }
  return [key, (raw.split(" #")[0] ?? "").trimEnd()];
}

export function envGet(text: string, key: string): string | null {
  for (const line of text.split(/\r?\n/)) {
    const entry = envLine(line);
    if (entry && entry[0] === key) return entry[1];
  }
  return null;
}

/** Every value the app writes is plain (`[A-Za-z0-9_@%+=:,./-]`); anything else goes in single quotes. */
export function envValue(value: string): string {
  const flat = value.replace(/[\r\n]/g, "");
  return /^[A-Za-z0-9_@%+=:,./-]*$/.test(flat) ? flat : `'${flat.replaceAll("'", "")}'`;
}

/**
 * Rewrites each key where it first appears, drops its other lines and appends the keys the file lacks; comments and
 * every other line stay.
 */
export function envSet(text: string, entries: ReadonlyArray<readonly [string, string]>): string {
  const written: string[] = [];
  const lines: string[] = [];
  for (const line of text.split("\n")) {
    const parsed = envLine(line);
    const hit = parsed ? entries.find(([key]) => key === parsed[0]) : undefined;
    if (!hit) {
      lines.push(line);
      continue;
    }
    if (!written.includes(hit[0])) {
      written.push(hit[0]);
      lines.push(`${hit[0]}=${envValue(hit[1])}`);
    }
  }
  const missing = entries.filter(([key]) => !written.includes(key));
  if (missing.length > 0) {
    while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    for (const [key, value] of missing) lines.push(`${key}=${envValue(value)}`);
    lines.push("");
  }
  return lines.join("\n");
}

export const readEnv = (folder: Folder): string => {
  try {
    return readFileSync(folder.env(), "utf8");
  } catch {
    return "";
  }
};

export function writeEnv(folder: Folder, entries: ReadonlyArray<readonly [string, string]>): void {
  writePrivate(folder.env(), envSet(readEnv(folder), entries), true);
}

const ENV_HEADER =
  "# TALOS on this computer, run by the TALOS app. Help:\n" +
  "# https://talos.app/docs/run-on-your-computer. AGENTES_SECRET encrypts the keys stored in the database: it\n" +
  "# travels with the folder in a backup, and changing it makes them unreadable.\n";

/** The port the server takes and the address it answers at. */
export function portOf(folder: Folder): number | null {
  const port = Number(envGet(readEnv(folder), "PORT"));
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
}

export const loopbackUrl = (port: number): string => `http://127.0.0.1:${port}`;

// ───────────────────────────── secrets and files ─────────────────────────────

export const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

export function makePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
  if (process.platform !== "win32") chmodSync(dir, 0o700);
}

/** A file only this person may read, written whole (through a temporary file when `replace`), or created once. */
export function writePrivate(path: string, data: string | Uint8Array, replace: boolean): void {
  if (replace) {
    const tmp = `${path}.tmp`;
    rmSync(tmp, { force: true });
    writeFileSync(tmp, data, { flag: "wx", mode: 0o600 });
    renameSync(tmp, path);
  } else {
    writeFileSync(path, data, { flag: "wx", mode: 0o600 });
  }
}

/** The first port of the range nothing listens on. */
export async function freePort(): Promise<number | null> {
  for (let port = PORT_FIRST; port <= PORT_LAST; port += 1) if (await portFree(port)) return port;
  return null;
}

/**
 * Free as the server judges it (it exits 5 when something answers on 127.0.0.1 there), and bindable. A bind alone
 * isn't enough: on a Mac, a bind of 127.0.0.1 succeeds beside another program's `*:port` or `[::]:port`, so what
 * answers is asked once the bind is let go.
 */
export async function portFree(port: number): Promise<boolean> {
  const bound = await new Promise<boolean>((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
  if (!bound) return false;
  return new Promise<boolean>((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    const timer = setTimeout(() => done(true), 500);
    const done = (free: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(free);
    };
    socket.once("connect", () => done(false));
    socket.once("error", () => done(true));
  });
}

/** `TELEMETRY` as the server reads it (a boolean string, on when unset). */
export function telemetryOn(value: string | null): boolean {
  return !(value !== null && ["off", "false", "0", "no", "n", "disabled"].includes(value.trim().toLowerCase()));
}

/**
 * Makes the folder and its settings the first time (the secrets, a free port, the address), and keeps the person's
 * usage choice and the install's kind in `.env` every time. Never replaces a secret it already has.
 */
export async function prepare(folder: Folder, usage: boolean, pickPort: () => Promise<number | null>): Promise<void> {
  makePrivateDir(folder.path);
  if (!existsSync(folder.ownerKey())) {
    writePrivate(folder.ownerKey(), randomBytes(32).toString("base64url"), false);
  }
  if (!existsSync(folder.hostToken())) {
    writePrivate(folder.hostToken(), randomBytes(48).toString("base64"), false);
  }
  const key = readFileSync(folder.ownerKey(), "utf8");
  const token = readFileSync(folder.hostToken(), "utf8");
  const env = readEnv(folder);
  const entries: Array<[string, string]> = [
    ["TELEMETRY", usage ? "on" : "off"],
    ["INSTALL_MODE", "desktop"],
    ["OWNER_KEY_SHA256", sha256Hex(key.trim())],
    ["HOST_COMPUTER_TOKEN", token.trim()],
  ];
  if (envGet(env, "AGENTES_SECRET") === null) entries.push(["AGENTES_SECRET", randomBytes(48).toString("base64")]);
  if (envGet(env, "PORT") === null) {
    const port = await pickPort();
    if (port === null) throw new Error("no free port between 4310 and 4329");
    entries.push(["PORT", String(port)], ["PUBLIC_URL", loopbackUrl(port)]);
  }
  if (env === "") writePrivate(folder.env(), ENV_HEADER, true);
  writeEnv(folder, entries);
}

// ───────────────────────────── the app's copies of the server ─────────────────────────────

/** The version `app/current` points at (on Windows, where a link needs more rights, the file names it). */
export function currentVersion(folder: Folder): string | null {
  if (process.platform !== "win32") {
    try {
      return basename(readlinkSync(folder.current())) || null;
    } catch {
      return null;
    }
  }
  try {
    const version = readFileSync(folder.current(), "utf8").trim();
    return version && !/[\\/]/.test(version) && version !== ".." ? version : null;
  } catch {
    return null;
  }
}

function setCurrent(folder: Folder, version: string): void {
  const tmp = join(folder.apps(), "current.tmp");
  rmSync(tmp, { force: true });
  if (process.platform === "win32") writeFileSync(tmp, version);
  else symlinkSync(version, tmp);
  renameSync(tmp, folder.current());
}

const modified = (path: string): number => {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
};

/** The newest entries of `dir` whose names start with `prefix` stay (`keep` of them); the rest go. */
export function prune(dir: string, prefix: string, keep: number, except: readonly string[]): void {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  const candidates = names
    .filter((name) => name.startsWith(prefix) && !except.includes(name) && name !== "current" && !name.endsWith(".tmp"))
    .map((name) => ({ path: join(dir, name), at: modified(join(dir, name)) }))
    .sort((a, b) => b.at - a.at);
  for (const { path } of candidates.slice(keep)) rmSync(path, { recursive: true, force: true });
}

/** What a start of a version needs first. */
export type Copied = { kind: "same" } | { kind: "first" } | { kind: "update"; from: string };

const stamp = (): string => String(Math.floor(Date.now() / 1000));
export const unixStamp = stamp;

/** Copies a directory tree (the bundle's `server` and `web`). */
function copyDir(from: string, to: string): void {
  cpSync(from, to, { recursive: true, dereference: false });
}

/** Non-blocking directory copy so Windows Defender real-time scanning never stalls the Electron UI thread. */
async function copyDirAsync(from: string, to: string): Promise<void> {
  await cp(from, to, { recursive: true, dereference: false });
}

/** The server that holds this folder's lock now (see `liveServer`), never stopped by the app: its database is never copied or moved while it runs. */
export type NotHeld = (folder: Folder) => void;
let notHeldCheck: NotHeld = () => {};

/** The supervisor says how to tell a live server of the folder (it needs `ps`). */
export function setNotHeldCheck(check: NotHeld): void {
  notHeldCheck = check;
}

export const notHeld = (folder: Folder): void => notHeldCheck(folder);

/**
 * Copies the app's server (`<bundle>/server`, `<bundle>/web`) into `app/<version>` unless it is there, points
 * `app/current` at it, and before a version change copies the database aside. Keeps the previous copy.
 */
export function installVersion(folder: Folder, bundle: string, version: string): Copied {
  const before = currentVersion(folder);
  if (before === version && isFile(folder.entry(version))) return { kind: "same" };
  makePrivateDir(folder.apps());
  if (!isFile(folder.entry(version))) {
    const tmp = join(folder.apps(), `${version}.tmp`);
    rmSync(tmp, { recursive: true, force: true });
    for (const part of ["server", "web"]) copyDir(join(bundle, part), join(tmp, part));
    rmSync(folder.copy(version), { recursive: true, force: true });
    renameSync(tmp, folder.copy(version));
  }
  let copied: Copied = { kind: "first" };
  if (before !== null && before !== version && isFile(folder.entry(before))) {
    if (isDir(folder.db())) {
      notHeld(folder);
      makePrivateDir(folder.backups());
      const aside = join(folder.backups(), `db-${before}`);
      rmSync(aside, { recursive: true, force: true });
      copyDir(folder.db(), aside);
      prune(folder.backups(), "db-", KEEP_COPIES, []);
    }
    copied = { kind: "update", from: before };
  }
  setCurrent(folder, version);
  prune(folder.apps(), "", 0, copied.kind === "update" ? [copied.from, version] : [version]);
  return copied;
}

/** Async counterpart to `installVersion` for runtime server boot and version updates off the main thread. */
export async function installVersionAsync(folder: Folder, bundle: string, version: string): Promise<Copied> {
  const before = currentVersion(folder);
  if (before === version && isFile(folder.entry(version))) return { kind: "same" };
  makePrivateDir(folder.apps());
  if (!isFile(folder.entry(version))) {
    const tmp = join(folder.apps(), `${version}.tmp`);
    await rm(tmp, { recursive: true, force: true });
    for (const part of ["server", "web"]) await copyDirAsync(join(bundle, part), join(tmp, part));
    await rm(folder.copy(version), { recursive: true, force: true });
    await rename(tmp, folder.copy(version));
  }
  let copied: Copied = { kind: "first" };
  if (before !== null && before !== version && isFile(folder.entry(before))) {
    if (isDir(folder.db())) {
      notHeld(folder);
      makePrivateDir(folder.backups());
      const aside = join(folder.backups(), `db-${before}`);
      await rm(aside, { recursive: true, force: true });
      await copyDirAsync(folder.db(), aside);
      prune(folder.backups(), "db-", KEEP_COPIES, []);
    }
    copied = { kind: "update", from: before };
  }
  setCurrent(folder, version);
  prune(folder.apps(), "", 0, copied.kind === "update" ? [copied.from, version] : [version]);
  return copied;
}

/** An update that didn't start: the previous copy is current again, with the database as it was before. */
export function goBack(folder: Folder, from: string, to: string): void {
  const aside = join(folder.backups(), `db-${to}`);
  if (isDir(aside)) {
    notHeld(folder);
    const failed = join(folder.backups(), `failed-db-${from}-${stamp()}`);
    if (isDir(folder.db())) renameSync(folder.db(), failed);
    copyDir(aside, folder.db());
    prune(folder.backups(), "failed-db-", 1, []);
  }
  setCurrent(folder, to);
}

/** The version this start updates from: a new copy's previous one, or the update a quit cut short (its previous copy still there). */
export function updateFromAfter(
  copied: Copied,
  saved: string | null,
  version: string,
  hasCopy: (version: string) => boolean,
): string | null {
  if (copied.kind === "update") return copied.from;
  if (copied.kind === "same") return saved !== null && saved !== version && hasCopy(saved) ? saved : null;
  return null;
}

// ───────────────────────────── backups ─────────────────────────────

/** The backups `backup` wrote in `dir` (`agentes-*.tar.gz`), newest first. Only those: the "Copy to" folder is the person's own. */
export function backupFiles(dir: string): Array<{ at: number; path: string }> {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.startsWith("agentes-") && name.endsWith(".tar.gz") && isFile(join(dir, name)))
    .map((name) => ({ at: modified(join(dir, name)), path: join(dir, name) }))
    .sort((a, b) => b.at - a.at);
}

const pad = (n: number, width = 2): string => String(n).padStart(width, "0");

/** Now on this computer's clock as `YYYY-MM-DD-HHMMSS` (backups' names). */
export function localStamp(now: Date = new Date()): string {
  return (
    `${pad(now.getFullYear(), 4)}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-` +
    `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  );
}

/**
 * Whether the nightly backup is due at `now` (both `YYYY-MM-DD-HHMMSS`, local time): past 3:00 and no backup since
 * 3:00 today, and not tried yet tonight. A computer that slept or was off at 3:00 backs up when it's back.
 */
export function nightlyDue(now: string, last: string | null, tried: string | null): boolean {
  const today = now.slice(0, 10);
  const time = now.slice(11);
  if (today.length !== 10 || time.length === 0) return false;
  const since = `${today}-${NIGHTLY_HOUR}`;
  return time >= NIGHTLY_HOUR && tried !== today && (last === null || last < since);
}

/** Moves the folder's data from `from` to `to`, each part only when `from` has it, never over one `to` has. */
export function moveParts(from: string, to: string): void {
  for (const part of DATA_PARTS) {
    if (!existsSync(join(from, part))) continue;
    if (existsSync(join(to, part))) throw new Error(`${part} already exists`);
    renameSync(join(from, part), join(to, part));
  }
}

/** After a restore that didn't start: what the backup brought goes to `failed`, and what was set aside comes back. */
export function putBack(folder: string, aside: string, failed: string, had: readonly string[]): void {
  for (const part of DATA_PARTS) {
    const setAside = existsSync(join(aside, part));
    if (existsSync(join(folder, part)) && (setAside || !had.includes(part))) {
      renameSync(join(folder, part), join(failed, part));
    }
    if (setAside) renameSync(join(aside, part), join(folder, part));
  }
}

/** `pmset -g`'s `autorestart` line, when it has one. */
export function autoRestartIn(pmset: string): boolean | null {
  for (const line of pmset.split("\n")) {
    const words = line.trim().split(/\s+/);
    if (words[0] === "autorestart") return words[1] !== undefined && words[1] !== "0";
  }
  return null;
}

// ───────────────────────────── erase and start over ─────────────────────────────

/**
 * Why "Erase and start over" can't run now: only on the folder the app made (a terminal install's is the person's
 * own), never while a setup may be making that folder's database, and never while a start or an update copies or
 * moves files in it with no server to stop yet (`moving`).
 */
export function eraseRefusal(kind: Installed, settingUp: boolean, moving: boolean): string | null {
  if (settingUp) return "setting up";
  if (moving) return "starting";
  if (kind !== "app") return "not set up here";
  return null;
}

/** Where an erased folder goes: a visible folder in `home` named with the day, with a number after it when that name is `taken`. Null once 99 of them are there. */
export function erasedFolder(home: string, date: string, taken: (path: string) => boolean): string | null {
  for (let n = 1; n < 100; n += 1) {
    const path = join(home, n === 1 ? `TALOS erased ${date}` : `TALOS erased ${date} ${n}`);
    if (!taken(path)) return path;
  }
  return null;
}

/**
 * Where a database another build migrated goes when TALOS starts with a new one: beside it in the data folder,
 * `db-other-app-<date>`, with a number after it when that name is `taken` (never in `backups/`, whose `db-` copies are
 * pruned). Null once 99 of them are there.
 */
export function otherAppFolder(dir: string, date: string, taken: (path: string) => boolean): string | null {
  for (let n = 1; n < 100; n += 1) {
    const path = join(dir, n === 1 ? `db-other-app-${date}` : `db-other-app-${date}-${n}`);
    if (!taken(path)) return path;
  }
  return null;
}

/** Something is at `path`, a link that leads nowhere included. */
export function taken(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

/** The data folder moves whole to `erasedFolder`'s place in `home`: a rename, so nothing is copied or deleted. */
export function moveAway(folder: string, home: string, date: string): string {
  const to = erasedFolder(home, date, taken);
  if (to === null) throw new Error("no free name");
  renameSync(folder, to);
  return to;
}

/**
 * The erase's order: it stops, its folder moves away, and only once the folder moved does anything else go. A folder
 * that didn't move leaves it stopped with its data where it was.
 */
export async function eraseInOrder<E>(
  stop: () => void | Promise<void>,
  moveFolder: () => { ok: true; to: string } | { ok: false; error: E },
  cleanUp: () => void | Promise<void>,
): Promise<{ ok: true; to: string } | { ok: false; error: E }> {
  await stop();
  const moved = moveFolder();
  if (!moved.ok) return moved;
  await cleanUp();
  return moved;
}

export const removeFile = (path: string): void => {
  try {
    unlinkSync(path);
  } catch {
    // Already gone.
  }
};
