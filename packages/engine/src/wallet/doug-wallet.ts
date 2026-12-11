import type { WalletRelayClient, ZimMedia } from "@talos/adapters";
import { type Executor, eq, schema } from "@talos/db";
import { creditsAt, WALLET_DEFAULT_PRICING, type WalletCharges } from "./charges";
import type { WalletServiceId } from "./services";

/**
 * Whether a house service may answer for a workspace now (docs/adr/doug-0135-doug-wallet.md §7): `ready`, `off` (the
 * workspace switched it off), `empty` (no credits), `unserved` (this server or its relay doesn't offer it) or
 * `unavailable` (the wallet didn't answer).
 */
export type WalletReady = "ready" | "off" | "empty" | "unserved" | "unavailable";

export interface WalletPricing {
  creditsPerUsd: number;
  marginBps: number;
}

/**
 * What the engine sees of Doug Wallet: the one question every feature asks before using a house service (`ready`),
 * then, on a `direct` server, it calls the provider with the house key and charges (`charges.charge`); on a `relay`
 * server it calls the relay (`relay.request`).
 */
export interface DougWallet {
  readonly mode: "direct" | "relay";
  readonly media: ZimMedia;
  /** Relay servers only. */
  readonly relay: WalletRelayClient | null;
  /** Direct servers only. */
  readonly charges: WalletCharges | null;
  /** Whether this server (its house key) or its relay offers the service. */
  served(service: WalletServiceId): Promise<boolean>;
  /** The workspace's switch (`organization_settings.wallet_off`), cached briefly. */
  on(orgId: string, service: WalletServiceId): Promise<boolean>;
  ready(orgId: string, service: WalletServiceId): Promise<WalletReady>;
  pricing(): Promise<WalletPricing>;
  creditsFor(costNanoUsd: number): Promise<number>;
  /** The wallet's balance (cached 15 s); null when it didn't answer. */
  balance(orgId: string): Promise<number | null>;
  /** Forgets a workspace's switches and balance (it just changed them). */
  forget(orgId: string): void;
  /**
   * What the wallet can still spend, as a call just learned it (`ready`, a generation's answer): the low and empty
   * notices (addendum 2026-12-06). Never waits, never throws.
   */
  observe(orgId: string, spendable: number): void;
}

const SWITCH_TTL_MS = 10_000;
const BALANCE_TTL_MS = 15_000;
const PRICING_TTL_MS = 10 * 60_000;

export function createDougWallet(deps: {
  mode: "direct" | "relay";
  db: Executor;
  media: ZimMedia;
  relay?: WalletRelayClient | null;
  charges?: WalletCharges | null;
  /** Direct servers: one predicate per service id, whether its house key is set. */
  served: Partial<Record<WalletServiceId, () => boolean>>;
  /**
   * Told what the wallet can still spend each time a service asks (`ready`), from what was read anyway: the low and
   * empty notices (`createWalletAlerts`, addendum 2026-12-06). Never awaited.
   */
  observe?: (orgId: string, spendable: number) => void;
  now?: () => number;
}): DougWallet {
  const now = deps.now ?? Date.now;
  const relay = deps.mode === "relay" ? (deps.relay ?? null) : null;
  const charges = deps.mode === "direct" ? (deps.charges ?? null) : null;
  const switches = new Map<string, { off: Set<string>; at: number }>();
  const balances = new Map<string, { balance: number; at: number }>();
  let pricing: { value: WalletPricing; at: number } | null = null;

  function observe(orgId: string, spendable: number) {
    try {
      deps.observe?.(orgId, spendable);
    } catch {
      // The notices never stand in a service's way.
    }
  }

  async function offOf(orgId: string): Promise<Set<string>> {
    const seen = switches.get(orgId);
    if (seen && now() - seen.at < SWITCH_TTL_MS) return seen.off;
    const [row] = await deps.db
      .select({ off: schema.organizationSettings.walletOff })
      .from(schema.organizationSettings)
      .where(eq(schema.organizationSettings.orgId, orgId));
    const off = new Set(row?.off ?? []);
    switches.set(orgId, { off, at: now() });
    return off;
  }

  async function balance(orgId: string): Promise<number | null> {
    const seen = balances.get(orgId);
    if (seen && now() - seen.at < BALANCE_TTL_MS) return seen.balance;
    const asked = now();
    const read = await deps.media.balance(orgId).catch(() => null);
    if (!read) return null;
    balances.set(orgId, { balance: read.balance, at: now() });
    charges?.noteBalance(orgId, read.balance, { asked });
    return read.balance;
  }

  async function currentPricing(): Promise<WalletPricing> {
    if (pricing && now() - pricing.at < PRICING_TTL_MS) return pricing.value;
    const fromRelay = relay ? ((await relay.services())?.pricing ?? null) : null;
    const value =
      fromRelay ??
      (await deps.media
        .catalog()
        .then((c) => c.usage ?? null)
        .catch(() => null)) ??
      pricing?.value ??
      WALLET_DEFAULT_PRICING;
    pricing = { value, at: now() };
    return value;
  }

  const wallet: DougWallet = {
    mode: deps.mode,
    media: deps.media,
    relay,
    charges,
    async served(service) {
      if (deps.mode === "direct") return deps.served[service]?.() ?? false;
      // A relay that isn't there (or never answered) serves nothing, without waiting on it (§7).
      if (!relay?.available()) return false;
      const listed = await relay.services();
      return Boolean(listed?.services.some((s) => s.id === service));
    },
    async on(orgId, service) {
      return !(await offOf(orgId)).has(service);
    },
    async ready(orgId, service) {
      // Asked first, from memory: nothing waits on a relay that is away (§7).
      if (deps.mode === "relay" && !relay?.available()) return "unavailable";
      if (!(await wallet.served(service))) return "unserved";
      if (!(await wallet.on(orgId, service))) return "off";
      const left = await balance(orgId);
      if (left === null) return "unavailable";
      // A direct server takes what its unsent calls will cost off the balance (§6); null there can't pay either.
      const spendable = charges ? await charges.available(orgId) : left;
      if (spendable !== null) observe(orgId, spendable);
      if (charges ? spendable === null || spendable < 1 : left <= 0) return "empty";
      return "ready";
    },
    pricing: currentPricing,
    async creditsFor(costNanoUsd) {
      return creditsAt(costNanoUsd, await currentPricing());
    },
    balance,
    forget(orgId) {
      switches.delete(orgId);
      balances.delete(orgId);
    },
    observe,
  };
  return wallet;
}
