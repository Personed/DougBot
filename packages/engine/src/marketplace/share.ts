import { and, count, type Database, desc, eq, isNotNull, schema } from "@talos/db";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { can, requirePermission } from "../organizations";
import { openOrg } from "../standing";
import { FeedError, feedItemKey, type MarketplaceFeedItem } from "./feed";
import {
  fetchSharedFeedItem,
  keepSharedFeedItem,
  type MarketplaceFeedSource,
  reportSharedFeedItem,
  submitListingToFeed,
  withdrawSharedFeedItem,
} from "./feed-client";
import { botReleaseHash, skillReleaseHash } from "./parts";
import {
  collectPublishableBotSnapshot,
  importMarketplaceBot,
  importMarketplaceSkill,
  isBotPayload,
  isSkillPayload,
  listingItemId,
  type MarketplaceDeps,
  publishBotToMarketplace,
  publishSkillToMarketplace,
  UUID_RE,
} from "./service";
import { publishMarketplaceListingVersion } from "./sync";
import type {
  ImportMarketplaceBotInput,
  ImportMarketplaceBotResult,
  ImportMarketplaceSkillInput,
  ImportMarketplaceSkillResult,
  MarketplaceAppearance,
} from "./types";

/**
 * A bot's or a skill's public link (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-10): a Marketplace
 * listing given a `share_id` shows at `/s/<shareId>` to anyone, signed in or not, and any signed-in person adds it to a
 * workspace of theirs through the same import as the Marketplace's. What the link shows is the listing's snapshot, the
 * same checked one publishing made (no private memory, no personal or house skill, nothing secret-like).
 *
 * Where this server reads the Marketplace feed, the link lives on the feed's site (DougBot's own, for every server, Cloud
 * or self-hosted): the listing goes there as an unlisted item with the same id (docs/adr/doug-0151-marketplace-feed.md,
 * addendum 2026-12-10), and any server resolves `/s/<shareId>` from its own listings first, then through the feed. With
 * no feed, or the feed out of reach, the link is this server's own.
 */

const { marketplaceInstalls, marketplaceListings, organizations, skills } = schema;

import { newShareId, SHARE_ID_PATTERN, shareUrl } from "./share-id";

export { newShareId, SHARE_ID_PATTERN, shareUrl } from "./share-id";

export interface MarketplaceShare {
  listingId: string;
  kind: "bot" | "skill";
  shareId: string;
  /** `feed`: the link is on the feed's site; `here`: on this server only. */
  host: "feed" | "here";
}

/** What links reach besides the database: the Marketplace feed this server reads, if any. */
export interface ShareDeps {
  db: Database;
  feed?: MarketplaceFeedSource | null;
}

/** A link's address: on the feed's site when it is there, else this server's. */
export function shareAddress(
  share: Pick<MarketplaceShare, "shareId" | "host">,
  publicUrl: string,
  feed: MarketplaceFeedSource | null | undefined,
): string {
  const origin = share.host === "feed" && feed?.kind === "remote" ? feed.url : publicUrl;
  return shareUrl(origin, share.shareId);
}

type ListingRow = typeof marketplaceListings.$inferSelect;

async function ownListing(db: Database, actorId: string, orgId: string, listingId: string): Promise<ListingRow> {
  const membership = await requirePermission(db, actorId, orgId, "read");
  if (!UUID_RE.test(listingId)) throw new NotFoundError("Marketplace listing not found");
  const [listing] = await db
    .select()
    .from(marketplaceListings)
    .where(and(eq(marketplaceListings.id, listingId), eq(marketplaceListings.orgId, orgId)));
  if (!listing) throw new NotFoundError("Marketplace listing not found");
  if (!can(membership, "manage_agents") && listing.createdByUserId !== actorId) {
    throw new ForbiddenError("Only the publisher or an agent manager can share this listing");
  }
  return listing;
}

/** Whether the listing's link is already on the feed's site, at its current version. */
function onFeedNow(listing: ListingRow): boolean {
  const sent = listing.feedSubmission;
  return Boolean(
    listing.shareId &&
      sent?.shareId === listing.shareId &&
      sent.state === "approved" &&
      sent.version === listing.version,
  );
}

/**
 * Gives a listing of `orgId` its public link, or returns the one it has. The publisher or an agent manager. Where the
 * server reads the feed, the link goes there (an unlisted item, public, no reviewer: refused only by the feed's own
 * checks); the feed out of reach, the link stays this server's own until the next "Copiar link".
 */
export async function shareMarketplaceListing(
  deps: ShareDeps,
  actorId: string,
  orgId: string,
  listingId: string,
): Promise<MarketplaceShare> {
  const { db } = deps;
  const listing = await ownListing(db, actorId, orgId, listingId);
  const base = { listingId: listing.id, kind: listing.kind };
  if (listing.shareId && onFeedNow(listing)) return { ...base, shareId: listing.shareId, host: "feed" };

  let shareId = listing.shareId ?? newShareId();
  let host: MarketplaceShare["host"] = "here";
  if (deps.feed) {
    try {
      const sent = await submitListingToFeed({ db }, deps.feed, actorId, orgId, listing.id, new Date(), {
        unlisted: true,
        shareId,
      });
      if (sent.state === "approved" && sent.shareId) {
        shareId = sent.shareId;
        host = "feed";
      }
    } catch (error) {
      // Out of reach: this server's own link for now. Anything else (a refusal) is the person's to see.
      if (!(error instanceof ValidationError && error.code === "marketplace_feed.unreachable")) throw error;
    }
  }
  if (listing.shareId === shareId) return { ...base, shareId, host };

  const [updated] = await db
    .update(marketplaceListings)
    .set({ shareId, updatedAt: new Date() })
    .where(and(eq(marketplaceListings.id, listing.id), eq(marketplaceListings.orgId, orgId)))
    .returning({ shareId: marketplaceListings.shareId });
  if (!updated?.shareId) throw new Error("marketplace share update returned nothing");
  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: "marketplace.shared",
    target: { type: "marketplace_listing", id: listing.id },
    details: { kind: listing.kind, slug: listing.slug, host },
  });
  return { ...base, shareId: updated.shareId, host };
}

/**
 * Ends a listing's public link: the address stops answering (on the feed's site too, where it is a link alone), and
 * what was added through it stops getting updates.
 */
export async function unshareMarketplaceListing(
  deps: ShareDeps,
  actorId: string,
  orgId: string,
  listingId: string,
): Promise<void> {
  const { db } = deps;
  const listing = await ownListing(db, actorId, orgId, listingId);
  if (!listing.shareId) return;
  const linkAlone = listing.feedSubmission?.unlisted === true;
  if (linkAlone && listing.feedKey && deps.feed) {
    await withdrawSharedFeedItem(db, deps.feed, listing.feedKey);
  }
  await db
    .update(marketplaceListings)
    .set({ shareId: null, updatedAt: new Date(), ...(linkAlone ? { feedSubmission: null } : {}) })
    .where(and(eq(marketplaceListings.id, listing.id), eq(marketplaceListings.orgId, orgId)));
  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: "marketplace.unshared",
    target: { type: "marketplace_listing", id: listing.id },
    details: { kind: listing.kind, slug: listing.slug },
  });
}

/**
 * "Copiar link" on a bot or a skill: the newest listing of it the person may change gets the link, published again
 * first when the bot or skill changed since (so the link shows what it is now); with none, it is published inside the
 * workspace (`org`) and given one. Publishing's own checks hold: a house agent, another person's skill or anything
 * secret-like is refused before any link exists.
 */
export async function shareMarketplaceSource(
  deps: ShareDeps,
  actorId: string,
  orgId: string,
  source: { agentId: string } | { skillId: string },
): Promise<MarketplaceShare> {
  const { db } = deps;
  const membership = await requirePermission(db, actorId, orgId, "read");
  const kind = "agentId" in source ? "bot" : "skill";
  const sourceId = "agentId" in source ? source.agentId : source.skillId;
  if (!UUID_RE.test(sourceId)) throw new NotFoundError(kind === "bot" ? "Agent not found" : "Skill not found");

  const listings = await db
    .select()
    .from(marketplaceListings)
    .where(
      and(
        eq(marketplaceListings.orgId, orgId),
        eq(marketplaceListings.kind, kind),
        kind === "bot"
          ? eq(marketplaceListings.sourceAgentId, sourceId)
          : eq(marketplaceListings.sourceSkillId, sourceId),
      ),
    )
    .orderBy(desc(marketplaceListings.updatedAt));
  const changeable = listings.filter((l) => can(membership, "manage_agents") || l.createdByUserId === actorId);
  // One already shared keeps its address; else the newest.
  const mine = changeable.find((l) => l.shareId) ?? changeable[0];

  let listingId: string;
  if (!mine) {
    const created =
      kind === "bot"
        ? await publishBotToMarketplace(db, actorId, orgId, { agentId: sourceId, visibility: "org" }, { via: "share" })
        : await publishSkillToMarketplace(
            db,
            actorId,
            orgId,
            { skillId: sourceId, visibility: "org" },
            { via: "share" },
          );
    listingId = created.id;
  } else {
    listingId = mine.id;
    if ((await currentReleaseHash(db, actorId, orgId, mine)) !== mine.releaseHash) {
      await publishMarketplaceListingVersion(
        db,
        actorId,
        orgId,
        mine.id,
        kind === "bot" ? { agentId: sourceId } : { skillId: sourceId },
      );
    }
  }
  return shareMarketplaceListing(deps, actorId, orgId, listingId);
}

/** What publishing the listing's bot or skill again would release now, to tell whether the link would be stale. */
async function currentReleaseHash(db: Database, actorId: string, orgId: string, listing: ListingRow): Promise<string> {
  if (listing.kind === "bot" && listing.sourceAgentId) {
    const snap = await collectPublishableBotSnapshot(db, actorId, orgId, listing.sourceAgentId);
    return botReleaseHash({
      name: listing.name,
      role: snap.agent.role,
      instructions: snap.agent.instructions,
      skills: snap.skills,
      knowledge: snap.knowledge,
    });
  }
  if (listing.kind === "skill" && listing.sourceSkillId) {
    const [skill] = await db
      .select()
      .from(skills)
      .where(and(eq(skills.id, listing.sourceSkillId), eq(skills.orgId, orgId)));
    if (!skill || skill.deletedAt) throw new NotFoundError("Skill not found");
    return skillReleaseHash({ slug: skill.slug, description: skill.description, body: skill.body });
  }
  return listing.releaseHash;
}

/** A shared bot or skill as its public page shows it: the listing's snapshot, never who in the workspace made it. */
export interface SharedMarketplaceItem {
  shareId: string;
  kind: "bot" | "skill";
  name: string;
  summary: string;
  description: string;
  category: string;
  tags: string[];
  authorName: string;
  version: number;
  installCount: number;
  updatedAt: string;
  bot: {
    handle: string;
    role: string;
    instructions: string;
    appearance: MarketplaceAppearance | null;
    skills: { slug: string; name: string; description: string }[];
    knowledgeCount: number;
  } | null;
  skill: { slug: string; description: string; body: string } | null;
  /** Only the start of its texts: the page was read by someone not signed in (`previewOf`, addendum 2026-12-11). */
  preview: boolean;
}

/** The listing a link names, while its workspace is open; null for a link that is wrong, revoked or closed. */
async function sharedListing(db: Database, shareId: string): Promise<ListingRow | null> {
  if (!SHARE_ID_PATTERN.test(shareId)) return null;
  const [row] = await db
    .select({ listing: marketplaceListings })
    .from(marketplaceListings)
    .innerJoin(organizations, eq(organizations.id, marketplaceListings.orgId))
    .where(and(eq(marketplaceListings.shareId, shareId), isNotNull(marketplaceListings.shareId), openOrg));
  return row?.listing ?? null;
}

type SharedBase = Omit<SharedMarketplaceItem, "bot" | "skill" | "preview">;

/** What a bot's or skill's page shows of its snapshot (a link's page, the public Marketplace's), null for a mismatch. */
export function itemPartsOf(
  kind: "bot" | "skill",
  payload: ListingRow["payload"],
): Pick<SharedMarketplaceItem, "bot" | "skill"> | null {
  if (kind === "bot" && isBotPayload(payload)) {
    return {
      bot: {
        handle: payload.handle,
        role: payload.role,
        instructions: payload.instructions,
        appearance: payload.appearance,
        skills: payload.skills.map((s) => ({ slug: s.slug, name: s.name, description: s.description })),
        knowledgeCount: payload.knowledge.length,
      },
      skill: null,
    };
  }
  if (kind === "skill" && isSkillPayload(payload)) {
    return { bot: null, skill: { slug: payload.slug, description: payload.description, body: payload.body } };
  }
  return null;
}

function sharedItemOf(
  base: SharedBase,
  kind: "bot" | "skill",
  payload: ListingRow["payload"],
): SharedMarketplaceItem | null {
  const parts = itemPartsOf(kind, payload);
  return parts ? { ...base, ...parts, preview: false } : null;
}

/**
 * Someone not signed in reads only the start of an item's texts (docs/adr/doug-0114-marketplace-bots-skills.md,
 * addendum 2026-12-11): at most `PREVIEW_CHARS` and never more than `PREVIEW_SHARE` of the whole, so the page says what
 * the bot does without handing its instructions over. The whole text goes only to a signed-in person.
 */
export const PREVIEW_CHARS = 280;
const PREVIEW_SHARE = 0.4;

/** A text's start, cut at a paragraph past its middle or else at a word, with "…". Empty stays empty. */
export function previewText(text: string): string {
  if (!text) return text;
  const max = Math.min(PREVIEW_CHARS, Math.ceil(text.length * PREVIEW_SHARE));
  const cut = text.slice(0, max);
  const paragraph = cut.lastIndexOf("\n\n");
  const space = cut.lastIndexOf(" ");
  const end = paragraph > max * 0.5 ? paragraph : space > max * 0.6 ? space : max;
  return `${cut.slice(0, end).replace(/[\s.,;:!?-]+$/, "")}…`;
}

/** An item with only the start of its description, instructions and skill text. */
export function previewOf<T extends Pick<SharedMarketplaceItem, "description" | "bot" | "skill" | "preview">>(
  item: T,
): T {
  return {
    ...item,
    description: previewText(item.description),
    bot: item.bot ? { ...item.bot, instructions: previewText(item.bot.instructions) } : null,
    skill: item.skill
      ? { ...item.skill, description: previewText(item.skill.description), body: previewText(item.skill.body) }
      : null,
    preview: true,
  };
}

/** The item a link names through the feed, null when the feed has none or can't be read now. */
async function feedShared(deps: ShareDeps, shareId: string) {
  if (!deps.feed) return null;
  try {
    return await fetchSharedFeedItem(deps.db, deps.feed, shareId);
  } catch (error) {
    if (error instanceof FeedError) return null;
    throw error;
  }
}

function feedBase(shareId: string, item: MarketplaceFeedItem, installCount: number): SharedBase {
  return {
    shareId,
    kind: item.kind,
    name: item.name,
    summary: item.summary,
    description: item.description,
    category: item.category,
    tags: item.tags,
    authorName: item.authorName,
    version: item.version,
    installCount,
    updatedAt: item.publishedAt,
  };
}

/**
 * What a link shows: one of this server's listings first (while its workspace is open), else the feed's item of that
 * id (DougBot's site keeps every server's links). Null for a link that is wrong, ended or out of reach now.
 */
export async function sharedMarketplaceItem(deps: ShareDeps, shareId: string): Promise<SharedMarketplaceItem | null> {
  const { db } = deps;
  const listing = await sharedListing(db, shareId);
  if (!listing) {
    const shared = SHARE_ID_PATTERN.test(shareId) ? await feedShared(deps, shareId) : null;
    if (!shared) return null;
    const [installs] = await db
      .select({ n: count() })
      .from(marketplaceInstalls)
      .where(eq(marketplaceInstalls.itemKey, feedItemKey(shared.item.id)));
    return sharedItemOf(
      feedBase(shareId, shared.item, Number(installs?.n ?? 0)),
      shared.item.kind,
      shared.item.payload,
    );
  }
  const [installs] = await db
    .select({ n: count() })
    .from(marketplaceInstalls)
    .where(eq(marketplaceInstalls.listingId, listing.id));
  const base: SharedBase = {
    shareId,
    kind: listing.kind,
    name: listing.name,
    summary: listing.summary,
    description: listing.description,
    category: listing.category,
    tags: listing.tags,
    authorName: listing.authorName,
    version: listing.version,
    installCount: Math.max(listing.installCount, Number(installs?.n ?? 0)),
    updatedAt: listing.updatedAt.toISOString(),
  };
  return sharedItemOf(base, listing.kind, listing.payload);
}

/**
 * Somebody reported what a link shows. A feed item goes to the feed's operator, who withdraws it; one of this server's
 * own listings goes to its workspace's audit log. False: no such link.
 */
export async function reportSharedItem(deps: ShareDeps, shareId: string): Promise<boolean> {
  const { db } = deps;
  const listing = await sharedListing(db, shareId);
  if (listing && listing.feedSubmission?.shareId !== shareId) {
    await recordAudit(db, {
      orgId: listing.orgId,
      actor: { type: "system", id: "marketplace.share_report" },
      action: "marketplace.share_reported",
      target: { type: "marketplace_listing", id: listing.id },
      details: { kind: listing.kind, slug: listing.slug },
    });
    return true;
  }
  if (!deps.feed || !SHARE_ID_PATTERN.test(shareId)) return Boolean(listing);
  return (await reportSharedFeedItem(db, deps.feed, shareId)) || Boolean(listing);
}

export type ImportSharedResult =
  | { kind: "bot"; result: ImportMarketplaceBotResult }
  | { kind: "skill"; result: ImportMarketplaceSkillResult };

/**
 * Adds a shared bot or skill to `orgId`, a workspace of the person's: the Marketplace's own import (its permissions,
 * handle choice, skill fallbacks and stamp), reaching the listing through its link.
 */
export async function importSharedMarketplaceItem(
  deps: MarketplaceDeps,
  actorId: string,
  orgId: string,
  shareId: string,
  input: Omit<ImportMarketplaceBotInput, "shareId"> & Omit<ImportMarketplaceSkillInput, "shareId"> = {},
  feed?: MarketplaceFeedSource | null,
): Promise<ImportSharedResult> {
  const listing = await sharedListing(deps.db, shareId);
  let itemId: string;
  let kind: "bot" | "skill";
  let reach: string | undefined;
  if (listing) {
    itemId = listingItemId(listing.id);
    kind = listing.kind;
    reach = shareId;
  } else {
    // Another server's link, through the feed: kept here as a feed item, so it updates like one.
    let shared: Awaited<ReturnType<typeof fetchSharedFeedItem>> = null;
    if (feed && SHARE_ID_PATTERN.test(shareId)) {
      try {
        shared = await fetchSharedFeedItem(deps.db, feed, shareId);
      } catch (error) {
        if (!(error instanceof FeedError)) throw error;
        throw new ValidationError(
          "The Marketplace couldn't be reached: try again later",
          "marketplace_feed.unreachable",
        );
      }
    }
    if (!shared) throw new NotFoundError("This link no longer works", "marketplace.share_gone");
    await keepSharedFeedItem(deps.db, shared, shareId);
    itemId = feedItemKey(shared.item.id);
    kind = shared.item.kind;
  }
  if (kind === "bot") {
    const { name, handle, includeSkills, includeKnowledge, autoUpdate, locale } = input;
    const result = await importMarketplaceBot(deps, actorId, orgId, itemId, {
      name,
      handle,
      includeSkills,
      includeKnowledge,
      autoUpdate,
      locale,
      shareId: reach,
    });
    return { kind: "bot", result };
  }
  if (kind === "skill") {
    const { agentIds, personal, autoUpdate, locale } = input;
    const result = await importMarketplaceSkill(deps, actorId, orgId, itemId, {
      agentIds,
      personal,
      autoUpdate,
      locale,
      shareId: reach,
    });
    return { kind: "skill", result };
  }
  throw new ValidationError("This link names nothing that can be added", "marketplace.share_kind");
}
