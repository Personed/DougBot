import {
  COMPUTER_USE_RECENT_MS,
  COMPUTER_USE_STOP_MS,
  COMPUTER_USE_STOPPED,
  type ComputerUseAgent,
} from "@talos/adapters/machine-protocol";
import type { ControlJob } from "@talos/adapters/runner-control";
import { RunnerError } from "./errors";
import { requestUseOf } from "./tool-use";

/**
 * The tray's per-agent Stop on Computer Use (`COMPUTER_USE_STOP_PROTOCOL`): which agents use this computer's screen or
 * a browser now, and which one the person stopped. A stopped agent's screen, browser and person's-apps commands are
 * refused for `COMPUTER_USE_STOP_MS` with `not_allowed`; nothing is killed: its process and turn go on (the refusal is
 * an answer it reads, `COMPUTER_USE_STOPPED`), and every other agent keeps working.
 */
export class ComputerUseStops {
  private readonly stopped = new Map<string, number>();
  constructor(private readonly now: () => number = Date.now) {}

  /** Stops `agentId` from here on. */
  stop(agentId: string): void {
    this.stopped.set(agentId, this.now() + COMPUTER_USE_STOP_MS);
  }

  /** Whether `agentId` is stopped now (a stop past its time is forgotten). */
  isStopped(agentId: string): boolean {
    const until = this.stopped.get(agentId);
    if (until === undefined) return false;
    if (this.now() < until) return true;
    this.stopped.delete(agentId);
    return false;
  }

  /** Throws the clean refusal when `op` uses the screen, a browser or the person's apps for a stopped agent. */
  check(op: string, agentId: string | undefined): void {
    if (!agentId || !gated(op)) return;
    if (this.isStopped(agentId)) throw new RunnerError("not_allowed", COMPUTER_USE_STOPPED);
  }
}

/** The ops a stopped agent no longer gets: what drives or reads the screen or a browser, and the person's apps. */
export function gated(op: string): boolean {
  return requestUseOf(op) !== null || op === "apps.run";
}

/**
 * The agents using the screen or a browser lately, from the jobs the runner tells the app about (`ControlJob.using`):
 * one row per agent, its most recent use first, none stopped.
 */
export function computerUseOf(
  jobs: Iterable<ControlJob>,
  now: number,
  isStopped: (agentId: string) => boolean = () => false,
): ComputerUseAgent[] {
  const byAgent = new Map<string, { name?: string; uses: Map<"computer" | "browser", number> }>();
  for (const job of jobs) {
    const id = job.agent?.id;
    if (!id || !job.using || !job.usingAt) continue;
    const at = Date.parse(job.usingAt);
    if (!Number.isFinite(at) || now - at >= COMPUTER_USE_RECENT_MS || isStopped(id)) continue;
    const row = byAgent.get(id) ?? { ...(job.agent?.name ? { name: job.agent.name } : {}), uses: new Map() };
    row.uses.set(job.using, Math.max(at, row.uses.get(job.using) ?? 0));
    byAgent.set(id, row);
  }
  return [...byAgent.entries()]
    .map(([agentId, row]) => {
      const uses = [...row.uses.entries()].sort((a, b) => b[1] - a[1]);
      return {
        agentId,
        ...(row.name ? { agentName: row.name } : {}),
        using: uses.map(([use]) => use),
        usingAt: new Date(uses[0]?.[1] ?? now).toISOString(),
      };
    })
    .sort((a, b) => Date.parse(b.usingAt) - Date.parse(a.usingAt));
}
