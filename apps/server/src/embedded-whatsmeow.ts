import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "@talos/config";
import { deriveSecret } from "@talos/engine";

/**
 * The whatsmeow gateway when it shares this container with the server (docs/adr/9010-vertra-unified-service.md):
 * one loopback child process, restarted with backoff after a crash and ended with the server. Its environment is
 * explicit so none of this server's other secrets leak into it.
 */
const START_MS = 10_000;
const HEALTH_EVERY_MS = 100;
const HEALTH_CALL_MS = 2_000;
const RESTART_MS = { first: 500, longest: 30_000 };
const STEADY_MS = 60_000;
const STOP_MS = 3_000;

type Log = {
  info(message: string, data?: Record<string, unknown>): void;
  warn(message: string, data?: Record<string, unknown>): void;
};

export interface EmbeddedWhatsmeowGateway {
  close(): Promise<void>;
}

type EmbeddedConfig = Pick<
  Config,
  | "AGENTES_SECRET"
  | "WHATSAPP_GATEWAY_EXECUTABLE"
  | "WHATSAPP_GATEWAY_DATA_DIR"
  | "WHATSAPP_GATEWAY_KEY"
  | "WHATSAPP_GATEWAY_URL"
>;

function loopbackPort(url: string | undefined): number {
  if (!url) throw new Error("WHATSAPP_GATEWAY_EXECUTABLE requires WHATSAPP_GATEWAY_URL on loopback");
  const parsed = new URL(url);
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash ||
    parsed.username ||
    parsed.password
  ) {
    throw new Error("WHATSAPP_GATEWAY_EXECUTABLE requires WHATSAPP_GATEWAY_URL as http://127.0.0.1:<port>");
  }
  const port = Number(parsed.port || 80);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error("WHATSAPP_GATEWAY_URL must use a high loopback port for the embedded gateway");
  }
  return port;
}

/** The child process's whole environment: its own settings, never a copy of this server's environment. */
export function embeddedWhatsmeowEnv(config: EmbeddedConfig): Record<string, string> {
  if (!config.WHATSAPP_GATEWAY_KEY) {
    throw new Error("WHATSAPP_GATEWAY_EXECUTABLE requires WHATSAPP_GATEWAY_KEY");
  }
  const port = loopbackPort(config.WHATSAPP_GATEWAY_URL);
  const dataDir = config.WHATSAPP_GATEWAY_DATA_DIR ?? "/app/data";
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: dataDir,
    DATA_DIR: dataDir,
    WHATSAPP_DB: join(dataDir, "whatsapp.db"),
    WHATSAPP_MEDIA_ROOT: join(dataDir, "files"),
    WHATSAPP_GATEWAY_KEY: config.WHATSAPP_GATEWAY_KEY,
    // A purpose-specific key derived from TALOS_SECRET/AGENTES_SECRET, never the installation's master secret itself.
    WHATSAPP_STORE_KEY: deriveSecret(config.AGENTES_SECRET, "whatsapp-store"),
    LISTEN_ADDR: `127.0.0.1:${port}`,
    GOGC: "20",
    GOMEMLIMIT: "180MiB",
  };
}

/** Starts the embedded gateway and waits for its health endpoint unless `waitForHealth` is false; null when unconfigured. */
export async function startEmbeddedWhatsmeowGateway(
  config: EmbeddedConfig,
  log: Log,
  options: { waitForHealth?: boolean } = {},
): Promise<EmbeddedWhatsmeowGateway | null> {
  const executable = config.WHATSAPP_GATEWAY_EXECUTABLE;
  if (!executable) return null;
  if (!existsSync(executable)) throw new Error(`WHATSAPP_GATEWAY_EXECUTABLE does not exist: ${executable}`);
  const bin: string = executable;

  const env = embeddedWhatsmeowEnv(config);
  const dataDir = env.DATA_DIR ?? "/app/data";
  mkdirSync(dataDir, { recursive: true, mode: 0o755 });
  const baseUrl = (config.WHATSAPP_GATEWAY_URL ?? "").replace(/\/+$/, "");
  let child: Bun.Subprocess | null = null;
  let closed = false;
  let ready = false;
  let restart: ReturnType<typeof setTimeout> | null = null;
  let wait = RESTART_MS.first;

  const killChild = () => {
    try {
      child?.kill("SIGKILL");
    } catch {
      // already gone
    }
  };
  const onExit = () => killChild();
  process.once("exit", onExit);

  const answers = async (): Promise<boolean> => {
    try {
      const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(HEALTH_CALL_MS) });
      await res.body?.cancel();
      return res.status === 200;
    } catch {
      return false;
    }
  };

  async function start(waitMs = START_MS): Promise<boolean> {
    if (closed) return false;
    const at = Date.now();
    const started = Bun.spawn([bin], {
      cwd: dataDir,
      env,
      stdin: "ignore",
      stdout: "inherit",
      stderr: "inherit",
    });
    child = started;
    let ended = false;
    let served = false;
    void started.exited.then((code) => {
      ended = true;
      if (child === started) child = null;
      if (closed || (!ready && !served)) return;
      if (Date.now() - at > STEADY_MS) wait = RESTART_MS.first;
      log.warn("embedded whatsmeow gateway stopped: starting it again", { code, inMs: wait });
      later();
    });
    while (!ended && !closed && (waitMs === 0 || Date.now() - at < waitMs)) {
      if (await answers()) {
        served = true;
        return !ended;
      }
      await Bun.sleep(HEALTH_EVERY_MS);
    }
    return false;
  }

  function later() {
    if (closed || restart) return;
    restart = setTimeout(() => {
      restart = null;
      start(ready ? START_MS : 0)
        .then((up) => {
          if (up) {
            ready = true;
            log.info("embedded whatsmeow gateway listening", { url: baseUrl });
          } else if (child) {
            child.kill("SIGKILL");
          }
        })
        .catch((error: unknown) => {
          log.warn("embedded whatsmeow gateway didn't start", { error: String(error) });
          later();
        });
    }, wait);
    wait = Math.min(wait * 2, RESTART_MS.longest);
  }

  const close = async () => {
    closed = true;
    if (restart) clearTimeout(restart);
    const current = child;
    if (current) {
      current.kill("SIGTERM");
      const over = await Promise.race([current.exited.then(() => true), Bun.sleep(STOP_MS).then(() => false)]);
      if (!over) {
        current.kill("SIGKILL");
        await current.exited;
      }
    }
    process.removeListener("exit", onExit);
  };

  if (options.waitForHealth === false) {
    // WhatsApp is important, but it must not hold the whole workspace hostage while a large session store migrates
    // or the child crashes in a loop. The supervisor keeps retrying in the background; health checks of the app can
    // pass and WhatsApp calls fail only until the child answers.
    void start(0)
      .then((up) => {
        if (closed) return;
        if (up) {
          ready = true;
          log.info("embedded whatsmeow gateway listening", { url: baseUrl });
          return;
        }
        log.warn("embedded whatsmeow gateway stopped before answering: starting it again", { inMs: wait });
        later();
      })
      .catch((error: unknown) => {
        if (closed) return;
        log.warn("embedded whatsmeow gateway didn't start", { error: String(error), inMs: wait });
        later();
      });
    return { close };
  }

  try {
    if (!(await start())) throw new Error("embedded whatsmeow gateway never answered on loopback");
  } catch (error) {
    await close();
    throw error;
  }
  ready = true;
  if (!child) later();
  log.info("embedded whatsmeow gateway listening", { url: baseUrl });
  return { close };
}
