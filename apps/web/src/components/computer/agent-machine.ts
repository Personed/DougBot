import { useChannelMembers, useMachines } from "@talos/client";
import { type ChannelComputer, channelComputers } from "@talos/client/lib/channel-machines";
import { useMemo } from "react";
import { useOrg } from "@/components/org-context";

/** The computer an agent runs on, from the computers list (every member reads it). */
export function useAgentMachineId(agentId: string | null | undefined) {
  const { org } = useOrg();
  const machines = useMachines(org.id, Boolean(agentId));
  return machines.data?.find((m) => m.agents.some((a) => a.id === agentId))?.id ?? null;
}

/**
 * The computer most of these agents share: the one whose line the header's queue button shows. A channel whose agents
 * work on several shows each of them by `useChannelMachines` (docs/adr/doug-0160-cross-machine-agent-channels.md).
 */
export function useAgentsMachineId(agentIds: readonly string[]) {
  const { org } = useOrg();
  const machines = useMachines(org.id, agentIds.length > 0);
  let best: { id: string; n: number } | null = null;
  for (const m of machines.data ?? []) {
    const n = m.agents.filter((a) => agentIds.includes(a.id)).length;
    if (n > 0 && (!best || n > best.n)) best = { id: m.id, n };
  }
  return best?.id ?? null;
}

/** The conversation's members as the server lists them, with the computer each agent works on. */
export function useChannelMachineMembers(orgId: string, channelId: string | null | undefined) {
  return useChannelMembers(orgId, channelId ?? "", Boolean(channelId)).data;
}

/** Every distinct computer the conversation's agents work on, online ones first. */
export function useChannelMachines(orgId: string, channelId: string | null | undefined): ChannelComputer[] {
  const members = useChannelMachineMembers(orgId, channelId);
  return useMemo(() => channelComputers(members), [members]);
}
