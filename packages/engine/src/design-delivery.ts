import type { ApprovalPortal, PortalCard } from "@talos/adapters";
import { and, type Database, desc, eq, inArray, isNull, or, schema, sql } from "@talos/db";
import { enqueue } from "./outbox";
import { isPortalVideoName } from "./portal-send-verify";
import type { VideoReviewDeps } from "./video-reviews";

const { artifacts, artifactVersions, issues, portalClientSettings, users, videoReviews, videoReviewVersions } = schema;

/*
 * What follows "Aprovar" on a design piece (docs/adr/doug-0010-design-review.md §8, as amended by
 * docs/adr/doug-0162-manual-client-approval-upload.md): the approved slides, cover and caption are saved on the piece's
 * Gestão card. Nothing goes to the client's approval portal on its own: a person uploads the card, by its button or
 * asking in the chat. Each client still says, on its own page in the Portal, what an upload means for it (`portal`,
 * the client approves it there, or `direct`, the team's approval is the last one).
 *
 * A cover approved for a reel is the reel's cover: it goes on the card and on the video's review, never anywhere as a
 * standalone image.
 */

export const AFTER_APPROVE = ["portal", "direct"] as const;
export type AfterApprove = (typeof AFTER_APPROVE)[number];
export const DESIGN_DELIVER_JOB = "design_review.deliver";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COVER_WORD = /\b(capa|cover|thumb(?:nail)?)\b/i;
const VIDEO_WORD = /\b(reel|reels|v[ií]deo|videos?)\b/i;

export type DesignDelivery = {
  state: "sending" | "sent" | "scheduled" | "approved" | "failed";
  job?: string;
  item?: string | null;
  link?: string | null;
  when?: string | null;
  error?: string;
  at: string;
};

/** Whether a review's title (optionally with its card's title) explicitly names a cover/thumbnail of a reel or video. */
export function isReelCoverTitle(reviewTitle: string, cardTitle?: string | null): boolean {
  if (!COVER_WORD.test(reviewTitle)) return false;
  return VIDEO_WORD.test(reviewTitle) || (Boolean(cardTitle) && VIDEO_WORD.test(cardTitle ?? ""));
}

/** What an approval means for each client the team set; one not listed goes to the client (`portal`). */
export async function portalClientSettingsOf(db: Database, orgId: string) {
  return db
    .select({ client: portalClientSettings.client, afterApprove: portalClientSettings.afterApprove })
    .from(portalClientSettings)
    .where(eq(portalClientSettings.orgId, orgId));
}

export async function afterApproveOf(db: Database, orgId: string, client: string): Promise<AfterApprove> {
  const [row] = await db
    .select({ afterApprove: portalClientSettings.afterApprove })
    .from(portalClientSettings)
    .where(and(eq(portalClientSettings.orgId, orgId), eq(portalClientSettings.client, client)));
  return row?.afterApprove === "direct" ? "direct" : "portal";
}

export async function setAfterApprove(
  db: Database,
  orgId: string,
  client: string,
  value: AfterApprove,
  userId: string,
) {
  await db
    .insert(portalClientSettings)
    .values({ orgId, client, afterApprove: value, updatedBy: userId })
    .onConflictDoUpdate({
      target: [portalClientSettings.orgId, portalClientSettings.client],
      set: { afterApprove: value, updatedBy: userId, updatedAt: new Date() },
    });
}

/**
 * The portal's client and card a piece belongs to, from the task the agent names (`#125`): a portal task carries
 * both (ADR 9001 §11). A task of another kind, or none: only `client` when given.
 */
export async function portalPlaceOf(
  db: Database,
  orgId: string,
  input: { task?: string | number; client?: string },
): Promise<{ client: string | null; card: string | null }> {
  const number = typeof input.task === "number" ? input.task : Number(String(input.task ?? "").replace(/^#/, ""));
  if (Number.isInteger(number) && number > 0) {
    const [task] = await db
      .select({ source: issues.source })
      .from(issues)
      .where(and(eq(issues.orgId, orgId), eq(issues.number, number)));
    const source = (task?.source ?? {}) as { type?: string; client?: string; cardId?: string };
    if (source.type === "portal" && source.client) return { client: source.client, card: source.cardId ?? null };
  }
  const client = input.client?.trim().toLowerCase();
  return { client: client || null, card: null };
}

/**
 * Resolves the portal client, card id and card object linked to a review (either directly via `portal_card` or
 * through `task_id`'s portal issue source).
 */
async function resolveCardRef(
  db: Database,
  portal: ApprovalPortal | null | undefined,
  review: { orgId: string; portalClient: string | null; portalCard: string | null; taskId: string | null },
): Promise<{ client: string | null; cardId: string | null; taskId: string | null; card: PortalCard | null }> {
  let client = review.portalClient;
  let cardId = review.portalCard;
  let taskId = review.taskId;
  if (!cardId && taskId) {
    const [task] = await db
      .select({ source: issues.source })
      .from(issues)
      .where(and(eq(issues.orgId, review.orgId), eq(issues.id, taskId)));
    const source = (task?.source ?? {}) as { type?: string; client?: string; cardId?: string };
    if (source.type === "portal" && source.cardId) {
      cardId = source.cardId;
      client ??= source.client ?? null;
    }
  }
  let card: PortalCard | null = null;
  if (portal && client && cardId && typeof portal.cards === "function") {
    const cards = await portal.cards(client).catch(() => []);
    card = cards.find((c) => c.id === cardId) ?? null;
  }
  if (!taskId && card?.task) taskId = card.task;
  if (!taskId && cardId) {
    const [task] = await db
      .select({ id: issues.id })
      .from(issues)
      .where(
        and(
          eq(issues.orgId, review.orgId),
          sql`${issues.source}->>'type' = 'portal'`,
          sql`${issues.source}->>'cardId' = ${cardId}`,
        ),
      )
      .limit(1);
    if (task) taskId = task.id;
  }
  return { client, cardId, taskId, card };
}

/**
 * The caption the post's card at the portal holds: what goes up with a send that names no caption of its own (a
 * post's caption is written on its card, ADR 9001 §11). The card is the review's own, else the card of the task it
 * delivers. Best effort: a portal that doesn't answer, or a card gone, is no caption.
 */
export async function cardCaptionOf(
  db: Database,
  portal: ApprovalPortal | null | undefined,
  review: { orgId: string; portalClient: string | null; portalCard: string | null; taskId: string | null },
): Promise<string> {
  if (!portal) return "";
  const { card } = await resolveCardRef(db, portal, review);
  return (card?.caption ?? "").trim();
}

export interface CardVideoMatch {
  artifactId: string;
  name: string;
  reviewId?: string;
}

export type DesignDeliveryPlan =
  | {
      kind: "reel_with_video";
      client: string;
      cardId: string | null;
      card: PortalCard | null;
      video: CardVideoMatch;
    }
  | {
      kind: "reel_cover_no_video";
      client: string;
      cardId: string | null;
      card: PortalCard | null;
    }
  | {
      kind: "carousel" | "image";
      client: string;
      cardId: string | null;
      card: PortalCard | null;
    };

/**
 * Inspects a design review and its linked portal card/video reviews to decide how approval should deliver it:
 * - A reel cover whose card has a video -> `reel_with_video` (sends as `reel` with video + cover + card caption).
 * - A reel cover (or any design piece on a reel card) whose card has no video -> `reel_cover_no_video` (keeps cover
 *   on the card, never sends a loose image).
 * - Otherwise -> `carousel` (> 1 slide) or `image` (1 slide).
 */
export async function inspectDesignDelivery(
  deps: { db: Database; portal: ApprovalPortal | null | undefined },
  review: {
    id: string;
    orgId: string;
    title: string;
    portalClient: string | null;
    portalCard: string | null;
    taskId: string | null;
  },
  pagesCount: number,
): Promise<DesignDeliveryPlan | null> {
  const { client, cardId, taskId, card } = await resolveCardRef(deps.db, deps.portal, review);
  if (!client) return null;

  // Find video reviews linked to the same card or task.
  const matchClauses = [];
  if (cardId) matchClauses.push(eq(videoReviews.portalCard, cardId));
  if (taskId && UUID_RE.test(taskId)) matchClauses.push(eq(videoReviews.taskId, taskId));
  const relatedVideos =
    matchClauses.length > 0
      ? await deps.db
          .select({
            id: videoReviews.id,
            status: videoReviews.status,
            version: videoReviews.version,
          })
          .from(videoReviews)
          .where(
            and(
              eq(videoReviews.orgId, review.orgId),
              eq(videoReviews.medium, "video"),
              matchClauses.length === 1 ? matchClauses[0] : or(...matchClauses),
            ),
          )
          .orderBy(desc(videoReviews.decidedAt), desc(videoReviews.updatedAt))
      : [];

  // Look up current version artifacts for approved video reviews on this card/task.
  const approvedVideos = relatedVideos.filter((r) => r.status === "approved");
  const approvedVersionByReview = new Map<string, string>();
  if (approvedVideos.length > 0) {
    const vRows = await deps.db
      .select({
        reviewId: videoReviewVersions.reviewId,
        version: videoReviewVersions.version,
        artifactId: videoReviewVersions.artifactId,
      })
      .from(videoReviewVersions)
      .where(
        inArray(
          videoReviewVersions.reviewId,
          approvedVideos.map((r) => r.id),
        ),
      );
    for (const r of approvedVideos) {
      const v = vRows.find((row) => row.reviewId === r.id && row.version === r.version);
      if (v) approvedVersionByReview.set(r.id, v.artifactId);
    }
  }

  // Inspect files already attached to the card to find any video artifact (even if `card.type` was left as `image`).
  const cardFiles = Array.isArray(card?.files) ? card.files : [];
  const cardUuidIds = cardFiles.map((f) => f.id).filter((id) => UUID_RE.test(id));
  const allCandidateArtifactIds = [...new Set([...cardUuidIds, ...approvedVersionByReview.values()])].filter((id) =>
    UUID_RE.test(id),
  );

  const artifactInfo = new Map<string, { title: string; fileName: string | null; contentType: string | null }>();
  if (allCandidateArtifactIds.length > 0) {
    const rows = await deps.db
      .select({
        id: artifacts.id,
        title: artifacts.title,
        fileName: artifactVersions.fileName,
        contentType: artifactVersions.contentType,
      })
      .from(artifacts)
      .innerJoin(
        artifactVersions,
        and(eq(artifactVersions.artifactId, artifacts.id), eq(artifactVersions.version, artifacts.currentVersion)),
      )
      .where(
        and(
          eq(artifacts.orgId, review.orgId),
          inArray(artifacts.id, allCandidateArtifactIds),
          isNull(artifacts.deletedAt),
        ),
      );
    for (const row of rows) {
      artifactInfo.set(row.id, { title: row.title, fileName: row.fileName, contentType: row.contentType });
    }
  }

  const isVideoCardFile = (f: { id: string; name: string }) => {
    const info = artifactInfo.get(f.id);
    if (UUID_RE.test(f.id) && !info) return false;
    if (info?.contentType?.startsWith("video/")) return true;
    return isPortalVideoName(info?.fileName ?? f.name);
  };

  let video: CardVideoMatch | null = null;
  // Priority 1: video file attached directly on the card (preferring the newest approved video review's file if present).
  const cardVideoFiles = cardFiles.filter(isVideoCardFile);
  if (cardVideoFiles.length > 0) {
    let picked = cardVideoFiles[0] as { id: string; name: string };
    let matchedReviewId: string | undefined;
    for (const r of approvedVideos) {
      const approvedArtId = approvedVersionByReview.get(r.id);
      const hit = approvedArtId ? cardVideoFiles.find((f) => f.id === approvedArtId) : undefined;
      if (hit) {
        picked = hit;
        matchedReviewId = r.id;
        break;
      }
    }
    const info = artifactInfo.get(picked.id);
    video = {
      artifactId: picked.id,
      name: info?.fileName || picked.name || info?.title || "video.mp4",
      reviewId: matchedReviewId,
    };
  }
  // Priority 2: an approved video review on the same card/task whose artifact still exists.
  if (!video) {
    for (const r of approvedVideos) {
      const artId = approvedVersionByReview.get(r.id);
      const info = artId ? artifactInfo.get(artId) : undefined;
      if (artId && info) {
        video = {
          artifactId: artId,
          name: info.fileName || info.title || "video.mp4",
          reviewId: r.id,
        };
        break;
      }
    }
  }

  const isSingleCover =
    pagesCount === 1 &&
    (card?.type === "reel" ||
      Boolean(video) ||
      relatedVideos.length > 0 ||
      isReelCoverTitle(review.title, card?.title));

  if (isSingleCover) {
    if (video) {
      return { kind: "reel_with_video", client, cardId, card, video };
    }
    return { kind: "reel_cover_no_video", client, cardId, card };
  }

  // A reel card never auto-publishes multiple cover options as a carousel either.
  if (card?.type === "reel" && pagesCount > 1) {
    return { kind: "reel_cover_no_video", client, cardId, card };
  }

  return {
    kind: pagesCount > 1 ? "carousel" : "image",
    client,
    cardId,
    card,
  };
}

/** A video file on a portal card, by its file name. */
const VIDEO_FILE_NAME = /\.(mp4|m4v|mov|webm|mkv)$/i;
/** A single-slide design piece explicitly titled as a reel/video cover (defense in depth when no card is linked). */
const VIDEO_COVER_TITLE = /\bcapa\s+(d[eo]\s+)?(reel|v[ií]deo)\b|\b(reel|video)\s+cover\b/i;

export type DesignDeliverSkip = "video_post" | "already_sent";

type DesignReviewRef = {
  orgId: string;
  title: string;
  portalClient: string | null;
  portalCard: string | null;
  taskId: string | null;
};

async function resolveCardAndTask(db: Database, review: DesignReviewRef) {
  let client = review.portalClient;
  let cardId = review.portalCard;
  let taskId = review.taskId;
  if (!cardId && taskId) {
    const [task] = await db
      .select({ source: issues.source })
      .from(issues)
      .where(and(eq(issues.orgId, review.orgId), eq(issues.id, taskId)));
    const source = (task?.source ?? {}) as { type?: string; client?: string; cardId?: string };
    if (source.type === "portal" && source.cardId) {
      cardId = source.cardId;
      client ??= source.client ?? null;
    }
  } else if (cardId && !taskId) {
    const [task] = await db
      .select({ id: issues.id })
      .from(issues)
      .where(
        and(
          eq(issues.orgId, review.orgId),
          sql`${issues.source}->>'type' = 'portal'`,
          sql`${issues.source}->>'cardId' = ${cardId}`,
        ),
      )
      .limit(1);
    taskId = task?.id ?? null;
  }
  return { client, cardId, taskId };
}

async function relatedVideoReviews(db: Database, orgId: string, cardId: string | null, taskId: string | null) {
  const match =
    cardId && taskId
      ? or(eq(videoReviews.portalCard, cardId), eq(videoReviews.taskId, taskId))
      : cardId
        ? eq(videoReviews.portalCard, cardId)
        : taskId
          ? eq(videoReviews.taskId, taskId)
          : null;
  if (!match) return [];
  return db
    .select({
      id: videoReviews.id,
      post: videoReviews.post,
      delivery: videoReviews.delivery,
    })
    .from(videoReviews)
    .where(and(eq(videoReviews.orgId, orgId), eq(videoReviews.medium, "video"), match));
}

async function hasVideoArtifact(db: Database, orgId: string, files: readonly { id: string; name: string }[]) {
  if (files.some((f) => VIDEO_FILE_NAME.test(f.name))) return true;
  const ids = files.map((f) => f.id).filter((id) => UUID_RE.test(id));
  if (ids.length === 0) return false;
  const rows = await db
    .select({ contentType: artifactVersions.contentType, fileName: artifactVersions.fileName })
    .from(artifacts)
    .innerJoin(
      artifactVersions,
      and(eq(artifactVersions.artifactId, artifacts.id), eq(artifactVersions.version, artifacts.currentVersion)),
    )
    .where(and(eq(artifacts.orgId, orgId), inArray(artifacts.id, ids), isNull(artifacts.deletedAt)));
  return rows.some((r) => r.contentType.startsWith("video/") || VIDEO_FILE_NAME.test(r.fileName ?? ""));
}

/**
 * Why an approved design piece must NOT auto-upload to the portal as a standalone image/carousel post:
 * - `"video_post"`: it is a cover for a reel/video post (a reel card, a card with a video review or video file, or a
 *   1-slide piece titled as a reel/video cover). Uploading it alone would create an image post without the video and
 *   bind `card.item`, hiding the card on the board.
 * - `"already_sent"`: the card already went to the portal (`card.item` is set).
 */
export async function designDeliverSkipReason(
  db: Database,
  portal: ApprovalPortal | null | undefined,
  review: DesignReviewRef,
  pageCount: number,
  opts?: { strictPortal?: boolean },
): Promise<DesignDeliverSkip | null> {
  const { client, cardId, taskId } = await resolveCardAndTask(db, review);
  const videos = await relatedVideoReviews(db, review.orgId, cardId, taskId);
  if (videos.length > 0) return "video_post";

  if (portal && client && cardId) {
    const cards = opts?.strictPortal ? await portal.cards(client) : await portal.cards(client).catch(() => null);
    const card = cards?.find((c) => c.id === cardId);
    if (card) {
      // Portals that support in-place replacement via archiveItem handle re-sends on an existing post directly
      // (updating it to a new version or refusing with an explanation once the client approved).
      if (card.item && !portal.archiveItem) return "already_sent";
      if (card.type === "reel") return "video_post";
      if (await hasVideoArtifact(db, review.orgId, card.files ?? [])) return "video_post";
    }
  }

  if (pageCount === 1 && VIDEO_COVER_TITLE.test(review.title)) return "video_post";
  return null;
}

/**
 * Wires an approved 1-slide cover onto the card/task's single undelivered video review (`post.cover` + `coverOk`), so
 * Step 2 (Capa) on the task turns approved and the reel goes to the client with this cover in the cover field.
 */
export async function attachApprovedCoverToVideo(
  db: Database,
  orgId: string,
  review: DesignReviewRef,
  coverArtifactId: string,
): Promise<boolean> {
  const { cardId, taskId } = await resolveCardAndTask(db, review);
  const videos = await relatedVideoReviews(db, orgId, cardId, taskId);
  const open = videos.filter((v) => {
    const d = (v.delivery ?? null) as DesignDelivery | null;
    return !d || d.state === "failed";
  });
  if (open.length !== 1 || !open[0]) return false;
  const target = open[0];
  await db
    .update(videoReviews)
    .set({
      post: { ...(target.post ?? {}), cover: coverArtifactId, noCover: false, coverOk: true },
      updatedAt: new Date(),
    })
    .where(eq(videoReviews.id, target.id));
  return true;
}

/** Asks for the delivery of an approved design version, once per version (a second approval is refused before). */
export async function queueDesignDelivery(db: Database, orgId: string, reviewId: string, version: number) {
  await enqueue(db, { orgId, kind: DESIGN_DELIVER_JOB, payload: { reviewId, version }, maxAttempts: 6 });
}

type DeliveryDeps = Pick<VideoReviewDeps, "db" | "pubsub" | "artifacts" | "videoCopies"> & {
  portal: ApprovalPortal | null;
};

async function setDelivery(db: Database, reviewId: string, delivery: DesignDelivery | null) {
  await db.update(videoReviews).set({ delivery }).where(eq(videoReviews.id, reviewId));
}

/** Ensures `filesToAdd` are stored on the card without ever dropping any existing card files. */
async function keepFilesOnCard(
  db: Database,
  portal: ApprovalPortal,
  orgId: string,
  client: string,
  cardId: string | null,
  artifactIds: string[],
  by?: string,
) {
  if (!cardId || artifactIds.length === 0) return;
  if (typeof portal.cards !== "function" || typeof portal.updateCard !== "function") return;
  const card = (await portal.cards(client).catch(() => [])).find((c) => c.id === cardId);
  if (!card || !Array.isArray(card.files)) return;
  const have = new Set(card.files.map((f) => f.id));
  const missingIds = artifactIds.filter((id) => !have.has(id));
  if (missingIds.length === 0) return;
  const uuidIds = missingIds.filter((id) => UUID_RE.test(id));
  const names = new Map<string, string>();
  const EXT = /\.[a-z0-9]{2,5}$/i;
  if (uuidIds.length > 0) {
    const rows = await db
      .select({ id: artifacts.id, title: artifacts.title, fileName: artifactVersions.fileName })
      .from(artifacts)
      .leftJoin(
        artifactVersions,
        and(eq(artifactVersions.artifactId, artifacts.id), eq(artifactVersions.version, artifacts.currentVersion)),
      )
      .where(and(eq(artifacts.orgId, orgId), inArray(artifacts.id, uuidIds)));
    for (const row of rows) {
      const title = row.title.trim();
      const ext = row.fileName?.match(EXT)?.[0] ?? "";
      const name = title ? (EXT.test(title) || !ext ? title : `${title}${ext}`) : (row.fileName ?? "");
      names.set(row.id, name);
    }
  }
  const next = [...card.files, ...missingIds.map((id) => ({ id, name: names.get(id) ?? "" }))];
  await portal.updateCard(card.id, { files: next }, by);
}

/**
 * Records an approved cover artifact on any pending video review tied to the same portal card or task so that when the
 * video is approved later, it goes to the portal as a reel with this cover already attached.
 */
export async function attachCoverToPendingVideoReview(
  db: Database,
  orgId: string,
  ref: { cardId?: string | null; taskId?: string | null },
  coverArtifactId: string,
): Promise<number> {
  const clauses = [];
  if (ref.cardId) clauses.push(eq(videoReviews.portalCard, ref.cardId));
  if (ref.taskId && UUID_RE.test(ref.taskId)) clauses.push(eq(videoReviews.taskId, ref.taskId));
  if (clauses.length === 0) return 0;
  const rows = await db
    .select({ id: videoReviews.id, post: videoReviews.post })
    .from(videoReviews)
    .where(
      and(
        eq(videoReviews.orgId, orgId),
        eq(videoReviews.medium, "video"),
        isNull(videoReviews.delivery),
        clauses.length === 1 ? clauses[0] : or(...clauses),
      ),
    );
  let updated = 0;
  for (const row of rows) {
    const post = (row.post ?? {}) as NonNullable<typeof videoReviews.$inferSelect.post>;
    await db
      .update(videoReviews)
      .set({ post: { ...post, cover: coverArtifactId, coverOk: true, noCover: false } })
      .where(eq(videoReviews.id, row.id));
    updated++;
  }
  return updated;
}

/**
 * Job `design_review.deliver`, from before uploads to the client were manual
 * (docs/adr/doug-0162-manual-client-approval-upload.md): a job still queued keeps the approved slides on the Gestão
 * card (a reel's cover also on its video's review, the caption confirmed on "Aprovar" as the card's caption), and
 * sends nothing to the client's approval portal. A person uploads it, by the card's button or asking in the chat.
 */
export async function deliverDesign(deps: DeliveryDeps, reviewId: string, version: number): Promise<void> {
  const [review] = await deps.db.select().from(videoReviews).where(eq(videoReviews.id, reviewId));
  if (review?.medium !== "design" || !review.portalClient || !deps.portal) return;
  if (review.status !== "approved" || review.version !== version) return;
  const done = (review.delivery ?? null) as DesignDelivery | null;
  if (done && done.state !== "sending" && done.state !== "failed") return;
  const portal = deps.portal;
  const client = review.portalClient;
  const [v] = await deps.db
    .select()
    .from(videoReviewVersions)
    .where(and(eq(videoReviewVersions.reviewId, review.id), eq(videoReviewVersions.version, version)));
  const pages = v?.pages ?? [];
  if (pages.length === 0) return;
  const [decider] = review.decidedBy
    ? await deps.db.select({ name: users.name }).from(users).where(eq(users.id, review.decidedBy))
    : [];
  const by = decider?.name ?? undefined;
  const plan = await inspectDesignDelivery({ db: deps.db, portal }, review, pages.length).catch(() => null);
  const cardId = plan?.cardId ?? review.portalCard;
  await keepFilesOnCard(
    deps.db,
    portal,
    review.orgId,
    client,
    cardId,
    pages.map((p) => p.artifactId),
    by,
  ).catch(() => undefined);
  const cover = pages.length === 1 ? pages[0]?.artifactId : undefined;
  if (cover && (plan?.kind === "reel_cover_no_video" || plan?.kind === "reel_with_video")) {
    await attachCoverToPendingVideoReview(deps.db, review.orgId, { cardId, taskId: review.taskId }, cover).catch(
      () => undefined,
    );
  }
  const caption = review.post?.caption?.trim();
  if (caption && cardId) {
    const card = (await portal.cards(client).catch(() => [] as PortalCard[])).find((c) => c.id === cardId);
    if (card && (card.caption ?? "").trim() !== caption) {
      await portal.updateCard(card.id, { caption }, by).catch(() => undefined);
    }
  }
  if (done?.state === "sending") await setDelivery(deps.db, review.id, null);
}

/** A review's delivery as stored, or null before any. */
export const deliveryOf = (row: { delivery: unknown }) => (row.delivery ?? null) as DesignDelivery | null;
