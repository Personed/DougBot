import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { ToolsPage } from "@/pages/ToolsPage";

/** Ferramentas (docs/adr/doug-0055-redesign-vidro.md): every tool of the workspace as a tile. */
export const Route = createFileRoute("/org/$orgId/tools")({
  component: () => (
    <Main>
      <ToolsPage />
    </Main>
  ),
});
