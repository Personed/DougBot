import { randomBytes } from "node:crypto";
import { and, asc, type Database, eq, isNotNull, lt, notInArray, schema, sql } from "@talos/db";
import { recordAudit } from "../audit";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { can, requirePermission } from "../organizations";
import {
  FEED_LIMITS,
  FeedError,
  MARKETPLACE_FEED_PATH,
  type MarketplaceFeedBody,
  type MarketplaceFeedContent,
  type MarketplaceFeedItem,
  openFeed,
  openFeedLink,
} from "./feed";
import {
  buildFeedBody,
  type FeedReview,
  type FeedSubmissionStatus,
  feedLinkBody,
  feedSubmissionStatus,
  receiveFeedSubmission,
  reportFeedItem,
  withdrawOwnFeedItem,
} from "./feed-serve";
import { isBotPayload, isSkillPayload, type MarketplaceDeps, UUID_RE } from "./service";
import { SHARE_ID_PATTERN } from "./share-id";
import { runMarketplaceFeedItemSync } from "./sync";

/**
 * The reading side of the Marketplace feed (docs/adr/doug-0151-marketplace-feed.md): every server reads the catalog
 * TALOS's site serves, checks its signature and keeps a copy its workspaces' Marketplace offers; and sends a
 * workspace's listing there to be reviewed.
 */

const { instanceMarketplaceFeed: state, marketplaceFeedRemote: remote, marketplaceListings: listings } = schema;

/**
 * Where this server's feed comes from: `local` on the server that serves it (its own database, no request), `remote`
 * everywhere else (`MARKETPLACE_FEED_URL`, checked with `publicKey`).
 */
export type MarketplaceFeedSource =
  | { kind: "local"; review?: FeedReview }
  | { kind: "remote"; url: string; publicKey: string; publicUrl?: string; fetch?: typeof fetch };

/** How often the feed is read. A new item shows up within this; a person's "check now" reads it at once. */
export const FEED_READ_EVERY_MS = 60 * 60_000;
/** After a failed read, sooner. */
export const FEED_RETRY_MS = 10 * 60_000;
const FEED_TIMEOUT_MS = 20_000;

export type FeedReadOutcome =
  | "not_due"
  | "unchanged"
  | "updated"
  | "unreachable"
  | "bad_signature"
  | "invalid"
  | "stale";

/** Claims this replica's turn to read the feed: the due time moves on first, so replicas never read it together. */
async function claimRead(db: Database, now: Date, force: boolean) {
  await db.insert(state).values({ id: 1, dueAt: now }).onConflictDoNothing();
  const next = new Date(now.getTime() + FEED_READ_EVERY_MS);
  const [row] = await db
    .update(state)
    .set({ dueAt: next })
    .where(force ? eq(state.id, 1) : and(eq(state.id, 1), sql`${state.dueAt} <= ${now.toISOString()}::timestamptz`))
    .returning();
  return row ?? null;
}

async function fetchFeed(source: Extract<MarketplaceFeedSource, { kind: "remote" }>): Promise<MarketplaceFeedBody> {
  const doFetch = source.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(`${source.url}/api${MARKETPLACE_FEED_PATH}/feed`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    });
  } catch {
    throw new FeedError("unreachable");
  }
  if (!res.ok) throw new FeedError("unreachable");
  const text = await res.text();
  if (text.length > FEED_LIMITS.feedBytes) throw new FeedError("invalid");
  let signed: unknown;
  try {
    signed = JSON.parse(text);
  } catch {
    throw new FeedError("invalid");
  }
  return openFeed(signed, source.publicKey);
}

/**
 * Reads the feed when it is due (`force`: now), keeps its items as this server's copy and brings each changed item's
 * new version to what was installed from it with automatic updates. A feed signed before the last one read is refused
 * (`stale`): nobody puts back an older catalog. Never throws: what went wrong is the outcome, kept as `lastError`.
 */
export async function refreshMarketplaceFeed(
  deps: MarketplaceDeps,
  source: MarketplaceFeedSource,
  options: { force?: boolean; now?: Date } = {},
): Promise<{ outcome: FeedReadOutcome; items?: number; synced?: number }> {
  const { db } = deps;
  const now = options.now ?? new Date();
  const claimed = await claimRead(db, now, options.force ?? false);
  if (!claimed) return { outcome: "not_due" };

  let body: MarketplaceFeedBody;
  try {
    body = source.kind === "local" ? await buildFeedBody(db, now) : await fetchFeed(source);
  } catch (error) {
    const word = error instanceof FeedError ? (error.word as FeedReadOutcome) : "unreachable";
    await db
      .update(state)
      .set({ lastError: word, dueAt: new Date(now.getTime() + FEED_RETRY_MS) })
      .where(eq(state.id, 1));
    return { outcome: word };
  }

  const issuedAt = new Date(body.issuedAt);
  if (claimed.issuedAt && issuedAt < claimed.issuedAt) {
    await db.update(state).set({ lastError: "stale" }).where(eq(state.id, 1));
    return { outcome: "stale" };
  }
  if (claimed.revision === body.revision) {
    await db.update(state).set({ fetchedAt: now, issuedAt, lastError: null }).where(eq(state.id, 1));
    await checkSubmissions(db, source, now);
    await refreshSharedFeedItems(deps, source, now);
    return { outcome: "unchanged", items: body.items.length };
  }

  const changed: string[] = [];
  await db.transaction(async (tx) => {
    const before = new Map(
      (await tx.select({ id: remote.id, version: remote.version, releaseHash: remote.releaseHash }).from(remote)).map(
        (r) => [r.id, r],
      ),
    );
    const ids = body.items.map((i) => i.id);
    // What came through a link alone isn't in the feed: it is read again by itself (`refreshSharedFeedItems`).
    const listed = eq(remote.unlisted, false);
    await tx.delete(remote).where(ids.length > 0 ? and(listed, notInArray(remote.id, ids)) : listed);
    for (const item of body.items) {
      const values = {
        kind: item.kind,
        slug: item.slug,
        name: item.name,
        summary: item.summary,
        description: item.description,
        category: item.category,
        tags: item.tags,
        locale: item.locale,
        authorName: item.authorName,
        payload: item.payload,
        version: item.version,
        releaseHash: item.releaseHash,
        publishedAt: new Date(item.publishedAt),
        fetchedAt: now,
        unlisted: false,
      };
      await tx
        .insert(remote)
        .values({ id: item.id, ...values })
        .onConflictDoUpdate({ target: remote.id, set: values });
      const was = before.get(item.id);
      if (was && (was.version !== item.version || was.releaseHash !== item.releaseHash)) changed.push(item.id);
    }
    await tx
      .update(state)
      .set({ revision: body.revision, issuedAt, fetchedAt: now, lastError: null })
      .where(eq(state.id, 1));
  });

  let synced = 0;
  for (const id of changed) {
    const res = await runMarketplaceFeedItemSync(deps, id);
    synced += res.syncedAgents + res.syncedSkills;
  }
  await checkSubmissions(db, source, now);
  synced += await refreshSharedFeedItems(deps, source, now);
  return { outcome: "updated", items: body.items.length, synced };
}

/** Link items read again at most this many per read of the feed, the oldest first. */
const SHARED_ITEMS_PER_READ = 100;

/**
 * One item through its public link (docs/adr/doug-0151-marketplace-feed.md, addendum 2026-12-10), checked with the
 * feed's key: listed or not. Null for a link that is wrong or withdrawn; throws `FeedError` when the feed can't be
 * read or answers wrongly.
 */
export async function fetchSharedFeedItem(
  db: Database,
  source: MarketplaceFeedSource,
  shareId: string,
  now = new Date(),
): Promise<{ item: MarketplaceFeedItem; unlisted: boolean } | null> {
  if (!SHARE_ID_PATTERN.test(shareId)) return null;
  if (source.kind === "local") {
    const body = await feedLinkBody(db, shareId, now);
    return body ? { item: body.item, unlisted: body.unlisted } : null;
  }
  let res: Response;
  try {
    res = await (source.fetch ?? fetch)(`${source.url}/api${MARKETPLACE_FEED_PATH}/links/${shareId}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    });
  } catch {
    throw new FeedError("unreachable");
  }
  if (res.status === 404) return null;
  if (!res.ok) throw new FeedError("unreachable");
  const text = await res.text();
  if (text.length > FEED_LIMITS.submissionBytes * 2) throw new FeedError("invalid");
  let signed: unknown;
  try {
    signed = JSON.parse(text);
  } catch {
    throw new FeedError("invalid");
  }
  const body = openFeedLink(signed, source.publicKey, shareId);
  return { item: body.item, unlisted: body.unlisted };
}

/**
 * Keeps an item read through its link as this server's copy, so it can be added and kept up to date like any feed
 * item. A copy the feed itself lists stays listed. Returns whether its version changed.
 */
export async function keepSharedFeedItem(
  db: Database,
  shared: { item: MarketplaceFeedItem; unlisted: boolean },
  shareId: string,
  now = new Date(),
): Promise<boolean> {
  const { item } = shared;
  const [was] = await db
    .select({ version: remote.version, releaseHash: remote.releaseHash })
    .from(remote)
    .where(eq(remote.id, item.id));
  const values = {
    kind: item.kind,
    slug: item.slug,
    name: item.name,
    summary: item.summary,
    description: item.description,
    category: item.category,
    tags: item.tags,
    locale: item.locale,
    authorName: item.authorName,
    payload: item.payload,
    version: item.version,
    releaseHash: item.releaseHash,
    publishedAt: new Date(item.publishedAt),
    fetchedAt: now,
    shareId,
  };
  await db
    .insert(remote)
    .values({ id: item.id, ...values, unlisted: true })
    .onConflictDoUpdate({ target: remote.id, set: values });
  return Boolean(was && (was.version !== item.version || was.releaseHash !== item.releaseHash));
}

/**
 * The link items this server keeps, read again once per feed read: a new version reaches what was added from it with
 * automatic updates, a withdrawn one leaves (what came from it reads its source removed). Never throws.
 */
export async function refreshSharedFeedItems(
  deps: MarketplaceDeps,
  source: MarketplaceFeedSource,
  now = new Date(),
): Promise<number> {
  const { db } = deps;
  const due = await db
    .select({ id: remote.id, shareId: remote.shareId })
    .from(remote)
    .where(
      and(
        eq(remote.unlisted, true),
        lt(remote.fetchedAt, new Date(now.getTime() - FEED_READ_EVERY_MS + FEED_RETRY_MS)),
      ),
    )
    .orderBy(asc(remote.fetchedAt))
    .limit(SHARED_ITEMS_PER_READ);
  let synced = 0;
  for (const row of due) {
    try {
      const shared = row.shareId ? await fetchSharedFeedItem(db, source, row.shareId, now) : null;
      if (!shared || shared.item.id !== row.id) {
        await db.delete(remote).where(and(eq(remote.id, row.id), eq(remote.unlisted, true)));
        continue;
      }
      if (await keepSharedFeedItem(db, shared, row.shareId as string, now)) {
        const res = await runMarketplaceFeedItemSync(deps, row.id);
        synced += res.syncedAgents + res.syncedSkills;
      }
    } catch {
      // The feed couldn't be read: asked again at the next read.
    }
  }
  return synced;
}

/** Ends a listing's link on the feed's site, with its key. */
export async function withdrawSharedFeedItem(db: Database, source: MarketplaceFeedSource, key: string): Promise<void> {
  if (source.kind === "local") {
    await withdrawOwnFeedItem(db, key);
    return;
  }
  let res: Response;
  try {
    res = await (source.fetch ?? fetch)(`${source.url}/api${MARKETPLACE_FEED_PATH}/submissions/withdraw`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ key }),
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    });
  } catch {
    throw new ValidationError("The Marketplace couldn't be reached: try again later", "marketplace_feed.unreachable");
  }
  if (!res.ok && res.status !== 404) {
    throw new ValidationError("The Marketplace couldn't be reached: try again later", "marketplace_feed.unreachable");
  }
}

/** Tells the feed's site somebody reported an item from its page. False: the feed knows no such link. */
export async function reportSharedFeedItem(
  db: Database,
  source: MarketplaceFeedSource,
  shareId: string,
): Promise<boolean> {
  if (source.kind === "local") return reportFeedItem(db, shareId);
  try {
    const res = await (source.fetch ?? fetch)(`${source.url}/api${MARKETPLACE_FEED_PATH}/links/${shareId}/report`, {
      method: "POST",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** Makes the feed due now: the workers read it at their next look (after a review on the server that serves it). */
export async function feedReadSoon(db: Database, now = new Date()) {
  await db
    .insert(state)
    .values({ id: 1, dueAt: now })
    .onConflictDoUpdate({ target: state.id, set: { dueAt: now } });
}

/** What this server knows of the feed, for its people. */
export async function marketplaceFeedState(db: Database) {
  const [row] = await db.select().from(state).where(eq(state.id, 1));
  return {
    fetchedAt: row?.fetchedAt?.toISOString() ?? null,
    lastError: row?.lastError ?? null,
  };
}

async function askStatus(
  source: MarketplaceFeedSource,
  db: Database,
  key: string,
): Promise<FeedSubmissionStatus | null> {
  if (source.kind === "local") return feedSubmissionStatus(db, key);
  const res = await (source.fetch ?? fetch)(`${source.url}/api${MARKETPLACE_FEED_PATH}/submissions/status`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ key }),
    signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`feed status ${res.status}`);
  return statusOf(await res.json());
}

const STATES = new Set(["pending", "approved", "rejected", "superseded"]);

/** What the feed's server answered, only as the shape it should have. */
function statusOf(raw: unknown): FeedSubmissionStatus {
  const s = (raw ?? {}) as Record<string, unknown>;
  if (typeof s.id !== "string" || typeof s.state !== "string" || !STATES.has(s.state)) {
    throw new Error("feed status: unexpected answer");
  }
  return {
    id: s.id.slice(0, 64),
    state: s.state as FeedSubmissionStatus["state"],
    itemId: typeof s.itemId === "string" ? s.itemId.slice(0, 64) : null,
    note: typeof s.note === "string" ? s.note.slice(0, 2000) : null,
    version: typeof s.version === "number" ? s.version : null,
    shareId: typeof s.shareId === "string" && SHARE_ID_PATTERN.test(s.shareId) ? s.shareId : null,
  };
}

const EMPTY_SUBMISSION: schema.MarketplaceFeedSubmissionState = {
  id: "",
  state: "superseded",
  version: 0,
  itemId: null,
  note: null,
  sentAt: "",
  checkedAt: "",
};

/** Listings whose submission waits for review hear how it went. */
async function checkSubmissions(db: Database, source: MarketplaceFeedSource, now: Date) {
  const waiting = await db
    .select({ id: listings.id, feedKey: listings.feedKey, feedSubmission: listings.feedSubmission })
    .from(listings)
    .where(and(isNotNull(listings.feedKey), sql`${listings.feedSubmission}->>'state' = 'pending'`))
    .limit(50);
  for (const row of waiting) {
    if (!row.feedKey || !row.feedSubmission) continue;
    try {
      const status = await askStatus(source, db, row.feedKey);
      if (!status) continue;
      await db
        .update(listings)
        .set({
          feedSubmission: {
            ...row.feedSubmission,
            id: status.id,
            state: status.state,
            itemId: status.itemId,
            note: status.note,
            checkedAt: now.toISOString(),
            ...(status.shareId ? { shareId: status.shareId } : {}),
          },
        })
        .where(eq(listings.id, row.id));
    } catch {
      // Asked again at the next read.
    }
  }
}

/**
 * Sends a workspace's listing to the Marketplace feed, to be reviewed and then offered on every server that reads the
 * feed. Its publisher or whoever manages agents; the listing's key is made on its first send and goes with every later
 * version (`MARKETPLACE_FEED_SUBMIT_JOB` sends those). `actorId` null: the job, already allowed.
 */
export async function submitListingToFeed(
  deps: Pick<MarketplaceDeps, "db">,
  source: MarketplaceFeedSource | null,
  actorId: string | null,
  orgId: string,
  listingId: string,
  now = new Date(),
  options: { unlisted?: boolean; shareId?: string | null } = {},
): Promise<schema.MarketplaceFeedSubmissionState> {
  const { db } = deps;
  if (!source) throw new ValidationError("This server reads no Marketplace feed", "marketplace_feed.off");
  if (!UUID_RE.test(listingId)) throw new NotFoundError("Marketplace listing not found");
  const membership = actorId ? await requirePermission(db, actorId, orgId, "read") : null;
  const [listing] = await db
    .select()
    .from(listings)
    .where(and(eq(listings.id, listingId), eq(listings.orgId, orgId)));
  if (!listing) throw new NotFoundError("Marketplace listing not found");
  // The job sends later versions only of what is on the feed: a link ended (no submission left) sends nothing.
  if (!actorId && !listing.feedSubmission) return { ...EMPTY_SUBMISSION, sentAt: now.toISOString() };
  if (actorId && membership && !can(membership, "manage_agents") && listing.createdByUserId !== actorId) {
    throw new ForbiddenError("Only the publisher or an agent manager can send this listing");
  }
  const payload = listing.payload;
  if (!(listing.kind === "bot" ? isBotPayload(payload) : isSkillPayload(payload))) {
    throw new ValidationError("This listing can't be sent", "marketplace_feed.invalid");
  }

  const key = listing.feedKey ?? randomBytes(32).toString("base64url");
  if (!listing.feedKey) {
    await db.update(listings).set({ feedKey: key }).where(eq(listings.id, listing.id));
  }
  const content: MarketplaceFeedContent = {
    kind: listing.kind,
    slug: listing.slug,
    name: listing.name,
    summary: listing.summary,
    description: listing.description,
    category: listing.category,
    tags: listing.tags,
    locale: null,
    authorName: listing.authorName,
    payload,
  };

  // Once in the catalog, a listing stays there; a link alone until someone sends it to the catalog.
  const wasUnlisted = listing.feedSubmission ? listing.feedSubmission.unlisted === true : true;
  const unlisted = options.unlisted ?? (listing.feedSubmission?.unlisted === true && wasUnlisted);
  const sendUnlisted = unlisted && wasUnlisted;
  const proposedShareId = options.shareId ?? listing.shareId ?? null;

  let status: FeedSubmissionStatus;
  if (source.kind === "local") {
    status = await receiveFeedSubmission(db, {
      key,
      content,
      fromUrl: null,
      review: source.review,
      unlisted: sendUnlisted,
      shareId: proposedShareId,
    });
  } else {
    let res: Response;
    try {
      res = await (source.fetch ?? fetch)(`${source.url}/api${MARKETPLACE_FEED_PATH}/submissions`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          key,
          content,
          fromUrl: source.publicUrl ?? null,
          unlisted: sendUnlisted,
          shareId: proposedShareId,
        }),
        signal: AbortSignal.timeout(FEED_TIMEOUT_MS),
      });
    } catch {
      throw new ValidationError(
        "The Marketplace feed couldn't be reached: try again later",
        "marketplace_feed.unreachable",
      );
    }
    if (!res.ok) {
      const error = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
      const code = error?.error?.code;
      throw new ValidationError(
        error?.error?.message ?? "The Marketplace feed refused this listing",
        code?.startsWith("marketplace") ? code : "marketplace_feed.refused",
      );
    }
    try {
      status = statusOf(await res.json());
    } catch {
      throw new ValidationError("The Marketplace feed answered unexpectedly", "marketplace_feed.unreachable");
    }
  }

  const submission: schema.MarketplaceFeedSubmissionState = {
    id: status.id,
    state: status.state,
    version: listing.version,
    itemId: status.itemId,
    note: status.note,
    sentAt: now.toISOString(),
    checkedAt: now.toISOString(),
    unlisted: sendUnlisted,
    shareId: status.shareId ?? listing.feedSubmission?.shareId ?? null,
  };
  await db.update(listings).set({ feedSubmission: submission }).where(eq(listings.id, listing.id));
  // Live at once: this server's own Marketplace shows it at the workers' next look, not an hour later.
  if (status.state === "approved") await feedReadSoon(db, now);
  await recordAudit(db, {
    orgId,
    actor: actorId ? { type: "person", id: actorId } : { type: "system", id: "marketplace.feed_submit" },
    action: "marketplace.feed_submitted",
    target: { type: "marketplace_listing", id: listing.id },
    details: {
      kind: listing.kind,
      slug: listing.slug,
      version: listing.version,
      state: status.state,
      unlisted: sendUnlisted,
    },
  });
  return submission;
}
