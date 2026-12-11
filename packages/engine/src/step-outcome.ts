/*
 * What a call that did work came to (docs/adr/doug-0055-redesign-vidro.md: the line under a step in the agent's pane),
 * as counts. No imports: the tools that set it load early, and this must not pull the engine in with them.
 */

/**
 * What a call that did work came to, as counts the apps put in words in the reader's language (`places.run.outcome.*`,
 * 14 languages): "3 cartões movidos", "18 posts em 3 clientes", "Tarefa #12 criada". A tool sets it on its result's
 * data (`data.outcome`, built by `stepOutcomeOf` from what it did, never from text); `count` is how many, `of` how many
 * places they were in (clients), `n` the one thing's number (a task's).
 */
export const STEP_OUTCOMES = [
  "cards_created",
  "cards_updated",
  "cards_moved",
  "cards_deleted",
  "posts_read",
  "posts_sent",
  "files_saved",
  "task_created",
  "task_updated",
  "messages_sent",
  "results_found",
] as const;
export type StepOutcomeCode = (typeof STEP_OUTCOMES)[number];
export interface StepOutcome {
  code: StepOutcomeCode;
  count: number;
  of?: number;
  n?: number;
}

const whole = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 1e9 ? v : null);

/** A tool's outcome for its result's `data.outcome`: the code and its numbers, checked. */
export function stepOutcomeOf(code: StepOutcomeCode, count: number, extra: { of?: number; n?: number } = {}) {
  return {
    code,
    count: Math.max(0, Math.floor(count)),
    ...(extra.of !== undefined ? { of: Math.max(0, Math.floor(extra.of)) } : {}),
    ...(extra.n !== undefined ? { n: Math.floor(extra.n) } : {}),
  } satisfies StepOutcome;
}

/** The outcome a finished call's data carries (`data.outcome`), when it is one the apps know; never on a failure. */
export function stepOutcome(step: { isError?: boolean; data?: Record<string, unknown> | null }): StepOutcome | null {
  if (step.isError) return null;
  const raw = step.data?.outcome as Record<string, unknown> | undefined;
  if (!raw || typeof raw !== "object") return null;
  const code = STEP_OUTCOMES.find((c) => c === raw.code);
  const count = whole(raw.count);
  if (!code || count === null) return null;
  const of = whole(raw.of);
  const n = whole(raw.n);
  return { code, count, ...(of !== null ? { of } : {}), ...(n !== null ? { n } : {}) };
}
