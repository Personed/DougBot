import { type BrainPlanItem, brainPlanItems, type PubSub } from "@talos/adapters";
import type { Executor } from "@talos/db";
import { publishChannelEvent } from "./events";
import { type AgentRun, addRunStep } from "./runs";

/*
 * A run's plan (docs/adr/doug-0055-redesign-vidro.md: the agent's pane shows the steps still to come and
 * the working line "3 de 4"): what a computer brain says it will do, as its CLI keeps it (Claude Code's TodoWrite,
 * Codex's plan or to-do list), sent by the runner whole each time it changes (`plan` brain event). Only a computer
 * brain has one: a run on the API (the engine's own tool loop) has none and shows none. The words are the model's own:
 * plain text on one line (`brainPlanItems`), never read as instructions.
 */

/** A step's state: done, under way now, or still to come. */
export type RunPlanState = "done" | "now" | "next";

export interface RunPlanItem {
  text: string;
  state: RunPlanState;
}

const STATE: Record<BrainPlanItem["status"], RunPlanState> = {
  completed: "done",
  in_progress: "now",
  pending: "next",
};

/** The wire's steps (`brainPlanItems` already checked them) as the run keeps and shows them. */
export const runPlanOf = (items: readonly BrainPlanItem[]): RunPlanItem[] =>
  items.map((i) => ({ text: i.text, state: STATE[i.status] }));

/**
 * A plan read back from a run's `context` step (`{ plan }`): only well-formed steps, checked again as the wire's are
 * (a row is data, never trusted to be one). Null without one.
 */
export function runPlanFromStep(data: Record<string, unknown> | null | undefined): RunPlanItem[] | null {
  const raw = data?.plan;
  if (!Array.isArray(raw)) return null;
  const status = { done: "completed", now: "in_progress", next: "pending" } as const;
  const items = brainPlanItems(
    raw.map((i) => {
      const e = (i ?? {}) as { text?: unknown; state?: unknown };
      return { text: e.text, status: status[e.state as RunPlanState] };
    }),
  );
  return items ? runPlanOf(items) : null;
}

/**
 * The brain said its plan: kept as the run's `context` step (a reload reads the latest, `activeRunsIn`) and told to
 * whoever watches the conversation (`agent.plan`), unless the run works in the background (a routine's: no row shows
 * it). The one path for a computer turn's plan.
 */
export async function keepRunPlan(
  deps: { db: Executor; pubsub?: PubSub },
  run: Pick<AgentRun, "id" | "orgId" | "agentId" | "channelId" | "background">,
  threadId: string | null,
  items: readonly BrainPlanItem[],
): Promise<RunPlanItem[]> {
  const plan = runPlanOf(items);
  await addRunStep(deps.db, run, "context", { plan });
  if (!run.background)
    await publishChannelEvent(deps.pubsub, {
      type: "agent.plan",
      channelId: run.channelId,
      threadId,
      runId: run.id,
      agentId: run.agentId,
      plan,
    });
  return plan;
}
