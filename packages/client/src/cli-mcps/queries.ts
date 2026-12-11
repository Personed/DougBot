import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../api/context";
import { keys } from "../api/keys";
import type { AddCliMcpInput, CliMcpEngineId, CliMcpWriteView, MachineMcpsView, SyncCliMcpInput } from "./types";

/** The servers turned off with one more change: on takes it out of its engine's list, off puts it in. */
export function withToggle(
  view: MachineMcpsView,
  input: { engine: CliMcpEngineId; serverId: string; enabled: boolean },
): MachineMcpsView {
  const list = new Set(view.disabled[input.engine] ?? []);
  if (input.enabled) list.delete(input.serverId);
  else list.add(input.serverId);
  return { ...view, disabled: { ...view.disabled, [input.engine]: [...list].sort() } };
}

/** A computer's CLI servers (the files and the last check, at once). Errors are the caller's to say. */
export function useMachineMcps(orgId: string, machineId: string | null | undefined) {
  const api = useApi();
  return useQuery({
    queryKey: keys.machineMcps(orgId, machineId ?? ""),
    queryFn: () => api.cliMcps.get(orgId, machineId as string),
    enabled: Boolean(machineId),
  });
}

/** "Verificar estado": each CLI's own list run on the computer now. */
export function useCheckMachineMcps(orgId: string, machineId: string | null | undefined) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.cliMcps.check(orgId, machineId as string),
    meta: { silent: true },
    onSuccess: (view) => qc.setQueryData(keys.machineMcps(orgId, machineId ?? ""), view),
  });
}

/** A server on or off for the workspace's turns, shown at once and put back if the server refuses. */
export function useToggleMachineMcp(orgId: string, machineId: string | null | undefined) {
  const api = useApi();
  const qc = useQueryClient();
  const key = keys.machineMcps(orgId, machineId ?? "");
  return useMutation({
    mutationFn: (input: { engine: CliMcpEngineId; serverId: string; enabled: boolean }) =>
      api.cliMcps.toggle(orgId, machineId as string, input),
    meta: { silent: true },
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<MachineMcpsView>(key);
      if (before) qc.setQueryData(key, withToggle(before, input));
      return { before };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.before) qc.setQueryData(key, ctx.before);
    },
    onSuccess: ({ disabled }) => {
      const now = qc.getQueryData<MachineMcpsView>(key);
      if (now) qc.setQueryData(key, { ...now, disabled });
    },
  });
}

const afterWrite = (qc: ReturnType<typeof useQueryClient>, key: readonly unknown[]) => (out: CliMcpWriteView) => {
  const now = qc.getQueryData<MachineMcpsView>(key);
  if (now && out.snapshot) qc.setQueryData(key, { ...now, snapshot: out.snapshot, state: "ready" });
  else void qc.invalidateQueries({ queryKey: key });
};

/** A server written into the chosen CLIs' own files on the computer. */
export function useAddMachineMcp(orgId: string, machineId: string | null | undefined) {
  const api = useApi();
  const qc = useQueryClient();
  const key = keys.machineMcps(orgId, machineId ?? "");
  return useMutation({
    mutationFn: (input: AddCliMcpInput) => api.cliMcps.add(orgId, machineId as string, input),
    meta: { silent: true },
    onSuccess: afterWrite(qc, key),
  });
}

/** A server taken out of the chosen CLIs' own files on the computer. */
export function useRemoveMachineMcp(orgId: string, machineId: string | null | undefined) {
  const api = useApi();
  const qc = useQueryClient();
  const key = keys.machineMcps(orgId, machineId ?? "");
  return useMutation({
    mutationFn: (input: { name: string; engines: CliMcpEngineId[] }) =>
      api.cliMcps.remove(orgId, machineId as string, input),
    meta: { silent: true },
    onSuccess: afterWrite(qc, key),
  });
}

/** Copy one CLI's local MCP config onto the other CLIs directly on the computer. */
export function useSyncMachineMcp(orgId: string, machineId: string | null | undefined) {
  const api = useApi();
  const qc = useQueryClient();
  const key = keys.machineMcps(orgId, machineId ?? "");
  return useMutation({
    mutationFn: (input: SyncCliMcpInput) => api.cliMcps.sync(orgId, machineId as string, input),
    meta: { silent: true },
    onSuccess: afterWrite(qc, key),
  });
}
