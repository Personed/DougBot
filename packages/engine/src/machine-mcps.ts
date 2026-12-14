import {
  CLI_MCP_ENGINES,
  CLI_MCP_LIMITS,
  CLI_MCP_PROTOCOL,
  CLI_MCP_TRANSPORTS,
  type CliMcpAddInput,
  type CliMcpEngine,
  type CliMcpSnapshot,
  type CliMcpTurnPolicy,
  type CliMcpWriteResult,
  parseCliMcpSnapshot,
} from "@talos/adapters";
import { and, type Database, eq, isNull, schema } from "@talos/db";
import { recordAudit } from "./audit";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import type { MachineCaller } from "./machine-hub";
import { getMachine, MachineOfflineError, type MachineRow } from "./machines";
import { can, type Membership, requirePermission } from "./organizations";

/**
 * The coding CLIs' own MCP servers on a computer (docs/adr/doug-0152-cli-mcps.md): listed from its runner, turned off
 * for the workspace's turns (`cli_mcp_disabled`, never the computer's files), and added to or removed from the
 * computer's own files by who may write them.
 */

const { machines } = schema;
type MachineCliMcpDisabled = schema.MachineCliMcpDisabled;
type Deps = { db: Database; hub: Pick<MachineCaller, "call" | "status"> };

/** Why the list can't come from the computer now: its app is old, it is offline, or each agent is its own user there. */
export type MachineMcpsState = "ready" | "outdated" | "offline" | "system_mode" | "error";

export interface MachineMcpsView {
  machine: { id: string; name: string; os: string; kind: string; online: boolean; pairedByMe: boolean };
  state: MachineMcpsState;
  /** The last list (now's when `state` is `ready`); null: never listed. */
  snapshot: CliMcpSnapshot | null;
  /** Per engine, the servers turned off for the workspace's turns. */
  disabled: MachineCliMcpDisabled;
  /** What the person may do here. */
  can: { turnOff: boolean; turnOn: boolean; write: boolean };
}

const isSystem = (m: MachineRow) => m.executors?.mode === "system";
const owns = (m: MachineRow, actorId: string) => m.pairedByUserId !== null && m.pairedByUserId === actorId;
const isAdmin = (membership: Membership) => can(membership, "configure") || can(membership, "manage_connectors");
/** The workspace's computers: the server's own, the managed one, or one an admin marked the workspace's. */
const workspaces = (m: MachineRow) => m.kind === "host" || m.kind === "managed" || m.belongsToWorkspace;

function rights(membership: Membership, m: MachineRow, actorId: string): MachineMcpsView["can"] {
  const owner = owns(m, actorId);
  const admin = isAdmin(membership);
  return {
    turnOff: owner || admin,
    turnOn: owner || (admin && workspaces(m)),
    // A person's own files: theirs, or the server's own computer's for whoever configures the workspace.
    write:
      m.kind !== "managed" &&
      !isSystem(m) &&
      (owner || (can(membership, "configure") && m.kind === "host" && m.pairedByUserId === null)),
  };
}

async function machineOf(db: Database, orgId: string, machineId: string): Promise<MachineRow> {
  const machine = await getMachine(db, orgId, machineId);
  if (!machine) throw new NotFoundError("Computer not found", "machine.not_found");
  return machine;
}

const disabledOf = (m: MachineRow): MachineCliMcpDisabled => {
  const raw = (m.cliMcpDisabled ?? {}) as Record<string, unknown>;
  const out: MachineCliMcpDisabled = {};
  for (const engine of CLI_MCP_ENGINES) {
    const list = raw[engine];
    if (Array.isArray(list)) out[engine] = list.filter((v): v is string => typeof v === "string");
  }
  return out;
};

async function storeSnapshot(db: Database, machineId: string, snapshot: CliMcpSnapshot) {
  await db
    .update(machines)
    .set({ cliMcpSnapshot: snapshot as unknown as Record<string, unknown> })
    .where(eq(machines.id, machineId));
}

const viewOf = (
  m: MachineRow,
  actorId: string,
  membership: Membership,
  state: MachineMcpsState,
  snapshot: CliMcpSnapshot | null,
  online: boolean,
): MachineMcpsView => ({
  machine: { id: m.id, name: m.name, os: m.os, kind: m.kind, online, pairedByMe: owns(m, actorId) },
  state,
  snapshot,
  disabled: disabledOf(m),
  can: rights(membership, m, actorId),
});

/**
 * `GET …/machines/{machineId}/mcps`: the computer's CLI servers. Anyone who may read the workspace. With `check` the
 * runner runs each CLI's own `mcp list` (slower); without it, the files and the last check (at once). Offline or an
 * older app: the last list kept, and why.
 */
export async function getMachineMcps(
  deps: Deps,
  actorId: string,
  orgId: string,
  machineId: string,
  opts: { check?: boolean } = {},
): Promise<MachineMcpsView> {
  const membership = await requirePermission(deps.db, actorId, orgId, "read");
  const machine = await machineOf(deps.db, orgId, machineId);
  const kept = parseCliMcpSnapshot(machine.cliMcpSnapshot);
  const status = await deps.hub.status(machine.id).catch(() => null);
  const online = status?.online === true;
  if (isSystem(machine)) return viewOf(machine, actorId, membership, "system_mode", kept, online);
  if ((status?.protocol ?? machine.protocol) < CLI_MCP_PROTOCOL) {
    return viewOf(machine, actorId, membership, "outdated", kept, online);
  }
  if (!online) return viewOf(machine, actorId, membership, "offline", kept, online);
  let reply: { snapshot?: unknown };
  try {
    reply = await deps.hub.call(machine.id, { op: "cli_mcp.list", ...(opts.check ? { check: true } : {}) });
  } catch {
    return viewOf(machine, actorId, membership, "error", kept, online);
  }
  const snapshot = parseCliMcpSnapshot(reply?.snapshot);
  if (!snapshot) return viewOf(machine, actorId, membership, "error", kept, online);
  if (!snapshot.supported) return viewOf(machine, actorId, membership, "system_mode", kept, online);
  await storeSnapshot(deps.db, machine.id, snapshot);
  return viewOf(machine, actorId, membership, "ready", snapshot, online);
}

const engineOf = (v: unknown): CliMcpEngine => {
  if (typeof v === "string" && (CLI_MCP_ENGINES as readonly string[]).includes(v)) return v as CliMcpEngine;
  throw new ValidationError("Unknown CLI", "machine.mcp_invalid");
};

/**
 * `PUT …/machines/{machineId}/mcps/toggle`: a server on or off for the workspace's turns on that computer. Off: the
 * person who connected it or an administrator. On: the person who connected it, or an administrator on the
 * workspace's computers. The computer's files stay as they are.
 */
export async function setMachineMcpEnabled(
  deps: Pick<Deps, "db">,
  actorId: string,
  orgId: string,
  machineId: string,
  input: { engine: string; serverId: string; enabled: boolean },
): Promise<{ disabled: MachineCliMcpDisabled }> {
  const membership = await requirePermission(deps.db, actorId, orgId, "read");
  const engine = engineOf(input.engine);
  const serverId = typeof input.serverId === "string" ? input.serverId.trim() : "";
  if (!serverId || serverId.length > CLI_MCP_LIMITS.id)
    throw new ValidationError("Unknown server", "machine.mcp_invalid");
  const machine = await machineOf(deps.db, orgId, machineId);
  const may = rights(membership, machine, actorId);
  if (input.enabled ? !may.turnOn : !may.turnOff) {
    throw new ForbiddenError(
      input.enabled
        ? "Only the person who connected this computer can turn its servers back on"
        : "Only the person who connected this computer or an administrator can turn its servers off",
      "machine.not_owner",
      { ownerId: machine.pairedByUserId ?? null },
    );
  }
  const disabled = await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select({ cliMcpDisabled: machines.cliMcpDisabled })
      .from(machines)
      .where(and(eq(machines.id, machine.id), isNull(machines.deletedAt)))
      .for("update");
    if (!row) throw new NotFoundError("Computer not found", "machine.not_found");
    const next = disabledOf({ ...machine, cliMcpDisabled: row.cliMcpDisabled });
    const list = new Set(next[engine] ?? []);
    if (input.enabled) list.delete(serverId);
    else list.add(serverId);
    next[engine] = [...list].sort().slice(0, CLI_MCP_LIMITS.servers * 3);
    if (next[engine]?.length === 0) delete next[engine];
    await tx.update(machines).set({ cliMcpDisabled: next }).where(eq(machines.id, machine.id));
    return next;
  });
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "machine.cli_mcp_toggled",
    target: { type: "machine", id: machine.id },
    details: { engine, server: serverId.slice(0, CLI_MCP_LIMITS.name), enabled: input.enabled },
  });
  return { disabled };
}

/** Who may write the computer's own files, and that it can answer now. */
async function writable(deps: Deps, actorId: string, orgId: string, machineId: string) {
  const membership = await requirePermission(deps.db, actorId, orgId, "read");
  const machine = await machineOf(deps.db, orgId, machineId);
  if (machine.kind === "managed") {
    throw new ForbiddenError(
      "This is the workspace's own computer: its CLIs' servers are set by the workspace",
      "machine.managed_access",
    );
  }
  if (!rights(membership, machine, actorId).write) {
    throw new ForbiddenError(
      "Only the person who connected this computer can change its CLIs' servers",
      "machine.not_owner",
      { ownerId: machine.pairedByUserId ?? null },
    );
  }
  const status = await deps.hub.status(machine.id);
  if ((status?.protocol ?? machine.protocol) < CLI_MCP_PROTOCOL) {
    throw new ValidationError(
      "This computer's app is too old to manage its CLIs' MCP servers. Update the app on it.",
      "machine.cli_mcp_outdated",
      { name: machine.name },
    );
  }
  if (!status?.online) throw new MachineOfflineError(machine.name, machine.kind);
  return machine;
}

const enginesOf = (v: unknown): CliMcpEngine[] => {
  const list = Array.isArray(v) ? [...new Set(v)].map(engineOf) : [];
  if (list.length === 0) throw new ValidationError("Choose at least one CLI", "machine.mcp_invalid");
  return list;
};

function writeResultOf(raw: unknown, engines: CliMcpEngine[]): CliMcpWriteResult {
  const r = (raw ?? {}) as { results?: unknown; snapshot?: unknown };
  const results = engines.map((engine) => {
    const said = Array.isArray(r.results)
      ? (r.results as Record<string, unknown>[]).find((x) => x && x.engine === engine)
      : undefined;
    const error = typeof said?.error === "string" ? said.error.slice(0, CLI_MCP_LIMITS.error) : "";
    return { engine, ok: said?.ok === true, ...(error ? { error } : {}) };
  });
  const snapshot = parseCliMcpSnapshot(r.snapshot);
  return { results, ...(snapshot ? { snapshot } : {}) };
}

/**
 * `POST …/machines/{machineId}/mcps`: one server written into the chosen CLIs' own files on the computer. Only the
 * person who connected it (or whoever configures the workspace, on the server's own computer). The values go to the
 * computer's files and nowhere else: the audit names the server, its kind and the CLIs.
 */
export async function addMachineMcp(
  deps: Deps,
  actorId: string,
  orgId: string,
  machineId: string,
  input: CliMcpAddInput,
): Promise<CliMcpWriteResult> {
  const engines = enginesOf(input.engines);
  if (!(CLI_MCP_TRANSPORTS as readonly string[]).includes(input.transport)) {
    throw new ValidationError("Unknown transport", "machine.mcp_invalid");
  }
  const machine = await writable(deps, actorId, orgId, machineId);
  const reply = await deps.hub.call(machine.id, {
    op: "cli_mcp.add",
    name: String(input.name ?? ""),
    engines,
    transport: input.transport,
    ...(input.transport === "stdio"
      ? { command: String(input.command ?? ""), args: (input.args ?? []).map(String), env: input.env ?? {} }
      : { url: String(input.url ?? ""), headers: input.headers ?? {} }),
  });
  const out = writeResultOf(reply, engines);
  if (out.snapshot) await storeSnapshot(deps.db, machine.id, out.snapshot);
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "machine.cli_mcp_added",
    target: { type: "machine", id: machine.id },
    details: {
      server: String(input.name ?? "").slice(0, CLI_MCP_LIMITS.name),
      transport: input.transport,
      engines: out.results.filter((r) => r.ok).map((r) => r.engine),
    },
  });
  return out;
}

/** `POST …/machines/{machineId}/mcps/remove`: a server taken out of the chosen CLIs' own files (who may add). */
export async function removeMachineMcp(
  deps: Deps,
  actorId: string,
  orgId: string,
  machineId: string,
  input: { name: string; engines: CliMcpEngine[] },
): Promise<CliMcpWriteResult> {
  const engines = enginesOf(input.engines);
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > CLI_MCP_LIMITS.name) throw new ValidationError("Unknown server", "machine.mcp_invalid");
  const machine = await writable(deps, actorId, orgId, machineId);
  const reply = await deps.hub.call(machine.id, { op: "cli_mcp.remove", name, engines });
  const out = writeResultOf(reply, engines);
  if (out.snapshot) await storeSnapshot(deps.db, machine.id, out.snapshot);
  // A server gone from a CLI's file is no longer turned off there.
  const removed = new Set(out.results.filter((r) => r.ok).map((r) => r.engine));
  if (removed.size) {
    const next = disabledOf(machine);
    for (const engine of removed) {
      const list = (next[engine] ?? []).filter((id) => id !== name);
      if (list.length) next[engine] = list;
      else delete next[engine];
    }
    await deps.db.update(machines).set({ cliMcpDisabled: next }).where(eq(machines.id, machine.id));
  }
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "machine.cli_mcp_removed",
    target: { type: "machine", id: machine.id },
    details: { server: name.slice(0, CLI_MCP_LIMITS.name), engines: [...removed] },
  });
  return out;
}

/**
 * `POST …/machines/{machineId}/mcps/sync`: match a `user` server across CLIs by copying `fromEngine`'s local config
 * into `toEngines` directly on the computer (who may write). Values stay on the computer and never reach the audit.
 */
export async function syncMachineMcp(
  deps: Deps,
  actorId: string,
  orgId: string,
  machineId: string,
  input: { name: string; fromEngine: string; toEngines: string[] },
): Promise<CliMcpWriteResult> {
  const fromEngine = engineOf(input.fromEngine);
  const toEngines = enginesOf(input.toEngines).filter((e) => e !== fromEngine);
  if (toEngines.length === 0) throw new ValidationError("Choose at least one other CLI", "machine.mcp_invalid");
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > CLI_MCP_LIMITS.name) throw new ValidationError("Unknown server", "machine.mcp_invalid");
  const machine = await writable(deps, actorId, orgId, machineId);
  const reply = await deps.hub.call(machine.id, { op: "cli_mcp.sync", name, fromEngine, toEngines });
  const out = writeResultOf(reply, toEngines);
  if (out.snapshot) await storeSnapshot(deps.db, machine.id, out.snapshot);
  await recordAudit(deps.db, {
    orgId,
    actor: { type: "person", id: actorId },
    action: "machine.cli_mcp_synced",
    target: { type: "machine", id: machine.id },
    details: {
      server: name.slice(0, CLI_MCP_LIMITS.name),
      fromEngine,
      engines: out.results.filter((r) => r.ok).map((r) => r.engine),
    },
  });
  return out;
}

/** A brain's kind as the CLI whose servers it loads. */
export const cliMcpEngineOfBrain = (kind: string): CliMcpEngine | null =>
  kind === "claude_code" ? "claude" : kind === "codex" ? "codex" : kind === "opencode" ? "opencode" : null;

/**
 * What a `work` turn on the computer carries (`BrainTurnRequest.cliMcp`): undefined in system mode and on a computer
 * nobody listed nor turned anything off on, so those turns go as before.
 */
export async function cliMcpPolicyForTurn(
  db: Database,
  orgId: string,
  machineId: string,
  engine: CliMcpEngine,
): Promise<CliMcpTurnPolicy | undefined> {
  const [row] = await db
    .select({
      executors: machines.executors,
      cliMcpDisabled: machines.cliMcpDisabled,
      cliMcpSnapshot: machines.cliMcpSnapshot,
    })
    .from(machines)
    .where(and(eq(machines.id, machineId), eq(machines.orgId, orgId), isNull(machines.deletedAt)));
  if (!row || row.executors?.mode === "system") return undefined;
  const disabled = (row.cliMcpDisabled ?? {}) as Record<string, unknown>;
  const any = CLI_MCP_ENGINES.some((e) => Array.isArray(disabled[e]) && (disabled[e] as unknown[]).length > 0);
  if (!row.cliMcpSnapshot && !any) return undefined;
  const list = Array.isArray(disabled[engine])
    ? (disabled[engine] as unknown[]).filter((v): v is string => typeof v === "string")
    : [];
  return { enabled: true, disabled: list };
}
