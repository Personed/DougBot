import type { EventEmitter } from "node:events";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import type { CommandProfile } from "@talos/adapters/command-policy";
import type { AgentScope, BrainEffort } from "@talos/adapters/machine-protocol";
import { isAccountId } from "@talos/adapters/machine-protocol";
import {
  ACCOUNT_MISSING_MESSAGE,
  ACCOUNT_SIGNED_OUT,
  type AccountFolders,
  type AccountGrant,
  accountEnv,
  accountSignIn,
  withoutContainers,
  withoutSignIns,
} from "./accounts";
import {
  AGY_CHAT_AGENT,
  AGY_NETWORK_COMMANDS,
  agyLogExecutorError,
  agyLogHasNetworkAuthError,
  agySignInPathIn,
  agyVerificationLink,
  prepareAgyHome,
} from "./agy-home";
import { OWN_AGY_ACCOUNT, ownAgyHome, ownAgySignIn, placeOwnAgySignIn } from "./agy-own";
import { LIMIT_TEXT } from "./brain";
import { runAntigravityAcpTurn } from "./brain-antigravity-acp";
import { type CodexBrainEvent, CodexThreads, chatFolder, codexProfileOf, codexThreadKey } from "./brain-codex";
import { cursorPrompt } from "./brain-cursor";
import { runnerContained } from "./contained";
import { RunnerError } from "./errors";
import { killTree } from "./exec";
import { AGY_BIN, cliSpawn } from "./executors";
import { CODEX_MCP_ENV, CODEX_MCP_SERVER, redactDeep } from "./mcp";
import { resolveForAgent } from "./paths";
import { resetFromWords } from "./plan-usage";
import type { Spawn } from "./scope-gate";
import { agentSecrets } from "./secrets";
import { type ChildProcess, spawn } from "./spawn";

/**
 * The Antigravity branch of `brain.turn` (protocol 44, ADR 0143): one agent turn as one run of Google's Antigravity
 * CLI (`agy -p --output-format stream-json`), its NDJSON read here: `init` (the conversation and every tool), then
 * `step_update`s (the reply's text deltas, each tool step with its call and output, per-step usage), then `result`.
 * Flags and shapes as antigravity.google/docs/cli/headless and cli/reference list them, read 2026-11-04.
 *
 * - Always an account: its folder is the CLI's whole `HOME` (`agy-home.ts`), prepared before every turn
 *   (settings, our MCP server alone, Lodi's agent; anything an earlier turn planted removed). The run and its token
 *   reach our server through the env it inherits, so the account's turns of several agents share one config. One
 *   root keeps for all agents (protocol 58) is the agent's own folder for it instead, with a copy of root's sign-in
 *   for as long as the agent's turns on it run (a worker killed mid-turn leaves it until the agent's next one starts).
 * - The chat: `init` names the conversation; our session → that conversation lives in
 *   `<runner home>/brain/antigravity-chats.json` (per account), resumed with `--conversation`. A new chat leads its
 *   prompt with the engine's context (`cursorPrompt`); a resume that comes back as another conversation (the CLI
 *   only warns on one it doesn't know) is stopped at `init` and started again with the context.
 * - ADR 0053 §3: every turn runs with `--sandbox` (terminal commands in the CLI's sandbox: the turn's folder and temp,
 *   no network) and the account's `proceed-in-sandbox`; `work` adds `--mode accept-edits` (edits in the workspace
 *   without asking), `plan` doesn't (an edit needs an approval nobody gives in headless mode, so it is refused).
 * - `chat` (the team's right hand, ADR 0137 §4): `--agent agenteschat-chat` (no built-in tool, no commands, never a
 *   subagent), in an empty folder with none of the agent's secrets. `antigravityChatBreach` kills the turn on an
 *   `init` listing any tool but our server's, on anything before `init`, on a tool step that isn't ours and on a
 *   subagent.
 * - Our server's calls are not repeated as `tool_call`: the engine ran them. The CLI's own tools are, as what the turn
 *   tried. Usage is the plan's (`source: "plan"`): the turn's `agent_response` steps summed (`result.usage` counts
 *   the whole conversation).
 * - A failed turn exits non-zero; a model or agent failure exits 3 with an `AGY_ERROR: {…}` line on stderr (its
 *   canonical status, HTTP or gRPC code, retryability): quota and rate limits are `plan_limit`, a refused sign-in
 *   `not_logged_in`.
 * - Live steering: every turn but the right hand's runs over ACP (`agy acp`, `brain-antigravity-acp.ts`), which takes a
 *   person's messages mid-turn; `-p` takes nothing mid-turn, so a turn handed back to it (an older CLI, a session it
 *   couldn't start) and a `chat` turn answer `brain.steer` with `unsupported`.
 * - Our server's tools are loaded up front (`eager`, `agyMcpConfig`), named as the run lists them: the CLI otherwise
 *   loads an MCP server's tools on demand, and the model spent steps reading their schemas off disk first.
 */

const KILL_GRACE_MS = 5000;

/** `brain.turn` with `kind: "antigravity"`. */
export interface AntigravityBrainTurnRequest {
  runId: string;
  kind: "antigravity";
  session: { id: string; resume: boolean };
  cwd?: string;
  model?: string;
  system: string;
  prompt: string;
  mcp: { token: string; url?: string; tools?: string };
  agent?: AgentScope;
  account?: string;
  effort?: BrainEffort;
  permissions?: { mode?: "plan" | "work" | "chat" };
  keepAlive?: boolean;
}

/** Where our session → conversation ids live in the runner home. */
export const antigravityChatsFile = (runnerHome: string) => path.join(runnerHome, "brain", "antigravity-chats.json");

/** The env name our bridge's run id comes through (`agentes-runner mcp` with no `--run` reads it). */
export const AGY_RUN_ENV = "AGENTES_MCP_RUN";

/**
 * A tool of our server, as the CLI may name it: `agenteschat_agentes__post_message`, `…/post_message`,
 * `mcp_agenteschat_agentes_post_message`. Anything else is the CLI's own.
 */
const OURS = new RegExp(`^(?:mcp[_.:/-]{1,2})?${CODEX_MCP_SERVER}(?:__|[_.:/-])[\\w.-]+$`);
export const isOurAgyTool = (name: unknown) => typeof name === "string" && OURS.test(name);

/** A tool call targeting our MCP server, directly or via Antigravity's `call_mcp_tool` wrapper. */
export const isOurAgyCall = (name: unknown, args?: Record<string, unknown>) =>
  isOurAgyTool(name) || (name === "call_mcp_tool" && args?.ServerName === CODEX_MCP_SERVER);

/** `--effort`: low, medium or high (`xhigh` and `max` as high); a slug that names its level (`…-high`) takes none. */
export const agyEffort = (effort?: BrainEffort, model?: string) =>
  model && /-(?:low|medium|high|xhigh)$/.test(model)
    ? undefined
    : effort === "xhigh" || effort === "max"
      ? "high"
      : effort;

/**
 * The `agy` arguments for one turn. The prompt never goes on the command line: it carries the whole context on a new
 * chat (the right hand's is ~80,000 characters), past Windows' 32,767 for a command line, where the spawn failed with
 * ENAMETOOLONG before the CLI started. It goes on stdin as one stream-json message (`agyStdinPrompt`, CLI 1.1.15).
 */
export function antigravityTurnArgs(input: {
  chat?: string;
  model?: string;
  effort?: BrainEffort;
  profile?: CommandProfile;
  /** The team's right hand: our server's tools alone. */
  locked?: boolean;
}): string[] {
  const effort = agyEffort(input.effort, input.model);
  return [
    "-p=",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    ...((input.profile ?? "work") === "work" && !input.locked && runnerContained() ? [] : ["--sandbox"]),
    "--disable-slash-commands",
    ...(input.locked ? ["--agent", AGY_CHAT_AGENT] : input.profile === "plan" ? [] : ["--mode", "accept-edits"]),
    ...(input.model ? ["--model", input.model] : []),
    ...(effort ? ["--effort", effort] : []),
    ...(input.chat ? ["--conversation", input.chat] : []),
  ];
}

/** The turn's prompt as `--input-format stream-json` reads it from stdin: one user message, one line. */
export const agyStdinPrompt = (prompt: string) =>
  `${JSON.stringify({ event: "user", message: { content: prompt } })}\n`;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * A `chat` turn's guard (protocol 44), line by line: nothing may come before `init`, and no step may be a tool that
 * isn't ours or a subagent. Null when the line is fine. `init` names the agent the turn runs as (`init.agent`, CLI
 * 1.5.x): it must be Lodi's, whose `tools: []` leaves the model none of the CLI's own; its `tools` are then the CLI's
 * whole catalog, listed whatever the agent may use (from 1.5.9; checked on 1.5.21, 2026-12-05: 60 listed, the model
 * offered none of them and refusing to read a file or run a command), so they aren't read. An `init` that names no
 * agent (an older CLI) lists the agent's own tools: our server's alone. ADR doug-0003, addendum 2026-12-05.
 */
export function antigravityChatBreach(ev: Record<string, unknown>, sawInit: boolean): string | null {
  const stop = (why: string) => `${why}, so the turn stopped.`;
  if (ev.event === "init") {
    const agent = isRecord(ev.init) ? ev.init.agent : undefined;
    if (typeof agent === "string" && agent.length > 0) {
      return agent === AGY_CHAT_AGENT
        ? null
        : `The Antigravity CLI runs as another agent here (${agent.slice(0, 64)}), so the turn stopped before it began.`;
    }
    const tools = isRecord(ev.init) ? ev.init.tools : undefined;
    if (!Array.isArray(tools)) return "The Antigravity CLI didn't list its tools, so the turn stopped before it began.";
    const theirs = tools.filter((t) => !isOurAgyTool(t)).map((t) => String(t).slice(0, 64));
    if (theirs.length === 0) return null;
    return `The Antigravity CLI offers tools of its own here (${theirs.slice(0, 8).join(", ")}), so the turn stopped before it could use them.`;
  }
  if (!sawInit) return stop("The Antigravity CLI answered before listing its tools");
  if (ev.event !== "step_update") return null;
  const step = isRecord(ev.step_update) ? ev.step_update : {};
  if (step.subagent_info != null) return stop("The Antigravity CLI started another agent");
  const info = isRecord(step.tool_info) ? step.tool_info : {};
  const params = isRecord(info.parameters) ? info.parameters : undefined;
  const rawName = step.tool_name ?? info.name;
  const name = typeof rawName === "string" && rawName.length > 0 ? rawName : undefined;
  if ((step.step_type === "tool" || name !== undefined) && !isOurAgyCall(name, params)) {
    return stop(`The Antigravity CLI used a tool of its own (${String(name ?? "unknown").slice(0, 64)})`);
  }
  return null;
}

/** `AGY_ERROR: {…}` on stderr (CLI 1.2.x): what it says, and whether it is a limit or a refused sign-in. */
export function parseAgyError(stderr: string): { message: string; limit: boolean; auth: boolean } | null {
  const line = stderr
    .split("\n")
    .reverse()
    .find((l) => l.startsWith("AGY_ERROR:"));
  if (!line) return null;
  let o: Record<string, unknown> = {};
  try {
    const v = JSON.parse(line.slice("AGY_ERROR:".length).trim());
    if (isRecord(v)) o = v;
  } catch {
    return { message: line.slice(0, 500), limit: false, auth: false };
  }
  const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
  const status = `${str(o.status)} ${str(o.canonical_status)} ${str(o.code)} ${str(o.http_status)}`;
  const message = (str(o.message) || str(o.error) || status.trim() || "The model call failed").slice(0, 500);
  return {
    message,
    limit: /RESOURCE_EXHAUSTED|\b429\b/i.test(status) || AGY_LIMIT.test(message),
    auth: /UNAUTHENTICATED|\b401\b/i.test(status) || AGY_AUTH.test(message),
  };
}

const AGY_LIMIT =
  /quota|rate.?limit|usage limit|resource.?exhausted|weekly limit|five.?hour limit|out of credits|credits balance is too low/i;
/** The CLI can't sign in (signed out, a refused token, no license). */
export const AGY_AUTH =
  /auth(?:entication)? required|not (?:authenticated|logged in|signed in)|unauthenticated|unauthori[sz]ed|\b401\b|invalid (?:token|credentials|grant)|license/i;
/** Transient transport / DNS failures that must not mark a healthy account as signed out. */
export const AGY_NETWORK =
  /token validation failed due to network error|token may still be valid|dial tcp|no such host|connection (?:refused|reset)|network is unreachable|i\/o timeout|tls handshake|timeout awaiting|context deadline exceeded|getaddrinfo|could not resolve|broken pipe|http2: client connection lost|\bE(?:CONNREFUSED|CONNRESET|NOTFOUND|TIMEDOUT|AI_AGAIN)\b/i;

/** Intermediate retry status emitted by `agy acp` during transient model API errors. */
export const AGY_RETRY_NOTICE = /^\n?(?:[\u26A0!]\uFE0F?\s*)?API error \(attempt \d+\): /u;

const AGY_ERROR_PREFIX = /^\s*(?:[\u26A0]\uFE0F?\s*)?/;
/**
 * The CLI's quota answers: "Usage Limit Reached", the AI credits, and its plan's own quota ("⚠ Individual quota
 * reached. Please upgrade your subscription to increase your limits. Resets in 81h51m46s.", 1.5.x), which it streams
 * as the turn's answer: a limit with its reset, never the agent's reply.
 */
const AGY_ANSWER_QUOTA =
  /^\s*(?:[\u26A0]\uFE0F?\s*)?(?:Usage Limit Reached\b|Your AI credits balance is too low to continue\b|(?:Individual|Team|Organization) quota (?:reached|exceeded)\b)/iu;
const AGY_ANSWER_TERMINATED = /^\s*(?:[\u26A0]\uFE0F?\s*)?Agent execution terminated due to error\.?\s*$/iu;
const AGY_ANSWER_ERROR_TEXT =
  /^\s*(?:[\u26A0]\uFE0F?\s*)?(?:failed to construct executor:|Agent execution error:|Agent connection was lost and could not be re-established:|The MCP server '[^']+' failed to initialize\b|API error \(attempt \d+\):)/iu;

/**
 * Classifies known Antigravity CLI error answers streamed as message chunks so they are handled as turn failures
 * instead of normal assistant replies (without matching ordinary markdown prose that happens to start with `⚠️`).
 */
export function antigravityAnswerError(
  text: string,
): { kind: "verify" | "limit" | "auth" | "failed"; message: string; generic?: true } | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const body = trimmed.replace(AGY_ERROR_PREFIX, "").trim() || trimmed;
  if (AGY_VERIFY.test(trimmed)) return { kind: "verify", message: body };
  if (AGY_ANSWER_QUOTA.test(trimmed)) return { kind: "limit", message: body };
  if (AGY_ANSWER_TERMINATED.test(trimmed)) return { kind: "failed", message: body, generic: true };
  if (!AGY_ANSWER_ERROR_TEXT.test(trimmed)) return null;
  if (AGY_LIMIT.test(body) || LIMIT_TEXT.test(body)) return { kind: "limit", message: body };
  if (AGY_AUTH.test(body) && !AGY_NETWORK.test(body)) return { kind: "auth", message: body };
  return { kind: "failed", message: body };
}

/**
 * Google holding the account until a person verifies it (PERMISSION_DENIED, "Verify your account to continue"): the
 * CLI answers the turn with its card's title or verification prompt as if the model said it. That answer is the
 * account's state, never the agent's reply.
 */
export const AGY_VERIFY =
  /^[\s\p{S}\p{P}\p{M}]*(?:verification required(?:\.|\b)|please verify your account in your browser to continue\b|verify your account to continue\b)|verify your account to continue|VALIDATION_REQUIRED|https:\/\/accounts\.google\.com\/(?:v\d+\/)?signin\/[^\s]*auth_success_gemini/iu;

/** What a person reads when Google wants the account verified. */
export const AGY_VERIFY_MESSAGE =
  "Google is asking to verify this Gemini account before it thinks again (Verify your account to continue). Open Gemini or Antigravity signed in to that Google account, finish the verification, then try again.";

/** `AGY_VERIFY_MESSAGE` with Google's direct verification/appeal URL when available. */
export const agyVerifyMessage = (link?: string | null) =>
  link ? `${AGY_VERIFY_MESSAGE} Verification link: ${link}` : AGY_VERIFY_MESSAGE;

/** How a turn that went wrong ends: `limit` then `plan_limit`, `not_logged_in`, or `antigravity_failed`. */
export function antigravityProblem(
  problem: string,
  o: {
    worked?: boolean;
    limit?: boolean;
    auth?: boolean;
    network?: boolean;
    verifyLink?: string | null;
    now?: number;
  } = {},
): CodexBrainEvent[] {
  if (o.limit || AGY_LIMIT.test(problem) || LIMIT_TEXT.test(problem)) {
    const resetsAt = resetFromWords(problem, o.now);
    return [
      { type: "limit", ...(resetsAt ? { resetsAt } : {}) },
      { type: "error", code: "plan_limit", message: problem, retryable: true, worked: o.worked ?? false },
    ];
  }
  if (AGY_VERIFY.test(problem)) {
    return [{ type: "error", code: "not_logged_in", message: agyVerifyMessage(o.verifyLink), retryable: true }];
  }
  if ((o.auth || AGY_AUTH.test(problem)) && !o.network && !AGY_NETWORK.test(problem)) {
    return [{ type: "error", code: "not_logged_in", message: problem, retryable: true }];
  }
  if (o.network || AGY_NETWORK.test(problem)) {
    return [{ type: "error", code: "antigravity_failed", message: problem, retryable: true, cause: "network" }];
  }
  return [{ type: "error", code: "antigravity_failed", message: problem, retryable: true }];
}

/**
 * A turn that "succeeded" with nothing to say because the CLI denied its tools without asking (`result.denied_actions`,
 * CLI 1.5.9): headless, a tool that needs a confirmation is soft-denied and the turn ends there. It asks before every
 * command when it has no terminal sandbox, which Ubuntu 24.04 takes away from it until an AppArmor profile gives it
 * user namespaces (SELF_HOSTING.md). Null when nothing was denied.
 */
export function agyDenied(result: Record<string, unknown>): string | null {
  const denied = Array.isArray(result.denied_actions) ? result.denied_actions.filter(isRecord) : [];
  if (denied.length === 0) return null;
  const names = [...new Set(denied.map((d) => String(d.display_name ?? d.action ?? "a tool").slice(0, 40)))];
  const command = denied.some((d) => d.action === "command");
  return `The Antigravity CLI refused ${names.slice(0, 4).join(", ")} without asking and ended the turn with no answer.${
    command
      ? " It asks before every command when it has no terminal sandbox on this computer: on Ubuntu 24.04 or newer, give it an AppArmor profile that allows user namespaces (SELF_HOSTING.md, Antigravity CLI)."
      : ""
  }`;
}

/**
 * What every new Antigravity chat reads first (not the right hand's, which runs no commands). The CLI's terminal
 * sandbox has no network (ADR 0053 §3), and nothing tells the model so: a `git clone` or a `curl` fails there, the
 * model asks to run it outside the sandbox (`BypassSandbox`), headless mode refuses that without asking and the turn
 * ends with no answer (`agyDenied`). Our server's `run_code`, when the agent has it, runs on the computer with its
 * network under the server's own policy. Measured 2026-11-17 on six tasks run twice: 8 of 12 finished without this
 * note (the four that needed the network all ended refused), 12 of 12 with it. Reading a web page is our server's
 * `web_fetch` (and searching `web_search`), offered to every turn: named here so a page isn't tried with `curl`.
 */
export const AGY_SANDBOX_NOTE =
  "How this computer works: your own terminal commands run in a sandbox with no network access. Never set BypassSandbox on a command: that needs a confirmation nobody can give here, so it is refused and your turn ends unfinished. For anything that needs the network (git clone or fetch, curl, wget, package installs, downloads), use the run_code tool from agenteschat_agentes when you have it: it runs outside the sandbox, with network. Without it, do everything else and say plainly what needed the network. To read a web page use web_fetch, and to search the web web_search, never curl.";

/**
 * What a turn the CLI cut at a refused action reads, once, in the same conversation: it goes on from there. `network`:
 * the programs a `work` turn's settings let leave the sandbox (`AGY_NETWORK_COMMANDS`, ADR 0143 addendum 2026-11-17),
 * for a model with no `run_code`.
 */
export function agyDeniedNudge(result: Record<string, unknown>, network: readonly string[] = []): string {
  const denied = Array.isArray(result.denied_actions) ? result.denied_actions.filter(isRecord) : [];
  const names = [...new Set(denied.map((d) => String(d.display_name ?? d.action ?? "a tool").slice(0, 40)))];
  const command = denied.some((d) => d.action === "command");
  return `Your last action (${names.slice(0, 4).join(", ") || "a tool"}) was refused: it needed a confirmation nobody can give here, so don't ask for it again. ${
    command
      ? `Commands that need the network go through the run_code tool from agenteschat_agentes when you have it; the others run in your sandbox as they are. ${
          network.length > 0
            ? `Without run_code, only ${network.join(", ")} may run outside the sandbox (BypassSandbox), each as its own command, never inside bash -c, python or a script. `
            : ""
        }`
      : ""
  }Continue from where you stopped and finish the task, doing without what was refused if you must.`;
}

const tokens = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);

/** One usage record as ours: every input token (the CLI's input may already leave the cache out), output with thinking. */
export function usageOf(u: Record<string, unknown>) {
  const input = tokens(u.input_tokens);
  const cacheRead = tokens(u.cache_read_tokens);
  return { input: input >= cacheRead ? input : input + cacheRead, output: tokens(u.output_tokens), cacheRead };
}

export interface AntigravityTurnInput {
  runId: string;
  sessionId: string;
  cwd: string;
  model?: string;
  effort?: BrainEffort;
  system: string;
  prompt: string;
  /** `tools`: the run's tool names, space-separated (loaded up front, `agyMcpConfig`). */
  mcp: { token: string; tools?: string };
  /** The account: its folder is the CLI's `HOME`, its chats are its own. */
  account: { id: string; home: string };
  profile?: CommandProfile;
  /** The team's right hand (`cwd` its empty `chatFolder`): killed at a tool of the CLI's own. */
  chat?: boolean;
  /** The turn's agent (for `brain.steer`). */
  agentId?: string;
}

export interface AntigravityTurnOptions {
  chats: CodexThreads;
  emit: (event: CodexBrainEvent) => void;
  signal: AbortSignal;
  mcpCommand?: string[];
  socketPath?: string;
  runnerHome?: string;
  env?: Record<string, string>;
  redact?: (text: string) => string;
  /** Streamed text holds back this many characters (the longest secret − 1). */
  redactHold?: number;
  /** Tests: the executable. */
  bin?: string;
  spawn?: Spawn;
  platform?: NodeJS.Platform;
  now?: () => number;
  /** `agy -p` only, never ACP (tests of the `-p` turn). */
  printOnly?: boolean;
  /** Tests: the ACP turn's timings. */
  acpTiming?: { wakeWaitMs?: number; wakeSettleMs?: number; silenceMs?: number; exitGraceMs?: number };
}

/** Runs one Antigravity turn and emits its events; ends with exactly one `done` or `error`. Never throws. */
export async function runAntigravityTurn(input: AntigravityTurnInput, opts: AntigravityTurnOptions): Promise<void> {
  const fail = (code: string, message: string, retryable?: boolean) =>
    opts.emit({ type: "error", code, message, ...(retryable ? { retryable } : {}) });
  // Off Linux the account thinks only with the sign-in file in its own folder (`AGY_FILE_TOKEN_ENV`): with none, the
  // CLI would find the user's keychain one, shared by every account there (ADR 0143, addendum 2026-11-27).
  if ((opts.platform ?? process.platform) !== "linux" && !agySignInPathIn(input.account.home)) {
    return fail("not_logged_in", ACCOUNT_SIGNED_OUT);
  }
  // Only a work turn's commands may leave the sandbox for the network (`AGY_NETWORK_COMMANDS`).
  const profile = input.chat ? undefined : (input.profile ?? "work");
  try {
    prepareAgyHome(input.account.home, opts.mcpCommand, profile, input.mcp.tools?.split(" ").filter(Boolean));
    if (input.chat) {
      // Nothing of the workspace's own config (`.agents/`, `.gemini/`) in Lodi's folder.
      for (const name of [".agents", ".gemini"]) rmSync(path.join(input.cwd, name), { recursive: true, force: true });
      mkdirSync(input.cwd, { recursive: true });
    }
  } catch (err) {
    return fail(
      "antigravity_failed",
      `Couldn't set up the agent's tools for the Antigravity CLI: ${(err as Error).message}`,
      true,
    );
  }
  const chatKey = codexThreadKey(input.sessionId, input.account.id);
  const base: NodeJS.ProcessEnv = {
    ...withoutContainers(input.chat ? withoutSignIns(process.env) : process.env),
    ...(opts.env ?? {}),
    [AGY_RUN_ENV]: input.runId,
    [CODEX_MCP_ENV[0]]: input.mcp.token,
    ...(opts.socketPath ? { [CODEX_MCP_ENV[1]]: opts.socketPath } : {}),
    ...(opts.runnerHome ? { [CODEX_MCP_ENV[2]]: opts.runnerHome } : {}),
  };
  const env = accountEnv("antigravity", input.account.home, base, opts.platform);
  const clean = (text: string) => (opts.redact ? opts.redact(text) : text);
  const hold = opts.redact ? (opts.redactHold ?? 0) : 0;

  // In a contained runner a work turn's terminal has the network: no sandbox to explain (doug-0080).
  const note = profile === "work" && runnerContained() ? "" : AGY_SANDBOX_NOTE;
  const system = input.chat ? input.system : [note, input.system].filter(Boolean).join("\n\n");
  // Over ACP, so a person's messages reach the turn as it works; back to `-p` when that can't start.
  if (!input.chat && !opts.printOnly) {
    const acp = await runAntigravityAcpTurn({
      input,
      opts,
      env,
      system,
      chatKey,
      profile: profile ?? "work",
      clean,
      hold,
      ...(opts.acpTiming ? { timing: opts.acpTiming } : {}),
    });
    if (acp === "ended") return;
  }
  // Once a turn, a turn cut at a refused action goes on in the same conversation, told why (`agyDeniedNudge`).
  let nudge: string | null = null;
  const turnStartedAt = Date.now() - 2000;
  // One retry, as a new chat, when the CLI doesn't have the conversation it was to resume.
  for (let attempt = 0; ; attempt++) {
    const chat = opts.chats.get(chatKey);
    const prompt = nudge && chat ? nudge : cursorPrompt(system, input.prompt, !chat);
    const args = antigravityTurnArgs({
      ...(chat ? { chat } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { effort: input.effort } : {}),
      profile: input.profile ?? "work",
      ...(input.chat ? { locked: true } : {}),
    });
    let child: ChildProcess;
    try {
      // On Windows found on the PATH, never in the agent's folder; a `.cmd` launcher as the lab starts one (`cliSpawn`).
      const run = cliSpawn([opts.bin ?? AGY_BIN], args, env.PATH);
      child = (opts.spawn ?? spawn)(run.file, run.args, {
        cwd: input.cwd,
        env: run.env ? { ...env, ...run.env } : env,
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
        windowsVerbatimArguments: run.windowsVerbatimArguments,
      });
    } catch (err) {
      return fail("antigravity_failed", err instanceof Error ? err.message : String(err));
    }
    // A CLI that ends before reading it closes the pipe: its exit says why, not the write.
    child.stdin?.on("error", () => {});
    child.stdin?.end(agyStdinPrompt(prompt));
    let stderr = "";
    child.stderr?.on("data", (c: Buffer) => {
      stderr = (stderr + c.toString("utf8")).slice(-4000);
    });
    let tail = "";
    let streamed = false;
    let worked = false;
    const flush = (text: string, whole: boolean) => {
      const out = clean(tail + text);
      const at = whole ? out.length : Math.max(0, out.length - hold);
      tail = out.slice(at);
      if (at > 0) {
        streamed = true;
        opts.emit({ type: "text_delta", text: out.slice(0, at) });
      }
    };
    let sawInit = false;
    let lost = false;
    let breach: string | null = null;
    let result: Record<string, unknown> | undefined;
    let model = input.model;
    const used = { input: 0, output: 0, cacheRead: 0, steps: 0 };
    const lines = createInterface({ input: child.stdout as NonNullable<ChildProcess["stdout"]> });
    (lines as unknown as EventEmitter).on("line", (line: string) => {
      if (breach || lost || result) return;
      let ev: unknown;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (!isRecord(ev)) return;
      if (input.chat) {
        breach = antigravityChatBreach(ev, sawInit);
        if (breach) {
          killTree(child, "SIGKILL");
          return;
        }
      }
      if (ev.event === "init") {
        sawInit = true;
        const id = typeof ev.conversation_id === "string" ? ev.conversation_id : undefined;
        if (isRecord(ev.init) && typeof ev.init.model === "string") model = ev.init.model;
        // A resume the CLI didn't have comes back as a new conversation, without the context.
        if (chat && id && id !== chat && attempt === 0) {
          lost = true;
          killTree(child, "SIGKILL");
          return;
        }
        if (id) opts.chats.set(chatKey, id);
        return;
      }
      if (ev.event === "result") {
        result = isRecord(ev.result) ? ev.result : {};
        return;
      }
      if (ev.event !== "step_update" || !isRecord(ev.step_update)) return;
      const step = ev.step_update;
      if (step.step_type === "agent_response") {
        if (typeof step.text_delta === "string" && step.text_delta) flush(step.text_delta, false);
        if (step.state === "DONE" && isRecord(step.usage)) {
          const u = usageOf(step.usage);
          used.input += u.input;
          used.output += u.output;
          used.cacheRead += u.cacheRead;
          used.steps++;
        }
        return;
      }
      const info = isRecord(step.tool_info) ? step.tool_info : null;
      if (step.step_type !== "tool" || step.state !== "DONE" || !info) return;
      const name = typeof step.tool_name === "string" ? step.tool_name : String(info.name ?? "tool");
      worked = true;
      // Our bridge's calls: the engine ran them.
      const params = isRecord(info.parameters) ? info.parameters : undefined;
      if (isOurAgyCall(name, params)) return;
      flush("", true);
      const error = isRecord(info.error) ? info.error : null;
      const output = error ? String(error.message ?? error.type ?? "failed") : String(info.output ?? "");
      opts.emit({
        type: "tool_call",
        id: `${String(step.conversation_id ?? "agy")}:${String(step.step_index ?? used.steps)}`,
        name,
        input: redactDeep(info.parameters ?? {}, clean),
        executed: { content: clean(output.slice(0, 20_000)), ...(error ? { isError: true } : {}) },
      });
    });
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const abort = () => {
      killTree(child, "SIGTERM");
      killTimer = setTimeout(() => killTree(child, "SIGKILL"), KILL_GRACE_MS);
    };
    if (opts.signal.aborted) abort();
    else opts.signal.addEventListener("abort", abort, { once: true });
    const exit = await new Promise<{ code: number | null; error?: Error }>((resolve) => {
      let settled = false;
      const proc = child as unknown as EventEmitter;
      proc.on("error", (error: Error) => {
        if (!settled) {
          settled = true;
          resolve({ code: null, error });
        }
      });
      proc.on("close", (code: number | null) => {
        if (!settled) {
          settled = true;
          resolve({ code });
        }
      });
    });
    opts.signal.removeEventListener("abort", abort);
    if (killTimer) clearTimeout(killTimer);
    lines.close();
    if (opts.signal.aborted) return fail("canceled", "The turn was canceled.");
    if (breach) return fail("tools_not_locked", breach);
    if (exit.error) {
      const missing = (exit.error as NodeJS.ErrnoException).code === "ENOENT";
      return fail(
        missing ? "antigravity_missing" : "antigravity_failed",
        missing ? "The Antigravity CLI, Google's, is not installed on this computer." : exit.error.message,
        true,
      );
    }
    if (chat && attempt === 0 && (lost || (!sawInit && /conversation[^\n]*not found/i.test(stderr)))) {
      opts.chats.delete(chatKey);
      continue;
    }
    flush("", true);
    const r = result ?? {};
    const u = used.steps === 0 && !chat && isRecord(r.usage) ? usageOf(r.usage) : used;
    if (u.input || u.output) {
      opts.emit({
        type: "usage",
        input: u.input,
        output: u.output,
        source: "plan",
        ...(model ? { model } : {}),
        ...(u.cacheRead ? { cacheRead: u.cacheRead } : {}),
      });
    }
    const response = typeof r.response === "string" ? r.response : "";
    if (r.status === "SUCCESS" && exit.code === 0) {
      const text = clean(response.trimEnd());
      const ansErr = antigravityAnswerError(text);
      if (
        ansErr &&
        (!worked ||
          ansErr.kind === "verify" ||
          ansErr.kind === "limit" ||
          ansErr.generic ||
          /^failed to construct executor:/i.test(ansErr.message))
      ) {
        if (ansErr.kind === "verify") {
          const link = agyVerificationLink(text, input.account.home, turnStartedAt);
          opts.emit({ type: "error", code: "not_logged_in", message: agyVerifyMessage(link), retryable: true });
          return;
        }
        const reason = ansErr.generic
          ? (agyLogExecutorError(input.account.home, opts.chats.get(chatKey) ?? null, turnStartedAt) ?? ansErr.message)
          : ansErr.message;
        for (const event of antigravityProblem(clean(reason), {
          worked,
          limit: ansErr.kind === "limit",
          auth: ansErr.kind === "auth",
          network: agyLogHasNetworkAuthError(input.account.home, turnStartedAt),
          verifyLink: agyVerificationLink(reason, input.account.home, turnStartedAt),
          ...(opts.now ? { now: opts.now() } : {}),
        }))
          opts.emit(event);
        return;
      }
      // Nothing said because the CLI refused what the turn needed: never an empty answer, which reads as "Done.".
      const denied = text || streamed ? null : agyDenied(r);
      if (denied && !nudge && !input.chat && opts.chats.get(chatKey)) {
        nudge = agyDeniedNudge(r, profile === "work" ? AGY_NETWORK_COMMANDS : []);
        continue;
      }
      if (denied) {
        opts.emit({ type: "error", code: "antigravity_failed", message: denied, retryable: false });
        return;
      }
      if (text && !streamed) opts.emit({ type: "text_delta", text });
      opts.emit({ type: "done", text, session: { id: input.sessionId } });
      return;
    }
    const agyError = parseAgyError(stderr);
    const why =
      agyError?.message ??
      (typeof r.error === "string" && r.error
        ? r.error
        : r.finished_reason === "print_timeout"
          ? "The Antigravity CLI ran out of time"
          : exit.code === 0
            ? "The Antigravity CLI ended without finishing the turn"
            : `The Antigravity CLI exited with code ${exit.code ?? "?"}${stderr.trim() ? `: ${stderr.trim().slice(-500)}` : ""}`);
    for (const event of antigravityProblem(clean(why), {
      worked: worked || streamed,
      limit: agyError?.limit ?? false,
      auth: agyError?.auth ?? false,
      network: agyLogHasNetworkAuthError(input.account.home, turnStartedAt),
      verifyLink: agyVerificationLink(`${why}\n${stderr}`, input.account.home, turnStartedAt),
      ...(opts.now ? { now: opts.now() } : {}),
    }))
      opts.emit(event);
    return;
  }
}

/** What the runner's `brain.turn` handler hands the Antigravity branch. */
export interface AntigravityBrainContext {
  folder: string;
  exec: boolean;
  runnerHome: string;
  secretsDir?: string;
  mcp?: { socketPath: string; command: string[] };
  chats?: CodexThreads;
  bin?: string;
  grants?: string[];
  accounts?: AccountFolders;
  /** In a worker, a sign-in root keeps for all agents (protocol 58): the copy this turn gets (`AccountManager.grant`). */
  grant?: AccountGrant;
  spawn?: Spawn;
  platform?: NodeJS.Platform;
  /** An agent's worker (system mode): never the computer's own sign-in. */
  noOwnSignIn?: boolean;
  /** Tests: the computer's own Gemini sign-in (`ownAgySignIn`). */
  ownSignIn?: typeof ownAgySignIn;
}

const chatStores = new Map<string, CodexThreads>();

/** `brain.turn` with `kind: "antigravity"`: the turn's folder in the agent's own folder, its account and secrets, the turn. */
export async function handleAntigravityBrainTurn(
  ctx: AntigravityBrainContext,
  req: AntigravityBrainTurnRequest,
  scope: { signal: AbortSignal; emit: (event: CodexBrainEvent) => void },
): Promise<void> {
  if (!ctx.exec) throw new RunnerError("not_allowed", "The Antigravity CLI is turned off on this computer");
  if (!req.agent) throw new RunnerError("bad_request", "A brain turn belongs to an agent");
  if (typeof req.runId !== "string" || !/^[a-zA-Z0-9-]{8,64}$/.test(req.runId)) {
    throw new RunnerError("bad_request", "runId is invalid");
  }
  if (typeof req.session?.id !== "string" || !/^[a-zA-Z0-9-]{8,64}$/.test(req.session.id)) {
    throw new RunnerError("bad_request", "session.id is invalid");
  }
  if (typeof req.mcp?.token !== "string" || !req.mcp.token)
    throw new RunnerError("bad_request", "mcp.token is required");
  const accountId: unknown = req.account;
  let signIn: Awaited<ReturnType<typeof accountSignIn>>;
  let account: string;
  try {
    if (accountId === undefined || accountId === null || accountId === "") {
      // No account: a copy of the computer's own sign-in in a home of the runner's (ADR 0143, addendum 2026-12-07),
      // never the person's own `~/.gemini`, whose settings and MCP servers each turn would overwrite. Never in an
      // agent's worker: that is the agent's own OS user, with no sign-in of the person's.
      const own =
        ctx.grant || ctx.noOwnSignIn
          ? null
          : await (ctx.ownSignIn ?? ownAgySignIn)(ctx.platform ? { platform: ctx.platform } : {});
      if (!own) {
        scope.emit({
          type: "error",
          code: "not_logged_in",
          message:
            "Gemini isn't signed in on this computer. Sign in to the Antigravity CLI here (run `agy`), or connect a Gemini account on the agent's page.",
          retryable: false,
        });
        return;
      }
      const home = ownAgyHome(ctx.runnerHome);
      placeOwnAgySignIn(home, own);
      signIn = { home };
      account = OWN_AGY_ACCOUNT;
    } else {
      if (!isAccountId(accountId)) throw new RunnerError("bad_request", "Invalid account id");
      signIn = await accountSignIn(ctx.accounts, "antigravity", accountId, ctx.grant);
      account = accountId;
    }
  } catch (err) {
    if (err instanceof RunnerError) throw err;
    scope.emit({
      type: "error",
      code: "antigravity_failed",
      message: `This computer couldn't hand the agent its Gemini sign-in (${(err as Error).message}). Try again.`,
      retryable: true,
    });
    return;
  }
  if (signIn === "signed_out") {
    scope.emit({ type: "error", code: "not_logged_in", message: ACCOUNT_SIGNED_OUT, retryable: true });
    return;
  }
  if (signIn === "missing") {
    scope.emit({
      type: "error",
      code: "account_missing",
      message: ACCOUNT_MISSING_MESSAGE.antigravity,
      retryable: false,
    });
    return;
  }
  try {
    // A `chat` turn starts in an empty folder of its own, whatever the request names.
    const chat = req.permissions?.mode === "chat";
    const folder = chat ? chatFolder(ctx.runnerHome, String(req.agent.id)) : ctx.folder;
    let cwd = folder;
    if (!chat && typeof req.cwd === "string" && req.cwd.trim() !== "") {
      const resolved = await resolveForAgent(folder, ctx.grants, req.cwd);
      if (!resolved.exists) throw new RunnerError("not_found", `The folder ${req.cwd} doesn't exist`);
      cwd = resolved.abs;
    }
    const secrets = chat ? null : await agentSecrets(ctx.secretsDir, req.agent);
    const file = antigravityChatsFile(ctx.runnerHome);
    const chats = ctx.chats ?? chatStores.get(file) ?? new CodexThreads(file);
    chatStores.set(file, chats);
    await runAntigravityTurn(
      {
        runId: req.runId,
        sessionId: req.session.id,
        cwd,
        ...(typeof req.model === "string" && req.model ? { model: req.model } : {}),
        ...(req.effort ? { effort: req.effort } : {}),
        system: typeof req.system === "string" ? req.system : "",
        prompt: typeof req.prompt === "string" ? req.prompt : "",
        mcp: {
          token: req.mcp.token,
          ...(typeof req.mcp.tools === "string" && req.mcp.tools ? { tools: req.mcp.tools.slice(0, 64_000) } : {}),
        },
        account: { id: account, home: signIn.home },
        profile: codexProfileOf(req),
        ...(chat ? { chat } : {}),
        agentId: String(req.agent.id),
      },
      {
        chats,
        emit: scope.emit,
        signal: scope.signal,
        runnerHome: ctx.runnerHome,
        ...(ctx.mcp ? { mcpCommand: ctx.mcp.command, socketPath: ctx.mcp.socketPath } : {}),
        ...(secrets ? { env: secrets.env, redact: secrets.redact, redactHold: secrets.hold } : {}),
        ...(ctx.bin ? { bin: ctx.bin } : {}),
        ...(ctx.spawn ? { spawn: ctx.spawn } : {}),
        ...(ctx.platform ? { platform: ctx.platform } : {}),
      },
    );
  } finally {
    signIn.release?.();
  }
}
