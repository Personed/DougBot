import { DESKTOP_USE_PROTOCOL, MAC_DESKTOP_PROTOCOL } from "@talos/adapters";
import type { Database } from "@talos/db";
import { getAgentCached } from "../agents";
import type { MachineCaller, MachineStatus } from "../machine-hub";
import { REMOVED_COMPUTER_MESSAGE } from "../machines";
import { toolMachineId } from "../right-hand-seats";

/** Why the agent can't use its desktop, as a code (for the app) and a sentence (for the agent). */
export type DesktopUseUnavailable =
  | "no_machine"
  | "machine_removed"
  | "outdated"
  | "switched_off"
  | "commands_off"
  | "not_ready"
  | "not_reported";

export type AgentDesktopUseStatus =
  | {
      available: true;
      machineId: string;
      machineName: string;
      online: boolean;
      kind: MachineStatus["kind"];
      os: MachineStatus["os"];
      protocol: number;
    }
  | {
      available: false;
      code: DesktopUseUnavailable;
      machineId: string | null;
      machineName: string | null;
      /** The runner's own reason ("Install what desktop use needs: …"). */
      detail: string | null;
    };

/**
 * Whether `machineId` can serve desktop use right now:
 * - Linux (ADR 0062 §3): protocol >= 21, `desktop` and `commands` switches on, `desktopUse.available`.
 * - Connected macOS (docs/adr/doug-0100-vps-to-mac-direct-bridge.md, ADR 0031 §7): protocol >= 76,
 *   `desktop` switch on, `desktopUse.available` (native Accessibility/CGEvent, no Xvnc/XFCE or `commands` switch).
 */
export async function machineDesktopUseStatus(
  hub: Pick<MachineCaller, "status"> | undefined,
  orgId: string,
  machineId: string | null,
): Promise<AgentDesktopUseStatus> {
  const none = (code: DesktopUseUnavailable, id: string | null = null, name: string | null = null) => ({
    available: false as const,
    code,
    machineId: id,
    machineName: name,
    detail: null,
  });
  if (!machineId || !hub) return none("no_machine");
  const status = await hub.status(machineId);
  if (!status || status.orgId !== orgId) return none("machine_removed", machineId);
  const isConnectedMac = status.os === "darwin" && status.kind === "connected";
  const minProtocol = isConnectedMac ? MAC_DESKTOP_PROTOCOL : DESKTOP_USE_PROTOCOL;
  if (status.protocol < minProtocol) return none("outdated", machineId, status.name);
  if (!status.access?.tools.desktop) return none("switched_off", machineId, status.name);
  if (!isConnectedMac && !status.access.tools.commands) return none("commands_off", machineId, status.name);
  const info = status.executors.desktopUse;
  if (!info) return none("not_reported", machineId, status.name);
  if (!info.available) {
    return { ...none("not_ready", machineId, status.name), detail: info.reason?.slice(0, 500) ?? null };
  }
  return {
    available: true,
    machineId,
    machineName: status.name,
    online: status.online,
    kind: status.kind,
    os: status.os,
    protocol: status.protocol,
  };
}

/**
 * Whether the agent may use its desktop on its own computer (ADR 0062 §3).
 */
export async function agentDesktopUseStatus(
  db: Database,
  hub: Pick<MachineCaller, "status"> | undefined,
  orgId: string,
  agentId: string,
): Promise<AgentDesktopUseStatus> {
  const agent = await getAgentCached(db, orgId, agentId);
  const machineId = await toolMachineId(db, agent);
  return machineDesktopUseStatus(hub, orgId, machineId);
}

/** One sentence for the agent (tool errors) about a desktop it can't use. */
export function desktopUseUnavailableText(s: Extract<AgentDesktopUseStatus, { available: false }>) {
  const on = s.machineName ? `the computer ${s.machineName}` : "your computer";
  switch (s.code) {
    case "no_machine":
      return "Your desktop only runs on a connected computer, and you don't use one. Ask your owner or an admin to choose one for you.";
    case "machine_removed":
      return REMOVED_COMPUTER_MESSAGE;
    case "outdated":
      return `The runner on ${on} is too old for using your desktop. Tell the person: its owner should update it.`;
    case "switched_off":
      return `The desktop is turned off on ${on}. Whoever connected it can turn it on from TALOS; tell the people.`;
    case "commands_off":
      return `Commands are turned off on ${on}, and using your desktop runs them. Whoever connected it can turn them on from TALOS; tell the people.`;
    case "not_ready":
      return `Your desktop can't be used on ${on}${s.detail ? `: ${s.detail}` : ""}. Tell the person.`;
    default:
      return `${on.charAt(0).toUpperCase()}${on.slice(1)} hasn't said whether it can serve your desktop yet; try again after it reconnects.`;
  }
}
