import { and, asc, type Executor, eq, inArray, schema } from "@talos/db";
import type { AgentsDmReads } from "../agents-dm-reads";
import { UUID } from "../authority";
import { promptPoll, redactCredentials, scrubSignIns, toolCommand, toolDetail } from "../tool-detail";
import { neutralizeUntrusted } from "../untrusted";

/**
 * Formats captured work steps from `agent_run_steps` for `history_read` (`includeWorkSteps`) and replacement-session
 * handoffs (docs/adr/doug-0092-history-recall-and-session-handoff.md). Reads only persisted steps in PostgreSQL (never
 * spawns an old provider CLI process), pairs `tool_call` and `tool_result` by `toolUseId`, caps at 40 steps per run,
 * redacts credentials, omits external/untrusted payloads (`outside: true`), and never exposes raw reasoning or full
 * tool result bodies.
 */

const { agentRuns, agentRunSteps } = schema;

/** Maximum number of captured tool/error steps formatted per run before appending `(later steps left out)`. */
export const WORK_STEPS_PER_RUN_LIMIT = 40;

const COMMAND_MAX = 200;
const DETAIL_MAX = 120;
const ERROR_LINE_MAX = 200;

function clip(text: string, limit: number): string {
  const clean = text.replace(/\s+/gu, " ").trim();
  if (clean.length <= limit) return clean;
  return `${clean.slice(0, limit - 1)}…`;
}

function safeClean(text: string): string {
  return neutralizeUntrusted(scrubSignIns(redactCredentials(text), "••••").text);
}

function extractCommand(name: string, data: Record<string, unknown>, withCode = false): string | null {
  if (data.personal === true) return null;
  if (typeof data.command === "string" && data.command.trim()) return data.command;
  const input =
    data.input && typeof data.input === "object" && !Array.isArray(data.input)
      ? (data.input as Record<string, unknown>)
      : undefined;
  const viaPrompt = toolCommand(name, input);
  if (viaPrompt) return viaPrompt;
  if (withCode && name === "run_code" && typeof input?.code === "string" && input.code.trim()) return input.code;
  if (
    name === "Bash" ||
    name === "execute_bash" ||
    name === "commandExecution" ||
    name === "shell" ||
    name === "exec"
  ) {
    const cmd = input?.command ?? input?.cmd;
    if (typeof cmd === "string" && cmd.trim()) return cmd;
  }
  return null;
}

function extractDetail(name: string, data: Record<string, unknown>): string | null {
  if (data.personal === true) return null;
  if (typeof data.detail === "string" && data.detail.trim()) return data.detail;
  const input =
    data.input && typeof data.input === "object" && !Array.isArray(data.input)
      ? (data.input as Record<string, unknown>)
      : undefined;
  const viaTool = toolDetail(name, input);
  if (viaTool) return viaTool;
  if (!input) return null;
  for (const key of ["file_path", "path", "notebook_path", "query", "title", "url"]) {
    const val = input[key];
    if (typeof val === "string" && val.trim()) {
      // Never include query strings of URLs that might carry tokens.
      if (key === "url") {
        const m = /^https?:\/\/([^/?#\s]+)([^?#\s]*)/i.exec(val.trim());
        if (m) return `${m[1] ?? ""}${m[2] ?? ""}`;
      }
      return val;
    }
  }
  return null;
}

function isOutsideStep(data: Record<string, unknown>): boolean {
  if (data.outside === true || data.external === true) return true;
  const nested = data.data;
  if (nested && typeof nested === "object" && (nested as { outside?: unknown }).outside === true) return true;
  return false;
}

function formatErrorLine(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const firstLine = raw
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!firstLine) return null;
  return clip(safeClean(firstLine), ERROR_LINE_MAX);
}

interface RawStepRow {
  runId: string;
  seq: number;
  kind: "tool_call" | "tool_result" | "error";
  data: Record<string, unknown>;
}

/**
 * How a run's steps are written: `commandMax` the characters of a command kept, `withCode` the code `run_code` ran as
 * its command (a routine's next session reuses the last firing's steps, doug-0068 addendum 2026-12-06).
 */
export interface WorkStepsFormat {
  commandMax?: number;
  withCode?: boolean;
}

/** Formats one run's ordered `tool_call`, `tool_result`, and `error` rows into a `[work steps]` block, or null. */
export function formatRunWorkSteps(rows: readonly RawStepRow[], format: WorkStepsFormat = {}): string | null {
  const commandMax = format.commandMax ?? COMMAND_MAX;
  const resultsByUseId = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    if (row.kind !== "tool_result") continue;
    const useId = typeof row.data.toolUseId === "string" ? row.data.toolUseId : null;
    if (useId) resultsByUseId.set(useId, row.data);
  }

  const consumedUseIds = new Set<string>();
  const formatted: string[] = [];

  for (const row of rows) {
    const data = row.data ?? {};
    if (row.kind === "tool_call") {
      const name = typeof data.name === "string" && data.name.trim() ? data.name.trim() : "step";
      const input =
        data.input && typeof data.input === "object" && !Array.isArray(data.input)
          ? (data.input as Record<string, unknown>)
          : undefined;
      if (promptPoll(name, input)) continue;
      const useId = typeof data.toolUseId === "string" ? data.toolUseId : null;
      const result = useId ? resultsByUseId.get(useId) : undefined;
      if (useId) consumedUseIds.add(useId);

      const failed = result?.isError === true;
      const status = !result ? "unfinished" : failed ? "failed" : "completed";
      const cmd = extractCommand(name, data, format.withCode);
      const detail = cmd ? null : extractDetail(name, data);
      const head = cmd
        ? `$ ${clip(safeClean(cmd), commandMax)} (${status})`
        : `tool ${clip(safeClean(name), 80)}${detail ? ` ${clip(safeClean(detail), DETAIL_MAX)}` : ""} (${status})`;

      const errorLine =
        failed && result && data.personal !== true && !isOutsideStep(result)
          ? formatErrorLine(result.shownContent ?? result.content ?? result.error)
          : null;
      formatted.push(errorLine ? `${head}\n${errorLine}` : head);
      continue;
    }

    if (row.kind === "tool_result") {
      const useId = typeof data.toolUseId === "string" ? data.toolUseId : null;
      if (useId && consumedUseIds.has(useId)) continue;
      const name = typeof data.name === "string" && data.name.trim() ? data.name.trim() : "step";
      if (name === "permission_prompt") continue;
      const failed = data.isError === true;
      const status = failed ? "failed" : "completed";
      const head = `tool ${clip(safeClean(name), 80)} (${status})`;
      const errorLine =
        failed && data.personal !== true && !isOutsideStep(data)
          ? formatErrorLine(data.shownContent ?? data.content ?? data.error)
          : null;
      formatted.push(errorLine ? `${head}\n${errorLine}` : head);
      continue;
    }

    if (row.kind === "error") {
      if (isOutsideStep(data)) continue;
      const reason =
        typeof data.reason === "string" && data.reason.trim()
          ? data.reason.trim()
          : typeof data.code === "string" && data.code.trim()
            ? data.code.trim()
            : "error";
      const head = `error ${clip(safeClean(reason), 80)} (failed)`;
      const errorLine = formatErrorLine(data.message ?? data.detail);
      formatted.push(errorLine ? `${head}\n${errorLine}` : head);
    }
  }

  if (formatted.length === 0) return null;
  const kept = formatted.slice(0, WORK_STEPS_PER_RUN_LIMIT);
  const cut = formatted.length > WORK_STEPS_PER_RUN_LIMIT ? ["(later steps left out)"] : [];
  return ["[work steps]", ...kept, ...cut, "[end work steps]"].join("\n");
}

/**
 * Loads captured work steps in batch for `runIds` that belong to `(orgId, channelId)` and pass `dmReads` when the
 * conversation is an agents-only DM. Returns a map of `runId -> formatted workSteps`.
 */
export async function loadCapturedWorkSteps(
  db: Executor,
  input: {
    orgId: string;
    channelId: string;
    runIds: readonly string[];
    dmReads?: AgentsDmReads | null;
  },
  format: WorkStepsFormat = {},
): Promise<Map<string, string>> {
  const uniqueIds = [...new Set(input.runIds.filter((id) => UUID.test(id)))];
  if (uniqueIds.length === 0) return new Map();

  let allowedRunIds = uniqueIds;
  if (input.dmReads) {
    const checks = await Promise.all(uniqueIds.map((id) => input.dmReads?.ofRun(id)));
    allowedRunIds = uniqueIds.filter((_, i) => checks[i] === true);
    if (allowedRunIds.length === 0) return new Map();
  }

  const rows = await db
    .select({
      runId: agentRunSteps.runId,
      seq: agentRunSteps.seq,
      kind: agentRunSteps.kind,
      data: agentRunSteps.data,
    })
    .from(agentRunSteps)
    .innerJoin(
      agentRuns,
      and(
        eq(agentRuns.id, agentRunSteps.runId),
        eq(agentRuns.orgId, input.orgId),
        eq(agentRuns.channelId, input.channelId),
      ),
    )
    .where(
      and(
        eq(agentRunSteps.orgId, input.orgId),
        inArray(agentRunSteps.runId, allowedRunIds),
        inArray(agentRunSteps.kind, ["tool_call", "tool_result", "error"]),
      ),
    )
    .orderBy(asc(agentRunSteps.runId), asc(agentRunSteps.seq));

  const byRun = new Map<string, RawStepRow[]>();
  for (const row of rows) {
    if (row.kind !== "tool_call" && row.kind !== "tool_result" && row.kind !== "error") continue;
    const list = byRun.get(row.runId) ?? [];
    list.push({
      runId: row.runId,
      seq: row.seq,
      kind: row.kind,
      data: (row.data && typeof row.data === "object" ? row.data : {}) as Record<string, unknown>,
    });
    byRun.set(row.runId, list);
  }

  const out = new Map<string, string>();
  for (const [runId, runRows] of byRun) {
    const formatted = formatRunWorkSteps(runRows, format);
    if (formatted) out.set(runId, formatted);
  }
  return out;
}
