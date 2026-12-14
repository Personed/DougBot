/**
 * Where the app keeps and finds things. Most folders are the ones the app has always used, so people who update keep
 * their server list, their server here's record, their window's place and their settings: `~/.agentes` (the server
 * here) and the app's own folder named after its identifier in the system's per-user data place, which the config and
 * data folders both are on a Mac and Windows (Linux splits them as the XDG folders do). The runners' homes are DougBot's
 * own, `~/.dougbot-runner/orgs`: the agentes.chat app reads `~/.agentes-runner/orgs`, and with both apps on one
 * computer the one that opened first ran every home there (`runner-move.ts` brings DougBot's out). Everything is
 * computed from the environment, not from Electron, so the tests set it.
 */
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The app's identifier, the folder's name (`electron-builder.yml` `appId`). */
export const APP_ID = "app.talos.desktop";

/** The server here's data folder, under the person's home. */
export const SERVER_FOLDER = ".agentes";
/** The runners' state folder, under the person's home. */
export const RUNNER_FOLDER = ".dougbot-runner";
/**
 * The runners' folder the app shared with the agentes.chat app, which still reads it: DougBot's homes move out of it
 * once (`runner-move.ts`), and a terminal install on a Mac keeps its own there.
 */
export const SHARED_RUNNER_FOLDER = ".agentes-runner";
/** The agentes.chat app's identifier, its config folder's name: whether it is on this computer, and the servers it opens. */
export const AGENTES_APP_ID = "chat.agentes.desktop";

export interface PathSources {
  home: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** `process.resourcesPath` when the app is packaged; null while it runs from the source. */
  resources: string | null;
  /** The app's own folder in the source tree (where `resources/` is, in development). */
  appRoot: string;
}

let override: Partial<PathSources> | null = null;
let cachedAppRoot: { from: string; dir: string } | null = null;

/** The app's own folder: the one up from this file (`out/main/chunks`, `electron/main`) that holds the app's `package.json`. */
function findAppRoot(from: string): string {
  if (cachedAppRoot && cachedAppRoot.from === from) return cachedAppRoot.dir;
  for (let dir = from; ; dir = dirname(dir)) {
    try {
      const name = (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: unknown }).name;
      if (name === "@talos/desktop") return dir;
    } catch {
      // Not this folder.
    }
    if (dirname(dir) === dir) {
      cachedAppRoot = { from, dir: from };
      return from;
    }
  }
}

/** The sources, from the running process unless a test set its own. */
function current(): PathSources {
  const packaged = process.defaultApp !== true && typeof process.resourcesPath === "string";
  return {
    home: homedir(),
    platform: process.platform,
    env: process.env,
    resources: packaged ? process.resourcesPath : null,
    appRoot: override?.appRoot ?? findAppRoot(dirname(fileURLToPath(import.meta.url))),
    ...override,
  };
}

/** Tests set where everything is read from; null puts the process's own back. */
export function configurePaths(next: Partial<PathSources> | null): void {
  override = next;
}

export const homeDir = (): string => current().home;

/** The app's own folder in the source tree (`out/main/..` when built). */
export const appRoot = (): string => current().appRoot;

/** The system's per-user config place: `~/Library/Application Support`, `%APPDATA%` or `$XDG_CONFIG_HOME`. */
function configRoot(s: PathSources): string {
  if (s.platform === "darwin") return join(s.home, "Library", "Application Support");
  if (s.platform === "win32") return s.env.APPDATA || join(s.home, "AppData", "Roaming");
  return s.env.XDG_CONFIG_HOME || join(s.home, ".config");
}

/** The system's per-user data place (the same as the config one on a Mac and Windows). */
function dataRoot(s: PathSources): string {
  if (s.platform === "darwin" || s.platform === "win32") return configRoot(s);
  return s.env.XDG_DATA_HOME || join(s.home, ".local", "share");
}

/** Where the app's settings are: `servers.json`, `local-server.json`, `window.json`, `theme`, `compatibility-mode`. */
export const appConfigDir = (): string => join(configRoot(current()), APP_ID);

/** Where the app's data is: `setup.json`, `background-service.json`. Electron's own `userData` is this folder too. */
export const appDataDir = (): string => join(dataRoot(current()), APP_ID);

/** The app's log folder as Tauri named it (`window.log`): `~/Library/Logs/<id>`, `%LOCALAPPDATA%\<id>\logs` or `<data>/<id>/logs`. */
export function appLogDir(): string {
  const s = current();
  if (s.platform === "darwin") return join(s.home, "Library", "Logs", APP_ID);
  if (s.platform === "win32") return join(s.env.LOCALAPPDATA || join(s.home, "AppData", "Local"), APP_ID, "logs");
  return join(dataRoot(s), APP_ID, "logs");
}

/** The agentes.chat app's config folder (its `servers.json`), where that app keeps it. */
export const agentesAppConfigDir = (): string => join(configRoot(current()), AGENTES_APP_ID);

/** `~/.agentes`, the server here's folder. */
export const serverFolder = (): string => join(current().home, SERVER_FOLDER);

/** `~/.dougbot-runner`, the runners' state. */
export const runnerRoot = (): string => join(current().home, RUNNER_FOLDER);

/** One home per organization the app's runners serve. */
export const orgsRoot = (): string => join(runnerRoot(), "orgs");

/** `~/.agentes-runner/orgs`, the homes the app shared with the agentes.chat app: read only to move DougBot's out. */
export const sharedOrgsRoot = (): string => join(current().home, SHARED_RUNNER_FOLDER, "orgs");

/**
 * Where the homes a terminal install's host wrote may be (the app only reads them): on a Mac its runner keeps the
 * older name's folder, `~/.agentes-runner/host`, and one installed under DougBot's names `~/.dougbot-runner/host`.
 */
export const hostOrgsRoots = (): string[] => [
  join(current().home, SHARED_RUNNER_FOLDER, "host", "orgs"),
  join(runnerRoot(), "host", "orgs"),
];

/** The app's resources: the packaged app's `Resources` folder, or `resources/` of the source tree (what CI fills in). */
export function resourcesDir(): string {
  const s = current();
  return s.resources ?? join(s.appRoot, "resources");
}

/** The programs the app ships (the runner, which also runs the server as a Bun, and `agent-browser`). */
export function binDir(): string {
  const s = current();
  return s.resources ? join(s.resources, "bin") : join(s.appRoot, "resources", "binaries");
}

/** The server's files (`server/native.js`) and the web app (`web/`) as the app carries them. */
export function nativeBundleDir(): string {
  const s = current();
  return s.resources ?? join(s.appRoot, "resources", "native");
}

/** `name` (with `.exe` on Windows) among the app's programs; null when this build doesn't carry it. */
function shippedBinary(name: string): string | null {
  const path = join(binDir(), `${name}${current().platform === "win32" ? ".exe" : ""}`);
  return existsSync(path) ? path : null;
}

/** `agentes-runner` (with `.exe` on Windows) among the app's programs; null when this build doesn't carry it. */
export const runnerBinary = (): string | null => shippedBinary("agentes-runner");

/** `agent-browser`, the Doug's browser on the server here (docs/adr/doug-0062-doug-server-browser.md), when it ships. */
export const agentBrowserBinary = (): string | null => shippedBinary("agent-browser");

/** `firecrawl-local` (docs/adr/doug-0113-firecrawl-local.md), when this build carries it. */
export const firecrawlLocalBinary = (): string | null => shippedBinary("firecrawl-local");

/** The OS name as Rust named it, which the pages read (`app_info`). */
export function osName(): "macos" | "windows" | "linux" {
  const platform = current().platform;
  return platform === "darwin" ? "macos" : platform === "win32" ? "windows" : "linux";
}

/** The CPU as Rust named it (`aarch64`, `x86_64`), which the pages read. */
export function archName(): string {
  return process.arch === "arm64" ? "aarch64" : process.arch === "x64" ? "x86_64" : process.arch;
}

/** The platform as the site names it (`window.__agentesDesktop.platform`). */
export function sitePlatform(): "mac" | "windows" | "linux" {
  const platform = current().platform;
  return platform === "darwin" ? "mac" : platform === "win32" ? "windows" : "linux";
}

export const isMac = (): boolean => current().platform === "darwin";
export const isWindows = (): boolean => current().platform === "win32";
export const isLinux = (): boolean => {
  const p = current().platform;
  return p !== "darwin" && p !== "win32";
};

/**
 * Whether this build lets its pages open Chromium's developer tools: a test build (the Desktop workflow's `inspector`
 * input puts an `inspector` file among the resources) or a run with `TALOS_INSPECTOR=1`. Never a release's.
 */
export function inspectorBuild(): boolean {
  const s = current();
  return s.env.TALOS_INSPECTOR === "1" || existsSync(join(s.resources ?? join(s.appRoot, "resources"), "inspector"));
}
