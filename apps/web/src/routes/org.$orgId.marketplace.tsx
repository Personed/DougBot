import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { MarketplacePage } from "@/pages/MarketplacePage";
import { isMarketplaceTab, type MarketplaceTab } from "@/pages/marketplace-tabs";

interface MarketplaceSearch {
  tab?: MarketplaceTab;
  category?: string;
}

/** The Marketplace of bots and skills (docs/adr/doug-0114-marketplace-bots-skills.md): `?tab=` and `?category=`. */
export const Route = createFileRoute("/org/$orgId/marketplace")({
  validateSearch: (search: Record<string, unknown>): MarketplaceSearch => ({
    ...(isMarketplaceTab(search.tab) && search.tab !== "all" ? { tab: search.tab } : {}),
    ...(typeof search.category === "string" && search.category ? { category: search.category } : {}),
  }),
  component: function Marketplace() {
    const { tab, category } = Route.useSearch();
    const navigate = useNavigate({ from: Route.fullPath });
    return (
      <Main>
        <MarketplacePage
          tab={tab ?? "all"}
          category={category}
          onFilter={(next) =>
            void navigate({
              search: {
                ...(next.tab !== "all" ? { tab: next.tab } : {}),
                ...(next.category ? { category: next.category } : {}),
              },
              replace: true,
            })
          }
        />
      </Main>
    );
  },
});
