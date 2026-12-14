import { afterEach, describe, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { and, desc, eq, schema } from "@talos/db";
import {
  type Brain,
  type BrainEvent,
  type BrainTurn,
  buildReplacementHandoff,
  caches,
  clearPlanLimits,
  computerPrompt,
  createJobHandlers,
  drainOutbox,
  HANDOFF_CHARACTERS,
  HANDOFF_START,
  HEADER_CHARACTERS,
  historyExcerpt,
  insertMessage,
  type MachineStatus,
  OLDER_CHARACTERS,
  openDm,
  postPersonMessage,
  RECENT_CHARACTERS,
  ROUTINE_HANDOFF_CHARACTERS,
  renderReplacementHandoff,
  renderRoutineHandoff,
  STEPS_CHARACTERS,
  systemWithConversation,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * Deterministic replacement-session history handoff (<= 32,000 chars; routine <= 8,000 chars),
 * provider/account/machine/session-lost switches, and turn-1 retry safety
 * (docs/adr/doug-0092-history-recall-and-session-handoff.md).
 */

let f = undefined as unknown as Fixture;
afterEach(async () => {
  clearPlanLimits();
  const open = f;
  f = undefined as unknown as Fixture;
  await open?.close();
});

const RUNNER = {
  hostname: "mac",
  os: "darwin" as const,
  arch: "arm64",
  version: "0.8.0",
  protocol: MACHINE_PROTOCOL_VERSION,
  workspace: "/Users/w/agentes",
};

const statusOf = (machineId: string, over: Partial<MachineStatus> = {}): MachineStatus => ({
  id: machineId,
  orgId: "org",
  name: "MacBook",
  online: true,
  execAllowed: true,
  os: "darwin",
  protocol: MACHINE_PROTOCOL_VERSION,
  executors: {
    claude: { version: "2.1.300", loggedIn: true },
    codex: { version: "0.163.0" },
    detectedAt: new Date().toISOString(),
  },
  ...over,
});

async function pairComputer(fx: Fixture, name = "MacBook") {
  const deps = { db: fx.db, pubsub: fx.pubsub, publicUrl: "https://agentes.chat" };
  return (await pairMachine(deps, fx.owner.id, fx.org.id, { name, ...RUNNER, exec: true })).machineId;
}

describe("handoff budget, head+tail preservation, and pagination", () => {
  test("historyExcerpt preserves head and tail without splitting UTF-16 surrogate pairs", () => {
    const emojiText = `START_${"🚀".repeat(500)}_MIDDLE_${"🔥".repeat(500)}_END`;
    const cut = historyExcerpt(emojiText, 600);
    expect(cut.length).toBeLessThanOrEqual(600);
    expect(cut).toStartWith("START_");
    expect(cut).toEndWith("_END");
    expect(cut).toContain("[... omitted; use history_read with this messageId ...]");
    // Verify no lone surrogates exist in the excerpt
    for (let i = 0; i < cut.length; i++) {
      const code = cut.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = cut.charCodeAt(i + 1);
        expect(next >= 0xdc00 && next <= 0xdfff).toBe(true);
        i++;
      } else {
        expect(code >= 0xdc00 && code <= 0xdfff).toBe(false);
      }
    }
  });

  test("enforces exact 32,000 char budget (24k/4k/2k/2k), gives spare budget to latest messages, includes captured work steps from DB, stops pagination when full, and makes 0 model calls", async () => {
    expect(HANDOFF_CHARACTERS).toBe(32_000);
    expect(RECENT_CHARACTERS).toBe(24_000);
    expect(OLDER_CHARACTERS).toBe(4_000);
    expect(STEPS_CHARACTERS).toBe(2_000);
    expect(HEADER_CHARACTERS).toBe(2_000);
    expect(ROUTINE_HANDOFF_CHARACTERS).toBe(8_000);

    f = await setup();
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    const baseAt = Date.now() - 600_000;

    // Insert 45 older messages so pagination fills the 28k budget and stops with hasOlder = true
    let firstTriggerId = "";
    for (let i = 0; i < 45; i++) {
      const m = await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: dm.id,
        author:
          i % 2 === 0
            ? { type: "person", userId: f.owner.id }
            : { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
        body: `Mensagem histórica número ${i}: ${"contexto detalhado da conversa ".repeat(40)}`,
        createdAt: new Date(baseAt + i * 1000),
      });
      if (i === 0) firstTriggerId = m.id;
    }

    // Insert a run with captured work steps for a recent assistant message
    const stepRunId = Bun.randomUUIDv7();
    await f.db.insert(schema.agentRuns).values({
      id: stepRunId,
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: dm.id,
      threadRootId: firstTriggerId,
      triggerMessageId: firstTriggerId,
      trigger: "mention",
      hop: 1,
      status: "done",
      createdAt: new Date(baseAt + 46_000),
    });
    await f.db.insert(schema.agentRunSteps).values([
      {
        orgId: f.org.id,
        runId: stepRunId,
        seq: 1,
        kind: "tool_call",
        data: { toolUseId: "tc-h1", name: "Bash", input: { command: "bun test packages/engine" } },
      },
      {
        orgId: f.org.id,
        runId: stepRunId,
        seq: 2,
        kind: "tool_result",
        data: { toolUseId: "tc-h1", name: "Bash", isError: false, content: "all green" },
      },
    ]);

    // Insert huge latest user and assistant messages (>30,000 chars each)
    const hugeUserBody = `USER_HEAD_MARKER_${"bloco-usuario-".repeat(2500)}_USER_TAIL_MARKER`;
    const hugeUserMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: f.owner.id },
      body: hugeUserBody,
      createdAt: new Date(baseAt + 47_000),
    });
    const hugeAssistantBody = `ASSISTANT_HEAD_MARKER_${"bloco-agente-".repeat(2500)}_ASSISTANT_TAIL_MARKER`;
    const hugeAssistantMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: f.agent.id, runId: stepRunId, hop: 1 },
      body: hugeAssistantBody,
      createdAt: new Date(baseAt + 48_000),
    });

    // Current trigger message (excluded from handoff because it is the new turn's prompt)
    const currentTrigger = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: f.owner.id },
      body: "Continua de onde paramos",
      createdAt: new Date(baseAt + 49_000),
    });
    const currentRunId = Bun.randomUUIDv7();
    const [currentRun] = await f.db
      .insert(schema.agentRuns)
      .values({
        id: currentRunId,
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: dm.id,
        threadRootId: currentTrigger.id,
        triggerMessageId: currentTrigger.id,
        trigger: "mention",
        hop: 1,
        status: "running",
        createdAt: new Date(baseAt + 50_000),
      })
      .returning();

    if (!currentRun) throw new Error("missing currentRun");
    const callsBefore = f.provider.calls.length;
    const built = await buildReplacementHandoff(f.db, currentRun, {
      excludeMessageId: currentTrigger.id,
    });
    expect(f.provider.calls.length).toBe(callsBefore);
    expect(built).not.toBeNull();
    if (!built) throw new Error("missing built");
    expect(built.text.length).toBeLessThanOrEqual(HANDOFF_CHARACTERS);
    expect(built.stats.chars).toBe(built.text.length);
    expect(built.stats.hasOlder).toBe(true);
    expect(built.stats.steps).toBeGreaterThanOrEqual(1);

    // Latest huge user & assistant messages preserve both head and tail + messageId
    expect(built.text).toContain(`[messageId: ${hugeUserMsg.id}]`);
    expect(built.text).toContain("USER_HEAD_MARKER_");
    expect(built.text).toContain("_USER_TAIL_MARKER");
    expect(built.text).toContain(`[messageId: ${hugeAssistantMsg.id}]`);
    expect(built.text).toContain("ASSISTANT_HEAD_MARKER_");
    expect(built.text).toContain("_ASSISTANT_TAIL_MARKER");

    // Captured work steps from DB are included
    expect(built.text).toContain("--- captured work steps ---");
    expect(built.text).toContain("$ bun test packages/engine (completed)");

    // Points to history_search and history_read when older messages exist
    expect(built.text).toContain("history_search");
    expect(built.text).toContain("history_read");

    // Excludes the current trigger message
    expect(built.text).not.toContain("Continua de onde paramos");

    // Routine handoff is capped at <= 8,000 chars
    const routineBuilt = await buildReplacementHandoff(f.db, currentRun, {
      excludeMessageId: currentTrigger.id,
      routine: true,
    });
    expect(routineBuilt).not.toBeNull();
    expect(routineBuilt?.text.length).toBeLessThanOrEqual(ROUTINE_HANDOFF_CHARACTERS);
    expect(routineBuilt?.text).toContain("This routine run has its own session.");
  });

  test("spare budget from steps and header expands latest user and assistant messages beyond base share", () => {
    const longMsg = `HEAD_${"x".repeat(26_000)}_TAIL`;
    const row = {
      id: "0193aaaa-0000-7000-8000-000000000001",
      createdAt: new Date("2026-11-29T12:00:00.000Z"),
      editedAt: null,
      authorType: "person" as const,
      authorUserId: "user_1",
      authorAgentId: null,
      author: "user" as const,
      authorName: "Ana",
      body: longMsg,
      agentRunId: null,
      meta: {},
      attachments: [],
    };
    const rendered = renderReplacementHandoff(
      {
        recent: [row],
        latest: [row],
        hasOlder: false,
        resetSessionId: null,
      },
      new Map(),
      { earlierChat: true },
    );
    expect(rendered).not.toBeNull();
    expect(rendered?.text.length).toBeLessThanOrEqual(HANDOFF_CHARACTERS);
    // Because workSteps is empty (2,000 spare) and header uses < 600 chars (>1,400 spare), the single latest message
    // gets > 25,000 chars of budget (more than RECENT_CHARACTERS = 24,000!)
    expect(rendered?.text.length).toBeGreaterThan(25_000);
    expect(rendered?.text).toContain("HEAD_");
    expect(rendered?.text).toContain("_TAIL");
    expect(rendered?.text).toContain("A new chat started.");

    const routineRow = { ...row, id: "0193aaaa-0000-7000-8000-000000000002", body: "r".repeat(10_000) };
    const routineRendered = renderRoutineHandoff({
      recent: [routineRow],
      latest: [routineRow],
      hasOlder: true,
      resetSessionId: null,
    });
    expect(routineRendered).not.toBeNull();
    expect(routineRendered?.text.length).toBeLessThanOrEqual(ROUTINE_HANDOFF_CHARACTERS);
  });
});

describe("replacement session handoff across provider, machine, session_not_found, and turn-1 retry", () => {
  test("provider switch (claude_code -> codex) and machine switch deliver the handoff on turn 1 of the replacement session and omit it on turn 2", async () => {
    f = await setup();
    const machine1 = await pairComputer(f, "Mac-1");
    const machine2 = await pairComputer(f, "Mac-2");
    await f.db
      .update(schema.agents)
      .set({ machineId: machine1, brain: "claude_code", cliSession: true })
      .where(eq(schema.agents.id, f.agent.id));
    caches.agents.clear();

    const claudeTurns: { turn: BrainTurn; prompt: string; fullSystem: string }[] = [];
    const codexTurns: { turn: BrainTurn; prompt: string; fullSystem: string }[] = [];

    const claudeBrain: Brain = {
      kind: "claude_code",
      async *run(turn): AsyncIterable<BrainEvent> {
        claudeTurns.push({
          turn,
          prompt: computerPrompt(turn),
          fullSystem: systemWithConversation(turn),
        });
        yield { type: "usage", input: 100, output: 20, source: "plan", model: "claude-sonnet-5-5" };
        yield { type: "done", text: `claude reply ${claudeTurns.length}` };
      },
    };
    const codexBrain: Brain = {
      kind: "codex",
      async *run(turn): AsyncIterable<BrainEvent> {
        codexTurns.push({
          turn,
          prompt: computerPrompt(turn),
          fullSystem: systemWithConversation(turn),
        });
        yield { type: "usage", input: 100, output: 20, source: "plan", model: "gpt-5.5" };
        yield { type: "done", text: `codex reply ${codexTurns.length}` };
      },
    };

    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: {
        claude_code: () => claudeBrain,
        codex: () => codexBrain,
      },
      machines: { status: async (id) => statusOf(id) },
    });

    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    const say = async (body: string) => {
      await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, { body });
      await drainOutbox(f.db, handlers);
    };

    // Turn 1 on Claude Code
    await say("O número do pedido prioritário é PED-7741");
    expect(claudeTurns).toHaveLength(1);
    const firstClaudeSessionId = claudeTurns[0]?.turn.session?.id;
    expect(claudeTurns[0]?.turn.session?.resume).toBe(false);

    // Switch provider from claude_code to codex
    await f.db.update(schema.agents).set({ brain: "codex" }).where(eq(schema.agents.id, f.agent.id));
    caches.agents.clear();

    // Turn 1 on Codex (replacement session) receives the deterministic handoff
    await say("Qual era o número do pedido prioritário?");
    expect(codexTurns).toHaveLength(1);
    expect(codexTurns[0]?.turn.session?.resume).toBe(false);
    expect(codexTurns[0]?.turn.session?.id).not.toBe(firstClaudeSessionId);
    const codexFirstCombined = `${codexTurns[0]?.fullSystem}\n${codexTurns[0]?.prompt}`;
    expect(codexFirstCombined).toContain(HANDOFF_START);
    expect(codexFirstCombined).toContain("PED-7741");
    expect(codexFirstCombined).toContain("claude reply 1");

    // Verify agent_cli_sessions tracked replacedFrom = firstClaudeSessionId
    const [codexBinding] = await f.db
      .select()
      .from(schema.agentCliSessions)
      .where(
        and(
          eq(schema.agentCliSessions.orgId, f.org.id),
          eq(schema.agentCliSessions.agentId, f.agent.id),
          eq(schema.agentCliSessions.brain, "codex"),
        ),
      );
    expect(codexBinding?.replacedFrom).toBe(firstClaudeSessionId ?? null);

    // Turn 2 on Codex resumes the same session and does NOT repeat the handoff
    await say("Confirma o status dele");
    expect(codexTurns).toHaveLength(2);
    expect(codexTurns[1]?.turn.session).toMatchObject({
      id: codexTurns[0]?.turn.session?.id,
      resume: true,
    });
    expect(codexTurns[1]?.turn.handoff).toBeUndefined();
    expect(codexTurns[1]?.prompt).not.toContain(HANDOFF_START);

    // Switch machine from machine1 to machine2 -> starts a fresh replacement session with handoff
    await f.db.update(schema.agents).set({ machineId: machine2 }).where(eq(schema.agents.id, f.agent.id));
    caches.agents.clear();
    await say("Agora no segundo computador");
    expect(codexTurns).toHaveLength(3);
    expect(codexTurns[2]?.turn.session?.resume).toBe(false);
    expect(codexTurns[2]?.turn.session?.id).not.toBe(codexTurns[1]?.turn.session?.id);
    const codexThirdCombined = `${codexTurns[2]?.fullSystem}\n${codexTurns[2]?.prompt}`;
    expect(codexThirdCombined).toContain(HANDOFF_START);
    expect(codexThirdCombined).toContain("PED-7741");
    expect(codexThirdCombined).toContain("codex reply 2");
  });

  test("recovers from runner session_not_found by starting a fresh replacement session with the full handoff and updating agent_cli_sessions", async () => {
    f = await setup();
    const machineId = await pairComputer(f);
    await f.db
      .update(schema.agents)
      .set({ machineId, brain: "claude_code", cliSession: true })
      .where(eq(schema.agents.id, f.agent.id));
    caches.agents.clear();

    let failNextResumeWithNotFound = false;
    const seen: { turn: BrainTurn; prompt: string; fullSystem: string }[] = [];

    const brain: Brain = {
      kind: "claude_code",
      async *run(turn): AsyncIterable<BrainEvent> {
        seen.push({
          turn,
          prompt: computerPrompt(turn),
          fullSystem: systemWithConversation(turn),
        });
        if (turn.session?.resume && failNextResumeWithNotFound) {
          failNextResumeWithNotFound = false;
          yield {
            type: "error",
            code: "session_not_found",
            message: "The CLI session is no longer on this computer.",
            retryable: true,
          };
          return;
        }
        yield { type: "usage", input: 80, output: 15, source: "plan", model: "claude-sonnet-5-5" };
        yield { type: "done", text: `resposta-${seen.length}` };
      },
    };

    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async (id) => statusOf(id) },
    });

    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    const say = async (body: string) => {
      await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, { body });
      await drainOutbox(f.db, handlers);
    };

    // Run 1 establishes session S1
    await say("Chave de arquitetura ARC-901");
    expect(seen).toHaveLength(1);
    const s1 = seen[0]?.turn.session?.id;
    expect(seen[0]?.turn.session?.resume).toBe(false);

    // Run 2: runner reports session_not_found on S1 -> executor immediately retries in a fresh session S2 with handoff!
    failNextResumeWithNotFound = true;
    await say("Qual era a chave de arquitetura?");
    expect(seen).toHaveLength(3);
    // Attempt 1 of Run 2 tried to resume S1
    expect(seen[1]?.turn.session).toMatchObject({ id: s1, resume: true });
    // Attempt 2 of Run 2 started fresh session S2 with the full replacement handoff!
    const s2 = seen[2]?.turn.session?.id;
    expect(s2).toBeDefined();
    expect(s2).not.toBe(s1);
    expect(seen[2]?.turn.session?.resume).toBe(false);
    const replacementCombined = `${seen[2]?.fullSystem}\n${seen[2]?.prompt}`;
    expect(replacementCombined).toContain(HANDOFF_START);
    expect(replacementCombined).toContain("ARC-901");
    expect(replacementCombined).toContain("resposta-1");

    // Binding in agent_cli_sessions was updated to S2 with replacedFrom = S1
    const [binding] = await f.db
      .select()
      .from(schema.agentCliSessions)
      .where(and(eq(schema.agentCliSessions.orgId, f.org.id), eq(schema.agentCliSessions.agentId, f.agent.id)));
    expect(binding?.sessionId).toBe(s2);
    expect(binding?.replacedFrom).toBe(s1 ?? null);

    // Run 3 resumes S2 cleanly without repeating the handoff
    await say("Tudo certo agora?");
    expect(seen).toHaveLength(4);
    expect(seen[3]?.turn.session).toMatchObject({ id: s2, resume: true });
    expect(seen[3]?.turn.handoff).toBeUndefined();
    expect(seen[3]?.prompt).not.toContain(HANDOFF_START);
  });

  test("recovers from missingTurnFolder and account switch by starting a fresh replacement session with the full handoff", async () => {
    f = await setup();
    const machineId = await pairComputer(f);
    await f.db.insert(schema.machineAccounts).values([
      {
        id: "0193aaaa-1111-7000-8000-000000000001",
        orgId: f.org.id,
        machineId,
        kind: "claude_code",
        label: "Conta A",
        status: "active",
        createdBy: f.owner.id,
        shared: true,
      },
      {
        id: "0193aaaa-2222-7000-8000-000000000002",
        orgId: f.org.id,
        machineId,
        kind: "claude_code",
        label: "Conta B",
        status: "active",
        createdBy: f.owner.id,
        shared: true,
      },
    ]);
    await f.db
      .update(schema.agents)
      .set({
        machineId,
        brain: "claude_code",
        brainAccountId: "0193aaaa-1111-7000-8000-000000000001",
        cliSession: true,
      })
      .where(eq(schema.agents.id, f.agent.id));
    caches.agents.clear();

    let failWithMissingFolder = false;
    const seen: { turn: BrainTurn; prompt: string; fullSystem: string }[] = [];

    const brain: Brain = {
      kind: "claude_code",
      async *run(turn): AsyncIterable<BrainEvent> {
        seen.push({
          turn,
          prompt: computerPrompt(turn),
          fullSystem: systemWithConversation(turn),
        });
        if (failWithMissingFolder) {
          failWithMissingFolder = false;
          yield {
            type: "error",
            code: "bad_request",
            message: "The folder repos/acme/legacy doesn't exist",
            retryable: false,
          };
          return;
        }
        yield { type: "usage", input: 70, output: 12, source: "plan", model: "claude-sonnet-5-5" };
        yield { type: "done", text: `ok-${seen.length}` };
      },
    };

    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async (id) => statusOf(id) },
    });

    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    const say = async (body: string) => {
      await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, { body });
      await drainOutbox(f.db, handlers);
    };

    // Run 1 on Conta A
    await say("Segredo da Conta A: ACC-100");
    expect(seen).toHaveLength(1);
    const s1 = seen[0]?.turn.session?.id;

    // Switch account to Conta B -> replacement session gets handoff
    await f.db
      .update(schema.agents)
      .set({ brainAccountId: "0193aaaa-2222-7000-8000-000000000002" })
      .where(eq(schema.agents.id, f.agent.id));
    caches.agents.clear();
    await say("Agora na Conta B");
    expect(seen).toHaveLength(2);
    const s2 = seen[1]?.turn.session?.id;
    expect(s2).not.toBe(s1);
    expect(seen[1]?.turn.session?.resume).toBe(false);
    expect(`${seen[1]?.fullSystem}\n${seen[1]?.prompt}`).toContain("ACC-100");

    // Run 3 hits missingTurnFolder -> starts replacement session S3 with handoff
    failWithMissingFolder = true;
    await say("Pasta sumiu");
    expect(seen).toHaveLength(4);
    expect(seen[2]?.turn.session).toMatchObject({ id: s2, resume: true });
    const s3 = seen[3]?.turn.session?.id;
    expect(s3).not.toBe(s2);
    expect(seen[3]?.turn.session?.resume).toBe(false);
    expect(`${seen[3]?.fullSystem}\n${seen[3]?.prompt}`).toContain("ACC-100");
  });

  test("turn-1 failure in cliSession resets delivered to null so retry still delivers full system context and handoff", async () => {
    f = await setup();
    const machineId = await pairComputer(f);
    await f.db
      .update(schema.agents)
      .set({ machineId, brain: "claude_code", cliSession: true })
      .where(eq(schema.agents.id, f.agent.id));
    caches.agents.clear();

    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    // Seed an earlier message in the conversation so a handoff exists
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: f.owner.id },
      body: "Contexto prévio importante CTX-555",
    });

    let attempts = 0;
    const seen: { turn: BrainTurn; fullSystem: string; prompt: string }[] = [];
    const brain: Brain = {
      kind: "claude_code",
      async *run(turn): AsyncIterable<BrainEvent> {
        attempts++;
        seen.push({
          turn,
          fullSystem: systemWithConversation(turn),
          prompt: computerPrompt(turn),
        });
        if (attempts === 1) {
          yield {
            type: "error",
            code: "claude_failed",
            message: "Transient failure before session started",
            retryable: true,
          };
          return;
        }
        yield { type: "usage", input: 60, output: 10, source: "plan", model: "claude-sonnet-5-5" };
        yield { type: "done", text: "Recuperado no retry" };
      },
    };

    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async (id) => statusOf(id) },
    });

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, {
      body: "Continua após falha transitória",
    });
    // First drain runs attempt 1 (which fails retryably and schedules a retry job in outbox)
    await drainOutbox(f.db, handlers);
    expect(attempts).toBe(1);

    // Before attempt 2 runs, binding.delivered must have been reset to null by cliSessionTurn.failed()
    const [bindingAfterFail] = await f.db
      .select()
      .from(schema.agentCliSessions)
      .where(and(eq(schema.agentCliSessions.orgId, f.org.id), eq(schema.agentCliSessions.agentId, f.agent.id)));
    expect(bindingAfterFail?.delivered).toBeNull();
    expect(bindingAfterFail?.turns).toBe(0);

    // Expire backoff timer on the retry outbox job and drain again for attempt 2
    await f.db.update(schema.outbox).set({ nextAttemptAt: new Date(Date.now() - 1000) });
    await drainOutbox(f.db, handlers);
    expect(attempts).toBe(2);
    expect(seen[1]?.turn.session?.resume).toBe(false);
    const retryCombined = `${seen[1]?.fullSystem}\n${seen[1]?.prompt}`;
    expect(retryCombined).toContain(HANDOFF_START);
    expect(retryCombined).toContain("CTX-555");

    // Verify sessionHandoff step was recorded without leaking conversation text
    const steps = await f.db
      .select()
      .from(schema.agentRunSteps)
      .where(and(eq(schema.agentRunSteps.orgId, f.org.id), eq(schema.agentRunSteps.kind, "context")))
      .orderBy(desc(schema.agentRunSteps.seq));
    const handoffStep = steps.find((s) => Boolean((s.data as Record<string, unknown>)?.sessionHandoff));
    expect(handoffStep).toBeDefined();
    expect(JSON.stringify(handoffStep?.data)).not.toContain("CTX-555");
  });
});
