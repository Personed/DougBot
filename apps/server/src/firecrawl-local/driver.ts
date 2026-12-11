import type { EventEmitter } from "node:events";
import { existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";

/**
 * Firecrawl Local's program (docs/adr/doug-0113-firecrawl-local.md): `firecrawl-local serve` run by this process on
 * loopback. It gets an environment with nothing of this server's (no key, no database address), comes back by itself
 * when it crashes, and never outlives this process.
 */

/** A folder `/tmp` gives it as its home: the image's root filesystem is read-only. */
const HOME = "/tmp/talos-firecrawl-local";
/** How long it may take to answer `/health` after it starts, and how often it is asked. */
const START_MS = 10_000;
const HEALTH_EVERY_MS = 100;
const HEALTH_CALL_MS = 2000;
/** The wait before a crashed one starts again: doubled each time, back to the first once it stayed up a while. */
const RESTART_MS = { first: 500, longest: 30_000 };
const STEADY_MS = 60_000;
/** How long it has to end by itself (it closes its Chrome) before it is killed. */
const STOP_MS = 3000;

/** Chromes looked for on the PATH, after the configured ones. */
const CHROMES = ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"];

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

/** Where `firecrawl-local` is: the option alone when it is set, else the PATH, the image's copy, then cargo's. */
export function findFirecrawlLocal(override?: string): string | null {
  if (override) return existsSync(override) ? override : null;
  const found = Bun.which("firecrawl-local");
  if (found) return found;
  const home = process.env.HOME;
  const places = ["/usr/local/bin/firecrawl-local", ...(home ? [`${home}/.cargo/bin/firecrawl-local`] : [])];
  return places.find((p) => existsSync(p)) ?? null;
}

/** The Chromium it renders JavaScript pages with: the option, the image's wrapper, the Doug's browser's, the PATH's. */
export function findFirecrawlChrome(override?: string): string | null {
  const places = [
    override,
    process.env.FIRECRAWL_CHROME_PATH,
    "/usr/local/bin/firecrawl-chromium",
    process.env.AGENT_BROWSER_EXECUTABLE_PATH,
  ];
  for (const p of places) if (p && existsSync(p)) return p;
  for (const name of CHROMES) {
    const found = Bun.which(name);
    if (found) return found;
  }
  return null;
}

/** All its processes get: nothing of this server's environment. */
export function firecrawlLocalEnv(options: Pick<FirecrawlLocalOptions, "chrome" | "cloud">): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME,
    TMPDIR: "/tmp",
    FIRECRAWL_CLOUD: options.cloud,
    ...(options.chrome ? { FIRECRAWL_CHROME_PATH: options.chrome } : {}),
  };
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
  mkdirSync(HOME, { recursive: true, mode: 0o700 });
  const env = firecrawlLocalEnv(options);
  let url = "";
  let child: Bun.Subprocess | null = null;
  let closed = false;
  let ready = false;
  let restart: ReturnType<typeof setTimeout> | null = null;
  let wait = RESTART_MS.first;

  /** The whole group: its Chrome goes with it, whichever way it ended. */
  const killGroup = (pid: number) => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // already gone
    }
  };
  const onExit = () => {
    if (child) killGroup(child.pid);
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
      cwd: HOME,
      env,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      // A group of its own, so its Chrome can be ended with it.
      detached: true,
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

  const stopNow = (p: Bun.Subprocess) => p.kill("SIGKILL");

  const close = async () => {
    closed = true;
    if (restart) clearTimeout(restart);
    const p = child;
    if (p) {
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
