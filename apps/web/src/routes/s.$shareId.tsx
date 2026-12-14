import { createFileRoute } from "@tanstack/react-router";
import { SharedItemPage } from "@/pages/SharedItemPage";

/**
 * A shared bot's or skill's public link (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-10):
 * `<PUBLIC_URL>/s/<shareId>`, readable without an account. The server fills the page's preview tags for this address.
 */
export const Route = createFileRoute("/s/$shareId")({
  component: function Shared() {
    return <SharedItemPage shareId={Route.useParams().shareId} />;
  },
});
