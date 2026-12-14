import type { MediaTopup } from "../media/types";

/** Doug Wallet's services (docs/adr/doug-0135-doug-wallet.md §8), in the ADR's order: the server's `WALLET_SERVICES`. */
export type WalletServiceId =
  | "media"
  | "fixed-ip"
  | "house-voice"
  | "gpt-live"
  | "jev"
  | "house-ai"
  | "navigator"
  | "speech"
  | "tts"
  | "web-search"
  | "web-scrape"
  | "places"
  | "gemini-live"
  | "phone-call";

/** One service on the wallet's page: whether it is offered here, its switch, who pays it, its month and its price. */
export interface WalletServiceView {
  id: WalletServiceId;
  /** This server (its house key) or its relay offers it. */
  served: boolean;
  /** The workspace hasn't switched it off. */
  on: boolean;
  /** The wallet, a key of the workspace's own, the server's operator (under the platform cap), or nobody. */
  paidBy: "wallet" | "own" | "platform" | "none";
  /** Credits the wallet paid for it this month (UTC). */
  monthCredits: number;
  /** How many calls those credits summed, in the service's own unit (generations, minutes, months). */
  monthCalls: number;
  /** What one `credits` buys, by `unit` (`minute`, `month`, `million_tokens`…), where it has a list price. */
  price: { unit: string; credits: number } | null;
}

/** `GET …/wallet` (docs/adr/doug-0135-doug-wallet.md §9). */
export interface WalletView {
  /** `direct`: this server reaches the wallet itself; `relay`: through TALOS's wallet relay. */
  mode: "direct" | "relay";
  /** The wallet answered now. */
  available: boolean;
  /** Its credits; null when it didn't answer. */
  balance: number | null;
  packs: { id: string; brl: number; credits: number; highlight?: boolean }[];
  /** The person may add credits (`manage_billing`) and there are packs. */
  canTopUp: boolean;
  /** The person may switch services (`configure`). */
  editable: boolean;
  /** 1,000 credits a dollar and 15% on top unless the wallet says otherwise (§3). */
  pricing: { creditsPerUsd: number; marginBps: number };
  /** What the wallet paid this month (UTC), and what of it went under ids the services don't list (`phone`). */
  month: { since: string; credits: number; other: { service: string; credits: number; calls: number }[] };
  services: WalletServiceView[];
}

/** `GET …/wallet/history` (`manage_billing`): the ledger, newest first, and the top-ups. */
export interface WalletHistory {
  balance: number;
  ledger: {
    id: number;
    kind: "topup" | "welcome" | "reserve" | "release" | "adjust" | "call" | "ai" | "usage";
    /** A `usage` row's service. */
    service: string | null;
    credits: number;
    balanceAfter: number;
    generationId: string | null;
    note: string | null;
    createdAt: string;
  }[];
  topups: MediaTopup[];
}

/** 404 `wallet.off` on a server without a wallet (`AuthConfig.wallet` null), 502 `wallet.unavailable`. */
export interface WalletApi {
  view(orgId: string): Promise<WalletView>;
  /** `configure`; 400 `wallet.unknown_service`. */
  setService(orgId: string, serviceId: WalletServiceId, on: boolean): Promise<WalletView>;
  history(orgId: string): Promise<WalletHistory>;
}
