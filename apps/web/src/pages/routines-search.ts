export const ROUTINE_STATUSES = ["all", "attention", "active", "paused", "event", "done"] as const;
export type RoutineStatusFilter = (typeof ROUTINE_STATUSES)[number];
/** Which kind of work shows: everything, routines that repeat, one-off tasks, or the one-off tasks already done (docs/adr/doug-0153-one-off-scheduled-tasks.md). */
export const ROUTINE_KINDS = ["all", "recurring", "once", "done"] as const;
export type RoutineKindTab = (typeof ROUTINE_KINDS)[number];

export const ROUTINE_TRIGGERS = ["all", "schedule", "event"] as const;
export type RoutineTriggerFilter = (typeof ROUTINE_TRIGGERS)[number];

export interface RoutinesSearchState {
  trigger?: RoutineTriggerFilter;
  status?: RoutineStatusFilter;
  kind?: RoutineKindTab;
  q?: string;
  agent?: string;
  done?: boolean;
}
