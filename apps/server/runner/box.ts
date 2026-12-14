import { lookup } from "node:dns/promises";
import type { EventEmitter } from "node:events";
import {
  accessSync,
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { Readable } from "node:stream";
import { appArmorRestricts, type BoxReason, type BoxStatusJson, pastaRefused } from "@talos/setup/src/box";
import {
  afterRun,
  BOX_CONTROL_ENV,
  BOX_DIR,
  BOX_ENV,
  BOX_FOLDERS_FILE,
  BOX_HOLDER_ENV,
  BOX_OFF_FILE,
  BOX_PINS_FILE,
  BOX_STATE_FILE,
  type BoxFacts,
  type BoxState,
  type BoxTool,
  boxStatus,
  breakerOpen,
  bwrapArgs,
  CLAUDE_CONFIG_FILE,
  CLI_TOOLS,
  chainArgs,
  FIREWALL_REFUSED_EXIT,
  firewallRules,
  hostsFile,
  installCommand,
  networkFor,
  OWN_SIGN_INS,
  type OwnShown,
  PROBE_EXITS,
  PROBE_TAG,
  type ProbePlan,
  probeSaid,
  probeScript,
  probeWhy,
  REACH_TARGETS,
  refusedForBox,
  resolvConf,
  SECRET_HOME,
  type ServerAccess,
  seedClaudeConfig,
  serverAccess,
  TOOL_COMPANIONS,
  TOOL_SECRETS,
  type TopFolder,
  toolRoot,
} from "./box-plan";
import { defaultWorkBase, hostOrgHomes, readStoredConfig } from "./config";
import { runnerContained } from "./contained";
import { RUNNER_VERSION } from "./errors";
import { runningCompiled, thisRunner } from "./launch";
import { readLines } from "./lines";
import { acquireLock, type LockInfo, type LockResult, pidAlive, readLock } from "./lock";
import { usualDirs } from "./login-path";
import { selinuxEnforcing } from "./selinux";
import { execFile, spawn, spawnSync } from "./spawn";

/**
 * The runner's box, run (docs/adr/doug-0108-contained-runner-everywhere.md): `box-plan.ts` says what it is; this
 * gathers what the computer has, checks that a box works here and that the server is reachable from it, runs the
 * runner inside it and keeps watch. Anything that stops the box from coming up leaves the runner running as it was
 * before the box, with the CLIs' own sandboxes: `TALOS_RUNNER_CONTAINED` is set only inside a box that is up.
 */

type Log = (line: string) => void;

// ── The runner inside the box ───────────────────────────────────────────────

/** What the launcher told the runner inside its box (`readInside`). */
export interface Inside {
  /** The launcher's pid on the computer: it holds the home's lock, so this runner doesn't take it. */
  holder: number | null;
  /** The launcher talks to this runner through its stdin. */
  control: boolean;
}

/** Reads and removes the box's variables from `env`: the organizations' runners and the agents' commands never see them. */
export function readInside(env: NodeJS.ProcessEnv): Inside {
  const holder = Number(env[BOX_HOLDER_ENV]);
  const control = env[BOX_CONTROL_ENV] === "stdin";
  delete env[BOX_HOLDER_ENV];
  delete env[BOX_CONTROL_ENV];
  return { holder: Number.isInteger(holder) && holder > 0 && runnerContained(env) ? holder : null, control };
}

export const inside: Inside = readInside(process.env);

let lockGiven = false;
/**
 * The lock of a runner's own home: the launcher holds it when this runner is the one inside its box (the pid the
 * lock holds is the launcher's, which the computer's `status` can see), so the first request of this process is
 * already met. Every other request is `acquireLock`'s.
 */
export function takeLock(
  home: string,
  mode: string,
  opts: Parameters<typeof acquireLock>[2] = {},
  from: Inside = inside,
): LockResult {
  if (from.holder !== null && !lockGiven) {
    lockGiven = true;
    return { ok: true, release: () => {} };
  }
  return acquireLock(home, mode, opts);
}

/**
 * The launcher's words to the runner inside: `stop` and `restart-when-idle`, a line each, as the signals a service
 * sends it, which pasta doesn't carry into a box. The end of the stream is `stop` too (the launcher is gone).
 */
export function listenForBox(
  from: Inside = inside,
  input: Readable = process.stdin,
  emit: (signal: NodeJS.Signals) => void = (signal) => void process.emit(signal, signal),
): void {
  if (!from.control) return;
  readLines(
    input,
    64,
    (line) => {
      if (line === "stop") emit("SIGTERM");
      else if (line === "restart-when-idle") emit("SIGUSR2");
    },
    () => {},
  );
  input.on("end", () => emit("SIGTERM"));
}

// ── The owner's switches and what the box remembers ─────────────────────────

const boxFile = (home: string, name: string) => path.join(home, BOX_DIR, name);

const readText = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

/** Whether the owner turned the box off: `TALOS_RUNNER_BOX=off` for this run, or `box off` for good. */
export function boxSwitch(env: NodeJS.ProcessEnv, home: string): { off: false } | { off: true; why: string } {
  if (env[BOX_ENV]?.trim().toLowerCase() === "off") return { off: true, why: `${BOX_ENV}=off` };
  if (existsSync(boxFile(home, BOX_OFF_FILE))) return { off: true, why: "turned off with `box off`" };
  return { off: false };
}

/**
 * `box off` and `box on`: the marker the owner's switch is, read by the next start. `on` also forgets a box put aside
 * for failing: the person asked for it to be tried again.
 */
export function setBoxOff(home: string, off: boolean): void {
  const file = boxFile(home, BOX_OFF_FILE);
  if (off) {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, "");
  } else {
    rmSync(file, { force: true });
    rmSync(boxFile(home, BOX_STATE_FILE), { force: true });
  }
}

export function readState(home: string): BoxState {
  try {
    const raw = JSON.parse(readText(boxFile(home, BOX_STATE_FILE)) ?? "") as Partial<BoxState>;
    if (typeof raw.version === "string" && typeof raw.failures === "number") {
      return {
        version: raw.version,
        failures: raw.failures,
        ...(typeof raw.pausedUntil === "string" ? { pausedUntil: raw.pausedUntil } : {}),
        ...(typeof raw.last === "string" ? { last: raw.last.slice(0, 500) } : {}),
      };
    }
  } catch {
    // no state yet
  }
  return { version: RUNNER_VERSION, failures: 0 };
}

function writeState(home: string, state: BoxState): void {
  try {
    mkdirSync(path.join(home, BOX_DIR), { recursive: true, mode: 0o700 });
    writeFileSync(boxFile(home, BOX_STATE_FILE), JSON.stringify(state));
  } catch {
    // the box works without remembering
  }
}

/**
 * What a start trusts that the agents can't change: the folders and the server this box was made for, pinned when
 * the box first starts (or when `pair` connects the computer again), read from a folder that is read-only inside.
 * The runner's own config is the agents' to write, so a later change of it never widens the box.
 */
interface Pins {
  server?: string;
  /** Null: the box was made with no workspace folder, and a later one in the agents' reach doesn't widen it. */
  workspace?: string | null;
}

export function readPins(home: string): Pins {
  try {
    const raw = JSON.parse(readText(boxFile(home, BOX_PINS_FILE)) ?? "") as Record<string, unknown>;
    return {
      ...(typeof raw.server === "string" ? { server: raw.server } : {}),
      ...(typeof raw.workspace === "string" || raw.workspace === null ? { workspace: raw.workspace } : {}),
    };
  } catch {
    return {};
  }
}

export function writePins(home: string, pins: Pins): void {
  try {
    mkdirSync(path.join(home, BOX_DIR), { recursive: true, mode: 0o700 });
    writeFileSync(boxFile(home, BOX_PINS_FILE), JSON.stringify(pins));
  } catch {
    // the first start pins them again
  }
}

/** `pair` connected this computer (again): what it pinned before is the old connection's. */
export function forgetPins(home: string): void {
  rmSync(boxFile(home, BOX_PINS_FILE), { force: true });
}

export interface BoxFolder {
  path: string;
  readOnly: boolean;
}

/** The folders the owner showed the box with `box allow`, one per line: `rw <path>` or `ro <path>`. */
export function readFolders(home: string): BoxFolder[] {
  const out: BoxFolder[] = [];
  for (const line of (readText(boxFile(home, BOX_FOLDERS_FILE)) ?? "").split("\n")) {
    const m = /^(rw|ro) (\/.+)$/.exec(line.trim());
    if (m?.[1] && m[2]) out.push({ path: m[2], readOnly: m[1] === "ro" });
  }
  return out;
}

function writeFolders(home: string, folders: BoxFolder[]): void {
  mkdirSync(path.join(home, BOX_DIR), { recursive: true, mode: 0o700 });
  writeFileSync(
    boxFile(home, BOX_FOLDERS_FILE),
    `${folders.map((f) => `${f.readOnly ? "ro" : "rw"} ${f.path}`).join("\n")}\n`,
  );
}

/** `box allow <folder>`: checked, then written for the next start to show. Returns the folder's real path, or why not. */
export function allowFolder(
  home: string,
  runnerHome: string,
  folder: string,
  readOnly: boolean,
  user = os.homedir(),
): { ok: true; folder: string } | { ok: false; why: string } {
  let real: string;
  try {
    real = realpathSync.native(path.resolve(folder));
    if (!statSync(real).isDirectory()) return { ok: false, why: `${folder} is not a folder` };
  } catch {
    return { ok: false, why: `${folder} doesn't exist` };
  }
  const why = refusedForBox(real, user, runnerHome);
  if (why) return { ok: false, why };
  const rest = readFolders(home).filter((f) => f.path !== real);
  writeFolders(home, [...rest, { path: real, readOnly }]);
  return { ok: true, folder: real };
}

/** `box forget <folder>`. */
export function forgetFolder(home: string, folder: string): boolean {
  const real = (() => {
    try {
      return realpathSync.native(path.resolve(folder));
    } catch {
      return path.resolve(folder);
    }
  })();
  const folders = readFolders(home);
  const rest = folders.filter((f) => f.path !== real && f.path !== path.resolve(folder));
  if (rest.length === folders.length) return false;
  writeFolders(home, rest);
  return true;
}

/**
 * The folders this computer's runner already lets its agents work in (`folders allow`, the app), for a box that starts
 * for the first time here: what the person allowed before the box is theirs still. Later changes of that config are
 * the agents' to write, so only the first start reads it; after that a folder is shown with `box allow`.
 */
export function allowedBefore(home: string): string[] {
  const out = new Set<string>();
  for (const h of [home, ...hostOrgHomes(home)]) {
    try {
      for (const f of readStoredConfig(h)?.access?.folders ?? []) {
        if (typeof f.path === "string" && path.isAbsolute(f.path)) out.add(f.path);
      }
    } catch {
      // a config that can't be read is its runner's to say
    }
  }
  return [...out];
}

/** The first start of a box shows the folders already allowed to the agents (the ones that are there and may be shown). */
function importAllowed(home: string, user: string, runnerHome: string): void {
  const kept = readFolders(home);
  const next = [...kept];
  for (const folder of allowedBefore(home)) {
    let real: string;
    try {
      real = realpathSync.native(folder);
      if (!statSync(real).isDirectory()) continue;
    } catch {
      continue;
    }
    if (refusedForBox(real, user, runnerHome) || next.some((f) => f.path === real)) continue;
    next.push({ path: real, readOnly: false });
  }
  if (next.length !== kept.length) writeFolders(home, next);
}

// ── What this computer has ──────────────────────────────────────────────────

/** Where the tools are looked for beside the PATH: `nft` lives in a folder an ordinary user's PATH often lacks. */
const SBIN = ["/usr/local/sbin", "/usr/sbin", "/sbin", "/usr/local/bin", "/usr/bin", "/bin"];

const within = (child: string, parent: string) => child === parent || child.startsWith(`${parent}/`);

const isExecutable = (file: string) => {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

/** An executable by its name, as the shell would find it, then in the system's folders; null when there is none. */
export function findTool(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  system: readonly string[] = SBIN,
): string | null {
  for (const dir of [...(env.PATH ?? "").split(path.delimiter), ...system]) {
    if (!dir) continue;
    const file = path.join(dir, name);
    if (isExecutable(file)) return file;
  }
  return null;
}

export interface BoxTools {
  bwrap: string;
  pasta: string;
  nft: string;
  setpriv?: string;
}

/** The three tools the box is made of, or the ones this computer lacks. */
export function boxTools(
  env: NodeJS.ProcessEnv = process.env,
  system: readonly string[] = SBIN,
): { ok: true; tools: BoxTools } | { ok: false; missing: BoxTool[] } {
  const bwrap = findTool("bwrap", env, system);
  const pasta = findTool("pasta", env, system);
  const nft = findTool("nft", env, system);
  const missing = (
    [
      ["bwrap", bwrap],
      ["pasta", pasta],
      ["nft", nft],
    ] as const
  )
    .filter(([, file]) => !file)
    .map(([name]) => name);
  if (missing.length > 0 || !bwrap || !pasta || !nft) return { ok: false, missing };
  const setpriv = findTool("setpriv", env, system);
  return { ok: true, tools: { bwrap, pasta, nft, ...(setpriv ? { setpriv } : {}) } };
}

/** The package manager this computer's installer uses for the box's tools (null: none known). */
export function packageManager(): "apt" | "dnf" | "pacman" | null {
  if (findTool("apt-get")) return "apt";
  if (findTool("dnf")) return "dnf";
  if (findTool("pacman")) return "pacman";
  return null;
}

/** What to do about missing tools, as one sentence. */
export function fixFor(missing: readonly BoxTool[]): string {
  const command = installCommand(missing, packageManager());
  const names = missing.map((t) => (t === "bwrap" ? "bubblewrap" : t === "pasta" ? "passt" : "nftables")).join(", ");
  return command
    ? `Install ${names} (${command}), then restart the runner.`
    : `Install ${names} with this computer's package manager, then restart the runner.`;
}

/** The folders of the root the box recreates as this computer has them. */
function topFolders(): TopFolder[] {
  const out: TopFolder[] = [];
  for (const p of ["/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32"]) {
    try {
      out.push(lstatSync(p).isSymbolicLink() ? { path: p, link: readlinkSync(p) } : { path: p });
    } catch {
      // not on this computer
    }
  }
  return out;
}

/** Where /etc/resolv.conf's content really sits: the box puts its own file there. */
function resolvAt(): string {
  try {
    return path.resolve("/etc", readlinkSync("/etc/resolv.conf"));
  } catch {
    return "/etc/resolv.conf";
  }
}

const ownAddresses = (): string[] =>
  Object.values(os.networkInterfaces()).flatMap((list) =>
    (list ?? []).filter((a) => !a.internal).map((a) => a.address.replace(/%.*$/, "")),
  );

/** What the server's name resolves to here, in a few seconds at most (a name that doesn't is the box's DNS to try). */
async function resolveHost(host: string): Promise<string[]> {
  try {
    const answer = await Promise.race([
      lookup(host, { all: true }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 3000).unref()),
    ]);
    return answer.map((a) => a.address);
  } catch {
    return [];
  }
}

export interface HostTools {
  /** `name` → the real file it is, for the box's PATH. */
  links: [name: string, real: string][];
  /** Folders to show read-only so those files run. */
  roots: string[];
  /** Single executables to show read-only: files that sit by themselves in a folder of the PATH. */
  files: string[];
}

/** What `hostTools` reads of the file system (replaced in tests). */
export interface ToolFs {
  list(dir: string): string[];
  realpath(file: string): string | null;
  executable(file: string): boolean;
  exists(file: string): boolean;
}

const realToolFs: ToolFs = {
  list: (dir) => {
    try {
      return readdirSync(dir).sort();
    } catch {
      return [];
    }
  },
  realpath: (file) => {
    try {
      return realpathSync.native(file);
    } catch {
      return null;
    }
  },
  executable: isExecutable,
  exists: existsSync,
};

/**
 * The computer's own tools that the box shows: the executables of the PATH's folders in the home and under /opt (the
 * system's are in the box already), each as a link to the real file, in the PATH's order; and the folders those files
 * need. A file that sits where the box shows nothing (a folder of the person's own work) is left out.
 */
export function hostTools(pathDirs: readonly string[], home: string, fs: ToolFs = realToolFs): HostTools {
  const links = new Map<string, string>();
  const roots = new Set<string>();
  const files = new Set<string>();
  for (const dir of pathDirs) {
    const here = path.isAbsolute(dir) ? dir : null;
    if (!here || !(here.startsWith(`${home}/`) || here.startsWith("/opt/"))) continue;
    for (const name of fs.list(here)) {
      if (links.has(name) || name.startsWith(".")) continue;
      const entry = path.join(here, name);
      const real = fs.realpath(entry);
      if (!real || !fs.executable(real)) continue;
      const root = toolRoot(real, home);
      if (root === "visible") {
        links.set(name, real);
      } else if (root !== null) {
        // A folder of tools that holds secrets (a `.env` at its top) is never shown.
        if (fs.list(root).some((n) => n === ".env" || n.startsWith(".env."))) continue;
        roots.add(root);
        links.set(name, real);
      } else if (
        real.startsWith(`${home}/`) &&
        !SECRET_HOME.some((s) => within(real, path.join(home, s))) &&
        !OWN_SIGN_INS.some((o) => within(real, path.join(home, o.dir)))
      ) {
        // An executable of a folder the box doesn't show (`~/.local/bin/uv`, `~/.grok/downloads/grok`): the file alone.
        files.add(real);
        links.set(name, real);
      }
    }
  }
  return { links: [...links], roots: [...roots].sort(), files: [...files].sort() };
}

/** `hostbin`: a folder of links to the real files, which no change of the PATH's folders ever touches inside the box. */
function writeHostBin(boxDir: string, links: HostTools["links"]): boolean {
  const dir = path.join(boxDir, "hostbin");
  const next = `${dir}.new`;
  rmSync(next, { recursive: true, force: true });
  mkdirSync(next, { recursive: true, mode: 0o755 });
  for (const [name, real] of links) {
    try {
      symlinkSync(real, path.join(next, name));
    } catch {
      // a name that can't be a link is left out
    }
  }
  rmSync(dir, { recursive: true, force: true });
  renameSync(next, dir);
  return links.length > 0;
}

// ── Making ready ────────────────────────────────────────────────────────────

/** What a start of the box is for: the runner's command (`start`, `host`) and what the box needs to know of it. */
export interface BoxContext {
  command: "start" | "host";
  /** The runner's home (`start`), or the host's state folder (`host`). */
  home: string;
  /** The server: the paired one (`start`), or the flag's (`host`). Null: unknown, not boxed. */
  server: string | null;
  /** Files the box shows read-only: the host's token. */
  readOnlyFiles?: string[];
  /** The runner inside runs these arguments (default: this process's own). */
  argv?: string[];
  /** The browser this computer runs for the agents (`findChrome()`): the box must run it too. Null: not asked. */
  chrome?: string | null;
  /** The person's home (default: the operating system's). */
  userHome?: string;
  /** Where the box's tools are looked for after the PATH (default: the system's own folders). */
  systemDirs?: readonly string[];
  log: Log;
  /** This process's own, for tests. */
  env?: NodeJS.ProcessEnv;
  /** Whether AppArmor holds user namespaces here (default: asked of the kernel). */
  appArmor?: boolean;
  /** Whether SELinux is enforcing here (default: asked of the kernel). */
  selinux?: boolean;
}

export interface Ready {
  ok: true;
  /** The server this box is for (the pinned one). */
  server: string;
  facts: BoxFacts;
  tools: BoxTools;
  access: ServerAccess;
  rules: string;
  forward: number[];
  files: { rules: string; status: string };
}

export interface Refusal {
  ok: false;
  /** One sentence for the log. */
  why: string;
  /** What the person can do about it. */
  fix?: string;
  /** What is missing, for the installer's `--requirements box`. */
  missing?: BoxTool[];
  /** The kind of it, for what says it in other words (`box status --json`). */
  reason: BoxReason;
  /** The tools, hosts or programs it is about. */
  names?: string[];
}

const refuse = (
  reason: BoxReason,
  why: string,
  fix?: string,
  more: { missing?: BoxTool[]; names?: string[] } = {},
): Refusal => ({
  ok: false,
  reason,
  why,
  ...(fix ? { fix } : {}),
  ...(more.missing ? { missing: more.missing } : {}),
  ...(more.names?.length ? { names: more.names } : {}),
});

/**
 * Why this runner isn't one to box, or null: Linux, a user's own runner (system mode has users of its own), a bundle.
 * What the runner's config says of its mode (`system`, a home an app keeps) counts only until the box has started
 * once here: after that the config is the agents' to write, and a line planted in it would take the box away.
 */
export function ineligible(ctx: Pick<BoxContext, "command" | "home">, platform = process.platform): string | null {
  if (platform !== "linux") return null;
  if ((process.getuid?.() ?? 0) === 0)
    return "this runner runs as root (system mode keeps each agent as an OS user of its own)";
  if (!existsSync(boxFile(ctx.home, BOX_PINS_FILE))) {
    try {
      const stored = readStoredConfig(ctx.home);
      if (stored?.mode === "system") return "system mode keeps each agent as an OS user of its own";
      if (ctx.command === "start" && stored?.managedBy) return `this home is ${stored.managedBy}-managed`;
    } catch {
      // a config that can't be read is `start`'s to say
    }
  }
  if (runningCompiled()) return "this runner is a single executable";
  return null;
}

/** The name `passwd`'s text gives a user id, or null. */
export function passwdName(passwd: string, uid: number): string | null {
  for (const line of passwd.split("\n")) {
    const [name, , id] = line.split(":");
    if (name && Number(id) === uid && /^[\w][\w.-]{0,63}$/.test(name)) return name;
  }
  return null;
}

/**
 * The login name: the password database's word for this user id first (Bun answers `os.userInfo()` from the
 * environment's `USER`, or "unknown"; a service's environment may lack it or hold another's), then the environment's.
 */
export const userName = (
  env: NodeJS.ProcessEnv = process.env,
  uid: number = process.getuid?.() ?? -1,
  passwd: () => string = () => readText("/etc/passwd") ?? "",
) => {
  const named = (name: string | undefined) =>
    name && /^[\w][\w.-]{0,63}$/.test(name) && name !== "unknown" ? name : null;
  return passwdName(passwd(), uid) ?? named(env.USER) ?? named(env.LOGNAME) ?? String(uid >= 0 ? uid : "user");
};

/** Removes what it can of a tree an agent wrote: a folder it made unreadable is opened first, nothing here throws. */
function removeTree(target: string): void {
  try {
    const st = lstatSync(target);
    if (st.isDirectory()) {
      try {
        chmodSync(target, 0o700);
      } catch {
        // removed below as far as it goes
      }
      for (const name of readdirSync(target)) removeTree(path.join(target, name));
    }
    rmSync(target, { recursive: true, force: true });
  } catch {
    // what can't go stays aside, never in the new folder
  }
}

/**
 * The box's temporary folder, empty at each start. The agents own what is in it, so nothing they leave there (a folder
 * with no permissions, a file that won't go) may stop the start, which would start the runner without its box: the
 * old folder is moved aside whole and a new one made, then the old one (and any left by earlier starts) removed.
 */
export function emptyDir(dir: string): void {
  const parent = path.dirname(dir);
  const aside = `${path.basename(dir)}.old-`;
  try {
    renameSync(dir, path.join(parent, `${aside}${Date.now()}-${process.pid}`));
  } catch {
    // not there yet, or it couldn't move: its contents are removed below as far as they can be
    if (existsSync(dir)) for (const name of safeList(dir)) removeTree(path.join(dir, name));
  }
  for (const name of safeList(parent)) if (name.startsWith(aside)) removeTree(path.join(parent, name));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
}

const safeList = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

const dir = (file: string, mode = 0o700) => {
  mkdirSync(file, { recursive: true, mode });
  return file;
};

/**
 * What runs code in a shared sign-in's folder and isn't there yet is made, empty, before the box starts: shown
 * read-only like the rest, an agent can't be the one to create it (a hook the person's own CLI would run outside the
 * box). An empty settings file is `{}`, any other an empty file, a name with no extension a folder. A name that is there,
 * whatever it is, is left as it is.
 */
export function sealSignIns(home: string): void {
  for (const own of OWN_SIGN_INS) {
    const folder = path.join(home, own.dir);
    if (!existsSync(path.join(folder, own.proof))) continue;
    for (const name of own.readOnly) {
      const file = path.join(folder, name);
      try {
        lstatSync(file);
        continue;
      } catch {
        // not there: made below
      }
      try {
        if (!path.extname(name)) mkdirSync(file, { mode: 0o700 });
        else writeFileSync(file, name.endsWith(".json") ? "{}\n" : "", { mode: 0o600, flag: "wx" });
      } catch {
        // left out of the box's read-only list, as before
      }
    }
  }
}

/** The CLIs' own sign-ins that hold a login here (`OWN_SIGN_INS`), each with what in its folder stays read-only. */
export function ownSignIns(home: string, exists: (file: string) => boolean = existsSync): OwnShown[] {
  const out: OwnShown[] = [];
  for (const own of OWN_SIGN_INS) {
    const dir = path.join(home, own.dir);
    if (!exists(path.join(dir, own.proof))) continue;
    out.push({
      cli: own.cli,
      dir,
      readOnly: own.readOnly.map((name) => path.join(dir, name)).filter((f) => exists(f)),
    });
  }
  return out;
}

/** The folders a toolchain's folder needs beside it (`~/.cargo` runs what `~/.rustup` holds), where they are. */
export function companionsOf(root: string, home: string, exists: (file: string) => boolean = existsSync): string[] {
  const companion = path.dirname(root) === home ? TOOL_COMPANIONS[path.basename(root)] : undefined;
  const dir = companion ? path.join(home, companion) : null;
  return dir && exists(dir) ? [dir] : [];
}

const JSON_MAX = 8 * 1024 * 1024;

/**
 * A small JSON file, or null (absent, too large, not JSON, or not a plain file). The box's copy is in a folder the
 * agents write, so a link, a pipe or a device there is never followed or read: it would point the start at another
 * file, or hold it forever.
 */
export function readJsonFile(file: string): unknown {
  let fd: number | null = null;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > JSON_MAX) return null;
    return JSON.parse(readFileSync(fd, "utf8"));
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/**
 * Writes a file in a folder the agents write: a new file made beside it (never one that is there, a link included)
 * and renamed over it, so a link they left in its place is replaced, never written through.
 */
export function writeOwnFile(file: string, text: string, mode = 0o600): void {
  const temp = `${file}.${process.pid}-${Date.now()}.new`;
  try {
    writeFileSync(temp, text, { mode, flag: "wx" });
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** The box's `~/.claude.json`, kept up to date with the person's own account names where the CLI's login is shared. */
function seedClaude(home: string, boxHome: string, own: { cli: string }[]): void {
  if (!own.some((o) => o.cli === "claude")) return;
  const file = path.join(boxHome, CLAUDE_CONFIG_FILE);
  const current = readJsonFile(file);
  const next = seedClaudeConfig(readJsonFile(path.join(home, CLAUDE_CONFIG_FILE)), current);
  if (JSON.stringify(next) === JSON.stringify(current)) return;
  try {
    writeOwnFile(file, `${JSON.stringify(next, null, 2)}\n`);
  } catch {
    // the CLI makes its own where it can
  }
}

/**
 * Everything the box needs on this computer, or why it can't be had. With `fresh` (a start) the box's temporary
 * folder is emptied and its tool links made again; without it (a look, `box status`) nothing a running box uses is
 * touched.
 */
export async function prepareBox(ctx: BoxContext, mode: "start" | "look"): Promise<Ready | Refusal> {
  const env = ctx.env ?? process.env;
  const home = ctx.userHome ?? os.homedir();
  const [runtime, script] = thisRunner();
  if (!runtime || !script) return refuse("ineligible", "this runner is a single executable");
  const found = boxTools(env, ctx.systemDirs);
  if (!found.ok) {
    return refuse("tools", `this computer lacks ${found.missing.join(", ")}`, fixFor(found.missing), {
      missing: found.missing,
      names: found.missing,
    });
  }
  // The runner's home is the runner's own place; the box's files are in it.
  const runnerHome = path.resolve(env.AGENTES_RUNNER_HOME?.trim() || ctx.home);
  const boxDir = path.join(ctx.home, BOX_DIR);
  dir(ctx.home);
  dir(boxDir);

  // What the box may reach of the network, from the server it is for.
  const pins = readPins(ctx.home);
  const server = ctx.command === "host" ? ctx.server : (pins.server ?? ctx.server);
  if (!server) return refuse("failed", "the server's address isn't known yet (this computer isn't connected)");
  let access: ServerAccess;
  try {
    const host = new URL(server).hostname.replace(/^\[|\]$/g, "");
    access = serverAccess(server, await resolveHost(host), ownAddresses());
  } catch {
    return refuse("failed", `the server's address isn't one: ${server}`);
  }
  if (access.kind === "invalid") return refuse("failed", `the server's address isn't one: ${server}`);
  if (access.kind === "own") {
    return refuse(
      "server",
      `the server is at ${access.address}, an address of this computer itself, which the box can't reach (inside it that address is its own)`,
      "Use 127.0.0.1 for a server on this computer.",
    );
  }
  const { forward, allow } = networkFor(access);

  // Folders: the agents' own, and what the owner showed (never a secret, never the runner's own).
  const workBases = [defaultWorkBase(home)];
  // Pinned at the first start, null included: a workspace written later where agents write never widens the box.
  const workspace = pins.workspace !== undefined ? pins.workspace : storedWorkspace(ctx);
  if (workspace) workBases.push(workspace);
  const bases = [...new Set(workBases)].filter((b) => !refusedForBox(b, home, runnerHome));
  for (const base of bases) {
    try {
      mkdirSync(base, { recursive: true });
    } catch {
      // `--bind-try` skips what isn't there
    }
  }
  if (mode === "start" && !existsSync(boxFile(ctx.home, BOX_PINS_FILE))) {
    // The box's first start: what was allowed before it is shown, and the box is pinned to what it was made for.
    importAllowed(ctx.home, home, runnerHome);
    writePins(ctx.home, { server, workspace: workspace ?? null });
  }
  const folders = readFolders(ctx.home).filter((f) => !refusedForBox(f.path, home, runnerHome));

  // The CLIs' own sign-ins that are there stay where they are, for the agents that think with the computer's own.
  if (mode === "start") sealSignIns(home);
  const own = ownSignIns(home);

  const tools = hostTools([...(env.PATH ?? "").split(path.delimiter), ...usualDirs(home)], home);
  // Written in a look too: a running box holds the folder it was started with, whatever replaces it here.
  const hostBin = writeHostBin(boxDir, tools.links);
  // A toolchain's login files (cargo's token) are covered by an empty file; `~/.cargo`'s companion (`~/.rustup`) goes with it.
  const toolRoots = [...new Set(tools.roots.flatMap((r) => [r, ...companionsOf(r, home)]))].sort();
  const hide = TOOL_SECRETS.map((rel) => path.join(home, rel)).filter(
    (file) => existsSync(file) && toolRoots.some((root) => within(file, root)),
  );

  // The box's own folders: its home, its temporary ones (on the disk, wiped at each start) and its runtime dir.
  dir(path.join(boxDir, "home"));
  if (mode === "start") seedClaude(home, path.join(boxDir, "home"), own);
  if (mode === "start") emptyDir(path.join(boxDir, "tmp"));
  else dir(path.join(boxDir, "tmp"));
  dir(path.join(boxDir, "var-tmp"));
  dir(path.join(boxDir, "xdg"));
  const resolv = path.join(boxDir, "resolv.conf");
  writeFileSync(resolv, resolvConf());
  let hosts: string | undefined;
  const hostsText = hostsFile(readText("/etc/hosts") ?? "", access);
  if (access.kind === "private" && access.named) {
    hosts = path.join(boxDir, "hosts");
    writeFileSync(hosts, hostsText);
  }
  const rules = path.join(boxDir, "rules.nft");
  const rulesText = firewallRules(allow);
  writeFileSync(rules, rulesText);

  const lang = /^[\w.@-]{1,40}$/.test(env.LANG ?? "") ? (env.LANG as string) : "C.UTF-8";
  const system = ["/opt/google"].filter((p) => existsSync(p));
  const facts: BoxFacts = {
    uid: process.getuid?.() ?? 0,
    gid: process.getgid?.() ?? 0,
    user: userName(),
    home,
    lang,
    ...(env.TZ && /^[\w/+:.-]{1,60}$/.test(env.TZ) ? { tz: env.TZ } : {}),
    runnerHome,
    boxDir,
    script,
    runtime,
    readOnlyInHome: ["bin", "runtime"].map((n) => path.join(runnerHome, n)),
    top: topFolders(),
    resolvAt: resolvAt(),
    files: { resolv, ...(hosts ? { hosts } : {}) },
    devices: ["/dev/kvm", "/dev/dri"].filter((d) => existsSync(d)),
    system,
    workBases: bases,
    // The folder holding the box's files and the runner's home, when the host's state isn't the runner's home itself.
    rw: [
      ...(ctx.home !== runnerHome && !ctx.home.startsWith(`${runnerHome}/`) ? [ctx.home] : []),
      ...folders.filter((f) => !f.readOnly).map((f) => f.path),
    ],
    ro: folders.filter((f) => f.readOnly).map((f) => f.path),
    own,
    toolRoots,
    hide,
    hostBin,
    readOnlyFiles: [...(ctx.readOnlyFiles ?? []), ...tools.files],
    command: [runtime, script, ...(ctx.argv ?? process.argv.slice(2))],
    ...(env.AGENTES_RUNNER_SERVICE ? { service: env.AGENTES_RUNNER_SERVICE } : {}),
    control: true,
    holder: process.pid,
  };
  return {
    ok: true,
    server,
    facts,
    tools: found.tools,
    access,
    rules: rulesText,
    forward,
    files: { rules, status: path.join(boxDir, "status.json") },
  };
}

/** The workspace the paired config names, when it is a folder the box may show. */
function storedWorkspace(ctx: BoxContext): string | null {
  if (ctx.command !== "start") return null;
  try {
    const workspace = readStoredConfig(ctx.home)?.workspace;
    return workspace && path.isAbsolute(workspace) ? workspace : null;
  } catch {
    return null;
  }
}

// ── The probe ───────────────────────────────────────────────────────────────

export interface ProbeResult {
  ok: boolean;
  /** One sentence. */
  why?: string;
  reason?: BoxReason;
  /** The hosts the box didn't reach, or the programs that didn't run in it. */
  names?: string[];
  /** The box came up (whatever the probe's own command said). */
  started: boolean;
  exit?: number;
  stderr: string;
}

/** What bubblewrap and pasta say when a computer can't do this: the kind of it, and what to change. */
const FAILURES: readonly (readonly [reason: BoxReason, said: (stderr: string) => boolean, words: string])[] = [
  [
    "userns",
    (e) =>
      /No permissions to create new namespace|Operation not permitted.*namespace|setting up uid map|clone\(\)|uid_map: (Operation not permitted|Permission denied)|Couldn't configure user mappings|clone: Operation not permitted/i.test(
        e,
      ),
    "this computer doesn't let a user make a namespace (set `sysctl kernel.unprivileged_userns_clone=1` and `user.max_user_namespaces` above 0, or let pasta and bubblewrap through AppArmor)",
  ],
  [
    "mount",
    (e) => /Failed to make .* slave|mount.*Permission denied|Can't mount proc/i.test(e),
    "this computer's setup doesn't let a namespace mount (a container without the rights, or a hardened kernel)",
  ],
  // pasta's own words first: "unrecognized option" is what bubblewrap says too.
  [
    "pasta-old",
    (e) => /pasta|passt|--dns-forward|--config-net/i.test(e) && /unrecognized|unknown option|invalid option/i.test(e),
    "this pasta is too old (a passt of 2023 or newer is needed)",
  ],
  [
    "bwrap-old",
    (e) => /Unknown option --json-status-fd|unrecognized option/i.test(e),
    "this bubblewrap is too old (0.4.1 or newer is needed)",
  ],
  ["firewall", (e) => /firewall rules were refused/i.test(e), "the box's network can't load its firewall (nftables)"],
];

const failureOf = (stderr: string) => FAILURES.find(([, said]) => said(stderr));

/** The words of what bubblewrap and pasta say when a computer can't do this, as what to change. */
export const explainFailure = (stderr: string): string | null => failureOf(stderr)?.[2] ?? null;

/**
 * A user namespace refused where AppArmor holds them to the programs a profile names (Ubuntu 23.10 and newer,
 * docs/adr/doug-0108-contained-runner-everywhere.md, addendum 2026-12-05): said as that, with the command that fixes it.
 */
export function appArmorRefusal(server: string) {
  return {
    why: "AppArmor lets only the programs a profile names make a user namespace here (Ubuntu 23.10 and newer), and pasta got none",
    fix: `To turn the box on, run as root: curl -fsSL ${withoutSlashes(server)}/api/machines/install.sh | sh -s -- --requirements box, then restart the runner.`,
  };
}

/** How long the probe has: its server check alone may take 8 s, its two tries at the hosts 8 s, a program 10 s. */
export const PROBE_MS = 45_000;

/** Runs the box's own chain once with `command` in it, waiting up to `ms`. */
export function probeChain(ready: Ready, command: string[], ms = PROBE_MS): ProbeResult {
  const facts: BoxFacts = { ...ready.facts, command, control: false, holder: 0 };
  const argv = chainArgs({
    tools: ready.tools,
    forward: ready.forward,
    rules: ready.files.rules,
    status: ready.files.status,
    bwrap: bwrapArgs(facts),
  });
  const [file, ...args] = argv;
  writeFileSync(ready.files.status, "");
  const run = spawnSync(file as string, args, { encoding: "utf8", timeout: ms, stdio: ["ignore", "pipe", "pipe"] });
  const status = boxStatus(readText(ready.files.status) ?? "");
  const raw = `${run.stderr ?? ""}`;
  const said = probeSaid(raw);
  const stderr = raw.split("\n").filter(keepLine).join("\n").trim().slice(-1500);
  const exit = status.exit ?? run.status ?? undefined;
  if (run.error && !status.started) {
    return { ok: false, started: false, stderr, reason: "failed", why: `it didn't run (${run.error.message})` };
  }
  if (!status.started) {
    const known = failureOf(stderr);
    const firewall = exit === FIREWALL_REFUSED_EXIT;
    return {
      ok: false,
      started: false,
      stderr,
      ...(exit === undefined ? {} : { exit }),
      reason: known?.[0] ?? (firewall ? "firewall" : "failed"),
      why: known?.[2] ?? (firewall ? "the box's firewall wasn't loaded" : "it didn't come up"),
    };
  }
  if (exit === 0) return { ok: true, started: true, exit: 0, stderr };
  return {
    ok: false,
    started: true,
    ...(exit === undefined ? {} : { exit }),
    stderr,
    why: probeWhy(exit, said),
    ...(exit === PROBE_EXITS.server
      ? { reason: "server" as const }
      : exit === PROBE_EXITS.reach
        ? { reason: "reach" as const, ...(said.reach ? { names: said.reach } : {}) }
        : exit === PROBE_EXITS.tools
          ? { reason: "programs" as const, ...(said.tools ? { names: said.tools } : {}) }
          : { reason: "failed" as const }),
  };
}

/** pasta says this once at every start on a computer whose resolver is a local stub: not news. */
const keepLine = (line: string) =>
  line.trim() !== "" && !/Couldn't get any nameserver address/.test(line) && !line.startsWith(PROBE_TAG);

/** `https://host/` without its closing slashes, read from the end (a pattern over the address would be quadratic). */
export function withoutSlashes(address: string): string {
  let end = address.length;
  while (end > 0 && address.charAt(end - 1) === "/") end--;
  return address.slice(0, end);
}

/** The server answering from the computer itself, to tell a box that blocks it from a server that is down. */
async function serverAnswers(server: string): Promise<boolean> {
  try {
    await fetch(`${withoutSlashes(server)}/api/health`, { signal: AbortSignal.timeout(5000) });
    return true;
  } catch {
    return false;
  }
}

/** Whether `host:port` takes a connection from this computer, in 4 s at most. */
function connects([host, port]: readonly [string, number]): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port, timeout: 4000 });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve(false);
    });
    socket.once("error", () => resolve(false));
  });
}

/** Whether `file --version` runs here, in 10 s at most. */
function runs(file: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      execFile(file, ["--version"], { timeout: 10_000, stdio: "ignore" } as object, (err) => resolve(!err));
    } catch {
      resolve(false);
    }
  });
}

const PROXY_VARS = ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"];
/** A computer whose environment names a proxy gets its internet through it: a box, which has none, wouldn't. */
export const proxied = (env: NodeJS.ProcessEnv) => PROXY_VARS.some((name) => env[name]?.trim());

/** The coding CLIs and the browser of this computer that run (`--version`), for the box to run too. */
export async function toolsHere(
  env: NodeJS.ProcessEnv,
  home: string,
  chrome: string | null,
): Promise<ProbePlan["tools"]> {
  const dirs = [...(env.PATH ?? "").split(path.delimiter), ...usualDirs(home)].join(path.delimiter);
  const found: { name: string; file: string }[] = [];
  for (const name of CLI_TOOLS) {
    const file = findTool(name, { PATH: dirs });
    if (file) found.push({ name, file });
  }
  if (chrome) found.push({ name: chrome, file: chrome });
  const ran = await Promise.all(found.map((t) => runs(t.file)));
  return found.filter((_, i) => ran[i]).map((t) => ({ name: t.name, args: ["--version"] }));
}

/**
 * What the probe asks of the box: whatever this computer does, the box must do. A computer that reaches nothing
 * directly and names a proxy gets no box (it has no proxy); one that reaches nothing and names none may be offline
 * now, and the box asks nothing of the internet.
 */
export async function probePlanFor(
  server: string,
  env: NodeJS.ProcessEnv,
  home: string,
  chrome: string | null,
): Promise<{ plan: ProbePlan } | { refuse: string }> {
  const got = await Promise.all(REACH_TARGETS.map(connects));
  const reach = REACH_TARGETS.filter((_, i) => got[i]).map(([host, port]) => [host, port] as [string, number]);
  if (reach.length === 0 && proxied(env)) {
    return { refuse: "this computer reaches the internet through a proxy, which the box doesn't use" };
  }
  return { plan: { server: withoutSlashes(server), reach, tools: await toolsHere(env, home, chrome) } };
}

/** The box, checked: made ready, and a probe through it that does what this computer does. */
export async function checkBox(ctx: BoxContext, mode: "start" | "look"): Promise<Ready | Refusal> {
  const ready = await prepareBox(ctx, mode);
  if (!ready.ok) return ready;
  const planned = await probePlanFor(
    ready.server,
    ctx.env ?? process.env,
    ctx.userHome ?? os.homedir(),
    ctx.chrome ?? null,
  );
  if ("refuse" in planned) return refuse("proxy", planned.refuse);
  const probe = probeChain(ready, [ready.facts.runtime, "-e", probeScript(planned.plan)]);
  if (probe.ok) return ready;
  // The server not answering from the box matters only if it answers from outside: otherwise it may just be down.
  if (probe.exit === PROBE_EXITS.server && !(await serverAnswers(ready.server))) return ready;
  const said = probe.stderr ? ` (${probe.stderr.split("\n").slice(-2).join(" | ").slice(0, 300)})` : "";
  if (probe.reason === "userns" && (ctx.appArmor ?? appArmorRestricts())) {
    const apparmor = appArmorRefusal(ready.server);
    return refuse("apparmor", `${apparmor.why}${said}`, apparmor.fix);
  }
  return refuse(
    probe.reason ?? "failed",
    `${probe.why ?? "it failed"}${said}`,
    probe.exit === PROBE_EXITS.server
      ? "The server is reachable from this computer but not from the box: a server on this computer's own network address, or behind a proxy, can't be reached from it. `talos-runner box off` turns the box off."
      : undefined,
    probe.names ? { names: probe.names } : {},
  );
}

// ── Running in the box ──────────────────────────────────────────────────────

/** How long the runner inside gets to stop before the box is cut. */
export const STOP_GRACE_MS = 45_000;

export interface Supervised {
  /** The runner's exit code, or what the box ended with. */
  exit: number;
  /** The box came up: its status file says so. */
  started: boolean;
  ms: number;
  stderr: string;
}

/**
 * Runs the chain, passes the service's signals into it as lines (`SIGTERM`/`SIGINT` → `stop`, `SIGUSR2` →
 * `restart-when-idle`: pasta carries none), and ends with what the runner inside ended with (bubblewrap's status file:
 * pasta says 0 when what it ran was killed by a signal).
 */
export function supervise(
  ready: Ready,
  log: Log,
  o: { stopMs?: number; signals?: NodeJS.Process; restartAsked?: boolean } = {},
): Promise<Supervised> {
  const argv = chainArgs({
    tools: ready.tools,
    forward: ready.forward,
    rules: ready.files.rules,
    status: ready.files.status,
    bwrap: bwrapArgs(ready.facts),
  });
  const [file, ...args] = argv;
  writeFileSync(ready.files.status, "");
  const began = Date.now();
  const proc = o.signals ?? process;
  // Its own session: a Ctrl-C at a terminal reaches this process alone, which asks the runner to stop.
  const child = spawn(file as string, args, { stdio: ["pipe", "inherit", "pipe"], detached: true });
  let tail = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf8").split("\n").filter(keepLine).join("\n");
    if (!text) return;
    process.stderr.write(`${text}\n`);
    tail = `${tail}${text}\n`.slice(-2000);
  });
  child.stdin?.on("error", () => {});
  const say = (line: string) => child.stdin?.write(`${line}\n`);
  let cut: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    say("stop");
    cut ??= setTimeout(() => {
      log("box: the runner didn't stop in time; cutting it");
      child.kill("SIGKILL");
    }, o.stopMs ?? STOP_GRACE_MS);
  };
  const restart = () => say("restart-when-idle");
  if (o.restartAsked) restart();
  proc.on("SIGTERM", stop);
  proc.on("SIGINT", stop);
  proc.on("SIGUSR2", restart);
  return new Promise((resolve) => {
    const end = (code: number | null) => {
      proc.off("SIGTERM", stop);
      proc.off("SIGINT", stop);
      proc.off("SIGUSR2", restart);
      if (cut) clearTimeout(cut);
      const status = boxStatus(readText(ready.files.status) ?? "");
      resolve({
        exit: status.exit ?? (status.started ? 1 : (code ?? 1)),
        started: status.started,
        ms: Date.now() - began,
        stderr: tail.trim(),
      });
    };
    const events = child as unknown as EventEmitter;
    events.once("error", () => end(null));
    events.once("exit", (code: number | null) => end(code));
  });
}

/**
 * `box exec <command…>`: the command in the box as the runner has it (this computer's tools, its folders, its network),
 * to look at what the agents see. Returns the command's exit code, or 1 where no box can be had here.
 */
export async function execInBox(ctx: BoxContext, command: string[]): Promise<number> {
  const ready = await prepareBox(ctx, "look");
  if (!ready.ok) {
    console.error(`No box here: ${ready.why}.${ready.fix ? ` ${ready.fix}` : ""}`);
    return 1;
  }
  const facts: BoxFacts = { ...ready.facts, command, control: false, holder: 0 };
  const [file, ...args] = chainArgs({
    tools: ready.tools,
    forward: ready.forward,
    rules: ready.files.rules,
    status: ready.files.status,
    bwrap: bwrapArgs(facts),
  });
  // The status goes in a file of its own: a runner in its box may be using the box's.
  const status = path.join(ready.facts.boxDir, `exec-${process.pid}.json`);
  writeFileSync(status, "");
  const child = spawn(
    file as string,
    args.map((a) => (a === ready.files.status ? status : a)),
    {
      stdio: ["inherit", "inherit", "pipe"],
    },
  );
  child.stderr?.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf8").split("\n").filter(keepLine).join("\n");
    if (text) process.stderr.write(`${text}\n`);
  });
  return new Promise((resolve) => {
    const end = (code: number | null) => {
      const said = boxStatus(readText(status) ?? "");
      rmSync(status, { force: true });
      resolve(said.exit ?? code ?? 1);
    };
    const events = child as unknown as EventEmitter;
    events.once("error", () => end(null));
    events.once("exit", (code: number | null) => end(code));
  });
}

/** What the box says at a start, in one line. */
export function onLine(ready: Ready): string {
  const network =
    ready.access.kind === "loopback"
      ? `the server on this computer (port ${ready.access.port})`
      : ready.access.kind === "private"
        ? `the server at ${ready.access.addresses.join(", ")}`
        : "the internet";
  return `box: on. The runner runs in a box with ${network} and no private network; the CLIs run with full access inside it`;
}

let earlyRestart = false;

/** Whether a restart was asked (SIGUSR2) before the caller could take it: told once, for the runner that then starts without a box. */
export function takeEarlyRestart(): boolean {
  const asked = earlyRestart;
  earlyRestart = false;
  return asked;
}

/**
 * The start of `start` and `host`: the runner runs in its box when this computer can have one, and this returns the
 * runner's exit code; otherwise (the owner's switch, no box here, a failed check, a box that keeps failing) it says why
 * in the log and returns null, and the caller starts the runner as it always did.
 */
export async function enterBox(
  ctx: BoxContext & { locked: (holder: LockInfo) => number; protocol: number },
): Promise<number | null> {
  const env = ctx.env ?? process.env;
  const log = ctx.log;
  if (runnerContained(env)) return null;
  if (process.platform !== "linux") return null;
  const off = boxSwitch(env, ctx.home);
  if (off.off) {
    log(`box: not used (${off.why})`);
    return null;
  }
  const no = ineligible(ctx);
  if (no) {
    log(`box: not used (${no})`);
    return null;
  }
  const state = readState(ctx.home);
  if (breakerOpen(state, Date.now(), RUNNER_VERSION)) {
    log(`box: put aside until ${state.pausedUntil} (${state.last ?? "it kept failing"}); the runner starts without it`);
    return null;
  }
  const lock = acquireLock(ctx.home, ctx.command, {
    version: RUNNER_VERSION,
    protocol: ctx.protocol,
    boxed: true,
    log,
  });
  if (!lock.ok) return ctx.locked(lock.holder);
  // A restart asked while the box is being checked (an update's SIGUSR2) waits for the runner: the signal's own
  // action would end this process. Where no box comes of it, the caller restarts once its handler is in (`takeEarlyRestart`).
  const asked = () => {
    earlyRestart = true;
  };
  process.on("SIGUSR2", asked);
  const checked = await checkBox(ctx, "start").catch((err: unknown) =>
    refuse("failed", err instanceof Error ? err.message : String(err)),
  );
  if (!checked.ok) {
    process.off("SIGUSR2", asked);
    lock.release();
    log(`box: not used (${checked.why})${checked.fix ? `. ${checked.fix}` : ""}`);
    if (!state.last || state.last !== checked.why) {
      writeState(ctx.home, { ...state, version: RUNNER_VERSION, last: checked.why });
    }
    return null;
  }
  log(onLine(checked));
  try {
    process.off("SIGUSR2", asked);
    const run = await supervise(checked, log, { restartAsked: earlyRestart });
    earlyRestart = false;
    const ended = { exit: run.exit, ms: run.ms, started: run.started };
    const why = run.started ? {} : { why: run.stderr.slice(-300) || "it didn't come up" };
    writeState(ctx.home, afterRun(state, { ...ended, ...why }, Date.now(), RUNNER_VERSION));
    if (!run.started) {
      log(
        `box: it didn't come up (${run.stderr.split("\n").slice(-1)[0] || "no reason given"}); the runner starts without it`,
      );
      return null;
    }
    return run.exit;
  } finally {
    lock.release();
  }
}

// ── What a person asks ──────────────────────────────────────────────────────

export interface BoxReport {
  on: boolean;
  lines: string[];
  reason?: BoxReason;
  why?: string;
  names?: string[];
  until?: string;
}

/** The box's state in a few lines, for `box status`, and as `box status --json` gives it to the setup. */
export async function boxReport(ctx: BoxContext): Promise<BoxReport> {
  const env = ctx.env ?? process.env;
  const not = (reason: BoxReason, why: string, lines: string[], more: Partial<BoxReport> = {}): BoxReport => ({
    on: false,
    reason,
    why,
    lines,
    ...more,
  });
  if (process.platform !== "linux") {
    return not("ineligible", "not available on this system", [
      "Box: not available on this system (the CLIs keep their own sandboxes).",
    ]);
  }
  if (runnerContained(env)) return { on: true, lines: ["Box: this runner runs inside one."] };
  const off = boxSwitch(env, ctx.home);
  if (off.off) return not("off", off.why, [`Box: off (${off.why}). \`talos-runner box on\` turns it back on.`]);
  if (ctx.selinux ?? selinuxEnforcing()) {
    const why = "SELinux is enforcing here, and under it the runner in the box stops as soon as it starts";
    return not("selinux", why, [`Box: not used (${why}). The CLIs keep their own sandboxes.`]);
  }
  const no = ineligible(ctx);
  if (no) return not("ineligible", no, [`Box: not used (${no}).`]);
  const state = readState(ctx.home);
  const until = breakerOpen(state, Date.now(), RUNNER_VERSION) ? state.pausedUntil : undefined;
  const paused = until ? [`Box: put aside until ${until} (${state.last ?? "it kept failing"}).`] : [];
  const checked = await checkBox(ctx, "look").catch((err: unknown) =>
    refuse("failed", err instanceof Error ? err.message : String(err)),
  );
  if (!checked.ok) {
    return not(
      checked.reason,
      checked.why,
      [
        `Box: not used (${checked.why}). The CLIs keep their own sandboxes.`,
        ...(checked.fix ? [checked.fix] : []),
        ...paused,
      ],
      checked.names ? { names: checked.names } : {},
    );
  }
  const on = `${onLine(checked).replace("box: on", "Box: on")}.`;
  if (!until) return { on: true, lines: [on] };
  return not("paused", state.last ?? "it kept failing", [on, ...paused], { until });
}

/** What `box status --json` prints: the report, and whether the runner that is up here runs in a box. */
export function boxStatusJson(report: BoxReport, home: string, env: NodeJS.ProcessEnv = process.env): BoxStatusJson {
  const holder = readLock(home);
  const running = runnerContained(env) || Boolean(holder?.boxed && pidAlive(holder.pid));
  const { lines: _lines, ...rest } = report;
  return { ...rest, running };
}

/** Whether this home's runner would be boxed where the computer can have a box: Linux, the owner's switch on, a runner the box suits. */
export function boxApplies(home: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return process.platform === "linux" && !boxSwitch(env, home).off && ineligible({ command: "start", home }) === null;
}

/** What to say after an install or an update, with no probe: whether the box will be used when the runner starts. */
export function boxLine(
  home: string,
  env: NodeJS.ProcessEnv = process.env,
  refused: () => boolean = pastaRefused,
): string | null {
  if (process.platform !== "linux") return null;
  const off = boxSwitch(env, home);
  if (off.off) return `Box: off (${off.why}).`;
  const found = boxTools(env);
  if (!found.ok) return `Box: not used until this computer has ${found.missing.join(", ")}. ${fixFor(found.missing)}`;
  if (refused()) {
    return "Box: not used: AppArmor lets only the programs a profile names make a user namespace here, and none is pasta's. Run the computers' installer as root with `--requirements box`, then restart the runner.";
  }
  return "Box: this computer has what the runner's box needs (bubblewrap, passt, nftables). The runner checks it at every start and runs in it when it works: `talos-runner box status` says whether it does now, `talos-runner box off` turns it off.";
}
