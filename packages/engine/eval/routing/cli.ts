/**
 * The two subscription CLIs the benchmark thinks with, as production does (Claude Code and the Antigravity CLI,
 * signed in on this computer; no API keys). Each call is one print-mode turn in a working folder, read as a stream so
 * the first words' time is known, isolated from this computer's own settings, MCP servers and skills.
 */
import { costNanoUsd } from "@talos/providers";

export interface CliResult {
  text: string;
  /** From the spawn to the first words of the answer (ms); null when none came. */
  firstTextMs: number | null;
  totalMs: number;
  /** What the turn would cost at API prices (USD): a measure of how much of the plan it uses. */
  costUsd: number;
  tokens: { input: number; output: number; cacheRead: number; cacheWrite: number };
  ok: boolean;
  error?: string;
  /** The tools it called, by name, in order. */
  tools: string[];
}

export type ClaudeAlias = "haiku" | "sonnet" | "opus" | "fable";
export type Effort = "low" | "medium" | "high";

const WORK_TOOLS = "Read,Edit,Write,Bash,Glob,Grep,WebSearch,WebFetch";

/** Bun on the PATH for the agents' own test runs (it lives outside the default PATH on this server). */
const PATH = [process.env.BUN_DIR, process.env.PATH].filter(Boolean).join(":");

interface Spawned {
  lines: AsyncIterable<string>;
  exited: Promise<number>;
  stderr: Promise<string>;
  kill(): void;
}

function spawnLines(cmd: string[], cwd: string): Spawned {
  const proc = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", stdin: "ignore", env: { ...process.env, PATH } });
  async function* lines() {
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of proc.stdout) {
      buffer += decoder.decode(chunk, { stream: true });
      let at = buffer.indexOf("\n");
      while (at >= 0) {
        yield buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        at = buffer.indexOf("\n");
      }
    }
    if (buffer.trim()) yield buffer;
  }
  return {
    lines: lines(),
    exited: proc.exited,
    stderr: new Response(proc.stderr).text(),
    kill: () => proc.kill(),
  };
}

// biome-ignore lint/suspicious/noExplicitAny: the CLIs' event lines, read field by field with fallbacks.
function parse(line: string): Record<string, any> | null {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

async function withTimeout(s: Spawned, ms: number, read: () => Promise<void>) {
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    s.kill();
  }, ms);
  try {
    await read();
    const code = await s.exited;
    return { code, timedOut };
  } finally {
    clearTimeout(timer);
  }
}

/** One Claude Code turn on the subscription. `tools: "none"` answers in words only. */
export async function runClaude(o: {
  prompt: string;
  model: ClaudeAlias;
  effort?: Effort;
  cwd: string;
  tools: "none" | "work";
  system?: string;
  timeoutMs?: number;
}): Promise<CliResult> {
  const cmd = [
    "claude",
    "-p",
    o.prompt,
    "--model",
    o.model,
    ...(o.effort ? ["--effort", o.effort] : []),
    "--no-session-persistence",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--strict-mcp-config",
    "--setting-sources",
    "project",
    "--disable-slash-commands",
    "--tools",
    o.tools === "none" ? "" : WORK_TOOLS,
    ...(o.tools === "work" ? ["--permission-mode", "bypassPermissions"] : []),
    ...(o.system ? ["--append-system-prompt", o.system] : []),
  ];
  const started = performance.now();
  const s = spawnLines(cmd, o.cwd);
  const r: CliResult = {
    text: "",
    firstTextMs: null,
    totalMs: 0,
    costUsd: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ok: false,
    tools: [],
  };
  let streamed = "";
  const { code, timedOut } = await withTimeout(s, o.timeoutMs ?? 20 * 60_000, async () => {
    for await (const line of s.lines) {
      const d = parse(line);
      if (!d) continue;
      if (
        d.type === "stream_event" &&
        d.event?.type === "content_block_delta" &&
        d.event.delta?.type === "text_delta"
      ) {
        if (r.firstTextMs === null && d.event.delta.text.trim()) r.firstTextMs = performance.now() - started;
        streamed += d.event.delta.text;
      }
      if (d.type === "assistant") {
        for (const c of d.message?.content ?? []) if (c.type === "tool_use") r.tools.push(c.name);
      }
      if (d.type === "result") {
        r.text = typeof d.result === "string" ? d.result : streamed;
        r.costUsd = d.total_cost_usd ?? 0;
        const u = d.usage ?? {};
        r.tokens = {
          input: u.input_tokens ?? 0,
          output: u.output_tokens ?? 0,
          cacheRead: u.cache_read_input_tokens ?? 0,
          cacheWrite: u.cache_creation_input_tokens ?? 0,
        };
        r.ok = d.subtype === "success" && !d.is_error;
        if (!r.ok) r.error = String(d.result ?? d.subtype).slice(0, 300);
      }
    }
  });
  r.totalMs = performance.now() - started;
  if (!r.text) r.text = streamed;
  if (timedOut) Object.assign(r, { ok: false, error: "timeout" });
  else if (code !== 0 && r.ok)
    Object.assign(r, { ok: false, error: `exit ${code}: ${(await s.stderr).slice(0, 300)}` });
  else if (!r.ok && !r.error) r.error = `exit ${code}: ${(await s.stderr).slice(0, 300)}`;
  return r;
}

/** Gemini's catalog id for an Antigravity model name (`gemini-3.8-flash-medium` → `gemini-3.8-flash`). */
const catalogOf = (model: string) => model.replace(/-(low|medium|high|xhigh|max)$/, "");

/** One Antigravity CLI turn on the Google sign-in. It answers in words; its tools aren't offered work here. */
export async function runAgy(o: {
  prompt: string;
  model: string;
  cwd: string;
  timeoutMs?: number;
}): Promise<CliResult> {
  const cmd = ["agy", "--model", o.model, "--output-format", "stream-json", `-p=${o.prompt}`];
  const started = performance.now();
  const s = spawnLines(cmd, o.cwd);
  const r: CliResult = {
    text: "",
    firstTextMs: null,
    totalMs: 0,
    costUsd: 0,
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    ok: false,
    tools: [],
  };
  let streamed = "";
  const { timedOut } = await withTimeout(s, o.timeoutMs ?? 120_000, async () => {
    for await (const line of s.lines) {
      const d = parse(line);
      if (!d) continue;
      const step = d.step_update;
      if (step?.step_type === "agent_response" && typeof step.text_delta === "string") {
        if (r.firstTextMs === null && step.text_delta.trim()) r.firstTextMs = performance.now() - started;
        streamed += step.text_delta;
      } else if (step?.step_type && step.state === "DONE" && step.step_type !== "user_input") {
        if (step.step_type !== "agent_response") r.tools.push(step.step_type);
      }
      if (d.event === "result") {
        const res = d.result ?? {};
        r.text = res.response ?? streamed;
        r.ok = res.status === "SUCCESS";
        if (!r.ok) r.error = String(res.status ?? "failed");
        const u = res.usage ?? {};
        r.tokens = {
          input: Math.max(0, (u.input_tokens ?? 0) - (u.cache_read_tokens ?? 0)),
          output: (u.output_tokens ?? 0) + (u.thinking_tokens ?? 0),
          cacheRead: u.cache_read_tokens ?? 0,
          cacheWrite: 0,
        };
        try {
          r.costUsd =
            costNanoUsd(catalogOf(o.model), {
              inputTokens: r.tokens.input,
              outputTokens: r.tokens.output,
              cacheReadTokens: r.tokens.cacheRead,
              cacheWriteTokens: 0,
            }) / 1e9;
        } catch {
          r.costUsd = 0;
        }
      }
    }
  });
  r.totalMs = performance.now() - started;
  r.text = r.text.trim() || streamed.trim();
  if (timedOut) Object.assign(r, { ok: false, error: "timeout" });
  return r;
}
