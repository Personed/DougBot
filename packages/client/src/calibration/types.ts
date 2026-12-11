/** A computer's measurement as the apps read it (docs/adr/doug-0076-computer-calibration.md). */

export const CALIBRATION_AREA_IDS = ["video", "design", "audio", "texto", "codigo", "ia_local", "pesquisa"] as const;
export type CalibrationAreaId = (typeof CALIBRATION_AREA_IDS)[number];
export const CALIBRATION_MODE_IDS = ["rapido", "padrao", "completo"] as const;
export type CalibrationModeId = (typeof CALIBRATION_MODE_IDS)[number];
export const CALIBRATION_LEVEL_IDS = ["leve", "equilibrado", "desempenho", "maximo"] as const;
export type CalibrationLevelId = (typeof CALIBRATION_LEVEL_IDS)[number];

export interface CalibrationTask {
  label: string;
  time: string | null;
  range: string | null;
  seconds: number | null;
  /** `medido` (measured there), `estimado` (computed from what was measured), `publicado` (third parties' numbers). */
  origin: "medido" | "estimado" | "publicado" | null;
  note: string | null;
}

export interface CalibrationLevel {
  id: CalibrationLevelId;
  name: string;
  summary: string | null;
  lines: string[];
  heavyJobs: number | null;
  agents: number | null;
  model: { name: string; memoryGb: number | null; tokensPerSecond: number | null; fitsNow: boolean | null } | null;
  tasks: CalibrationTask[];
}

export interface MachineCalibration {
  id: string;
  status: "running" | "done" | "failed" | "canceled" | "unsupported";
  area: CalibrationAreaId;
  mode: CalibrationModeId;
  cause: "tools_missing" | "too_long" | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
  measuredAt: string | null;
  /** Why to measure again before applying a level: a week old, or measured on battery. */
  stale: "old" | "battery" | null;
  recommendedLevel: CalibrationLevelId | null;
  appliedLevel: CalibrationLevelId | null;
  appliedAt: string | null;
  canUndo: boolean;
  areas: { id: CalibrationAreaId; name: string | null }[];
  machine: {
    model: string | null;
    chip: string | null;
    memoryGb: number | null;
    cpu: string | null;
    gpuCores: number | null;
    macos: string | null;
  } | null;
  energy: { text: string | null; battery: boolean } | null;
  components: {
    id: string;
    group: string;
    name: string;
    value: string | null;
    unit: string | null;
    relative: number | null;
    note: string | null;
  }[];
  findings: { title: string; text: string | null }[];
  warnings: string[];
  reasons: string[];
  levels: CalibrationLevel[];
}

export interface MachineCalibrationView {
  calibration: MachineCalibration | null;
}
