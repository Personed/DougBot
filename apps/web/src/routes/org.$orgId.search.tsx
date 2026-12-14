import { SEARCH_SORTS, type SearchSort } from "@talos/client/lib/search-sorts";
import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import type { SearchFilter } from "@/hooks/useWorkspaceSearch";
import { SearchPage } from "@/pages/SearchPage";

const SEARCH_FILTERS = new Set<SearchFilter>(["all", "message", "context_item", "action"]);

/** "Buscar no workspace" (sidebar); `?in={channelId}` opens it scoped, `?q=...&kind=...&sort=...` restores state. */
export const Route = createFileRoute("/org/$orgId/search")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { in?: string; q?: string; kind?: SearchFilter; sort?: SearchSort } => ({
    ...(typeof search.in === "string" && search.in ? { in: search.in } : {}),
    ...(typeof search.q === "string" && search.q ? { q: search.q } : {}),
    ...(typeof search.kind === "string" && SEARCH_FILTERS.has(search.kind as SearchFilter)
      ? { kind: search.kind as SearchFilter }
      : {}),
    ...(typeof search.sort === "string" && SEARCH_SORTS.includes(search.sort as SearchSort)
      ? { sort: search.sort as SearchSort }
      : {}),
  }),
  component: function Search() {
    const search = Route.useSearch();
    return (
      <Main>
        <SearchPage scope={search.in} initialQ={search.q} initialFilter={search.kind} initialSort={search.sort} />
      </Main>
    );
  },
});
