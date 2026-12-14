import { useAgents } from "@talos/client/core-queries";
import { useEffect } from "react";
import { followPickedAgent } from "@/lib/app-icon";

/** The picked agent follows its workspace: a new name or look redraws the icon (ADR 0179). In the workspace's shell. */
export function useFollowPickedAgent(orgId: string) {
  const agents = useAgents(orgId).data;
  useEffect(() => {
    if (agents) followPickedAgent(orgId, agents);
  }, [orgId, agents]);
}
