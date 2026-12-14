import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  type BrainTurnRequest,
  HANDOFF_PROTOCOL,
  MACHINE_PROTOCOL_VERSION,
  type WireBrainEvent,
} from "@talos/adapters/machine-protocol";
import { BrainManager, type BrainManagerOptions, type BrainTurnContext } from "../../runner/brain";
import {
  type CodexBrainEvent,
  CodexThreads,
  codexThreadKey,
  codexThreadsFile,
  handleCodexBrainTurn,
} from "../../runner/brain-codex";
import { CodexAppServers } from "../../runner/brain-codex-app";
import type { McpTaskInfo } from "../../runner/mcp";
import { agentWorkspace } from "../../runner/paths";
import { claudeSessionFile } from "../../runner/tasks";
import { removeDirs, tempDir } from "./helpers";

/**
 * Runner protocol 73 (`HANDOFF_PROTOCOL`, docs/adr/doug-0092-history-recall-and-session-handoff.md):
 * when `requireResume: true` is sent and the session is missing on disk, the runner returns
 * `{ type: "error", code: "session_not_found", retryable: true }` instead of silently starting an empty session.
 * Older requests without `requireResume` preserve legacy fallback behavior.
 */

const dirs: string[] = [];
const managers: BrainManager[] = [];
const codexServers: CodexAppServers[] = [];
const ENV = ["FAKE_CLAUDE_LOG", "FAKE_CLAUDE_NO_SESSION", "FAKE_CODEX_LOG", "FAKE_CODEX_NO_APP"];
const CODEX_HOME = process.env.CODEX_HOME;

afterEach(() => {
  for (const m of managers.splice(0)) m.close();
  for (const s of codexServers.splice(0)) s.close();
  for (const k of ENV) delete process.env[k];
  if (CODEX_HOME === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = CODEX_HOME;
  removeDirs(dirs);
});

const posix = process.platform !== "win32";
const AGENT = { id: "0193aaaa-bbbb-7ccc-8ddd-eeeeffff0000", handle: "dev" };
const SESSION = "0193aaaa-0000-7000-8000-000000000001";
const RUN = (n: number) => `0193bbbb-0000-7000-8000-${String(n).padStart(12, "0")}`;
const FAKE_CLAUDE = path.join(import.meta.dir, "fake-claude.mjs");
const FAKE_CODEX = path.join(import.meta.dir, "fake-codex-app.mjs");
const CODEX_THREAD = "01a1463b-6712-7b53-9f12-2499fb614d2d";

function setupClaude(over: Partial<BrainManagerOptions> = {}) {
  const ws = tempDir("brain-ws-");
  const home = tempDir("brain-home-");
  const claudeHome = path.join(home, "claude-home");
  dirs.push(ws, home);
  const logFile = path.join(home, "spawns.log");
  process.env.FAKE_CLAUDE_LOG = logFile;
  const m = new BrainManager({
    root: path.join(home, "brains"),
    claudeCommand: [process.execPath, FAKE_CLAUDE],
    claudeHome,
    mcp: { socketPath: path.join(home, "mcp.sock"), command: ["node", "runner.mjs"] },
    deltaMs: 5,
    ...over,
  });
  managers.push(m);
  const spawns = () => {
    try {
      return readFileSync(logFile, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { pid: number; args: string[] });
    } catch {
      return [];
    }
  };
  let folderOnce: Promise<string> | null = null;
  const turn = async (
    n: number,
    prompt: string,
    extra: Partial<BrainTurnRequest> = {},
    context: Partial<BrainTurnContext> = {},
  ) => {
    folderOnce ??= agentWorkspace(ws, AGENT);
    const folder = await folderOnce;
    const events: WireBrainEvent[] = [];
    const final = await m.turn(
      {
        runId: RUN(n),
        kind: "claude_code",
        session: { id: SESSION, resume: true },
        cwd: "",
        system: "You are dev.",
        prompt,
        mcp: { token: `agr_${"t".repeat(24)}${n}` },
        ...extra,
      },
      { agent: AGENT, folder, emit: (e) => events.push(e), ...context },
    );
    return { final, events, folder };
  };
  return { m, home, ws, claudeHome, spawns, turn };
}

async function setupCodex() {
  const root = tempDir("codex-lost-");
  dirs.push(root);
  const ws = path.join(root, "ws");
  const home = path.join(root, "home");
  for (const d of [ws, home]) mkdirSync(d, { recursive: true });
  process.env.CODEX_HOME = path.join(root, "codex-home");
  const bin = path.join(root, "codex");
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CODEX}" "$@"\n`);
  chmodSync(bin, 0o755);
  const log = path.join(root, "log.jsonl");
  process.env.FAKE_CODEX_LOG = log;
  const folder = await agentWorkspace(ws, AGENT);
  mkdirSync(path.join(folder, "app"), { recursive: true });
  const runs = new Map<string, McpTaskInfo>();
  const app = new CodexAppServers({ runs, deltaMs: 5 });
  const threads = new CodexThreads(codexThreadsFile(home));
  codexServers.push(app);
  const ctx = {
    folder,
    exec: true,
    runnerHome: home,
    mcp: { socketPath: path.join(home, "mcp.sock"), command: ["/usr/bin/env", "/r/runner.js"] },
    codexVersion: () => "codex-cli 0.163.0",
    bin,
    app,
    threads,
  };
  const lines = () =>
    existsSync(log)
      ? readFileSync(log, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as Record<string, unknown>)
      : [];
  const rpcs = (method: string) =>
    lines()
      .filter((l) => l.rpc === method)
      .map((l) => l.params as Record<string, unknown>);
  const runTurn = async (n: number, prompt: string, extra: Record<string, unknown> = {}) => {
    const events: CodexBrainEvent[] = [];
    const abort = new AbortController();
    await handleCodexBrainTurn(
      ctx,
      {
        runId: RUN(n),
        kind: "codex",
        session: { id: SESSION, resume: true },
        cwd: "app",
        system: "You are Dev.",
        prompt,
        mcp: { token: `tok_run_${n}` },
        agent: AGENT,
        ...extra,
      },
      { signal: abort.signal, emit: (e) => events.push(e) },
    );
    return events;
  };
  return { root, home, folder, app, threads, ctx, rpcs, runTurn };
}

test("protocol 75: HANDOFF_PROTOCOL is exported and included in MACHINE_PROTOCOL_VERSION", () => {
  expect(HANDOFF_PROTOCOL).toBe(75);
  expect(MACHINE_PROTOCOL_VERSION).toBeGreaterThanOrEqual(HANDOFF_PROTOCOL);
});

describe("Claude Code requireResume (protocol 75)", () => {
  test.if(posix)(
    "returns session_not_found without starting a blank session when projects folder exists and transcript is missing",
    async () => {
      const { claudeHome, spawns, turn } = setupClaude();
      mkdirSync(path.join(claudeHome, "projects"), { recursive: true });

      const res = await turn(1, "continue from earlier", { requireResume: true });
      expect(res.final).toEqual({
        type: "error",
        code: "session_not_found",
        message: "The CLI session is no longer on this computer.",
        retryable: true,
      });
      // Never spawned a blank `--session-id` process with only the delta prompt.
      expect(spawns()).toHaveLength(0);
    },
  );

  test.if(posix)(
    "returns session_not_found when --resume fails with No conversation found (both keepAlive and oneShot)",
    async () => {
      process.env.FAKE_CLAUDE_NO_SESSION = "1";
      const { spawns, turn } = setupClaude();

      const kept = await turn(1, "delta prompt", { requireResume: true, keepAlive: true });
      expect(kept.final).toEqual({
        type: "error",
        code: "session_not_found",
        message: "The CLI session is no longer on this computer.",
        retryable: true,
      });
      // Tried `--resume` once, never retried with `--session-id`.
      expect(spawns()).toHaveLength(1);
      expect(spawns()[0]?.args).toContain("--resume");
      expect(spawns()[0]?.args).not.toContain("--session-id");

      const oneShot = await turn(2, "delta prompt", { requireResume: true, keepAlive: false });
      expect(oneShot.final).toEqual({
        type: "error",
        code: "session_not_found",
        message: "The CLI session is no longer on this computer.",
        retryable: true,
      });
      expect(spawns()).toHaveLength(2);
      expect(spawns()[1]?.args).toContain("--resume");
      expect(spawns()[1]?.args).not.toContain("--session-id");
    },
  );

  test.if(posix)("resumes normally when the session file exists on disk", async () => {
    const { claudeHome, ws, spawns, turn } = setupClaude();
    const folder = await agentWorkspace(ws, AGENT);
    const file = claudeSessionFile(claudeHome, folder, SESSION);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "{}\n");

    const res = await turn(1, "continue work", { requireResume: true });
    expect(res.final).toMatchObject({ type: "done", text: "echo 1: continue work" });
    expect(spawns()[0]?.args).toContain("--resume");
  });

  test.if(posix)("preserves legacy fallback to --session-id when requireResume is omitted", async () => {
    const { claudeHome, spawns, turn } = setupClaude();
    mkdirSync(path.join(claudeHome, "projects"), { recursive: true });

    const res = await turn(1, "legacy turn without requireResume");
    expect(res.final).toMatchObject({ type: "done", text: "echo 1: legacy turn without requireResume" });
    expect(spawns()[0]?.args).toContain("--session-id");
  });
});

describe("Codex requireResume (protocol 75)", () => {
  test.if(posix)(
    "app-server returns session_not_found without calling thread/start when thread is missing or unresumable",
    async () => {
      const { threads, rpcs, runTurn } = await setupCodex();

      // Case 1: no stored thread in codex-threads.json
      const noStored = await runTurn(1, "delta prompt", { requireResume: true });
      expect(noStored).toEqual([
        {
          type: "error",
          code: "session_not_found",
          message: "The CLI session is no longer on this computer.",
          retryable: true,
        },
      ]);
      expect(rpcs("thread/start")).toHaveLength(0);

      // Case 2: stale thread id stored in codex-threads.json that fails thread/resume on disk
      threads.set(codexThreadKey(SESSION), "0193ffff-dead-7000-8000-000000000000");

      const stale = await runTurn(2, "delta prompt", { requireResume: true });
      expect(stale).toEqual([
        {
          type: "error",
          code: "session_not_found",
          message: "The CLI session is no longer on this computer.",
          retryable: true,
        },
      ]);
      expect(rpcs("thread/resume")).toHaveLength(1);
      expect(rpcs("thread/start")).toHaveLength(0);
    },
  );

  test.if(posix)("app-server resumes normally when stored thread exists on disk", async () => {
    const { threads, rpcs, runTurn } = await setupCodex();
    threads.set(codexThreadKey(SESSION), CODEX_THREAD);

    const events = await runTurn(1, "hello resumed", { requireResume: true });
    expect(events.at(-1)).toMatchObject({ type: "done", text: "pong", session: { id: SESSION } });
    expect(rpcs("thread/resume")).toHaveLength(1);
    expect(rpcs("thread/start")).toHaveLength(0);
  });

  test.if(posix)("app-server preserves legacy fallback to thread/start when requireResume is omitted", async () => {
    const { rpcs, runTurn } = await setupCodex();

    const events = await runTurn(1, "legacy codex turn");
    expect(events.at(-1)).toMatchObject({ type: "done", text: "pong", session: { id: SESSION } });
    expect(rpcs("thread/start")).toHaveLength(1);
  });

  test.if(posix)("codex exec returns session_not_found when requireResume is set and thread is missing", async () => {
    process.env.FAKE_CODEX_NO_APP = "1";
    const { runTurn } = await setupCodex();

    const events = await runTurn(1, "exec delta", { requireResume: true });
    expect(events).toEqual([
      {
        type: "error",
        code: "session_not_found",
        message: "The CLI session is no longer on this computer.",
        retryable: true,
      },
    ]);
  });
});
