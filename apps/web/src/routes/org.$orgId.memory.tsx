import { labShape } from "@talos/client/boot";
import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { useOrg } from "@/components/org-context";
import { MemoriesPage } from "@/pages/MemoriesPage";
import { MemoryNotesPage, type MemoryOpen } from "@/pages/MemoryNotesPage";

/**
 * Memória: in the lab's shape the team's notes and what each agent learned (docs/adr/doug-0045-simple-mode.md, addendum
 * 2026-11-26); with Modo Dev on, what every agent learned, a tile of Ferramentas (docs/adr/doug-0055-redesign-vidro.md).
 */
export const Route = createFileRoute("/org/$orgId/memory")({
  validateSearch: (search: Record<string, unknown>): MemoryOpen => ({
    ...(typeof search.note === "string" ? { note: search.note } : {}),
    ...(typeof search.agent === "string" ? { agent: search.agent } : {}),
    ...(search.new === true || search.new === "1" ? { new: true } : {}),
  }),
  component: function Page() {
    const { org } = useOrg();
    const open = Route.useSearch();
    return labShape(org) ? (
      <MemoryNotesPage open={open} />
    ) : (
      <Main>
        <MemoriesPage />
      </Main>
    );
  },
});
