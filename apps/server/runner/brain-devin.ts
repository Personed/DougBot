import type { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CommandProfile } from "@talos/adapters/command-policy";
import type { AgentScope } from "@talos/adapters/machine-protocol";
import { isAccountId } from "@talos/adapters/machine-protocol";
import {
  ACCOUNT_MISSING_MESSAGE,
  ACCOUNT_SIGNED_OUT,
  type AccountFolders,
  type AccountGrant,
  accountEnv,
  accountSignIn,
} from "./accounts";
import { ACP_METHOD_NOT_FOUND, ACP_PROTOCOL_VERSION, AcpConnection, AcpError } from "./acp";
import { type CodexBrainEvent, CodexThreads, chatFolder, codexProfileOf, codexThreadKey } from "./brain-codex";
import { acpProblem, githubConfigDir, OpencodeTurnReader, opencodeBridge, opencodePrompt } from "./brain-opencode";
import { RunnerError } from "./errors";
import { killTree } from "./exec";
import { cliSpawn, DEVIN_BIN, envValue } from "./executors";
import { CODEX_MCP_SERVER } from "./mcp";
import { resolveForAgent } from "./paths";
import type { Spawn } from "./scope-gate";
import { agentSecrets } from "./secrets";
import { type ChildProcess, spawn } from "./spawn";

/**
 * The Devin branch of `brain.turn` (protocol 85, docs/adr/doug-0170-devin-brain.md): one agent turn as one
 * `devin acp --process-model in-process` process, driven through `acp.ts` like OpenCode's (`brain-opencode.ts`).
 *
 * - Always an account: its folder is the CLI's data folder (`XDG_DATA_HOME`: its sign-in, sessions and logs) and holds
 *   its config folder (`XDG_CONFIG_HOME`), so two accounts never share a sign-in and the person's own Devin config is
 *   never read. `--process-model in-process`: never the background daemon every `devin` on the computer shares.
 * - The session: our session → Devin's lives in `<runner home>/brain/devin-sessions.json`, per account and folder. A
 *   stored one is loaded (`session/load`, its replayed history ignored); one Devin no longer has starts a new session
 *   with the engine's context leading its first prompt (ACP has no system prompt).
 * - The model: `--model` (a model id or a family name, `opus`, `swe`…); none: the account's default.
 * - Our MCP server goes with each session (`mcpServers`): stdio `agentes-runner mcp --run <run>`, or the bridge's URL.
 * - Permissions (ADR 0053 §3): a `work` turn runs in the session mode `bypass` and every permission request is allowed;
 *   `plan` runs in `ask` (no code changes) and only our bridge's calls are allowed; `chat` (the team's right hand) runs
 *   in `ask` too, in an empty folder, its config denying Devin's own tools, and stops at the first tool that isn't our
 *   bridge's, before an answer to its permission request lets it run.
 * - Events: `agent_message_chunk` streams the text; a tool call of Devin's own, once it ended, is an executed
 *   `tool_call` (transcript only; our bridge's are left out: the engine ran them); the prompt's answer carries the
 *   tokens when Devin sends them. Usage is the person's plan (`source: "plan"`, cost zero for us).
 * - No live steering: `brain.steer` answers `unsupported` and messages wait for the turn's end.
 */

/** After asking Devin to stop, how long the turn waits for it before the process is killed. */
const STOP_WAIT_MS = 8000;
/** After the turn, how long the process may take to exit by itself before it is killed. */
const EXIT_GRACE_MS = 3000;
/** How long a process told to end has to go before the turn stops waiting for it. */
const KILL_WAIT_MS = 2000;
/** How long each step of starting (initialize, the session, the mode) may take. */
const SETUP_TIMEOUT_MS = 120_000;
/** A turn that hears nothing from Devin this long, with no tool running, stops. */
export const DEVIN_SILENCE_MS = 10 * 60_000;

/** `brain.turn` with `kind: "devin"`. */
export interface DevinBrainTurnRequest {
  runId: string;
  kind: "devin";
  session: { id: string; resume: boolean };
  cwd?: string;
  model?: string;
  system: string;
  prompt: string;
  mcp: { token: string; url?: string; tools?: string };
  agent?: AgentScope;
  account?: string;
  permissions?: { mode?: "plan" | "work" | "chat" };
  keepAlive?: boolean;
}

/** Where our session → Devin session ids live in the runner home. */
export const devinSessionsFile = (runnerHome: string) => path.join(runnerHome, "brain", "devin-sessions.json");

/** The session key: per account and folder (a loaded Devin session keeps the folder it started in). */
export const devinSessionKey = (sessionId: string, account: string | undefined, cwd: string) =>
  `${codexThreadKey(sessionId, account)}|${cwd}`;

/** Devin's own tools, all denied in a `chat` turn (docs.devin.ai/cli/reference/permissions). */
const DEVIN_TOOLS = ["read", "edit", "grep", "glob", "exec", "Fetch(*)"];
/** Our bridge's tools, as Devin's permission rules name an MCP server's. */
const BRIDGE_RULE = `mcp__${CODEX_MCP_SERVER}__*`;

/** Whether a tool call is our bridge's: Devin names an MCP tool `mcp__<server>__<tool>` (or shows the server's name). */
export const isDevinBridge = (name: string) => name.includes(CODEX_MCP_SERVER);

/**
 * The account's config for one turn (`<config>/devin/config.json`): no self-update and, in a `chat` turn, Devin's own
 * tools and its subagents denied. The rest of a person's Devin config (their MCP servers, rules) is never in it.
 */
export function devinConfig(profile: CommandProfile, chat: boolean): Record<string, unknown> {
  return {
    version: 1,
    auto_update: false,
    ...(chat
      ? { subagents_enabled: false, permissions: { allow: [BRIDGE_RULE], deny: DEVIN_TOOLS, ask: [] } }
      : profile === "plan"
        ? { permissions: { allow: [BRIDGE_RULE], deny: ["edit", "exec"], ask: [] } }
        : {}),
  };
}

/** The session mode a turn runs in: `bypass` for `work`, `ask` (no code changes) for `plan` and `chat`. */
export const devinMode = (profile: CommandProfile, chat: boolean) => (chat || profile === "plan" ? "ask" : "bypass");

/** The env one turn's `devin acp` runs with: the account's folders, gh's sign-in where it was. */
export function devinTurnEnv(input: {
  inherited: NodeJS.ProcessEnv;
  cwd: string;
  home: string;
  platform?: NodeJS.Platform;
}): NodeJS.ProcessEnv {
  const platform = input.platform ?? process.platform;
  const userHome =
    envValue(input.inherited, "HOME", platform) || envValue(input.inherited, "USERPROFILE", platform) || os.homedir();
  const env = accountEnv("devin", input.home, input.inherited, platform);
  // The agent's commands inherit XDG_CONFIG_HOME: gh keeps finding its sign-in where it was.
  env.GH_CONFIG_DIR = githubConfigDir(input.inherited, userHome, platform);
  env.PWD = input.cwd;
  return env;
}

/** How a turn that went wrong ends: a plan's limit, a sign-in, a timeout, or `devin_failed`. */
export function devinProblem(problem: string, worked = false): CodexBrainEvent[] {
  const didWork = worked ? { worked: true } : {};
  if (
    /usage limit|rate.?limit|too many requests|\b429\b|quota|out of (?:credits|usage|acus?)|insufficient (?:credits|acus?)|upgrade your plan/i.test(
      problem,
    )
  )
    return [{ type: "limit" }, { type: "error", code: "plan_limit", message: problem, worked }];
  if (/not (?:logged|signed) in|unauthori[sz]ed|\b401\b|auth(?:entication)? required|log ?in again/i.test(problem))
    return [{ type: "error", code: "not_logged_in", message: problem, retryable: true, ...didWork }];
  if (/\btimed?\s*out\b|\btimeout\b|deadline exceeded/i.test(problem))
    return [{ type: "error", code: "timeout", message: problem, retryable: true, ...didWork }];
  return [{ type: "error", code: "devin_failed", message: problem, retryable: true, ...didWork }];
}

export interface DevinTurnInput {
  runId: string;
  sessionId: string;
  cwd: string;
  model?: string;
  system: string;
  prompt: string;
  mcp: { token: string; url?: string };
  /** The account (its sessions are its own): its folder. */
  account: { id: string; home: string };
  profile?: CommandProfile;
  /** Protocol 41: the team's right hand, Devin's tools all off, stopped at the first one it calls anyway. */
  chat?: boolean;
}

export interface DevinTurnOptions {
  sessions: CodexThreads;
  emit: (event: CodexBrainEvent) => void;
  signal: AbortSignal;
  mcpCommand?: string[];
  socketPath?: string;
  runnerHome: string;
  env?: Record<string, string>;
  redact?: (text: string) => string;
  /** Tests: the executable, how it starts, the system, the silence limit, and the exit grace. */
  bin?: string;
  spawn?: Spawn;
  platform?: NodeJS.Platform;
  silenceMs?: number;
  exitGraceMs?: number;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** `p`, or a rejection after `ms` (the timer cleared either way). */
function within<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

const goneWithin = (exited: Promise<unknown>, ms: number) =>
  within(
    exited.then(() => true),
    ms,
    "",
  ).catch(() => false);

type ExitError = Error & { exit?: { code: number | null; error?: Error } };

/** The option a permission request is answered with: an allow, or a reject (else the request is cancelled). */
function answerPermission(params: unknown, allow: boolean) {
  const p = isRecord(params) ? params : {};
  const options = Array.isArray(p.options) ? p.options.filter(isRecord) : [];
  const pick = allow
    ? (options.find((o) => str(o.kind) === "allow_once") ?? options.find((o) => str(o.kind).startsWith("allow")))
    : options.find((o) => str(o.kind).startsWith("reject"));
  return pick
    ? { outcome: { outcome: "selected", optionId: str(pick.optionId) } }
    : { outcome: { outcome: "cancelled" } };
}

/** Runs one Devin turn and emits its events; ends with exactly one `done` or `error`. Never throws. */
export async function runDevinTurn(input: DevinTurnInput, opts: DevinTurnOptions): Promise<void> {
  const platform = opts.platform ?? process.platform;
  const windows = platform === "win32";
  let ended = false;
  const emit = (event: CodexBrainEvent) => {
    if (ended) return;
    if (event.type === "done" || event.type === "error") ended = true;
    opts.emit(event);
  };
  const fail = (code: string, message: string, retryable?: boolean) =>
    emit({ type: "error", code, message, ...(retryable ? { retryable } : {}) });

  const profile = input.profile ?? "work";
  const chat = input.chat === true;
  const inherited: NodeJS.ProcessEnv = { ...process.env, ...(opts.env ?? {}) };
  const env = devinTurnEnv({ inherited, cwd: input.cwd, home: input.account.home, platform });
  try {
    const configDir = path.join(env.XDG_CONFIG_HOME ?? path.join(input.account.home, "config"), "devin");
    mkdirSync(configDir, { recursive: true, mode: 0o700 });
    writeFileSync(path.join(configDir, "config.json"), `${JSON.stringify(devinConfig(profile, chat), null, 2)}\n`, {
      mode: 0o600,
    });
  } catch (err) {
    return fail("devin_failed", `The Devin CLI's settings couldn't be written: ${(err as Error).message}`, true);
  }
  const redact = opts.redact;
  const args = ["acp", "--process-model", "in-process", ...(input.model ? ["--model", input.model] : [])];
  const run = cliSpawn([opts.bin ?? DEVIN_BIN], args, envValue(env, "PATH", platform), platform);
  let child: ChildProcess;
  try {
    child = (opts.spawn ?? spawn)(run.file, run.args, {
      cwd: input.cwd,
      env: run.env ? { ...env, ...run.env } : env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: !windows,
      windowsHide: true,
      ...(run.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    });
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
    return fail(
      missing ? "devin_missing" : "devin_failed",
      missing ? "The Devin CLI is not installed on this computer." : String(err),
      true,
    );
  }

  let stderr = "";
  child.stderr?.on("data", (c: Buffer) => {
    // Devin logs to stderr: only its last lines say why it stopped.
    stderr = (stderr + c.toString("utf8")).slice(-2000);
  });
  const reader = new OpencodeTurnReader({
    ...(chat ? { chat: true } : {}),
    ...(redact ? { redact } : {}),
    isBridge: isDevinBridge,
    cli: "Devin",
  });
  const sessionKey = devinSessionKey(input.sessionId, input.account.id, input.cwd);
  const silenceMs = opts.silenceMs ?? DEVIN_SILENCE_MS;
  const s = {
    sessionId: null as string | null,
    admitted: false,
    refusedAsk: null as string | null,
    stopping: null as "canceled" | "silence" | "breach" | null,
    killTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    lastProgressAt: Date.now(),
  };
  const admit = () => {
    if (s.admitted || !s.sessionId) return;
    s.admitted = true;
    opts.sessions.set(sessionKey, s.sessionId);
  };

  const conn = new AcpConnection(
    child.stdin as NonNullable<ChildProcess["stdin"]>,
    child.stdout as NonNullable<ChildProcess["stdout"]>,
    {
      onNotification(method, params) {
        if (method !== "session/update" || !isRecord(params) || params.sessionId !== s.sessionId) return;
        if (s.stopping === "breach") return;
        admit();
        s.lastProgressAt = Date.now();
        const events = reader.update(params.update);
        if (reader.breach) return stop("breach");
        for (const event of events) emit(event);
      },
      onRequest(method, params) {
        if (method !== "session/request_permission") {
          throw new AcpError(ACP_METHOD_NOT_FOUND, `Method not found: ${method}`);
        }
        const p = isRecord(params) ? params : {};
        const call = isRecord(p.toolCall) ? p.toolCall : {};
        const name = str(call.title) || str(call.name) || str(call.kind);
        // A `work` turn may do anything Devin offers; `plan` and `chat` only call our bridge.
        const allow = (!chat && profile === "work") || isDevinBridge(name);
        if (!allow) {
          s.refusedAsk ??= name || "use a tool";
          if (chat) stop("breach");
        }
        return answerPermission(params, allow);
      },
    },
  );

  const exited = new Promise<{ code: number | null; error?: Error }>((resolve) => {
    const proc = child as unknown as EventEmitter;
    proc.on("error", (error: Error) => resolve({ code: null, error }));
    proc.on("close", (code: number | null) => resolve({ code }));
  });
  void exited.then(({ code, error }) => {
    const last = stderr.trim().split("\n").at(-1)?.trim() ?? "";
    const why = error?.message ?? `The Devin CLI exited with code ${code ?? "?"}${last ? `: ${last}` : ""}`;
    const closed: ExitError = new Error(redact ? redact(why) : why);
    closed.exit = { code, ...(error ? { error } : {}) };
    conn.close(closed);
  });

  function stop(why: "canceled" | "silence" | "breach") {
    if (s.stopping) return;
    s.stopping = why;
    if (s.sessionId) conn.notify("session/cancel", { sessionId: s.sessionId });
    s.killTimer = setTimeout(() => killTree(child, "SIGKILL"), why === "breach" ? 0 : STOP_WAIT_MS);
  }
  const onAbort = () => stop("canceled");
  if (opts.signal.aborted) onAbort();
  else opts.signal.addEventListener("abort", onAbort, { once: true });
  const silence = setInterval(
    () => {
      if (s.sessionId && reader.running.size === 0 && Date.now() > s.lastProgressAt + silenceMs) stop("silence");
    },
    Math.min(15_000, Math.max(50, silenceMs / 4)),
  );
  const setup = <T>(p: Promise<T>) => within(p, SETUP_TIMEOUT_MS, "The Devin CLI took too long to start");
  const stopped = () => {
    if (s.stopping === "canceled") fail("canceled", "The turn was canceled.");
    else if (s.stopping === "breach") {
      fail(
        "tools_not_locked",
        reader.breach ??
          `Devin asked to ${s.refusedAsk ?? "use a tool of its own"}, which this turn may not do, so the turn stopped.`,
      );
    } else if (s.stopping === "silence") {
      emit({
        type: "error",
        code: "timeout",
        message: `The Devin CLI said nothing for ${Math.round(silenceMs / 60_000)} minutes with no tool running, so the turn stopped.`,
        retryable: true,
        worked: reader.worked,
      });
    }
    return s.stopping !== null;
  };

  try {
    const init = await setup(
      conn.request<Record<string, unknown> | null>("initialize", {
        protocolVersion: ACP_PROTOCOL_VERSION,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "agentes-runner", version: "1" },
      }),
    );
    const caps = isRecord(init?.agentCapabilities) ? init.agentCapabilities : {};
    const mcpServers = [
      opencodeBridge({
        runId: input.runId,
        token: input.mcp.token,
        ...(input.mcp.url ? { url: input.mcp.url } : {}),
        ...(opts.mcpCommand ? { command: opts.mcpCommand } : {}),
        ...(opts.socketPath ? { socketPath: opts.socketPath } : {}),
        runnerHome: opts.runnerHome,
      }),
    ];

    // A stored session is loaded; one Devin no longer has starts over, with the context.
    const stored = opts.sessions.get(sessionKey);
    let opened: Record<string, unknown> | null = null;
    if (stored && caps.loadSession === true && !s.stopping) {
      // A load replays the history as updates: none of them is this turn's (`sessionId` is still null).
      opened = await setup(
        conn.request<Record<string, unknown> | null>("session/load", {
          sessionId: stored,
          cwd: input.cwd,
          mcpServers,
        }),
      ).then(
        (r) => r ?? {},
        () => null,
      );
      if (opened) {
        s.sessionId = stored;
        s.admitted = true;
      } else opts.sessions.delete(sessionKey);
    } else if (stored) opts.sessions.delete(sessionKey);
    const fresh = !opened;
    if (fresh && !s.stopping) {
      opened = await setup(conn.request<Record<string, unknown> | null>("session/new", { cwd: input.cwd, mcpServers }));
      s.sessionId = str(opened?.sessionId) || null;
      if (!s.sessionId) throw new Error("The Devin CLI didn't start a session");
    }
    const sessionId = s.sessionId;
    // The session mode: Devin's own permissions for the turn's profile.
    const mode = devinMode(profile, chat);
    const modes = isRecord(opened?.modes) ? opened.modes : {};
    const available = Array.isArray(modes.availableModes)
      ? modes.availableModes.filter(isRecord).map((m) => str(m.id))
      : [];
    if (sessionId && !s.stopping && str(modes.currentModeId) !== mode) {
      if (available.length && !available.includes(mode)) {
        return fail("devin_failed", `The Devin CLI here has no "${mode}" mode for this turn. Update it.`, true);
      }
      await setup(conn.request("session/set_mode", { sessionId, modeId: mode })).catch((err: unknown) => {
        throw new Error(`The Devin CLI didn't take the "${mode}" mode: ${acpProblem(err).message}`);
      });
    }

    if (stopped()) return;
    s.lastProgressAt = Date.now();
    const answer = await conn
      .request<Record<string, unknown> | null>("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: opencodePrompt(input.system, input.prompt, fresh) }],
      })
      .then(
        (result) => ({ ok: true as const, result }),
        (error: unknown) => ({ ok: false as const, error }),
      );
    if (answer.ok) {
      admit();
      for (const event of reader.usage(answer.result?.usage, input.model)) emit(event);
    }
    if (stopped()) return;
    if (!answer.ok) {
      if ((answer.error as ExitError).exit) throw answer.error;
      const problem = acpProblem(answer.error);
      if (problem.auth) {
        return emit({
          type: "error",
          code: "not_logged_in",
          message: problem.message,
          retryable: true,
          ...(reader.worked ? { worked: true } : {}),
        });
      }
      for (const event of devinProblem(problem.message, reader.worked)) emit(event);
      return;
    }
    const stopReason = str(answer.result?.stopReason);
    if (stopReason === "cancelled") {
      return fail(
        "devin_failed",
        s.refusedAsk
          ? `Devin asked for permission to ${s.refusedAsk}, which this agent may not do here, so the turn stopped.`
          : "The Devin CLI stopped the turn by itself.",
        true,
      );
    }
    const text = reader.answer || reader.streamed;
    if (stopReason === "refusal" && !text.trim()) return fail("model_refused", "The model refused to answer.");
    emit({ type: "done", text, session: { id: input.sessionId } });
  } catch (err) {
    if (stopped()) return;
    const exit = (err as ExitError).exit;
    const missing =
      (exit?.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" || (windows && exit?.code === 9009);
    if (missing) return fail("devin_missing", "The Devin CLI is not installed on this computer.", true);
    const problem = acpProblem(err);
    for (const event of devinProblem(problem.message, reader.worked)) emit(event);
  } finally {
    clearInterval(silence);
    clearTimeout(s.killTimer);
    opts.signal.removeEventListener("abort", onAbort);
    conn.close();
    if (!ended) fail("devin_failed", "The Devin CLI ended without an answer.", true);
    child.stdin?.end();
    if (!(await goneWithin(exited, s.stopping === "breach" ? 0 : (opts.exitGraceMs ?? EXIT_GRACE_MS)))) {
      killTree(child, "SIGTERM");
      if (!(await goneWithin(exited, KILL_WAIT_MS))) {
        killTree(child, "SIGKILL");
        await goneWithin(exited, KILL_WAIT_MS);
      }
    }
  }
}

/** What the runner's `brain.turn` handler hands the Devin branch. */
export interface DevinBrainContext {
  folder: string;
  exec: boolean;
  runnerHome: string;
  secretsDir?: string;
  mcp?: { socketPath: string; command: string[] };
  sessions?: CodexThreads;
  bin?: string;
  grants?: string[];
  accounts?: AccountFolders;
  grant?: AccountGrant;
  spawn?: Spawn;
}

const sessionStores = new Map<string, CodexThreads>();

/** `brain.turn` with `kind: "devin"`: the turn's folder in the agent's own folder, its account and secrets, the turn. */
export async function handleDevinBrainTurn(
  ctx: DevinBrainContext,
  req: DevinBrainTurnRequest,
  scope: { signal: AbortSignal; emit: (event: CodexBrainEvent) => void },
): Promise<void> {
  if (!ctx.exec) throw new RunnerError("not_allowed", "The Devin CLI is turned off on this computer");
  if (!req.agent) throw new RunnerError("bad_request", "A brain turn belongs to an agent");
  if (typeof req.runId !== "string" || !/^[a-zA-Z0-9-]{8,64}$/.test(req.runId)) {
    throw new RunnerError("bad_request", "runId is invalid");
  }
  if (typeof req.session?.id !== "string" || !/^[a-zA-Z0-9-]{8,64}$/.test(req.session.id)) {
    throw new RunnerError("bad_request", "session.id is invalid");
  }
  if (typeof req.mcp?.token !== "string" || !req.mcp.token)
    throw new RunnerError("bad_request", "mcp.token is required");
  if (typeof req.model === "string" && req.model && !/^[\w.:/-]{1,80}$/.test(req.model)) {
    throw new RunnerError("bad_request", "model is invalid");
  }
  // The account's folder or nothing (never the computer's own Devin sign-in, its config or daemon).
  const accountId: unknown = req.account;
  if (accountId === undefined || accountId === null || accountId === "") {
    scope.emit({
      type: "error",
      code: "not_logged_in",
      message: "Devin thinks only with a Devin account connected for the agent. Connect one on the agent's page.",
      retryable: false,
    });
    return;
  }
  if (!isAccountId(accountId)) throw new RunnerError("bad_request", "Invalid account id");
  const signIn = await accountSignIn(ctx.accounts, "devin", accountId, ctx.grant);
  if (signIn === "signed_out") {
    scope.emit({ type: "error", code: "not_logged_in", message: ACCOUNT_SIGNED_OUT, retryable: true });
    return;
  }
  if (signIn === "missing") {
    scope.emit({ type: "error", code: "account_missing", message: ACCOUNT_MISSING_MESSAGE.devin, retryable: false });
    return;
  }
  try {
    const chat = req.permissions?.mode === "chat";
    // A `chat` turn starts in an empty folder of its own, whatever the request names.
    const folder = chat ? chatFolder(ctx.runnerHome, String(req.agent.id)) : ctx.folder;
    let cwd = folder;
    if (!chat && typeof req.cwd === "string" && req.cwd.trim() !== "") {
      const resolved = await resolveForAgent(folder, ctx.grants, req.cwd);
      if (!resolved.exists) throw new RunnerError("not_found", `The folder ${req.cwd} doesn't exist`);
      cwd = resolved.abs;
    }
    const secrets = chat ? null : await agentSecrets(ctx.secretsDir, req.agent);
    const file = devinSessionsFile(ctx.runnerHome);
    const sessions = ctx.sessions ?? sessionStores.get(file) ?? new CodexThreads(file);
    sessionStores.set(file, sessions);
    await runDevinTurn(
      {
        runId: req.runId,
        sessionId: req.session.id,
        cwd,
        ...(typeof req.model === "string" && req.model ? { model: req.model } : {}),
        system: typeof req.system === "string" ? req.system : "",
        prompt: typeof req.prompt === "string" ? req.prompt : "",
        mcp: { token: req.mcp.token, ...(typeof req.mcp.url === "string" && req.mcp.url ? { url: req.mcp.url } : {}) },
        account: { id: accountId, home: signIn.home },
        profile: codexProfileOf(req),
        ...(chat ? { chat } : {}),
      },
      {
        sessions,
        emit: scope.emit,
        signal: scope.signal,
        runnerHome: ctx.runnerHome,
        ...(ctx.mcp ? { mcpCommand: ctx.mcp.command, socketPath: ctx.mcp.socketPath } : {}),
        ...(secrets ? { env: secrets.env, redact: secrets.redact } : {}),
        ...(ctx.bin ? { bin: ctx.bin } : {}),
        ...(ctx.spawn ? { spawn: ctx.spawn } : {}),
      },
    );
  } finally {
    signIn.release?.();
  }
}
