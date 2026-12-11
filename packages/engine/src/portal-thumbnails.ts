import type { BlobStore } from "@talos/adapters";
import type { Database } from "@talos/db";
import { and, asc, desc, eq, schema, sql } from "@talos/db";
import { type ArtifactDeps, artifactThumbnail, thumbKindOf } from "./artifacts";
import { cachedPicture, makePicture, type Picture } from "./picture";

/**
 * A portal post's thumbnail for the apps' lists (Decisões' rows: "Pronto para agendar" and the rest), the post's own
 * cover, else its first picture, else its video's first frame, as a small WebP (`picture.ts` `thumb`).
 *
 * Where the picture is read from:
 * - the installation's own portal (docs/adr/doug-0031-embedded-approval-portal.md): the post's files in
 *   `portal_post_files`, the cover first;
 * - any portal, the bridge's too (ADR 9001): the Review piece the post was sent from (`video_reviews.delivery.item`),
 *   its post's cover, else its latest version's first slide, else its video. A bridge lists no file of a post, so a
 *   post that never went through Review has no thumbnail and the app keeps its icon.
 *
 * A Review piece's files are read as their full copies are, by whoever reads them (`artifactThumbnail`); the portal's
 * own files by the workspace's members, as the portal's routes ask. Null when nothing can be shown.
 */
export interface PortalThumbDeps {
  db: Database;
  artifacts: ArtifactDeps;
  /** Where the embedded portal keeps a post's files (`portalFile`'s). */
  blobs: BlobStore;
}

export async function portalItemThumbnail(
  deps: PortalThumbDeps,
  userId: string,
  orgId: string,
  client: string,
  itemId: string,
): Promise<Picture | null> {
  return (
    (await embeddedThumbnail(deps, orgId, client, itemId)) ??
    (await reviewThumbnail(deps, userId, orgId, client, itemId))
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The order a post's files are tried in: its cover, then its pictures and videos in their order. */
export function thumbSource<F extends { role: string; position: number; contentType: string }>(
  files: readonly F[],
): F | null {
  const usable = files.filter((f) => thumbKindOf(f.contentType) !== null);
  const sorted = [...usable].sort(
    (a, b) => Number(b.role === "cover") - Number(a.role === "cover") || a.position - b.position,
  );
  // A picture before a video when there is no cover: a frame costs ffmpeg, a picture only a resize.
  return (
    sorted.find((f) => f.role === "cover") ??
    sorted.find((f) => thumbKindOf(f.contentType) === "picture") ??
    sorted[0] ??
    null
  );
}

async function embeddedThumbnail(deps: PortalThumbDeps, orgId: string, client: string, itemId: string) {
  if (!UUID.test(itemId)) return null;
  const files = await deps.db
    .select({ file: schema.portalPostFiles, version: schema.portalPosts.version })
    .from(schema.portalPostFiles)
    .innerJoin(schema.portalPosts, eq(schema.portalPosts.id, schema.portalPostFiles.postId))
    .where(
      and(
        eq(schema.portalPostFiles.orgId, orgId),
        eq(schema.portalPosts.id, itemId),
        eq(schema.portalPosts.client, client),
      ),
    )
    .orderBy(asc(schema.portalPostFiles.position));
  // The post's current version's files only.
  const current = files.filter((f) => f.file.version === f.version).map((f) => f.file);
  const source = thumbSource(current);
  if (!source) return null;
  const key = `portal:${source.id}:thumb`;
  const hit = cachedPicture(key);
  if (hit) return hit;
  const object = await deps.blobs.get(source.blobKey);
  if (!object) return null;
  if (thumbKindOf(source.contentType) === "picture")
    return makePicture(key, { body: object.body, contentType: source.contentType }, "thumb");
  const glance = await deps.artifacts.glance?.(object.body, { frames: 1 }).catch(() => null);
  const frame = glance?.frames[0];
  return frame ? makePicture(key, { body: frame, contentType: "image/jpeg" }, "thumb") : null;
}

async function reviewThumbnail(deps: PortalThumbDeps, userId: string, orgId: string, client: string, itemId: string) {
  const [review] = await deps.db
    .select({ id: schema.videoReviews.id, post: schema.videoReviews.post })
    .from(schema.videoReviews)
    .where(
      and(
        eq(schema.videoReviews.orgId, orgId),
        sql`${schema.videoReviews.delivery}->>'item' = ${itemId}`,
        sql`(${schema.videoReviews.portalClient} is null or ${schema.videoReviews.portalClient} = ${client})`,
      ),
    )
    .orderBy(desc(schema.videoReviews.updatedAt))
    .limit(1);
  if (!review) return null;
  const [latest] = await deps.db
    .select({ artifactId: schema.videoReviewVersions.artifactId, pages: schema.videoReviewVersions.pages })
    .from(schema.videoReviewVersions)
    .where(eq(schema.videoReviewVersions.reviewId, review.id))
    .orderBy(desc(schema.videoReviewVersions.version))
    .limit(1);
  const candidates = [review.post?.cover, latest?.pages?.[0]?.artifactId, latest?.artifactId].filter(
    (id): id is string => typeof id === "string" && UUID.test(id),
  );
  for (const id of candidates) {
    const thumb = await artifactThumbnail(deps.artifacts, userId, orgId, id).catch(() => null);
    if (thumb) return thumb;
  }
  return null;
}
