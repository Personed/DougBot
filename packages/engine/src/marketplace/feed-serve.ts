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
  releaseHashOf,
} from "./feed";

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
}

export interface FeedSubmissionStatus {
  id: string;
  state: "pending" | "approved" | "rejected" | "superseded";
  itemId: string | null;
  note: string | null;
  /** The live item's version, once one was approved. */
  version: number | null;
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
    if (live && live.state === "live" && live.releaseHash === releaseHash && sameListing(live, content)) {
      // Nothing changed since what the feed serves: nothing to review.
      return { id: live.id, state: "approved", itemId: live.id, note: null, version: live.version } as const;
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
      })
      .returning({ id: submissions.id });
    if (!row) throw new Error("feed submission insert returned nothing");
    // An item a person withdrew comes back only through a person: its next version waits for review.
    if (input.review === "auto" && live?.state !== "withdrawn") {
      const approved = await approveIn(tx, row.id, null);
      return { id: row.id, state: "approved", itemId: approved.itemId, note: null, version: approved.version } as const;
    }
    return { id: row.id, state: "pending", itemId: live?.id ?? null, note: null, version: live?.version ?? null };
  });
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
  if (!last) {
    return live ? { id: live.id, state: "approved", itemId: live.id, note: null, version: live.version } : null;
  }
  return {
    id: last.id,
    state: last.state,
    itemId: live?.id ?? last.itemId,
    note: last.note,
    version: live && live.state === "live" ? live.version : null,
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
): Promise<{ itemId: string; version: number }> {
  return db.transaction((tx) => approveIn(tx, id, note));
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
  const [item] = await tx
    .insert(items)
    .values({ keyHash: s.keyHash, ...content, releaseHash: s.releaseHash, version: 1, publishedAt: now })
    .onConflictDoUpdate({
      target: items.keyHash,
      set: {
        ...content,
        releaseHash: s.releaseHash,
        version: sql`${items.version} + 1`,
        state: "live",
        updatedAt: now,
      },
    })
    .returning({ id: items.id, version: items.version });
  if (!item) throw new Error("feed item upsert returned nothing");
  await tx
    .update(submissions)
    .set({ state: "approved", itemId: item.id, note: note?.trim() || null, reviewedAt: now })
    .where(eq(submissions.id, id));
  return { itemId: item.id, version: item.version };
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
    publishedAt: r.publishedAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  }));
}

/** Takes an item out of the feed (or puts a withdrawn one back): servers see its source removed at their next read. */
export async function setFeedItemState(db: Database, id: string, state: "live" | "withdrawn"): Promise<void> {
  const [row] = await db
    .update(items)
    .set({ state, updatedAt: new Date() })
    .where(eq(items.id, id))
    .returning({ id: items.id });
  if (!row) throw new NotFoundError("No feed item with this id");
}

/** The feed as served: every live item, oldest first, unsigned. */
export async function buildFeedBody(db: Database, now = new Date()): Promise<MarketplaceFeedBody> {
  const rows = await db.select().from(items).where(eq(items.state, "live")).orderBy(asc(items.publishedAt));
  const feedItems: MarketplaceFeedItem[] = rows.map((r) => ({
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
  }));
  return {
    format: MARKETPLACE_FEED_FORMAT,
    issuedAt: now.toISOString(),
    revision: feedRevision(feedItems),
    items: feedItems,
  };
}
