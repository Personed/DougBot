import { stepPermissions } from "@talos/client/lib/home";
import { mayConnectAi } from "@talos/client/lib/no-ai";
import { can } from "@talos/client/lib/permissions";
import { rightHandOf } from "@talos/client/lib/right-hand";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";

export {
  type AnswerState,
  type ConnectAi,
  ConnectAiProvider,
  type ConnectAiRequest,
  useConnectAi,
} from "./ConnectAiProvider";

/**
 * Whether this person has an AI to connect: the workspace's key, a plan for an agent they have or may make, or their
 * own for the right hand. Yes until the agents are known, so nobody reads "who connects it" for a moment.
 */
export function useMayConnectAi() {
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  return (
    dir.loading ||
    stepPermissions(org, me.user.id, dir.agents).connectAi ||
    can(org, "create_agents") ||
    mayConnectAi(rightHandOf(dir.agents), me.user.id, org)
  );
}
