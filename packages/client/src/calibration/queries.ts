import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useApi } from "../api/context";
import type { CalibrationAreaId, CalibrationLevelId, CalibrationModeId, MachineCalibrationView } from "./types";

/** How often a measurement under way is asked about. */
export const CALIBRATION_POLL_MS = 3000;

export const calibrationKeys = {
  machine: (orgId: string, machineId: string) => ["org", orgId, "machines", "calibration", machineId] as const,
};

/**
 * A computer's latest measurement, asked again while one runs, and what its owner does with it: measure, stop, read
 * it for another kind of work, apply a level, undo. Errors are the caller's to say (`meta.silent`).
 */
export function useMachineCalibration(orgId: string, machineId: string, on = true) {
  const api = useApi();
  const qc = useQueryClient();
  const key = calibrationKeys.machine(orgId, machineId);
  const state = useQuery({
    queryKey: key,
    queryFn: () => api.calibration.get(orgId, machineId),
    enabled: on,
    refetchInterval: (q) => (q.state.data?.calibration?.status === "running" ? CALIBRATION_POLL_MS : false),
  });
  const set = (data: MachineCalibrationView) => qc.setQueryData(key, data);
  const start = useMutation({
    mutationFn: (input: { area: CalibrationAreaId; mode: CalibrationModeId }) =>
      api.calibration.start(orgId, machineId, input),
    meta: { silent: true },
    onSuccess: set,
  });
  const cancel = useMutation({
    mutationFn: () => api.calibration.cancel(orgId, machineId),
    meta: { silent: true },
    onSuccess: set,
  });
  const setArea = useMutation({
    mutationFn: (area: CalibrationAreaId) => api.calibration.setArea(orgId, machineId, area),
    meta: { silent: true },
    onSuccess: set,
  });
  const apply = useMutation({
    mutationFn: (level: CalibrationLevelId) => api.calibration.apply(orgId, machineId, level),
    meta: { silent: true },
    onSuccess: set,
  });
  const undo = useMutation({
    mutationFn: () => api.calibration.undo(orgId, machineId),
    meta: { silent: true },
    onSuccess: set,
  });
  return { calibration: state.data?.calibration ?? null, query: state, start, cancel, setArea, apply, undo };
}
