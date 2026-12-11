import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { LocalAppsPage } from "@/pages/LocalAppsPage";

/** Workspace Mini-Apps gallery route (`/org/$orgId/apps`). */
export const Route = createFileRoute("/org/$orgId/apps/")({
  component: function LocalAppsIndexRoute() {
    return (
      <Main>
        <LocalAppsPage />
      </Main>
    );
  },
});
