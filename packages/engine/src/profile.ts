import type { BrainTurnTimings } from "@talos/adapters";
import { countPart, currentQueryCount } from "@talos/db";

export interface StageTiming {
  stage: string;
  ms: number;
  /** SQL statements issued during the stage (in this async context). */
  queries: number;
}

const round = (ms: number) => Math.round(ms * 10) / 10;

/** Splits a unit of work into timed stages with their query counts (per-run breakdown at debug level). */
export function createProfiler() {
  const stages: StageTiming[] = [];
  /**
   * Named parts inside a stage (`time`): the tools, the context, the judges. They may overlap, since parts read in
   * parallel; each counts only its own statements, which count in their stage too.
   */
  const parts: StageTiming[] = [];
  /** Each computer turn's own timings, as the runner said them. */
  const brain: BrainTurnTimings[] = [];
  let at = performance.now();
  let queries = currentQueryCount();
  return {
    mark(stage: string) {
      const now = performance.now();
      const q = currentQueryCount();
      stages.push({ stage, ms: round(now - at), queries: q - queries });
      at = now;
      queries = q;
    },
    /** Times one part of the current stage, from its start to its end, with the statements it ran. */
    async time<T>(part: string, fn: () => Promise<T>): Promise<T> {
      const start = performance.now();
      let n = 0;
      try {
        const { result, queries: q } = await countPart(fn);
        n = q;
        return result;
      } finally {
        parts.push({ stage: part, ms: round(performance.now() - start), queries: n });
      }
    },
    stages,
    parts,
    brain,
    /** The run it profiles, once claimed: its profile is kept with it. */
    run: undefined as { id: string; orgId: string; agentId: string } | undefined,
    total: () => ({
      ms: round(stages.reduce((n, s) => n + s.ms, 0)),
      queries: stages.reduce((n, s) => n + s.queries, 0),
    }),
  };
}
