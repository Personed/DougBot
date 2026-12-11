import type { RunPlanItem } from "../api/types";

/*
 * A run's plan as the apps show it (the engine's `run-plan.ts`, docs/adr/doug-0055-redesign-vidro.md): the steps
 * still to come in the agent's pane, and how far it is on the working line ("Montando a planilha · 3 de 4").
 */

/** The steps still to come, in order (the pane draws them after the calls, with an empty dot). */
export const planNext = (plan: readonly RunPlanItem[] | undefined): RunPlanItem[] =>
  (plan ?? []).filter((s) => s.state === "next");

/**
 * Where the run is in its plan: the step it is on (the ones done, plus the one under way) over all of them. Null with
 * no plan, or one of a single step (nothing to count).
 */
export function planPosition(plan: readonly RunPlanItem[] | undefined): { at: number; of: number } | null {
  const steps = plan ?? [];
  if (steps.length < 2) return null;
  const done = steps.filter((s) => s.state === "done").length;
  const now = steps.some((s) => s.state === "now") ? 1 : 0;
  return { at: Math.min(steps.length, Math.max(1, done + now)), of: steps.length };
}
