import { randomBytes } from "node:crypto";
import { linkSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { errnoCode } from "./errors";
import { execFileSync } from "./spawn";

/**
 * One runner per home (ADR 0036 §4): `<home>/runner.lock` holds the PID of
 * the runner that took it (`start` or `app`). A second runner on the same
 * home finds a live PID and stops with a clear message; a lock whose PID is
 * gone (a crash) or that an earlier boot left (its PID may be another
 * process's now) is stale and taken over. A native server's data folder is
 * locked the same way, in its own file (`server.lock`).
 *
 * A boxed runner (docs/adr/doug-0108-contained-runner-everywhere.md) has a PID namespace of its own, and each new
 * box numbers its processes from 1 again: a pid an earlier box wrote may be a live process of this one. So the lock
 * says its namespace (`pidNs`), and one from another namespace is stale like one from another boot; a lock that
 * doesn't say it (older versions) is stale when the process now on its pid started after the lock was written.
 */

export const LOCK_FILE = "runner.lock";

export interface LockInfo {
  pid: number;
  mode: string;
  startedAt: string;
  /** The boot of the computer it was taken in (`bootId`); absent in locks from older versions. */
  boot?: string;
  /**
   * What the runner holding it is: the `version` and `protocol` it puts in its `hello`. `status` reports these,
   * never this command's own constants, so a shim from another install can't pass for the runner serving here.
   * Absent in locks from older versions.
   */
  version?: string;
  protocol?: number;
  /** The runner runs in its box (docs/adr/doug-0108-contained-runner-everywhere.md): this pid is its launcher's. */
  boxed?: true;
  /** The PID namespace its pid is numbered in (`pidNamespace`); absent in locks from older versions and off Linux. */
  pidNs?: string;
}

let thisBoot: string | undefined;

/** This boot of the computer, as the system names it; "" where it doesn't say. */
export function bootId(): string {
  if (thisBoot === undefined) {
    try {
      thisBoot =
        process.platform === "linux"
          ? readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim()
          : process.platform === "darwin"
            ? execFileSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], {
                encoding: "utf8",
                stdio: ["ignore", "pipe", "ignore"],
              }).trim()
            : "";
    } catch {
      thisBoot = "";
    }
  }
  return thisBoot;
}

let thisNs: string | undefined;

/** This process's PID namespace, as Linux names it (`pid:[4026531836]`); "" where it doesn't say. */
export function pidNamespace(): string {
  if (thisNs === undefined) {
    try {
      thisNs = process.platform === "linux" ? readlinkSync("/proc/self/ns/pid") : "";
    } catch {
      thisNs = "";
    }
  }
  return thisNs;
}

/** Clock ticks per second of `/proc/<pid>/stat`'s start time: 100 on every Linux the runner supports. */
const CLOCK_TICKS = 100;

/** When the process with this pid (in this namespace) started, in ms since the epoch; null where it can't be read. */
export function processStartedAt(pid: number): number | null {
  if (process.platform !== "linux") return null;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // The command name, in parentheses, may hold spaces: the fields after it are counted from its end.
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const ticks = Number(fields[19]);
    if (!Number.isFinite(ticks)) return null;
    return Date.now() - os.uptime() * 1000 + (ticks / CLOCK_TICKS) * 1000;
  } catch {
    return null;
  }
}

/** Slack for the uptime's rounding, a lock written a while after its process started, and the clock set forward. */
const START_SLACK_MS = 60_000;

/**
 * Why a lock whose pid is alive is still stale, or null when it is held: an earlier boot's, another PID namespace's
 * (an earlier box's), or one whose pid is now a process that started after the lock was written.
 */
function staleWhy(
  holder: LockInfo,
  here: { boot: string; ns: string; startedAt: (pid: number) => number | null },
): string | null {
  if (beforeThisBoot(holder, here.boot)) return "an earlier boot's lock";
  if (holder.pidNs && here.ns && holder.pidNs !== here.ns) return "lock of an earlier box (another PID namespace)";
  const written = Date.parse(holder.startedAt);
  const started = here.startedAt(holder.pid);
  if (started !== null && Number.isFinite(written) && started > written + START_SLACK_MS) {
    return `pid ${holder.pid} is now another process, started after the lock was written`;
  }
  return null;
}

/**
 * Whether a lock was taken before this boot of the computer: its boot isn't this one, or, in a lock
 * that doesn't say its boot (older versions), it was taken before the computer started.
 */
function beforeThisBoot(holder: LockInfo, boot: string): boolean {
  if (holder.boot) return Boolean(boot) && holder.boot !== boot;
  return Date.parse(holder.startedAt) < Date.now() - os.uptime() * 1000;
}

export type LockResult = { ok: true; release: () => void } | { ok: false; holder: LockInfo };

/** Whether a process with this PID exists (EPERM: it exists, it just isn't ours). */
export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return errnoCode(err) === "EPERM";
  }
}

function parseLock(text: string): LockInfo | null {
  try {
    const v = JSON.parse(text) as Partial<LockInfo>;
    if (typeof v.pid !== "number") return null;
    return {
      pid: v.pid,
      mode: typeof v.mode === "string" ? v.mode : "",
      startedAt: typeof v.startedAt === "string" ? v.startedAt : "",
      ...(typeof v.boot === "string" ? { boot: v.boot } : {}),
      ...(typeof v.version === "string" && v.version ? { version: v.version } : {}),
      ...(typeof v.protocol === "number" ? { protocol: v.protocol } : {}),
      ...(v.boxed === true ? { boxed: true as const } : {}),
      ...(typeof v.pidNs === "string" && v.pidNs ? { pidNs: v.pidNs } : {}),
    };
  } catch {
    return null;
  }
}

const readText = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

export function readLock(home: string, file = LOCK_FILE): LockInfo | null {
  const text = readText(path.join(home, file));
  return text === null ? null : parseLock(text);
}

/**
 * Takes the home's lock for this process, or says who holds it. The lock is written whole and then
 * linked into place, so it never exists without its PID; a stale one is moved aside and removed only
 * if it is still the one judged stale, so two processes taking it over at once never both get it.
 */
export function acquireLock(
  home: string,
  mode: string,
  opts: {
    pid?: number;
    alive?: (pid: number) => boolean;
    boot?: string;
    file?: string;
    /** What this process is, for `status` to report: the version and machine protocol it puts in its `hello`. */
    version?: string;
    protocol?: number;
    boxed?: boolean;
    /** This process's PID namespace (default `pidNamespace()`). */
    pidNs?: string;
    /** When a pid's process started (default `processStartedAt`). */
    startedAt?: (pid: number) => number | null;
    /** Told when a stale lock whose pid is alive is taken over, and why. */
    log?: (line: string) => void;
  } = {},
): LockResult {
  const pid = opts.pid ?? process.pid;
  const alive = opts.alive ?? pidAlive;
  const boot = opts.boot ?? bootId();
  const ns = opts.pidNs ?? pidNamespace();
  const startedAt = opts.startedAt ?? processStartedAt;
  const name = opts.file ?? LOCK_FILE;
  const file = path.join(home, name);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const info: LockInfo = {
    pid,
    mode,
    startedAt: new Date().toISOString(),
    ...(boot ? { boot } : {}),
    ...(opts.version ? { version: opts.version } : {}),
    ...(opts.protocol === undefined ? {} : { protocol: opts.protocol }),
    ...(opts.boxed ? { boxed: true as const } : {}),
    ...(ns ? { pidNs: ns } : {}),
  };
  const draft = `${file}.${pid}.${randomBytes(6).toString("hex")}`;
  writeFileSync(draft, JSON.stringify(info), { mode: 0o600 });
  // ponytail: three processes starting within microseconds of a takeover could still both end up holding it;
  // the native server's database has the system's own lock too (`openPglite`).
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        linkSync(draft, file);
        return {
          ok: true,
          release: () => {
            // Only our own lock: a runner that took over a lock we thought stale keeps its own.
            if (readLock(home, name)?.pid === pid) rmSync(file, { force: true });
          },
        };
      } catch (err) {
        if (errnoCode(err) !== "EEXIST") throw err;
      }
      const seen = readText(file);
      if (seen === null) continue;
      const holder = parseLock(seen);
      if (holder && holder.pid !== pid && alive(holder.pid)) {
        const why = staleWhy(holder, { boot, ns, startedAt });
        if (why === null) return { ok: false, holder };
        opts.log?.(`${name}: ${why} (pid ${holder.pid}, ${holder.startedAt || "no date"}), taken`);
      }
      // Stale (its process is gone, or an earlier boot's), unreadable, or our own PID from before a restart.
      const aside = `${draft}.stale`;
      try {
        renameSync(file, aside);
      } catch (err) {
        if (errnoCode(err) === "ENOENT") continue;
        throw err;
      }
      if (readText(aside) !== seen) {
        // Another process's new lock took its place meanwhile: it goes back.
        try {
          linkSync(aside, file);
        } catch (err) {
          if (errnoCode(err) !== "EEXIST") throw err;
        }
      }
      rmSync(aside, { force: true });
    }
  } finally {
    rmSync(draft, { force: true });
  }
  const holder = readLock(home, name);
  return { ok: false, holder: holder ?? { pid: 0, mode: "", startedAt: "" } };
}

/** The message a second runner prints. */
export function lockedMessage(home: string, holder: LockInfo) {
  return `Another runner is already running with this home (${home}, pid ${holder.pid}${holder.mode ? `, ${holder.mode}` : ""}). Stop it first, or use another home (--home or AGENTES_RUNNER_HOME).`;
}
