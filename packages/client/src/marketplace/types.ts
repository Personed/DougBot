import type { ApiRule } from "../api/types";

/**
 * Client types for the Marketplace of Bots and Skills (docs/adr/doug-0114-marketplace-bots-skills.md).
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

export interface MarketplaceAppearance {
  color: string;
  eyes: string;
  accessory: string;
  shape?: string;
}

export interface MarketplaceKnowledgeItem {
  kind: "rule" | "lesson" | "fact" | "preference" | "note";
  title: string;
  content: string;
  pinned?: boolean;
}

export interface MarketplaceBundledSkill {
  slug: string;
  name: string;
  description: string;
  body: string;
  metadata?: Record<string, unknown>;
}

export interface MarketplaceBotReference {
  id: string;
  name: string;
  handle: string;
}

export type MarketplaceSyncStatus = "up_to_date" | "update_available" | "source_removed";

export type MarketplaceBotPart = "name" | "description" | "instructions" | "skills" | "knowledge";
export type MarketplaceSkillPart = "name" | "description" | "instructions";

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
  syncedAt: string | null;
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
  feed?: MarketplaceFeedSubmission | null;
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
  feed?: MarketplaceFeedSubmission | null;
  assignedAgentIds: string[];
  installCount: number;
  usedByBots: MarketplaceBotReference[];
  canDelete: boolean;
  createdAt: string | null;
}

/** Where a listing stands on its way to every TALOS server, through the feed's review. */
export interface MarketplaceFeedSubmission {
  state: "pending" | "approved" | "rejected" | "superseded";
  /** The listing's version that was sent. */
  version: number;
  /** What the reviewer said, when they did. */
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
  /** This server reads the Marketplace feed: a listing can go to every server. */
  canSendToFeed?: boolean;
  canImportBots: boolean;
  canInstallTeamSkills: boolean;
  canPublish: boolean;
}

/** A whole team for one project, installed in one click (doug-0114, addendum 2026-12-07). */
export interface MarketplaceOperationView {
  id: string;
  slug: string;
  name: string;
  summary: string;
  description: string;
  category: string;
  tags: string[];
  authorName: string;
  /** Connector presets the team works best with, in order. */
  connectors: string[];
  members: MarketplaceOperationMember[];
}

export interface MarketplaceOperationMember {
  key: string;
  title: string;
  lead: boolean;
  role: string;
  summary: string;
  appearance: MarketplaceAppearance | null;
  skills: { slug: string; name: string }[];
  /** `rule`: the cron as a rule, said by `ruleSentence`; null where none says it. */
  routines: { name: string; cron: string; rule: ApiRule | null }[];
}

export interface InstallMarketplaceOperationInput {
  project: string;
  startNow?: boolean;
  locale?: string;
}

export interface InstallMarketplaceOperationResult {
  project: string;
  agents: { id: string; name: string; handle: string; key: string; lead: boolean }[];
  routineIds: string[];
  /** Left paused though asked to start: the workspace's routine cap. */
  pausedRoutines: number;
  folderId: string | null;
  connectors: string[];
}

export interface MarketplaceCatalogView {
  categories: MarketplaceCategory[];
  /** Absent from an older server. */
  operations?: MarketplaceOperationView[];
  bots: MarketplaceBotView[];
  skills: MarketplaceSkillView[];
  editableAgents: MarketplaceEditableAgent[];
  permissions: MarketplacePermissions;
}

export interface MarketplaceCatalogQuery {
  kind?: "all" | "bot" | "skill";
  category?: string;
  q?: string;
  locale?: string;
}

export interface ImportMarketplaceBotInput {
  name?: string;
  handle?: string;
  includeSkills?: boolean;
  includeKnowledge?: boolean;
  autoUpdate?: boolean;
  locale?: string;
}

export interface MarketplaceImportedAgent {
  id: string;
  name: string;
  handle: string;
  role: string;
  instructions: string;
  model: string;
  ownerUserId: string | null;
  appearance: MarketplaceAppearance | null;
  photo: string | null;
  createdAt: string;
}

export interface MarketplaceImportedSkill {
  id: string;
  name: string;
  description: string;
  body: string;
  version: number;
  ownerUserId: string | null;
  defaultForNewAgents: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ImportMarketplaceBotResult {
  agent: MarketplaceImportedAgent;
  skills: MarketplaceImportedSkill[];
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
  locale?: string;
}

export interface ImportMarketplaceSkillResult {
  skill: MarketplaceImportedSkill;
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
  category?: MarketplaceCategory;
  tags?: string[];
  visibility?: "org" | "public";
  authorName?: string;
}

export interface PublishMarketplaceSkillInput {
  skillId: string;
  name?: string;
  summary?: string;
  description?: string;
  category?: MarketplaceCategory;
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

export interface PublishMarketplaceVersionInput {
  agentId?: string;
  skillId?: string;
  name?: string;
  summary?: string;
  description?: string;
  category?: MarketplaceCategory;
  tags?: string[];
  visibility?: "org" | "public";
  authorName?: string;
}

export interface MarketplaceAgentSyncResult {
  agentId: string;
  updated: boolean;
  fromVersion: number;
  toVersion: number;
  updatedParts: MarketplaceBotPart[];
  keptCustomParts: MarketplaceBotPart[];
  addedSkills: string[];
  preservedDisabledSkills: string[];
  origin: MarketplaceOriginView;
}

export interface MarketplaceSkillSyncResult {
  skillId: string;
  updated: boolean;
  fromVersion: number;
  toVersion: number;
  updatedParts: MarketplaceSkillPart[];
  keptCustomParts: MarketplaceSkillPart[];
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
