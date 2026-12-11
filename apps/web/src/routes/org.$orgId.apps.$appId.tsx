import { createFileRoute } from "@tanstack/react-router";
import { LocalAppPage } from "@/pages/LocalAppPage";

/** Single Mini-App view inside the workspace shell (`/org/$orgId/apps/$appId`). */
export const Route = createFileRoute("/org/$orgId/apps/$appId")({
  component: function LocalAppRoute() {
    const { appId } = Route.useParams();
    return (
      <main className="shell__main">
        <LocalAppPage appId={appId} />
      </main>
    );
  },
});
