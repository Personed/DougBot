import type { schema } from "@talos/db";
import type { Agent } from "../agents";
import type { ScheduleRule } from "../rrule";
import type { SkillDetail } from "../skills";

/**
 * Types for the Marketplace of Bots and Skills (docs/adr/doug-0114-marketplace-bots-skills.md).
 */

export const MARKETPLACE_CATEGORIES = [
  "marketing",
  "sales",
  "support",
  "engineering",
  "operations",
  "finance",
  "design",
  "hr",
  "legal",
  "data",
  "productivity",
] as const;

export type MarketplaceCategory = (typeof MARKETPLACE_CATEGORIES)[number];

export type MarketplaceKnowledgeItem = schema.MarketplaceKnowledgeItem;
export type MarketplaceBundledSkill = schema.MarketplaceBundledSkill;
export type MarketplaceBotPayload = schema.MarketplaceBotPayload;
export type MarketplaceSkillPayload = schema.MarketplaceSkillPayload;

export interface MarketplaceAppearance {
  color: string;
  eyes: string;
  accessory: string;
  shape?: string;
}

export interface MarketplaceBotReference {
  id: string;
  name: string;
  handle: string;
}

export type MarketplaceSyncStatus = "up_to_date" | "update_available" | "source_removed";

export interface MarketplaceOriginView {
  itemKey: string;
  listingId: string | null;
  source: "builtin" | "listing" | "feed";
  sourceName: string;
  authorName: string;
  visibility: "curated" | "org" | "public";
  installedVersion: number;
  latestVersion: number | null;
  status: MarketplaceSyncStatus;
  customizedParts: string[];
  pendingUpdateParts: string[];
  conflictingParts: string[];
  autoUpdate: boolean;
  installedAt: string;
  syncedAt: string;
  lastSync: {
    at: string;
    fromVersion: number;
    toVersion: number;
    updatedParts: string[];
    keptCustomParts: string[];
    addedSkills?: string[];
    preservedDisabledSkills?: string[];
  } | null;
}

export interface MarketplaceBotView {
  id: string;
  slug: string;
  name: string;
  handle: string;
  role: string;
  summary: string;
  description: string;
  category: string;
  tags: string[];
  appearance: MarketplaceAppearance | null;
  instructions: string;
  knowledge: MarketplaceKnowledgeItem[];
  skills: MarketplaceBundledSkill[];
  authorName: string;
  source: "builtin" | "listing" | "feed";
  visibility: "curated" | "org" | "public";
  version: number;
  installed: boolean;
  installedAgentId: string | null;
  installedVersion: number | null;
  updateAvailable: boolean;
  canPublishVersion: boolean;
  sourceAgentId?: string | null;
  /** This workspace's own listing's submission to the Marketplace feed (docs/adr/doug-0151-marketplace-feed.md). */
  feed?: MarketplaceFeedSubmissionView | null;
  /** This workspace's own listing's public link id, when it has one (doug-0114 addendum 2026-12-10). */
  shareId?: string | null;
  installCount: number;
  canDelete: boolean;
  createdAt: string | null;
}

export interface MarketplaceSkillView {
  id: string;
  slug: string;
  name: string;
  summary: string;
  description: string;
  body: string;
  category: string;
  tags: string[];
  authorName: string;
  source: "builtin" | "listing" | "feed";
  visibility: "curated" | "org" | "public";
  version: number;
  installed: boolean;
  installedSkillId: string | null;
  installedVersion: number | null;
  updateAvailable: boolean;
  canPublishVersion: boolean;
  sourceSkillId?: string | null;
  feed?: MarketplaceFeedSubmissionView | null;
  /** This workspace's own listing's public link id, when it has one (doug-0114 addendum 2026-12-10). */
  shareId?: string | null;
  assignedAgentIds: string[];
  installCount: number;
  usedByBots: MarketplaceBotReference[];
  canDelete: boolean;
  createdAt: string | null;
}

/** Where a listing's submission to the Marketplace feed stands, as its workspace sees it. */
export interface MarketplaceFeedSubmissionView {
  state: "pending" | "approved" | "rejected" | "superseded";
  /** The listing's version that was sent: older than the listing's own, a newer one is on its way. */
  version: number;
  note: string | null;
  sentAt: string;
}

export interface MarketplaceEditableAgent {
  id: string;
  name: string;
  handle: string;
  role: string;
  appearance: MarketplaceAppearance | null;
  photo: string | null;
  isRightHand: boolean;
  enabledSkillIds: string[];
  enabledSkillSlugs: string[];
}

export interface MarketplacePermissions {
  /** Whether this server reads the Marketplace feed, so a listing can be sent to every server. */
  canSendToFeed?: boolean;
  canImportBots: boolean;
  canInstallTeamSkills: boolean;
  canPublish: boolean;
}

/** A whole team for one project (doug-0114, addendum 2026-12-07), installed with `installMarketplaceOperation`. */
export interface MarketplaceOperationView {
  id: string;
  slug: string;
  name: string;
  summary: string;
  description: string;
  category: string;
  tags: string[];
  authorName: string;
  /** Connector presets the team works best with. */
  connectors: string[];
  members: {
    key: string;
    title: string;
    lead: boolean;
    role: string;
    summary: string;
    appearance: MarketplaceAppearance | null;
    skills: { slug: string; name: string }[];
    /** `rule`: the cron as a schedule rule, for the apps' sentence; null where no rule says it. */
    routines: { name: string; cron: string; rule: ScheduleRule | null }[];
  }[];
}

export interface MarketplaceCatalogView {
  categories: MarketplaceCategory[];
  operations: MarketplaceOperationView[];
  bots: MarketplaceBotView[];
  skills: MarketplaceSkillView[];
  editableAgents: MarketplaceEditableAgent[];
  permissions: MarketplacePermissions;
}

export interface ImportMarketplaceBotInput {
  name?: string;
  handle?: string;
  includeSkills?: boolean;
  includeKnowledge?: boolean;
  autoUpdate?: boolean;
  locale?: string | null;
  /** The listing's public link, when the person adds it from there (doug-0114 addendum 2026-12-10). */
  shareId?: string;
}

export interface ImportMarketplaceBotResult {
  agent: Agent;
  skills: SkillDetail[];
  knowledgeCount: number;
  renamedHandle: boolean;
  installId: string;
}

export interface ImportMarketplaceSkillInput {
  agentIds?: string[];
  personal?: boolean;
  defaultForNewAgents?: boolean;
  overwrite?: boolean;
  autoUpdate?: boolean;
  locale?: string | null;
  /** The listing's public link, when the person adds it from there (doug-0114 addendum 2026-12-10). */
  shareId?: string;
}

export interface ImportMarketplaceSkillResult {
  skill: SkillDetail;
  assignedAgentIds: string[];
  alreadyAssignedAgentIds: string[];
  created: boolean;
  installId: string;
}

export interface PublishMarketplaceBotInput {
  agentId: string;
  name?: string;
  summary?: string;
  description?: string;
  category?: string;
  tags?: string[];
  visibility?: "org" | "public";
  authorName?: string;
}

export interface PublishMarketplaceSkillInput {
  skillId: string;
  name?: string;
  summary?: string;
  description?: string;
  category?: string;
  tags?: string[];
  visibility?: "org" | "public";
  authorName?: string;
}

export interface MarketplaceListingSummary {
  id: string;
  itemId: string;
  kind: "bot" | "skill";
  slug: string;
  name: string;
  summary: string;
  description: string;
  category: string;
  tags: string[];
  visibility: "org" | "public";
  authorName: string;
  version: number;
  installCount: number;
  createdAt: string;
}

export interface PublishListingVersionInput {
  agentId?: string;
  skillId?: string;
  name?: string;
  summary?: string;
  description?: string;
  category?: string;
  tags?: string[];
  visibility?: "org" | "public";
  authorName?: string;
}

export interface MarketplaceAgentSyncResult {
  agentId: string;
  updated: boolean;
  fromVersion: number;
  toVersion: number;
  updatedParts: schema.MarketplaceBotPart[];
  keptCustomParts: schema.MarketplaceBotPart[];
  addedSkills: string[];
  preservedDisabledSkills: string[];
  origin: MarketplaceOriginView;
}

export interface MarketplaceSkillSyncResult {
  skillId: string;
  updated: boolean;
  fromVersion: number;
  toVersion: number;
  updatedParts: schema.MarketplaceSkillPart[];
  keptCustomParts: schema.MarketplaceSkillPart[];
  origin: MarketplaceOriginView;
}

export interface MarketplaceOrgSyncResult {
  agents: MarketplaceAgentSyncResult[];
  skills: MarketplaceSkillSyncResult[];
}

export interface MarketplaceBotPublishPreview {
  agentId: string;
  name: string;
  handle: string;
  role: string;
  instructions: string;
  knowledge: MarketplaceKnowledgeItem[];
  skills: MarketplaceBundledSkill[];
  skippedPrivateMemories: number;
  skippedSecretItems: number;
  skippedSkills: number;
}
