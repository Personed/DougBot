import { randomUUID } from "node:crypto";
import type { EventEmitter } from "node:events";
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import type { CommandProfile, CommandScope } from "@talos/adapters/command-policy";
import {
  type BrainIdleTier,
  type BrainSteerReply,
  type BrainSteerRequest,
  brainIdleTierOf,
  isBrainEffort,
} from "@talos/adapters/machine-protocol";
import { accountEnv, withoutContainers, yieldRoute } from "./accounts";
import {
  CODEX_DIRECT_MCP_CONFIG,
  CODEX_NO_NETWORK,
  type CodexAppRunner,
  type CodexBrainEvent,
  type CodexTurnInput,
  type CodexTurnOptions,
  codexAppPlan,
  codexBridgeOverrides,
  codexCommandCall,
  codexContextOverride,
  codexEffort,
  codexFileChangeCall,
  codexProblem,
  codexSandbox,
  codexThreadKey,
  shellScript,
} from "./brain-codex";
import { codexDisabledOverrides } from "./cli-mcp";
import { CODEX_WINDOWS_CONFIG, codexLaunch } from "./codex-windows";
import { runnerContained } from "./contained";
import { killTree } from "./exec";
import { envValue } from "./executors";
import {
  CODEX_MCP_ENV,
  codexWritableRoots,
  type IpcReply,
  ipcCall,
  type McpTaskInfo,
  newMcpToken,
  permissionPrompt,
} from "./mcp";
import { isInside } from "./paths";
import { endProcessGroupOnExit, PROVIDER_PROCESS_GROUP } from "./process-group";
import type { Spawn } from "./scope-gate";
import { secretsEnvHash } from "./secrets";
import { type ChildProcess, spawn } from "./spawn";
import { WORK_HOLD_LOW_MEM_QUIET_MS, WORK_HOLD_QUIET_MS, WorkHoldTracker } from "./work-hold";

/**
 * Codex brain turns on `codex app-server` (protocol 15, live steering): the
 * JSON-RPC (one JSON object per line on stdio, no `jsonrpc` field) that
 * Codex's IDE extension speaks, so a person's message reaches a turn in
 * progress, as Claude Code's do (`brain.ts`).
 *
 * - One app-server per (agent, session) stays alive between turns (closed
 *   after `idleMs` idle, at most `maxProcesses` kept per agent; the least
 *   recently used idle one goes for a new one; all busy: the turn still gets
 *   its own, and the extra ones close as turns end).
 *   Started with the same `-c` overrides as exec (the agent's writable roots,
 *   our MCP bridge; no network) and the same env (the agent's secrets,
 *   `CODEX_HOME` = the turn's account). A change of folder, roots, account,
 *   secrets or permission profile starts it again; a background turn
 *   (`keepAlive: false`) closes it when it ends.
 * - `initialize` + `initialized`, then the session's Codex thread:
 *   `thread/resume` of the stored id (the threads file exec keeps too), else
 *   `thread/start` with the instructions (`developerInstructions`), always
 *   `cwd`, the profile's sandbox (`read-only` for `plan`, `workspace-write`
 *   for `work`, never the network), `approvalPolicy: "untrusted"` and the
 *   model. Each turn is `turn/start` with the prompt, the model, `effort` and
 *   `serviceTier`, always: Codex keeps a thread's tier until told otherwise.
 * - Approvals (ADR 0053 §3): Codex asks before a command it doesn't trust or a
 *   change outside its sandbox (`item/commandExecution/requestApproval`,
 *   `item/fileChange/requestApproval`); the runner answers with the same
 *   decision Claude Code's permission prompt gets (`permissionPrompt`: deny
 *   list, secrets, plain reads, a `plan` turn's refusals, then the server's
 *   rules or a person), `accept` or `decline`.
 * - Notifications → the same events exec gives: `item/agentMessage/delta`
 *   streamed as text deltas (batched), a completed `commandExecution` /
 *   `fileChange` as an executed `tool_call`, `thread/tokenUsage/updated`
 *   (the thread's totals: the turn's usage is the difference) as `usage`,
 *   `turn/completed` as `done` (the last agent message) or the error.
 * - Our MCP bridge is the process's, not a run's: `mcp --run <process id>`
 *   with a local token; the turn's run and its server token are swapped in
 *   per turn (between turns its calls are refused quietly, as Claude's).
 * - Steering: `turn/steer` with `expectedTurnId` (the turn running now) and
 *   our message `uuid` as `clientUserMessageId`; Codex adds the input at its
 *   next model request and emits it as a `userMessage` item whose `clientId`
 *   is that uuid: `steer_read`. "No active turn" or another turn id: `no_turn`
 *   (the engine keeps the message for the next turn). An urgent one ("Parar e
 *   mandar") is `turn/interrupt` (the turn ends `interrupted`, what it did so
 *   far stays in the thread) and a new `turn/start` with the messages, in the
 *   same `brain.turn`: the protocol has no "read it now" for steered input,
 *   and interrupting stops a long command at once, as stop-and-send means.
 * - `codex exec` instead (its turns answer steering with `unsupported`): an
 *   HTTP bridge (its token is per run), a Codex older than
 *   `CODEX_APP_MIN_VERSION`, all processes busy, an app-server that fails to
 *   start or to `initialize` (remembered for that binary and version), or one
 *   that dies mid-turn (that turn runs again with exec, resuming the thread).
 *   A turn where Codex would load someone's own rules runs on exec as well,
 *   which leaves them out (`codexRulesNear` in `runCodexTurn`): an allow there
 *   would run a command outside the sandbox and never ask the runner.
 * - Windows (`codex-windows.ts`): MXC named in `-c`, `approvalPolicy: "never"`
 *   (nothing asks: the command policy doesn't read PowerShell, so the sandbox
 *   is the limit, as for exec), and any approval Codex asks all the same is
 *   declined.
 *
 * The protocol shapes below are the minimum this file reads, copied from
 * `codex app-server generate-ts` of codex-cli 0.163.0 (`ClientRequest`,
 * `ServerNotification`, `v2/*`); `apps/server/scripts/probe-codex-app-server.ts`
 * checks them against a real CLI.
 */

/** The first Codex whose app-server has `turn/steer` and the shapes below: older ones run their turns on `codex exec`. */
export const CODEX_APP_MIN_VERSION = "0.163.0";
export const CODEX_APP_IDLE_MS = 30 * 60_000;
export const CODEX_APP_MAX_PROCESSES = 1;
/** Text deltas are sent at most this often (batched), as Claude Code's. */
export const CODEX_APP_DELTA_MS = 50;
const START_TIMEOUT_MS = 20_000;
const RPC_TIMEOUT_MS = 60_000;
/** `turn/steer` and `turn/interrupt` answer at once. */
const STEER_RPC_MS = 5_000;
/** `thread/backgroundTerminals/list` and `thread/unsubscribe` best-effort timeout (doug-0095 §2). */
const THREAD_CHECK_TIMEOUT_MS = 1_500;
const RECLAIM_EXIT_MS = 2_000;
const CLOSE_GRACE_MS = 3_000;
const STDERR_KEEP = 4000;

// ── Protocol (codex-cli 0.163.0, `codex app-server generate-ts`) ─────────────

/** `v2/UserInput`, the text variant. */
type UserInput = { type: "text"; text: string; text_elements: never[] };
/** `v2/TurnError`. */
interface TurnError {
  message: string;
  /** `v2/CodexErrorInfo`: "usageLimitExceeded", "unauthorized", … or an object. */
  codexErrorInfo: unknown;
  additionalDetails: string | null;
}
/** `v2/Turn` (the fields read). */
interface Turn {
  id: string;
  status: "completed" | "interrupted" | "failed" | "inProgress";
  error: TurnError | null;
}
/** `v2/TokenUsageBreakdown`. */
interface TokenUsageBreakdown {
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
}
/** `v2/ThreadTokenUsage`: `total` is the thread's, `last` the last model request's. */
interface ThreadTokenUsage {
  total: TokenUsageBreakdown;
  last: TokenUsageBreakdown;
  modelContextWindow?: number | null;
}
/** `ThreadStartResponse` / `ThreadResumeResponse` / `TurnStartResponse` (the fields read). */
type ThreadResponse = { thread: { id: string } };
type TurnStartResponse = { turn: Turn };

const text = (t: string): UserInput => ({ type: "text", text: t, text_elements: [] });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

/** `codex-cli 0.163.0` ≥ `min` (an unreadable version never is). */
export function codexAtLeast(version: string | undefined, min = CODEX_APP_MIN_VERSION): boolean {
  const parse = (s: string | undefined) =>
    /(\d+)\.(\d+)\.(\d+)/
      .exec(s ?? "")
      ?.slice(1)
      .map(Number) ?? null;
  const have = parse(version);
  const want = parse(min) as number[];
  if (!have) return false;
  for (let i = 0; i < 3; i++) if ((have[i] ?? 0) !== (want[i] ?? 0)) return (have[i] ?? 0) > (want[i] ?? 0);
  return true;
}

/**
 * The `codex app-server` arguments: our `-c` overrides (a process serves one folder, one set of roots
 * and one permission profile). No network in the sandbox (ADR 0053 §3): a command that needs it asks,
 * and the command policy answers. Its writable roots are ours too (none but the agent's folders),
 * whatever the Codex home's config says.
 */
export function codexAppServerArgs(input: {
  /** The process id: our MCP bridge is `mcp --run <id>` (`McpTaskInfo` in the bridge's registry). */
  processId: string;
  mcp?: { command?: string[] };
  writableRoots?: string[];
  /** Protocol 28: the agent's context limit (a process serves one). */
  contextTokens?: number;
  /** Windows: the sandbox, named (`CODEX_WINDOWS_CONFIG`). */
  windows?: boolean;
  /** docs/adr/doug-0152-cli-mcps.md: the computer's own servers turned off (a `work` process only). */
  mcpDisabled?: string[];
}): string[] {
  return [
    "app-server",
    "-c",
    "features.fast_mode=true",
    "-c",
    CODEX_NO_NETWORK,
    "-c",
    codexWritableRoots(input.writableRoots ?? []),
    ...(input.windows ? CODEX_WINDOWS_CONFIG.flatMap((c) => ["-c", c]) : []),
    ...codexContextOverride(input.contextTokens),
    ...codexDisabledOverrides(input.mcpDisabled ?? []).flatMap((c) => ["-c", c]),
    ...(input.mcp
      ? [CODEX_DIRECT_MCP_CONFIG, ...codexBridgeOverrides({ runId: input.processId, ...input.mcp })].flatMap((o) => [
          "-c",
          o,
        ])
      : []),
  ];
}

/**
 * A thread's sandbox and approval policy for the turn's profile (`thread/start`, `thread/resume`):
 * `plan` reads in a read-only sandbox, `work` writes in its folders; neither has the network. Codex
 * asks before anything else (`untrusted`), and the runner answers with the command policy. On Windows
 * nothing asks (`never`): the sandbox is the limit (`codex-windows.ts`).
 */
export const codexThreadPolicy = (profile: CommandProfile, windows = false) => ({
  sandbox: codexSandbox(profile),
  // On Windows, and in a contained runner's work turn (doug-0080), the sandbox is the limit and nothing asks.
  approvalPolicy: windows || (profile === "work" && runnerContained()) ? ("never" as const) : ("untrusted" as const),
});

// ── JSON-RPC client ──────────────────────────────────────────────────────────

/** A JSON-RPC error from the app-server (`code` -1: it exited or didn't answer). */
export class CodexRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/** The answer to a request the app-server sends the runner. */
export type ServerRequestAnswer = { result: unknown } | { error: { code: number; message: string } };
/** Answers the app-server's requests of a turn (null: not this turn's; the default answer goes). */
export type ServerRequestHandler = (
  method: string,
  params: Record<string, unknown>,
) => Promise<ServerRequestAnswer> | null;

/** Server requests no turn handles (between turns, or legacy ones): refused, so a request never hangs a turn. */
function serverRequestAnswer(method: string): ServerRequestAnswer {
  switch (method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
      return { result: { decision: "decline" } };
    case "execCommandApproval":
    case "applyPatchApproval":
      return { result: { decision: { denied: { rejection: "Not allowed on this computer." } } } };
    default:
      return { error: { code: -32601, message: `The agentes runner doesn't answer ${method}` } };
  }
}

/** A running `codex app-server` on stdio. */
export class CodexAppClient {
  readonly child: ChildProcess;
  exited = false;
  stderr = "";
  private nextId = 1;
  private readonly pending = new Map<
    number,
    { resolve(v: unknown): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> }
  >();
  private readonly listeners = new Set<(method: string, params: Record<string, unknown>) => void>();
  private readonly exitHandlers = new Set<() => void>();
  private requestHandler: ServerRequestHandler | null = null;

  constructor(
    file: string,
    args: string[],
    opts: { cwd: string; env: NodeJS.ProcessEnv; spawn?: Spawn; windowsVerbatimArguments?: boolean },
  ) {
    this.child = (opts.spawn ?? spawn)(file, args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ["pipe", "pipe", "pipe"],
      // Its own process group: closing or exiting takes its MCP children along (`endProcessGroupOnExit`).
      detached: PROVIDER_PROCESS_GROUP,
      windowsHide: true,
      ...(opts.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
    endProcessGroupOnExit(this.child);
    const events = this.child as unknown as EventEmitter;
    events.on("error", (err: Error) => {
      this.stderr = `${this.stderr}${err.message}\n`.slice(-STDERR_KEEP);
      this.markExit();
    });
    events.on("exit", () => this.markExit());
    this.child.stdin?.on("error", () => {});
    this.child.stderr?.setEncoding("utf8");
    this.child.stderr?.on("data", (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-STDERR_KEEP);
    });
    if (this.child.stdout) {
      const rl = createInterface({ input: this.child.stdout, crlfDelay: Number.POSITIVE_INFINITY });
      (rl as unknown as EventEmitter).on("line", (line: string) => this.line(line));
    }
  }

  private line(raw: string) {
    let msg: unknown;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isObj(msg)) return;
    const method = typeof msg.method === "string" ? msg.method : null;
    const id = typeof msg.id === "number" || typeof msg.id === "string" ? msg.id : null;
    if (method && id !== null) {
      const params = isObj(msg.params) ? msg.params : {};
      const handled = this.requestHandler?.(method, params) ?? null;
      if (!handled) {
        this.send({ id, ...serverRequestAnswer(method) });
        return;
      }
      // Answered when decided (a person may be asked); a failure refuses, never hangs the turn.
      handled.then(
        (answer) => this.send({ id, ...answer }),
        () => this.send({ id, ...serverRequestAnswer(method) }),
      );
      return;
    }
    if (method) {
      const params = isObj(msg.params) ? msg.params : {};
      for (const l of [...this.listeners]) l(method, params);
      return;
    }
    if (typeof id !== "number") return;
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    if (isObj(msg.error)) p.reject(new CodexRpcError(num(msg.error.code), str(msg.error.message) || "error"));
    else p.resolve(msg.result);
  }

  private send(msg: unknown) {
    if (this.exited) return;
    try {
      this.child.stdin?.write(`${JSON.stringify(msg)}\n`);
    } catch {
      // gone: the exit handler settles
    }
  }

  private markExit() {
    if (this.exited) return;
    this.exited = true;
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new CodexRpcError(-1, "Codex app-server exited"));
      this.pending.delete(id);
    }
    // Lines still buffered in readline arrive first.
    setImmediate(() => {
      for (const h of [...this.exitHandlers]) h();
    });
  }

  request<T>(method: string, params: unknown, timeoutMs = RPC_TIMEOUT_MS): Promise<T> {
    if (this.exited) return Promise.reject(new CodexRpcError(-1, "Codex app-server exited"));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CodexRpcError(-1, `Codex app-server didn't answer ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.send({ id, method, params });
    });
  }

  notify(method: string, params?: unknown) {
    this.send(params === undefined ? { method } : { method, params });
  }

  onNotification(handler: (method: string, params: Record<string, unknown>) => void): () => void {
    this.listeners.add(handler);
    return () => this.listeners.delete(handler);
  }

  /** The turn in progress answers the app-server's requests (its approvals); null between turns. */
  onRequest(handler: ServerRequestHandler | null) {
    this.requestHandler = handler;
  }

  onExit(handler: () => void): () => void {
    if (this.exited) {
      setImmediate(handler);
      return () => {};
    }
    this.exitHandlers.add(handler);
    return () => this.exitHandlers.delete(handler);
  }

  /** Active background terminals on `threadId` (`thread/backgroundTerminals/list`); `[]` on error or older CLIs. */
  async listBackgroundTerminals(threadId: string): Promise<string[]> {
    if (this.exited || !threadId) return [];
    try {
      const res = await this.request<unknown>("thread/backgroundTerminals/list", { threadId }, THREAD_CHECK_TIMEOUT_MS);
      const items = Array.isArray(res)
        ? res
        : isObj(res) && Array.isArray(res.data)
          ? res.data
          : isObj(res) && Array.isArray(res.terminals)
            ? res.terminals
            : [];
      return items.map((it, idx) =>
        isObj(it) ? str(it.id) || str(it.terminalId) || str(it.processId) || JSON.stringify(it) : String(it ?? idx),
      );
    } catch {
      return [];
    }
  }

  /** Best-effort `thread/unsubscribe` before closing an idle app-server (doug-0095 §2). */
  async unsubscribeThread(threadId: string): Promise<void> {
    if (this.exited || !threadId) return;
    try {
      await this.request("thread/unsubscribe", { threadId }, THREAD_CHECK_TIMEOUT_MS);
    } catch {
      // Older Codex CLIs (-32601) or unresponsive servers close via stdin/signals.
    }
  }

  /** Ends its input (the app-server exits) and kills the group if it lingers. */
  close(graceMs = CLOSE_GRACE_MS) {
    if (this.exited) return;
    try {
      this.child.stdin?.end();
    } catch {}
    const t = setTimeout(() => {
      if (this.exited) return;
      killTree(this.child, "SIGTERM");
      const k = setTimeout(() => {
        if (!this.exited) killTree(this.child, "SIGKILL");
      }, CLOSE_GRACE_MS);
      k.unref?.();
    }, graceMs);
    t.unref?.();
  }
}

// ── Notifications → brain events ─────────────────────────────────────────────

/** Where an image Codex made is kept in the agent's folder, for the server to fetch. */
export const CODEX_IMAGES_FOLDER = "generated-images";
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

/**
 * An image Codex's own tool made (`imageGeneration`). Codex keeps it in its sign-in's folder, which the conversation
 * never sees: a copy goes to the agent's folder and a `file` event tells the server to show it with the reply.
 * Returns the copy's path relative to `folder`, or null when there is no image to keep.
 */
function keepCodexImage(item: Record<string, unknown>, id: string, folder: string): string | null {
  try {
    const saved = str(item.savedPath);
    const fromFile = saved !== "" && existsSync(saved);
    // No file it could reach (another user's folder, an older Codex): the item carries the image itself.
    const bytes = fromFile ? null : Buffer.from(str(item.result), "base64");
    if (bytes && bytes.byteLength === 0) return null;
    const ext = IMAGE_EXTENSIONS.has(path.extname(saved).toLowerCase()) ? path.extname(saved).toLowerCase() : ".png";
    const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
    const name = `image-${stamp}-${id.replace(/[^a-zA-Z0-9]/g, "").slice(-6) || "codex"}${ext}`;
    const dir = path.join(folder, CODEX_IMAGES_FOLDER);
    mkdirSync(dir, { recursive: true });
    if (bytes) writeFileSync(path.join(dir, name), bytes);
    else copyFileSync(saved, path.join(dir, name));
    return `${CODEX_IMAGES_FOLDER}/${name}`;
  } catch {
    return null;
  }
}

/** `imageGeneration` as an executed `tool_call`, and the `file` event of the image it made. */
export function codexImageEvents(
  item: Record<string, unknown>,
  id: string,
  folder: string | undefined,
  clean: (text: string) => string,
): CodexBrainEvent[] {
  const prompt = clean(str(item.revisedPrompt)).slice(0, 500);
  const call = (content: string, isError = false): CodexBrainEvent => ({
    type: "tool_call",
    id,
    name: "image_generation",
    input: prompt ? { prompt } : {},
    executed: { content, ...(isError ? { isError: true } : {}) },
  });
  if (isObj(item.failure)) {
    // Seconds since the epoch, as Codex's other limits say theirs.
    const resets = typeof item.failure.resetsAt === "number" ? new Date(item.failure.resetsAt * 1000) : null;
    const until = resets && !Number.isNaN(resets.getTime()) ? ` until ${resets.toISOString()}` : "";
    return [call(`The plan's image limit was reached${until}.`, true)];
  }
  const kept = folder ? keepCodexImage(item, id, folder) : null;
  if (!kept) return [call("Codex made no image.", true)];
  return [call(`Saved ${kept} in your folder.`), { type: "file", path: kept }];
}

const usageDiff = (a: TokenUsageBreakdown, b: TokenUsageBreakdown): TokenUsageBreakdown => ({
  totalTokens: Math.max(0, num(a.totalTokens) - num(b.totalTokens)),
  inputTokens: Math.max(0, num(a.inputTokens) - num(b.inputTokens)),
  cachedInputTokens: Math.max(0, num(a.cachedInputTokens) - num(b.cachedInputTokens)),
  cacheWriteInputTokens: Math.max(0, num(a.cacheWriteInputTokens) - num(b.cacheWriteInputTokens)),
  outputTokens: Math.max(0, num(a.outputTokens) - num(b.outputTokens)),
  reasoningOutputTokens: Math.max(0, num(a.reasoningOutputTokens) - num(b.reasoningOutputTokens)),
});

const CODEX_APP_TOOLS = new Set(["commandExecution", "fileChange", "mcpToolCall", "imageGeneration", "webSearch"]);

/**
 * App-server notifications of one `brain.turn` (one or more Codex turns, with
 * "Parar e mandar") → the events `codex exec` gives for a turn.
 */
export class CodexAppMapper {
  /** Final answer message of the Codex turn running now (ADR doug-0094). */
  private finalAnswer?: string;
  /** Commentary message emitted after the last tool step; promoted if no final answer follows. */
  private postToolCommentary?: string;
  private postToolCommentaryId?: string;
  /** Phase recorded from `item/started` (`commentary` vs `final_answer`), by item id. */
  private readonly itemPhases = new Map<string, string>();
  /** Agent messages already sent, streamed or whole (by item id): Codex may complete one twice. */
  private readonly sent = new Set<string>();
  private lastDeltaItem: string | null = null;
  private anyText = false;
  /** The thread's totals before this `brain.turn`, and now. */
  private base?: TokenUsageBreakdown;
  private total?: TokenUsageBreakdown;
  /** Model requests of this `brain.turn`, and the most input one read. */
  private calls = 0;
  private maxContext = 0;
  /** Latest single-call context occupancy and model context window (docs/adr/doug-0093-stable-cli-session.md). */
  private lastContext?: number;
  private contextWindow?: number;
  /** An `error` notification Codex won't retry (the turn's own error says more). */
  lastError?: string;
  /** The turn ran a command, changed a file or called our bridge: a cut now loses work the API couldn't see. */
  private worked = false;

  get lastContextTokens(): number | undefined {
    return this.lastContext;
  }

  get windowTokens(): number | undefined {
    return this.contextWindow;
  }

  /** Resets per-turn accumulation after pre-turn compaction while keeping the latest context occupancy and window. */
  resetBase() {
    this.base = undefined;
    this.total = undefined;
    this.calls = 0;
    this.maxContext = 0;
  }

  constructor(
    private readonly opts: {
      cwd: string;
      /** The agent's folder: where an image Codex makes is kept. */
      folder?: string;
      model?: string;
      redact?: (text: string) => string;
    },
  ) {}

  private clean(t: string) {
    return this.opts.redact ? this.opts.redact(t) : t;
  }

  private rel(p: string) {
    if (!p || !this.opts.cwd) return p;
    const abs = path.resolve(this.opts.cwd, p);
    return isInside(this.opts.cwd, abs) ? path.relative(this.opts.cwd, abs).split(path.sep).join("/") : p;
  }

  /** Text for the live view; messages after the first are set apart by a blank line. Redacted by the caller. */
  private textOf(itemId: string, delta: string): string {
    const sep = this.lastDeltaItem !== itemId && this.anyText ? "\n\n" : "";
    this.lastDeltaItem = itemId;
    this.anyText = true;
    return sep + delta;
  }

  /** `item/agentMessage/delta`. */
  delta(params: Record<string, unknown>): string {
    const itemId = str(params.itemId);
    const delta = str(params.delta);
    if (!delta) return "";
    this.sent.add(itemId);
    return this.textOf(itemId, delta);
  }

  /** `item/started`: records message phase and clears pre-tool narration when a tool begins (ADR doug-0094). */
  started(item: Record<string, unknown>) {
    const id = str(item.id);
    if (item.type === "agentMessage" && id && str(item.phase)) {
      this.itemPhases.set(id, str(item.phase));
      return;
    }
    if (CODEX_APP_TOOLS.has(str(item.type))) {
      this.finalAnswer = undefined;
      this.postToolCommentary = undefined;
      this.postToolCommentaryId = undefined;
    }
  }

  /** `item/completed`: executed tool calls, the answer, and the text of a message that wasn't streamed. */
  completed(item: Record<string, unknown>): { events: CodexBrainEvent[]; text?: string } {
    const id = str(item.id) || `codex-${randomUUID()}`;
    if (CODEX_APP_TOOLS.has(str(item.type))) {
      this.worked = true;
      this.finalAnswer = undefined;
      this.postToolCommentary = undefined;
      this.postToolCommentaryId = undefined;
    }
    switch (item.type) {
      case "agentMessage": {
        const t = str(item.text);
        const cleaned = this.clean(t).trim();
        const phase = str(item.phase) || this.itemPhases.get(id) || "";
        this.itemPhases.delete(id);
        if (!cleaned) return { events: [] };
        if (phase === "commentary") {
          this.postToolCommentary = cleaned;
          this.postToolCommentaryId = id;
          return { events: [] };
        }
        this.finalAnswer = cleaned;
        if (this.sent.has(id)) return { events: [] };
        this.sent.add(id);
        return { events: [], text: this.textOf(id, t) };
      }
      case "commandExecution":
        return {
          events: [
            codexCommandCall(
              {
                id,
                command: str(item.command),
                output: str(item.aggregatedOutput),
                exitCode: typeof item.exitCode === "number" ? item.exitCode : null,
                status: str(item.status),
              },
              (t) => this.clean(t),
            ),
          ],
        };
      case "fileChange": {
        const changes = (Array.isArray(item.changes) ? item.changes : []).flatMap((c: unknown) =>
          isObj(c) && str(c.path)
            ? [{ path: this.rel(str(c.path)), kind: (isObj(c.kind) && str(c.kind.type)) || "update" }]
            : [],
        );
        const status = str(item.status);
        return { events: [codexFileChangeCall({ id, changes, failed: status === "failed" || status === "declined" })] };
      }
      case "imageGeneration":
        return { events: codexImageEvents(item, id, this.opts.folder, (t) => this.clean(t)) };
      default:
        // Our bridge's calls (`mcpToolCall`) aren't repeated (the engine ran them); the rest isn't a tool call.
        return { events: [] };
    }
  }

  /** `thread/tokenUsage/updated`. */
  usage(tokenUsage: unknown) {
    if (!isObj(tokenUsage)) return;
    const u = tokenUsage as unknown as Partial<ThreadTokenUsage>;
    if (typeof u.modelContextWindow === "number" && Number.isFinite(u.modelContextWindow) && u.modelContextWindow > 0) {
      this.contextWindow = Math.round(u.modelContextWindow);
    }
    if (isObj(u.last)) {
      const lastTotal =
        typeof u.last.totalTokens === "number" && Number.isFinite(u.last.totalTokens) && u.last.totalTokens > 0
          ? Math.round(u.last.totalTokens)
          : typeof u.last.inputTokens === "number" && Number.isFinite(u.last.inputTokens) && u.last.inputTokens > 0
            ? Math.round(u.last.inputTokens)
            : undefined;
      if (lastTotal !== undefined) this.lastContext = lastTotal;
    }
    if (!isObj(u.total)) return;
    // The first one of this `brain.turn`: the thread's totals before its first model request.
    if (!this.base) this.base = isObj(u.last) ? usageDiff(u.total, u.last) : u.total;
    // Totals, not sums: Codex says the same usage again (rate-limit updates) without counting twice.
    if (!this.total || num(u.total.totalTokens) > num(this.total.totalTokens)) {
      this.calls++;
      // Codex counts cached input inside `inputTokens`: the request's whole context.
      if (isObj(u.last)) this.maxContext = Math.max(this.maxContext, num(u.last.inputTokens));
    }
    this.total = u.total;
  }

  /** A Codex turn ended and another starts in the same `brain.turn` ("Parar e mandar"): its answer, if it had one. */
  nextTurn(): string | undefined {
    const a = this.finalAnswer || this.postToolCommentary;
    this.finalAnswer = undefined;
    this.postToolCommentary = undefined;
    this.postToolCommentaryId = undefined;
    return a;
  }

  /** `turn/completed`: `usage` (only when reported, never fake zeros) + `done` (held answers first), or how it failed. */
  end(turn: Turn, sessionId: string, held: string[]): CodexBrainEvent[] {
    if (turn.status === "completed") {
      const u = this.base && this.total ? usageDiff(this.total, this.base) : undefined;
      const promoted = !this.finalAnswer && Boolean(this.postToolCommentary);
      const picked = this.finalAnswer?.trim() || this.postToolCommentary?.trim() || "";
      const answer = [...held, picked]
        .map((part) => part.trim())
        .filter(Boolean)
        .join("\n\n");
      const promotedDelta: CodexBrainEvent[] =
        promoted && picked && (!this.postToolCommentaryId || !this.sent.has(this.postToolCommentaryId))
          ? [{ type: "text_delta", text: picked }]
          : [];
      const events: CodexBrainEvent[] = [...promotedDelta];
      if (u) {
        events.push({
          type: "usage",
          input: u.inputTokens,
          output: u.outputTokens,
          source: "plan",
          ...(this.opts.model ? { model: this.opts.model } : {}),
          // Codex counts cached input inside `inputTokens`.
          ...(u.cachedInputTokens > 0 ? { cacheRead: u.cachedInputTokens } : {}),
          ...(u.cacheWriteInputTokens > 0 ? { cacheWrite: u.cacheWriteInputTokens } : {}),
          ...(this.calls > 0 ? { calls: this.calls } : {}),
          ...(this.maxContext > 0 ? { maxContext: this.maxContext } : {}),
          ...(this.lastContext && this.lastContext > 0 ? { lastContextTokens: this.lastContext } : {}),
          ...(this.contextWindow && this.contextWindow > 0 ? { contextWindow: this.contextWindow } : {}),
        });
      }
      events.push({ type: "done", text: answer, session: { id: sessionId } });
      return events;
    }
    const info = typeof turn.error?.codexErrorInfo === "string" ? turn.error.codexErrorInfo : undefined;
    const message = this.clean(
      str(turn.error?.message) ||
        this.lastError ||
        (turn.status === "interrupted" ? "Codex stopped the turn" : "The turn failed"),
    );
    return codexProblem(message, turn.status === "failed", this.worked, info);
  }
}

// ── Approvals (ADR 0053 §3) ──────────────────────────────────────────────────

/** A call as the command policy reads it (Claude Code's permission prompt arguments). */
export type PolicyCall = { tool_name: string; input: Record<string, unknown> };

/** A command as Codex gives it: a line (`/bin/zsh -lc "npm test"`) or an argv. Its script exactly (`shellScript`). */
function commandText(raw: unknown): string {
  if (typeof raw === "string") return shellScript(raw);
  if (!Array.isArray(raw)) return "";
  const argv = raw.filter((a): a is string => typeof a === "string");
  // `["/bin/zsh", "-lc", "npm test"]`: the shell's line.
  if (argv.length === 3 && /(^|\/)(ba|z|da)?sh$/.test(argv[0] as string) && /^-l?c$/.test(argv[1] as string)) {
    return (argv[2] as string).trim();
  }
  return argv.join(" ").trim();
}

/**
 * What one approval Codex asks is, for the command policy: the shell command
 * (`item/commandExecution/requestApproval`), or a write of each file a change
 * touches and of the folder it wants (`item/fileChange/requestApproval`; the
 * files come from the change's `item/started`). Empty: nothing to judge it by
 * (declined). Null: not an approval.
 */
export function approvalCalls(
  method: string,
  params: Record<string, unknown>,
  item: Record<string, unknown> | undefined,
  cwd: string,
): PolicyCall[] | null {
  if (method === "item/commandExecution/requestApproval") {
    const command = commandText(params.command ?? item?.command);
    return command ? [{ tool_name: "Bash", input: { command } }] : [];
  }
  if (method === "item/fileChange/requestApproval") {
    const changes: unknown[] = item && Array.isArray(item.changes) ? item.changes : [];
    const files = changes.flatMap((c) => (isObj(c) && str(c.path) ? [path.resolve(cwd, str(c.path))] : []));
    const root = str(params.grantRoot);
    if (root) files.push(path.resolve(cwd, root));
    return files.map((file) => ({ tool_name: "Write", input: { file_path: file } }));
  }
  return null;
}

/** `accept` only when the policy allows every call of the approval (`permissionPrompt`, as Claude Code's prompt). */
export async function decideApproval(
  calls: PolicyCall[],
  ask: (tool: string, args: Record<string, unknown>) => Promise<IpcReply>,
  opts: { scope: CommandScope; profile: CommandProfile; signal?: AbortSignal; asks?: "never" },
): Promise<"accept" | "decline"> {
  if (calls.length === 0) return "decline";
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      if (opts.signal?.aborted) return resolve();
      const timer = setTimeout(resolve, ms);
      opts.signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
  // The turn ended while a person was asked: stop asking (the answer is a refusal).
  const call = (tool: string, args: Record<string, unknown>): Promise<IpcReply> =>
    opts.signal?.aborted ? Promise.resolve({ ok: false, error: "The turn ended." }) : ask(tool, args);
  for (const c of calls) {
    const answer = await permissionPrompt(c, call, {
      scope: opts.scope,
      profile: opts.profile,
      sleep,
      ...(opts.asks ? { asks: opts.asks } : {}),
    });
    if (answer.behavior !== "allow") return "decline";
  }
  return "accept";
}

// ── The processes ────────────────────────────────────────────────────────────

/** A message for the turn in progress (`brain.steer`). */
type SteerMessage = BrainSteerRequest["messages"][number];

interface AppLive {
  key: string;
  /** Also the MCP bridge's id (`mcp --run <id>`). */
  id: string;
  agentId: string;
  /** The account it signs in with; null: the computer's own sign-in. */
  account: string | null;
  sessionId: string;
  threadKey: string;
  client: CodexAppClient;
  sig: string;
  sigParts: Record<string, unknown>;
  threadId: string | null;
  /** The tool names its thread opened with (`mcp.tools`): what its Codex listed, once. */
  tools: Set<string> | null;
  busy: boolean;
  tier: BrainIdleTier;
  lastUsed: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  /** The bridge entry between turns (no run: its calls are refused quietly). */
  bridge: McpTaskInfo | null;
  /** The turn in progress: messages for it mid-turn. */
  turn: { runId: string; steer(messages: SteerMessage[]): Promise<BrainSteerReply> } | null;
  workHold: WorkHoldTracker;
  dropped?: boolean;
}

interface AppOutcome {
  died?: boolean;
  canceled?: boolean;
  /** Steered messages the turn never said it read. */
  unread?: string[];
}

export interface CodexAppServersOptions {
  /** The MCP bridge's registry (the daemon's Codex runs): each process's server is `mcp --run <process id>`. */
  runs: Map<string, McpTaskInfo>;
  idleMs?: number;
  /** Tests: override per-profile idle windows when `idleMs` is unset. */
  tierIdleMs?: { default: number; coding: number };
  maxProcesses?: number;
  /** Tests: the delta batching and how long `initialize` may take. */
  deltaMs?: number;
  startTimeoutMs?: number;
  /**
   * How an approval reaches the server (`permission_prompt` for the turn's run). Default: the daemon's MCP
   * endpoint, as the process's own bridge (its id and local token). Tests: a fake server.
   */
  ask?: (process: { id: string; token: string }, tool: string, args: Record<string, unknown>) => Promise<IpcReply>;
  /** Protocol 19: Codex's `account/rateLimits/updated` (`rateLimits`), for the process's account (null: its own sign-in). */
  onRateLimits?: (account: string | null, rateLimits: unknown) => void;
  /** How `codex app-server` starts (a worker under systemd: in the agent's AI CLIs slice, `scope-gate.ts`). */
  spawn?: Spawn;
  /** Whether a person's browser handoff (`pending` or `active`) holds this agent's session open (doug-0095 §2). */
  hasHandoff?: (agentId: string) => boolean;
  /** Clock for idle and held-work ceilings (tests). */
  now?: () => number;
  log?: (line: string) => void;
}

const canceledEvent: CodexBrainEvent = { type: "error", code: "canceled", message: "The turn was canceled." };
/** How long `thread/compact/start` RPC may take to respond. */
const COMPACT_RPC_MS = 10_000;
/** Default deadline for pre-turn compaction (`compactFirst`, docs/adr/doug-0093-stable-cli-session.md). */
const COMPACT_DEFAULT_TIMEOUT_MS = 120_000;
/** How long we wait for `turn/completed` after interrupting a timed-out compaction turn. */
const COMPACT_INTERRUPT_GRACE_MS = 3_000;

export class CodexAppServers implements CodexAppRunner {
  private readonly live = new Map<string, AppLive>();
  private readonly chains = new Map<string, Promise<unknown>>();
  /** Runs on a process now (steering finds them), and runs `codex exec` runs instead. */
  private readonly running = new Map<string, AppLive>();
  /** Runs on `codex exec`, with the account each signs in with (null: the computer's own). */
  private readonly execRuns = new Map<string, string | null>();
  /** Turns from their start to their end (an app-server's handshake too), with their account like `execRuns`. */
  private readonly turns = new Map<string, string | null>();
  /** `<bin>@<version>` whose app-server didn't start: exec for it from then on. */
  private readonly broken = new Set<string>();
  /** Count of structural process restarts due to configuration changes (docs/adr/doug-0093-stable-cli-session.md). */
  private configRestarts = 0;
  private closed = false;
  private readonly log: (line: string) => void;

  constructor(private readonly opts: CodexAppServersOptions) {
    this.log = opts.log ?? (() => {});
  }

  /** Number of structural config-triggered process restarts recorded by this manager. */
  get configRestartCount() {
    return this.configRestarts;
  }

  private now() {
    return (this.opts.now ?? Date.now)();
  }

  private matchesKey(live: AppLive, key: string | undefined): boolean {
    if (!key) return false;
    return live.key === key || `${live.agentId}:${live.sessionId}` === key;
  }

  /** Whether the session `key` (`brainKey`) has an open app-server: its next turn starts no new process. */
  warm(key: string): boolean {
    for (const l of this.live.values()) {
      if (!l.client.exited && this.matchesKey(l, key)) return true;
    }
    return false;
  }

  setLimits(limits: { idleMs?: number | null; maxProcesses?: number }) {
    if (limits.idleMs === null) delete this.opts.idleMs;
    else if (limits.idleMs !== undefined) this.opts.idleMs = limits.idleMs;
    if (limits.maxProcesses !== undefined) {
      this.opts.maxProcesses = limits.maxProcesses;
      for (const agentId of new Set([...this.live.values()].map((l) => l.agentId))) {
        void this.trimTo(agentId, limits.maxProcesses);
      }
    }
  }

  /** Idle window in ms for `tier` (`idleMs` override wins over profile defaults). */
  idleMsFor(tier: BrainIdleTier): number {
    if (this.opts.idleMs !== undefined) return this.opts.idleMs;
    if (this.opts.tierIdleMs) return tier === "coding" ? this.opts.tierIdleMs.coding : this.opts.tierIdleMs.default;
    return CODEX_APP_IDLE_MS;
  }

  /** App-servers alive now. */
  get size() {
    return [...this.live.values()].filter((l) => !l.client.exited).length;
  }

  /** Whether a process of that sign-in is open: a turn, or an app-server kept after one (`null`: the computer's own). */
  holds(account: string | null): boolean {
    for (const l of this.live.values()) if (l.account === account && !l.client.exited) return true;
    return [...this.turns.values()].includes(account);
  }

  /** The process of an agent's session (tests). */
  process(agentId: string, sessionId: string, account?: string): CodexAppClient | undefined {
    return this.live.get(`${agentId}:${codexThreadKey(sessionId, account)}`)?.client;
  }

  /**
   * Protocol 15: messages for the Codex turn of `runId`. On an app-server:
   * `turn/steer` (or the urgent restart); run by `codex exec`: `unsupported`;
   * starting or ended: `no_turn` (they wait for the next turn).
   */
  async steer(agentId: string, req: BrainSteerRequest): Promise<BrainSteerReply> {
    const live = this.running.get(req.runId);
    if (live) {
      if (live.agentId !== agentId || live.sessionId !== req.session || live.client.exited)
        return { status: "no_turn" };
      if (!live.turn || live.turn.runId !== req.runId) return { status: "no_turn", reason: "Codex is starting" };
      return live.turn.steer(req.messages);
    }
    if (this.execRuns.has(req.runId)) {
      return { status: "unsupported", reason: "This Codex turn runs with codex exec: it reads messages between turns" };
    }
    // Starting (spawn, handshake, thread), or ended: the messages wait for the next turn.
    return { status: "no_turn" };
  }

  async turn(
    input: CodexTurnInput & { version: string },
    opts: CodexTurnOptions,
    exec: () => Promise<void>,
  ): Promise<void> {
    // Held from here, so no route starts beside it, and a route already on its sign-in stops first: two
    // processes on one sign-in race on its refresh token.
    this.turns.set(input.runId, input.account?.id ?? null);
    try {
      await yieldRoute("codex", input.account?.home);
      await this.turnOn(input, opts, exec);
    } finally {
      this.turns.delete(input.runId);
    }
  }

  private async turnOn(
    input: CodexTurnInput & { version: string },
    opts: CodexTurnOptions,
    exec: () => Promise<void>,
  ): Promise<void> {
    const viaExec = async () => {
      this.execRuns.set(input.runId, input.account?.id ?? null);
      try {
        await exec();
      } finally {
        this.execRuns.delete(input.runId);
      }
    };
    if (this.closed || input.mcp.url || !input.agentId || !codexAtLeast(input.version)) return viaExec();
    if (this.broken.has(`${opts.bin ?? "codex"}@${input.version}`)) return viaExec();
    const threadKey = codexThreadKey(input.sessionId, input.account?.id);
    const key = `${input.agentId}:${threadKey}`;
    const prev = this.chains.get(key) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(() => this.runTurn(key, threadKey, input, opts));
    this.chains.set(key, run);
    let handled = false;
    try {
      handled = await run;
    } catch (err) {
      this.log(`codex app-server turn failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (this.chains.get(key) === run) this.chains.delete(key);
    }
    if (!handled) await viaExec();
  }

  private signatureParts(input: CodexTurnInput, opts: CodexTurnOptions): Record<string, unknown> {
    return {
      cwd: input.cwd,
      roots: input.writableRoots ?? [],
      account: input.account?.home ?? null,
      bin: opts.bin ?? "codex",
      mcp: opts.mcpCommand ?? null,
      socket: opts.socketPath ?? null,
      env: secretsEnvHash(opts.env),
      // A thread's sandbox is set when it opens: another profile is another process.
      profile: input.profile ?? "work",
      // The context limit is the process's (`-c`): another one is another process.
      context: input.contextTokens ?? null,
      // The computer's own servers turned off are the process's `-c` too (docs/adr/doug-0152-cli-mcps.md).
      mcpOff: (input.profile ?? "work") === "work" ? [...(input.mcpDisabled ?? [])].sort() : [],
    };
  }

  private diffSignatureFields(prev: Record<string, unknown>, next: Record<string, unknown>, stale: boolean): string[] {
    const keys = new Set([...Object.keys(prev), ...Object.keys(next)]);
    const diff: string[] = [];
    for (const k of keys) {
      if (JSON.stringify(prev[k]) !== JSON.stringify(next[k])) diff.push(k);
    }
    if (stale) diff.push("mcpTools");
    return diff.sort();
  }

  private async runTurn(
    key: string,
    threadKey: string,
    input: CodexTurnInput & { version: string },
    opts: CodexTurnOptions,
  ): Promise<boolean> {
    if (opts.signal.aborted) {
      opts.emit(canceledEvent);
      return true;
    }
    const sigParts = this.signatureParts(input, opts);
    const sig = JSON.stringify(sigParts);
    let live = this.live.get(key);
    // Codex lists our tools when its thread opens and never again (codex-cli 0.165.0 doesn't follow
    // `tools/list_changed`: its `mcp_tool_list_changed` feature is under development and off): other tool names
    // start the process again, resumed, so the turn can call what the agent may use now. Only a new name does: a
    // dropped one stays listed, and the server answers a call to it.
    const listed = live?.tools;
    const stale = !!listed && !!input.mcp.tools && input.mcp.tools.split(" ").some((n) => !listed.has(n));
    if (live && (live.client.exited || live.sig !== sig || stale)) {
      if (!live.client.exited && (live.sig !== sig || stale)) {
        const diffFields = this.diffSignatureFields(live.sigParts, sigParts, stale);
        this.configRestarts += 1;
        this.log(
          `codex cli_config_restart reason=configuration-change fields=${diffFields.join(",")} count=${this.configRestarts}`,
        );
      }
      if (stale) this.log(`codex app-server for ${input.sessionId.slice(0, 8)}: its tools changed; starting it again`);
      this.drop(live);
      live = undefined;
    }
    if (!live) {
      const agent = input.agentId ?? "";
      if (this.alive(agent) >= this.max) await this.trimTo(agent, this.max - 1);
      // Over the cap when every app-server is busy: the turn still gets its own (steering reaches it, never exec's
      // `unsupported`); `trim` closes the extra as turns end.
      const started = await this.start(key, threadKey, sig, sigParts, input, opts);
      if (!started) return false;
      live = started;
    }
    const out = await this.onLive(live, input, opts);
    if (out.died) {
      this.log(`codex app-server for ${input.sessionId.slice(0, 8)} died mid-turn; running it with exec`);
      void this.drop(live, true);
      return false;
    }
    // Canceled, a steered message it never read (Codex might still act on it unheard), or a background
    // turn (nothing stays alive for it): the process goes.
    if (out.canceled || out.unread?.length || input.keepAlive === false) void this.drop(live);
    return true;
  }

  private async start(
    key: string,
    threadKey: string,
    sig: string,
    sigParts: Record<string, unknown>,
    input: CodexTurnInput & { version: string },
    opts: CodexTurnOptions,
  ): Promise<AppLive | null> {
    const id = randomUUID();
    const token = newMcpToken();
    const base: NodeJS.ProcessEnv = {
      ...withoutContainers(process.env),
      ...(opts.env ?? {}),
      [CODEX_MCP_ENV[0]]: token,
      ...(opts.socketPath ? { [CODEX_MCP_ENV[1]]: opts.socketPath } : {}),
      ...(opts.runnerHome ? { [CODEX_MCP_ENV[2]]: opts.runnerHome } : {}),
    };
    // ADR 0041: the account's folder is this process's Codex home, and nothing else signs it in.
    const env = input.account ? accountEnv("codex", input.account.home, base) : base;
    const platform = opts.platform ?? process.platform;
    const args = codexAppServerArgs({
      processId: id,
      mcp: { ...(opts.mcpCommand ? { command: opts.mcpCommand } : {}) },
      ...(input.writableRoots?.length ? { writableRoots: input.writableRoots } : {}),
      ...(input.contextTokens ? { contextTokens: input.contextTokens } : {}),
      ...(platform === "win32" ? { windows: true } : {}),
      ...((input.profile ?? "work") === "work" && input.mcpDisabled?.length ? { mcpDisabled: input.mcpDisabled } : {}),
    });
    const brokenKey = `${opts.bin ?? "codex"}@${input.version}`;
    const launch = codexLaunch(args, {
      ...(opts.bin ? { bin: opts.bin } : {}),
      platform,
      pathList: envValue(env, "PATH", platform) ?? "",
    });
    if ("error" in launch) {
      this.log(`codex app-server didn't start: ${launch.error}`);
      return null;
    }
    let client: CodexAppClient;
    try {
      client = new CodexAppClient(launch.file, launch.args, {
        cwd: input.cwd,
        env: launch.env ? { ...env, ...launch.env } : env,
        ...(this.opts.spawn ? { spawn: this.opts.spawn } : {}),
        ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });
    } catch (err) {
      this.log(`codex app-server didn't start: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
    try {
      await client.request(
        "initialize",
        {
          clientInfo: { name: "agentes_runner", title: "TALOS runner", version: "1" },
          capabilities: {
            experimentalApi: false,
            requestAttestation: false,
            // Never read here (each is one line per chunk of output).
            optOutNotificationMethods: [
              "item/commandExecution/outputDelta",
              "item/fileChange/outputDelta",
              "item/reasoning/textDelta",
              "item/reasoning/summaryPartAdded",
              "item/plan/delta",
              "turn/diff/updated",
            ],
          },
        },
        this.opts.startTimeoutMs ?? START_TIMEOUT_MS,
      );
      client.notify("initialized");
    } catch (err) {
      const tail = client.stderr.trim().split(/\r?\n/).slice(-2).join(" ");
      this.log(
        `codex app-server handshake failed (${err instanceof Error ? err.message : String(err)}${tail ? `: ${tail}` : ""}); using codex exec`,
      );
      this.broken.add(brokenKey);
      client.close(0);
      return null;
    }
    // The runner began to stop during the handshake: `close` has run, and nothing would close this process.
    if (this.closed) {
      client.close(0);
      return null;
    }
    const bridge: McpTaskInfo = {
      token,
      missionId: "",
      running: false,
      idle: true,
      cwd: input.cwd,
      folder: input.folder ?? input.cwd,
    };
    this.opts.runs.set(id, bridge);
    const live: AppLive = {
      key,
      id,
      agentId: input.agentId ?? "",
      account: input.account?.id ?? null,
      sessionId: input.sessionId,
      threadKey,
      client,
      sig,
      sigParts,
      threadId: null,
      tools: null,
      busy: false,
      tier: brainIdleTierOf(input.idleTier),
      lastUsed: this.now(),
      idleTimer: null,
      bridge,
      turn: null,
      workHold: new WorkHoldTracker(),
    };
    this.live.set(key, live);
    // Gone while idle: forgotten; the next turn starts it again (resumed).
    client.onExit(() => {
      if (!live.busy) void this.drop(live, true);
    });
    const account = input.account?.id ?? null;
    client.onNotification((method, params) => {
      if (method === "account/rateLimits/updated") this.opts.onRateLimits?.(account, params.rateLimits);
    });
    this.log(`codex app-server for ${input.sessionId.slice(0, 8)} started`);
    return live;
  }

  private async onLive(live: AppLive, input: CodexTurnInput, opts: CodexTurnOptions): Promise<AppOutcome> {
    live.busy = true;
    live.tier = brainIdleTierOf(input.idleTier);
    live.workHold.clear();
    if (live.idleTimer) clearTimeout(live.idleTimer);
    live.idleTimer = null;
    // The bridge relays for this run now, with its server token.
    if (live.bridge) {
      this.opts.runs.set(live.id, {
        token: live.bridge.token,
        missionId: "",
        running: true,
        cwd: live.bridge.cwd ?? input.cwd,
        folder: live.bridge.folder ?? input.cwd,
        runId: input.runId,
        serverToken: input.mcp.token,
        ...(opts.redact ? { redact: opts.redact } : {}),
      });
    }
    this.running.set(input.runId, live);
    try {
      if (!live.threadId) {
        live.tools = input.mcp.tools ? new Set(input.mcp.tools.split(" ")) : null;
        const opened = await this.openThread(live, input, opts);
        if (opened !== true) return opened;
      }
      return await this.runOnThread(live, input, opts);
    } finally {
      if (this.running.get(input.runId) === live) this.running.delete(input.runId);
      live.busy = false;
      live.turn = null;
      live.lastUsed = this.now();
      if (live.bridge && this.opts.runs.has(live.id)) this.opts.runs.set(live.id, live.bridge);
      if (this.live.get(live.key) === live) this.armIdle(live);
      await this.trimTo(live.agentId, this.max);
    }
  }

  /** The session's thread on this process: resumed by its stored id, else a new one with the instructions. */
  private async openThread(live: AppLive, input: CodexTurnInput, opts: CodexTurnOptions): Promise<true | AppOutcome> {
    const client = live.client;
    const common = {
      cwd: input.cwd,
      ...codexThreadPolicy(input.profile ?? "work", (opts.platform ?? process.platform) === "win32"),
      ...(input.model ? { model: input.model } : {}),
    };
    const stored = opts.threads.get(live.threadKey);
    if (stored) {
      try {
        const r = await client.request<ThreadResponse>("thread/resume", {
          threadId: stored,
          ...common,
          excludeTurns: true,
        });
        live.threadId = str(r?.thread?.id) || stored;
        return true;
      } catch (err) {
        if (client.exited) return { died: true };
        // Lost (another Codex home, a cleaned folder): a new thread, with the instructions again, as exec does.
        this.log(
          `codex thread ${stored.slice(0, 8)} not resumed (${err instanceof Error ? err.message : String(err)})`,
        );
        opts.threads.delete(live.threadKey);
      }
    }
    if (input.requireResume) {
      opts.emit({
        type: "error",
        code: "session_not_found",
        message: "The CLI session is no longer on this computer.",
        retryable: true,
      });
      return {};
    }
    const instructions = input.system.trim();
    try {
      const r = await client.request<ThreadResponse>("thread/start", {
        ...common,
        ...(instructions ? { developerInstructions: instructions } : {}),
      });
      const id = str(r?.thread?.id);
      if (!id) throw new CodexRpcError(0, "Codex started a thread without an id");
      live.threadId = id;
      opts.threads.set(live.threadKey, id);
      return true;
    } catch (err) {
      if (client.exited) return { died: true };
      const message = err instanceof Error ? err.message : String(err);
      for (const e of codexProblem(opts.redact ? opts.redact(message) : message, false)) opts.emit(e);
      return {};
    }
  }

  /** One `brain.turn` on the thread: `turn/start`, its events, steering; ends with one `done` or `error`. */
  private runOnThread(live: AppLive, input: CodexTurnInput, opts: CodexTurnOptions): Promise<AppOutcome> {
    const client = live.client;
    const threadId = live.threadId as string;
    const redact = opts.redact ?? ((s: string) => s);
    const deltaMs = this.opts.deltaMs ?? CODEX_APP_DELTA_MS;
    const mapper = new CodexAppMapper({
      cwd: input.cwd,
      ...(input.folder ? { folder: input.folder } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(opts.redact ? { redact: opts.redact } : {}),
    });
    const overrides = {
      ...(input.model ? { model: input.model } : {}),
      ...(isBrainEffort(input.effort) ? { effort: codexEffort(input.effort) } : {}),
      serviceTier: input.speed === "fast" ? "fast" : null,
    };
    return new Promise<AppOutcome>((resolve) => {
      let settled = false;
      let canceled = false;
      /** Pre-turn compaction phase (`compactFirst`, docs/adr/doug-0093-stable-cli-session.md). */
      let compacting = input.compactFirst === true;
      let compactTurnId: string | null = null;
      let compactTimedOut = false;
      let compactTimer: ReturnType<typeof setTimeout> | null = null;
      let compactInterruptTimer: ReturnType<typeof setTimeout> | null = null;
      /** Consecutive provider retries observed during this turn (`error` with `willRetry: true`). */
      let retryAttempt = 0;
      /** The Codex turn running now (null while one starts). */
      let turnId: string | null = null;
      /** Steered inputs not read yet: our `clientUserMessageId` → the message uuids it carries. */
      const unread = new Map<string, string[]>();
      /** `turn/steer` requests not answered yet (by `clientUserMessageId`). */
      const asking = new Set<string>();
      /** "Parar e mandar": the turn is being interrupted; these start the next one. */
      let restart: SteerMessage[] | null = null;
      /** Answers of Codex turns that ended before the last one (an urgent message arrived as one completed). */
      const held: string[] = [];
      let buf = "";
      /** Redacted text kept back from the last batch, so a value split between batches never leaves in pieces. */
      let tail = "";
      const hold = opts.redact ? Math.max(0, opts.redactHold ?? 0) : 0;
      let timer: ReturnType<typeof setTimeout> | null = null;
      /** Commands and changes Codex started (an approval names its item; a change's files are only here). */
      const items = new Map<string, Record<string, unknown>>();
      /** Approvals end with the turn: one still waiting for a person is refused then. */
      const approvals = new AbortController();
      /** Open approval requests waiting on a person: never call `turn/interrupt` while > 0. */
      let personRequests = 0;
      let turnStartedEmitted = false;
      const markTurnStarted = (id: string) => {
        if (!id || turnId) return;
        turnId = id;
        if (!turnStartedEmitted) {
          turnStartedEmitted = true;
          emit({ type: "turn_started" });
        }
      };

      /** Sends the text so far; a batch (`whole` false) keeps back its last `hold` characters for the next one. */
      const flush = (whole = true) => {
        if (timer) clearTimeout(timer);
        timer = null;
        if (!buf && !(whole && tail)) return;
        const out = redact(tail + buf);
        buf = "";
        const cut = whole ? out.length : Math.max(0, out.length - hold);
        tail = out.slice(cut);
        if (cut > 0) opts.emit({ type: "text_delta", text: out.slice(0, cut) });
      };
      const addText = (t: string) => {
        if (!t) return;
        buf += t;
        if (!timer) timer = setTimeout(() => flush(false), deltaMs);
      };
      const emit = (e: CodexBrainEvent) => {
        flush();
        opts.emit(e);
      };
      const clearCompactTimers = () => {
        if (compactTimer) clearTimeout(compactTimer);
        if (compactInterruptTimer) clearTimeout(compactInterruptTimer);
        compactTimer = null;
        compactInterruptTimer = null;
      };
      const finish = (events: CodexBrainEvent[], out: AppOutcome = {}) => {
        if (settled) return;
        clearCompactTimers();
        flush();
        settled = true;
        for (const e of events) opts.emit(e);
        live.turn = null;
        client.onRequest(null);
        approvals.abort();
        offNote();
        offExit();
        opts.signal.removeEventListener("abort", onAbort);
        // A steer still unanswered when the turn ended was refused (Codex accepts one only while its turn runs).
        const left = [...unread.entries()].filter(([id]) => !asking.has(id)).flatMap(([, uuids]) => uuids);
        resolve(left.length ? { ...out, unread: left } : out);
      };
      const interrupt = (id: string) =>
        client.request("turn/interrupt", { threadId, turnId: id }, STEER_RPC_MS).catch(() => undefined);
      const startTurn = (clientId: string, texts: string[]) => {
        turnId = null;
        turnStartedEmitted = false;
        client
          .request<TurnStartResponse>("turn/start", {
            threadId,
            clientUserMessageId: clientId,
            input: texts.map(text),
            ...overrides,
          })
          .then((r) => {
            const id = str(r?.turn?.id);
            if (id) markTurnStarted(id);
            if (canceled && turnId) void interrupt(turnId);
          })
          .catch((err: unknown) => {
            // Gone: the exit handler settles it.
            if (client.exited) return;
            const message = err instanceof Error ? err.message : String(err);
            finish(codexProblem(redact(message), false));
          });
      };
      const afterCompaction = (status: "completed" | "failed" | "timed_out", reason?: string) => {
        if (!compacting || settled || canceled) return;
        clearCompactTimers();
        compacting = false;
        compactTurnId = null;
        emit({
          type: "compaction",
          status,
          trigger: "requested",
          ...(mapper.lastContextTokens !== undefined ? { usedTokens: mapper.lastContextTokens } : {}),
          ...(mapper.windowTokens !== undefined ? { contextWindow: mapper.windowTokens } : {}),
          ...(reason ? { reason: reason.slice(0, 200) } : {}),
        });
        mapper.resetBase();
        startTurn(input.runId, [input.prompt]);
      };
      const startCompaction = () => {
        const timeoutMs = input.compactionTimeoutMs ?? COMPACT_DEFAULT_TIMEOUT_MS;
        emit({ type: "compaction", status: "started", trigger: "requested" });
        compactTimer = setTimeout(() => {
          if (!compacting || settled || canceled) return;
          compactTimedOut = true;
          if (compactTurnId) {
            void interrupt(compactTurnId);
            const graceMs = Math.min(COMPACT_INTERRUPT_GRACE_MS, Math.max(50, Math.floor(timeoutMs / 2)));
            compactInterruptTimer = setTimeout(() => afterCompaction("timed_out", "compaction timed out"), graceMs);
            compactInterruptTimer.unref?.();
          } else {
            afterCompaction("timed_out", "compaction timed out");
          }
        }, timeoutMs);
        compactTimer.unref?.();
        client
          .request<TurnStartResponse>("thread/compact/start", { threadId }, Math.min(COMPACT_RPC_MS, timeoutMs))
          .then((r) => {
            const id = str(r?.turn?.id);
            if (compacting && !compactTurnId && id) compactTurnId = id;
            if (canceled && compactTurnId) void interrupt(compactTurnId);
          })
          .catch((err: unknown) => {
            if (client.exited) return;
            const msg = err instanceof Error ? err.message : String(err);
            afterCompaction(compactTimedOut ? "timed_out" : "failed", msg);
          });
      };

      live.turn = {
        runId: input.runId,
        steer: async (messages) => {
          if (settled || canceled) return { status: "no_turn" };
          if (compacting) return { status: "no_turn", reason: "Compacting context" };
          const uuids = messages.map((m) => m.uuid);
          // Interrupting already: these join the messages the next turn starts with.
          if (restart) {
            restart.push(...messages);
            return { status: "accepted", accepted: uuids };
          }
          const current = turnId;
          if (!current) return { status: "no_turn", reason: "Codex is starting the turn" };
          if (personRequests === 0 && messages.some((m) => m.urgent === true && m.waitsForRunningTools !== true)) {
            const batch = [...messages];
            restart = batch;
            try {
              await client.request("turn/interrupt", { threadId, turnId: current }, STEER_RPC_MS);
              return { status: "accepted", accepted: uuids };
            } catch (err) {
              // The turn completed meanwhile and the next one already started with them: delivered all the same.
              if (restart !== batch) return { status: "accepted", accepted: uuids };
              restart = null;
              return { status: "no_turn", reason: err instanceof Error ? err.message : String(err) };
            }
          }
          const accepted: string[] = [];
          for (const m of messages) {
            // Known before the request: Codex may say it read it before it answers.
            unread.set(m.uuid, [m.uuid]);
            asking.add(m.uuid);
            try {
              await client.request(
                "turn/steer",
                { threadId, expectedTurnId: current, clientUserMessageId: m.uuid, input: [text(m.text)] },
                STEER_RPC_MS,
              );
              accepted.push(m.uuid);
            } catch (err) {
              unread.delete(m.uuid);
              // "no active turn to steer", "expected active turn id …", a turn that can't be steered (review, compact).
              if (accepted.length) break;
              return { status: "no_turn", reason: err instanceof Error ? err.message : String(err) };
            } finally {
              asking.delete(m.uuid);
            }
          }
          return { status: "accepted", accepted };
        },
      };

      const completed = (turn: Turn) => {
        if (turnId && turn.id !== turnId) return;
        flush();
        if (restart && turn.status !== "failed") {
          // The next Codex turn starts with the urgent messages (and any that came while it stopped).
          const answer = mapper.nextTurn();
          if (turn.status === "completed" && answer) held.push(answer);
          const batch = restart;
          restart = null;
          const clientId = (batch[0] as SteerMessage).uuid;
          unread.set(
            clientId,
            batch.map((m) => m.uuid),
          );
          startTurn(
            clientId,
            batch.map((m) => m.text),
          );
          return;
        }
        finish(mapper.end(turn, input.sessionId, held));
      };

      const offNote = client.onNotification((method, params) => {
        if (settled) return;
        if (typeof params.threadId === "string" && params.threadId !== threadId) return;
        switch (method) {
          case "turn/started": {
            const id = isObj(params.turn) ? str(params.turn.id) : "";
            if (compacting) {
              if (!compactTurnId && id) compactTurnId = id;
              return;
            }
            if (id) markTurnStarted(id);
            return;
          }
          case "item/agentMessage/delta":
            if (!compacting) addText(mapper.delta(params));
            return;
          case "item/reasoning/summaryTextDelta": {
            if (compacting) return;
            const delta = str(params.delta);
            if (delta) emit({ type: "reasoning_delta", text: delta });
            return;
          }
          case "item/started":
          case "item/completed": {
            const item = isObj(params.item) ? params.item : {};
            if (method === "item/completed" && item.type === "contextCompaction") {
              if (!compacting) {
                emit({
                  type: "compaction",
                  status: "completed",
                  trigger: "native",
                  ...(mapper.lastContextTokens !== undefined ? { usedTokens: mapper.lastContextTokens } : {}),
                  ...(mapper.windowTokens !== undefined ? { contextWindow: mapper.windowTokens } : {}),
                });
              }
              return;
            }
            if (compacting) return;
            if ((item.type === "commandExecution" || item.type === "fileChange") && str(item.id)) {
              if (method === "item/started") items.set(str(item.id), item);
              else items.delete(str(item.id));
            }
            if (item.type === "userMessage") {
              const ours = unread.get(str(item.clientId));
              if (ours) {
                unread.delete(str(item.clientId));
                emit({ type: "steer_read", uuids: ours });
              }
              return;
            }
            if (method === "item/started") {
              mapper.started(item);
              // An image takes a while and says nothing until it is done: its call starts now (the chat shows its place).
              if (item.type === "imageGeneration" && str(item.id)) {
                emit({ type: "tool_started", id: str(item.id), name: "image_generation" });
              }
              return;
            }
            const out = mapper.completed(item);
            if (out.text) addText(out.text);
            for (const e of out.events) emit(e);
            return;
          }
          case "thread/compacted": {
            if (!compacting) {
              emit({
                type: "compaction",
                status: "completed",
                trigger: "native",
                ...(mapper.lastContextTokens !== undefined ? { usedTokens: mapper.lastContextTokens } : {}),
                ...(mapper.windowTokens !== undefined ? { contextWindow: mapper.windowTokens } : {}),
              });
            }
            return;
          }
          case "thread/tokenUsage/updated":
            mapper.usage(params.tokenUsage);
            return;
          // Its plan as it changes: the server keeps it on the run (the pane's steps still to come, "3 de 4").
          case "turn/plan/updated": {
            const items = codexAppPlan(params.plan);
            if (items) emit({ type: "plan", items });
            return;
          }
          case "error": {
            const error = isObj(params.error) ? params.error : {};
            const msg = str(error.message);
            if (params.willRetry === true) {
              retryAttempt += 1;
              emit({
                type: "provider_retry",
                attempt: retryAttempt,
                ...(msg ? { error: msg.slice(0, 160) } : {}),
              });
            } else if (msg) {
              mapper.lastError = msg;
            }
            return;
          }
          case "turn/completed":
            if (isObj(params.turn)) {
              const turn = params.turn as unknown as Turn;
              if (compacting) {
                if (compactTurnId && turn.id !== compactTurnId) return;
                if (compactTimedOut) afterCompaction("timed_out", "compaction timed out");
                else if (turn.status === "completed") afterCompaction("completed");
                else afterCompaction("failed", str(turn.error?.message) || mapper.lastError || turn.status);
                return;
              }
              completed(turn);
            }
            return;
          default:
            return;
        }
      });
      const offExit = client.onExit(() => finish([], { died: true }));
      // Codex's approvals for this turn: the command policy decides, as for Claude Code's prompts.
      const ask = this.approvalAsker(live, opts);
      const scope: CommandScope = {
        cwd: input.cwd,
        folders: [...new Set([input.cwd, input.folder ?? input.cwd, ...(input.writableRoots ?? [])])],
        // Windows has no HOME, as a rule (the home is USERPROFILE): without one, `~` would read as the agent's folder.
        home: process.env.HOME || homedir(),
        ...(opts.runnerHome ? { runnerHome: opts.runnerHome } : {}),
      };
      const windows = (opts.platform ?? process.platform) === "win32";
      client.onRequest((method, params) => {
        if (settled) return null;
        if (typeof params.threadId === "string" && params.threadId !== threadId) return null;
        const calls = approvalCalls(method, params, items.get(str(params.itemId)), input.cwd);
        if (calls === null) return null;
        // Windows asks nothing (`never`); one asked all the same is a PowerShell line the command policy can't read.
        if (windows) {
          this.log(`codex approval declined on Windows: ${redact(JSON.stringify(calls)).slice(0, 300)}`);
          return Promise.resolve({ result: { decision: "decline" } });
        }
        personRequests++;
        return decideApproval(calls, ask, {
          scope,
          profile: input.profile ?? "work",
          signal: approvals.signal,
          ...(input.asks ? { asks: input.asks } : {}),
        })
          .then((decision) => {
            if (decision === "decline")
              this.log(`codex approval declined: ${redact(JSON.stringify(calls)).slice(0, 300)}`);
            return { result: { decision } };
          })
          .finally(() => {
            personRequests = Math.max(0, personRequests - 1);
          });
      });
      function onAbort() {
        canceled = true;
        clearCompactTimers();
        if (compacting && compactTurnId) void interrupt(compactTurnId);
        if (turnId) void interrupt(turnId);
        finish([canceledEvent], { canceled: true });
      }
      if (opts.signal.aborted) return onAbort();
      opts.signal.addEventListener("abort", onAbort, { once: true });
      if (compacting) startCompaction();
      else startTurn(input.runId, [input.prompt]);
    });
  }

  /** How this process's approvals reach the server: as its own bridge (its id and local token, relayed for the turn's run). */
  private approvalAsker(live: AppLive, opts: CodexTurnOptions) {
    const token = live.bridge?.token ?? "";
    const custom = this.opts.ask;
    if (custom) return (tool: string, args: Record<string, unknown>) => custom({ id: live.id, token }, tool, args);
    const socketPath = opts.socketPath;
    return (tool: string, args: Record<string, unknown>): Promise<IpcReply> =>
      socketPath
        ? ipcCall(socketPath, { taskId: live.id, token, tool, args })
        : Promise.resolve({ ok: false, error: "This computer can't ask TALOS (no local endpoint)." });
  }

  private canReleaseSync(live: AppLive, quietLimitMs = WORK_HOLD_QUIET_MS): boolean {
    return (
      !live.busy &&
      !live.dropped &&
      !live.client.exited &&
      !live.workHold.isHeld(this.now(), quietLimitMs) &&
      !this.opts.hasHandoff?.(live.agentId)
    );
  }

  private syncTerminalsHold(live: AppLive, terminals: string[], now: number) {
    const sig = terminals.slice().sort().join(",");
    if (terminals.length > 0 && !live.workHold.active) {
      live.workHold.update(true, Math.min(now, live.lastUsed), sig);
      return;
    }
    live.workHold.update(terminals.length > 0, now, sig);
  }

  private async holdsWork(live: AppLive, quietLimitMs = WORK_HOLD_QUIET_MS): Promise<boolean> {
    if (live.client.exited || !live.threadId) {
      live.workHold.clear();
      return false;
    }
    const terminals = await live.client.listBackgroundTerminals(live.threadId);
    const now = this.now();
    this.syncTerminalsHold(live, terminals, now);
    return live.workHold.isHeld(now, quietLimitMs);
  }

  private armIdle(live: AppLive) {
    if (live.idleTimer) clearTimeout(live.idleTimer);
    live.idleTimer = setTimeout(() => {
      if (live.busy || live.dropped) return;
      if (this.opts.hasHandoff?.(live.agentId)) return this.armIdle(live);
      void this.holdsWork(live).then((held) => {
        if (live.busy || live.dropped || this.live.get(live.key) !== live) return;
        if (held || this.opts.hasHandoff?.(live.agentId)) return this.armIdle(live);
        this.log(`codex app-server for ${live.sessionId.slice(0, 8)} idle; closing`);
        void this.drop(live);
      });
    }, this.idleMsFor(live.tier));
    live.idleTimer.unref?.();
  }

  private get max() {
    return this.opts.maxProcesses ?? CODEX_APP_MAX_PROCESSES;
  }

  /** The cap is per agent: one agent's turns never close another's warm app-server. */
  private alive(agentId: string) {
    return [...this.live.values()].filter((l) => l.agentId === agentId && !l.client.exited).length;
  }

  private lruCandidates(agentId?: string, spare?: string): AppLive[] {
    const compare = (a: AppLive, b: AppLive) => {
      const aSpare = this.matchesKey(a, spare) ? 1 : 0;
      const bSpare = this.matchesKey(b, spare) ? 1 : 0;
      if (aSpare !== bSpare) return aSpare - bSpare;
      const aCoding = a.tier === "coding" ? 1 : 0;
      const bCoding = b.tier === "coding" ? 1 : 0;
      if (aCoding !== bCoding) return aCoding - bCoding;
      return a.lastUsed - b.lastUsed;
    };
    return [...this.live.values()]
      .filter((l) => this.canReleaseSync(l) && (agentId === undefined || l.agentId === agentId))
      .sort(compare);
  }

  /** What `reclaimIdle(spare)` would close: when it was last used, its tier, and whether it is `spare`'s. */
  idleCandidate(spare?: string): { since: number; spare: boolean; tier: BrainIdleTier } | null {
    const l = this.lruCandidates(undefined, spare)[0];
    return l ? { since: l.lastUsed, spare: this.matchesKey(l, spare), tier: l.tier } : null;
  }

  private async closeAndWaitExit(live: AppLive, why: string): Promise<void> {
    this.log(`codex app-server for ${live.sessionId.slice(0, 8)} idle; closing ${why}`);
    await this.drop(live);
    if (live.client.exited) return;
    await new Promise<void>((resolve) => {
      const late = setTimeout(resolve, RECLAIM_EXIT_MS);
      late.unref?.();
      live.client.onExit(() => {
        clearTimeout(late);
        resolve();
      });
    });
  }

  /** Back within `limit` for `agentId`, least recently used non-held idle first. */
  private async trimTo(agentId: string, limit: number) {
    if (this.alive(agentId) <= limit) return;
    for (const l of this.lruCandidates(agentId)) {
      if (this.alive(agentId) <= limit) return;
      const held = await this.holdsWork(l);
      if (held || l.busy || l.dropped || this.opts.hasHandoff?.(l.agentId)) continue;
      if (this.alive(agentId) <= limit) return;
      void this.drop(l);
    }
  }

  /** Closes the least recently used idle app-server that holds no background terminals; `spare` last. */
  async reclaimIdle(spare?: string): Promise<boolean> {
    for (const l of this.lruCandidates(undefined, spare)) {
      const held = await this.holdsWork(l);
      if (held || l.busy || l.dropped || this.opts.hasHandoff?.(l.agentId)) continue;
      await this.closeAndWaitExit(l, "to make room for a turn");
      return true;
    }
    return false;
  }

  /** Low memory (doug-0095 §2, §4): closes idle app-servers whose background terminals have been quiet for `quietMs`. */
  async releaseQuietHeld(quietMs = WORK_HOLD_LOW_MEM_QUIET_MS): Promise<number> {
    const candidates = [...this.live.values()].filter(
      (l) => !l.busy && !l.dropped && !l.client.exited && !this.opts.hasHandoff?.(l.agentId),
    );
    const toClose: AppLive[] = [];
    for (const l of candidates) {
      if (!l.threadId) continue;
      const terminals = await l.client.listBackgroundTerminals(l.threadId);
      const now = this.now();
      this.syncTerminalsHold(l, terminals, now);
      if (terminals.length === 0 || l.workHold.isHeld(now, quietMs)) continue;
      if (l.busy || l.dropped || this.opts.hasHandoff?.(l.agentId)) continue;
      toClose.push(l);
    }
    if (toClose.length === 0) return 0;
    await Promise.all(toClose.map((l) => this.closeAndWaitExit(l, "holding quiet background work")));
    return toClose.length;
  }

  /** Critical memory or `park` (doug-0095 §4): closes every releasable idle app-server at once (`includeCoding` defaults to true). */
  async releaseAllIdle(opts?: { includeCoding?: boolean }): Promise<number> {
    const includeCoding = opts?.includeCoding !== false;
    const candidates = this.lruCandidates().filter((l) => includeCoding || l.tier !== "coding");
    const toClose: AppLive[] = [];
    for (const l of candidates) {
      const held = await this.holdsWork(l);
      if (held || l.busy || l.dropped || this.opts.hasHandoff?.(l.agentId)) continue;
      toClose.push(l);
    }
    if (toClose.length === 0) return 0;
    await Promise.all(toClose.map((l) => this.closeAndWaitExit(l, "to free memory")));
    return toClose.length;
  }

  private drop(live: AppLive, immediate = false): Promise<void> {
    if (live.dropped) return Promise.resolve();
    live.dropped = true;
    if (live.idleTimer) clearTimeout(live.idleTimer);
    live.idleTimer = null;
    live.workHold.clear();
    if (this.live.get(live.key) === live) this.live.delete(live.key);
    this.opts.runs.delete(live.id);
    live.bridge = null;
    if (live.client.exited) return Promise.resolve();
    if (immediate || !live.threadId) {
      live.client.close();
      return Promise.resolve();
    }
    return live.client.unsubscribeThread(live.threadId).finally(() => {
      live.client.close();
    });
  }

  /** The runner is exiting: every process is closed. */
  close() {
    this.closed = true;
    for (const l of [...this.live.values()]) void this.drop(l, true);
  }
}
