import type { Agent, AgentSetupStep } from "@talos/client";
import { editsAgent, managesAgent } from "@talos/client/lib/audience";
import { setupSteps } from "@talos/client/lib/setup-checklist";
import { useOrg } from "@/components/org-context";
import { usePersonalView } from "@/hooks/usePersonalView";

/**
 * The steps this person sees for this agent (none: the checklist isn't theirs, or the agent has none). Alone in a
 * personal workspace there is nobody else to talk to it: "who" waits until someone joins (ADR 0159), read live.
 */
export function useSetupSteps(agent: Agent | undefined): AgentSetupStep[] {
  const { me } = useOrg();
  const { solo } = usePersonalView();
  const steps = agent
    ? setupSteps(agent, { meId: me.user.id, admin: managesAgent(agent), edits: editsAgent(agent) })
    : [];
  // Alone in a personal workspace there are no group conversations in sight either: no "where" (ADR 0164).
  return solo ? steps.filter((s) => s !== "who" && s !== "where") : steps;
}
