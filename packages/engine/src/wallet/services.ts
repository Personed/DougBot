/**
 * Doug Wallet's services (docs/adr/doug-0135-doug-wallet.md §8): every paid service that isn't an agent's brain, in
 * the ADR's order. A service is served on a `direct` server when its house key is set, and on a `relay` server when the
 * relay lists it (`GET services`).
 */
export const WALLET_SERVICES = [
  "media",
  "fixed-ip",
  "house-voice",
  "gpt-live",
  "jev",
  "house-ai",
  "navigator",
  "speech",
  "tts",
  "web-search",
  "web-scrape",
  "places",
  "gemini-live",
  "phone-call",
] as const;

export type WalletServiceId = (typeof WALLET_SERVICES)[number];

const IDS: ReadonlySet<string> = new Set(WALLET_SERVICES);

export const isWalletService = (id: unknown): id is WalletServiceId => typeof id === "string" && IDS.has(id);
