import { describe, expect, test } from "bun:test";
import type { VideoReviewNote } from "@talos/client";
import {
  clampStep,
  DESIGN_HERO_WIDTH,
  DESIGN_THUMB_WIDTH,
  designCoverUrl,
  designNotesOf,
  designPrefetchTargets,
  designSlideState,
  editable,
  openOn,
  pinNumbers,
  pinsOn,
  reviewThumbnailKind,
  sourceUrlOf,
} from "../../src/features/review/design-logic";

const note = (over: Partial<VideoReviewNote>): VideoReviewNote => ({
  id: "n",
  version: 1,
  atMs: null,
  endMs: null,
  page: null,
  kind: null,
  x: null,
  y: null,
  body: "",
  attachments: [],
  voice: false,
  author: null,
  sent: false,
  createdAt: "",
  ...over,
});

describe("design review on the phone", () => {
  const notes = [
    note({ id: "w", page: null }),
    note({ id: "b", page: 2, x: 0.5, y: 0.5 }),
    note({ id: "a", page: 1, x: 0.1, y: 0.2 }),
    note({ id: "c", page: 2, sent: true }),
    note({ id: "old", version: 2, page: 1 }),
  ];

  test("notes go by slide, the whole piece last, and pins are numbered in that order", () => {
    const shown = designNotesOf(notes, 1);
    expect(shown.map((n) => n.id)).toEqual(["a", "b", "c", "w"]);
    expect([...pinNumbers(shown)]).toEqual([
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ]);
  });

  test("a slide's pins need a point; its count is what was not sent", () => {
    expect(pinsOn(notes, 2).map((n) => n.id)).toEqual(["b"]);
    expect(openOn(notes, 2)).toBe(1);
  });

  test("only the newest version in review, with its page, opens in the editor", () => {
    const v = (version: number, source: boolean) => ({
      version,
      artifactId: "x",
      note: "",
      light: false,
      pages: [],
      source,
      editedBy: null,
      createdAt: "",
    });
    const review = { versions: [v(1, true), v(2, true)], status: "in_review" as const, version: 2 };
    expect(editable(review, 2)).toBe(true);
    expect(editable(review, 1)).toBe(false);
    expect(editable({ ...review, status: "changes" }, 2)).toBe(false);
    expect(editable({ ...review, versions: [v(1, true), v(2, false)] }, 2)).toBe(false);
  });

  test("the page's address comes from a slide's, and steppers stay in range", () => {
    expect(sourceUrlOf("https://x/api/app/organizations/o/video-reviews/r/versions/3/pages/12")).toBe(
      "https://x/api/app/organizations/o/video-reviews/r/versions/3/source",
    );
    expect(sourceUrlOf("https://x/api/app/organizations/o/video-reviews/r/versions/3/pages/12?w=1200")).toBe(
      "https://x/api/app/organizations/o/video-reviews/r/versions/3/source",
    );
    expect(clampStep(98, 5, 0, 100)).toBe(100);
    expect(clampStep(3, -5, 0, 100)).toBe(0);
  });

  test("thumbnail kind shows design covers with no play button, and videos with play", () => {
    expect(reviewThumbnailKind({ medium: "design", cover: "slide-1" })).toEqual({
      kind: "design-image",
      showPlay: false,
    });
    expect(reviewThumbnailKind({ medium: "design", cover: null })).toEqual({
      kind: "design-empty",
      showPlay: false,
    });
    expect(reviewThumbnailKind({ medium: "video", cover: null })).toEqual({
      kind: "video",
      showPlay: true,
    });

    const pageUrl = (orgId: string, reviewId: string, version: number, page: number, options?: { w?: number }) =>
      `/org/${orgId}/reviews/${reviewId}/v${version}/p${page}${options?.w ? `?w=${options.w}` : ""}`;
    expect(
      designCoverUrl(
        pageUrl,
        "org1",
        { id: "r1", medium: "design", cover: "a1", version: 2, coverVersion: 1 },
        DESIGN_HERO_WIDTH,
      ),
    ).toBe(`/org/org1/reviews/r1/v1/p1?w=${DESIGN_HERO_WIDTH}`);
    expect(
      designCoverUrl(
        pageUrl,
        "org1",
        { id: "r1", medium: "design", cover: "a1", version: 2, coverVersion: null },
        DESIGN_THUMB_WIDTH,
      ),
    ).toBe(`/org/org1/reviews/r1/v2/p1?w=${DESIGN_THUMB_WIDTH}`);
    expect(
      designCoverUrl(pageUrl, "org1", { id: "r2", medium: "video", cover: null, version: 1 }, DESIGN_THUMB_WIDTH),
    ).toBe("");
  });

  test("slide state distinguishes removed/404, loading, and ready", () => {
    expect(designSlideState({ removed: true, failed: false, loaded: false })).toBe("removed");
    expect(designSlideState({ removed: false, failed: true, loaded: false })).toBe("removed");
    expect(designSlideState({ removed: false, failed: false, loaded: false })).toBe("loading");
    expect(designSlideState({ removed: false, failed: false, loaded: true })).toBe("ready");
  });

  test("prefetch targets pick the next slide and neighboring versions while skipping missing pages", () => {
    const v = (version: number, pages: string[], missingPages: number[] = []) => ({
      version,
      artifactId: pages[0] ?? "x",
      note: "",
      light: false,
      pages,
      missingPages,
      source: false,
      editedBy: null,
      createdAt: "",
    });
    const review = {
      versions: [v(1, ["a1", "a2"]), v(2, ["b1", "b2", "b3"], [2]), v(3, ["c1"], [1])],
    };
    // On v1 slide 1: next slide is v1p2, neighboring v2 slide 1 is live, v3 slide 1 is missing so skipped.
    expect(designPrefetchTargets(review, 1, 1)).toEqual([
      { version: 1, page: 2 },
      { version: 2, page: 1 },
    ]);
    // On v2 slide 1: v2p2 is missing so skipped; v1p1 is live; v3p1 is missing.
    expect(designPrefetchTargets(review, 2, 1)).toEqual([{ version: 1, page: 1 }]);
  });
});
