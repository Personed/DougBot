import type { VideoReview, VideoReviewNote, VideoReviewSummary } from "@talos/client";

/*
 * A design piece in review on the phone (docs/adr/doug-0010-design-review.md): the rules its screens share, with no
 * React in them. Notes sit on a slide and a point of it; the ones on a slide are numbered pins, in the server's order.
 */

/** Preview widths requested from the server (`DESIGN_PREVIEW_WIDTHS`): list thumbs, hero card, full screen. */
export const DESIGN_THUMB_WIDTH = 320;
export const DESIGN_HERO_WIDTH = 720;
export const DESIGN_SCREEN_WIDTH = 1200;

export type ReviewThumbnailKind =
  | { kind: "design-image"; showPlay: false }
  | { kind: "design-empty"; showPlay: false }
  | { kind: "video"; showPlay: true };

/** How a list row or hero card draws a review's thumbnail: design pieces show their first slide with no play button. */
export function reviewThumbnailKind(review: Pick<VideoReviewSummary, "medium" | "cover">): ReviewThumbnailKind {
  if (review.medium === "design") {
    return { kind: review.cover ? "design-image" : "design-empty", showPlay: false };
  }
  return { kind: "video", showPlay: true };
}

/** A design review's first-slide preview address (works for every member, doug-0014, and serves a cached light copy). */
export function designCoverUrl(
  pageUrl:
    | ((orgId: string, reviewId: string, version: number, page: number, options?: { w?: number }) => string)
    | undefined,
  orgId: string,
  review: Pick<VideoReviewSummary, "id" | "medium" | "cover" | "version" | "coverVersion">,
  width = DESIGN_THUMB_WIDTH,
): string {
  if (review.medium !== "design" || !review.cover || !pageUrl) return "";
  return pageUrl(orgId, review.id, review.coverVersion ?? review.version, 1, { w: width });
}

export type DesignSlideState = "removed" | "loading" | "ready";

/** What a slide slot shows: removed on 404 or deleted artifact, loading until decoded, else the slide itself. */
export function designSlideState(input: { removed: boolean; failed: boolean; loaded: boolean }): DesignSlideState {
  if (input.removed || input.failed) return "removed";
  if (input.loaded) return "ready";
  return "loading";
}

/** The next slide of this version and the matching slide of neighboring versions to prefetch in the background. */
export function designPrefetchTargets(
  review: Pick<VideoReview, "versions">,
  version: number,
  slide: number,
): { version: number; page: number }[] {
  const out: { version: number; page: number }[] = [];
  const cur = review.versions.find((v) => v.version === version);
  if (cur && slide < cur.pages.length && !(cur.missingPages ?? []).includes(slide + 1)) {
    out.push({ version, page: slide + 1 });
  }
  const others = review.versions
    .filter((v) => v.version !== version && v.pages.length > 0)
    .sort((a, b) => Math.abs(a.version - version) - Math.abs(b.version - version))
    .slice(0, 2);
  for (const v of others) {
    const page = Math.min(slide, v.pages.length);
    if (!(v.missingPages ?? []).includes(page)) out.push({ version: v.version, page });
  }
  return out;
}

/** A version's notes: by slide, the whole piece's last. */
export function designNotesOf(notes: VideoReviewNote[], version: number): VideoReviewNote[] {
  return notes
    .filter((n) => n.version === version)
    .sort((a, b) => (a.page ?? Number.POSITIVE_INFINITY) - (b.page ?? Number.POSITIVE_INFINITY));
}

/** Each pinned note's number (1, 2…), as the pins and the list show it: notes on a slide, in order. */
export function pinNumbers(notes: VideoReviewNote[]): Map<string, number> {
  const out = new Map<string, number>();
  let n = 0;
  for (const note of notes) if (note.page !== null) out.set(note.id, ++n);
  return out;
}

/** The pins on one slide: notes there with a point. */
export const pinsOn = (notes: VideoReviewNote[], page: number) =>
  notes.filter((n) => n.page === page && n.x !== null && n.y !== null);

/** Notes not yet sent on one slide: the strip's count. */
export const openOn = (notes: VideoReviewNote[], page: number) =>
  notes.filter((n) => n.page === page && !n.sent).length;

/** One version of the piece, the newest when it isn't listed. */
export const designVersion = (review: Pick<VideoReview, "versions">, version: number) =>
  review.versions.find((v) => v.version === version) ?? review.versions.at(-1);

/** Whether a version can be opened in the editor: it has its page, it is the newest, and it is in review. */
export const editable = (review: Pick<VideoReview, "versions" | "status" | "version">, version: number) =>
  Boolean(designVersion(review, version)?.source) && review.status === "in_review" && version === review.version;

/** A version's page, from one of its slides' address (`…/versions/{v}/pages/{n}` → `…/versions/{v}/source`). */
export const sourceUrlOf = (pageUrl: string) => pageUrl.replace(/\/pages\/\d+(?:\?.*)?$/, "/source");

/** A number kept between two ends, for the editor's steppers. */
export const clampStep = (v: number, step: number, min: number, max: number) =>
  Math.max(min, Math.min(max, Math.round(v + step)));
