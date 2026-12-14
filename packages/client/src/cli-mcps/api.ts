import { enc, type Requester } from "../api/http";
import type {
  AddCliMcpInput,
  CliMcpDisabled,
  CliMcpEngineId,
  CliMcpWriteView,
  MachineMcpsView,
  SyncCliMcpInput,
} from "./types";

/** A computer's CLI MCP servers, `/api/app/organizations/{orgId}/machines/{machineId}/mcps…`. */
export interface CliMcpsApi {
  get(orgId: string, machineId: string): Promise<MachineMcpsView>;
  check(orgId: string, machineId: string): Promise<MachineMcpsView>;
  toggle(
    orgId: string,
    machineId: string,
    input: { engine: CliMcpEngineId; serverId: string; enabled: boolean },
  ): Promise<{ disabled: CliMcpDisabled }>;
  add(orgId: string, machineId: string, input: AddCliMcpInput): Promise<CliMcpWriteView>;
  remove(
    orgId: string,
    machineId: string,
    input: { name: string; engines: CliMcpEngineId[] },
  ): Promise<CliMcpWriteView>;
  sync(orgId: string, machineId: string, input: SyncCliMcpInput): Promise<CliMcpWriteView>;
}

export function createCliMcpsApi(request: Requester): CliMcpsApi {
  const path = (orgId: string, machineId: string) =>
    `/api/app/organizations/${enc(orgId)}/machines/${enc(machineId)}/mcps`;
  return {
    get: (orgId, machineId) => request<MachineMcpsView>(path(orgId, machineId)),
    check: (orgId, machineId) => request<MachineMcpsView>(`${path(orgId, machineId)}/check`, { json: {} }),
    toggle: (orgId, machineId, input) =>
      request<{ disabled: CliMcpDisabled }>(`${path(orgId, machineId)}/toggle`, { method: "PUT", json: input }),
    add: (orgId, machineId, input) => request<CliMcpWriteView>(path(orgId, machineId), { json: input }),
    remove: (orgId, machineId, input) => request<CliMcpWriteView>(`${path(orgId, machineId)}/remove`, { json: input }),
    sync: (orgId, machineId, input) => request<CliMcpWriteView>(`${path(orgId, machineId)}/sync`, { json: input }),
  };
}
