import { and, type Database, eq, inArray, or, schema } from "@talos/db";
import { catalogForLocale } from "./catalog";
import { feedIdFromKey, feedItemKey } from "./feed-keys";
import {
  botReleaseHash,
  botReleaseValues,
  CURATED_ITEM_VERSION,
  currentTrackedKnowledgeValue,
  locallyEdited,
  partHash,
  publisherChanged,
  skillReleaseHash,
  skillReleaseValues,
  takesRelease,
} from "./parts";
import type { MarketplaceOriginView, MarketplaceSyncStatus } from "./types";

/**
 * Read-only Marketplace origin & diff resolver (docs/adr/doug-0114-marketplace-bots-skills.md).
 *
 * Kept decoupled from `../agents`, `../skills`, and `./service` so `agents.ts` / `skills.ts` / routes can enrich
 * views with zero circular imports. Never exposes internal `r`/`w` hashes on the wire.
 */

const { agentSkills, contextItems, marketplaceFeedRemote, marketplaceListings, skills } = schema;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type AgentRow = typeof schema.agents.$inferSelect;
type SkillRow = typeof schema.skills.$inferSelect;
type ListingRow = typeof schema.marketplaceListings.$inferSelect;
type ContextItemRow = typeof schema.contextItems.$inferSelect;
type FeedRow = typeof schema.marketplaceFeedRemote.$inferSelect;

export interface LatestBotRelease {
  itemKey: string;
  listingId: string | null;
  source: "builtin" | "listing" | "feed";
  sourceName: string;
  authorName: string;
  visibility: "curated" | "org" | "public";
  version: number;
  releaseHash: string;
  name: string;
  role: string;
  instructions: string;
  knowledge: schema.MarketplaceKnowledgeItem[];
  skills: schema.MarketplaceBundledSkill[];
}

export interface LatestSkillRelease {
  itemKey: string;
  listingId: string | null;
  source: "builtin" | "listing" | "feed";
  sourceName: string;
  authorName: string;
  visibility: "curated" | "org" | "public";
  version: number;
  releaseHash: string;
  slug: string;
  description: string;
  body: string;
  metadata?: Record<string, unknown>;
}

function parseListingIdFromKey(itemKey: string): string | null {
  if (!itemKey.startsWith("listing-")) return null;
  const raw = itemKey.slice("listing-".length);
  return UUID_RE.test(raw) ? raw : null;
}

function isBotPayload(
  payload: schema.MarketplaceBotPayload | schema.MarketplaceSkillPayload,
): payload is schema.MarketplaceBotPayload {
  return "handle" in payload && "instructions" in payload;
}

function isSkillPayload(
  payload: schema.MarketplaceBotPayload | schema.MarketplaceSkillPayload,
): payload is schema.MarketplaceSkillPayload {
  return "slug" in payload && "body" in payload && !("handle" in payload);
}

export function latestBotFromListing(listing: ListingRow): LatestBotRelease | null {
  if (listing.kind !== "bot" || !isBotPayload(listing.payload)) return null;
  const computedHash = botReleaseHash({
    name: listing.name,
    role: listing.payload.role,
    instructions: listing.payload.instructions,
    skills: listing.payload.skills,
    knowledge: listing.payload.knowledge,
  });
  return {
    itemKey: `listing-${listing.id}`,
    listingId: listing.id,
    source: "listing",
    sourceName: listing.name,
    authorName: listing.authorName,
    visibility: listing.visibility,
    version: listing.version,
    releaseHash: listing.releaseHash || computedHash,
    name: listing.name,
    role: listing.payload.role,
    instructions: listing.payload.instructions,
    knowledge: listing.payload.knowledge,
    skills: listing.payload.skills,
  };
}

export function latestSkillFromListing(listing: ListingRow, bundledSlug?: string): LatestSkillRelease | null {
  if (listing.kind === "skill" && isSkillPayload(listing.payload)) {
    const computedHash = skillReleaseHash({
      slug: listing.payload.slug,
      description: listing.payload.description,
      body: listing.payload.body,
    });
    return {
      itemKey: `listing-${listing.id}`,
      listingId: listing.id,
      source: "listing",
      sourceName: listing.name,
      authorName: listing.authorName,
      visibility: listing.visibility,
      version: listing.version,
      releaseHash: listing.releaseHash || computedHash,
      slug: listing.payload.slug,
      description: listing.payload.description,
      body: listing.payload.body,
      metadata: listing.payload.metadata,
    };
  }
  if (listing.kind === "bot" && isBotPayload(listing.payload) && bundledSlug) {
    const bundled = listing.payload.skills.find((s) => s.slug === bundledSlug);
    if (!bundled) return null;
    return {
      itemKey: `listing-${listing.id}`,
      listingId: listing.id,
      source: "listing",
      sourceName: listing.name,
      authorName: listing.authorName,
      visibility: listing.visibility,
      version: listing.version,
      releaseHash: skillReleaseHash(bundled),
      slug: bundled.slug,
      description: bundled.description,
      body: bundled.body,
      metadata: bundled.metadata,
    };
  }
  return null;
}

/** A feed item's release as this server last read it (docs/adr/doug-0151-marketplace-feed.md). */
export function latestBotFromFeed(row: FeedRow): LatestBotRelease | null {
  if (row.kind !== "bot" || !isBotPayload(row.payload)) return null;
  return {
    itemKey: feedItemKey(row.id),
    listingId: null,
    source: "feed",
    sourceName: row.name,
    authorName: row.authorName,
    visibility: "public",
    version: row.version,
    releaseHash: row.releaseHash,
    name: row.name,
    role: row.payload.role,
    instructions: row.payload.instructions,
    knowledge: row.payload.knowledge,
    skills: row.payload.skills,
  };
}

export function latestSkillFromFeed(row: FeedRow, bundledSlug?: string): LatestSkillRelease | null {
  const base = {
    itemKey: feedItemKey(row.id),
    listingId: null,
    source: "feed" as const,
    sourceName: row.name,
    authorName: row.authorName,
    visibility: "public" as const,
    version: row.version,
  };
  if (row.kind === "skill" && isSkillPayload(row.payload)) {
    return {
      ...base,
      releaseHash: row.releaseHash,
      slug: row.payload.slug,
      description: row.payload.description,
      body: row.payload.body,
      metadata: row.payload.metadata,
    };
  }
  if (row.kind === "bot" && isBotPayload(row.payload) && bundledSlug) {
    const bundled = row.payload.skills.find((s) => s.slug === bundledSlug);
    if (!bundled) return null;
    return {
      ...base,
      releaseHash: skillReleaseHash(bundled),
      slug: bundled.slug,
      description: bundled.description,
      body: bundled.body,
      metadata: bundled.metadata,
    };
  }
  return null;
}

async function feedRows(db: Database, itemKeys: readonly string[]): Promise<Map<string, FeedRow>> {
  const ids = [...new Set(itemKeys.map(feedIdFromKey).filter((id): id is string => Boolean(id)))];
  if (ids.length === 0) return new Map();
  const rows = await db.select().from(marketplaceFeedRemote).where(inArray(marketplaceFeedRemote.id, ids));
  return new Map(rows.map((r) => [feedItemKey(r.id), r]));
}

function latestBuiltinBot(itemKey: string, locale?: "pt" | "en"): LatestBotRelease | null {
  const catalog = catalogForLocale(locale ?? "pt");
  const bot = catalog.bots.find((b) => b.id === itemKey);
  if (!bot) return null;
  return {
    itemKey: bot.id,
    listingId: null,
    source: "builtin",
    sourceName: bot.name,
    authorName: bot.authorName,
    visibility: "curated",
    version: CURATED_ITEM_VERSION,
    releaseHash: botReleaseHash(bot),
    name: bot.name,
    role: bot.role,
    instructions: bot.instructions,
    knowledge: bot.knowledge,
    skills: bot.skills,
  };
}

function latestBuiltinSkill(itemKey: string, locale?: "pt" | "en", bundledSlug?: string): LatestSkillRelease | null {
  const catalog = catalogForLocale(locale ?? "pt");
  if (itemKey.startsWith("builtin-bot-") && bundledSlug) {
    const bot = catalog.bots.find((b) => b.id === itemKey);
    const bundled = bot?.skills.find((s) => s.slug === bundledSlug);
    if (!bot || !bundled) return null;
    return {
      itemKey: bot.id,
      listingId: null,
      source: "builtin",
      sourceName: bot.name,
      authorName: bot.authorName,
      visibility: "curated",
      version: CURATED_ITEM_VERSION,
      releaseHash: skillReleaseHash(bundled),
      slug: bundled.slug,
      description: bundled.description,
      body: bundled.body,
      metadata: bundled.metadata,
    };
  }
  const skill = catalog.skills.find((s) => s.id === itemKey);
  if (!skill) return null;
  return {
    itemKey: skill.id,
    listingId: null,
    source: "builtin",
    sourceName: skill.name,
    authorName: skill.authorName,
    visibility: "curated",
    version: CURATED_ITEM_VERSION,
    releaseHash: skillReleaseHash(skill),
    slug: skill.slug,
    description: skill.description,
    body: skill.body,
  };
}

export async function resolveLatestBotForStamp(
  db: Database,
  orgId: string,
  stamp: schema.AgentMarketplaceStamp,
): Promise<LatestBotRelease | null> {
  if (stamp.source === "builtin") return latestBuiltinBot(stamp.itemKey, stamp.locale);
  if (stamp.source === "feed") {
    const row = (await feedRows(db, [stamp.itemKey])).get(stamp.itemKey);
    return row ? latestBotFromFeed(row) : null;
  }
  const listingId = stamp.listingId ?? parseListingIdFromKey(stamp.itemKey);
  if (!listingId) return null;
  const [listing] = await db
    .select()
    .from(marketplaceListings)
    .where(
      and(
        eq(marketplaceListings.id, listingId),
        eq(marketplaceListings.kind, "bot"),
        or(eq(marketplaceListings.orgId, orgId), eq(marketplaceListings.visibility, "public")),
      ),
    );
  return listing ? latestBotFromListing(listing) : null;
}

export async function resolveLatestSkillForStamp(
  db: Database,
  orgId: string,
  stamp: schema.SkillMarketplaceStamp,
  fallbackSlug?: string,
): Promise<LatestSkillRelease | null> {
  const bundledSlug = stamp.sourceKind === "bot_bundle" ? (stamp.bundledSlug ?? fallbackSlug) : undefined;
  if (stamp.source === "builtin") return latestBuiltinSkill(stamp.itemKey, stamp.locale, bundledSlug);
  if (stamp.source === "feed") {
    const row = (await feedRows(db, [stamp.itemKey])).get(stamp.itemKey);
    return row ? latestSkillFromFeed(row, bundledSlug) : null;
  }
  const listingId = stamp.listingId ?? parseListingIdFromKey(stamp.itemKey);
  if (!listingId) return null;
  const [listing] = await db
    .select()
    .from(marketplaceListings)
    .where(
      and(
        eq(marketplaceListings.id, listingId),
        or(eq(marketplaceListings.orgId, orgId), eq(marketplaceListings.visibility, "public")),
      ),
    );
  return listing ? latestSkillFromListing(listing, bundledSlug) : null;
}

interface AttachedSkillSnapshot {
  skillId: string;
  slug: string;
  description: string;
  body: string;
  enabled: boolean;
  deletedAt: Date | null;
  marketplaceSource: schema.SkillMarketplaceStamp | null;
}

function evaluateBotOrigin(
  agent: AgentRow,
  stamp: schema.AgentMarketplaceStamp,
  latest: LatestBotRelease | null,
  knowledgeById: ReadonlyMap<string, ContextItemRow>,
  attachedSkills: readonly AttachedSkillSnapshot[],
): MarketplaceOriginView {
  const customizedParts: string[] = [];
  const pendingUpdateParts: string[] = [];
  const conflictingParts: string[] = [];

  const hasNewerRelease = Boolean(
    latest && (latest.version !== stamp.version || latest.releaseHash !== stamp.releaseHash),
  );
  const released = latest ? botReleaseValues(latest) : null;

  const currentScalars = {
    name: agent.name,
    description: agent.role,
    instructions: agent.instructions,
  } as const;
  for (const part of ["name", "description", "instructions"] as const) {
    const current = currentScalars[part];
    const pairStamp = stamp.parts[part];
    const edited = locallyEdited(pairStamp, current);
    if (edited) customizedParts.push(part);
    if (hasNewerRelease && released && publisherChanged(pairStamp, released[part])) {
      if (!edited) pendingUpdateParts.push(part);
      else if (partHash(current) !== partHash(released[part])) conflictingParts.push(part);
    }
  }

  // Knowledge 3-way check
  if (stamp.includeKnowledge === false) {
    if (partHash([]) !== stamp.parts.knowledge.r) customizedParts.push("knowledge");
    if (hasNewerRelease && released && publisherChanged(stamp.parts.knowledge, released.knowledge)) {
      conflictingParts.push("knowledge");
    }
  } else {
    const currentKnowledge = currentTrackedKnowledgeValue(stamp.knowledgeItemIds, knowledgeById);
    const knowledgeEdited = locallyEdited(stamp.parts.knowledge, currentKnowledge);
    if (knowledgeEdited) customizedParts.push("knowledge");
    if (hasNewerRelease && released && publisherChanged(stamp.parts.knowledge, released.knowledge)) {
      if (!knowledgeEdited) pendingUpdateParts.push("knowledge");
      else conflictingParts.push("knowledge");
    }
  }

  // Skills 3-way check
  const activeBySlug = new Map<string, AttachedSkillSnapshot>();
  const anyBySlug = new Map<string, AttachedSkillSnapshot>();
  for (const row of attachedSkills) {
    if (!anyBySlug.has(row.slug)) anyBySlug.set(row.slug, row);
    if (row.deletedAt === null) activeBySlug.set(row.slug, row);
  }

  let skillsCustomized = stamp.includeSkills === false && stamp.releasedSkillSlugs.length > 0;
  for (const [slug, bStamp] of Object.entries(stamp.bundledSkills)) {
    const attached = activeBySlug.get(slug);
    if (!attached?.enabled) {
      skillsCustomized = true;
      continue;
    }
    const ownStamp = attached.marketplaceSource?.itemKey === stamp.itemKey ? attached.marketplaceSource : null;
    const descStamp = ownStamp?.parts.description ?? bStamp.description;
    const bodyStamp = ownStamp?.parts.instructions ?? bStamp.instructions;
    if (locallyEdited(descStamp, attached.description) || locallyEdited(bodyStamp, attached.body)) {
      skillsCustomized = true;
    }
  }
  if (skillsCustomized) customizedParts.push("skills");

  if (hasNewerRelease && latest) {
    let skillsPending = false;
    let skillsConflicting = false;
    for (const bundled of latest.skills) {
      const existing = activeBySlug.get(bundled.slug);
      if (existing) {
        if (!existing.enabled) continue;
        if (existing.marketplaceSource?.itemKey !== stamp.itemKey) continue;
        const skillStamp = existing.marketplaceSource;
        const rel = skillReleaseValues(bundled);
        if (
          takesRelease(skillStamp.parts.description, rel.description, existing.description) ||
          takesRelease(skillStamp.parts.instructions, rel.instructions, existing.body)
        ) {
          skillsPending = true;
        }
        const descConflict =
          publisherChanged(skillStamp.parts.description, rel.description) &&
          locallyEdited(skillStamp.parts.description, existing.description) &&
          partHash(existing.description) !== partHash(rel.description);
        const bodyConflict =
          publisherChanged(skillStamp.parts.instructions, rel.instructions) &&
          locallyEdited(skillStamp.parts.instructions, existing.body) &&
          partHash(existing.body) !== partHash(rel.instructions);
        if (descConflict || bodyConflict) skillsConflicting = true;
      } else if (!stamp.releasedSkillSlugs.includes(bundled.slug) && stamp.includeSkills !== false) {
        const disabledRow = anyBySlug.get(bundled.slug);
        if (!disabledRow || disabledRow.enabled) skillsPending = true;
      }
    }
    if (skillsPending) pendingUpdateParts.push("skills");
    if (skillsConflicting) conflictingParts.push("skills");
  }

  const status: MarketplaceSyncStatus = !latest
    ? "source_removed"
    : hasNewerRelease || pendingUpdateParts.length > 0
      ? "update_available"
      : "up_to_date";

  return {
    itemKey: stamp.itemKey,
    listingId: stamp.listingId,
    source: stamp.source,
    sourceName: latest?.sourceName ?? stamp.sourceName,
    authorName: latest?.authorName ?? stamp.authorName,
    visibility: latest?.visibility ?? stamp.visibility,
    installedVersion: stamp.version,
    latestVersion: latest?.version ?? null,
    status,
    customizedParts,
    pendingUpdateParts,
    conflictingParts,
    autoUpdate: stamp.autoUpdate,
    installedAt: stamp.installedAt,
    syncedAt: stamp.syncedAt,
    lastSync: stamp.lastSync
      ? {
          at: stamp.lastSync.at,
          fromVersion: stamp.lastSync.fromVersion,
          toVersion: stamp.lastSync.toVersion,
          updatedParts: [...stamp.lastSync.updatedParts],
          keptCustomParts: [...stamp.lastSync.keptCustomParts],
          ...(stamp.lastSync.addedSkills.length > 0 ? { addedSkills: [...stamp.lastSync.addedSkills] } : {}),
          ...(stamp.lastSync.preservedDisabledSkills.length > 0
            ? { preservedDisabledSkills: [...stamp.lastSync.preservedDisabledSkills] }
            : {}),
        }
      : null,
  };
}

function evaluateSkillOrigin(
  skill: SkillRow,
  stamp: schema.SkillMarketplaceStamp,
  latest: LatestSkillRelease | null,
): MarketplaceOriginView {
  const customizedParts: string[] = [];
  const pendingUpdateParts: string[] = [];
  const conflictingParts: string[] = [];

  const hasNewerRelease = Boolean(
    latest && (latest.version !== stamp.version || latest.releaseHash !== stamp.releaseHash),
  );
  const released = latest ? skillReleaseValues(latest) : null;
  const current = {
    name: skill.name,
    description: skill.description,
    instructions: skill.body,
  } as const;

  for (const part of ["name", "description", "instructions"] as const) {
    const val = current[part];
    const pairStamp = stamp.parts[part];
    const edited = locallyEdited(pairStamp, val);
    if (edited) customizedParts.push(part);
    if (hasNewerRelease && released && publisherChanged(pairStamp, released[part])) {
      if (!edited) pendingUpdateParts.push(part);
      else if (partHash(val) !== partHash(released[part])) conflictingParts.push(part);
    }
  }

  const status: MarketplaceSyncStatus = !latest
    ? "source_removed"
    : hasNewerRelease || pendingUpdateParts.length > 0
      ? "update_available"
      : "up_to_date";

  return {
    itemKey: stamp.itemKey,
    listingId: stamp.listingId,
    source: stamp.source,
    sourceName: latest?.sourceName ?? stamp.sourceName,
    authorName: latest?.authorName ?? stamp.authorName,
    visibility: latest?.visibility ?? stamp.visibility,
    installedVersion: stamp.version,
    latestVersion: latest?.version ?? null,
    status,
    customizedParts,
    pendingUpdateParts,
    conflictingParts,
    autoUpdate: stamp.autoUpdate,
    installedAt: stamp.installedAt,
    syncedAt: stamp.syncedAt,
    lastSync: stamp.lastSync
      ? {
          at: stamp.lastSync.at,
          fromVersion: stamp.lastSync.fromVersion,
          toVersion: stamp.lastSync.toVersion,
          updatedParts: [...stamp.lastSync.updatedParts],
          keptCustomParts: [...stamp.lastSync.keptCustomParts],
        }
      : null,
  };
}

/**
 * Batch-resolves wire-safe `MarketplaceOriginView` status for a list of agents with at most 3 queries.
 * Returns an empty map immediately when no agent was installed from the Marketplace.
 */
export async function marketplaceOriginForAgents(
  db: Database,
  orgId: string,
  agentRows: readonly AgentRow[],
): Promise<Map<string, MarketplaceOriginView>> {
  const stamped = agentRows.filter((a): a is AgentRow & { marketplaceSource: schema.AgentMarketplaceStamp } =>
    Boolean(a.marketplaceSource),
  );
  if (stamped.length === 0) return new Map();

  const listingIds = [
    ...new Set(
      stamped
        .map((a) => a.marketplaceSource.listingId ?? parseListingIdFromKey(a.marketplaceSource.itemKey))
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const knowledgeIds = [...new Set(stamped.flatMap((a) => a.marketplaceSource.knowledgeItemIds))];
  const agentIds = stamped.map((a) => a.id);

  const [listingRows, knowledgeRows, skillRows, feedByKey] = await Promise.all([
    listingIds.length > 0
      ? db
          .select()
          .from(marketplaceListings)
          .where(
            and(
              inArray(marketplaceListings.id, listingIds),
              eq(marketplaceListings.kind, "bot"),
              or(eq(marketplaceListings.orgId, orgId), eq(marketplaceListings.visibility, "public")),
            ),
          )
      : Promise.resolve([]),
    knowledgeIds.length > 0
      ? db
          .select()
          .from(contextItems)
          .where(and(eq(contextItems.orgId, orgId), inArray(contextItems.id, knowledgeIds)))
      : Promise.resolve([]),
    db
      .select({
        agentId: agentSkills.agentId,
        enabled: agentSkills.enabled,
        skillId: skills.id,
        slug: skills.slug,
        description: skills.description,
        body: skills.body,
        deletedAt: skills.deletedAt,
        marketplaceSource: skills.marketplaceSource,
      })
      .from(agentSkills)
      .innerJoin(skills, eq(skills.id, agentSkills.skillId))
      .where(and(eq(agentSkills.orgId, orgId), inArray(agentSkills.agentId, agentIds))),
    feedRows(
      db,
      stamped.filter((a) => a.marketplaceSource.source === "feed").map((a) => a.marketplaceSource.itemKey),
    ),
  ]);

  const listingsById = new Map(listingRows.map((l) => [l.id, l]));
  const knowledgeById = new Map(knowledgeRows.map((k) => [k.id, k]));
  const skillsByAgent = new Map<string, AttachedSkillSnapshot[]>();
  for (const row of skillRows) {
    const list = skillsByAgent.get(row.agentId) ?? [];
    list.push({
      skillId: row.skillId,
      slug: row.slug,
      description: row.description,
      body: row.body,
      enabled: row.enabled,
      deletedAt: row.deletedAt,
      marketplaceSource: row.marketplaceSource,
    });
    skillsByAgent.set(row.agentId, list);
  }

  const out = new Map<string, MarketplaceOriginView>();
  for (const agent of stamped) {
    const stamp = agent.marketplaceSource;
    let latest: LatestBotRelease | null = null;
    if (stamp.source === "builtin") {
      latest = latestBuiltinBot(stamp.itemKey, stamp.locale);
    } else if (stamp.source === "feed") {
      const row = feedByKey.get(stamp.itemKey);
      latest = row ? latestBotFromFeed(row) : null;
    } else {
      const id = stamp.listingId ?? parseListingIdFromKey(stamp.itemKey);
      const listing = id ? listingsById.get(id) : undefined;
      latest = listing ? latestBotFromListing(listing) : null;
    }
    out.set(agent.id, evaluateBotOrigin(agent, stamp, latest, knowledgeById, skillsByAgent.get(agent.id) ?? []));
  }
  return out;
}

/**
 * Batch-resolves wire-safe `MarketplaceOriginView` status for a list of skills with at most 1 query.
 * Returns an empty map immediately when no skill was installed from the Marketplace.
 */
export async function marketplaceOriginForSkills(
  db: Database,
  orgId: string,
  skillRows: readonly SkillRow[],
): Promise<Map<string, MarketplaceOriginView>> {
  const stamped = skillRows.filter((s): s is SkillRow & { marketplaceSource: schema.SkillMarketplaceStamp } =>
    Boolean(s.marketplaceSource),
  );
  if (stamped.length === 0) return new Map();

  const listingIds = [
    ...new Set(
      stamped
        .map((s) => s.marketplaceSource.listingId ?? parseListingIdFromKey(s.marketplaceSource.itemKey))
        .filter((id): id is string => Boolean(id)),
    ),
  ];

  const listingRows =
    listingIds.length > 0
      ? await db
          .select()
          .from(marketplaceListings)
          .where(
            and(
              inArray(marketplaceListings.id, listingIds),
              or(eq(marketplaceListings.orgId, orgId), eq(marketplaceListings.visibility, "public")),
            ),
          )
      : [];
  const listingsById = new Map(listingRows.map((l) => [l.id, l]));
  const feedByKey = await feedRows(
    db,
    stamped.filter((s) => s.marketplaceSource.source === "feed").map((s) => s.marketplaceSource.itemKey),
  );

  const out = new Map<string, MarketplaceOriginView>();
  for (const skill of stamped) {
    const stamp = skill.marketplaceSource;
    const bundledSlug = stamp.sourceKind === "bot_bundle" ? (stamp.bundledSlug ?? skill.slug) : undefined;
    let latest: LatestSkillRelease | null = null;
    if (stamp.source === "builtin") {
      latest = latestBuiltinSkill(stamp.itemKey, stamp.locale, bundledSlug);
    } else if (stamp.source === "feed") {
      const row = feedByKey.get(stamp.itemKey);
      latest = row ? latestSkillFromFeed(row, bundledSlug) : null;
    } else {
      const id = stamp.listingId ?? parseListingIdFromKey(stamp.itemKey);
      const listing = id ? listingsById.get(id) : undefined;
      latest = listing ? latestSkillFromListing(listing, bundledSlug) : null;
    }
    out.set(skill.id, evaluateSkillOrigin(skill, stamp, latest));
  }
  return out;
}

export async function marketplaceOriginForSkill(
  db: Database,
  orgId: string,
  skill: SkillRow,
): Promise<MarketplaceOriginView | null> {
  if (!skill.marketplaceSource) return null;
  const map = await marketplaceOriginForSkills(db, orgId, [skill]);
  return map.get(skill.id) ?? null;
}

export async function marketplaceOriginForAgent(
  db: Database,
  orgId: string,
  agent: AgentRow,
): Promise<MarketplaceOriginView | null> {
  if (!agent.marketplaceSource) return null;
  const map = await marketplaceOriginForAgents(db, orgId, [agent]);
  return map.get(agent.id) ?? null;
}

export { evaluateBotOrigin, evaluateSkillOrigin };
