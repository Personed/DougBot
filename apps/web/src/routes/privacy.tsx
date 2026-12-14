import { createFileRoute } from "@tanstack/react-router";
import { legalPage } from "@/app/guards";
import { LegalPage } from "@/pages/LegalPage";
import { NoLegalPage } from "@/pages/NoLegalPage";

/**
 * The Privacy Policy in English, public: TALOS's own document on a server that serves it (talos.app included), a server's
 * own address when `PRIVACY_URL` names one elsewhere (`legalPage`), else none. Never another project's contract.
 */
export const Route = createFileRoute("/privacy")({
  loader: ({ context }) => legalPage(context, "privacy"),
  component: function Privacy() {
    return Route.useLoaderData() === "own" ? <LegalPage kind="privacy" lang="en" /> : <NoLegalPage kind="privacy" />;
  },
});
