import { readFile, stat } from "node:fs/promises";
import { isSealedBundle } from "@dougbot/engine/doug-team/sealed-bundle";
import { dougTeamTextsSource } from "@dougbot/engine/doug-team/texts-load";
import { noteCraftUnlock } from "@dougbot/engine/wallet/relay";
import type { Context } from "hono";
import { requestLimitIp } from "../../http/client-ip";
import { relayError, requireOrg, type WalletRelayDeps, type WalletRelayEnv, walletRelayRouter } from "./kit";

/**
 * How often one installation may ask for the key: a boot asks once, a person's "try again" a few times; a crash loop
 * or a script is held for the rest of the hour.
 */
export const WALLET_RELAY_CRAFT_LIMIT = { limit: 12, windowMs: 3600_000 };
/**
 * Every installation together, per hour: far above what honest boots ask (a deploy wave of every installation at once
 * included), so a flood of fresh registrations can't turn the unlock into a key dispenser.
 */
export const WALLET_RELAY_CRAFT_TOTAL = { limit: 2000, windowMs: 3600_000 };

/**
 * How often one installation may fetch the sealed bundle: a server built from the repository asks once per boot until
 * its texts open; a loop is held for the rest of the hour.
 */
export const WALLET_RELAY_CRAFT_BUNDLE_LIMIT = { limit: 12, windowMs: 3600_000 };
/** Every installation together, per hour, as the unlock's own ceiling. */
export const WALLET_RELAY_CRAFT_BUNDLE_TOTAL = { limit: 2000, windowMs: 3600_000 };

/** How long an installation may keep the key in memory before it asks again (it never writes it down). */
export const WALLET_RELAY_CRAFT_TTL_MS = 86_400_000;

/**
 * The house craft's unlock (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md): the published image carries
 * the Doug team's texts sealed, and a registered installation that isn't cut off asks here, at boot, for the key that
 * opens them in its memory. Asked for one of its workspaces (`requireOrg`, as every paid route: a bare registration with
 * no workspace gets nothing, docs/adr/doug-0135-doug-wallet.md addendum 2026-12-05), held per installation and for
 * every installation together, and each unlock recorded on the installation's row (`noteCraftUnlock`: how many and
 * when, which the operator reads with its facts) and in the log with the asking address. The key is
 * `DOUG_CRAFT_RELAY_KEY`; without it, `craft_unavailable`. The key itself is never logged, never cached.
 */
export function walletRelayCraftRoutes(deps: WalletRelayDeps) {
  const app = walletRelayRouter();
  app.use("/craft/*", requireOrg);
  const sealed = sealedBundleReader(deps.config.DOUG_TEAM_TEXTS);

  /**
   * The sealed bundle itself (doug-0136 addendum 2026-12-06): a server built from the repository carries no texts, so
   * it fetches here the same sealed file this relay's image carries, then asks `craft/unlock` for the key like any
   * image. Only the sealed bytes ever leave: a relay whose texts are plain JSON, a folder or an address, or that has no
   * key to hand out (so nobody could open them), answers `craft_unavailable`.
   */
  app.get("/craft/bundle", async (c) => {
    const installation = c.get("installation").id;
    const bytes = deps.config.DOUG_CRAFT_RELAY_KEY ? await sealed() : null;
    if (!bytes) return relayError(c, 404, "craft_unavailable", "This relay doesn't serve the house craft");
    const taken = await deps.rateLimiter.consume(
      `wallet-relay:craft-bundle:${installation}`,
      WALLET_RELAY_CRAFT_BUNDLE_LIMIT,
    );
    if (!taken.allowed) return limited(c, taken.resetAt);
    const total = await deps.rateLimiter.consume("wallet-relay:craft-bundle", WALLET_RELAY_CRAFT_BUNDLE_TOTAL);
    if (!total.allowed) {
      deps.log?.warn("wallet relay: the house craft bundle's hourly ceiling was reached", {
        installationId: installation,
      });
      return limited(c, total.resetAt);
    }
    deps.log?.info("wallet relay: house craft bundle sent", {
      installationId: installation,
      bytes: bytes.byteLength,
      ip: requestLimitIp(c.req.raw.headers, deps.trustedProxies),
    });
    c.header("cache-control", "no-store");
    return c.body(new Uint8Array(bytes), 200, { "content-type": "application/octet-stream" });
  });

  app.post("/craft/unlock", async (c) => {
    const installation = c.get("installation").id;
    const key = deps.config.DOUG_CRAFT_RELAY_KEY;
    if (!key) return relayError(c, 404, "craft_unavailable", "This relay doesn't unlock the house craft");
    const taken = await deps.rateLimiter.consume(`wallet-relay:craft:${installation}`, WALLET_RELAY_CRAFT_LIMIT);
    if (!taken.allowed) return limited(c, taken.resetAt);
    const total = await deps.rateLimiter.consume("wallet-relay:craft", WALLET_RELAY_CRAFT_TOTAL);
    if (!total.allowed) {
      deps.log?.warn("wallet relay: the house craft's hourly ceiling was reached", { installationId: installation });
      return limited(c, total.resetAt);
    }
    await noteCraftUnlock(deps.db, installation);
    deps.log?.info("wallet relay: house craft unlocked", {
      installationId: installation,
      ip: requestLimitIp(c.req.raw.headers, deps.trustedProxies),
    });
    c.header("cache-control", "no-store");
    return c.json({ key, ttlMs: WALLET_RELAY_CRAFT_TTL_MS }, 200);
  });

  return app;
}

/**
 * The sealed file this relay's own texts come from (the image's `.enc`, or a `DOUG_TEAM_TEXTS` file that is sealed),
 * read again only when it changed on disk; null when there is none or it isn't sealed.
 */
function sealedBundleReader(configured: string | undefined) {
  let cached: { path: string; mtimeMs: number; size: number; bytes: Uint8Array | null } | null = null;
  return async (): Promise<Uint8Array | null> => {
    const path = dougTeamTextsSource(configured);
    if (!path || /^https:\/\//i.test(path)) return null;
    try {
      const info = await stat(path);
      if (!info.isFile()) return null;
      if (cached?.path === path && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.bytes;
      const read = new Uint8Array(await readFile(path));
      cached = { path, mtimeMs: info.mtimeMs, size: info.size, bytes: isSealedBundle(read) ? read : null };
      return cached.bytes;
    } catch {
      return null;
    }
  };
}

function limited(c: Context<WalletRelayEnv>, resetAt: Date) {
  c.header("retry-after", String(Math.max(1, Math.ceil((resetAt.getTime() - Date.now()) / 1000))));
  return relayError(c, 429, "rate_limited", "Too many requests. Try again later", { retryable: true });
}
