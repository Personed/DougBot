import { existsSync } from "node:fs";
import type { Config } from "@dougbot/config";
import type { ServerBrowser } from "@dougbot/engine/web-task";
import { createServerBrowser, findAgentBrowser } from "./driver";
import { type BrowserProxyOptions, startBrowserProxy } from "./proxy";

/** Chromes `agent-browser` finds by itself on Linux, after `AGENT_BROWSER_EXECUTABLE_PATH`. */
const CHROMES = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];

/** Whether a Chrome is here for `agent-browser` to start. */
export function chromeFound(): boolean {
  const set = process.env.AGENT_BROWSER_EXECUTABLE_PATH;
  if (set) return existsSync(set);
  return CHROMES.some((name) => Bun.which(name) !== null);
}

/**
 * The Doug's browser on this server at boot (docs/adr/doug-0062-doug-server-browser.md), or null with the reason
 * logged: switched off, no `agent-browser`, or no Chrome.
 */
export async function startServerBrowser(
  config: Pick<Config, "SERVER_BROWSER" | "SERVER_BROWSER_BIN" | "SERVER_BROWSER_DIR" | "SERVER_BROWSER_SESSIONS">,
  log: {
    info(message: string, data?: Record<string, unknown>): void;
    warn(message: string, data?: Record<string, unknown>): void;
  },
  /** The workspaces' fixed IP (docs/adr/doug-0075-ip-fixo.md). */
  fixedIp: Pick<BrowserProxyOptions, "upstream" | "failing"> = {},
): Promise<(ServerBrowser & { close(): Promise<void> }) | null> {
  if (config.SERVER_BROWSER === "off") return null;
  const bin = findAgentBrowser(config.SERVER_BROWSER_BIN);
  if (!bin) {
    log.info("server browser off: agent-browser not found", { set: "SERVER_BROWSER_BIN" });
    return null;
  }
  if (!chromeFound()) {
    log.info("server browser off: no Chrome found", { set: "AGENT_BROWSER_EXECUTABLE_PATH" });
    return null;
  }
  const proxy = await startBrowserProxy({ log, ...fixedIp });
  log.info("server browser on", { sessions: config.SERVER_BROWSER_SESSIONS });
  return createServerBrowser({
    bin,
    dir: config.SERVER_BROWSER_DIR,
    proxy,
    maxSessions: config.SERVER_BROWSER_SESSIONS,
    log,
  });
}
