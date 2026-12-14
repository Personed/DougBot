import { enc, type Requester } from "../api/http";
import type { CalibrationAreaId, CalibrationLevelId, CalibrationModeId, MachineCalibrationView } from "./types";

/** A computer's measurement, `/api/app/organizations/{orgId}/machines/{machineId}/calibration…`. */
export interface CalibrationApi {
  get(orgId: string, machineId: string): Promise<MachineCalibrationView>;
  start(
    orgId: string,
    machineId: string,
    input: { area: CalibrationAreaId; mode: CalibrationModeId },
  ): Promise<MachineCalibrationView>;
  cancel(orgId: string, machineId: string): Promise<MachineCalibrationView>;
  setArea(orgId: string, machineId: string, area: CalibrationAreaId): Promise<MachineCalibrationView>;
  apply(orgId: string, machineId: string, level: CalibrationLevelId): Promise<MachineCalibrationView>;
  undo(orgId: string, machineId: string): Promise<MachineCalibrationView>;
}

export function createCalibrationApi(request: Requester): CalibrationApi {
  const path = (orgId: string, machineId: string) =>
    `/api/app/organizations/${enc(orgId)}/machines/${enc(machineId)}/calibration`;
  return {
    get: (orgId, machineId) => request<MachineCalibrationView>(path(orgId, machineId)),
    start: (orgId, machineId, input) => request<MachineCalibrationView>(path(orgId, machineId), { json: input }),
    cancel: (orgId, machineId) => request<MachineCalibrationView>(path(orgId, machineId), { method: "DELETE" }),
    setArea: (orgId, machineId, area) =>
      request<MachineCalibrationView>(`${path(orgId, machineId)}/area`, { method: "PUT", json: { area } }),
    apply: (orgId, machineId, level) =>
      request<MachineCalibrationView>(`${path(orgId, machineId)}/apply`, { json: { level } }),
    undo: (orgId, machineId) => request<MachineCalibrationView>(`${path(orgId, machineId)}/undo`, { json: {} }),
  };
}
