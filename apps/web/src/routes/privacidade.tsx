import { createFileRoute } from "@tanstack/react-router";
import { legalPage } from "@/app/guards";
import { LegalPage } from "@/pages/LegalPage";
import { NoLegalPage } from "@/pages/NoLegalPage";

/**
 * The Portuguese address of the Privacy Policy: TALOS's own document (`docs/legal/privacidade.pt-BR.md`) on a server that
 * serves it (talos.app included), or a server's own address when `PRIVACY_URL` names one elsewhere.
 */
export const Route = createFileRoute("/privacidade")({
  loader: ({ context }) => legalPage(context, "privacy"),
  component: function PrivacyPt() {
    return Route.useLoaderData() === "own" ? <LegalPage kind="privacy" lang="pt-BR" /> : <NoLegalPage kind="privacy" />;
  },
});
