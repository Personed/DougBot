import type { ImportMarketplaceBotResult } from "@talos/client";
import { useNavigate } from "@tanstack/react-router";
import { useOrg } from "@/components/org-context";
import { lookOf } from "@/lib/look";
import { useToast } from "@/lib/toast";
import { useMarketplaceWords } from "./words";

/** Says a bot arrived and with what, its conversation one click away. */
export function useBotImported() {
  const { org } = useOrg();
  const w = useMarketplaceWords();
  const toast = useToast();
  const navigate = useNavigate();
  return ({ agent, skills, knowledgeCount, renamedHandle }: ImportMarketplaceBotResult) =>
    toast.show(
      {
        text: w.botImported(agent.name, skills.length, knowledgeCount),
        who: { name: agent.name, appearance: lookOf(agent) },
      },
      "success",
      {
        label: w.openChat,
        run: () => void navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: org.id, agentId: agent.id } }),
      },
      renamedHandle ? w.renamed(agent.handle) : undefined,
    );
}
