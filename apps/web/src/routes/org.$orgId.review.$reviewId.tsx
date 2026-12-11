import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { VideoReviewDetailPage } from "@/pages/VideoReviewPage";

/**
 * One video in review: the player, notes on its seconds and the decision (docs/adr/doug-0007-video-review.md), or with
 * `?tab=timeline` the editor's timeline of the version (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md).
 */
export const Route = createFileRoute("/org/$orgId/review/$reviewId")({
  validateSearch: (search: Record<string, unknown>): { tab?: "review" | "timeline" } =>
    search.tab === "timeline" || search.tab === "review" ? { tab: search.tab } : {},
  component: function VideoReview() {
    const { reviewId } = Route.useParams();
    const { tab } = Route.useSearch();
    return (
      <Main>
        <VideoReviewDetailPage reviewId={reviewId} initialTab={tab} />
      </Main>
    );
  },
});
