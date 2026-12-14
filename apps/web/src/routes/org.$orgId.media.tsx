import { createFileRoute } from "@tanstack/react-router";
import type { MediaMake } from "@/components/artifacts/ImageLightbox";
import { Main } from "@/components/Main";
import { MediaPage } from "@/pages/MediaPage";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Mídia (ADR doug-0011): images and videos from the workspace's credits; `?topup=<id>` is a top-up coming back,
 * `?ref=<Drive file>&refKind=image|video` a generation brought from the chat as the next one's reference, and
 * `&make=vary|edit|video` what the viewer asked of it (the same prompt again, a change in words, a clip from it).
 */
export const Route = createFileRoute("/org/$orgId/media")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { topup?: string; ref?: string; refKind?: "image" | "video"; make?: MediaMake } => ({
    ...(typeof search.topup === "string" && /^tp_[a-f0-9]{16}$/.test(search.topup) ? { topup: search.topup } : {}),
    ...(typeof search.ref === "string" && UUID.test(search.ref) ? { ref: search.ref } : {}),
    ...(search.refKind === "image" || search.refKind === "video" ? { refKind: search.refKind } : {}),
    ...(search.make === "vary" || search.make === "edit" || search.make === "video" ? { make: search.make } : {}),
  }),
  component: () => (
    <Main>
      <MediaPage />
    </Main>
  ),
});
