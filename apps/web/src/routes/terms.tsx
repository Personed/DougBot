import { createFileRoute } from "@tanstack/react-router";
import { legalPage } from "@/app/guards";
import { LegalPage } from "@/pages/LegalPage";
import { NoLegalPage } from "@/pages/NoLegalPage";

/**
 * The Terms of Use in English, public: TALOS's own document on a server that serves it (talos.app included), a server's
 * own address when `TERMS_URL` names one elsewhere (`legalPage`), else none. Never another project's contract.
 */
export const Route = createFileRoute("/terms")({
  loader: ({ context }) => legalPage(context, "terms"),
  component: function Terms() {
    return Route.useLoaderData() === "own" ? <LegalPage kind="terms" lang="en" /> : <NoLegalPage kind="terms" />;
  },
});
