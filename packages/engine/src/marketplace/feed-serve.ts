import { and, asc, count, type Database, desc, eq, schema, sql } from "@talos/db";
import { ConflictError, NotFoundError, TooManyError, ValidationError } from "../errors";
import {
  checkFeedContent,
  FEED_LIMITS,
  feedKeyHash,
  feedRevision,
  MARKETPLACE_FEED_FORMAT,
  type MarketplaceFeedBody,
  type MarketplaceFeedContent,
  type MarketplaceFeedItem,
  type MarketplaceFeedLinkBody,
  releaseHashOf,
} from "./feed";
import { newShareId, SHARE_ID_PATTERN } from "./share-id";

/**
 * The serving side of the Marketplace feed (docs/adr/doug-0151-marketplace-feed.md), on TALOS's own site
 * (`MARKETPLACE_FEED_SERVE`): the queue of listings other servers send, the people's review through the operator API,
 * and the feed built from what they approved.
 */

const { marketplaceFeedItems: items, marketplaceFeedSubmissions: submissions } = schema;

/** Pending submissions at most: past it, a new one is refused until the reviewers catch up. */
export const FEED_PENDING_MAX = 500;

/** Author names that only the reviewers give, never a submission. */
const RESERVED_AUTHORS = new Set(["talos", "doug bot"]);

/**
 * How a submission reaches the feed: `auto`, live at once once its checks pass (a person can still withdraw it);
 * `people`, held for a reviewer (`MARKETPLACE_FEED_REVIEW`, docs/adr/doug-0151-marketplace-feed.md, addendum 2026-12-09).
 */
export type FeedReview = "auto" | "people";

export interface FeedSubmissionInput {
  /** The publisher's key: the same one sends the item's later versions. */
  key: string;
  content: unknown;
  /** The sending server's address, as it says it. */
  fromUrl?: string | null;
  /** Default `people`. */
  review?: FeedReview;
  /**
   * For a public link alone (addendum 2026-12-10): live at once while the item is a link alone (or new), out of the
   * feed itself. An item already listed takes it as any other version.
   */
  unlisted?: boolean;
  /** The sending server's own link id, kept when no other item has it, so both addresses name the same thing. */
  shareId?: string | null;
}

export interface FeedSubmissionStatus {
  id: string;
  state: "pending" | "approved" | "rejected" | "superseded";
  itemId: string | null;
  note: string | null;
  /** The live item's version, once one was approved. */
  version: number | null;
  /** The item's public link id, once one was approved. */
  shareId?: string | null;
}

function checkKey(key: unknown): string {
  if (typeof key !== "string" || key.length < FEED_LIMITS.keyMin || key.length > FEED_LIMITS.keyMax) {
    throw new ValidationError("A submission needs its publisher's key", "marketplace_feed.key");
  }
  return key;
}

function cleanUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin.slice(0, 200) : null;
  } catch {
    return null;
  }
}

/**
 * Takes a listing sent to the feed into the review queue. A key that already has a live item makes this the item's
 * next version; an older submission of the same key still pending is superseded by this one.
 */
export async function receiveFeedSubmission(db: Database, input: FeedSubmissionInput): Promise<FeedSubmissionStatus> {
  const key = checkKey(input.key);
  const content = checkFeedContent(input.content, { secrets: true });
  if (RESERVED_AUTHORS.has(content.authorName.toLowerCase())) {
    throw new ValidationError("That author name is reserved", "marketplace.reserved_author");
  }
  const keyHash = feedKeyHash(key);
  const releaseHash = releaseHashOf(content);

  return db.transaction(async (tx) => {
    // One key at a time, so two sends of the same listing never both stay pending.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`marketplace-feed:${keyHash}`}, 0))`);
    const [pending] = await tx.select({ n: count() }).from(submissions).where(eq(submissions.state, "pending"));
    if (Number(pending?.n ?? 0) >= FEED_PENDING_MAX) {
      throw new TooManyError("The Marketplace's review queue is full: try again later", "marketplace_feed.queue_full");
    }
    const [live] = await tx.select().from(items).where(eq(items.keyHash, keyHash));
    const unlisted = input.unlisted === true;
    if (
      live &&
      live.state === "live" &&
      live.releaseHash === releaseHash &&
      sameListing(live, content) &&
      (unlisted || !live.unlisted)
    ) {
      // Nothing changed since what the feed serves: nothing to review.
      return { ...liveStatus(live), id: live.id };
    }
    await tx
      .update(submissions)
      .set({ state: "superseded", reviewedAt: new Date() })
      .where(and(eq(submissions.keyHash, keyHash), eq(submissions.state, "pending")));
    const [row] = await tx
      .insert(submissions)
      .values({
        keyHash,
        itemId: live?.id ?? null,
        ...contentColumns(content),
        releaseHash,
        fromUrl: cleanUrl(input.fromUrl),
        unlisted,
        shareId: typeof input.shareId === "string" && SHARE_ID_PATTERN.test(input.shareId) ? input.shareId : null,
      })
      .returning({ id: submissions.id });
    if (!row) throw new Error("feed submission insert returned nothing");
    // An item the operator withdrew comes back only through a person: its next version waits for review. One its
    // publisher withdrew (ending the link) comes back when they share it again.
    const heldByOperator = live?.state === "withdrawn" && live.withdrawnBy !== "publisher";
    // A link alone is public by the publisher's choice: no reviewer, the same checks (secrets refused above); an item
    // already in the catalog changes only as the catalog's items do.
    const linkAlone = unlisted && (!live || live.unlisted);
    if (!heldByOperator && (input.review === "auto" || linkAlone)) {
      const approved = await approveIn(tx, row.id, null);
      return {
        id: row.id,
        state: "approved",
        itemId: approved.itemId,
        note: null,
        version: approved.version,
        shareId: approved.shareId,
      } as const;
    }
    return { id: row.id, state: "pending", itemId: live?.id ?? null, note: null, version: live?.version ?? null };
  });
}

function liveStatus(live: typeof items.$inferSelect): FeedSubmissionStatus {
  return {
    id: live.id,
    state: "approved",
    itemId: live.id,
    note: null,
    version: live.version,
    shareId: live.shareId,
  };
}

function sameListing(live: typeof items.$inferSelect, content: MarketplaceFeedContent) {
  return (
    live.name === content.name &&
    live.summary === content.summary &&
    live.description === content.description &&
    live.category === content.category &&
    live.authorName === content.authorName &&
    live.tags.join("\n") === content.tags.join("\n")
  );
}

function contentColumns(content: MarketplaceFeedContent) {
  return {
    kind: content.kind,
    slug: content.slug,
    name: content.name,
    summary: content.summary,
    description: content.description,
    category: content.category,
    tags: content.tags,
    locale: content.locale,
    authorName: content.authorName,
    payload: content.payload,
  };
}

/** Where the last submission of a key stands, for the server that sent it. Null: that key sent nothing. */
export async function feedSubmissionStatus(db: Database, rawKey: unknown): Promise<FeedSubmissionStatus | null> {
  const keyHash = feedKeyHash(checkKey(rawKey));
  const [last] = await db
    .select()
    .from(submissions)
    .where(eq(submissions.keyHash, keyHash))
    .orderBy(desc(submissions.createdAt))
    .limit(1);
  const [live] = await db.select().from(items).where(eq(items.keyHash, keyHash));
  if (!last) return live ? liveStatus(live) : null;
  const isLive = live && live.state === "live";
  return {
    id: last.id,
    state: last.state,
    itemId: live?.id ?? last.itemId,
    note: last.note,
    version: isLive ? live.version : null,
    shareId: isLive ? live.shareId : null,
  };
}

export interface FeedSubmissionReview extends MarketplaceFeedContent {
  id: string;
  state: "pending" | "approved" | "rejected" | "superseded";
  /** The live item this would update, with its version: the reviewer compares. */
  updates: { itemId: string; version: number; name: string } | null;
  fromUrl: string | null;
  note: string | null;
  createdAt: string;
  reviewedAt: string | null;
}

/** The review queue, oldest first: the whole content, for a person to read before it reaches every server. */
export async function listFeedSubmissions(
  db: Database,
  options: { state?: "pending" | "approved" | "rejected" | "superseded"; limit?: number } = {},
): Promise<FeedSubmissionReview[]> {
  const state = options.state ?? "pending";
  const rows = await db
    .select({ submission: submissions, item: items })
    .from(submissions)
    .leftJoin(items, eq(items.id, submissions.itemId))
    .where(eq(submissions.state, state))
    .orderBy(state === "pending" ? asc(submissions.createdAt) : desc(submissions.createdAt))
    .limit(Math.min(Math.max(options.limit ?? 50, 1), 200));
  return rows.map(({ submission: s, item }) => ({
    id: s.id,
    state: s.state,
    kind: s.kind,
    slug: s.slug,
    name: s.name,
    summary: s.summary,
    description: s.description,
    category: s.category,
    tags: s.tags,
    locale: s.locale,
    authorName: s.authorName,
    payload: s.payload,
    updates: item ? { itemId: item.id, version: item.version, name: item.name } : null,
    fromUrl: s.fromUrl,
    note: s.note,
    createdAt: s.createdAt.toISOString(),
    reviewedAt: s.reviewedAt?.toISOString() ?? null,
  }));
}

async function pendingSubmission(tx: Database, id: string) {
  const [row] = await tx.select().from(submissions).where(eq(submissions.id, id)).for("update");
  if (!row) throw new NotFoundError("No submission with this id");
  if (row.state !== "pending") {
    throw new ConflictError("This submission was already reviewed", "marketplace_feed.reviewed", { state: row.state });
  }
  return row;
}

/**
 * Approves a submission: its key's item takes it as its next version (or is made, version 1), and every server that
 * reads the feed offers it at its next read.
 */
export async function approveFeedSubmission(
  db: Database,
  id: string,
  note?: string | null,
): Promise<{ itemId: string; version: number; shareId: string | null }> {
  return db.transaction((tx) => approveIn(tx, id, note));
}

/** The link id an approved submission's item gets: the proposed one unless another item has it, else a new one. */
async function shareIdFor(tx: Database, proposed: string | null, keyHash: string): Promise<string> {
  if (proposed) {
    const [taken] = await tx.select({ keyHash: items.keyHash }).from(items).where(eq(items.shareId, proposed));
    if (!taken || taken.keyHash === keyHash) return proposed;
  }
  return newShareId();
}

async function approveIn(tx: Database, id: string, note: string | null | undefined) {
  const s = await pendingSubmission(tx, id);
  const content = {
    kind: s.kind,
    slug: s.slug,
    name: s.name,
    summary: s.summary,
    description: s.description,
    category: s.category,
    tags: s.tags,
    locale: s.locale,
    authorName: s.authorName,
    payload: s.payload,
  };
  const now = new Date();
  const shareId = await shareIdFor(tx, s.shareId, s.keyHash);
  const [item] = await tx
    .insert(items)
    .values({
      keyHash: s.keyHash,
      ...content,
      releaseHash: s.releaseHash,
      version: 1,
      publishedAt: now,
      shareId,
      unlisted: s.unlisted,
    })
    .onConflictDoUpdate({
      target: items.keyHash,
      set: {
        ...content,
        releaseHash: s.releaseHash,
        version: sql`${items.version} + 1`,
        state: "live",
        withdrawnBy: null,
        // An item made before links had none, and one whose publisher ended its link gets a new one (the old address
        // stays dead); once listed, it stays listed.
        shareId: sql`case when ${items.withdrawnBy} = 'publisher' then excluded.share_id else coalesce(${items.shareId}, excluded.share_id) end`,
        unlisted: sql`${items.unlisted} and excluded.unlisted`,
        updatedAt: now,
      },
    })
    .returning({ id: items.id, version: items.version, shareId: items.shareId });
  if (!item) throw new Error("feed item upsert returned nothing");
  await tx
    .update(submissions)
    .set({ state: "approved", itemId: item.id, note: note?.trim() || null, reviewedAt: now })
    .where(eq(submissions.id, id));
  return { itemId: item.id, version: item.version, shareId: item.shareId };
}

/** Refuses a submission, with what its publisher is told. */
export async function rejectFeedSubmission(db: Database, id: string, note: string): Promise<void> {
  const reason = note.trim();
  if (!reason) throw new ValidationError("Say why, for the publisher", "marketplace_feed.note");
  await db.transaction(async (tx) => {
    await pendingSubmission(tx, id);
    await tx
      .update(submissions)
      .set({ state: "rejected", note: reason.slice(0, 2000), reviewedAt: new Date() })
      .where(eq(submissions.id, id));
  });
}

export interface FeedItemFacts {
  id: string;
  kind: "bot" | "skill";
  slug: string;
  name: string;
  authorName: string;
  version: number;
  state: "live" | "withdrawn";
  /** Reached only through its link, never served in the feed. */
  unlisted: boolean;
  shareId: string | null;
  /** Reports from its page, and the last one's time. */
  reportCount: number;
  reportedAt: string | null;
  publishedAt: string;
  updatedAt: string;
}

/** The feed's items, live and withdrawn, newest first. */
export async function listFeedItems(db: Database): Promise<FeedItemFacts[]> {
  const rows = await db.select().from(items).orderBy(desc(items.updatedAt));
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    slug: r.slug,
    name: r.name,
    authorName: r.authorName,
    version: r.version,
    state: r.state,
    unlisted: r.unlisted,
    shareId: r.shareId,
    reportCount: r.reportCount,
    reportedAt: r.reportedAt?.toISOString() ?? null,
    publishedAt: r.publishedAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }));
}

/** Takes an item out of the feed (or puts a withdrawn one back): servers see its source removed at their next read. */
export async function setFeedItemState(db: Database, id: string, state: "live" | "withdrawn"): Promise<void> {
  const [row] = await db
    .update(items)
    .set({ state, withdrawnBy: state === "withdrawn" ? "operator" : null, updatedAt: new Date() })
    .where(eq(items.id, id))
    .returning({ id: items.id });
  if (!row) throw new NotFoundError("No feed item with this id");
}

/**
 * The publisher ends an item's link with its key (addendum 2026-12-10): an unlisted item leaves at once and comes back
 * when they share it again; a listed one stays in the catalog (only the operator withdraws it). False: nothing to end.
 */
export async function withdrawOwnFeedItem(db: Database, rawKey: unknown): Promise<boolean> {
  const keyHash = feedKeyHash(checkKey(rawKey));
  const rows = await db
    .update(items)
    .set({ state: "withdrawn", withdrawnBy: "publisher", updatedAt: new Date() })
    .where(and(eq(items.keyHash, keyHash), eq(items.state, "live"), eq(items.unlisted, true)))
    .returning({ id: items.id });
  return rows.length > 0;
}

function feedItemOf(r: typeof items.$inferSelect): MarketplaceFeedItem {
  return {
    id: r.id,
    kind: r.kind,
    slug: r.slug,
    name: r.name,
    summary: r.summary,
    description: r.description,
    category: r.category,
    tags: r.tags,
    locale: r.locale,
    authorName: r.authorName,
    payload: r.payload,
    version: r.version,
    releaseHash: r.releaseHash,
    publishedAt: r.publishedAt.toISOString(),
  };
}

/** A live item by its link, listed or not, as its signed link body; null for a link that is wrong or withdrawn. */
export async function feedLinkBody(
  db: Database,
  shareId: string,
  now = new Date(),
): Promise<MarketplaceFeedLinkBody | null> {
  if (!SHARE_ID_PATTERN.test(shareId)) return null;
  const [row] = await db
    .select()
    .from(items)
    .where(and(eq(items.shareId, shareId), eq(items.state, "live")));
  if (!row) return null;
  return {
    format: MARKETPLACE_FEED_FORMAT,
    kind: "link",
    issuedAt: now.toISOString(),
    shareId,
    unlisted: row.unlisted,
    item: feedItemOf(row),
  };
}

/** Somebody reported a live item from its page: counted for the operator, who withdraws it. False: no such item. */
export async function reportFeedItem(db: Database, shareId: string, now = new Date()): Promise<boolean> {
  if (!SHARE_ID_PATTERN.test(shareId)) return false;
  const rows = await db
    .update(items)
    .set({ reportCount: sql`${items.reportCount} + 1`, reportedAt: now })
    .where(and(eq(items.shareId, shareId), eq(items.state, "live")))
    .returning({ id: items.id });
  return rows.length > 0;
}

/** The feed as served: every live item, oldest first, unsigned. */
export async function buildFeedBody(db: Database, now = new Date()): Promise<MarketplaceFeedBody> {
  const rows = await db
    .select()
    .from(items)
    .where(and(eq(items.state, "live"), eq(items.unlisted, false)))
    .orderBy(asc(items.publishedAt));
  const feedItems = rows.map(feedItemOf);
  return {
    format: MARKETPLACE_FEED_FORMAT,
    issuedAt: now.toISOString(),
    revision: feedRevision(feedItems),
    items: feedItems,
  };
}
