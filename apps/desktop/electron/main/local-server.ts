/**
 * The server here ("Run TALOS on this computer"): TALOS's native server (one program with its database built in)
 * as a child of the app, in `~/.agentes`. The app carries the server's files (`server/` and `web/` among its
 * resources) and runs them with its own runner binary acting as Bun (`BUN_BE_BUN=1`), so nothing downloads and the
 * server moves with the app's updates: on the first start of each version its files are copied into
 * `~/.agentes/app/<version>` (the previous copy and a copy of the database stay, so a version that doesn't start
 * goes back to them).
 *
 * The app makes the folder's secrets itself before the first start: `AGENTES_SECRET`, the owner key (only the app
 * holds it, `owner-key`; the server keeps its SHA-256), and `HOST_COMPUTER_TOKEN` (this computer is the agents'
 * computer, `host-sync.ts`). It writes `TELEMETRY` from the person's switch and `INSTALL_MODE=desktop`. Long-lived
 * secrets never reach a web view: the owner key only buys one-time sign-ins (`/desktop/handover#token=…`) for the
 * main window.
 *
 * A setup can be cancelled at every step, and one that doesn't finish leaves the computer as it was before: what it
 * started stops, and a database it made goes. While it makes one, `setup-pending` marks the folder's database as
 * nobody's until the last step is done (`discardUnowned`); the folder's settings and the server's copy stay.
 *
 * It starts the server with the app (at login too), restarts it after a crash (1 s doubling to 60 s), stops it
 * gracefully on quit, and listens only on 127.0.0.1; reach from the person's other devices is Tailscale's `serve`
 * (`tailscale.ts`), which also moves `PUBLIC_URL`, and is shared only while the server runs here.
 *
 * Other programs and accounts on this computer can listen on the loopback port too, so only the app's own child
 * counts as the server: it answers health and names its pid in `server.json` (in the folder only this person may
 * write). Until then nothing gets the owner key, the computer's token or the main window's bridge.
 */
import { type ChildProcess, execFile, execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type {
  KeepRunning,
  LocalChoice,
  LocalPhase,
  LocalServerStatus,
  ReachResult,
  ReachStage,
  ServeError,
  SetupStep,
  StepChange,
  StepState,
} from "../shared/types";
import { hooks } from "./hooks";
import { healthy, http } from "./loopback-http";
import { markNotice } from "./notify";
import {
  agentBrowserBinary,
  appConfigDir,
  archName,
  binDir,
  firecrawlLocalBinary,
  isMac,
  isWindows,
  nativeBundleDir,
  osName,
  runnerBinary,
  serverFolder,
} from "./paths";
import { type Ran, runProgram, sleep } from "./process";
import { backoff, runners, hostHomes as runnersHostHomes } from "./runners";
import {
  autoRestartIn,
  backupFiles,
  type Copied,
  currentVersion,
  DATA_PARTS,
  envGet,
  erasedFolder,
  eraseRefusal,
  Folder,
  freePort,
  goBack,
  installed,
  installVersionAsync,
  KEEP_BACKUPS,
  localStamp,
  loopbackUrl,
  makePrivateDir,
  moveAway,
  moveParts,
  nightlyDue,
  otherAppFolder,
  portFree,
  portOf,
  prepare,
  prune,
  putBack,
  readEnv,
  setNotHeldCheck,
  taken,
  telemetryOn,
  unixStamp,
  updateFromAfter,
  writeEnv,
  writePrivate,
} from "./server-folder";
import * as servers from "./servers";
import { originOf, pagePathAllowed } from "./servers";
import * as tailscale from "./tailscale";
import { appVersion } from "./version";
import { emit, emitTo } from "./windows";
import { setWelcomeMode, windowUser } from "./workspaces";

export const STATUS_EVENT = "local-server://status";
export const STEP_EVENT = "local-server://step";
/** What turning reach on or off is doing now, for the windows to say while it takes. */
export const REACH_EVENT = "local-server://reach";

/** The app's own record of the server here, in its config folder. */
const HERE_FILE = "local-server.json";
/** Starts in a row that don't answer `/api/health` in this long, all together, failed: no more tries (a first start migrates a new database). */
export const ANSWER_WITHIN_MS = 180_000;
/** How long the server gets to drain on a stop before it is killed (it drains in 20 s itself). */
export const STOP_GRACE_MS = 25_000;
/** Starts in a row that never answered before the app stops trying (and an update goes back). */
export const MAX_FAILED_STARTS = 3;
/** An update's `db dump` and `db restore`, each: never cut short in normal use, but a hung one ends. */
const MOVE_WAIT_MS = 30 * 60_000;
/** Stops this close together are worth a notification. */
const STOPS_WINDOW_MS = 600_000;
/** The page's own lines and the server's (and the setup's timeline), kept for "Copy details". */
const STDERR_LINES = 60;

/** Exit codes of `agentes-server` (`EXIT` in its native entry). `OTHER_BUILD`: another build (agentes.chat, a fork) migrated the database. */
const EXIT = { LOCKED: 3, UPGRADE: 4, PORT: 5, OTHER_BUILD: 6 } as const;

/** What Windows itself needs in a program's environment; a Mac and Linux have none of them. */
const WINDOWS_ENV = [
  "SystemRoot",
  "SystemDrive",
  "windir",
  "ComSpec",
  "PATHEXT",
  "USERPROFILE",
  "USERNAME",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "ProgramData",
  "TEMP",
  "TMP",
];
const KEPT_ENV = ["HOME", "PATH", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "TZ"];

// ───────────────────────────── the other modules' part ─────────────────────────────

/** What the host sync gives this module (it imports this one, so it is handed over at start). */
export interface HostSyncApi {
  trigger(): void;
  syncNow(rotate: string[]): Promise<void>;
}

let hostSync: HostSyncApi = { trigger: () => {}, syncNow: async () => {} };

export function setHostSync(api: HostSyncApi): void {
  hostSync = api;
}

// ───────────────────────────── talking to it ─────────────────────────────

/** The owner key refused: the server's status (0 when it didn't answer) and, when it said why, `owner_none` or `owner_gone`. */
export type Refused = { status: number; code: "owner_none" | "owner_gone" | null };
const NO_ANSWER: Refused = { status: 0, code: null };

/**
 * Why the server refused the owner key, from its answer: `owner_none` (no account is left: a name and email make the
 * new owner), `owner_gone` (the owner deleted their account while others still have one), else null.
 */
export function ownerRefusal(status: number, body: string): "owner_none" | "owner_gone" | null {
  if (status !== 409) return null;
  try {
    const code = (JSON.parse(body) as { code?: unknown }).code;
    if (code === "OWNER_NONE") return "owner_none";
    if (code === "OWNER_GONE") return "owner_gone";
  } catch {
    // Not the server's own answer.
  }
  return null;
}

const handoverOk = (token: string): boolean => pagePathAllowed(`/desktop/handover#token=${token}`);

/** A one-time sign-in for the owner, and the owner's account id when the server says it (newer servers do). */
export async function ownerSignInAs(folder: Folder, port: number): Promise<{ token: string; userId: string | null }> {
  let key: string;
  try {
    key = readFileSync(folder.ownerKey(), "utf8");
  } catch {
    throw NO_ANSWER;
  }
  const answer = await http(port, "POST", "/api/auth/owner-key", { key: key.trim() });
  if (!answer) throw NO_ANSWER;
  if (answer.status !== 200)
    throw { status: answer.status, code: ownerRefusal(answer.status, answer.body) } satisfies Refused;
  let body: { token?: unknown; userId?: unknown };
  try {
    body = JSON.parse(answer.body) as typeof body;
  } catch {
    throw NO_ANSWER;
  }
  if (typeof body.token !== "string" || !handoverOk(body.token)) throw NO_ANSWER;
  return { token: body.token, userId: typeof body.userId === "string" ? body.userId : null };
}

/**
 * Whether the window, signed in there as `was`, goes on signed in as the owner: only when that is who it was (or the
 * server doesn't say who its owner is, as before). Signed out, or someone else: the sign-in page instead, where the
 * owner still continues on this computer in one click.
 */
export function signInOwner(was: string | null, owner: string | null): boolean {
  if (was === null) return false;
  if (owner === null) return true;
  return was === owner;
}

/** A one-time sign-in for the owner; with `who`, the owner is made first when there is none. */
export async function ownerSignIn(folder: Folder, port: number, who: [string, string] | null): Promise<string> {
  let key: string;
  try {
    key = readFileSync(folder.ownerKey(), "utf8");
  } catch {
    throw NO_ANSWER;
  }
  const body: Record<string, string> = { key: key.trim() };
  if (who) {
    body.name = who[0].trim();
    body.email = who[1].trim();
  }
  const answer = await http(port, "POST", "/api/auth/owner-key", body);
  if (!answer) throw NO_ANSWER;
  if (answer.status !== 200)
    throw { status: answer.status, code: ownerRefusal(answer.status, answer.body) } satisfies Refused;
  try {
    const token = (JSON.parse(answer.body) as { token?: unknown }).token;
    if (typeof token === "string" && handoverOk(token)) return token;
  } catch {
    // Not the server's own answer.
  }
  throw NO_ANSWER;
}

// ───────────────────────────── the child ─────────────────────────────

/** How the server is started: a Bun (the app's runner binary with `BUN_BE_BUN=1`) on a copy's entry. */
export interface Launch {
  bun: string;
  folder: Folder;
  version: string;
}

/**
 * The server's environment: only what the system needs (`KEPT_ENV`, `WINDOWS_ENV`), the app's programs first on the
 * PATH (and Homebrew's on a Mac, where an app opened from the Finder gets no shell's PATH), and the programs the app
 * carries named, so the Doug's browser and Firecrawl Local find them on every system. On Windows the browser's
 * profiles go in Windows' own temporary folder.
 */
export function launchEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { BUN_BE_BUN: "1" };
  const windows = isWindows();
  for (const key of [...KEPT_ENV, ...WINDOWS_ENV]) {
    // Windows' environment is case-blind: its PATH is often `Path`.
    const found = windows ? Object.keys(source).find((k) => k.toUpperCase() === key.toUpperCase()) : key;
    const value = found === undefined ? undefined : source[found];
    if (value !== undefined) env[key] = value;
  }
  const sep = windows ? ";" : ":";
  const had = (env.PATH ?? "").split(sep).filter(Boolean);
  const first = [binDir(), ...(isMac() ? ["/opt/homebrew/bin", "/usr/local/bin"] : [])];
  env.PATH = [...first, ...had.filter((dir) => !first.includes(dir))].join(sep);
  const browser = agentBrowserBinary();
  if (browser) env.SERVER_BROWSER_BIN = browser;
  const firecrawl = firecrawlLocalBinary();
  if (firecrawl) env.FIRECRAWL_LOCAL_BIN = firecrawl;
  if (windows) env.SERVER_BROWSER_DIR = join(tmpdir(), "dougbot-browser");
  return env;
}

const launchArgs = (launch: Launch, args: readonly string[]): string[] => [
  launch.folder.entry(launch.version),
  ...args,
  "--data",
  launch.folder.path,
];

/** `agentes-server <args> --data <folder>` to its end (migrate, db dump/restore), at most `waitMs` and until `stop` says so. */
export function launchRun(launch: Launch, args: readonly string[], waitMs: number, stop: () => boolean): Promise<Ran> {
  return runProgram(launch.bun, launchArgs(launch, args), waitMs, stop, { env: launchEnv() });
}

/** Windows has no SIGTERM: the app holds each server's stdin open, and closing it asks the server to drain and stop. */
const stopPipes = new Map<number, NodeJS.WritableStream>();

/** Starts the server. Rejects when the program can't start. */
function launchSpawn(launch: Launch): Promise<ChildProcess> {
  const windows = isWindows();
  const child = spawn(launch.bun, launchArgs(launch, windows ? ["--until-stdin-ends"] : []), {
    env: launchEnv(),
    stdio: [windows ? "pipe" : "ignore", "ignore", "pipe"],
    windowsHide: true,
  });
  return new Promise<ChildProcess>((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", () => {
      child.removeListener("error", reject);
      // A later error (a failed kill) must not take the app down.
      child.on("error", () => {});
      if (windows && child.pid !== undefined && child.stdin) {
        child.stdin.on("error", () => {});
        stopPipes.set(child.pid, child.stdin);
      }
      resolve(child);
    });
  });
}

function forgetPipe(pid: number): void {
  stopPipes.delete(pid);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Alive, but not ours to signal.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Asks a process to stop (SIGTERM; on Windows its stdin closes), then kills it after `graceMs`. */
export async function stopPid(pid: number, graceMs: number, gone: () => boolean): Promise<void> {
  const waitUntilGone = async (ms: number, every: number) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline && !gone()) await sleep(every);
  };
  if (!isWindows()) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Already gone.
    }
    await waitUntilGone(graceMs, 100);
    if (!gone()) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Gone meanwhile.
      }
      // Until it is gone: what comes next checks that no server holds the folder.
      await waitUntilGone(2000, 50);
    }
    return;
  }
  // Closing the pipe is the request. A server this app didn't start (left by an app that ended) has no pipe here,
  // and nothing else asks it on Windows: waiting would only delay the kill.
  const pipe = stopPipes.get(pid);
  forgetPipe(pid);
  pipe?.end();
  if (pipe) await waitUntilGone(graceMs, 100);
  if (!gone()) {
    await new Promise<void>((resolve) =>
      execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => resolve()),
    );
    await waitUntilGone(2000, 50);
  }
}

/** The pid a file of the folder names (`server.lock`, `server.json`). */
function pidIn(file: string): number | null {
  try {
    const pid = (JSON.parse(readFileSync(file, "utf8")) as { pid?: unknown }).pid;
    return typeof pid === "number" && Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** The pid `server.json` names: the server writes it once it listens, in the folder only this person can write. */
const readyPid = (folder: Folder): number | null => pidIn(folder.ready());

/**
 * A process's command line: `ps` on a Mac and Linux, CIM through PowerShell on Windows (about a second there, so
 * only where the app is about to stop or wait on a server, never in the status it polls).
 */
function commandLine(pid: number): string | null {
  try {
    if (!isWindows()) {
      return execFileSync("ps", ["-o", "command=", "-p", String(pid)], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    }
    return execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000, windowsHide: true },
    );
  } catch {
    return null;
  }
}

/**
 * A server that `file` names and that still runs (its own command line names `native.js`), with that line.
 * `slowOk`: Windows reads it too (see `commandLine`); without it, Windows answers null as before.
 */
function liveServer(file: string, slowOk = true): { pid: number; line: string } | null {
  if (isWindows() && !slowOk) return null;
  const pid = pidIn(file);
  if (pid === null || pid === process.pid || !pidAlive(pid)) return null;
  const line = commandLine(pid);
  return line?.includes("native.js") ? { pid, line } : null;
}

/** Whether a command line names `folder` (Windows paths compare without case, and either slash). */
export function namesFolder(line: string, folder: string, windows: boolean): boolean {
  if (!windows) return line.includes(folder);
  const plain = (text: string) => text.replaceAll("/", "\\").toLowerCase();
  return plain(line).includes(plain(folder));
}

/** A server of this folder that `file` names and that still runs: its own command line names `native.js` and this folder. */
function folderServer(folder: Folder, file: string, slowOk = true): number | null {
  const live = liveServer(file, slowOk);
  return live && namesFolder(live.line, folder.path, isWindows()) ? live.pid : null;
}

/**
 * The server that holds this folder's lock now, even one whose command line doesn't name the folder (started by hand
 * without `--data`, the default folder): never stopped by the app, and its database is never copied or moved while
 * it runs.
 */
function notHeld(folder: Folder): void {
  const live = liveServer(folder.lock());
  if (live) throw new Error(`another agentes-server (pid ${live.pid}) uses ${folder.path}`);
}

setNotHeldCheck(notHeld);

/** A server left running from this folder by an app that ended without stopping it (killed, crashed). */
const leftover = (folder: Folder): number | null => folderServer(folder, folder.lock());

async function stopLeftover(folder: Folder): Promise<void> {
  const pid = leftover(folder);
  if (pid !== null) {
    note(`stopping a server left running from this folder (pid ${pid})`);
    // `leftover()` already verified the command line belongs to this folder's server; poll liveness via signal 0
    // rather than spawning synchronous PowerShell CIM queries every 50 ms on Windows.
    await stopPid(pid, STOP_GRACE_MS, () => !pidAlive(pid));
  }
}

/**
 * A database a setup made and never finished (`setup-pending`) holds nothing of anyone's: it goes with `files/`, so
 * the next setup makes it from the start. Never one without the mark, never while a server holds the folder.
 */
export async function discardUnowned(folder: Folder): Promise<void> {
  if (!existsSync(folder.pending())) return;
  try {
    notHeld(folder);
  } catch {
    return;
  }
  for (const part of [folder.db(), join(folder.path, "files")]) {
    // Windows may keep a file in use a moment after its program ended.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!existsSync(part)) break;
      try {
        rmSync(part, { recursive: true, force: true });
        break;
      } catch {
        await sleep(300);
      }
    }
  }
  // Still there: the mark stays, and the next setup removes it first.
  if (!existsSync(folder.db())) rmSync(folder.pending(), { force: true });
}

// ───────────────────────────── what to do after an exit ─────────────────────────────

export type Next =
  | { kind: "nothing" }
  | { kind: "restart"; delayMs: number }
  | { kind: "upgrade"; from: string | null }
  | { kind: "newPort" }
  | { kind: "goBack"; to: string }
  | { kind: "otherBuild" }
  | { kind: "giveUp" };

/**
 * The supervisor's rule. `failed`: starts in a row that never answered, this one included when `answered` is false;
 * `updateFrom`: the version that was current before this start's version, while it hasn't answered yet.
 */
export function nextAfter(
  onPurpose: boolean,
  code: number | null,
  answered: boolean,
  failed: number,
  updateFrom: string | null,
): Next {
  if (onPurpose) return { kind: "nothing" };
  if (!answered && code === EXIT.UPGRADE) return { kind: "upgrade", from: updateFrom };
  // No version of this build opens a database another one migrated: no more tries and no going back, the person chooses.
  if (!answered && code === EXIT.OTHER_BUILD) return { kind: "otherBuild" };
  if (!answered && failed >= MAX_FAILED_STARTS) {
    // A port or a folder another program holds says nothing about the version: going back wouldn't help.
    return updateFrom !== null && code !== EXIT.PORT && code !== EXIT.LOCKED
      ? { kind: "goBack", to: updateFrom }
      : { kind: "giveUp" };
  }
  if (!answered && code === EXIT.PORT) return { kind: "newPort" };
  return { kind: "restart", delayMs: backoff(answered ? 0 : failed) };
}

/** Starts in a row that never answered, after one more: once their wait ran out it counts as all of them (no second three minutes). */
export const failedStarts = (before: number, timedOut: boolean): number => (timedOut ? MAX_FAILED_STARTS : before + 1);

// ───────────────────────────── the server here, in the app ─────────────────────────────

export type Phase = LocalPhase;

/** What a saved hold means at `now`: it stays stopped (until Start, or until a time still ahead), or the hold is over. */
export type HoldLeft = { kind: "untilStart" } | { kind: "for"; seconds: number } | { kind: "over" };

export function holdLeft(until: number | null, now: number): HoldLeft {
  if (until === null) return { kind: "untilStart" };
  return until > now ? { kind: "for", seconds: until - now } : { kind: "over" };
}

/**
 * The app's record (`local-server.json`): whether it runs the server here, whether its owner was made, and an app
 * version whose server didn't start, so it stays on the version it went back to until the next one. The keys are the
 * ones the app has always written.
 */
export interface HereFile {
  run: boolean;
  owner: boolean;
  skip?: string;
  /** Stopped by the person to stay stopped: until Start, or until `until` (Unix seconds) when it was "for an hour". */
  hold?: { until?: number };
  /** A new version's first start hasn't answered yet: the version it updates from. */
  updating_from?: string;
  /** The nightly backup's switch; undefined is on, the default. */
  nightly?: boolean;
  /** The day (`YYYY-MM-DD`) this computer's setup finished: nightly backup waits until the next day so first-run isn't interrupted 60 s after launch. */
  installed_on?: string;
  /** A folder each new backup is copied to as well ("Copy to"). */
  backup_copy?: string;
}

export function parseHere(text: string): HereFile {
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    const here: HereFile = { run: value.run === true, owner: value.owner === true };
    if (typeof value.skip === "string") here.skip = value.skip;
    if (value.hold && typeof value.hold === "object") {
      const until = (value.hold as { until?: unknown }).until;
      here.hold = typeof until === "number" ? { until } : {};
    }
    if (typeof value.updating_from === "string") here.updating_from = value.updating_from;
    if (typeof value.nightly === "boolean") here.nightly = value.nightly;
    if (typeof value.installed_on === "string") here.installed_on = value.installed_on;
    if (typeof value.backup_copy === "string") here.backup_copy = value.backup_copy;
    return here;
  } catch {
    return { run: false, owner: false };
  }
}

/** Summary of the last server child exit or startup failure (no secret, no free-form message). */
export interface LastServerExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  reason: string;
  at: string;
}

/** Classifies a server exit into a short safe reason word for diagnostics. */
export function exitReason(onPurpose: boolean, timedOut: boolean, code: number | null, next: Next): string {
  if (onPurpose) return "stopped";
  if (timedOut) return "timed_out";
  if (code === EXIT.PORT) return "port_taken";
  if (code === EXIT.LOCKED) return "locked";
  if (code === EXIT.UPGRADE) return "upgrade";
  if (code === EXIT.OTHER_BUILD) return "other_build";
  if (next.kind === "goBack") return "rolled_back";
  if (next.kind === "giveUp") return "failed";
  if (next.kind === "restart") return "restarted";
  return "exited";
}

/** One secret-free summary line for "Copy details": state, last exit code/signal & reason, when, and restart count. */
export function formatLifecycleSummary(phase: Phase, lastExit: LastServerExit | null, restarts: number): string {
  if (!lastExit) return `lifecycle: state=${phase}, last_exit=none, restarts=${restarts}`;
  const how =
    lastExit.signal !== null
      ? `signal ${lastExit.signal}`
      : lastExit.code !== null
        ? `code ${lastExit.code}`
        : "unknown";
  return `lifecycle: state=${phase}, last_exit=${how} (${lastExit.reason}) at ${lastExit.at}, restarts=${restarts}`;
}

interface Inner {
  here: HereFile;
  phase: Phase | null;
  pid: number | null;
  /** A start is copying files or stopping a leftover, before the child exists. */
  launching: boolean;
  generation: number;
  onPurpose: boolean;
  answered: boolean;
  failed: number;
  /** The first of the starts in a row that haven't answered: together they get `ANSWER_WITHIN_MS`. */
  tryingSince: number | null;
  stops: number[];
  updateFrom: string | null;
  /** An update went back to this version (said once). */
  backTo: string | null;
  lines: string[];
  httpsUrl: string | null;
  /** Tailscale shares it now (with reach on); false once the server stopped here. */
  served: boolean;
  /** With reach on, Tailscale isn't connected on this computer: its devices can't reach it, whatever the address says. */
  tailnetDown: boolean;
  /** `caffeinate`'s process while it keeps this Mac awake for the people reaching the server through Tailscale. */
  awake: number | null;
  /** It is being set up, since then (Copy details' timeline counts from it). */
  settingUp: number | null;
  /** The last backup didn't finish (`backup`), or its copy didn't reach the "Copy to" folder (`copy`). */
  backupProblem: "backup" | "copy" | null;
  /** The night (`YYYY-MM-DD`) a nightly backup was last tried: once a night, even when it fails. */
  nightlyTried: string | null;
  /** Where "Erase and start over" moved its folder. */
  erased: string | null;
  /** Another build (agentes.chat, a fork) migrated the folder's database: the welcome window asks what to do with it. */
  otherBuild: boolean;
  /** Where "Start with a new database" put the other build's database. */
  keptDb: string | null;
  /** The running server went away (crash, restart or backup) and open windows should recover once it answers again. */
  hadInterruption: boolean;
  /** The last child exit or start failure, for diagnostics' summary line (no secret). */
  lastExit: LastServerExit | null;
  /** How many automatic restarts happened in this app run. */
  restarts: number;
}

const fresh = (): Inner => ({
  here: { run: false, owner: false },
  phase: null,
  pid: null,
  launching: false,
  generation: 0,
  onPurpose: false,
  answered: false,
  failed: 0,
  tryingSince: null,
  stops: [],
  updateFrom: null,
  backTo: null,
  lines: [],
  httpsUrl: null,
  served: false,
  tailnetDown: false,
  awake: null,
  settingUp: null,
  backupProblem: null,
  nightlyTried: null,
  erased: null,
  otherBuild: false,
  keptDb: null,
  hadInterruption: false,
  lastExit: null,
  restarts: 0,
});

let inner: Inner = fresh();
/** Cancel, or the app quitting, while it is set up: every wait of the setup ends. */
let cancelFlag = false;
/** The person stopped waiting for HTTPS to be allowed in their tailnet. */
let reachStopFlag = false;
/** "Erase and start over" runs: nothing starts the server on the folder it is moving. */
let erasingFlag = false;
let nightlyTimer: NodeJS.Timeout | null = null;

/** One long operation at a time (setting up, reach, a backup, a restart). */
class Mutex {
  private tail: Promise<unknown> = Promise.resolve();
  private held = false;

  async run<T>(work: () => Promise<T>): Promise<T> {
    const before = this.tail;
    let release: () => void = () => {};
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await before.catch(() => {});
    this.held = true;
    try {
      return await work();
    } finally {
      this.held = false;
      release();
    }
  }

  /** Runs `work` only if nothing holds the lock now. */
  async tryRun<T>(work: () => Promise<T>): Promise<T | undefined> {
    if (this.held) return undefined;
    return this.run(work);
  }
}

const busy = new Mutex();

/** For tests: back to a server that was never set up. */
export function resetLocalServer(): void {
  inner = fresh();
  cancelFlag = false;
  reachStopFlag = false;
  erasingFlag = false;
  if (nightlyTimer) clearInterval(nightlyTimer);
  nightlyTimer = null;
}

export const cancelled = (): boolean => cancelFlag;
export const settingUp = (): boolean => inner.settingUp !== null;
export const folder = (): Folder => new Folder(serverFolder());

/** The app's copy of the server's files (its resources); null in a build without them. */
function bundle(): string | null {
  const dir = nativeBundleDir();
  return existsSync(join(dir, "server", "native.js")) && existsSync(join(dir, "web")) ? dir : null;
}

export { runnerBinary };

const herePath = (): string => join(appConfigDir(), HERE_FILE);

function saveHere(here: HereFile): void {
  try {
    mkdirSync(dirname(herePath()), { recursive: true });
    writeFileSync(herePath(), JSON.stringify(here, null, 2));
  } catch {
    // The record stays in memory; the next change writes it again.
  }
}

/** Whether the app runs the server here. */
export const runs = (): boolean => inner.here.run && installed(folder()) === "app";

/** The server here's loopback address (where its host homes point), while the app runs it. */
export function loopback(): string | null {
  if (!runs()) return null;
  const port = portOf(folder());
  return port === null ? null : loopbackUrl(port);
}

/**
 * Its loopback address while its own child answers there: its host homes run only then, so their tokens never reach
 * whatever listens on the port while it is down.
 */
export const answeringLoopback = (): string | null => (isRunning() ? loopback() : null);

/** Its address for people: `PUBLIC_URL` (the Tailscale one with reach on), else the loopback one. */
export function publicUrl(): string | null {
  const f = folder();
  const configured = envGet(readEnv(f), "PUBLIC_URL");
  const origin = configured ? originOf(configured) : null;
  if (origin) return origin;
  const port = portOf(f);
  return port === null ? null : loopbackUrl(port);
}

/** Whether `origin` is the server here, at either of its addresses. */
export const isHere = (origin: string): boolean => runs() && (loopback() === origin || publicUrl() === origin);

/** The server here answers now, as the app's own child (host syncs, the owner key and the main window's bridge wait for it). */
export const isRunning = (): boolean => phase() === "running";

export function phase(): Phase {
  return runs() ? (inner.phase ?? "stopped") : "off";
}

/**
 * Whether `origin`, one of the server here's addresses, leads to the app's own child now: it runs, and at its
 * Tailscale address Tailscale shares it again (until then that address may still lead to its old port). Waits up to
 * `waitMs` while either is on its way (a page that loaded as it came up asks at once).
 */
export async function answersWithin(origin: string, waitMs: number): Promise<boolean> {
  const deadline = Date.now() + waitMs;
  const viaTailnet = origin.startsWith("https://");
  for (;;) {
    const now = phase();
    if (now === "running" && (!viaTailnet || inner.served)) return true;
    if (!["running", "starting", "updating", "restarting"].includes(now) || Date.now() >= deadline) return false;
    await sleep(100);
  }
}

/** A page of the server here at its loopback address (its homes' links) opens at its address for people, the one the window signs in at. */
export function pageForPeople(url: URL): URL {
  const local = loopback();
  const pub = publicUrl();
  return local && pub ? movedPage(url, local, pub) : url;
}

export function movedPage(url: URL, from: string, to: string): URL {
  if (from === to || url.origin !== from) return url;
  try {
    return new URL(`${to}${url.pathname}${url.search}${url.hash}`);
  } catch {
    return url;
  }
}

/** The admin page the last `tailscale serve` named for turning HTTPS on. */
export const httpsAdminUrl = (): string | null => inner.httpsUrl;

// ───────────────────────────── status ─────────────────────────────

/** Validates a display name read from the OS: non-empty, single-line, no control chars, at most 100 characters. */
export function normalizeSystemName(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.replace(/\r?\n.*$/s, "").trim();
  if (!text || Array.from(text).length > 100) return null;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return null;
  }
  return text;
}

/**
 * Local PowerShell snippet that reads the current Windows account's FullName without admin rights or network calls
 * (local SAM via `Get-LocalUser`, with local `Win32_UserAccount` fallback; UTF-8 output for accented names).
 */
export const WINDOWS_NAME_SCRIPT =
  "[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;" +
  "$u=$env:USERNAME;if(-not $u){exit 0};" +
  "$n=(Get-LocalUser -Name $u -ErrorAction SilentlyContinue).FullName;" +
  "if(-not $n){$n=(Get-CimInstance Win32_UserAccount -Filter 'LocalAccount=True' -ErrorAction SilentlyContinue|Where-Object{$_.Name -eq $u}|Select-Object -First 1).FullName};" +
  "if($n){[Console]::Write($n)}";

/** What `readWindowsSystemName` runs: PowerShell, asked once and never on the main process's own time. */
export type NameRunner = (
  file: string,
  args: readonly string[],
  options: { encoding: "utf8"; timeout: number; windowsHide: boolean },
) => Promise<string>;

const runForName: NameRunner = (file, args, options) =>
  new Promise((done, fail) => {
    execFile(file, [...args], options, (error, stdout) => (error ? fail(error) : done(String(stdout))));
  });

/** Reads the Windows user's full display name locally (no admin, no network, falls back to null). */
export async function readWindowsSystemName(run: NameRunner = runForName): Promise<string | null> {
  try {
    const out = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_NAME_SCRIPT], {
      encoding: "utf8",
      timeout: 3000,
      windowsHide: true,
    });
    return normalizeSystemName(out);
  } catch {
    return null;
  }
}

/**
 * The person's name, read once per run of the app. The status is built on every step of the setup, and PowerShell
 * takes a second or more to start: asked there, it held the main process (and every window) on each step. Windows
 * reads it in the background and says it with the next status; the other systems' reads are instant.
 */
let nameKnown: { name: string | null } | null = null;
let nameAsked = false;

/** The person's name on this computer, for the owner's name (the welcome window only). */
function systemName(): string | null {
  if (nameKnown) return nameKnown.name;
  if (isWindows()) {
    if (!nameAsked) {
      nameAsked = true;
      void readWindowsSystemName().then((name) => {
        nameKnown = { name };
        if (name) emitStatus();
      });
    }
    return null;
  }
  nameKnown = { name: unixSystemName() };
  return nameKnown.name;
}

/** The account's full name on a Mac (`id -F`) or Linux (the passwd entry's comment). */
function unixSystemName(): string | null {
  try {
    let text: string;
    if (isMac()) {
      text = execFileSync("id", ["-F"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } else {
      const user = process.env.USER;
      if (!user) return null;
      const line = execFileSync("getent", ["passwd", user], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      text = (line.split(":")[4] ?? "").split(",")[0]?.trim() ?? "";
    }
    return normalizeSystemName(text);
  } catch {
    return null;
  }
}

/** The installed bundle and the running server report different versions. */
export function serverVersions(
  f: Folder | null,
  ready: { version?: unknown } | null,
  now: Phase,
): [string | null, string | null] {
  const installedVersion = f ? currentVersion(f) : null;
  const server = now === "running" && typeof ready?.version === "string" ? ready.version : null;
  return [installedVersion, server];
}

const today = (): string => localStamp().slice(0, 10);

/** A start, an update or the exit watcher may be copying or moving its files with no server process to stop. */
export function filesMoving(launching: boolean, pid: number | null, now: Phase | null): boolean {
  return launching || (pid === null && (now === "updating" || now === "restarting"));
}

/** What `server.json` says (the server writes it once it listens). */
function readReady(f: Folder): { version?: unknown; url?: unknown } | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(f.ready(), "utf8"));
    return parsed && typeof parsed === "object" ? (parsed as { version?: unknown; url?: unknown }) : null;
  } catch {
    return null;
  }
}

export function status(welcome: boolean): LocalServerStatus {
  const here = inner.here;
  const f = folder();
  const env = readEnv(f);
  const kind = installed(f);
  const run = here.run && kind === "app";
  const port = Number(envGet(env, "PORT"));
  const validPort = Number.isInteger(port) && port > 0 ? port : null;
  const configured = envGet(env, "PUBLIC_URL");
  const pub = configured ? originOf(configured) : null;
  const reach = pub?.startsWith("https://") ?? false;
  const ready = readReady(f);
  const serving = welcome && kind === "terminal" && folderServer(f, f.ready(), false) !== null;
  // Only while its own server holds the port: anything else listening there must never see the claim.
  let claim: string | null = null;
  if (serving) {
    try {
      const text = readFileSync(f.claim(), "utf8").trim();
      claim = pagePathAllowed(`/owner#claim=${text}`) ? text : null;
    } catch {
      claim = null;
    }
  }
  const shown: Phase = run ? (inner.phase ?? "stopped") : "off";
  const [installedVersion, serverVersion] = serverVersions(f, ready, shown);
  const heldUntil = here.hold?.until;
  return {
    bundled: bundle() !== null && runnerBinary() !== null,
    installed: kind,
    run,
    owner: here.owner,
    phase: shown,
    url: validPort !== null ? loopbackUrl(validPort) : typeof ready?.url === "string" ? ready.url : null,
    reach,
    publicUrl: pub,
    usage: telemetryOn(envGet(env, "TELEMETRY")),
    installedVersion,
    serverVersion,
    dir: f.path,
    systemName: welcome && kind !== "app" ? systemName() : null,
    serving,
    claim,
    backTo: inner.backTo,
    held: run && here.hold !== undefined,
    heldUntil: heldUntil === undefined ? null : heldUntil * 1000,
    tailnetDown: inner.tailnetDown && reach,
    backups: {
      nightly: here.nightly ?? true,
      files: backupFiles(f.backups()).map(({ at, path }) => ({ path, at: Math.round(at) })),
      copyTo: here.backup_copy ?? null,
      problem: inner.backupProblem,
    },
    awake: inner.awake !== null,
    eraseTo: kind === "app" && !welcome ? erasedFolder(dirname(f.path), today(), taken) : null,
    erased: kind === "none" ? inner.erased : null,
    otherBuild: inner.otherBuild,
    keptDb: inner.keptDb,
  };
}

function emitStatus(): void {
  emit(STATUS_EVENT, status(false));
  hooks.refreshTray();
}

function setPhase(next: Phase): void {
  inner.phase = next;
  emitStatus();
}

/**
 * It can't start: every way there says so the same, on screen and with the system's notification (not only after the
 * tries ran out), since nobody can use it meanwhile.
 */
function failedToStart(): void {
  setPhase("failing");
  notify("hereFailing", "hereFailingBody", null);
  // A page of it already on screen gets the cover back, with Try again and Copy details.
  hooks.coverOverServerHere();
}

function note(line: string): void {
  if (inner.lines.length >= STDERR_LINES) inner.lines.shift();
  inner.lines.push(line);
}

/** The state's own notes, for the diagnostics and the tests. */
export const notes = (): string[] => [...inner.lines];

function launchOf(): Launch | null {
  const f = folder();
  const bun = runnerBinary();
  const version = currentVersion(f);
  return bun && version ? { bun, folder: f, version } : null;
}

// ───────────────────────────── starting ─────────────────────────────

/** Starts the server (copying a new version's files first) unless it runs; returns at once. */
export function start(): void {
  // Read as `erase` reads `launching`: one of the two always sees the other.
  if (inner.pid !== null || inner.launching || erasingFlag) return;
  inner.launching = true;
  inner.onPurpose = false;
  inner.failed = 0;
  void (async () => {
    try {
      await startNow();
    } catch (error) {
      note(`start: ${error instanceof Error ? error.message : String(error)}`);
      inner.lastExit = { code: null, signal: null, reason: "start_failed", at: new Date().toISOString() };
      failedToStart();
    } finally {
      inner.launching = false;
    }
  })();
}

async function startNow(): Promise<void> {
  const f = folder();
  const version = appVersion();
  const current = currentVersion(f);
  // This version's server didn't start before, and it went back: it stays back until the next version.
  const skipped = inner.here.skip === version;
  if (current !== null && skipped && current !== version && existsSync(f.entry(current))) {
    inner.backTo = current;
    setPhase("starting");
    await stopLeftover(f);
    await spawnServer("starting");
    return;
  }
  // From the first moment (copying a new version's files takes a little while).
  setPhase(current !== null && current !== version ? "updating" : "starting");
  // Before the database is copied aside: never while a server runs on it.
  await stopLeftover(f);
  const dir = bundle();
  if (!dir) throw new Error("this build doesn't carry the server");
  const copied = await installVersionAsync(f, dir, version);
  const from = updateFromAfter(copied, inner.here.updating_from ?? null, version, (v) => existsSync(f.entry(v)));
  setUpdateFrom(from);
  await spawnServer(from !== null ? "updating" : "starting");
}

/** The update under way, in memory and in the app's record (null once it answered or went back). */
function setUpdateFrom(from: string | null): void {
  inner.updateFrom = from;
  if ((inner.here.updating_from ?? null) === from) return;
  if (from === null) delete inner.here.updating_from;
  else inner.here.updating_from = from;
  saveHere(inner.here);
}

/** The folder's port, or, when another program listens there now, the next free one (its address moves with it): the server never starts behind someone else's answers. */
async function portHere(f: Folder): Promise<number> {
  const port = portOf(f);
  if (port === null) throw new Error("no PORT in .env");
  if (await portFree(port)) return port;
  note(`port ${port} is taken on this computer: moving to another`);
  return movePort(f, port);
}

async function spawnServer(next: Phase): Promise<void> {
  const launch = launchOf();
  if (!launch) throw new Error("the server's files aren't in place");
  const port = await portHere(launch.folder);
  const child = await launchSpawn(launch);
  inner.generation += 1;
  inner.pid = child.pid ?? null;
  inner.answered = false;
  inner.served = false;
  if (inner.failed === 0) inner.tryingSince = Date.now();
  inner.phase = next;
  const generation = inner.generation;
  emitStatus();
  let buffered = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    buffered += chunk.toString("utf8");
    for (let at = buffered.indexOf("\n"); at >= 0; at = buffered.indexOf("\n")) {
      note(Array.from(buffered.slice(0, at)).slice(0, 500).join(""));
      buffered = buffered.slice(at + 1);
    }
  });
  void watch(child, generation, port, launch.folder);
}

/** Waits for the child to answer, then for it to stop, and decides what comes next. */
async function watch(child: ChildProcess, generation: number, port: number, f: Folder): Promise<void> {
  // Starts that keep stopping before they answer share one wait (3 minutes in all, not each).
  const since = inner.tryingSince ?? Date.now();
  const pid = child.pid ?? 0;
  const isCurrent = () => inner.generation === generation;
  let timedOut = false;
  // Set by the exit listener: read through an object, so the flow analysis doesn't take them for unchanged.
  const exit: { code: number | null; signal: NodeJS.Signals | null; done: boolean } = {
    code: null,
    signal: null,
    done: false,
  };
  const done = new Promise<void>((resolve) => {
    child.once("exit", (exitCode, exitSignal) => {
      exit.code = exitCode;
      exit.signal = exitSignal;
      exit.done = true;
      resolve();
    });
  });
  while (!exit.done) {
    if (inner.answered) {
      await done;
      break;
    }
    // Its own answer only: whatever else holds the port answers health too.
    if (readyPid(f) === pid && (await healthy(port))) {
      inner.answered = true;
      inner.failed = 0;
      inner.otherBuild = false;
      const recovered = inner.hadInterruption;
      inner.hadInterruption = false;
      setUpdateFrom(null);
      setPhase("running");
      keepAwake(pid);
      hostSync.trigger();
      hooks.coverServerHereReady(recovered);
      void ensureServed();
      await done;
      break;
    }
    if (Date.now() - since > ANSWER_WITHIN_MS && isCurrent()) {
      note("it didn't answer within 3 minutes");
      timedOut = true;
      child.kill("SIGKILL");
    }
    await Promise.race([done, sleep(300)]);
  }
  forgetPipe(pid);
  const code = exit.code;
  const signal = exit.signal;
  if (!isCurrent()) return;
  inner.pid = null;
  inner.phase = "stopped";
  const answered = inner.answered;
  if (!answered && !inner.onPurpose) inner.failed = failedStarts(inner.failed, timedOut);
  if (!inner.onPurpose) {
    const now = Date.now();
    inner.stops.push(now);
    while (inner.stops.length > 0 && now - (inner.stops[0] ?? now) > STOPS_WINDOW_MS) inner.stops.shift();
  }
  const next = nextAfter(inner.onPurpose, code, answered, inner.failed, inner.updateFrom);
  inner.lastExit = {
    code,
    signal,
    reason: exitReason(inner.onPurpose, timedOut, code, next),
    at: new Date().toISOString(),
  };
  if (next.kind === "restart" || next.kind === "newPort" || next.kind === "upgrade" || next.kind === "goBack") {
    inner.restarts += 1;
  }
  // Starting again by itself is never "stopped": nobody has to start it.
  if (next.kind !== "nothing" && next.kind !== "giveUp" && next.kind !== "otherBuild") inner.phase = "restarting";
  if (answered) {
    // Its host homes pause until it answers again (the next sync starts them).
    void runners.rescan();
  }
  if (signal !== null) note(`agentes-server exited with signal ${signal}`);
  else if (code !== null) note(`agentes-server exited with ${code}`);
  switch (next.kind) {
    case "nothing":
      setPhase("stopped");
      break;
    case "restart": {
      setPhase("restarting");
      if (answered) {
        inner.hadInterruption = true;
        hooks.coverOverServerHere();
      }
      // Refused because a server left from before still holds the folder: that one goes first.
      if (code === EXIT.LOCKED) await stopLeftover(f);
      if (answered && inner.stops.length >= 3) {
        inner.stops = [];
        notify("hereRestarted", "hereRestartedBody", null);
      }
      await sleep(next.delayMs);
      if (inner.generation === generation && !inner.onPurpose && inner.pid === null && inner.here.run) {
        try {
          await spawnServer("starting");
        } catch (error) {
          note(`restart: ${errorText(error)}`);
          failedToStart();
        }
      }
      break;
    }
    case "upgrade":
      try {
        await upgrade(next.from);
      } catch (error) {
        note(`database upgrade: ${errorText(error)}`);
        failedToStart();
      }
      break;
    // Its port was taken meanwhile: the start moves to a free one.
    case "newPort":
      try {
        await spawnServer("starting");
      } catch (error) {
        note(`port: ${errorText(error)}`);
        failedToStart();
      }
      break;
    case "goBack": {
      const from = appVersion();
      let back: string | null = null;
      try {
        goBack(f, from, next.to);
      } catch (error) {
        back = errorText(error);
      }
      inner.updateFrom = null;
      delete inner.here.updating_from;
      inner.failed = 0;
      if (back === null) {
        inner.backTo = next.to;
        inner.here.skip = from;
      }
      saveHere(inner.here);
      try {
        if (back !== null) throw new Error(back);
        await spawnServer("starting");
        notify("hereBack", "hereBackBody", next.to);
      } catch (error) {
        note(`going back: ${errorText(error)}`);
        failedToStart();
      }
      break;
    }
    case "otherBuild":
      await otherBuildFound();
      break;
    case "giveUp":
      failedToStart();
      break;
  }
}

/**
 * The folder's database was migrated by another build (agentes.chat keeps its server in `~/.agentes` too): it says so
 * like any start that fails, and the welcome window asks whether TALOS starts with a new database or the other app
 * keeps this one (`settleOtherBuild`). A setup under way asks on its own screen.
 */
async function otherBuildFound(): Promise<void> {
  inner.otherBuild = true;
  inner.failed = 0;
  // Its previous copy can't open it either: never back to it, now or at the next start.
  setUpdateFrom(null);
  note("another build (such as agentes.chat) migrated this folder's database: TALOS asks what to do with it");
  failedToStart();
  if (settingUp()) return;
  setWelcomeMode("owner");
  await hooks.present("welcome");
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The dump-and-restore upgrade across a Postgres major: the previous copy dumps, this one restores (the old database moves to `backups/`); then it starts. */
async function upgrade(from: string | null): Promise<void> {
  const launch = launchOf();
  if (!launch) throw new Error("the server's files aren't in place");
  if (from === null) throw new Error("no previous version to read the database with");
  const old: Launch = { ...launch, version: from };
  setPhase("updating");
  makePrivateDir(launch.folder.backups());
  const dump = join(launch.folder.backups(), `upgrade-${from}-${unixStamp()}.sql`);
  // A database move is never cut short by a click.
  let ran = await launchRun(old, ["db", "dump", "--out", dump], MOVE_WAIT_MS, () => false);
  if (ran.code !== 0) throw new Error(`dump ended with ${ran.code} (${ran.cut}): ${ran.err.trim()}`);
  ran = await launchRun(launch, ["db", "restore", "--in", dump], MOVE_WAIT_MS, () => false);
  if (ran.code !== 0) throw new Error(`restore ended with ${ran.code} (${ran.cut}): ${ran.err.trim()}`);
  rmSync(dump, { force: true });
  // The copy took its own time: the upgraded start gets the whole wait.
  freshStart();
  await spawnServer("updating");
}

/** Its port `old` is taken by something else: the next free one, and the address with it. */
async function movePort(f: Folder, old: number): Promise<number> {
  const port = await freePort();
  if (port === null) throw new Error("no free port between 4310 and 4329");
  const reach = reached();
  const entries: Array<[string, string]> = [["PORT", String(port)]];
  if (!reach) entries.push(["PUBLIC_URL", loopbackUrl(port)]);
  writeEnv(f, entries);
  if (reach) {
    // Its share still leads to the old port: it goes now, and comes back on the new one once the server answers there (`ensureServed`).
    await unserveHere();
  } else {
    servers.replace(loopbackUrl(old), loopbackUrl(port));
    hooks.followMove(loopbackUrl(old));
  }
  return port;
}

/** Reach is on: its address for people is the Tailscale one. */
const reached = (): boolean => publicUrl()?.startsWith("https://") ?? false;

/**
 * With reach on, Tailscale shares the server while it runs here: again after every start, and every minute until that
 * worked (`host-sync.ts`). It stops sharing whenever the server stops here (`unserveHere`), so the tailnet address
 * never leads to whatever listens on the port meanwhile.
 */
export async function ensureServed(): Promise<void> {
  const url = publicUrl();
  if (!url?.startsWith("https://")) return;
  if (!isRunning() || inner.served) return;
  const f = folder();
  const port = portOf(f);
  if (port === null) return;
  // Nobody is there to allow HTTPS now: asked for it, it stops (reach turned on again asks the person).
  let asked = false;
  let shared: string | null = null;
  let down = false;
  try {
    shared = await tailscale.serve(
      port,
      () => {
        asked = true;
      },
      () => asked,
    );
  } catch (error) {
    down = (error as ServeError | undefined)?.reason === "notConnected";
  }
  if (inner.tailnetDown !== down) {
    inner.tailnetDown = down;
    emitStatus();
  }
  if (shared === null || !isRunning()) return;
  if (shared !== url) {
    // Tailscale shares it at another address now (this device was renamed, or another share took 443): it moves there
    // instead of sharing at an address nobody can open. Not while a reach change or a setup runs.
    const moved = shared;
    await busy.tryRun(async () => {
      note(`Tailscale shares it at ${moved}, not ${url}: moving there`);
      const was = await windowUser(url);
      const showing = servers.current()?.origin === url;
      if (await moveAddress(f, url, moved)) {
        emitStatus();
        if (showing) await followWindow(f, port, moved, was).catch(() => {});
      }
    });
    return;
  }
  inner.served = true;
  hooks.coverServerHereReady();
}

/**
 * Tailscale's state, read again every minute while reach is on and the server runs (`host-sync.ts`): Tailscale turned
 * off on this computer means nobody else reaches it, and its line says so; back on, it is shared again.
 */
export async function checkTailnet(): Promise<void> {
  if (!reached() || !isRunning()) return;
  const down = (await tailscale.tailnet()).state !== "on";
  const changed = inner.tailnetDown !== down;
  inner.tailnetDown = down;
  // Shared again once it is back (`ensureServed`).
  if (down) inner.served = false;
  if (changed) emitStatus();
}

/**
 * This Mac stays awake while the server runs here, for the agents' work and its nightly backup, and for people reaching
 * it from their phones and computers (`caffeinate -i -w <the server>`, which ends by itself when the server does).
 * Other systems: nothing.
 */
function keepAwake(serverPid: number): void {
  if (!isMac()) return;
  void letSleep();
  const child = spawn("/usr/bin/caffeinate", ["-i", "-w", String(serverPid)], { stdio: "ignore" });
  child.once("error", () => {});
  const id = child.pid;
  if (id === undefined) return;
  inner.awake = id;
  // Forgotten when it ends (with the server, or `letSleep`): its pid is never signalled again once another process may have it.
  child.once("exit", () => {
    if (inner.awake === id) inner.awake = null;
  });
}

/** This Mac may sleep again (reach turned off; the server stopping ends `caffeinate` by itself). */
async function letSleep(): Promise<void> {
  const pid = inner.awake;
  inner.awake = null;
  if (pid === null || isWindows() || !pidAlive(pid)) return;
  await stopPid(pid, 500, () => !pidAlive(pid));
}

/** Tailscale stops sharing the server here (it stopped here, or the app quits). */
async function unserveHere(): Promise<void> {
  const url = publicUrl();
  if (url?.startsWith("https://")) await tailscale.unserve(url);
  inner.served = false;
}

/** Stops it and waits (at most the grace period, then it is killed). `forget`: no longer started with the app. */
export async function stop(forget: boolean): Promise<void> {
  inner.onPurpose = true;
  if (forget) {
    inner.here.run = false;
    delete inner.here.hold;
    saveHere(inner.here);
  }
  const pid = inner.pid;
  if (pid !== null) {
    await stopPid(pid, STOP_GRACE_MS, () => inner.pid === null);
    // The watcher marks it stopped; this covers a kill it never saw.
    const deadline = Date.now() + 2000;
    while (inner.pid !== null && Date.now() < deadline) await sleep(50);
  }
  emitStatus();
}

/** Waits for a start to answer, or to give up, or for Cancel (and quitting); the phase it ended in. */
async function waitRunning(): Promise<Phase> {
  const deadline = Date.now() + ANSWER_WITHIN_MS + 30_000;
  for (;;) {
    const now = inner.phase ?? "stopped";
    if (now === "running" || now === "failing" || Date.now() > deadline || cancelFlag) return now;
    await sleep(200);
  }
}

/** A start of the app's own doing (not after an exit): a new series of tries. */
function freshStart(): void {
  inner.onPurpose = false;
  inner.failed = 0;
}

async function restart(): Promise<void> {
  await stop(false);
  freshStart();
  await spawnServer("starting");
  if ((await waitRunning()) !== "running") throw "start";
}

/** At the app's start: what it knew, and the server started when the app runs it. */
export function load(): void {
  let here: HereFile;
  try {
    here = parseHere(readFileSync(herePath(), "utf8"));
  } catch {
    here = { run: false, owner: false };
  }
  const hold = here.hold;
  inner.here = here;
  // A brand-new setup finished today: don't interrupt its first day with a catch-up nightly backup 60 s after launch.
  if (here.installed_on === today()) inner.nightlyTried = here.installed_on;
  nightly();
  if (!runs()) return;
  if (hold === undefined) {
    start();
    return;
  }
  const left = holdLeft(hold.until ?? null, nowSecs());
  if (left.kind === "untilStart") emitStatus();
  else if (left.kind === "for") releaseAt(hold.until ?? 0);
  else {
    setHold(null);
    start();
  }
}

const nowSecs = (): number => Math.floor(Date.now() / 1000);

function setHold(hold: { until?: number } | null): void {
  if (hold === null) delete inner.here.hold;
  else inner.here.hold = hold;
  saveHere(inner.here);
  emitStatus();
}

/**
 * Stop, by the person: it stays stopped until Start (`minutes` null), or starts again by itself after `minutes`.
 * Tailscale stops sharing it and the agents of its workspaces stop working here meanwhile, as with any stop.
 */
export async function holdStopped(minutes: number | null): Promise<void> {
  const until = minutes === null ? undefined : nowSecs() + minutes * 60;
  await stopByHand(false);
  setHold(until === undefined ? {} : { until });
  // A page of it on screen: the cover says it is stopped, until when, and offers Start now or another server.
  hooks.coverOverServerHere();
  if (until !== undefined) releaseAt(until);
}

/** Start, by the person (the popover, Preferences, the menus): any hold ends. */
export function startByHand(): void {
  // A menu built before an erase may still offer Start: nothing to start without the app's own install.
  if (installed(folder()) !== "app") return;
  if (inner.here.hold !== undefined) setHold(null);
  start();
}

/** At `until`, a stop "for an hour" ends: it starts again, unless the person changed it meanwhile. */
function releaseAt(until: number): void {
  emitStatus();
  setTimeout(
    () => {
      if (inner.here.hold?.until === until && runs()) {
        setHold(null);
        start();
      }
    },
    Math.max(0, until - nowSecs()) * 1000,
  );
}

/**
 * The person stopped it (Stop, "Stop running it here…"): Tailscale stops sharing it too, and the agents of its
 * organizations stop working here until it runs again (their homes stay).
 */
export async function stopByHand(forget: boolean): Promise<void> {
  await stop(forget);
  await unserveHere();
  await runners.rescan();
}

/** Quitting, logging out, an update: the server finishes and stops (before the app goes), and a setup under way stops waiting. */
export async function shutdown(): Promise<void> {
  cancelFlag = true;
  inner.onPurpose = true;
  if (nightlyTimer) clearInterval(nightlyTimer);
  const pid = inner.pid;
  if (pid !== null) await stopPid(pid, STOP_GRACE_MS, () => inner.pid === null);
  if (runs()) await unserveHere();
}

// ───────────────────────────── signing the window in ─────────────────────────────

/** The main window on the server here, signed in as its owner (a one-time sign-in the window trades itself). */
async function openSignedIn(origin: string, token: string): Promise<void> {
  servers.choose(origin);
  await hooks.showUrl(`${origin}/desktop/handover#token=${token}`);
}

/** The window follows the server to `url`: signed in as the owner when it was the owner (`signInOwner`), else on that address's sign-in page. */
async function followWindow(f: Folder, port: number, url: string, was: string | null): Promise<void> {
  if (was !== null) {
    try {
      const { token, userId } = await ownerSignInAs(f, port);
      if (signInOwner(was, userId)) return await openSignedIn(url, token);
    } catch {
      // The sign-in page instead.
    }
  }
  await hooks.showUrl(new URL(url).toString());
}

/**
 * The site's sign-in asked to sign the owner in ("Continue on this Mac", `this_mac` `signIn`). Refused with
 * `owner_gone` or `owner_none`, which the page explains; with no account left, the welcome window opens on the
 * account step to make the new owner (setting up again over the same folder only adds the owner).
 */
export async function signInWindow(origin: string): Promise<void> {
  if (!(await answersWithin(origin, 0))) throw "not running";
  const f = folder();
  const port = portOf(f);
  if (port === null) throw "no port";
  let token: string;
  try {
    token = await ownerSignIn(f, port, null);
  } catch (refused) {
    const { status, code } = refused as Refused;
    if (code !== null && code !== undefined) {
      // A setup on screen makes the owner itself: its account step may be under way.
      if (code === "owner_none" && !settingUp()) {
        saveOwner(false);
        setWelcomeMode("owner");
        await hooks.present("welcome");
      }
      throw code;
    }
    throw `sign-in refused (${status})`;
  }
  // The key signs in, so there is an owner, whatever was saved (a setup that made one, then stopped).
  saveOwner(true);
  await openSignedIn(origin, token);
}

/** Whether the server here has an owner, saved and told to the windows when it changed. */
function saveOwner(owner: boolean): void {
  if (inner.here.owner === owner) return;
  inner.here.owner = owner;
  saveHere(inner.here);
  emitStatus();
}

function notify(titleKey: string, bodyKey: string, version: string | null): void {
  const labels = hooks.menuLabels();
  const title = labels[titleKey];
  if (title === undefined) return;
  const body = labels[bodyKey] ?? "";
  const fill = (s: string) => s.replaceAll("{version}", version ?? "");
  markNotice();
  void import("./notify").then((m) => m.systemNotify(fill(title), fill(body)));
}

// ───────────────────────────── setting it up ─────────────────────────────

function step(name: SetupStep, state: StepState): void {
  sayStep({ step: name, state });
}

/** A step's change on screen, and in Copy details' timeline. */
function sayStep(event: StepChange): void {
  const secs = inner.settingUp === null ? 0 : (Date.now() - inner.settingUp) / 1000;
  note(`setup ${secs.toFixed(1)} s: ${event.step} ${event.state}`);
  emitTo("welcome", STEP_EVENT, event);
}

/** The setup's way out of a step: "cancelled" (no step event) after Cancel, else the step failed, said on screen and why in Copy details. */
function ended(name: SetupStep, why: string): string {
  if (cancelFlag) return "cancelled";
  note(why);
  step(name, "failed");
  return name;
}

function goOn(): void {
  if (cancelFlag) throw "cancelled";
}

/**
 * Makes the folder and the database, starts the server, makes the owner, makes this computer the agents' computer,
 * turns reach on when asked, then opens the main window there, signed in. Each step says when it starts and ends;
 * reach failing never stops the rest. Throws the step that failed, or "cancelled". Nothing of it is kept
 * (`local-server.json`, the mark's removal, Open at login) until every step is done: `setUp` undoes the rest.
 */
async function install(choice: LocalChoice): Promise<void> {
  await busy.run(async () => {
    const fail = (name: SetupStep, why: string): never => {
      throw ended(name, why);
    };
    goOn();
    step("database", "active");
    const f = folder();
    if (installed(f) === "terminal") fail("database", "a server installed from the terminal uses this folder");
    const version = appVersion();
    const dir = bundle() ?? fail("database", "this build doesn't carry the server");
    const bun = runnerBinary() ?? fail("database", "the app's runner binary isn't there");
    // A setup that never finished (a crash, a power cut) left its database: it goes first.
    await discardUnowned(f);
    let first: Copied;
    try {
      await prepare(f, choice.usage, freePort);
      first = await installVersionAsync(f, dir, version);
    } catch (error) {
      return fail("database", `setting up ${f.path}: ${errorText(error)}`);
    }
    if (first.kind === "first" || !existsSync(f.db())) {
      if (!existsSync(f.db())) {
        try {
          writePrivate(f.pending(), "", true);
        } catch (error) {
          fail("database", `the setup's mark: ${errorText(error)}`);
        }
      }
      let ran: Ran;
      try {
        ran = await launchRun({ bun, folder: f, version }, ["migrate"], ANSWER_WITHIN_MS, cancelled);
      } catch (error) {
        return fail("database", `migrate: ${errorText(error)}`);
      }
      if (ran.code === EXIT.OTHER_BUILD) {
        // The setup's screen asks what to do with it (the folder stays as it is).
        inner.otherBuild = true;
        fail("database", "another build (such as agentes.chat) migrated this folder's database");
      }
      if (ran.code !== 0) fail("database", `migrate ended with ${ran.code} (${ran.cut}): ${ran.err.trim()}`);
    }
    // Reach left off this time: its address is this computer's again before it starts.
    if (!choice.reach && reached()) {
      try {
        await addressHere(f);
      } catch (error) {
        fail("database", `address: ${errorText(error)}`);
      }
    }
    goOn();
    step("database", "done");

    inner.here.run = true;
    delete inner.here.hold;
    inner.failed = 0;
    inner.backTo = null;
    inner.onPurpose = false;
    const port = await startWithOwner(f, choice, fail);
    goOn();
    step("account", "done");

    step("computer", "active");
    await hostSync.syncNow([]);
    goOn();
    step("computer", "done");

    if (choice.reach) {
      step("reach", "active");
      let problem: ServeError | null = null;
      try {
        await reachOn();
      } catch (error) {
        problem = error as ServeError;
      }
      goOn();
      if (problem === null) step("reach", "done");
      else sayStep({ step: "reach", state: "warn", reason: problem });
    }

    // Every step is done: it is kept, and nothing from here on undoes it.
    rmSync(f.pending(), { force: true });
    // Skip today's catch-up nightly backup: the database was just created and must not be stopped 60 s into first run.
    const setupDay = today();
    inner.here.installed_on = setupDay;
    inner.nightlyTried = setupDay;
    saveHere(inner.here);
    await enableAutostart();
    emitStatus();
    // The main window opens signed in, or else on the server's sign-in page, whose "Continue on this Mac" signs the
    // owner in: never a setup that ends in an error with every step done.
    const origin = publicUrl();
    if (origin) {
      try {
        let token: string;
        try {
          token = await ownerSignIn(f, port, null);
        } catch (refused) {
          throw `the owner's sign-in: the server answered ${(refused as Refused).status}`;
        }
        await openSignedIn(origin, token);
      } catch (why) {
        note(String(why));
        servers.choose(origin);
        try {
          await hooks.showUrl(new URL(origin).toString());
        } catch {
          // The window comes up with the cover's own page.
        }
      }
    }
  });
}

/** Open at login, as the setup's last step leaves it. */
let autostartEnabler: (() => Promise<void>) | null = null;

export function setAutostartEnabler(enabler: (() => Promise<void>) | null): void {
  autostartEnabler = enabler;
}

async function enableAutostart(): Promise<void> {
  try {
    await autostartEnabler?.();
  } catch {
    // Open at login is the person's to change in Preferences.
  }
}

/** The setup's start and account steps: the server answers as the app's own child, then its owner exists (kept in memory until the setup is done). Its port. */
async function startWithOwner(
  f: Folder,
  choice: LocalChoice,
  fail: (name: SetupStep, why: string) => never,
): Promise<number> {
  step("start", "active");
  if (inner.pid === null) {
    await stopLeftover(f);
    try {
      await spawnServer("starting");
    } catch (error) {
      fail("start", `start: ${errorText(error)}`);
    }
  }
  if ((await waitRunning()) !== "running") fail("start", "it didn't answer");
  goOn();
  step("start", "done");

  step("account", "active");
  const port = portOf(f);
  if (port === null) return fail("account", "no PORT in .env");
  const who: [string, string] | null = choice.name && choice.email ? [choice.name, choice.email] : null;
  try {
    await ownerSignIn(f, port, who);
  } catch (refused) {
    fail("account", `the owner's account: the server answered ${(refused as Refused).status}`);
  }
  inner.here.owner = true;
  return port;
}

function reachStage(stage: ReachStage): void {
  emit(REACH_EVENT, stage);
}

/**
 * Reach on: Tailscale shares the server, `PUBLIC_URL` becomes that address and the server starts again there; the
 * server list follows. The address, or (thrown) why it didn't work. Each stage is said as it starts (`REACH_EVENT`),
 * and Tailscale's page for allowing HTTPS as soon as it names it.
 */
async function reachOn(): Promise<string> {
  const f = folder();
  const port = portOf(f);
  if (port === null) throw { reason: "serve" } satisfies ServeError;
  reachStage({ stage: "sharing" });
  reachStopFlag = false;
  const asks = (url: string) => {
    inner.httpsUrl = url;
    reachStage({ stage: "approve", url });
  };
  // "Stop waiting", or Cancel and quitting while it is set up.
  const stopped = () => reachStopFlag || cancelFlag;
  let url: string;
  try {
    url = await tailscale.serve(port, asks, stopped);
  } catch (reason) {
    const error = reason as ServeError;
    if (error.reason === "https") inner.httpsUrl = error.url;
    throw error;
  }
  const old = publicUrl();
  inner.served = true;
  inner.tailnetDown = false;
  const pid = inner.pid;
  // Already its address (reach was on before): the server has it, no restart.
  if (old === url) {
    if (pid !== null) keepAwake(pid);
    return url;
  }
  reachStage({ stage: "restarting" });
  if (!(await moveAddress(f, old, url))) throw { reason: "start" } satisfies ServeError;
  return url;
}

/**
 * Its address moves from `old` to `next` (its settings, the app's list) and it starts again there. When it doesn't
 * answer there, back to `old`, so the switch, the list and the window never point where it doesn't answer.
 */
async function moveAddress(f: Folder, old: string | null, next: string): Promise<boolean> {
  try {
    writeEnv(f, [["PUBLIC_URL", next]]);
  } catch {
    return false;
  }
  if (old) servers.replace(old, next);
  try {
    await restart();
    return true;
  } catch {
    // Back to where it was.
  }
  if (old) {
    try {
      writeEnv(f, [["PUBLIC_URL", old]]);
    } catch {
      // The restart below says whether it answers.
    }
    servers.replace(next, old);
    if (servers.isLoopback(old)) {
      await tailscale.unserve(next);
      inner.served = false;
    }
    await restart().catch(() => {});
  }
  return false;
}

/** Its address back to this computer's loopback, and Tailscale stops sharing it; the server reads it at start. */
async function addressHere(f: Folder): Promise<string> {
  const port = portOf(f);
  if (port === null) throw new Error("no port");
  const local = loopbackUrl(port);
  const old = publicUrl();
  if (old && old !== local) {
    await tailscale.unserve(old);
    servers.replace(old, local);
  }
  inner.served = false;
  inner.tailnetDown = false;
  await letSleep();
  writeEnv(f, [["PUBLIC_URL", local]]);
  return local;
}

async function reachOff(): Promise<string> {
  const f = folder();
  const local = await addressHere(f);
  reachStage({ stage: "restarting" });
  await restart();
  return local;
}

// ───────────────────────────── backups ─────────────────────────────

/** Runs `tar`, to its end. */
function tar(args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    execFile("tar", args, { windowsHide: true }, (error) => resolve(!error));
  });
}

/**
 * "Back up now": the server stops for a moment while its database, files and settings are copied into
 * `backups/agentes-<date>.tar.gz` (the two newest stay), then starts again.
 */
export async function backup(): Promise<string> {
  const f = folder();
  const wasRunning = inner.pid !== null;
  makePrivateDir(f.backups());
  const name = `agentes-${localStamp()}.tar.gz`;
  const out = join(f.backups(), name);
  if (wasRunning) {
    inner.hadInterruption = true;
    hooks.coverOverServerHere();
    await stop(false);
  }
  const parts = DATA_PARTS.filter((p) => existsSync(join(f.path, p)));
  // Under a temporary name until it's whole: a quit in the middle (the night's update) never leaves a cut file that lists as the newest backup.
  const tmp = join(f.backups(), `${name}.tmp`);
  let ok = await tar(["-czf", tmp, "-C", f.path, ...parts]);
  if (ok) {
    try {
      renameSync(tmp, out);
    } catch {
      ok = false;
    }
  }
  if (!ok) rmSync(tmp, { force: true });
  if (wasRunning) {
    freshStart();
    await spawnServer("starting").catch(() => {});
  }
  if (!ok) {
    inner.backupProblem = "backup";
    emitStatus();
    throw "the copy didn't finish";
  }
  if (process.platform !== "win32") chmodSync(out, 0o600);
  prune(f.backups(), "agentes-", KEEP_BACKUPS, []);
  inner.backupProblem = copyOut(out) ? null : "copy";
  emitStatus();
  return out;
}

/**
 * The new backup copied to the "Copy to" folder too (under a temporary name until it's whole), where the two newest
 * stay. False when it didn't get there; true with no such folder.
 */
function copyOut(file: string): boolean {
  const dir = inner.here.backup_copy;
  if (dir === undefined) return true;
  const base = basename(file);
  const tmp = join(dir, `${base}.tmp`);
  let copied = false;
  try {
    if (statSync(dir).isDirectory()) {
      copyFileSync(file, tmp);
      renameSync(tmp, join(dir, base));
      copied = true;
    }
  } catch {
    copied = false;
  }
  if (!copied) {
    rmSync(tmp, { force: true });
    note(`backup: it didn't reach ${dir}`);
    return false;
  }
  for (const old of backupFiles(dir).slice(KEEP_BACKUPS)) rmSync(old.path, { force: true });
  return true;
}

/**
 * Once a minute while the app is open: the nightly backup when it's due, the switch is on and the server runs here.
 * A minute's sleep that lasted a night (the computer slept) is caught up at the next check.
 */
export function nightly(): void {
  if (nightlyTimer) clearInterval(nightlyTimer);
  nightlyTimer = setInterval(() => {
    void (async () => {
      if (!(inner.here.nightly ?? true) || inner.settingUp !== null || !runs()) return;
      const now = localStamp();
      const f = folder();
      const newest = backupFiles(f.backups())[0];
      const last = newest
        ? (newest.path.split(/[\\/]/).pop() ?? "").replace(/^agentes-/, "").replace(/\.tar\.gz$/, "")
        : null;
      if (!nightlyDue(now, last, inner.nightlyTried)) return;
      // Not under another long operation (a restart, reach, a backup by hand): the next minute then.
      await busy.tryRun(async () => {
        inner.nightlyTried = now.slice(0, 10);
        try {
          await backup();
        } catch (error) {
          note(`nightly backup: ${errorText(error)}`);
        }
      });
    })();
  }, 60_000);
  nightlyTimer.unref?.();
}

/**
 * "Restore…": the server goes back to one of its backups in `backups/`. It stops, what the folder holds now moves
 * aside to `backups/before-restore-<time>` (never deleted), the backup takes its place and it starts again. A backup
 * that doesn't start puts the folder back as it was. Its address and port stay this computer's.
 */
async function restore(file: string): Promise<void> {
  const f = folder();
  if (!backupFiles(f.backups()).some((b) => b.path === file)) throw "not one of its backups";
  const at = unixStamp();
  const unpacked = join(f.backups(), `restore-${at}.tmp`);
  makePrivateDir(unpacked);
  if (!(await tar(["-xzf", file, "-C", unpacked])) || !existsSync(join(unpacked, "data", "talos.db"))) {
    rmSync(unpacked, { recursive: true, force: true });
    throw "unreadable";
  }
  const envNow = readEnv(f);
  const kept: Array<[string, string]> = [];
  for (const key of ["PORT", "PUBLIC_URL"]) {
    const value = envGet(envNow, key);
    if (value !== null) kept.push([key, value]);
  }
  const aside = join(f.backups(), `before-restore-${at}`);
  const had = DATA_PARTS.filter((p) => existsSync(join(f.path, p)));
  const started = async () => {
    freshStart();
    try {
      await spawnServer("starting");
    } catch {
      return false;
    }
    return (await waitRunning()) === "running";
  };
  await stop(false);
  let swapped: string | null = null;
  try {
    makePrivateDir(aside);
    moveParts(f.path, aside);
    moveParts(unpacked, f.path);
    writeEnv(f, kept);
  } catch (error) {
    swapped = errorText(error);
  }
  if (swapped === null && (await started())) {
    rmSync(unpacked, { recursive: true, force: true });
    return;
  }
  note(`restore: it didn't start (${swapped ?? "ok"}), putting back what was there`);
  await stop(false);
  const failed = join(f.backups(), `failed-restore-${at}`);
  let back: string | null = null;
  try {
    makePrivateDir(failed);
    putBack(f.path, aside, failed, had);
  } catch (error) {
    back = errorText(error);
  }
  rmSync(unpacked, { recursive: true, force: true });
  if (back !== null) note(`restore: putting it back failed, the old data is in ${aside}`);
  await started();
  throw "start";
}

/** What "Copy details" copies: versions and state, what the server and the setup said, the end of its log. No secret. */
export function diagnostics(): string {
  const s = status(false);
  const lines = inner.lines.join("\n");
  let log = "";
  try {
    const bytes = readFileSync(folder().log());
    log = bytes.subarray(Math.max(0, bytes.length - 16 * 1024)).toString("utf8");
  } catch {
    log = "";
  }
  const shown = s.phase.charAt(0).toUpperCase() + s.phase.slice(1);
  const summary = formatLifecycleSummary(s.phase, inner.lastExit, inner.restarts);
  return (
    `TALOS app ${appVersion()} (${osName()} ${archName()})\n` +
    `server here: ${shown}, installed package version ${s.installedVersion ?? "unknown"}, ` +
    `internal server version ${s.serverVersion ?? "unknown"}, at ${s.publicUrl ?? ""}, ` +
    `reach ${s.reach ? "on" : "off"}, usage statistics ${s.usage ? "on" : "off"}\n` +
    `${summary}\n\n${lines}\n\n${log}`
  );
}

// ───────────────────────────── erase and start over ─────────────────────────────

/** The server here's addresses in the list: its public one and its loopback one (read from its folder's `.env`). */
export function addresses(): string[] {
  const port = portOf(folder());
  const all = [publicUrl(), port === null ? null : loopbackUrl(port)].filter((a): a is string => a !== null);
  return all.filter((a, i) => all.indexOf(a) === i);
}

/** The server here's addresses leave the list, and the main window goes to the server open now, or hides when none is left. */
export async function leaveList(list: readonly string[]): Promise<void> {
  for (const origin of list) servers.remove(origin);
  const current = servers.current();
  if (current) await hooks.showUrl(current.toString());
  else hooks.hideMain();
}

/**
 * "Erase and start over": it stops, its folder moves whole to a dated one in the home folder (kept, so its data can
 * still be brought back), then what the app kept about it goes: its host homes, its addresses in the list and the main
 * window's cookies there, and `local-server.json`. The welcome window then opens on a new setup. Resolves with where
 * its data went; rejects with why it didn't run (`eraseRefusal`), or why the folder didn't move: `held` (another
 * server holds its lock), `running` (it started again meanwhile), `move` (the rename failed).
 */
async function erase(): Promise<string> {
  const f = folder();
  const home = dirname(f.path);
  const moving = filesMoving(inner.launching, inner.pid, inner.phase);
  const wasRun = inner.here.run;
  const refusal = eraseRefusal(installed(f), settingUp(), moving);
  if (refusal) throw refusal;
  // Read while the folder is there: they live in its `.env`.
  const list = addresses();
  const portNow = portOf(f);
  const local = portNow === null ? null : loopbackUrl(portNow);
  const result = await eraseInOrderHere(f, home, local, list);
  if (result.ok) {
    inner.erased = result.to;
    emitStatus();
    setWelcomeMode("owner");
    await hooks.present("welcome");
    return result.to;
  }
  note(`erase: the folder didn't move (${result.cause}), it stays in ${f.path}`);
  if (wasRun && result.error !== "running") {
    // As after Stop: stopped until Start, and a page of it on screen offers Start.
    setHold({});
    hooks.coverOverServerHere();
  } else {
    emitStatus();
  }
  throw result.error;
}

async function eraseInOrderHere(
  f: Folder,
  home: string,
  local: string | null,
  list: readonly string[],
): Promise<{ ok: true; to: string } | { ok: false; error: string; cause: string }> {
  // Not forgotten yet: until the folder moved, it is still the server here that stopped.
  await stopByHand(false);
  await stopLeftover(f);
  if (inner.pid !== null || inner.launching) return { ok: false, error: "running", cause: "it started again" };
  try {
    notHeld(f);
  } catch (error) {
    return { ok: false, error: "held", cause: errorText(error) };
  }
  let to: string;
  try {
    to = moveAway(f.path, home, today());
  } catch (error) {
    return { ok: false, error: "move", cause: errorText(error) };
  }
  for (const [id, dir] of local ? runnersHostHomes(local) : []) {
    await runners.remove(id).catch(() => {});
    // Gone from the runners' list once the server stopped, so `remove` alone leaves it on disk.
    rmSync(dir, { recursive: true, force: true });
  }
  // The loopback one's too, although a server at another port here shares them: its sign-in is asked again once,
  // where the old session would otherwise meet a new server.
  for (const origin of list) await servers.dropCookies(origin);
  await leaveList(list);
  inner = {
    ...inner,
    here: { run: false, owner: false },
    phase: null,
    failed: 0,
    backTo: null,
    updateFrom: null,
    httpsUrl: null,
    tailnetDown: false,
    backupProblem: null,
  };
  saveHere(inner.here);
  return { ok: true, to };
}

// ───────────────────────────── what the windows ask ─────────────────────────────

/** The checks on what the setup was asked to make. */
export function validChoice(choice: LocalChoice): boolean {
  const check = (s: string | null | undefined, max: number) =>
    s === undefined || s === null || (s.trim().length > 0 && Array.from(s).length <= max);
  return (
    check(choice.name, 100) &&
    check(choice.email, 254) &&
    (choice.name === undefined || choice.name === null) === (choice.email === undefined || choice.email === null)
  );
}

/**
 * `install`, and when it doesn't finish (Cancel, a failure, quitting) the computer as it was before Start: what it
 * started stops, Tailscale shares nothing it didn't, and the database it made goes. Its window closed meanwhile
 * (hidden): a notification when it failed, and opening the app brings the window back on that step; else the window
 * goes (`open_app` brings back any hidden one).
 */
export async function setUp(choice: LocalChoice): Promise<void> {
  const wasRun = inner.here.run;
  const reachBefore = reached();
  const f = folder();
  cancelFlag = false;
  inner.settingUp = Date.now();
  let failure: unknown = null;
  try {
    await install(choice);
  } catch (error) {
    failure = error;
  }
  if (failure !== null) {
    const pending = existsSync(f.pending());
    // Its owner lived in that database.
    if (pending) inner.here.owner = false;
    // Stops it, unshares it and pauses its homes; `local-server.json` says it doesn't run here.
    if (!wasRun) await stopByHand(true);
    if (!reachBefore && reached()) await addressHere(f).catch(() => {});
    if (pending) await discardUnowned(f);
  }
  if (hooks.welcomeHidden()) {
    // Done, or stopped from the popover or Preferences: the window goes; a failure tells.
    if (failure !== null && failure !== "cancelled") notify("setupFailed", "setupFailedBody", null);
    else hooks.destroyWelcome();
  }
  inner.settingUp = null;
  cancelFlag = false;
  emitStatus();
  if (failure !== null) throw failure;
}

/** Cancel while it is set up (Esc too): every wait of the setup ends, and `setUp` undoes it. */
export function cancelSetup(): void {
  if (settingUp()) cancelFlag = true;
}

/** Start from a window: the same as `startByHand`, with the checks. */
export function startFromWindow(): void {
  if (installed(folder()) !== "app") throw "not set up here";
  if (erasingFlag) throw "erasing";
  inner.here.run = true;
  // Start ends a stop the person asked to keep.
  delete inner.here.hold;
  inner.failed = 0;
  inner.backTo = null;
  saveHere(inner.here);
  start();
}

/**
 * Stop: `forget` stops running it here; otherwise it stays stopped until Start, or for `minutes` (an hour, from the
 * popover's choices) and then starts again by itself. Either way it no longer starts when the app opens again.
 */
export async function stopFromWindow(forget: boolean, minutes: number | null): Promise<void> {
  // The popover's Stop during a setup is its Cancel.
  cancelSetup();
  // At most a day: a longer stop is "until Start".
  const kept = minutes !== null && minutes >= 1 && minutes <= 24 * 60 ? minutes : null;
  if (forget) {
    await stopByHand(true);
    await leaveList(addresses());
  } else {
    await holdStopped(kept);
  }
}

export async function eraseFromWindow(): Promise<string> {
  return busy.run(async () => {
    erasingFlag = true;
    try {
      return await erase();
    } finally {
      erasingFlag = false;
    }
  });
}

/** Whether the folder's database is another build's, until the person chose (the welcome window opens on its question). */
export const otherBuild = (): boolean => inner.otherBuild;

/**
 * What to do with a database another build migrated. `fresh`: it stops, the folder's `db` is renamed beside it
 * (`db-other-app-<date>`, kept whole, `otherAppFolder`), and the next setup makes a new database and a new owner;
 * resolves with where it went. `keep`: the other app keeps it, and TALOS no longer runs a server there (its
 * addresses leave the list); resolves with null. Nothing is deleted either way. Rejects with `none` (no such
 * database), `starting` (a setup or a start is under way), `running` (it started again meanwhile), `held` (another
 * server has the folder) or `move` (the rename failed: the database stays where it was).
 */
async function settleOtherBuild(choice: "fresh" | "keep"): Promise<string | null> {
  if (!inner.otherBuild) throw "none";
  if (settingUp() || filesMoving(inner.launching, inner.pid, inner.phase)) throw "starting";
  if (choice === "keep") {
    inner.otherBuild = false;
    if (inner.here.run) {
      await stopByHand(true);
      await leaveList(addresses());
    }
    emitStatus();
    return null;
  }
  const f = folder();
  await stopLeftover(f);
  if (inner.pid !== null || inner.launching) throw "running";
  try {
    notHeld(f);
  } catch (error) {
    note(`new database: ${errorText(error)}`);
    throw "held";
  }
  const to = otherAppFolder(f.path, today(), taken);
  try {
    if (to === null) throw new Error("no free name");
    renameSync(f.db(), to);
  } catch (error) {
    note(`new database: the other build's didn't move (${errorText(error)}), it stays in ${f.db()}`);
    throw "move";
  }
  note(`new database: the other build's is kept in ${to}`);
  inner.otherBuild = false;
  inner.keptDb = to;
  // Its owner lived in that database: the setup makes a new one.
  inner.here.owner = false;
  inner.failed = 0;
  inner.backTo = null;
  saveHere(inner.here);
  if (inner.here.run) inner.phase = "stopped";
  emitStatus();
  return to;
}

export function otherBuildFromWindow(choice: "fresh" | "keep"): Promise<string | null> {
  return busy.run(() => settleOtherBuild(choice));
}

export function restartFromWindow(): Promise<void> {
  return busy.run(restart);
}

/** Reach on or off; the main window follows the address, signed in. The reason when it didn't turn on. */
export function reachFromWindow(on: boolean): Promise<ReachResult> {
  return busy.run(async () => {
    const shown = servers.current()?.origin ?? null;
    const wasHere = shown !== null && isHere(shown);
    // Who the window was signed in as there, asked before its address changes (the old one may stop answering).
    const was = wasHere && shown ? await windowUser(shown) : null;
    let url: string;
    try {
      url = on ? await reachOn() : await reachOff();
    } catch (reason) {
      emitStatus();
      return { ok: false, problem: on ? (reason as ServeError) : ({ reason: "back" } satisfies ServeError) };
    }
    emitStatus();
    if (wasHere) {
      const f = folder();
      const port = portOf(f);
      if (port === null) throw "no port";
      reachStage({ stage: "signingIn" });
      await followWindow(f, port, url, was);
    }
    return { ok: true, url };
  });
}

export function stopReach(): void {
  reachStopFlag = true;
}

/** The usage-statistics switch: `TELEMETRY` in `.env` (the server reads it at start, so it starts again). */
export function setUsage(on: boolean): Promise<void> {
  return busy.run(async () => {
    writeEnv(folder(), [["TELEMETRY", on ? "on" : "off"]]);
    const running = inner.pid !== null;
    try {
      if (running) await restart();
    } finally {
      emitStatus();
    }
  });
}

export function backupFromWindow(): Promise<string> {
  return busy.run(backup);
}

/** The nightly backup's switch and the "Copy to" folder (null: none). */
export function setBackups(nightlyOn: boolean, copyTo: string | null): void {
  if (copyTo !== null && !(isAbsolutePath(copyTo) && isDirectory(copyTo))) throw "not a folder";
  if (inner.here.backup_copy !== (copyTo ?? undefined) && inner.backupProblem === "copy") inner.backupProblem = null;
  if (nightlyOn) delete inner.here.nightly;
  else inner.here.nightly = false;
  if (copyTo === null) delete inner.here.backup_copy;
  else inner.here.backup_copy = copyTo;
  saveHere(inner.here);
  emitStatus();
}

const isDirectory = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};
const isAbsolutePath = (path: string): boolean => /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(path);

export function restoreFromWindow(file: string): Promise<void> {
  return busy.run(async () => {
    try {
      await restore(file);
    } finally {
      emitStatus();
    }
  });
}

/**
 * What keeps the server here up after a restart or a power cut (macOS; null where the app can't tell): automatic
 * login, and starting up again after a power failure (`pmset`; null on a Mac without that setting, a laptop).
 */
export async function keepRunning(): Promise<KeepRunning> {
  if (!isMac()) return { autoLogin: null, autoRestart: null };
  const run = (program: string, args: string[]) =>
    new Promise<{ ok: boolean; out: string } | null>((resolve) => {
      execFile(program, args, { encoding: "utf8" }, (error, stdout) =>
        resolve(error && !stdout ? { ok: false, out: "" } : { ok: !error, out: stdout }),
      );
    });
  const login = await run("/usr/bin/defaults", ["read", "/Library/Preferences/com.apple.loginwindow", "autoLoginUser"]);
  const power = await run("/usr/bin/pmset", ["-g"]);
  return {
    autoLogin: login ? login.ok && login.out.trim() !== "" : null,
    autoRestart: power ? autoRestartIn(power.out) : null,
  };
}

/** System Settings at Users & Groups (automatic login) or Energy (start after a power failure). macOS only. */
export function openSystemSettings(page: string): void {
  if (!isMac()) throw "macOS only";
  const url =
    page === "users"
      ? "x-apple.systempreferences:com.apple.preferences.users"
      : page === "energy"
        ? "x-apple.systempreferences:com.apple.preference.energysaver"
        : null;
  if (!url) throw "unknown page";
  execFile("/usr/bin/open", [url], () => {});
}

export const existingEntry = (version: string): boolean => existsSync(folder().entry(version));
