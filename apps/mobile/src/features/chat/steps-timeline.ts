import type { ToolItem, ToolLine } from "@talos/client/lib/work";

/** One step on the steps sheet's line (rule 12 of the redesign): its words, a quiet line under them, where it stands. */
export interface TimelineStep {
  key: string;
  label: string;
  hint: string | null;
  state: "done" | "now" | "next" | "fail" | "stop";
}

/**
 * A run's calls as the sheet's timeline, in order. Narration and messages it read stay out.
 */
export function stepsTimeline(
  items: readonly ToolItem[],
  label: (line: ToolLine) => string,
  hint: (line: ToolLine) => string | null = () => null,
): TimelineStep[] {
  return items.flatMap((i) =>
    i.kind === "call"
      ? [
          {
            key: i.key,
            label: label(i.line),
            hint: hint(i.line),
            state: i.line.state === "run" ? "now" : i.line.state,
          } as const,
        ]
      : [],
  );
}

/** A long work's plan step as the server sends it (`WorkingRun.work.steps`). */
export interface PlanStep {
  text: string;
  state: "todo" | "doing" | "done";
  detail: string | null;
}

/**
 * A long work's plan as the sheet's timeline (the `passos` mockup): its steps in the agent's words, done with their
 * check, the one it is on, and what comes next, each with what it found or uses under it.
 */
export function planTimeline(steps: readonly PlanStep[]): TimelineStep[] {
  return steps.map((s, i) => ({
    key: `plan-${i}`,
    label: s.text,
    hint: s.detail,
    state: s.state === "done" ? "done" : s.state === "doing" ? "now" : "next",
  }));
}
