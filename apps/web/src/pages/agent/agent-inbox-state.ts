import type { Agent } from "@talos/client";
import { useAgentInbox } from "@talos/client";
import { managesAgent } from "@talos/client/lib/audience";
import { useOrg } from "@/components/org-context";

/** Whether the pane offers the "E-mail" tab: who manages the agent, on a server with agent mailboxes. */
export function useMailTab(agent: Agent): { shown: boolean; unread: number } {
  const { org } = useOrg();
  const manages = managesAgent(agent);
  const inbox = useAgentInbox(org.id, agent.id, manages);
  return { shown: manages && Boolean(inbox.data?.available), unread: inbox.data?.mailbox?.unread ?? 0 };
}
