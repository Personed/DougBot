import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "../sqlite-core";
import type { MarketplaceBotPayload, MarketplaceSkillPayload } from "./marketplace";

/**
 * The Marketplace's catalog over the internet (docs/adr/doug-0151-marketplace-feed.md). None of these tables is a
 * tenant's: the first two live on the server that serves the feed (TALOS's own site, `MARKETPLACE_FEED_SERVE`), the
 * last two on every server that reads it. Created by the SQLite baseline (`packages/db/src/client.ts`).
 */

/** What a feed item holds, as submitted and as served. */
export interface MarketplaceFeedContent {
  kind: "bot" | "skill";
  slug: string;
  name: string;
  summary: string;
  description: string;
  category: string;
  tags: string[];
  /** The language it is written in, when its publisher said: `pt` or `en`. */
  locale: string | null;
  authorName: string;
  payload: MarketplaceBotPayload | MarketplaceSkillPayload;
}

/** A listing sent to the feed, waiting for a person's review on the serving server. */
export const marketplaceFeedSubmissions = pgTable(
  "marketplace_feed_submissions",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    /** SHA-256 of the publisher's key: the same key sends the item's later versions, and only it. */
    keyHash: text().notNull(),
    /** The live item this submission would update; null for a new one. */
    itemId: uuid(),
    kind: text().$type<"bot" | "skill">().notNull(),
    slug: text().notNull(),
    name: text().notNull(),
    summary: text().notNull().default(""),
    description: text().notNull().default(""),
    category: text().notNull().default("productivity"),
    tags: text().array().notNull().default(sql`'{}'::text[]`),
    locale: text(),
    authorName: text().notNull().default(""),
    payload: jsonb().$type<MarketplaceBotPayload | MarketplaceSkillPayload>().notNull(),
    releaseHash: text().notNull(),
    /** The submitting server's address, as it said it (`PUBLIC_URL`); shown to the reviewer, never trusted. */
    fromUrl: text(),
    /**
     * Sent for a link, not the catalog (docs/adr/doug-0151-marketplace-feed.md, addendum 2026-12-10): approved without a
     * reviewer while its item is a link alone, and never makes that item listed.
     */
    unlisted: boolean().notNull().default(false),
    /** The link id the sending server proposes (its own link's), taken when no other item has it. */
    shareId: text(),
    state: text().$type<"pending" | "approved" | "rejected" | "superseded">().notNull().default("pending"),
    /** What the reviewer told the publisher. */
    note: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    reviewedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    index("marketplace_feed_submissions_state_idx").on(t.state, t.createdAt),
    index("marketplace_feed_submissions_key_idx").on(t.keyHash),
    check("marketplace_feed_submissions_kind", sql`${t.kind} in ('bot', 'skill')`),
  ],
);

/** The items the feed serves: each one's approved version. */
export const marketplaceFeedItems = pgTable(
  "marketplace_feed_items",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    keyHash: text().notNull(),
    kind: text().$type<"bot" | "skill">().notNull(),
    slug: text().notNull(),
    name: text().notNull(),
    summary: text().notNull().default(""),
    description: text().notNull().default(""),
    category: text().notNull().default("productivity"),
    tags: text().array().notNull().default(sql`'{}'::text[]`),
    locale: text(),
    authorName: text().notNull().default(""),
    payload: jsonb().$type<MarketplaceBotPayload | MarketplaceSkillPayload>().notNull(),
    version: integer().notNull().default(1),
    releaseHash: text().notNull(),
    /** `withdrawn`: out of the feed; servers that read it mark what came from it as source removed. */
    state: text().$type<"live" | "withdrawn">().notNull().default("live"),
    /** Who withdrew it: the publisher (ending their link) brings it back by sharing again; the operator alone else. */
    withdrawnBy: text().$type<"publisher" | "operator">(),
    /**
     * The item's public link, `<feed site>/s/<shareId>` (addendum 2026-12-10). Every item has one; an `unlisted` item is
     * reached only through it and never served in the feed. Once listed, an item stays listed.
     */
    shareId: text(),
    unlisted: boolean().notNull().default(false),
    /** How many times people reported it from its page, for the operator's review. */
    reportCount: integer().notNull().default(0),
    reportedAt: timestamp({ withTimezone: true }),
    publishedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("marketplace_feed_items_key").on(t.keyHash),
    uniqueIndex("marketplace_feed_items_share_id").on(t.shareId),
    index("marketplace_feed_items_state_idx").on(t.state),
  ],
);

/** The feed's items as this server last read them, verified: what its workspaces see as "TALOS" items. */
export const marketplaceFeedRemote = pgTable("marketplace_feed_remote", {
  /** The item's id in the feed. */
  id: uuid().primaryKey(),
  kind: text().$type<"bot" | "skill">().notNull(),
  slug: text().notNull(),
  name: text().notNull(),
  summary: text().notNull().default(""),
  description: text().notNull().default(""),
  category: text().notNull().default("productivity"),
  tags: text().array().notNull().default(sql`'{}'::text[]`),
  locale: text(),
  authorName: text().notNull().default(""),
  payload: jsonb().$type<MarketplaceBotPayload | MarketplaceSkillPayload>().notNull(),
  version: integer().notNull(),
  releaseHash: text().notNull(),
  publishedAt: timestamp({ withTimezone: true }).notNull(),
  fetchedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  /**
   * Read through its link, not the feed (addendum 2026-12-10): out of the catalog, kept by the feed's reads and read
   * again on its own (`refreshSharedFeedItems`).
   */
  unlisted: boolean().notNull().default(false),
  shareId: text(),
});

/** One row: when this server last read the feed, what it read and when it reads it next (shared by replicas). */
export const instanceMarketplaceFeed = pgTable(
  "instance_marketplace_feed",
  {
    id: integer().primaryKey().default(1),
    /** The feed's own revision (a hash of its items): unchanged, nothing is written. */
    revision: text(),
    /** When the feed last read was signed: an older one is refused, so nobody replays a feed from before. */
    issuedAt: timestamp({ withTimezone: true }),
    fetchedAt: timestamp({ withTimezone: true }),
    dueAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Why the last read failed, as a word (`unreachable`, `bad_signature`, `stale`, `invalid`), null when it worked. */
    lastError: text(),
  },
  (t) => [check("instance_marketplace_feed_one_row", sql`${t.id} = 1`)],
);
