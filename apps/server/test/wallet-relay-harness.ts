import {
  createFakeZimMedia,
  createMemoryRateLimiter,
  createWalletRelayClient,
  createZimMediaOver,
  type FakeZimMedia,
  type RateLimiter,
  type WalletRelayClient,
  type ZimMedia,
} from "@talos/adapters";
import { type Config, testConfig } from "@talos/config";
import type { Database } from "@talos/db";
import { createTestDatabase } from "@talos/db/testing";
import {
  createDougWallet,
  createLocalKeyWrapper,
  createWalletCharges,
  type DougWallet,
  WALLET_SERVICES,
  type WalletCharges,
  type WalletServiceId,
  walletRelayCredentials,
} from "@talos/engine";
import type { Hono } from "hono";
import { createLogger } from "../src/logger";
import { walletRelayRoutes } from "../src/routes/wallet-relay";
import type { WalletRelayEnv, WalletRelayServiceDeps } from "../src/routes/wallet-relay/kit";

/** Where the installation thinks the relay is, and its own address. */
export const RELAY_URL = "https://relay.example/api/wallet-relay/v1";
export const INSTALLATION_URL = "https://self.example";

export interface WalletRelayPair {
  /** TALOS's side: the relay's routes on their own, its database, the wallet service in memory and its charges. */
  relay: {
    app: Hono<WalletRelayEnv>;
    db: Database;
    media: FakeZimMedia;
    charges: WalletCharges;
    wallet: DougWallet;
    config: Config;
    rateLimiter: RateLimiter;
    close(): Promise<void>;
  };
  /** A self-hosted installation reaching it: the client (its fetch is the relay app's), the wallet through it. */
  installation: {
    client: WalletRelayClient;
    media: ZimMedia;
    db: Database;
    close(): Promise<void>;
  };
  /** Closes both databases. */
  close(): Promise<void>;
}

/**
 * TALOS's wallet relay and an installation that reaches it, in one process (docs/adr/doug-0135-doug-wallet.md), so a
 * service's own tests run its installation client against its relay route: `relay.app` is `walletRelayRoutes` with the
 * fake wallet service behind it, and `installation.client` is a `WalletRelayClient` whose fetch is that app. Each side
 * has its own database (close both, `close()`, in `afterEach`).
 */
export async function createWalletRelayPair(
  options: {
    /** Env for the relay's config (house keys a service reads). */
    env?: Record<string, string>;
    /** What the relay serves (its house keys): default media and the fixed IP. */
    served?: Partial<Record<WalletServiceId, () => boolean>>;
    /** Credits each wallet starts with (default 0). */
    credits?: number;
    /** The relay's outbound calls to providers. */
    fetch?: typeof fetch;
    /** What the service routers under test need (their house key, their client). */
    services?: WalletRelayServiceDeps;
  } = {},
): Promise<WalletRelayPair> {
  const relayDb = await createTestDatabase();
  const installationDb = await createTestDatabase().catch(async (error) => {
    await relayDb.close();
    throw error;
  });
  const media = createFakeZimMedia({ credits: options.credits ?? 0 });
  const config = testConfig({
    PUBLIC_URL: "https://relay.example",
    ZIM_MEDIA_URL: "https://wallet.test",
    ZIM_MEDIA_SECRET: "s".repeat(32),
    WALLET_RELAY_SERVE: "on",
    ...options.env,
  });
  const charges = createWalletCharges({ db: relayDb.db, media });
  const served: Partial<Record<WalletServiceId, () => boolean>> = {
    ...Object.fromEntries(WALLET_SERVICES.map((id) => [id, () => false])),
    media: () => true,
    "fixed-ip": () => true,
    ...options.served,
  };
  const wallet = createDougWallet({ mode: "direct", db: relayDb.db, media, charges, served });
  const rateLimiter = createMemoryRateLimiter();
  const app = walletRelayRoutes({
    db: relayDb.db,
    config,
    charges,
    media,
    wallet,
    rateLimiter,
    log: createLogger("error"),
    transport: media.transport(),
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.services ? { services: options.services } : {}),
  });
  const base = new URL(RELAY_URL).pathname;
  const relayFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const path = url.pathname.startsWith(base) ? url.pathname.slice(base.length) || "/" : url.pathname;
    return app.request(`${path}${url.search}`, init);
  }) as typeof fetch;
  const keyWrapper = createLocalKeyWrapper("wallet-relay-test-".padEnd(48, "x"));
  const client = createWalletRelayClient({
    url: RELAY_URL,
    credentials: walletRelayCredentials(installationDb.db, () => [keyWrapper], RELAY_URL),
    publicUrl: INSTALLATION_URL,
    version: "test",
    fetch: relayFetch,
  });
  // A relay that never answered isn't there (§7): the installation has asked once, as it does behind the scenes at
  // boot, without keeping the answer (a test may change what the relay serves after this).
  await (await client.request("services")).body?.cancel();
  const installationMedia = createZimMediaOver(client.transport(), { mode: "relay", available: client.available });
  return {
    relay: { app, db: relayDb.db, media, charges, wallet, config, rateLimiter, close: relayDb.close },
    installation: { client, media: installationMedia, db: installationDb.db, close: installationDb.close },
    async close() {
      await Promise.allSettled([relayDb.close(), installationDb.close()]);
    },
  };
}
