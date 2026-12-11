import { createFileRoute } from "@tanstack/react-router";
import { legalPage } from "@/app/guards";
import { LegalPage } from "@/pages/LegalPage";
import { NoLegalPage } from "@/pages/NoLegalPage";

/**
 * The Portuguese address of the Terms of Use: TALOS's own document (`docs/legal/termos.pt-BR.md`) on a server that
 * serves it (talos.app included), or a server's own address when `TERMS_URL` names one elsewhere.
 */
export const Route = createFileRoute("/termos")({
  loader: ({ context }) => legalPage(context, "terms"),
  component: function TermsPt() {
    return Route.useLoaderData() === "own" ? <LegalPage kind="terms" lang="pt-BR" /> : <NoLegalPage kind="terms" />;
  },
});
