/**
 * Test fake — the agents' computers (`ApiClient.sandbox`). Mirrors `GET/PUT …/sandbox-settings`,
 * `GET …/agents/{id}/computer` and `PUT …/computer/target`
 * (apps/server/src/routes/app/sandboxes.ts, routes/machines.ts).
 */
import type { AgentWorkspace, AgentWorkspaceFile, ApiClient, ComputerTarget, SandboxSettings } from "@talos/client";
import { ApiError } from "@talos/client";
import { clone, type MockContext } from "./context";
import type { FakeMachines } from "./machines";

export function createFakeSandbox(
  ctx: MockContext,
  log: (method: string, ...args: unknown[]) => void,
  machines?: FakeMachines,
): FakeSandbox {
  /** `PUT …/computer/target`: agent → machine id (absent = none). */
  const targets = new Map<string, string>();
  let remoteSandbox = false;
  const targetOf = (agentId: string): ComputerTarget => {
    const id = targets.get(agentId);
    const m = id ? machines?.peek(id) : undefined;
    return m ? { kind: "machine", machineId: m.id, name: m.name, online: m.online } : { kind: "none" };
  };
  let settings: SandboxSettings = {
    enabled: true,
    execTimeoutSeconds: 120,
    maxTimeoutSeconds: 900,
    requireApproval: false,
  };
  const emptyWorkspace = (): AgentWorkspace => ({
    state: "no_computer",
    machine: null,
    files: [],
    latestScreenshot: null,
    terminal: [],
    filesError: null,
  });
  let workspace = emptyWorkspace();
  const workspaceFiles = new Map<string, AgentWorkspaceFile>();
  return {
    client: {
      settings: async () => clone(settings),
      saveSettings: async (orgId, input) => {
        log("sandbox.saveSettings", orgId, input);
        settings = { ...settings, ...input };
        return clone(settings);
      },
      computer: async (_orgId, agentId) => clone({ target: targetOf(agentId), remoteSandbox }),
      workspace: async () => clone(workspace),
      workspaceFile: async (_orgId, _agentId, path) => {
        const file = workspaceFiles.get(path);
        if (!file) throw new ApiError(404, "not_found", "File not found");
        return clone(file);
      },
      setTarget: async (orgId, agentId, machineId) => {
        log("sandbox.setTarget", orgId, agentId, machineId);
        const before = targets.get(agentId);
        if (machineId) targets.set(agentId, machineId);
        else targets.delete(agentId);
        if (machines) {
          const agents = await ctx.lookup.agents(orgId);
          for (const id of new Set([before, machineId].filter((x): x is string => Boolean(x)))) {
            machines.setAgents(
              id,
              agents.filter((a) => targets.get(a.id) === id).map((a) => ({ id: a.id, name: a.name, handle: a.handle })),
            );
          }
        }
        return targetOf(agentId);
      },
    },
    setWorkspace(view) {
      workspace = view;
    },
    setWorkspaceFile(path, file) {
      workspaceFiles.set(path, file);
    },
    setRemoteSandbox(available) {
      remoteSandbox = available;
    },
  };
}

export interface FakeSandbox {
  client: ApiClient["sandbox"];
  /** What the workspace display reads (`GET …/workspace`). */
  setWorkspace(view: AgentWorkspace): void;
  /** One file `workspaceFile` returns. */
  setWorkspaceFile(path: string, file: AgentWorkspaceFile): void;
  /** Whether the server can provide an ephemeral sandbox. */
  setRemoteSandbox(available: boolean): void;
}
