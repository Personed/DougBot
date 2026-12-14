import { createFileRoute } from "@tanstack/react-router";
import { requireUser } from "@/app/guards";
import { PublicMarketplacePage } from "@/pages/PublicMarketplacePage";

/**
 * The Marketplace's grid on the site (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-11): for people
 * signed in, who sign in first and come back. One item's page (`/marketplace/<id>`) stays open to all.
 */
export const Route = createFileRoute("/marketplace/")({
  beforeLoad: ({ context, location }) => requireUser(context, location.href),
  component: PublicMarketplacePage,
});
