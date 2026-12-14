import type { PortalCard, PortalItem } from "@talos/adapters";
import { and, type Database, eq, inArray, schema, sql } from "@talos/db";

const { artifacts, issues, videoReviews, videoReviewVersions } = schema;

/**
 * The team's own review of a card's post (ADR 9001, addendum 2026-11-18): until the post goes up to the client, what
 * the team decided in Review is the card's latest news, so the schedule, the board and each person's work say it.
 * Read from the reviews, never typed on the card: a review that is approved makes its card read "approved by the team"
 * with nobody moving a thing, and the send from the card then ties the post back to the review.
 */
export type CardReviewStatus = "in_review" | "changes" | "approved";

/**
 * A file of a piece in Review, as the card shows it before the team decides (ADR 9001, addendum 2026-11-23): the
 * current version of each of the card's pieces, so the video or art is on the card while it is still in approval, not
 * only once `approvedOnCard` adds the approved one to its attachments.
 */
export interface CardReviewFile {
  id: string;
  name: string;
  /** Its piece's review: `in_review` while the team looks at it, `changes` sent back, `approved`. */
  status: CardReviewStatus;
  reviewId: string;
}

export interface CardReview {
  /** `in_review`: the team still has to look; `changes`: the team asked for some; `approved`: ready to go up. */
  status: CardReviewStatus;
  /** The review to open: the one still waiting, else the newest approved. */
  reviewId: string;
  /** Of the card's pieces in Review that are not with the client yet, how many the team approved. */
  approved: number;
  total: number;
  /** The current version's files of each of the card's pieces in Review, newest piece first. */
  files: CardReviewFile[];
}

/** A delivery that has the post at the portal or on its way there: the review is the client's from then on. */
const AT_PORTAL = sql`coalesce(${videoReviews.delivery}->>'state', '') not in ('', 'failed')`;

/**
 * Each card's review, by card id, for a workspace's reviews not yet with the client. A review belongs to a card by its
 * own `portal_card`, else through the task it was sent from (`task_id`) or whose conversation it came from (the task's
 * room or its thread), which is how an agent's review is tied to a post (doug-0019 §4). A card already sent (`item`)
 * or finished outside the portal has no review here: the portal's stage is the news then.
 */
export async function cardReviews(
  db: Database,
  orgId: string,
  cards: (Pick<PortalCard, "id" | "item" | "done" | "material"> & { finance?: boolean })[],
): Promise<Map<string, CardReview>> {
  const open = new Set(cards.filter((c) => !c.item && !c.done && !c.material && !c.finance).map((c) => c.id));
  const found = new Map<string, CardReview>();
  if (open.size === 0) return found;
  const rows = await db
    .select({
      id: videoReviews.id,
      status: videoReviews.status,
      version: videoReviews.version,
      updatedAt: videoReviews.updatedAt,
      card: videoReviews.portalCard,
      taskCard: sql<string | null>`${issues.source}->>'cardId'`,
    })
    .from(videoReviews)
    .leftJoin(
      issues,
      and(
        eq(issues.orgId, videoReviews.orgId),
        sql`${issues.source}->>'type' = 'portal'`,
        sql`(${issues.id} = ${videoReviews.taskId}
          or (${videoReviews.taskId} is null and (
            ${issues.conversationChannelId} = ${videoReviews.channelId}
            or (${issues.threadChannelId} = ${videoReviews.channelId} and ${issues.threadRootId} = ${videoReviews.threadId}))))`,
      ),
    )
    .where(
      and(
        eq(videoReviews.orgId, orgId),
        inArray(videoReviews.status, ["in_review", "changes", "approved"]),
        sql`not (${AT_PORTAL})`,
      ),
    );
  const byCard = new Map<string, typeof rows>();
  const seen = new Set<string>();
  for (const row of rows) {
    // A review the join found twice (a task's room and its thread): counted once.
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    const card = row.card ?? row.taskCard;
    if (!card || !open.has(card)) continue;
    byCard.set(card, [...(byCard.get(card) ?? []), row]);
  }
  const newest = (a: { updatedAt: Date }, b: { updatedAt: Date }) => b.updatedAt.getTime() - a.updatedAt.getTime();
  const files = await reviewFiles(db, orgId, [...byCard.values()].flat());
  for (const [card, list] of byCard) {
    list.sort(newest);
    const waiting = list.find((r) => r.status === "in_review");
    const sentBack = list.find((r) => r.status === "changes");
    const approved = list.filter((r) => r.status === "approved");
    // The card is ready only once every piece of it is: one still in Review or sent back holds it.
    const status: CardReviewStatus = waiting ? "in_review" : sentBack ? "changes" : "approved";
    const open = waiting ?? sentBack ?? approved[0];
    if (!open) continue;
    found.set(card, {
      status,
      reviewId: open.id,
      approved: approved.length,
      total: list.length,
      files: list.flatMap((r) =>
        (files.get(r.id) ?? []).map((f) => ({ ...f, status: r.status as CardReviewStatus, reviewId: r.id })),
      ),
    });
  }
  return found;
}

/** The current version's files of each review, by review id: a design's slides in order, else the version's file. */
async function reviewFiles(
  db: Database,
  orgId: string,
  reviews: { id: string; version: number }[],
): Promise<Map<string, { id: string; name: string }[]>> {
  const out = new Map<string, { id: string; name: string }[]>();
  if (reviews.length === 0) return out;
  const versions = await db
    .select({
      reviewId: videoReviewVersions.reviewId,
      version: videoReviewVersions.version,
      artifactId: videoReviewVersions.artifactId,
      pages: videoReviewVersions.pages,
    })
    .from(videoReviewVersions)
    .where(
      inArray(
        videoReviewVersions.reviewId,
        reviews.map((r) => r.id),
      ),
    );
  const current = new Map(reviews.map((r) => [r.id, r.version]));
  const ids = new Map<string, string[]>();
  for (const v of versions) {
    if (current.get(v.reviewId) !== v.version) continue;
    ids.set(v.reviewId, v.pages?.length ? v.pages.map((p) => p.artifactId) : [v.artifactId]);
  }
  const all = [...new Set([...ids.values()].flat())];
  if (all.length === 0) return out;
  const names = new Map(
    (
      await db
        .select({ id: artifacts.id, title: artifacts.title })
        .from(artifacts)
        .where(and(eq(artifacts.orgId, orgId), inArray(artifacts.id, all), sql`${artifacts.deletedAt} is null`))
    ).map((a) => [a.id, a.title]),
  );
  for (const [review, list] of ids) {
    const kept = list.flatMap((id) => {
      const name = names.get(id);
      return name === undefined ? [] : [{ id, name }];
    });
    if (kept.length > 0) out.set(review, kept);
  }
  return out;
}

/**
 * The reviews of the cards that went up since (ADR 9001, addendum 2026-11-18): a person who sent a card the team
 * approved from the schedule or the board sent its approved files, so the approved review is the post's now, as if
 * Review had sent it. It is marked sent with the post, which is what a change the client asks for and the final are
 * read from (doug-0012). Only the card's own review, approved and with no delivery of its own, is marked.
 */
export async function tieSentCards(
  db: Database,
  orgId: string,
  cards: (Pick<PortalCard, "id" | "item" | "task"> & { client?: string })[],
  items?: ReadonlyMap<string, Pick<PortalItem, "video">>,
): Promise<number> {
  const sent = cards.filter((c) => c.item);
  if (sent.length === 0) return 0;
  const rows = await db
    .select({
      id: videoReviews.id,
      card: videoReviews.portalCard,
      taskId: videoReviews.taskId,
      medium: videoReviews.medium,
    })
    .from(videoReviews)
    .where(
      and(
        eq(videoReviews.orgId, orgId),
        eq(videoReviews.status, "approved"),
        sql`${videoReviews.delivery} is null`,
        inArray(
          videoReviews.portalCard,
          sent.map((c) => c.id),
        ),
      ),
    );
  let tied = 0;
  const at = new Date().toISOString();
  for (const row of rows) {
    const card = sent.find((c) => c.id === row.card);
    if (!card?.item) continue;
    // Never mark a video review as sent when the portal item it would tie to has no video (e.g. a stray cover upload).
    if (items && row.medium === "video" && card.client) {
      const post = items.get(`${card.client}/${card.item}`);
      if (post && !post.video) continue;
    }
    const [done] = await db
      .update(videoReviews)
      .set({ delivery: { state: "sent", item: card.item, at, by: "card" } })
      .where(and(eq(videoReviews.id, row.id), sql`${videoReviews.delivery} is null`))
      .returning({ id: videoReviews.id });
    if (done) tied++;
  }
  return tied;
}
