export const MARKETPLACE_TABS = ["all", "operations", "bots", "skills"] as const;
export type MarketplaceTab = (typeof MARKETPLACE_TABS)[number];
export const isMarketplaceTab = (v: unknown): v is MarketplaceTab => MARKETPLACE_TABS.includes(v as MarketplaceTab);
