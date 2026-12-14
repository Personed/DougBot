import { createFileRoute } from "@tanstack/react-router";
import { requireUser } from "@/app/guards";
import { ReportBugPage } from "@/pages/ReportBugPage";

/**
 * `/reportabug` (docs/adr/doug-0064-report-a-bug.md): signed out, the person signs in first (Google included) and
 * comes back here.
 */
export const Route = createFileRoute("/reportabug")({
  beforeLoad: async ({ context, location }) => {
    await requireUser(context, location.href);
  },
  component: ReportBugPage,
});
