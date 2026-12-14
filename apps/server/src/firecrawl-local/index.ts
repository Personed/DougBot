import type { Config } from "@talos/config";
import { createFirecrawlLocal, type FirecrawlLocal, findFirecrawlChrome, findFirecrawlLocal } from "./driver";

export { type FirecrawlLocal, findFirecrawlChrome, findFirecrawlLocal } from "./driver";

/**
 * Firecrawl Local on this server at boot (docs/adr/doug-0113-firecrawl-local.md), or null with the reason logged:
 * switched off, no `firecrawl-local`, or it didn't start. The server runs without it: pages are read as before.
 */
export async function startFirecrawlLocal(
  config: Pick<
    Config,
    | "FIRECRAWL_LOCAL"
    | "FIRECRAWL_LOCAL_BIN"
    | "FIRECRAWL_LOCAL_PORT"
    | "FIRECRAWL_LOCAL_CLOUD"
    | "FIRECRAWL_CHROME_PATH"
  >,
  log: {
    info(message: string, data?: Record<string, unknown>): void;
    warn(message: string, data?: Record<string, unknown>): void;
  },
): Promise<FirecrawlLocal | null> {
  if (config.FIRECRAWL_LOCAL === "off") {
    log.info("firecrawl local off", { set: "FIRECRAWL_LOCAL" });
    return null;
  }
  const bin = findFirecrawlLocal(config.FIRECRAWL_LOCAL_BIN);
  if (!bin) {
    log.info("firecrawl local off: firecrawl-local not found", { set: "FIRECRAWL_LOCAL_BIN" });
    return null;
  }
  const chrome = findFirecrawlChrome(config.FIRECRAWL_CHROME_PATH);
  try {
    const local = await createFirecrawlLocal({
      bin,
      chrome,
      port: config.FIRECRAWL_LOCAL_PORT,
      cloud: config.FIRECRAWL_LOCAL_CLOUD,
      log,
    });
    log.info("firecrawl local on", { url: local.url, chrome: chrome ?? "none", cloud: config.FIRECRAWL_LOCAL_CLOUD });
    return local;
  } catch (error) {
    log.warn("firecrawl local didn't start", { bin, error: String(error) });
    return null;
  }
}
