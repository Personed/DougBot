import type { ChannelMember, ChannelMemberMachine } from "../api/types";

/**
 * The computers a conversation's agents work on (docs/adr/doug-0160-cross-machine-agent-channels.md §3), one rule for
 * the web and the phone: chips show only when they span two or more.
 */
export interface ChannelComputer extends ChannelMemberMachine {
  agentIds: string[];
}

/** The distinct computers of the conversation's agents, online ones and the busiest share first. */
export function channelComputers(members: readonly ChannelMember[] | null | undefined): ChannelComputer[] {
  const out = new Map<string, ChannelComputer>();
  for (const m of members ?? []) {
    if (m.type !== "agent" || !m.machine) continue;
    const seen = out.get(m.machine.id);
    if (seen) seen.agentIds.push(m.id);
    else out.set(m.machine.id, { ...m.machine, agentIds: [m.id] });
  }
  return [...out.values()].sort(
    (a, b) =>
      Number(b.online) - Number(a.online) || b.agentIds.length - a.agentIds.length || a.name.localeCompare(b.name),
  );
}

/** Whether the conversation's agents work on more than one computer. */
export const spansComputers = (computers: readonly ChannelComputer[]) => computers.length >= 2;

/** The computer one agent of the conversation works on, shown beside it only when the agents span several. */
export function agentComputer(
  members: readonly ChannelMember[] | null | undefined,
  agentId: string,
): ChannelMemberMachine | null {
  if (!spansComputers(channelComputers(members))) return null;
  return members?.find((m) => m.type === "agent" && m.id === agentId)?.machine ?? null;
}
