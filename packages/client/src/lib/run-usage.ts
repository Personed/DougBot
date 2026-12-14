import type { RunUsage, RunUsageQuery } from "../api/types";

/*
 * Usage by run (ADR 0063 addendum 2026-12-11): the periods the screen offers and the runs grouped by run, by task or
 * by agent, the four kinds of token apart. Pure, so the web and the phone read the same sums.
 */

export const RUN_USAGE_PERIODS = ["today", "last7", "month", "lastMonth"] as const;
export type RunUsagePeriod = (typeof RUN_USAGE_PERIODS)[number];

export const RUN_USAGE_GROUPS = ["run", "task", "agent"] as const;
export type RunUsageGroup = (typeof RUN_USAGE_GROUPS)[number];

/** A period as the API takes it: from and to, in the person's own day for "today". */
export function runUsageRange(kind: RunUsagePeriod, now = new Date()): RunUsageQuery {
  const to = now.toISOString();
  if (kind === "today") {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return { from: start.toISOString(), to };
  }
  if (kind === "last7") return { from: new Date(now.getTime() - 7 * 24 * 3600_000).toISOString(), to };
  if (kind === "lastMonth") {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    return { from: start.toISOString(), to: end.toISOString() };
  }
  return { from: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(), to };
}

/** The four kinds of token, and the money when the reader sees it. */
export interface RunUsageTotals {
  runs: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  /** Null: no money for this reader, or a run without a price. */
  costUsd: number | null;
  estimated: boolean;
}

/** One line of the table: a run, a task's runs or an agent's runs. */
export interface RunUsageLine {
  key: string;
  /** The run it is, when the line is one run (it opens its steps). */
  run: RunUsage | null;
  /** All constituent runs in this line, ordered chronologically so task drilldowns follow execution order. */
  runs: RunUsage[];
  /** How many constituent runs were agent-to-agent consultations/handoffs. */
  handoffCount: number;
  /** The newest run of the line (its agent, its place, its task). */
  latest: RunUsage;
  agentIds: string[];
  totals: RunUsageTotals;
}

export function emptyTotals(): RunUsageTotals {
  return { runs: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, costUsd: 0, estimated: false };
}

/** Adds a run to its totals. A run without a price leaves the sum without one: never a partial amount. */
export function addRun(totals: RunUsageTotals, run: RunUsage): RunUsageTotals {
  const u = run.usage;
  return {
    runs: totals.runs + 1,
    input: totals.input + u.inputTokens,
    output: totals.output + u.outputTokens,
    cacheRead: totals.cacheRead + u.cacheReadTokens,
    cacheWrite: totals.cacheWrite + u.cacheWriteTokens,
    total: totals.total + u.tokens,
    costUsd: totals.costUsd === null || u.costUsd === null ? null : totals.costUsd + u.costUsd,
    estimated: totals.estimated || u.estimated,
  };
}

const keyOf = (run: RunUsage, group: RunUsageGroup) => {
  if (group === "agent") return `agent:${run.agentId}`;
  if (group === "task") return run.task ? `task:${run.task.id}` : "task:none";
  return `run:${run.runId}`;
};

/**
 * The runs as the table's lines, newest first for runs; tasks and agents by their total, the largest first, runs
 * without a task last as one line.
 */
export function groupRuns(runs: RunUsage[], group: RunUsageGroup): RunUsageLine[] {
  const lines = new Map<string, RunUsageLine>();
  for (const run of runs) {
    const key = keyOf(run, group);
    const line = lines.get(key);
    if (!line) {
      lines.set(key, {
        key,
        run: group === "run" ? run : null,
        runs: [run],
        handoffCount: run.handoff ? 1 : 0,
        latest: run,
        agentIds: [run.agentId],
        totals: addRun(emptyTotals(), run),
      });
      continue;
    }
    line.runs.push(run);
    if (run.handoff) line.handoffCount += 1;
    if (run.createdAt > line.latest.createdAt) line.latest = run;
    if (!line.agentIds.includes(run.agentId)) line.agentIds.push(run.agentId);
    line.totals = addRun(line.totals, run);
  }
  const list = [...lines.values()];
  for (const line of list) {
    if (line.runs.length > 1) {
      line.runs.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.runId.localeCompare(b.runId));
    }
  }
  if (group === "run") return list.sort((a, b) => b.latest.createdAt.localeCompare(a.latest.createdAt));
  return list.sort((a, b) => {
    if (a.key === "task:none") return 1;
    if (b.key === "task:none") return -1;
    return b.totals.total - a.totals.total || a.key.localeCompare(b.key);
  });
}

/** Every run of the list together. */
export function runsTotals(runs: RunUsage[]): RunUsageTotals {
  return runs.reduce(addRun, emptyTotals());
}
