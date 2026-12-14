import { and, type Database, type Executor, eq, inArray, isNull, schema } from "@talos/db";
import { type AuditEntry, recordAudit } from "./audit";

const { artifacts, artifactVersions, videoReviews, videoReviewVersions } = schema;

/** Why a review left "Para ver" on its own: every file of its latest version was trashed or deleted. */
export const REVIEW_ARCHIVED_FILES_REMOVED = "files_removed";

/**
 * The artifact ids a review's latest version depends on to show anything (docs/adr/doug-0010-design-review.md):
 * a design version's slides (or its editable page when edited by hand, with no slides), and a video version's file.
 */
export function versionFileIds(
  medium: string,
  version: { artifactId: string; pages: schema.DesignPage[] | null; sourceArtifactId: string | null },
): string[] {
  if (medium === "design") {
    const pages = (version.pages ?? []).map((p) => p.artifactId).filter(Boolean);
    if (pages.length > 0) return [...new Set(pages)];
    return version.sourceArtifactId ? [version.sourceArtifactId] : [version.artifactId];
  }
  return [version.artifactId];
}

/** Which of `ids` in `orgId` are still live (not in the trash and still holding their current file version). */
export async function liveArtifactIds(db: Executor, orgId: string, ids: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Set();
  const rows = await db
    .select({ id: artifacts.id })
    .from(artifacts)
    .innerJoin(
      artifactVersions,
      and(eq(artifactVersions.artifactId, artifacts.id), eq(artifactVersions.version, artifacts.currentVersion)),
    )
    .where(and(eq(artifacts.orgId, orgId), inArray(artifacts.id, unique), isNull(artifacts.deletedAt)));
  return new Set(rows.map((r) => r.id));
}

/**
 * Archives every open (`in_review`) review in `orgId` whose latest version touched `artifactIds` and now has no live
 * file left. Recorded in the audit log under the actor that removed the files.
 */
export async function archiveReviewsForRemovedArtifacts(
  tx: Executor,
  orgId: string,
  artifactIds: readonly string[],
  actor: AuditEntry["actor"],
): Promise<number> {
  if (artifactIds.length === 0) return 0;
  const touched = new Set(artifactIds);
  const open = await tx
    .select({
      id: videoReviews.id,
      title: videoReviews.title,
      channelId: videoReviews.channelId,
      medium: videoReviews.medium,
      version: videoReviews.version,
      artifactId: videoReviewVersions.artifactId,
      pages: videoReviewVersions.pages,
      sourceArtifactId: videoReviewVersions.sourceArtifactId,
    })
    .from(videoReviews)
    .innerJoin(
      videoReviewVersions,
      and(eq(videoReviewVersions.reviewId, videoReviews.id), eq(videoReviewVersions.version, videoReviews.version)),
    )
    .where(and(eq(videoReviews.orgId, orgId), eq(videoReviews.status, "in_review")));
  const candidates = open.filter((r) => versionFileIds(r.medium, r).some((id) => touched.has(id)));
  if (candidates.length === 0) return 0;
  const live = await liveArtifactIds(
    tx,
    orgId,
    candidates.flatMap((r) => versionFileIds(r.medium, r)),
  );
  const now = new Date();
  let archived = 0;
  for (const r of candidates) {
    const files = versionFileIds(r.medium, r);
    if (files.some((id) => live.has(id))) continue;
    const updated = await tx
      .update(videoReviews)
      .set({ status: "archived", archivedReason: REVIEW_ARCHIVED_FILES_REMOVED, updatedAt: now })
      .where(and(eq(videoReviews.id, r.id), eq(videoReviews.status, "in_review")))
      .returning({ id: videoReviews.id });
    if (updated.length === 0) continue;
    archived++;
    await recordAudit(tx, {
      orgId,
      actor,
      action: "video_review.archived",
      target: { type: "video_review", id: r.id },
      channelId: r.channelId,
      details: { title: r.title, reason: REVIEW_ARCHIVED_FILES_REMOVED, version: r.version },
    });
  }
  return archived;
}

/**
 * Reopens reviews in `orgId` that were archived because their files were removed, once a file of their latest version
 * comes back from the trash. Recorded in the audit log under the person who restored it.
 */
export async function reopenReviewsForRestoredArtifacts(
  tx: Executor,
  orgId: string,
  artifactIds: readonly string[],
  actor: AuditEntry["actor"],
): Promise<number> {
  if (artifactIds.length === 0) return 0;
  const restored = new Set(artifactIds);
  const rows = await tx
    .select({
      id: videoReviews.id,
      title: videoReviews.title,
      channelId: videoReviews.channelId,
      medium: videoReviews.medium,
      version: videoReviews.version,
      artifactId: videoReviewVersions.artifactId,
      pages: videoReviewVersions.pages,
      sourceArtifactId: videoReviewVersions.sourceArtifactId,
    })
    .from(videoReviews)
    .innerJoin(
      videoReviewVersions,
      and(eq(videoReviewVersions.reviewId, videoReviews.id), eq(videoReviewVersions.version, videoReviews.version)),
    )
    .where(
      and(
        eq(videoReviews.orgId, orgId),
        eq(videoReviews.status, "archived"),
        eq(videoReviews.archivedReason, REVIEW_ARCHIVED_FILES_REMOVED),
      ),
    );
  const candidates = rows.filter((r) => versionFileIds(r.medium, r).some((id) => restored.has(id)));
  if (candidates.length === 0) return 0;
  const live = await liveArtifactIds(
    tx,
    orgId,
    candidates.flatMap((r) => versionFileIds(r.medium, r)),
  );
  const now = new Date();
  let reopened = 0;
  for (const r of candidates) {
    const files = versionFileIds(r.medium, r);
    if (!files.some((id) => live.has(id))) continue;
    const updated = await tx
      .update(videoReviews)
      .set({ status: "in_review", archivedReason: null, updatedAt: now })
      .where(
        and(
          eq(videoReviews.id, r.id),
          eq(videoReviews.status, "archived"),
          eq(videoReviews.archivedReason, REVIEW_ARCHIVED_FILES_REMOVED),
        ),
      )
      .returning({ id: videoReviews.id });
    if (updated.length === 0) continue;
    reopened++;
    await recordAudit(tx, {
      orgId,
      actor,
      action: "video_review.restored",
      target: { type: "video_review", id: r.id },
      channelId: r.channelId,
      details: { title: r.title, reason: "files_restored", version: r.version },
    });
  }
  return reopened;
}

/**
 * One-off at boot, idempotent: archives any open (`in_review`) review whose latest version already has every file
 * trashed or purged.
 */
export async function archiveReviewsWithRemovedFiles(db: Database): Promise<number> {
  const open = await db
    .select({
      id: videoReviews.id,
      orgId: videoReviews.orgId,
      title: videoReviews.title,
      channelId: videoReviews.channelId,
      medium: videoReviews.medium,
      version: videoReviews.version,
      artifactId: videoReviewVersions.artifactId,
      pages: videoReviewVersions.pages,
      sourceArtifactId: videoReviewVersions.sourceArtifactId,
    })
    .from(videoReviews)
    .innerJoin(
      videoReviewVersions,
      and(eq(videoReviewVersions.reviewId, videoReviews.id), eq(videoReviewVersions.version, videoReviews.version)),
    )
    .where(eq(videoReviews.status, "in_review"));
  if (open.length === 0) return 0;
  const byOrg = new Map<string, typeof open>();
  for (const r of open) {
    const list = byOrg.get(r.orgId) ?? [];
    list.push(r);
    byOrg.set(r.orgId, list);
  }
  let archived = 0;
  const now = new Date();
  for (const [orgId, list] of byOrg) {
    const live = await liveArtifactIds(
      db,
      orgId,
      list.flatMap((r) => versionFileIds(r.medium, r)),
    );
    const dead = list.filter((r) => !versionFileIds(r.medium, r).some((id) => live.has(id)));
    if (dead.length === 0) continue;
    await db.transaction(async (tx) => {
      for (const r of dead) {
        const updated = await tx
          .update(videoReviews)
          .set({ status: "archived", archivedReason: REVIEW_ARCHIVED_FILES_REMOVED, updatedAt: now })
          .where(and(eq(videoReviews.id, r.id), eq(videoReviews.status, "in_review")))
          .returning({ id: videoReviews.id });
        if (updated.length === 0) continue;
        archived++;
        await recordAudit(tx, {
          orgId,
          actor: { type: "system", id: null },
          action: "video_review.archived",
          target: { type: "video_review", id: r.id },
          channelId: r.channelId,
          details: { title: r.title, reason: REVIEW_ARCHIVED_FILES_REMOVED, version: r.version },
        });
      }
    });
  }
  return archived;
}
