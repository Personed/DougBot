import { createFileRoute } from "@tanstack/react-router";
import { PublicMarketplaceItemPage } from "@/pages/PublicMarketplacePage";

/** One public Marketplace item (doug-0114 addendum 2026-12-10): `/marketplace/<id>`, the same id on every DougBot. */
export const Route = createFileRoute("/marketplace/$itemId")({
  component: function PublicItem() {
    return <PublicMarketplaceItemPage itemId={Route.useParams().itemId} />;
  },
});
