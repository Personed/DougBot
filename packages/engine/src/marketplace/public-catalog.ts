import { and, count, type Database, desc, eq, inArray, schema } from "@talos/db";
import { openOrg } from "../standing";
import { catalogForLocale } from "./catalog";
import { feedItemKey } from "./feed";
import { listingItemId, UUID_RE } from "./service";
import { itemPartsOf, type SharedMarketplaceItem } from "./share";
import type { MarketplaceAppearance } from "./types";

/**
 * The public Marketplace (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-10): every bot and skill any
 * workspace of this server could add, shown at `/marketplace` to anyone, signed in or not, the way a bot's link shows
 * one. What it lists is what every workspace's Marketplace offers to all: the built-in catalog, this server's listings
 * made public (while their workspace is open) and the feed's listed items. Nothing a workspace keeps to itself, and the
 * same checked snapshot publishing made. An item's id is the Marketplace's own (`builtin-…`, `feed-…`, `listing-…`),
 * so another DougBot opens the same item at its own `/marketplace/<id>` (the built-in ones and the feed's are on every
 * server).
 */

const { marketplaceFeedRemote, marketplaceInstalls, marketplaceListings, organizations } = schema;

/** One item as the public grid shows it: no instructions or body, those are its own page's. */
export interface PublicMarketplaceCard {
  id: string;
  kind: "bot" | "skill";
  name: string;
  summary: string;
  category: string;
  tags: string[];
  authorName: string;
  installCount: number;
  bot: { handle: string; role: string; appearance: MarketplaceAppearance | null } | null;
}

/**
 * One item's public page: a link's page with the Marketplace's id in place of the link. `shareId`: a listing's public
 * link, the address another server opens it by (it knows this server's listings by no id of its own); null for an item
 * every server has under the same id (built in, or from the feed), or a listing never shared.
 */
export type PublicMarketplaceItem = Omit<SharedMarketplaceItem, "shareId"> & { id: string; shareId: string | null };

type Full = Omit<PublicMarketplaceItem, "preview">;

/** Every public item in full, in the Marketplace's order: built-in bots, then skills, then the rest by use. */
async function publicItems(db: Database, locale?: string | null): Promise<Full[]> {
  const curated = catalogForLocale(locale);
  const [listings, feedItems] = await Promise.all([
    db
      .select({ listing: marketplaceListings })
      .from(marketplaceListings)
      .innerJoin(organizations, eq(organizations.id, marketplaceListings.orgId))
      .where(and(eq(marketplaceListings.visibility, "public"), openOrg))
      .orderBy(desc(marketplaceListings.installCount), desc(marketplaceListings.createdAt)),
    db
      .select()
      .from(marketplaceFeedRemote)
      .where(eq(marketplaceFeedRemote.unlisted, false))
      .orderBy(desc(marketplaceFeedRemote.publishedAt)),
  ]);

  const now = new Date().toISOString();
  const items: Full[] = [
    ...curated.bots.map(
      (b): Full => ({
        id: b.id,
        kind: "bot",
        name: b.name,
        summary: b.summary,
        description: b.description,
        category: b.category,
        tags: b.tags,
        authorName: b.authorName,
        version: 1,
        installCount: 0,
        updatedAt: now,
        shareId: null,
        bot: {
          handle: b.handle,
          role: b.role,
          instructions: b.instructions,
          appearance: (b.appearance as MarketplaceAppearance | null) ?? null,
          skills: b.skills.map((s) => ({ slug: s.slug, name: s.name, description: s.description })),
          knowledgeCount: b.knowledge.length,
        },
        skill: null,
      }),
    ),
    ...curated.skills.map(
      (s): Full => ({
        id: s.id,
        kind: "skill",
        name: s.name,
        summary: s.summary,
        description: s.description,
        category: s.category,
        tags: s.tags,
        authorName: s.authorName,
        version: 1,
        installCount: 0,
        updatedAt: now,
        shareId: null,
        bot: null,
        skill: { slug: s.slug, description: s.description, body: s.body },
      }),
    ),
  ];

  // A listing of this server's that went to the feed shows once, as the listing.
  const ownFeedIds = new Set(
    listings.flatMap(({ listing }) => (listing.feedSubmission?.itemId ? [listing.feedSubmission.itemId] : [])),
  );
  for (const { listing } of listings) {
    const parts = itemPartsOf(listing.kind, listing.payload);
    if (!parts) continue;
    items.push({
      id: listingItemId(listing.id),
      kind: listing.kind,
      name: listing.name,
      summary: listing.summary,
      description: listing.description,
      category: listing.category,
      tags: listing.tags,
      authorName: listing.authorName,
      version: listing.version,
      installCount: listing.installCount,
      updatedAt: listing.updatedAt.toISOString(),
      shareId: listing.shareId,
      ...parts,
    });
  }
  for (const f of feedItems) {
    if (ownFeedIds.has(f.id)) continue;
    const parts = itemPartsOf(f.kind, f.payload);
    if (!parts) continue;
    items.push({
      id: feedItemKey(f.id),
      kind: f.kind,
      name: f.name,
      summary: f.summary,
      description: f.description,
      category: f.category,
      tags: f.tags,
      authorName: f.authorName,
      version: f.version,
      installCount: 0,
      updatedAt: f.publishedAt.toISOString(),
      shareId: null,
      ...parts,
    });
  }

  const totals =
    items.length > 0
      ? await db
          .select({ itemKey: marketplaceInstalls.itemKey, total: count() })
          .from(marketplaceInstalls)
          .where(
            inArray(
              marketplaceInstalls.itemKey,
              items.map((i) => i.id),
            ),
          )
          .groupBy(marketplaceInstalls.itemKey)
      : [];
  const totalOf = new Map(totals.map((t) => [t.itemKey, Number(t.total)]));
  return items.map((i) => ({ ...i, installCount: Math.max(i.installCount, totalOf.get(i.id) ?? 0) }));
}

/** The public grid: every item, without its instructions or body. */
export async function publicMarketplaceCatalog(
  db: Database,
  locale?: string | null,
): Promise<{ items: PublicMarketplaceCard[] }> {
  const items = await publicItems(db, locale);
  return {
    items: items.map((i) => ({
      id: i.id,
      kind: i.kind,
      name: i.name,
      summary: i.summary,
      category: i.category,
      tags: i.tags,
      authorName: i.authorName,
      installCount: i.installCount,
      bot: i.bot ? { handle: i.bot.handle, role: i.bot.role, appearance: i.bot.appearance } : null,
    })),
  };
}

/** An item id the public Marketplace may name: built-in, feed or listing, nothing else. */
export const PUBLIC_ITEM_ID = /^(builtin-(bot|skill)-[a-z0-9-]{1,80}|(feed|listing)-[0-9a-f-]{36})$/;

/** One item's public page, null when no public item has that id. */
export async function publicMarketplaceItem(
  db: Database,
  itemId: string,
  locale?: string | null,
): Promise<PublicMarketplaceItem | null> {
  if (!PUBLIC_ITEM_ID.test(itemId)) return null;
  const uuid = itemId.replace(/^(feed|listing)-/, "");
  if (!itemId.startsWith("builtin-") && !UUID_RE.test(uuid)) return null;
  const items = await publicItems(db, locale);
  const found = items.find((i) => i.id === itemId);
  return found ? { ...found, preview: false } : null;
}
