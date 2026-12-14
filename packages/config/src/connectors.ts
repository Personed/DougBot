import type { Config } from "./schema";

export const GOOGLE_BUNDLES = ["calendar", "drive", "drive_file", "gmail"] as const;
export type GoogleBundle = (typeof GOOGLE_BUNDLES)[number];

const GOOGLE_BUNDLE_SET = new Set<string>(GOOGLE_BUNDLES);
const DEFAULT_GOOGLE_BUNDLES: GoogleBundle[] = ["calendar", "drive", "gmail"];

/**
 * Parses `CONNECTOR_GOOGLE_BUNDLES` into a validated, deduplicated list of bundles.
 * Empty defaults to `calendar,drive,gmail` (GCP Internal / CASA-verified apps). When both `drive` and
 * `drive_file` are listed, keeps `drive` since it subsumes `drive_file`.
 */
export function parseGoogleBundles(raw?: string): GoogleBundle[] {
  const parts = (raw ?? "")
    .split(/[\s,]+/)
    .map((p) => p.trim().toLowerCase())
    .filter((p): p is GoogleBundle => GOOGLE_BUNDLE_SET.has(p));
  if (parts.length === 0) return [...DEFAULT_GOOGLE_BUNDLES];
  const unique = [...new Set(parts)];
  return unique.includes("drive") ? unique.filter((b) => b !== "drive_file") : unique;
}

export interface ConnectorOAuthApp {
  clientId: string;
  clientSecret: string;
  configId?: string;
  bundles?: readonly string[];
}

/** OAuth apps of the connectors configured in this deployment (by connector id). */
export function connectorOAuthApps(config: Config): Record<string, ConnectorOAuthApp | undefined> {
  const pair = (id?: string, secret?: string) => (id && secret ? { clientId: id, clientSecret: secret } : undefined);
  const google = pair(config.CONNECTOR_GOOGLE_CLIENT_ID, config.CONNECTOR_GOOGLE_CLIENT_SECRET);
  return {
    github: pair(config.CONNECTOR_GITHUB_CLIENT_ID, config.CONNECTOR_GITHUB_CLIENT_SECRET),
    sentry: pair(config.CONNECTOR_SENTRY_CLIENT_ID, config.CONNECTOR_SENTRY_CLIENT_SECRET),
    linear: pair(config.CONNECTOR_LINEAR_CLIENT_ID, config.CONNECTOR_LINEAR_CLIENT_SECRET),
    x: pair(config.CONNECTOR_X_CLIENT_ID, config.CONNECTOR_X_CLIENT_SECRET),
    threads: pair(config.CONNECTOR_THREADS_APP_ID, config.CONNECTOR_THREADS_APP_SECRET),
    tiktok: pair(config.CONNECTOR_TIKTOK_CLIENT_KEY, config.CONNECTOR_TIKTOK_CLIENT_SECRET),
    // Meta Ads signs in only through its Login for Business configuration.
    "meta-ads": config.CONNECTOR_META_ADS_CONFIG_ID
      ? (() => {
          const app = pair(config.CONNECTOR_META_ADS_APP_ID, config.CONNECTOR_META_ADS_APP_SECRET);
          return app && { ...app, configId: config.CONNECTOR_META_ADS_CONFIG_ID };
        })()
      : undefined,
    "google-workspace": google
      ? { ...google, bundles: parseGoogleBundles(config.CONNECTOR_GOOGLE_BUNDLES) }
      : undefined,
  };
}

/** `COMPOSIO_AUTH_CONFIGS` by toolkit (`{ googledrive: "ac_…" }`): this server's own auth configs for connectors. */
export function composioAuthConfigs(config: Pick<Config, "COMPOSIO_AUTH_CONFIGS">): Record<string, string> {
  return Object.fromEntries(
    (config.COMPOSIO_AUTH_CONFIGS ?? "")
      .split(",")
      .map((pair) => pair.split("=").map((part) => part.trim()))
      .filter((pair): pair is [string, string] => pair.length === 2 && Boolean(pair[0]) && Boolean(pair[1])),
  );
}

/** `MCP_CALLER_IDENTITY` by host: the secret each listed MCP server checks the caller's statement with. */
export function mcpCallerIdentity(config: Pick<Config, "MCP_CALLER_IDENTITY">): Map<string, string> {
  return new Map(
    (config.MCP_CALLER_IDENTITY ?? "")
      .split(",")
      .filter(Boolean)
      .map((pair): [string, string] => {
        // A secret may hold `=` (base64 padding): the host ends at the first one.
        const at = pair.indexOf("=");
        return [pair.slice(0, at), pair.slice(at + 1)];
      }),
  );
}

/** Our GitHub App (git and PRs; ADR 0033), or null when `GITHUB_APP_ID` + `GITHUB_APP_PRIVATE_KEY` aren't set. */
export function githubAppConfig(config: Config) {
  if (!config.GITHUB_APP_ID || !config.GITHUB_APP_PRIVATE_KEY) return null;
  return {
    appId: config.GITHUB_APP_ID,
    privateKey: config.GITHUB_APP_PRIVATE_KEY,
    slug: config.GITHUB_APP_SLUG,
    clientId: config.GITHUB_APP_CLIENT_ID,
    clientSecret: config.GITHUB_APP_CLIENT_SECRET,
    webhookSecret: config.GITHUB_APP_WEBHOOK_SECRET,
  };
}
