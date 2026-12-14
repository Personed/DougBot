import type { Agent } from "../agents";
import { PRE_WORK_FAILOVER_CAUSES, type TurnFailureCause } from "../turn-failure";

/**
 * When a run of an agent on the lab path is answered by its API model instead of OpenCode
 * (docs/adr/doug-0109-cheap-models-lab-path.md). Kept apart from the rest of the lab path so the AI status and the
 * executor read it without pulling the settings in.
 */

/** Why a run of an agent on the lab path is answered by its API model instead (`LAB_FALLBACK`), by what OpenCode said. */
export const LAB_FALLBACK_CODES: ReadonlySet<string> = new Set([
  // The free models' limit, a CLI that can't start, a computer that can't run it, a runner too old for it.
  "plan_limit",
  "not_logged_in",
  "plan_not_owner",
  "plan_not_shared",
  "opencode_missing",
  "cli_missing",
  "tool_off",
  "exec_disabled",
  "runner_outdated",
  "no_computer",
]);

/**
 * Whether a lab-path agent's run goes on with its API model: OpenCode can't think on its computer (a code of
 * `LAB_FALLBACK_CODES`, or a computer gone past the outage grace), or its provider failed before any work was done
 * (`PRE_WORK_FAILOVER_CAUSES`). Never after the turn worked (its session is where the work is), and a run that already
 * fell back once doesn't again.
 */
export function labFallsBack(
  agent: Pick<Agent, "labFrom">,
  failure: { code: string; cause?: TurnFailureCause; queued?: boolean },
  state: { worked: boolean; again: boolean; computerGone: boolean },
): boolean {
  if (!agent.labFrom || state.worked || state.again || failure.queued) return false;
  if (failure.code === "machine_offline") return state.computerGone;
  return (
    LAB_FALLBACK_CODES.has(failure.code) || (failure.cause !== undefined && PRE_WORK_FAILOVER_CAUSES.has(failure.cause))
  );
}
