import { chatLookOf, facesShown } from "@talos/client/lib/chat-look";
import { isPersonal } from "@talos/client/lib/workspace-mode";
import { type AgentColor, agentGradient, MessageLookContext } from "@talos/ui/boot";
import { useContext, useMemo } from "react";
import { useOrg } from "@/components/org-context";

export { usePageTextSize } from "./page-text-size";

/** The deep end of an agent's color: what my bubbles take in a DM. */
const deepOf = (color: AgentColor) => agentGradient(color)[1];

/**
 * How this conversation looks to me (`chatLookOf`). A thread opened inside a DM is that DM's: it keeps its bubbles'
 * color from the view around it. My bubbles take the color of the agent I talk to, and the workspace's sky elsewhere.
 * In a personal workspace every conversation opens in bubbles (ADR 0159) until I choose otherwise.
 */
export function useConversationLook(dm: boolean, agentColor?: AgentColor) {
  const { org } = useOrg();
  const around = useContext(MessageLookContext);
  const inDm = dm || (around !== null && !around.names);
  const { style, tone } = chatLookOf(org.chatPrefs, inDm, isPersonal(org));
  const mine = agentColor ? deepOf(agentColor) : inDm && around ? around.mine : deepOf("sky");
  // A DM with an agent shows its small face beside its first message, and no name over it (the redesign's mock,
  // docs/adr/doug-0055-redesign-vidro.md): the face says who, the header names it.
  const agentDm = dm && Boolean(agentColor);
  return useMemo(
    () => ({ style, tone, mine, names: !inDm, faces: agentDm || facesShown(style, inDm) }),
    [style, tone, mine, inDm, agentDm],
  );
}
