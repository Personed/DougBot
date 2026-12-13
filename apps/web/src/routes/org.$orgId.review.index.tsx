import { labShape } from "@talos/client/boot";
import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { useOrg } from "@/components/org-context";
import { LabReview, type ReviewPart } from "@/pages/lab/LabReview";
import { VideoReviewsPage } from "@/pages/VideoReviewPage";

/**
 * Videos agents sent for the team's review (docs/adr/doug-0007-video-review.md): in the lab's shape, the lab's grid of
 * pieces with the decisions waiting on the person beside them (docs/adr/doug-0045-simple-mode.md, addenda 2026-11-26
 * and 2026-11-27; `?part=decisions` opens that part); otherwise the first piece waiting, as the glass mock
 * (docs/adr/doug-0055-redesign-vidro.md), or with `?view=list` every review by who made it.
 */
export const Route = createFileRoute("/org/$orgId/review/")({
  validateSearch: (search: Record<string, unknown>): { view?: "list"; part?: ReviewPart; request?: string } => ({
    ...(search.part === "decisions" && typeof search.request === "string" && search.request.length <= 200
      ? { request: search.request }
      : {}),
    ...(search.view === "list" ? { view: "list" as const } : {}),
    ...(search.part === "decisions" || search.part === "materials" ? { part: search.part } : {}),
  }),
  component: function VideoReviews() {
    const { org } = useOrg();
    const { view, part, request } = Route.useSearch();
    return (
      <Main>{labShape(org) ? <LabReview part={part} request={request} /> : <VideoReviewsPage view={view} />}</Main>
    );
  },
});
