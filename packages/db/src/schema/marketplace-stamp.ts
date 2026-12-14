/**
 * Server-side 3-way hash stamping metadata for Marketplace-installed bots and skills
 * (docs/adr/doug-0114-marketplace-bots-skills.md).
 *
 * Adapted from OpenMausBot's `r` (released) / `w` (written locally) part-hash pattern
 * (`server/package-parts.ts`, Apache-2.0). Never exposed directly on wire responses.
 */

export interface MarketplacePartPair {
  /** Canonical SHA-256 of the part as published by the Marketplace item. */
  r: string;
  /** Canonical SHA-256 of the part as written locally into this workspace. */
  w: string;
}

export const MARKETPLACE_BOT_PARTS = ["name", "description", "instructions", "skills", "knowledge"] as const;
export type MarketplaceBotPart = (typeof MARKETPLACE_BOT_PARTS)[number];

export const MARKETPLACE_SKILL_PARTS = ["name", "description", "instructions"] as const;
export type MarketplaceSkillPart = (typeof MARKETPLACE_SKILL_PARTS)[number];

export interface MarketplaceBundledSkillStamp {
  skillId: string;
  description: MarketplacePartPair;
  instructions: MarketplacePartPair;
}

export interface AgentMarketplaceStamp {
  stampVersion: 1;
  itemKey: string;
  listingId: string | null;
  source: "builtin" | "listing" | "feed";
  sourceName: string;
  authorName: string;
  visibility: "curated" | "org" | "public";
  version: number;
  releaseHash: string;
  locale?: "pt" | "en";
  autoUpdate: boolean;
  installedByUserId: string | null;
  includeSkills: boolean;
  includeKnowledge: boolean;
  parts: Record<MarketplaceBotPart, MarketplacePartPair>;
  releasedSkillSlugs: string[];
  bundledSkills: Record<string, MarketplaceBundledSkillStamp>;
  knowledgeItemIds: string[];
  installedAt: string;
  syncedAt: string;
  lastSync?: {
    at: string;
    fromVersion: number;
    toVersion: number;
    updatedParts: MarketplaceBotPart[];
    keptCustomParts: MarketplaceBotPart[];
    addedSkills: string[];
    preservedDisabledSkills: string[];
  };
}

export interface SkillMarketplaceStamp {
  stampVersion: 1;
  itemKey: string;
  listingId: string | null;
  sourceKind: "skill" | "bot_bundle";
  bundledSlug?: string;
  source: "builtin" | "listing" | "feed";
  sourceName: string;
  authorName: string;
  visibility: "curated" | "org" | "public";
  version: number;
  releaseHash: string;
  locale?: "pt" | "en";
  autoUpdate: boolean;
  parts: Record<MarketplaceSkillPart, MarketplacePartPair>;
  installedAt: string;
  syncedAt: string;
  lastSync?: {
    at: string;
    fromVersion: number;
    toVersion: number;
    updatedParts: MarketplaceSkillPart[];
    keptCustomParts: MarketplaceSkillPart[];
  };
}

export type MarketplacePartHashes = Partial<Record<MarketplaceBotPart, MarketplacePartPair>>;
