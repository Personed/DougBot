import { createFileRoute } from "@tanstack/react-router";
import { requireUser } from "@/app/guards";
import { JevCourtesyPage } from "@/pages/JevCourtesyPage";

/**
 * `/jev-cortesia?return&state&code_challenge` on TALOS's own site (docs/adr/doug-0105-jev-courtesy-relay.md): a
 * self-hosted server sends its owner here to start TALOS's courtesy week of Jev. Signed out, the person signs in
 * first and comes back with the same request.
 */
export const Route = createFileRoute("/jev-cortesia")({
  validateSearch: (search: Record<string, unknown>): { return?: string; state?: string; code_challenge?: string } => {
    const text = (k: string) => (typeof search[k] === "string" ? (search[k] as string).slice(0, 2048) : undefined);
    return { return: text("return"), state: text("state"), code_challenge: text("code_challenge") };
  },
  beforeLoad: ({ context, location }) => requireUser(context, location.href),
  component: function JevCourtesy() {
    return <JevCourtesyPage search={Route.useSearch()} />;
  },
});
