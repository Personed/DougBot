import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { AiPanelPage } from "@/pages/AiPanelPage";

/** Painel de IA (docs/adr/doug-0017-agents-lean.md); `?agent=` opens "Trocar a IA" for that agent. */
export const Route = createFileRoute("/org/$orgId/ai")({
  validateSearch: (search: Record<string, unknown>): { agent?: string; account?: string } => ({
    agent: typeof search.agent === "string" && search.agent ? search.agent : undefined,
    account: typeof search.account === "string" && search.account ? search.account : undefined,
  }),
  component: function AiPanel() {
    const { agent, account } = Route.useSearch();
    const navigate = useNavigate({ from: Route.fullPath });
    return (
      <Main>
        <AiPanelPage
          agentId={agent}
          accountId={account}
          onDone={() => void navigate({ search: { account }, replace: true })}
        />
      </Main>
    );
  },
});
