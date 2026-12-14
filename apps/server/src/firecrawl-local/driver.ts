import type { EventEmitter } from "node:events";
import { existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { exeName, findSidecar, type SidecarSources } from "@talos/adapters";
import { findChromeExecutable } from "../chrome-path";

/**
 * Firecrawl Local's program (docs/adr/doug-0113-firecrawl-local.md): `firecrawl-local serve` run by this process on
 * loopback. It gets an environment with nothing of this server's (no key, no database address), comes back by itself
 * when it crashes, and never outlives this process.
 */

/** A folder in the system's temporary one as its home: the image's root filesystem is read-only. */
export const firecrawlHome = (tmp: string = os.tmpdir(), platform: NodeJS.Platform = process.platform) =>
  (platform === "win32" ? path.win32 : path.posix).join(tmp, "talos-firecrawl-local");
/** How long it may take to answer `/health` after it starts, and how often it is asked. */
const START_MS = 10_000;
const HEALTH_EVERY_MS = 100;
const HEALTH_CALL_MS = 2000;
/** The wait before a crashed one starts again: doubled each time, back to the first once it stayed up a while. */
const RESTART_MS = { first: 500, longest: 30_000 };
const STEADY_MS = 60_000;
/** How long it has to end by itself (it closes its Chrome) before it is killed. */
const STOP_MS = 3000;

type Log = {
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
};

export interface FirecrawlLocal {
  /** Where it answers now: read on each call, a restart may take another port. */
  readonly url: string;
  healthy(): Promise<boolean>;
  close(): Promise<void>;
}

export interface FirecrawlLocalOptions {
  bin: string;
  chrome: string | null;
  /** 0: a free one at each start. */
  port: number;
  cloud: "off" | "auto" | "search";
  log: Log;
}

/**
 * Where `firecrawl-local` is: the option alone when it is set, else the PATH, a copy bundled beside the running
 * program (the desktop app's `bin/`, the native package's), the image's copy, then cargo's.
 */
export function findFirecrawlLocal(
  override?: string,
  sources: SidecarSources & {
    exists?: (file: string) => boolean;
    which?: (name: string) => string | null;
    homeDir?: string;
  } = {},
): string | null {
  const platform = sources.platform ?? process.platform;
  const exists = sources.exists ?? existsSync;
  const which = sources.which ?? ((name: string) => Bun.which(name));
  if (override) return exists(override) ? override : null;
  const found = which("firecrawl-local") ?? (platform === "win32" ? which(exeName("firecrawl-local", platform)) : null);
  if (found) return found;
  const bundled = findSidecar("firecrawl-local", { ...sources, platform, exists });
  if (bundled) return bundled;
  const p = platform === "win32" ? path.win32 : path.posix;
  const home = sources.homeDir ?? os.homedir();
  const places = [
    ...(platform === "win32" ? [] : ["/usr/local/bin/firecrawl-local"]),
    ...(home ? [p.join(home, ".cargo", "bin", exeName("firecrawl-local", platform))] : []),
  ];
  return places.find((place) => exists(place)) ?? null;
}

/**
 * The Chromium it renders JavaScript pages with: the option, its own (`FIRECRAWL_CHROME_PATH`, the image's wrapper),
 * the Doug's browser's, then the system's (`findChromeExecutable`).
 */
export function findFirecrawlChrome(override?: string): string | null {
  return findChromeExecutable({ override, preferFirecrawlWrapper: true });
}

/** Windows' own variables a program needs to start at all: none of them holds anything of this server's. */
const WINDOWS_SYSTEM_ENV = ["SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT"] as const;

/** All its processes get: nothing of this server's environment. */
export function firecrawlLocalEnv(
  options: Pick<FirecrawlLocalOptions, "chrome" | "cloud">,
  system: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; tmp?: string } = {},
): Record<string, string> {
  const platform = system.platform ?? process.platform;
  const source = system.env ?? process.env;
  const tmp = system.tmp ?? os.tmpdir();
  const p = platform === "win32" ? path.win32 : path.posix;
  const home = firecrawlHome(tmp, platform);
  const env: Record<string, string> = {
    PATH: source.PATH ?? source.Path ?? (platform === "win32" ? "" : "/usr/local/bin:/usr/bin:/bin"),
    HOME: home,
    TMPDIR: tmp,
    FIRECRAWL_CLOUD: options.cloud,
    ...(options.chrome ? { FIRECRAWL_CHROME_PATH: options.chrome } : {}),
  };
  if (platform !== "win32") return env;
  Object.assign(env, { USERPROFILE: home, LOCALAPPDATA: p.join(home, "AppData", "Local"), TEMP: tmp, TMP: tmp });
  // Windows' environment is case-blind: `SystemRoot` and `SYSTEMROOT` are one variable.
  const upper = new Map(Object.entries(source).map(([k, v]) => [k.toUpperCase(), v]));
  for (const key of WINDOWS_SYSTEM_ENV) {
    const value = upper.get(key);
    if (value) env[key] = value;
  }
  return env;
}

/**
 * Ends `pid` and everything it started (its Chrome): its process group on a Mac and Linux, `taskkill /T` on Windows,
 * which has no groups to signal.
 */
export function killTree(pid: number, platform: NodeJS.Platform = process.platform): void {
  if (platform === "win32") {
    try {
      Bun.spawnSync(["taskkill", "/PID", String(pid), "/T", "/F"], {
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
      });
    } catch {
      // already gone, or no taskkill
    }
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // already gone
  }
}

/** `port` when nothing listens on it, or a free one for 0; throws when it is taken. */
export function freePort(port = 0): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    (probe as unknown as EventEmitter).once("error", reject);
    probe.listen({ host: "127.0.0.1", port, exclusive: true }, () => {
      const at = probe.address();
      const got = at && typeof at === "object" ? at.port : port;
      probe.close(() => resolve(got));
    });
  });
}

/** Starts it and waits until it answers; throws when it doesn't, with nothing left running. */
export async function createFirecrawlLocal(options: FirecrawlLocalOptions): Promise<FirecrawlLocal> {
  const { log } = options;
  const env = firecrawlLocalEnv(options);
  const home = env.HOME as string;
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const windows = process.platform === "win32";
  let url = "";
  let child: Bun.Subprocess | null = null;
  let closed = false;
  let ready = false;
  let restart: ReturnType<typeof setTimeout> | null = null;
  let wait = RESTART_MS.first;

  /**
   * The whole group: its Chrome goes with it, whichever way it ended. Windows has no group left to signal once its
   * leader is gone, and its pid may be someone else's by then: there the tree is ended only while it runs.
   */
  const killGroup = (pid: number) => {
    if (!windows) killTree(pid);
  };
  const onExit = () => {
    if (!child) return;
    if (windows) stopNow(child);
    else killGroup(child.pid);
  };
  process.once("exit", onExit);

  const answers = async (): Promise<boolean> => {
    try {
      const res = await fetch(`${url}/health`, { signal: AbortSignal.timeout(HEALTH_CALL_MS) });
      await res.body?.cancel();
      return res.status === 200;
    } catch {
      return false;
    }
  };

  /** One start: the process, and whether it answered in time. */
  async function start(): Promise<boolean> {
    const port = await freePort(options.port);
    if (closed) return false;
    url = `http://127.0.0.1:${port}`;
    const at = Date.now();
    const started = Bun.spawn([options.bin, "serve", "--host", "127.0.0.1", "--port", String(port)], {
      cwd: home,
      env,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      // A group of its own, so its Chrome can be ended with it; Windows ends the tree with taskkill instead.
      ...(windows ? { windowsHide: true } : { detached: true }),
    });
    child = started;
    let ended = false;
    void started.exited.then((code) => {
      ended = true;
      killGroup(started.pid);
      if (child === started) child = null;
      if (closed || !ready) return;
      if (Date.now() - at > STEADY_MS) wait = RESTART_MS.first;
      log.warn("firecrawl local stopped: starting it again", { code, inMs: wait });
      later();
    });
    while (!ended && !closed && Date.now() - at < START_MS) {
      if (await answers()) return !ended;
      await Bun.sleep(HEALTH_EVERY_MS);
    }
    return false;
  }

  function later() {
    restart = setTimeout(() => {
      start()
        .then((up) => {
          if (up) log.info("firecrawl local on again", { url });
          // Never answered: ended, so its exit starts the next try.
          else if (child) stopNow(child);
        })
        .catch((error: unknown) => {
          log.warn("firecrawl local didn't start", { error: String(error) });
          if (!closed) later();
        });
    }, wait);
    wait = Math.min(wait * 2, RESTART_MS.longest);
  }

  /** Ends it at once: on Windows its tree first, while its pid still names it. */
  const stopNow = (p: Bun.Subprocess) => {
    if (windows && p.exitCode === null) killTree(p.pid);
    p.kill("SIGKILL");
  };

  const close = async () => {
    closed = true;
    if (restart) clearTimeout(restart);
    const p = child;
    if (p && windows) {
      // No SIGTERM there: the tree is ended at once.
      stopNow(p);
      await p.exited;
    } else if (p) {
      p.kill("SIGTERM");
      const over = await Promise.race([p.exited.then(() => true), Bun.sleep(STOP_MS).then(() => false)]);
      if (!over) {
        stopNow(p);
        await p.exited;
      }
      killGroup(p.pid);
    }
    process.removeListener("exit", onExit);
  };

  try {
    if (!(await start())) throw new Error(`${path.basename(options.bin)} never answered on ${url}`);
  } catch (error) {
    await close();
    throw error;
  }
  ready = true;
  // It ended between its answer and here.
  if (!child) later();

  return {
    get url() {
      return url;
    },
    healthy: answers,
    close,
  };
}
