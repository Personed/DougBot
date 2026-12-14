import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { KanbanBoardPage } from "@/pages/KanbanBoardPage";

/** A card opened from its link (`?card=<id>`), and the board view (`?view=table|calendar`). */
function boardSearch(search: Record<string, unknown>): { card?: string; view?: "table" | "calendar" } {
  return {
    ...(typeof search.card === "string" && search.card ? { card: search.card } : {}),
    ...(search.view === "calendar" || search.view === "table" ? { view: search.view } : {}),
  };
}

/** One board (docs/adr/doug-0050-boards.md, doug-0088). */
export const Route = createFileRoute("/org/$orgId/kanban/$boardId")({
  validateSearch: boardSearch,
  component: function Page() {
    const { boardId } = Route.useParams();
    return (
      <Main>
        <KanbanBoardPage key={boardId} boardId={boardId} />
      </Main>
    );
  },
});
