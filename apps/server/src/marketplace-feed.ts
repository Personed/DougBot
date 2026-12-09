import type { Config } from "@dougbot/config";
import { DOUGBOT_FEED_PUBLIC_KEY } from "@dougbot/engine/marketplace/feed";
import type { MarketplaceFeedSource } from "@dougbot/engine/marketplace/feed-client";

/**
 * Where this server's Marketplace feed comes from (docs/adr/doug-0151-marketplace-feed.md): its own database where it
 * serves the feed (`MARKETPLACE_FEED_SERVE`), `MARKETPLACE_FEED_URL` checked with its public key everywhere else, none
 * when that is `off` or names this server itself.
 */
export function marketplaceFeedSourceOf(
  config: Pick<
    Config,
    | "MARKETPLACE_FEED_URL"
    | "MARKETPLACE_FEED_PUBLIC_KEY"
    | "MARKETPLACE_FEED_SERVE"
    | "MARKETPLACE_FEED_REVIEW"
    | "MARKETPLACE_FEED_SIGNING_KEY"
    | "PUBLIC_URL"
  >,
  fetchImpl?: typeof fetch,
): MarketplaceFeedSource | null {
  if (config.MARKETPLACE_FEED_SERVE === "on") return { kind: "local", review: config.MARKETPLACE_FEED_REVIEW };
  if (config.MARKETPLACE_FEED_URL === "off") return null;
  if (new URL(config.MARKETPLACE_FEED_URL).host === new URL(config.PUBLIC_URL).host) return null;
  return {
    kind: "remote",
    url: config.MARKETPLACE_FEED_URL,
    publicKey: config.MARKETPLACE_FEED_PUBLIC_KEY ?? DOUGBOT_FEED_PUBLIC_KEY,
    publicUrl: config.PUBLIC_URL,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  };
}
