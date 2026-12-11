import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { openSearch } from "@/lib/open-param";
import { ApprovalsPage } from "@/pages/ApprovalsPage";
import { APPROVAL_FILTERS, type ApprovalFilter, type ApprovalsSearchState } from "@/pages/approvals-search";

const isFilter = (v: unknown): v is ApprovalFilter =>
  typeof v === "string" && (APPROVAL_FILTERS as readonly string[]).includes(v);

export const Route = createFileRoute("/org/$orgId/approvals")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { open?: string | number; filter?: ApprovalFilter; q?: string } => ({
    ...openSearch(search),
    filter: isFilter(search.filter) && search.filter !== "pending" ? search.filter : undefined,
    q: typeof search.q === "string" && search.q ? search.q : undefined,
  }),
  component: function Page() {
    const { filter, q } = Route.useSearch();
    const navigate = Route.useNavigate();
    return (
      <Main>
        <ApprovalsPage
          urlSearch={{ filter, q }}
          onSearchChange={(next: Partial<ApprovalsSearchState>) =>
            void navigate({
              replace: true,
              search: (s) => ({
                ...s,
                ...("filter" in next
                  ? { filter: next.filter && next.filter !== "pending" ? next.filter : undefined }
                  : {}),
                ...("q" in next ? { q: next.q || undefined } : {}),
              }),
            })
          }
        />
      </Main>
    );
  },
});
