import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { type KanbanDirectoryTab, KanbanPage } from "@/pages/KanbanPage";

function kanbanIndexSearch(search: Record<string, unknown>): { tab?: KanbanDirectoryTab } {
  if (search.tab === "contacts" || search.tab === "companies") return { tab: search.tab };
  return {};
}

/** Quadros & CRM: boards, contacts and companies (docs/adr/doug-0050-boards.md, doug-0088). */
export const Route = createFileRoute("/org/$orgId/kanban/")({
  validateSearch: kanbanIndexSearch,
  component: function Page() {
    const { tab } = Route.useSearch();
    return (
      <Main>
        <KanbanPage tab={tab ?? "boards"} />
      </Main>
    );
  },
});
