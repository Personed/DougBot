import { afterEach, describe, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import { ProviderError } from "@talos/providers";
import {
  type Brain,
  type BrainEvent,
  type BrainTurn,
  clearPlanLimits,
  clearProviderFailures,
  clearUnlocked,
  createJobHandlers,
  createToolGateway,
  drainOutbox,
  enableAccountStandIns,
  executeToolForRun,
  grantScopes,
  listMessages,
  type MachineStatus,
  openPersonAgentDm,
  postPersonMessage,
  RIGHT_HAND,
  setStandInOrder,
  type ToolDefinition,
  type ToolSource,
} from "../src";
import { forgetHouseBalances, type HouseAi, setHouseAi } from "../src/house-ai";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  enableAccountStandIns(false);
  clearPlanLimits();
  clearProviderFailures();
  clearUnlocked();
  const fx = f;
  f = undefined;
  await fx?.close();
});

const statusOf = (machineId: string): MachineStatus => ({
  id: machineId,
  orgId: "org",
  name: "Box",
  online: true,
  execAllowed: true,
  os: "linux",
  protocol: MACHINE_PROTOCOL_VERSION,
  executors: {
    claude: { version: "2.1.318", loggedIn: true },
    codex: { version: "0.118.0" },
    detectedAt: new Date().toISOString(),
  },
});

async function setupComputerWorld(
  fx: Fixture,
  opts: {
    secondKind?: "claude_code" | "codex";
    pinned?: boolean;
    secondOwner?: string;
    secondServes?: "everyone" | "owner";
  } = {},
) {
  const { machineId } = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
    name: "Box",
    hostname: "box",
    os: "linux",
    arch: "x64",
    version: "0.8.0",
    protocol: MACHINE_PROTOCOL_VERSION,
    workspace: "/home/agentes/agentes",
    exec: true,
  });
  const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
  await fx.db.insert(schema.machineAccounts).values([
    {
      id: a,
      orgId: fx.org.id,
      machineId,
      kind: "claude_code",
      label: "Claude Primary",
      status: "active",
      shared: true,
      createdBy: fx.owner.id,
      createdAt: new Date(1000),
    },
    {
      id: b,
      orgId: fx.org.id,
      machineId,
      kind: opts.secondKind ?? "claude_code",
      label: opts.secondKind === "codex" ? "Codex Backup" : "Claude Backup",
      status: "active",
      shared: true,
      serves: opts.secondServes ?? "everyone",
      createdBy: opts.secondOwner ?? fx.owner.id,
      createdAt: new Date(2000),
    },
  ]);
  if (!opts.secondOwner) {
    await setStandInOrder(fx, fx.owner.id, fx.org.id, [a, b]);
  }
  await fx.db
    .update(schema.agents)
    .set({
      machineId,
      brain: "claude_code",
      brainAccountId: a,
      brainAccountPinned: opts.pinned ?? false,
    })
    .where(eq(schema.agents.id, fx.agent.id));
  return { machineId, a, b };
}

describe("computer brain failover", () => {
  const postWorkErrors: Array<[string, BrainEvent]> = [
    [
      "5xx",
      {
        type: "error",
        code: "claude_failed",
        message: "503 Service Unavailable",
        retryable: true,
        worked: true,
        cause: "provider_transient",
        httpStatus: 503,
      },
    ],
    [
      "network",
      {
        type: "error",
        code: "claude_failed",
        message: "socket hang up",
        retryable: true,
        worked: true,
        cause: "network",
      },
    ],
    ["timeout", { type: "error", code: "timeout", message: "turn timed out", retryable: false, worked: true }],
    [
      "auth",
      {
        type: "error",
        code: "not_logged_in",
        message: "token expired",
        retryable: true,
        worked: true,
        cause: "auth_rejected",
      },
    ],
    [
      "rate_limit",
      {
        type: "error",
        code: "claude_failed",
        message: "429 Too Many Requests",
        retryable: true,
        worked: true,
        cause: "quota",
        httpStatus: 429,
      },
    ],
    [
      "cli_crash",
      { type: "error", code: "cli_crash", message: "CLI exited with code 137", retryable: false, worked: true },
    ],
  ];

  for (const [label, failEvent] of postWorkErrors) {
    test(`post-work failover (${label}) carries structured [work steps] cross-brain`, async () => {
      f = await setup();
      const { machineId, a, b } = await setupComputerWorld(f, { secondKind: "codex" });
      const seen: Array<{ kind: string; account?: string; trigger: string }> = [];

      const claudeBrain: Brain = {
        kind: "claude_code",
        async *run(turn: BrainTurn) {
          seen.push({ kind: "claude_code", account: turn.account?.id, trigger: turn.trigger });
          yield {
            type: "tool_call",
            id: "call_1",
            name: "Bash",
            input: { command: "git status" },
            executed: { content: "clean working tree" },
          };
          yield failEvent;
        },
      };
      const codexBrain: Brain = {
        kind: "codex",
        async *run(turn: BrainTurn) {
          seen.push({ kind: "codex", account: turn.account?.id, trigger: turn.trigger });
          yield { type: "done", text: "Finished on Codex backup." };
        },
      };

      const handlers = createJobHandlers({
        ...f.jobDeps,
        brains: { claude_code: () => claudeBrain, codex: () => codexBrain },
        machines: { status: async () => statusOf(machineId) },
      });
      await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
        body: "@dev verifica o status do repo",
      });
      await drainOutbox(f.db, handlers);

      expect(seen.map((s) => [s.kind, s.account])).toEqual([
        ["claude_code", a],
        ["codex", b],
      ]);
      expect(seen[1]?.trigger).toContain("[work steps]");
      expect(seen[1]?.trigger).toContain("Bash (git status) [completed]");
      expect(seen[1]?.trigger).toContain("clean working tree");
      expect(seen[1]?.trigger).toContain("Do not repeat completed actions");

      const [run] = await f.db.select().from(schema.agentRuns);
      expect(run?.status).toBe("done");
      expect(run?.brain).toBe("codex");
      // Regular agent must never spill to paid API key.
      expect(f.provider.calls).toHaveLength(0);
    });
  }

  test("pre-work failover on not_logged_in and 503 switches account in use_order before failing", async () => {
    f = await setup();
    const { machineId, a, b } = await setupComputerWorld(f, { secondKind: "codex" });
    const seen: Array<[string, string | undefined]> = [];

    const claudeBrain: Brain = {
      kind: "claude_code",
      async *run(turn) {
        seen.push(["claude_code", turn.account?.id]);
        yield {
          type: "error",
          code: "not_logged_in",
          message: "Session expired",
          retryable: true,
          cause: "auth_rejected",
        };
      },
    };
    const codexBrain: Brain = {
      kind: "codex",
      async *run(turn) {
        seen.push(["codex", turn.account?.id]);
        yield { type: "done", text: "Answered via Codex." };
      },
    };
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => claudeBrain, codex: () => codexBrain },
      machines: { status: async () => statusOf(machineId) },
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev oi",
    });
    await drainOutbox(f.db, handlers);

    expect(seen).toEqual([
      ["claude_code", a],
      ["codex", b],
    ]);
    const [run] = await f.db.select().from(schema.agentRuns);
    expect(run?.status).toBe("done");
  });

  test("brainAccountPinned=true strictly refuses failover and ends in interruptedAfterTools", async () => {
    f = await setup();
    const { machineId, a } = await setupComputerWorld(f, { secondKind: "codex", pinned: true });
    const seen: Array<[string, string | undefined]> = [];

    const claudeBrain: Brain = {
      kind: "claude_code",
      async *run(turn) {
        seen.push(["claude_code", turn.account?.id]);
        yield { type: "tool_call", id: "c1", name: "Bash", input: { command: "ls" }, executed: { content: "ok" } };
        yield {
          type: "error",
          code: "claude_failed",
          message: "503 Service Unavailable",
          retryable: true,
          worked: true,
          cause: "provider_transient",
        };
      },
    };
    const codexBrain: Brain = {
      kind: "codex",
      async *run(turn) {
        seen.push(["codex", turn.account?.id]);
        yield { type: "done", text: "Should never run" };
      },
    };
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => claudeBrain, codex: () => codexBrain },
      machines: { status: async () => statusOf(machineId) },
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev roda ls",
    });
    await drainOutbox(f.db, handlers);

    expect(seen).toEqual([["claude_code", a]]);
    const msgs = await listMessages(f.db, f.owner.id, f.org.id, f.general.id, {});
    expect(msgs.some((m) => Boolean(m.meta.brainInterrupted))).toBe(true);
  });

  test("regular plan agent never falls over silently to paid org API key when no plan backup exists", async () => {
    f = await setup({ reply: () => ({ chunks: ["Should not bill API key"] }) });
    const { machineId } = await setupComputerWorld(f, { secondKind: "claude_code", pinned: true });
    const claudeBrain: Brain = {
      kind: "claude_code",
      async *run() {
        yield {
          type: "error",
          code: "claude_failed",
          message: "503 Service Unavailable",
          retryable: false,
          cause: "provider_transient",
        };
      },
    };
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => claudeBrain },
      machines: { status: async () => statusOf(machineId) },
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev responde",
    });
    await drainOutbox(f.db, handlers);

    expect(f.provider.calls).toHaveLength(0);
    const [run] = await f.db.select().from(schema.agentRuns);
    expect(run?.status).toBe("failed");
  });

  test("never selects another owner's account with serves='owner' during failover", async () => {
    f = await setup();
    const other = await addMember(f.db, f.org.id, "member", "other");
    const { machineId, a } = await setupComputerWorld(f, {
      secondKind: "claude_code",
      secondOwner: other.id,
      secondServes: "owner",
    });
    const seen: string[] = [];
    const claudeBrain: Brain = {
      kind: "claude_code",
      async *run(turn) {
        seen.push(turn.account?.id ?? "none");
        yield { type: "tool_call", id: "c1", name: "Bash", input: { command: "pwd" }, executed: { content: "/w" } };
        yield {
          type: "error",
          code: "claude_failed",
          message: "503 Service Unavailable",
          retryable: true,
          worked: true,
          cause: "provider_transient",
        };
      },
    };
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => claudeBrain },
      machines: { status: async () => statusOf(machineId) },
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev checa",
    });
    await drainOutbox(f.db, handlers);

    expect(seen).toEqual([a]);
  });

  test("deduplicates external team_actions on post-failover backup so outside handler runs only once", async () => {
    f = await setup();
    const { machineId } = await setupComputerWorld(f, { secondKind: "codex" });
    let externalCalls = 0;
    const prTool: ToolDefinition = {
      name: "open_pull_request",
      description: "Open PR",
      scope: "github:pr.write",
      connectorLabel: "GitHub",
      inputSchema: {
        type: "object",
        properties: { repo: { type: "string" }, branch: { type: "string" }, title: { type: "string" } },
        required: ["repo", "branch", "title"],
      },
      async execute(input) {
        externalCalls++;
        return { content: "Opened PR #42", data: { pullRequest: { repo: input.repo, number: 42 } } };
      },
    };
    const prSource: ToolSource = { name: "fake-prs", tools: async () => [prTool] };
    const tools = createToolGateway({ sources: [prSource] });
    await grantScopes(f.db, f.org.id, f.agent.id, [{ scope: "github:pr.write", connectionId: null }]);

    const backupToolResults: Array<{ content: string; isError?: boolean }> = [];
    let backupPrompt = "";
    const depsWithTools = { ...f.jobDeps, tools };

    const claudeBrain: Brain = {
      kind: "claude_code",
      async *run(turn) {
        // Simulates bridged tool call executing outside action before 503 hits.
        await executeToolForRun(
          depsWithTools,
          { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId },
          { id: "call_pr_1", name: "open_pull_request", input: { repo: "acme/app", branch: "feat/x", title: "X" } },
        );
        yield {
          type: "error",
          code: "claude_failed",
          message: "503 Service Unavailable",
          retryable: true,
          worked: true,
          cause: "provider_transient",
        };
      },
    };
    const codexBrain: Brain = {
      kind: "codex",
      async *run(turn) {
        backupPrompt = turn.trigger;
        // Backup mistakenly attempts to repeat the exact same external PR open!
        backupToolResults.push(
          await executeToolForRun(
            depsWithTools,
            { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId },
            { id: "call_pr_2", name: "open_pull_request", input: { repo: "acme/app", branch: "feat/x", title: "X" } },
          ),
        );
        yield { type: "done", text: "PR #42 was already open, done." };
      },
    };

    const handlers = createJobHandlers({
      ...depsWithTools,
      brains: { claude_code: () => claudeBrain, codex: () => codexBrain },
      machines: { status: async () => statusOf(machineId) },
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev abre o PR",
    });
    await drainOutbox(f.db, handlers);

    expect(externalCalls).toBe(1);
    expect(backupPrompt).toContain("[work steps]");
    expect(backupPrompt).toContain("open_pull_request");
    expect(backupPrompt).toContain("[completed]");
    expect(backupToolResults[0]?.isError).toBe(true);
    const [run] = await f.db.select().from(schema.agentRuns);
    expect(run?.status).toBe("done");
  });

  test("mid-turn approval pause (waiting_approval) always wins over failover", async () => {
    f = await setup();
    const { machineId } = await setupComputerWorld(f, { secondKind: "codex" });
    const sensitiveTool: ToolDefinition = {
      name: "deploy_prod",
      description: "Deploy to prod",
      scope: "github:pr.write",
      sensitive: true,
      inputSchema: { type: "object", properties: { target: { type: "string" } }, required: ["target"] },
      async execute() {
        return { content: "deployed" };
      },
    };
    const tools = createToolGateway({ sources: [{ name: "fake-deploy", tools: async () => [sensitiveTool] }] });
    await grantScopes(f.db, f.org.id, f.agent.id, [{ scope: "github:pr.write", connectionId: null }]);
    const depsWithTools = { ...f.jobDeps, tools };

    let backupCalled = false;
    const claudeBrain: Brain = {
      kind: "claude_code",
      async *run(turn) {
        // Bridged call triggers approval pause -> agent_runs.status becomes waiting_approval.
        await executeToolForRun(
          depsWithTools,
          { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId },
          {
            id: "call_dep_1",
            name: "deploy_prod",
            input: {
              target: "prod",
              why: "Deploying the verified production release as explicitly requested by the workspace owner.",
            },
          },
        );
        // Provider immediately fails with 503 before returning done.
        yield {
          type: "error",
          code: "claude_failed",
          message: "503 Service Unavailable",
          retryable: true,
          worked: true,
          cause: "provider_transient",
        };
      },
    };
    const codexBrain: Brain = {
      kind: "codex",
      async *run() {
        backupCalled = true;
        yield { type: "done", text: "Should never run" };
      },
    };
    const handlers = createJobHandlers({
      ...depsWithTools,
      brains: { claude_code: () => claudeBrain, codex: () => codexBrain },
      machines: { status: async () => statusOf(machineId) },
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev faz deploy",
    });
    await drainOutbox(f.db, handlers);

    expect(backupCalled).toBe(false);
    const [run] = await f.db.select().from(schema.agentRuns);
    expect(run?.status).toBe("waiting_approval");
    const approvalRows = await f.db.select().from(schema.approvals);
    expect(approvalRows).toHaveLength(1);
  });
});

describe("model brain failover and Doug key/house chain", () => {
  test("model brain fails over to agents.backup_models through Model Gateway preserving tool results and recording usage", async () => {
    let toolRuns = 0;
    const pingTool: ToolDefinition = {
      name: "ping_service",
      description: "Ping service",
      scope: "github:pr.write",
      inputSchema: { type: "object", properties: {} },
      async execute() {
        toolRuns++;
        return { content: "pong-ok" };
      },
    };
    let attempt = 0;
    f = await setup({
      reply: (req) => {
        attempt++;
        // Call 1 (primary): asks for ping_service tool.
        if (attempt === 1) {
          return { chunks: [], toolUses: [{ id: "tc_1", name: "ping_service", input: {} }] };
        }
        // Call 2 (primary after tool): throws 500 -> triggers post-work failover to backup model!
        if (attempt === 2) {
          throw new ProviderError("Internal Server Error", true, 500);
        }
        // Call 3 (backup model): receives tool_result in messages, completes without re-calling tool.
        expect(req.model).toBe("claude-haiku-5-5");
        return { chunks: ["Backup answered with pong-ok."] };
      },
    });
    const tools = createToolGateway({ sources: [{ name: "fake-ping", tools: async () => [pingTool] }] });
    await grantScopes(f.db, f.org.id, f.agent.id, [{ scope: "github:pr.write", connectionId: null }]);
    await f.db
      .update(schema.agents)
      .set({ backupModels: [{ model: "claude-haiku-5-5" }] })
      .where(eq(schema.agents.id, f.agent.id));

    const handlers = createJobHandlers({ ...f.jobDeps, tools });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev pinga o serviço",
    });
    await drainOutbox(f.db, handlers);

    expect(toolRuns).toBe(1);
    expect(f.provider.calls.map((c) => c.request.model)).toEqual([f.agent.model, f.agent.model, "claude-haiku-5-5"]);
    const [run] = await f.db.select().from(schema.agentRuns);
    expect(run?.status).toBe("done");
    const usage = await f.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.runId, run!.id));
    expect(
      usage.some((u) => u.model === "claude-haiku-5-5" && u.orgId === f!.org.id && u.agentId === f!.agent.id),
    ).toBe(true);
  });

  const refusedKey = async (pinned = false, serves: "everyone" | "owner" = "everyone") => {
    f = await setup({
      reply: () => {
        throw new ProviderError("[code=insufficient_balance] wallet balance is insufficient", false, 402);
      },
    });
    const { machineId, a, b } = await setupComputerWorld(f, { pinned });
    await f.db
      .update(schema.agents)
      .set({ brain: "model", brainAccountId: null })
      .where(eq(schema.agents.id, f.agent.id));
    if (serves === "owner") {
      const other = await addMember(f.db, f.org.id, "member", "Other");
      await f.db.update(schema.machineAccounts).set({ serves, createdBy: other.id });
    }
    const turns: BrainTurn[] = [];
    const claudeBrain: Brain = {
      kind: "claude_code",
      async *run(turn) {
        turns.push(turn);
        yield { type: "done", text: "Answered on the plan." };
      },
    };
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => claudeBrain },
      machines: { status: async () => statusOf(machineId) },
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev responde",
    });
    for (let i = 0; i < 4; i++) {
      await drainOutbox(f.db, handlers);
      await f.db
        .update(schema.outbox)
        .set({ nextAttemptAt: new Date(0) })
        .where(eq(schema.outbox.status, "pending"));
    }
    const [run] = await f.db.select().from(schema.agentRuns);
    return { turns, run, accounts: [a, b] };
  };

  test("API agent with no credit starts again on a plan of its computer", async () => {
    const { turns, run, accounts } = await refusedKey();
    expect(run?.status).toBe("done");
    expect(turns).toHaveLength(1);
    expect(run?.brain).toBe("claude_code");
    expect((run?.transcript as { planStandIn?: { accountId: string } } | null)?.planStandIn?.accountId).toBe(
      accounts[0] as string,
    );
    expect(f!.provider.calls).toHaveLength(1);
    const [agent] = await f!.db.select().from(schema.agents).where(eq(schema.agents.id, f!.agent.id));
    expect(agent?.brain).toBe("model");
  });

  test("API agent kept to its account, or another person's private plan: no stand-in", async () => {
    const pinned = await refusedKey(true);
    expect([pinned.run?.status, pinned.turns.length]).toEqual(["failed", 0]);
    await f!.close();
    const priv = await refusedKey(false, "owner");
    expect([priv.run?.status, priv.turns.length]).toEqual(["failed", 0]);
  });

  test("BudgetExceededError never triggers failover to backup_models", async () => {
    f = await setup({ reply: () => ({ chunks: ["Should never call provider"] }) });
    await f.db
      .update(schema.agents)
      .set({
        monthlyBudgetNanoUsd: 1,
        backupModels: [{ model: "claude-haiku-5-5" }],
      })
      .where(eq(schema.agents.id, f.agent.id));
    // Exhaust budget period so gateway throws BudgetExceededError before calling provider.
    const periodStart = `${new Date().toISOString().slice(0, 7)}-01`;
    await f.db
      .insert(schema.agentBudgetPeriods)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        periodStart,
        spentNanoUsd: 100,
      })
      .onConflictDoUpdate({
        target: [schema.agentBudgetPeriods.agentId, schema.agentBudgetPeriods.periodStart],
        set: { spentNanoUsd: 100 },
      });

    const handlers = createJobHandlers(f.jobDeps);
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev oi",
    });
    await drainOutbox(f.db, handlers);

    expect(f.provider.calls).toHaveLength(0);
    const [run] = await f.db.select().from(schema.agentRuns);
    expect(run?.status).toBe("waiting_input");
  });

  test("caps failover to 1 attempt per provider/model pair (no infinite loop)", async () => {
    f = await setup({
      reply: () => {
        throw new ProviderError("Service Unavailable", false, 503);
      },
    });
    await f.db
      .update(schema.agents)
      .set({
        backupModels: [
          { model: "claude-haiku-5-5" },
          { model: "claude-haiku-5-5" }, // duplicate should be skipped
        ],
      })
      .where(eq(schema.agents.id, f.agent.id));

    const handlers = createJobHandlers(f.jobDeps);
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev oi",
    });
    await drainOutbox(f.db, handlers);

    // Primary once + backup once = 2 total calls (no loop).
    expect(f.provider.calls.map((c) => c.request.model)).toEqual([f.agent.model, "claude-haiku-5-5"]);
    const [run] = await f.db.select().from(schema.agentRuns);
    expect(run?.status).toBe("failed");
  });

  test("Doug backToOwnBrain: workspace key 401 still falls back to house-ai", async () => {
    forgetHouseBalances();
    const modelsCalled: string[] = [];
    const house: HouseAi = {
      apiKey: "sk-house-test",
      media: {
        balance: async () => ({ balance: 1000 }),
        chargeAi: async () => ({ credits: 1, unpaid: 0, balance: 999, repeated: false }),
      },
    };
    f = await setup({
      rightHand: true,
      house,
      reply: (req) => {
        modelsCalled.push(req.model);
        if (modelsCalled.length === 1) {
          throw new ProviderError("invalid api key", false, 401);
        }
        return { chunks: ["Answered by house AI."] };
      },
    });
    await setHouseAi(f.db, house, f.owner.id, f.org.id, { on: true });

    const [doug] = await f.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
    if (!doug) throw new Error("missing right hand");

    const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      name: "Box",
      protocol: MACHINE_PROTOCOL_VERSION,
    });
    const accId = crypto.randomUUID();
    await f.db.insert(schema.machineAccounts).values({
      id: accId,
      orgId: f.org.id,
      machineId,
      kind: "claude_code",
      label: "Doug Claude",
      status: "signed_out",
      shared: true,
      createdBy: f.owner.id,
    });
    await f.db
      .update(schema.agents)
      .set({ brain: "claude_code", machineId, brainAccountId: accId })
      .where(eq(schema.agents.id, doug.id));

    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, doug.id);
    const handlers = createJobHandlers({
      ...f.jobDeps,
      machines: { status: async () => statusOf(machineId) },
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, {
      body: "oi doug",
    });
    await drainOutbox(f.db, handlers);

    // 1st call: workspace API key (401 -> keyStandInRefused); 2nd call: house-ai succeeds!
    expect(modelsCalled).toHaveLength(2);
    const msgs = await listMessages(f.db, f.owner.id, f.org.id, dm.id, {});
    expect(msgs.some((m) => m.body.includes("Answered by house AI."))).toBe(true);
  });
});
