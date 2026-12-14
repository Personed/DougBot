import type { BlobStoreResolver, PubSub } from "@talos/adapters";
import { and, asc, count, type Database, desc, eq, inArray, isNull, or, schema, sql } from "@talos/db";
import { isIdHandle } from "@talos/ui/names";
import { createAgent, freeHandle, HANDLE_PATTERN, NEW_AGENT_DEFAULTS, takenHandles } from "../agents";
import { editsAgent, isPlaybook, seesAgentDetails } from "../audience";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { caches } from "../cache";
import { type ContextItem, insertContextItem, looksLikeSecret } from "../context/items";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { publishAgentsChanged } from "../events";
import { can, requirePermission } from "../organizations";
import { personLocale } from "../requester";
import { isRightHand } from "../right-hand";
import { cronToRule } from "../rrule";
import { SKILL_NAME, type SkillDeps, type SkillDetail, saveSkill, skillDetail, skillsOf } from "../skills";
import { type CatalogLocale, catalogForLocale } from "./catalog";
import { feedIdFromKey, feedItemKey } from "./feed-keys";
import { reachableListing } from "./listing-reach";
import { marketplaceOriginForAgents, marketplaceOriginForSkills } from "./origin";
import {
  botReleaseHash,
  botReleaseValues,
  CURATED_ITEM_VERSION,
  normalizeBundledSkills,
  normalizeWrittenKnowledge,
  pair,
  skillReleaseHash,
} from "./parts";
import {
  type ImportMarketplaceBotInput,
  type ImportMarketplaceBotResult,
  type ImportMarketplaceSkillInput,
  type ImportMarketplaceSkillResult,
  MARKETPLACE_CATEGORIES,
  type MarketplaceAppearance,
  type MarketplaceBotPayload,
  type MarketplaceBotPublishPreview,
  type MarketplaceBotReference,
  type MarketplaceBotView,
  type MarketplaceBundledSkill,
  type MarketplaceCatalogView,
  type MarketplaceCategory,
  type MarketplaceEditableAgent,
  type MarketplaceFeedSubmissionView,
  type MarketplaceKnowledgeItem,
  type MarketplaceListingSummary,
  type MarketplaceOperationView,
  type MarketplaceSkillPayload,
  type MarketplaceSkillView,
  type PublishMarketplaceBotInput,
  type PublishMarketplaceSkillInput,
} from "./types";

/**
 * Marketplace service (docs/adr/doug-0114-marketplace-bots-skills.md): lists curated and published bots and skills,
 * performs one-click bot imports with knowledge and bundled skills, performs targeted skill sends to chosen editable
 * agents, and publishes workspace bots or team skills with doug-0063 and secret guardrails.
 */

const {
  agents,
  agentSkills,
  contextItems,
  marketplaceFeedRemote,
  marketplaceInstalls,
  marketplaceListings,
  organizations,
  skills,
  users,
} = schema;

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const ALLOWED_KNOWLEDGE_KINDS = new Set<MarketplaceKnowledgeItem["kind"]>([
  "rule",
  "lesson",
  "fact",
  "preference",
  "note",
]);
const CATEGORY_SET = new Set<string>(MARKETPLACE_CATEGORIES);

export interface MarketplaceDeps {
  db: Database;
  blobs: BlobStoreResolver;
  pubsub?: PubSub;
}

export const listingItemId = (id: string) => `listing-${id}`;

function foldText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

function slugify(value: string, fallback: string): string {
  const clean = foldText(value)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 54);
  return clean || fallback;
}

export function normalizeCategory(raw?: string | null): MarketplaceCategory {
  const clean = raw?.trim().toLowerCase() ?? "";
  return CATEGORY_SET.has(clean) ? (clean as MarketplaceCategory) : "productivity";
}

export function normalizeTags(raw?: string[]): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tag of raw) {
    const clean = tag.trim().toLowerCase().slice(0, 32);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 10) break;
  }
  return out;
}

function normalizeHandleBase(raw: string): string {
  const clean = foldText(raw)
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[-_]+$/, "")
    .slice(0, 32);
  if (clean.length >= 2 && HANDLE_PATTERN.test(clean) && !isIdHandle(clean)) return clean;
  return "bot";
}

function parseListingId(itemId: string): string | null {
  if (!itemId.startsWith("listing-")) return null;
  const raw = itemId.slice("listing-".length);
  return UUID_RE.test(raw) ? raw : null;
}

export function isBotPayload(
  payload: MarketplaceBotPayload | MarketplaceSkillPayload,
): payload is MarketplaceBotPayload {
  return "handle" in payload && "instructions" in payload;
}

export function isSkillPayload(
  payload: MarketplaceBotPayload | MarketplaceSkillPayload,
): payload is MarketplaceSkillPayload {
  return "slug" in payload && "body" in payload && !("handle" in payload);
}

/** Who signs a listing when the publisher names no one: the person who published it, else their workspace. */
export async function defaultAuthorName(db: Database, actorId: string, orgId: string): Promise<string> {
  const [[org], [user]] = await Promise.all([
    db.select({ name: organizations.name }).from(organizations).where(eq(organizations.id, orgId)),
    db.select({ name: users.name }).from(users).where(eq(users.id, actorId)),
  ]);
  return user?.name?.trim() || org?.name?.trim() || "Workspace";
}

async function nextListingSlug(db: Database, orgId: string, kind: "bot" | "skill", base: string): Promise<string> {
  const rows = await db
    .select({ slug: marketplaceListings.slug })
    .from(marketplaceListings)
    .where(and(eq(marketplaceListings.orgId, orgId), eq(marketplaceListings.kind, kind)));
  const taken = new Set(rows.map((r) => r.slug));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${base.slice(0, 58 - String(n).length)}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function matchesSearch(fields: readonly string[], query: string): boolean {
  const needle = foldText(query).trim();
  if (!needle) return true;
  const haystack = foldText(fields.join(" "));
  return needle.split(/\s+/).every((part) => haystack.includes(part));
}

export function listingSummary(row: typeof marketplaceListings.$inferSelect): MarketplaceListingSummary {
  return {
    id: row.id,
    itemId: listingItemId(row.id),
    kind: row.kind,
    slug: row.slug,
    name: row.name,
    summary: row.summary,
    description: row.description,
    category: row.category,
    tags: row.tags,
    visibility: row.visibility,
    authorName: row.authorName,
    version: row.version,
    installCount: row.installCount,
    createdAt: row.createdAt.toISOString(),
  };
}

function feedViewOf(row: typeof marketplaceListings.$inferSelect): MarketplaceFeedSubmissionView | null {
  const sent = row.feedSubmission;
  // A link alone isn't a catalog submission: the listing reads as never sent.
  if (!sent || sent.unlisted) return null;
  return { state: sent.state, version: sent.version, note: sent.note, sentAt: sent.sentAt };
}

export interface ListMarketplaceCatalogOptions {
  /** Whether this server reads the Marketplace feed (docs/adr/doug-0151-marketplace-feed.md): its listings can go there. */
  feed?: boolean;
  locale?: string | null;
  kind?: "all" | "bot" | "skill";
  category?: string;
  q?: string;
}

/**
 * Lists the curated built-in catalog together with workspace-visible published listings (`org` listings in this
 * workspace plus `public` listings across the instance), annotated with install state and the actor's editable agents.
 */
export async function listMarketplaceCatalog(
  db: Database,
  actorId: string,
  orgId: string,
  options: ListMarketplaceCatalogOptions = {},
): Promise<MarketplaceCatalogView> {
  const membership = await requirePermission(db, actorId, orgId, "read");
  const locale = await personLocale(db, actorId, options.locale);
  const curated = catalogForLocale(locale);

  const [listings, orgInstalls, activeAgents, activeSkills, enabledAgentSkills, feedItems] = await Promise.all([
    db
      .select()
      .from(marketplaceListings)
      .where(or(eq(marketplaceListings.orgId, orgId), eq(marketplaceListings.visibility, "public")))
      .orderBy(desc(marketplaceListings.installCount), desc(marketplaceListings.createdAt)),
    db
      .select()
      .from(marketplaceInstalls)
      .where(eq(marketplaceInstalls.orgId, orgId))
      .orderBy(desc(marketplaceInstalls.createdAt)),
    db
      .select()
      .from(agents)
      .where(and(eq(agents.orgId, orgId), isNull(agents.deletedAt), isNull(agents.archivedAt)))
      .orderBy(asc(agents.createdAt)),
    db
      .select()
      .from(skills)
      .where(
        and(
          eq(skills.orgId, orgId),
          isNull(skills.deletedAt),
          or(isNull(skills.ownerUserId), eq(skills.ownerUserId, actorId)),
        ),
      ),
    db
      .select({ agentId: agentSkills.agentId, skillId: agentSkills.skillId })
      .from(agentSkills)
      .where(and(eq(agentSkills.orgId, orgId), eq(agentSkills.enabled, true))),
    // The catalog over the internet, as this server last read it (docs/adr/doug-0151-marketplace-feed.md).
    // What came through a link alone (doug-0151 addendum 2026-12-10) isn't in the catalog.
    db
      .select()
      .from(marketplaceFeedRemote)
      .where(eq(marketplaceFeedRemote.unlisted, false))
      .orderBy(desc(marketplaceFeedRemote.publishedAt)),
  ]);

  const publicKeys = [
    ...feedItems.map((f) => feedItemKey(f.id)),
    ...curated.bots.map((b) => b.id),
    ...curated.skills.map((s) => s.id),
    ...listings.filter((l) => l.visibility === "public").map((l) => listingItemId(l.id)),
  ];
  const totalInstallRows =
    publicKeys.length > 0
      ? await db
          .select({ itemKey: marketplaceInstalls.itemKey, total: count() })
          .from(marketplaceInstalls)
          .where(inArray(marketplaceInstalls.itemKey, publicKeys))
          .groupBy(marketplaceInstalls.itemKey)
      : [];

  // A listing this server already shows that went to the feed isn't shown twice, unless it was installed from there.
  const ownFeedIds = new Set(listings.flatMap((l) => (l.feedSubmission?.itemId ? [l.feedSubmission.itemId] : [])));

  const visibleAgentIds = new Set(
    activeAgents.filter((a) => seesAgentDetails(a, actorId, membership)).map((a) => a.id),
  );
  const skillById = new Map(activeSkills.map((s) => [s.id, s]));
  // Prefer the team skill over a personal skill when both exist for the same slug.
  const skillBySlug = new Map<string, typeof skills.$inferSelect>();
  for (const s of activeSkills) {
    const prev = skillBySlug.get(s.slug);
    if (!prev || (prev.ownerUserId !== null && s.ownerUserId === null)) skillBySlug.set(s.slug, s);
  }

  const enabledByAgent = new Map<string, Set<string>>();
  const agentsBySkillSlug = new Map<string, Set<string>>();
  for (const row of enabledAgentSkills) {
    if (!visibleAgentIds.has(row.agentId)) continue;
    const skillRow = skillById.get(row.skillId);
    if (!skillRow) continue;
    let skillSet = enabledByAgent.get(row.agentId);
    if (!skillSet) {
      skillSet = new Set();
      enabledByAgent.set(row.agentId, skillSet);
    }
    skillSet.add(row.skillId);

    let agentSet = agentsBySkillSlug.get(skillRow.slug);
    if (!agentSet) {
      agentSet = new Set();
      agentsBySkillSlug.set(skillRow.slug, agentSet);
    }
    agentSet.add(row.agentId);
  }

  const editableAgents: MarketplaceEditableAgent[] = activeAgents
    .filter((agent) => editsAgent(agent, actorId, membership))
    .map((agent) => {
      const enabledIds = [...(enabledByAgent.get(agent.id) ?? [])];
      const enabledSlugs = [
        ...new Set(enabledIds.map((id) => skillById.get(id)?.slug).filter((s): s is string => Boolean(s))),
      ];
      return {
        id: agent.id,
        name: agent.name,
        handle: agent.handle,
        role: agent.role,
        appearance: (agent.appearance as MarketplaceAppearance | null) ?? null,
        photo: agent.photo ?? null,
        isRightHand: isRightHand(agent),
        enabledSkillIds: enabledIds,
        enabledSkillSlugs: enabledSlugs,
      };
    });

  const installedBotAgent = new Map<string, string>();
  const installedSkillByItem = new Map<string, string>();
  const orgInstallCounts = new Map<string, number>();
  for (const inst of orgInstalls) {
    orgInstallCounts.set(inst.itemKey, (orgInstallCounts.get(inst.itemKey) ?? 0) + 1);
    if (
      inst.kind === "bot" &&
      inst.agentId &&
      visibleAgentIds.has(inst.agentId) &&
      !installedBotAgent.has(inst.itemKey)
    ) {
      installedBotAgent.set(inst.itemKey, inst.agentId);
    }
    if (
      inst.kind === "skill" &&
      inst.skillId &&
      skillById.has(inst.skillId) &&
      !installedSkillByItem.has(inst.itemKey)
    ) {
      installedSkillByItem.set(inst.itemKey, inst.skillId);
    }
  }

  const installCounts = new Map<string, number>(orgInstallCounts);
  for (const row of totalInstallRows) installCounts.set(row.itemKey, Number(row.total ?? 0));

  const canManage = can(membership, "manage_agents");

  const visibleAgentsForOrigin = activeAgents.filter((a) => visibleAgentIds.has(a.id) && a.marketplaceSource !== null);
  const stampedSkillsForOrigin = activeSkills.filter((s) => s.marketplaceSource !== null);
  const [botOrigins, skillOrigins] = await Promise.all([
    marketplaceOriginForAgents(db, orgId, visibleAgentsForOrigin),
    marketplaceOriginForSkills(db, orgId, stampedSkillsForOrigin),
  ]);
  const activeAgentById = new Map(activeAgents.map((a) => [a.id, a]));

  // An operation's bots come with their team (doug-0114, addendum 2026-12-07): the Bots tab keeps to the ones alone.
  const teamBots = new Set(curated.operations.flatMap((o) => o.members.map((m) => m.botId)));
  const allBots: MarketplaceBotView[] = [];
  for (const bot of curated.bots) {
    if (teamBots.has(bot.id)) continue;
    const installedAgentId =
      installedBotAgent.get(bot.id) ??
      visibleAgentsForOrigin.find((a) => a.marketplaceSource?.itemKey === bot.id)?.id ??
      null;
    const origin = installedAgentId ? botOrigins.get(installedAgentId) : undefined;
    allBots.push({
      id: bot.id,
      slug: bot.slug,
      name: bot.name,
      handle: bot.handle,
      role: bot.role,
      summary: bot.summary,
      description: bot.description,
      category: bot.category,
      tags: bot.tags,
      appearance: bot.appearance,
      instructions: bot.instructions,
      knowledge: bot.knowledge,
      skills: bot.skills,
      authorName: bot.authorName,
      source: "builtin",
      visibility: "curated",
      version: CURATED_ITEM_VERSION,
      installed: installedAgentId !== null,
      installedAgentId,
      installedVersion: origin?.installedVersion ?? null,
      updateAvailable: origin?.status === "update_available",
      canPublishVersion: false,
      installCount: installCounts.get(bot.id) ?? 0,
      canDelete: false,
      createdAt: null,
    });
  }

  for (const item of feedItems) {
    if (item.kind !== "bot" || !isBotPayload(item.payload)) continue;
    const itemId = feedItemKey(item.id);
    const installedAgentId =
      installedBotAgent.get(itemId) ??
      visibleAgentsForOrigin.find((a) => a.marketplaceSource?.itemKey === itemId)?.id ??
      null;
    if (ownFeedIds.has(item.id) && installedAgentId === null) continue;
    const origin = installedAgentId ? botOrigins.get(installedAgentId) : undefined;
    allBots.push({
      id: itemId,
      slug: item.slug,
      name: item.name,
      handle: item.payload.handle,
      role: item.payload.role,
      summary: item.summary,
      description: item.description,
      category: item.category,
      tags: item.tags,
      appearance: item.payload.appearance,
      instructions: item.payload.instructions,
      knowledge: item.payload.knowledge,
      skills: item.payload.skills,
      authorName: item.authorName,
      source: "feed",
      visibility: "public",
      version: item.version,
      installed: installedAgentId !== null,
      installedAgentId,
      installedVersion: origin?.installedVersion ?? null,
      updateAvailable: origin?.status === "update_available",
      canPublishVersion: false,
      installCount: installCounts.get(itemId) ?? 0,
      canDelete: false,
      createdAt: item.publishedAt.toISOString(),
    });
  }

  for (const listing of listings) {
    if (listing.kind !== "bot" || !isBotPayload(listing.payload)) continue;
    const itemId = listingItemId(listing.id);
    const installedAgentId =
      installedBotAgent.get(itemId) ??
      visibleAgentsForOrigin.find((a) => a.marketplaceSource?.itemKey === itemId)?.id ??
      null;
    const origin = installedAgentId ? botOrigins.get(installedAgentId) : undefined;
    const ownOrg = listing.orgId === orgId;
    const isManagerOrAuthor = ownOrg && (canManage || listing.createdByUserId === actorId);
    allBots.push({
      id: itemId,
      slug: listing.slug,
      name: listing.name,
      handle: listing.payload.handle,
      role: listing.payload.role,
      summary: listing.summary,
      description: listing.description,
      category: listing.category,
      tags: listing.tags,
      appearance: listing.payload.appearance,
      instructions: listing.payload.instructions,
      knowledge: listing.payload.knowledge,
      skills: listing.payload.skills,
      authorName: listing.authorName,
      source: "listing",
      visibility: listing.visibility,
      version: listing.version,
      installed: installedAgentId !== null,
      installedAgentId,
      installedVersion: origin?.installedVersion ?? null,
      updateAvailable: origin?.status === "update_available",
      canPublishVersion:
        isManagerOrAuthor && Boolean(listing.sourceAgentId && activeAgentById.has(listing.sourceAgentId)),
      ...(ownOrg ? { sourceAgentId: listing.sourceAgentId, feed: feedViewOf(listing), shareId: listing.shareId } : {}),
      installCount: Math.max(listing.installCount, installCounts.get(itemId) ?? 0),
      canDelete: isManagerOrAuthor,
      createdAt: listing.createdAt.toISOString(),
    });
  }

  // Map each skill slug to the marketplace bots that bundle it.
  const botsUsingSlug = new Map<string, MarketplaceBotReference[]>();
  for (const bot of allBots) {
    const ref: MarketplaceBotReference = { id: bot.id, name: bot.name, handle: bot.handle };
    for (const bundled of bot.skills) {
      let list = botsUsingSlug.get(bundled.slug);
      if (!list) {
        list = [];
        botsUsingSlug.set(bundled.slug, list);
      }
      if (!list.some((existing) => existing.id === bot.id)) list.push(ref);
    }
  }

  const allSkills: MarketplaceSkillView[] = [];
  for (const skill of curated.skills) {
    const matched = skillBySlug.get(skill.slug);
    const installedSkillId = matched?.id ?? installedSkillByItem.get(skill.id) ?? null;
    const origin =
      matched && matched.marketplaceSource?.itemKey === skill.id ? skillOrigins.get(matched.id) : undefined;
    allSkills.push({
      id: skill.id,
      slug: skill.slug,
      name: skill.name,
      summary: skill.summary,
      description: skill.description,
      body: skill.body,
      category: skill.category,
      tags: skill.tags,
      authorName: skill.authorName,
      source: "builtin",
      visibility: "curated",
      version: CURATED_ITEM_VERSION,
      installed: installedSkillId !== null,
      installedSkillId,
      installedVersion: origin?.installedVersion ?? null,
      updateAvailable: origin?.status === "update_available",
      canPublishVersion: false,
      assignedAgentIds: [...(agentsBySkillSlug.get(skill.slug) ?? [])],
      installCount: installCounts.get(skill.id) ?? 0,
      usedByBots: botsUsingSlug.get(skill.slug) ?? [],
      canDelete: false,
      createdAt: null,
    });
  }

  for (const item of feedItems) {
    if (item.kind !== "skill" || !isSkillPayload(item.payload)) continue;
    const itemId = feedItemKey(item.id);
    if (ownFeedIds.has(item.id) && !installedSkillByItem.has(itemId)) continue;
    const slug = item.payload.slug;
    const matched = skillBySlug.get(slug);
    const installedSkillId = matched?.id ?? installedSkillByItem.get(itemId) ?? null;
    const origin = matched && matched.marketplaceSource?.itemKey === itemId ? skillOrigins.get(matched.id) : undefined;
    allSkills.push({
      id: itemId,
      slug,
      name: item.name,
      summary: item.summary,
      description: item.description || item.payload.description,
      body: item.payload.body,
      category: item.category,
      tags: item.tags,
      authorName: item.authorName,
      source: "feed",
      visibility: "public",
      version: item.version,
      installed: installedSkillId !== null,
      installedSkillId,
      installedVersion: origin?.installedVersion ?? null,
      updateAvailable: origin?.status === "update_available",
      canPublishVersion: false,
      assignedAgentIds: [...(agentsBySkillSlug.get(slug) ?? [])],
      installCount: installCounts.get(itemId) ?? 0,
      usedByBots: botsUsingSlug.get(slug) ?? [],
      canDelete: false,
      createdAt: item.publishedAt.toISOString(),
    });
  }

  for (const listing of listings) {
    if (listing.kind !== "skill" || !isSkillPayload(listing.payload)) continue;
    const itemId = listingItemId(listing.id);
    const slug = listing.payload.slug;
    const matched = skillBySlug.get(slug);
    const installedSkillId = matched?.id ?? installedSkillByItem.get(itemId) ?? null;
    const origin = matched && matched.marketplaceSource?.itemKey === itemId ? skillOrigins.get(matched.id) : undefined;
    const ownOrg = listing.orgId === orgId;
    const isManagerOrAuthor = ownOrg && (canManage || listing.createdByUserId === actorId);
    allSkills.push({
      id: itemId,
      slug,
      name: listing.name,
      summary: listing.summary,
      description: listing.description || listing.payload.description,
      body: listing.payload.body,
      category: listing.category,
      tags: listing.tags,
      authorName: listing.authorName,
      source: "listing",
      visibility: listing.visibility,
      version: listing.version,
      installed: installedSkillId !== null,
      installedSkillId,
      installedVersion: origin?.installedVersion ?? null,
      updateAvailable: origin?.status === "update_available",
      canPublishVersion: isManagerOrAuthor && Boolean(listing.sourceSkillId && skillById.has(listing.sourceSkillId)),
      ...(ownOrg ? { sourceSkillId: listing.sourceSkillId, feed: feedViewOf(listing), shareId: listing.shareId } : {}),
      assignedAgentIds: [...(agentsBySkillSlug.get(slug) ?? [])],
      installCount: Math.max(listing.installCount, installCounts.get(itemId) ?? 0),
      usedByBots: botsUsingSlug.get(slug) ?? [],
      canDelete: isManagerOrAuthor,
      createdAt: listing.createdAt.toISOString(),
    });
  }

  const kind = options.kind ?? "all";
  const categoryFilter = options.category?.trim().toLowerCase();
  const query = options.q?.trim() ?? "";

  const filteredBots =
    kind === "skill"
      ? []
      : allBots.filter((bot) => {
          if (categoryFilter && categoryFilter !== "all" && bot.category.toLowerCase() !== categoryFilter) return false;
          return matchesSearch(
            [
              bot.name,
              bot.handle,
              bot.slug,
              bot.role,
              bot.summary,
              bot.description,
              bot.category,
              ...bot.tags,
              ...bot.skills.flatMap((s) => [s.name, s.slug]),
            ],
            query,
          );
        });

  const filteredSkills =
    kind === "bot"
      ? []
      : allSkills.filter((skill) => {
          if (categoryFilter && categoryFilter !== "all" && skill.category.toLowerCase() !== categoryFilter)
            return false;
          return matchesSearch(
            [skill.name, skill.slug, skill.summary, skill.description, skill.category, ...skill.tags],
            query,
          );
        });

  const botById = new Map(curated.bots.map((b) => [b.id, b]));
  const operations: MarketplaceOperationView[] = curated.operations.map((op) => ({
    id: op.id,
    slug: op.slug,
    name: op.name,
    summary: op.summary,
    description: op.description,
    category: op.category,
    tags: op.tags,
    authorName: op.authorName,
    connectors: op.connectors,
    members: op.members.flatMap((m) => {
      const bot = botById.get(m.botId);
      if (!bot) return [];
      return [
        {
          key: m.key,
          title: m.title,
          lead: m.lead,
          role: bot.role,
          summary: bot.summary,
          appearance: bot.appearance,
          skills: bot.skills.map((sk) => ({ slug: sk.slug, name: sk.name })),
          routines: m.routines.map((r) => ({ name: r.name, cron: r.cron, rule: cronToRule(r.cron, "UTC") })),
        },
      ];
    }),
  }));

  return {
    categories: [...MARKETPLACE_CATEGORIES],
    operations,
    bots: filteredBots,
    skills: filteredSkills,
    editableAgents,
    permissions: {
      canSendToFeed: options.feed ?? false,
      canImportBots: can(membership, "create_agents"),
      canInstallTeamSkills: canManage,
      canPublish: true,
    },
  };
}

interface ResolvedBot {
  itemId: string;
  listingId: string | null;
  source: "builtin" | "listing" | "feed";
  sourceName: string;
  authorName: string;
  visibility: "curated" | "org" | "public";
  version: number;
  releaseHash: string;
  locale?: CatalogLocale;
  name: string;
  handle: string;
  role: string;
  instructions: string;
  appearance: MarketplaceAppearance | null;
  knowledge: MarketplaceKnowledgeItem[];
  skills: MarketplaceBundledSkill[];
}

async function resolveMarketplaceBot(
  db: Database,
  actorId: string,
  orgId: string,
  itemId: string,
  preferredLocale?: string | null,
  shareId?: string,
): Promise<ResolvedBot> {
  if (itemId.startsWith("builtin-bot-")) {
    const locale = await personLocale(db, actorId, preferredLocale);
    const catalog = catalogForLocale(locale);
    const bot = catalog.bots.find((b) => b.id === itemId);
    if (!bot) throw new NotFoundError("Marketplace bot not found");
    return {
      itemId: bot.id,
      listingId: null,
      source: "builtin",
      sourceName: bot.name,
      authorName: bot.authorName,
      visibility: "curated",
      version: CURATED_ITEM_VERSION,
      releaseHash: botReleaseHash(bot),
      locale: catalog.locale,
      name: bot.name,
      handle: bot.handle,
      role: bot.role,
      instructions: bot.instructions,
      appearance: bot.appearance,
      knowledge: bot.knowledge,
      skills: bot.skills,
    };
  }
  const feedId = feedIdFromKey(itemId);
  if (feedId) {
    const [item] = await db
      .select()
      .from(marketplaceFeedRemote)
      .where(and(eq(marketplaceFeedRemote.id, feedId), eq(marketplaceFeedRemote.kind, "bot")));
    if (!item || !isBotPayload(item.payload)) throw new NotFoundError("Marketplace bot not found");
    return {
      itemId,
      listingId: null,
      source: "feed",
      sourceName: item.name,
      authorName: item.authorName,
      visibility: "public",
      version: item.version,
      releaseHash: item.releaseHash,
      name: item.name,
      handle: item.payload.handle,
      role: item.payload.role,
      instructions: item.payload.instructions,
      appearance: item.payload.appearance,
      knowledge: item.payload.knowledge,
      skills: item.payload.skills,
    };
  }
  const listingId = parseListingId(itemId);
  if (!listingId) throw new NotFoundError("Marketplace bot not found");
  const [listing] = await db
    .select()
    .from(marketplaceListings)
    .where(
      and(eq(marketplaceListings.id, listingId), eq(marketplaceListings.kind, "bot"), reachableListing(orgId, shareId)),
    );
  if (!listing || !isBotPayload(listing.payload)) throw new NotFoundError("Marketplace bot not found");
  return {
    itemId: listingItemId(listing.id),
    listingId: listing.id,
    source: "listing",
    sourceName: listing.name,
    authorName: listing.authorName,
    visibility: listing.visibility,
    version: listing.version,
    releaseHash:
      listing.releaseHash ||
      botReleaseHash({
        name: listing.name,
        role: listing.payload.role,
        instructions: listing.payload.instructions,
        skills: listing.payload.skills,
        knowledge: listing.payload.knowledge,
      }),
    name: listing.name,
    handle: listing.payload.handle,
    role: listing.payload.role,
    instructions: listing.payload.instructions,
    appearance: listing.payload.appearance,
    knowledge: listing.payload.knowledge,
    skills: listing.payload.skills,
  };
}

interface ResolvedSkill {
  itemId: string;
  listingId: string | null;
  source: "builtin" | "listing" | "feed";
  sourceName: string;
  authorName: string;
  visibility: "curated" | "org" | "public";
  version: number;
  releaseHash: string;
  locale?: CatalogLocale;
  slug: string;
  name: string;
  description: string;
  body: string;
  metadata?: Record<string, unknown>;
}

async function resolveMarketplaceSkill(
  db: Database,
  actorId: string,
  orgId: string,
  itemId: string,
  preferredLocale?: string | null,
  shareId?: string,
): Promise<ResolvedSkill> {
  if (itemId.startsWith("builtin-skill-")) {
    const locale = await personLocale(db, actorId, preferredLocale);
    const catalog = catalogForLocale(locale);
    const skill = catalog.skills.find((s) => s.id === itemId);
    if (!skill) throw new NotFoundError("Marketplace skill not found");
    return {
      itemId: skill.id,
      listingId: null,
      source: "builtin",
      sourceName: skill.name,
      authorName: skill.authorName,
      visibility: "curated",
      version: CURATED_ITEM_VERSION,
      releaseHash: skillReleaseHash(skill),
      locale: catalog.locale,
      slug: skill.slug,
      name: skill.name,
      description: skill.description,
      body: skill.body,
    };
  }
  const feedId = feedIdFromKey(itemId);
  if (feedId) {
    const [item] = await db
      .select()
      .from(marketplaceFeedRemote)
      .where(and(eq(marketplaceFeedRemote.id, feedId), eq(marketplaceFeedRemote.kind, "skill")));
    if (!item || !isSkillPayload(item.payload)) throw new NotFoundError("Marketplace skill not found");
    return {
      itemId,
      listingId: null,
      source: "feed",
      sourceName: item.name,
      authorName: item.authorName,
      visibility: "public",
      version: item.version,
      releaseHash: item.releaseHash,
      slug: item.payload.slug,
      name: item.name,
      description: item.payload.description,
      body: item.payload.body,
      metadata: item.payload.metadata,
    };
  }
  const listingId = parseListingId(itemId);
  if (!listingId) throw new NotFoundError("Marketplace skill not found");
  const [listing] = await db
    .select()
    .from(marketplaceListings)
    .where(
      and(
        eq(marketplaceListings.id, listingId),
        eq(marketplaceListings.kind, "skill"),
        reachableListing(orgId, shareId),
      ),
    );
  if (!listing || !isSkillPayload(listing.payload)) throw new NotFoundError("Marketplace skill not found");
  return {
    itemId: listingItemId(listing.id),
    listingId: listing.id,
    source: "listing",
    sourceName: listing.name,
    authorName: listing.authorName,
    visibility: listing.visibility,
    version: listing.version,
    releaseHash:
      listing.releaseHash ||
      skillReleaseHash({
        slug: listing.payload.slug,
        description: listing.payload.description,
        body: listing.payload.body,
      }),
    slug: listing.payload.slug,
    name: listing.name,
    description: listing.payload.description,
    body: listing.payload.body,
    metadata: listing.payload.metadata,
  };
}

/**
 * One-click bot import: creates the agent in `orgId` with automatic handle deduplication, attaches bundled skills
 * (reusing team skills, installing team skills for managers, or falling back to personal skills for members with
 * `create_agents`), and seeds safe agent knowledge items.
 */
export async function importMarketplaceBot(
  deps: MarketplaceDeps,
  actorId: string,
  orgId: string,
  itemId: string,
  input: ImportMarketplaceBotInput = {},
): Promise<ImportMarketplaceBotResult> {
  const { db } = deps;
  const membership = await requirePermission(db, actorId, orgId, "create_agents");
  const bot = await resolveMarketplaceBot(db, actorId, orgId, itemId, input.locale, input.shareId);

  const requestedHandle = input.handle?.trim().replace(/^@/, "").toLowerCase();
  if (requestedHandle !== undefined && requestedHandle.length > 0) {
    if (!HANDLE_PATTERN.test(requestedHandle)) {
      throw new ValidationError("Handle must be 2 to 32 lowercase letters, digits, hyphens, or underscores");
    }
    if (isIdHandle(requestedHandle)) {
      throw new ValidationError("Handle cannot look like an id. Pick one from the agent name");
    }
  }
  const baseHandle = requestedHandle && requestedHandle.length > 0 ? requestedHandle : normalizeHandleBase(bot.handle);
  const taken = await takenHandles(db, orgId);
  const handle = taken.has(baseHandle) ? freeHandle(baseHandle, taken) : baseHandle;
  const renamedHandle = handle !== baseHandle;

  const agentName = input.name?.trim() || bot.name;
  const agent = await createAgent(
    db,
    actorId,
    orgId,
    {
      name: agentName,
      handle,
      role: bot.role,
      instructions: bot.instructions,
      appearance: bot.appearance ?? undefined,
      model: NEW_AGENT_DEFAULTS.model,
    },
    NEW_AGENT_DEFAULTS,
    { via: "marketplace", pubsub: deps.pubsub },
  );

  const skillDeps: SkillDeps = { db, blobs: deps.blobs, pubsub: deps.pubsub };
  const canManage = can(membership, "manage_agents");
  const attachedSkills: SkillDetail[] = [];
  const autoUpdate = input.autoUpdate !== false;
  const nowDate = new Date();
  const nowIso = nowDate.toISOString();
  const bundledStamps: Record<string, schema.MarketplaceBundledSkillStamp> = {};
  const attachedReleasedPayload: MarketplaceBundledSkill[] = [];

  if (input.includeSkills !== false && bot.skills.length > 0) {
    for (const bundled of bot.skills) {
      if (!SKILL_NAME.test(bundled.slug) || bundled.slug.length > 64) continue;
      const [teamRow] = await db
        .select()
        .from(skills)
        .where(and(eq(skills.orgId, orgId), eq(skills.slug, bundled.slug), skillsOf(null), isNull(skills.deletedAt)));

      let detail: SkillDetail;
      let existingStamp: schema.SkillMarketplaceStamp | null = null;
      let createdSkillHere = false;

      if (teamRow) {
        detail = await skillDetail(db, teamRow);
        existingStamp = teamRow.marketplaceSource;
      } else if (canManage) {
        detail = await saveSkill(skillDeps, actorId, orgId, {
          name: bundled.slug,
          description: bundled.description,
          body: bundled.body,
          metadata: { ...(bundled.metadata ?? {}), marketplaceBot: bot.itemId },
          source: "manual",
          resetDeletedAssignments: true,
        });
        createdSkillHere = true;
      } else {
        const [personalRow] = await db
          .select()
          .from(skills)
          .where(
            and(eq(skills.orgId, orgId), eq(skills.slug, bundled.slug), skillsOf(actorId), isNull(skills.deletedAt)),
          );
        if (personalRow) {
          detail = await skillDetail(db, personalRow);
          existingStamp = personalRow.marketplaceSource;
        } else {
          detail = await saveSkill(skillDeps, actorId, orgId, {
            name: bundled.slug,
            description: bundled.description,
            body: bundled.body,
            metadata: { ...(bundled.metadata ?? {}), marketplaceBot: bot.itemId },
            source: "manual",
            owner: actorId,
            autoEnablePersonal: false,
            resetDeletedAssignments: true,
          });
          createdSkillHere = true;
        }
      }

      if (createdSkillHere) {
        const skillStamp: schema.SkillMarketplaceStamp = {
          stampVersion: 1,
          itemKey: bot.itemId,
          listingId: bot.listingId,
          sourceKind: "bot_bundle",
          bundledSlug: bundled.slug,
          source: bot.source,
          sourceName: bot.sourceName,
          authorName: bot.authorName,
          visibility: bot.visibility,
          version: bot.version,
          releaseHash: skillReleaseHash(bundled),
          ...(bot.locale ? { locale: bot.locale } : {}),
          autoUpdate,
          parts: {
            name: pair(bundled.slug, detail.name),
            description: pair(bundled.description, detail.description),
            instructions: pair(bundled.body, detail.body),
          },
          installedAt: nowIso,
          syncedAt: nowIso,
        };
        await db.update(skills).set({ marketplaceSource: skillStamp }).where(eq(skills.id, detail.id));
        bundledStamps[bundled.slug] = {
          skillId: detail.id,
          description: skillStamp.parts.description,
          instructions: skillStamp.parts.instructions,
        };
      } else if (existingStamp?.itemKey === bot.itemId) {
        bundledStamps[bundled.slug] = {
          skillId: detail.id,
          description: existingStamp.parts.description,
          instructions: existingStamp.parts.instructions,
        };
      }

      attachedReleasedPayload.push({
        slug: detail.name,
        name: detail.name,
        description: detail.description,
        body: detail.body,
      });

      await db
        .insert(agentSkills)
        .values({ orgId, agentId: agent.id, skillId: detail.id, enabled: true })
        .onConflictDoUpdate({ target: [agentSkills.agentId, agentSkills.skillId], set: { enabled: true } });
      attachedSkills.push(detail);
    }
  }

  let knowledgeCount = 0;
  const insertedKnowledgeRows: ContextItem[] = [];
  if (input.includeKnowledge !== false && bot.knowledge.length > 0) {
    const safeItems = bot.knowledge.filter(
      (item) =>
        ALLOWED_KNOWLEDGE_KINDS.has(item.kind) &&
        item.content.trim().length > 0 &&
        !looksLikeSecret(`${item.title}\n${item.content}`),
    );
    if (safeItems.length > 0) {
      await db.transaction(async (tx) => {
        for (const item of safeItems) {
          // Both rulesForPerson (requires createdByKind = 'person') and retrieveForRun (excludes kind = 'rule') ignore
          // non-person rules, so every imported rule is stored as a lesson with job evidence: agents read it in runs
          // without elevating it into a standing approval.
          const kind = item.kind === "rule" ? "lesson" : item.kind;
          const inserted = await insertContextItem(tx, {
            orgId,
            kind,
            scopeType: "agent",
            scopeId: agent.id,
            agentId: agent.id,
            subject: item.title.trim() || item.content.slice(0, 120),
            title: item.title,
            content: item.content,
            pinned: item.pinned ?? false,
            trust: "high",
            evidence: [{ type: "app", ref: bot.itemId, at: nowIso }],
            confidence: bot.source === "builtin" ? 0.95 : 0.85,
            createdByKind: "job",
            createdById: actorId,
          });
          insertedKnowledgeRows.push(inserted);
          knowledgeCount += 1;
        }
      });
    }
  }

  const released = botReleaseValues(bot);
  const customNameGiven = Boolean(input.name?.trim() && input.name.trim() !== bot.name);
  const includeSkills = input.includeSkills !== false;
  const includeKnowledge = input.includeKnowledge !== false;
  const botStamp: schema.AgentMarketplaceStamp = {
    stampVersion: 1,
    itemKey: bot.itemId,
    listingId: bot.listingId,
    source: bot.source,
    sourceName: bot.sourceName,
    authorName: bot.authorName,
    visibility: bot.visibility,
    version: bot.version,
    releaseHash: bot.releaseHash,
    ...(bot.locale ? { locale: bot.locale } : {}),
    autoUpdate,
    installedByUserId: actorId,
    includeSkills,
    includeKnowledge,
    parts: {
      name: pair(released.name, customNameGiven ? bot.name : agent.name),
      description: pair(released.description, agent.role),
      instructions: pair(released.instructions, agent.instructions),
      skills: pair(released.skills, includeSkills ? normalizeBundledSkills(attachedReleasedPayload) : released.skills),
      knowledge: pair(
        released.knowledge,
        includeKnowledge ? normalizeWrittenKnowledge(insertedKnowledgeRows) : released.knowledge,
      ),
    },
    releasedSkillSlugs: bot.skills.map((s) => s.slug),
    bundledSkills: bundledStamps,
    knowledgeItemIds: insertedKnowledgeRows.map((row) => row.id),
    installedAt: nowIso,
    syncedAt: nowIso,
  };

  const [stampedAgent] = await db
    .update(agents)
    .set({ marketplaceSource: botStamp })
    .where(and(eq(agents.id, agent.id), eq(agents.orgId, orgId)))
    .returning();
  caches.agents.delete(`${orgId}:${agent.id}`);
  caches.agents.delete(`${orgId}:team`);

  const [install] = await db
    .insert(marketplaceInstalls)
    .values({
      orgId,
      itemKey: bot.itemId,
      kind: "bot",
      listingId: bot.listingId,
      agentId: agent.id,
      installedByUserId: actorId,
      version: bot.version,
      releaseHash: bot.releaseHash,
      partHashes: botStamp.parts,
      syncedAt: nowDate,
    })
    .returning({ id: marketplaceInstalls.id });
  if (!install) throw new Error("marketplace install insert returned nothing");

  if (bot.listingId) {
    await db
      .update(marketplaceListings)
      .set({ installCount: sql`${marketplaceListings.installCount} + 1`, updatedAt: new Date() })
      .where(eq(marketplaceListings.id, bot.listingId));
  }

  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: "marketplace.bot_imported",
    target: { type: "agent", id: agent.id },
    details: {
      itemId: bot.itemId,
      version: bot.version,
      handle: agent.handle,
      renamedHandle,
      skillsCount: attachedSkills.length,
      knowledgeCount,
    },
  });
  await publishAgentsChanged(deps.pubsub, orgId);

  return {
    agent: stampedAgent ?? { ...agent, marketplaceSource: botStamp },
    skills: attachedSkills,
    knowledgeCount,
    renamedHandle,
    installId: install.id,
  };
}

/**
 * Installs or reuses a marketplace skill and optionally enables it on 0, 1, or N editable target agents.
 * Validates every target agent before performing any database write.
 */
export async function importMarketplaceSkill(
  deps: MarketplaceDeps,
  actorId: string,
  orgId: string,
  itemId: string,
  input: ImportMarketplaceSkillInput = {},
): Promise<ImportMarketplaceSkillResult> {
  const { db } = deps;
  const membership = await requirePermission(db, actorId, orgId, "read");
  const canManage = can(membership, "manage_agents");

  if (input.personal === false && !canManage) {
    throw new ForbiddenError("Only people who manage agents can install team skills");
  }

  const item = await resolveMarketplaceSkill(db, actorId, orgId, itemId, input.locale, input.shareId);
  const targetIds = [...new Set(input.agentIds ?? [])];

  // Validate every requested target agent up front so partial writes never occur.
  for (const agentId of targetIds) {
    const [agent] = await db
      .select()
      .from(agents)
      .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId), isNull(agents.deletedAt), isNull(agents.archivedAt)));
    if (!agent) throw new NotFoundError("Agent not found");
    if (!editsAgent(agent, actorId, membership)) {
      throw new ForbiddenError("Only who can edit the agent changes its skills");
    }
  }

  const skillDeps: SkillDeps = { db, blobs: deps.blobs, pubsub: deps.pubsub };
  let owner: string | null;
  let existingRow: typeof skills.$inferSelect | undefined;

  if (input.personal === true) {
    owner = actorId;
    [existingRow] = await db
      .select()
      .from(skills)
      .where(and(eq(skills.orgId, orgId), eq(skills.slug, item.slug), skillsOf(actorId), isNull(skills.deletedAt)));
  } else if (canManage) {
    owner = null;
    [existingRow] = await db
      .select()
      .from(skills)
      .where(and(eq(skills.orgId, orgId), eq(skills.slug, item.slug), skillsOf(null), isNull(skills.deletedAt)));
  } else {
    const [teamRow] = await db
      .select()
      .from(skills)
      .where(and(eq(skills.orgId, orgId), eq(skills.slug, item.slug), skillsOf(null), isNull(skills.deletedAt)));
    if (teamRow && !input.overwrite) {
      owner = null;
      existingRow = teamRow;
    } else {
      owner = actorId;
      [existingRow] = await db
        .select()
        .from(skills)
        .where(and(eq(skills.orgId, orgId), eq(skills.slug, item.slug), skillsOf(actorId), isNull(skills.deletedAt)));
    }
  }

  let detail: SkillDetail;
  let created = false;
  let stampedPartHashes: schema.MarketplacePartHashes | null = null;
  const applyDefaultForNewAgents = owner === null && canManage && input.defaultForNewAgents !== undefined;
  const nowDate = new Date();
  const nowIso = nowDate.toISOString();

  if (existingRow && !input.overwrite) {
    let row = existingRow;
    if (applyDefaultForNewAgents && existingRow.defaultForNewAgents !== input.defaultForNewAgents) {
      const [updated] = await db
        .update(skills)
        .set({ defaultForNewAgents: input.defaultForNewAgents, updatedAt: new Date() })
        .where(eq(skills.id, existingRow.id))
        .returning();
      if (updated) row = updated;
    }
    detail = await skillDetail(db, row);
  } else {
    detail = await saveSkill(skillDeps, actorId, orgId, {
      name: item.slug,
      description: item.description,
      body: item.body,
      metadata: { ...(item.metadata ?? {}), marketplaceSkill: item.itemId },
      source: "manual",
      owner,
      resetDeletedAssignments: true,
      ...(owner ? { autoEnablePersonal: false } : {}),
      ...(applyDefaultForNewAgents ? { defaultForNewAgents: input.defaultForNewAgents } : {}),
    });
    created = !existingRow;

    const skillStamp: schema.SkillMarketplaceStamp = {
      stampVersion: 1,
      itemKey: item.itemId,
      listingId: item.listingId,
      sourceKind: "skill",
      source: item.source,
      sourceName: item.sourceName,
      authorName: item.authorName,
      visibility: item.visibility,
      version: item.version,
      releaseHash: item.releaseHash,
      ...(item.locale ? { locale: item.locale } : {}),
      autoUpdate: input.autoUpdate !== false,
      parts: {
        name: pair(item.slug, detail.name),
        description: pair(item.description, detail.description),
        instructions: pair(item.body, detail.body),
      },
      installedAt: nowIso,
      syncedAt: nowIso,
    };
    const [stampedRow] = await db
      .update(skills)
      .set({ marketplaceSource: skillStamp })
      .where(eq(skills.id, detail.id))
      .returning();
    if (stampedRow) detail = await skillDetail(db, stampedRow);
    stampedPartHashes = {
      name: skillStamp.parts.name,
      description: skillStamp.parts.description,
      instructions: skillStamp.parts.instructions,
    };
  }

  const assignedAgentIds: string[] = [];
  const alreadyAssignedAgentIds: string[] = [];

  for (const agentId of targetIds) {
    const [current] = created
      ? []
      : await db
          .select({ enabled: agentSkills.enabled })
          .from(agentSkills)
          .where(and(eq(agentSkills.agentId, agentId), eq(agentSkills.skillId, detail.id)));

    if (!created && current?.enabled === true) {
      alreadyAssignedAgentIds.push(agentId);
      continue;
    }

    await db
      .insert(agentSkills)
      .values({ orgId, agentId, skillId: detail.id, enabled: true })
      .onConflictDoUpdate({ target: [agentSkills.agentId, agentSkills.skillId], set: { enabled: true } });
    assignedAgentIds.push(agentId);
    await recordAudit(db, {
      orgId,
      ...actingFor(actorId),
      action: "agent.skills_changed",
      target: { type: "agent", id: agentId },
      details: { skills: [{ skillId: detail.id, enabled: true }], via: "marketplace", itemId: item.itemId },
    });
  }

  const [install] = await db
    .insert(marketplaceInstalls)
    .values({
      orgId,
      itemKey: item.itemId,
      kind: "skill",
      listingId: item.listingId,
      skillId: detail.id,
      targetAgentIds: targetIds,
      installedByUserId: actorId,
      version: item.version,
      releaseHash: item.releaseHash,
      partHashes: stampedPartHashes,
      syncedAt: stampedPartHashes ? nowDate : null,
    })
    .returning({ id: marketplaceInstalls.id });
  if (!install) throw new Error("marketplace install insert returned nothing");

  if (item.listingId) {
    await db
      .update(marketplaceListings)
      .set({ installCount: sql`${marketplaceListings.installCount} + 1`, updatedAt: new Date() })
      .where(eq(marketplaceListings.id, item.listingId));
  }

  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: "marketplace.skill_imported",
    target: { type: "skill", id: detail.id },
    details: {
      itemId: item.itemId,
      slug: detail.name,
      assignedAgentIds,
      alreadyAssignedAgentIds,
      created,
    },
  });
  await publishAgentsChanged(deps.pubsub, orgId);

  return {
    skill: detail,
    assignedAgentIds,
    alreadyAssignedAgentIds,
    created,
    installId: install.id,
  };
}

export function validatePublishAuthor(rawAuthor: string | undefined): string | undefined {
  const clean = rawAuthor?.trim();
  if (clean && /^talos$/i.test(clean)) {
    throw new ValidationError("That author name is reserved for the curated catalog", "marketplace.reserved_author");
  }
  return clean || undefined;
}

export async function collectPublishableBotSnapshot(db: Database, actorId: string, orgId: string, agentId: string) {
  const membership = await requirePermission(db, actorId, orgId, "read");

  const [agent] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId), isNull(agents.deletedAt), isNull(agents.archivedAt)));
  if (!agent) throw new NotFoundError("Agent not found");

  if (!seesAgentDetails(agent, actorId, membership)) {
    throw new ForbiddenError("Only someone who can view this agent's settings can publish it");
  }

  if (isRightHand(agent) || agent.houseTemplate !== null) {
    throw new ValidationError(
      "Protected house agents cannot be published to the marketplace",
      "marketplace.protected_house",
    );
  }
  if (looksLikeSecret(agent.instructions)) {
    throw new ValidationError("Agent instructions appear to contain a secret", "marketplace.contains_secret");
  }

  const [knowledgeRows, enabledSkills] = await Promise.all([
    db
      .select()
      .from(contextItems)
      .where(
        and(
          eq(contextItems.orgId, orgId),
          eq(contextItems.agentId, agent.id),
          eq(contextItems.status, "active"),
          isNull(contextItems.supersededBy),
        ),
      )
      .orderBy(desc(contextItems.pinned), desc(contextItems.createdAt)),
    db
      .select({ skill: skills })
      .from(agentSkills)
      .innerJoin(skills, eq(skills.id, agentSkills.skillId))
      .where(
        and(
          eq(agentSkills.orgId, orgId),
          eq(agentSkills.agentId, agent.id),
          eq(agentSkills.enabled, true),
          isNull(skills.deletedAt),
        ),
      )
      .orderBy(asc(skills.name)),
  ]);

  const knowledge: MarketplaceKnowledgeItem[] = [];
  let skippedPrivateMemories = 0;
  let skippedSecretItems = 0;
  let skippedSkills = 0;

  for (const row of knowledgeRows) {
    if (!ALLOWED_KNOWLEDGE_KINDS.has(row.kind as MarketplaceKnowledgeItem["kind"])) continue;
    if (!row.content.trim()) continue;
    if (row.trust !== "high" || row.disputed) continue;
    if (row.scopeType !== "agent" || isPlaybook(row) || row.channelIds.length > 0) {
      skippedPrivateMemories += 1;
      continue;
    }
    if (looksLikeSecret(`${row.title}\n${row.content}`)) {
      skippedSecretItems += 1;
      continue;
    }
    knowledge.push({
      kind: row.kind as MarketplaceKnowledgeItem["kind"],
      title: row.title,
      content: row.content,
      ...(row.pinned ? { pinned: true } : {}),
    });
  }

  const bundledSkills: MarketplaceBundledSkill[] = [];
  for (const { skill } of enabledSkills) {
    if (skill.ownerUserId !== null || skill.houseSkill !== null) {
      skippedSkills += 1;
      continue;
    }
    if (
      looksLikeSecret(`${skill.name}\n${skill.description}\n${skill.body}\n${JSON.stringify(skill.metadata ?? {})}`)
    ) {
      skippedSecretItems += 1;
      continue;
    }
    bundledSkills.push({
      slug: skill.slug,
      name: skill.name,
      description: skill.description,
      body: skill.body,
      metadata: skill.metadata,
    });
  }

  return { agent, knowledge, skills: bundledSkills, skippedPrivateMemories, skippedSecretItems, skippedSkills };
}

/**
 * Returns the exact filtered instructions, knowledge items, and team skills that publishing `agentId` will expose,
 * excluding person-scoped, playbook, channel-bound, secret, personal, or house items.
 */
export async function previewBotPublish(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
): Promise<MarketplaceBotPublishPreview> {
  const snap = await collectPublishableBotSnapshot(db, actorId, orgId, agentId);
  return {
    agentId: snap.agent.id,
    name: snap.agent.name,
    handle: snap.agent.handle,
    role: snap.agent.role,
    instructions: snap.agent.instructions,
    knowledge: snap.knowledge,
    skills: snap.skills,
    skippedPrivateMemories: snap.skippedPrivateMemories,
    skippedSecretItems: snap.skippedSecretItems,
    skippedSkills: snap.skippedSkills,
  };
}

/**
 * Publishes an existing workspace agent as a marketplace bot listing.
 * Enforces `seesAgentDetails` (ADR 0085), refuses right-hand agents and house templates (doug-0063), refuses secret-like
 * text, and strips person-scoped, playbook, channel-bound, personal, house, and secret-like items.
 */
export async function publishBotToMarketplace(
  db: Database,
  actorId: string,
  orgId: string,
  input: PublishMarketplaceBotInput,
  options?: { via?: string; runId?: string },
): Promise<MarketplaceListingSummary> {
  const {
    agent,
    knowledge,
    skills: bundledSkills,
  } = await collectPublishableBotSnapshot(db, actorId, orgId, input.agentId);

  const name = input.name?.trim() || agent.name;
  const summary = input.summary?.trim() || agent.role || name;
  const description = input.description?.trim() || summary;
  const tags = normalizeTags(input.tags);
  const rawAuthor = validatePublishAuthor(input.authorName);
  const authorName = rawAuthor || (await defaultAuthorName(db, actorId, orgId));
  if (looksLikeSecret(`${name}\n${agent.role}\n${summary}\n${description}\n${tags.join(" ")}\n${authorName}`)) {
    throw new ValidationError("Listing details appear to contain a secret", "marketplace.contains_secret");
  }

  const payload: MarketplaceBotPayload = {
    handle: agent.handle,
    role: agent.role,
    instructions: agent.instructions,
    appearance: (agent.appearance as MarketplaceAppearance | null) ?? null,
    knowledge,
    skills: bundledSkills,
  };

  const slug = await nextListingSlug(db, orgId, "bot", slugify(name || agent.handle, "bot"));
  const visibility = input.visibility === "public" ? "public" : "org";
  const releaseHash = botReleaseHash({
    name,
    role: agent.role,
    instructions: agent.instructions,
    skills: bundledSkills,
    knowledge,
  });

  const [created] = await db
    .insert(marketplaceListings)
    .values({
      orgId,
      kind: "bot",
      slug,
      name,
      summary,
      description,
      category: normalizeCategory(input.category),
      tags,
      visibility,
      payload,
      authorName,
      sourceAgentId: agent.id,
      createdByUserId: actorId,
      version: 1,
      releaseHash,
    })
    .returning();
  if (!created) throw new Error("marketplace listing insert returned nothing");

  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: "marketplace.published",
    target: { type: "marketplace_listing", id: created.id },
    details: {
      kind: "bot",
      slug: created.slug,
      visibility: created.visibility,
      sourceAgentId: agent.id,
      ...(options?.via ? { via: options.via } : {}),
      ...(options?.runId ? { runId: options.runId } : {}),
    },
  });

  return listingSummary(created);
}

/**
 * Publishes an existing workspace team skill or the actor's own personal skill to the marketplace.
 * Refuses protected house skills (docs/adr/doug-0063-protected-house-material.md), another person's personal skills,
 * and skills whose content or listing details look like a secret.
 */
export async function publishSkillToMarketplace(
  db: Database,
  actorId: string,
  orgId: string,
  input: PublishMarketplaceSkillInput,
  options?: { via?: string; runId?: string },
): Promise<MarketplaceListingSummary> {
  await requirePermission(db, actorId, orgId, "read");

  const [skill] = await db
    .select()
    .from(skills)
    .where(and(eq(skills.id, input.skillId), eq(skills.orgId, orgId), isNull(skills.deletedAt)));
  if (!skill) throw new NotFoundError("Skill not found");

  if (skill.houseSkill !== null) {
    throw new ValidationError(
      "Protected house skills cannot be published to the marketplace",
      "marketplace.protected_house",
    );
  }
  if (skill.ownerUserId !== null && skill.ownerUserId !== actorId) {
    throw new ValidationError(
      "Another person's personal skill cannot be published to the marketplace",
      "marketplace.personal_skill",
    );
  }
  if (looksLikeSecret(`${skill.name}\n${skill.description}\n${skill.body}\n${JSON.stringify(skill.metadata ?? {})}`)) {
    throw new ValidationError("Skill content appears to contain a secret", "marketplace.contains_secret");
  }

  const name = input.name?.trim() || skill.name;
  const summary = input.summary?.trim() || skill.description;
  const description = input.description?.trim() || skill.description;
  const tags = normalizeTags(input.tags);
  const rawAuthor = validatePublishAuthor(input.authorName);
  const authorName = rawAuthor || (await defaultAuthorName(db, actorId, orgId));
  if (looksLikeSecret(`${name}\n${summary}\n${description}\n${tags.join(" ")}\n${authorName}`)) {
    throw new ValidationError("Listing details appear to contain a secret", "marketplace.contains_secret");
  }

  const payload: MarketplaceSkillPayload = {
    slug: skill.slug,
    description: skill.description,
    body: skill.body,
    metadata: skill.metadata,
  };

  const slug = await nextListingSlug(db, orgId, "skill", slugify(skill.slug, "skill"));
  const visibility = input.visibility === "public" ? "public" : "org";
  const releaseHash = skillReleaseHash({
    slug: skill.slug,
    description: skill.description,
    body: skill.body,
  });

  const [created] = await db
    .insert(marketplaceListings)
    .values({
      orgId,
      kind: "skill",
      slug,
      name,
      summary,
      description,
      category: normalizeCategory(input.category),
      tags,
      visibility,
      payload,
      authorName,
      sourceSkillId: skill.id,
      createdByUserId: actorId,
      version: 1,
      releaseHash,
    })
    .returning();
  if (!created) throw new Error("marketplace listing insert returned nothing");

  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: "marketplace.published",
    target: { type: "marketplace_listing", id: created.id },
    details: {
      kind: "skill",
      slug: created.slug,
      visibility: created.visibility,
      sourceSkillId: skill.id,
      ...(options?.via ? { via: options.via } : {}),
      ...(options?.runId ? { runId: options.runId } : {}),
    },
  });

  return listingSummary(created);
}

/** Removes a marketplace listing owned by `orgId`. Allowed for `manage_agents` or the listing's creator. */
export async function deleteMarketplaceListing(
  db: Database,
  actorId: string,
  orgId: string,
  listingId: string,
): Promise<void> {
  const membership = await requirePermission(db, actorId, orgId, "read");
  if (!UUID_RE.test(listingId)) throw new NotFoundError("Marketplace listing not found");

  const [listing] = await db
    .select()
    .from(marketplaceListings)
    .where(and(eq(marketplaceListings.id, listingId), eq(marketplaceListings.orgId, orgId)));
  if (!listing) throw new NotFoundError("Marketplace listing not found");

  if (!can(membership, "manage_agents") && listing.createdByUserId !== actorId) {
    throw new ForbiddenError("Only the publisher or an agent manager can remove this listing");
  }

  await db
    .delete(marketplaceListings)
    .where(and(eq(marketplaceListings.id, listingId), eq(marketplaceListings.orgId, orgId)));

  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: "marketplace.unpublished",
    target: { type: "marketplace_listing", id: listing.id },
    details: { kind: listing.kind, slug: listing.slug, visibility: listing.visibility },
  });
}
