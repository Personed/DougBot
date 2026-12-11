import { labShape } from "@talos/client/boot";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { useOrg } from "@/components/org-context";
import { NotificationsPage } from "@/pages/NotificationsPage";

/**
 * "Esperando você" (ADR 0172): the inbox showing only what waits on me. In the lab's shape that list is Revisão's
 * Decisões (docs/adr/doug-0045-simple-mode.md, addendum 2026-11-27), so an old link opens it there.
 */
export const Route = createFileRoute("/org/$orgId/waiting")({
  component: function Waiting() {
    const { org } = useOrg();
    if (labShape(org))
      return <Navigate to="/org/$orgId/review" params={{ orgId: org.id }} search={{ part: "decisions" }} replace />;
    return (
      <Main>
        <NotificationsPage waitingOnly />
      </Main>
    );
  },
});
