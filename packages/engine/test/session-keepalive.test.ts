import { afterEach, describe, expect, test } from "bun:test";
import { ACCOUNTS_PROTOCOL, MACHINE_PROTOCOL_VERSION, orgTopic } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import { AUTO_MODEL } from "@talos/providers";
import {
  type Brain,
  type BrainEvent,
  type BrainTurn,
  clearPlanLimits,
  createAgent,
  createJobHandlers,
  drainOutbox,
  editAgent,
  type MachineStatus,
  postPersonMessage,
  resetSessionStartCounts,
  sessionStartCounts,
  setAgentBrain,
  updateAgent,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * Stable CLI session keepalive (docs/adr/doug-0093-stable-cli-session.md):
 * no-op profile/brain saves, live-setter-only brain saves, `standingKey` stability across volatile blocks,
 * deploy-safe legacy fallback, structured `sessionStartCounts`, isolated stand-in `brain_sessions`, and
 * pinned fixed model on computer/plan brains (no per-turn auto-model judge).
 */

let f: Fixture | undefined;
afterEach(async () => {
  clearPlanLimits();
  resetSessionStartCounts();
  await f?.close();
  f = undefined;
});

const RUNNER = {
  hostname: "mac",
  os: "darwin" as const,
  arch: "arm64",
  version: "0.9.0",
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
    codex: { version: "0.170.0" },
    detectedAt: new Date().toISOString(),
  },
  ...over,
});

function scriptedBrain(kind: Brain["kind"], script: (turn: BrainTurn, n: number) => BrainEvent[]) {
  const seen: BrainTurn[] = [];
  const brain: Brain = {
    kind,
    async *run(turn) {
      const idx = seen.length;
      seen.push(turn);
      for (const ev of script(turn, idx)) yield ev;
    },
  };
  return { brain, seen };
}

async function setupClaudeAgent(fx: Fixture, extra: Partial<typeof schema.agents.$inferInsert> = {}) {
  const deps = { db: fx.db, pubsub: fx.pubsub, publicUrl: "https://agentes.chat" };
  const paired = await pairMachine(deps, fx.owner.id, fx.org.id, { name: "MacBook", ...RUNNER, exec: true });
  await fx.db
    .update(schema.agents)
    .set({ brain: "claude_code", brainModel: "sonnet", brainEffort: "medium", machineId: paired.machineId, ...extra })
    .where(eq(schema.agents.id, fx.agent.id));
  return paired.machineId;
}

describe("no-op profile and brain saves", () => {
  test("updateAgent and editAgent skip DB write, audit and pubsub on identical saves", async () => {
    f = await setup();
    await setupClaudeAgent(f);
    const events: unknown[] = [];
    const unsub = await f.pubsub.subscribe(orgTopic(f.org.id), (ev) => void events.push(ev));

    try {
      const [before] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
      if (!before) throw new Error("missing agent");
      const auditsBefore = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.orgId, f.org.id));

      let updateRes = { changed: true, machineRelevant: true };
      await updateAgent(
        f.db,
        f.owner.id,
        f.org.id,
        f.agent.id,
        { name: before.name, handle: before.handle, role: before.role, instructions: before.instructions },
        {
          pubsub: f.pubsub,
          onResult: (r) => {
            updateRes = r;
          },
        },
      );
      expect(updateRes).toEqual({ changed: false, machineRelevant: false });

      let editRes = { changed: true, machineRelevant: true };
      await editAgent(
        { db: f.db, pubsub: f.pubsub },
        f.owner.id,
        f.org.id,
        f.agent.id,
        {
          fields: { name: before.name, role: before.role },
          audience: { mode: before.audienceMode, userIds: before.audienceUserIds, roleIds: before.audienceRoleIds },
          editors: { userIds: before.editorUserIds, roleIds: before.editorRoleIds },
          appearance: before.appearance,
        },
        {
          onResult: (r) => {
            editRes = r;
          },
        },
      );
      expect(editRes).toEqual({ changed: false, machineRelevant: false });

      const [after] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
      if (!after) throw new Error("missing agent");
      const auditsAfter = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.orgId, f.org.id));
      expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
      expect(auditsAfter.length).toBe(auditsBefore.length);
      expect(events).toEqual([]);

      // Changing only instructions (re-sending unchanged name): changed=true, machineRelevant=false!
      let instrRes = { changed: false, machineRelevant: true };
      await editAgent(
        { db: f.db, pubsub: f.pubsub },
        f.owner.id,
        f.org.id,
        f.agent.id,
        { fields: { name: before.name, instructions: "New instructions for dev." } },
        {
          onResult: (r) => {
            instrRes = r;
          },
        },
      );
      expect(instrRes).toEqual({ changed: true, machineRelevant: false });
      expect(events.length).toBe(1);
    } finally {
      await unsub();
    }
  });

  test("setAgentBrain suppresses no-op saves and marks model/effort-only edits as non-machine-relevant", async () => {
    f = await setup();
    await setupClaudeAgent(f);
    const auditsBefore = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.orgId, f.org.id));

    // Identical brain save: changed=false, machineRelevant=false, zero audit entries.
    let noopRes = { changed: true, machineRelevant: true };
    await setAgentBrain(
      { db: f.db },
      f.owner.id,
      f.org.id,
      f.agent.id,
      { brain: "claude_code", model: "sonnet", effort: "medium" },
      {
        onResult: (r) => {
          noopRes = r;
        },
      },
    );
    expect(noopRes).toEqual({ changed: false, machineRelevant: false });
    const auditsAfterNoop = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.orgId, f.org.id));
    expect(auditsAfterNoop.length).toBe(auditsBefore.length);

    // Changing only model & effort on same brain + account: changed=true, machineRelevant=false (applied via live setters).
    let liveRes = { changed: false, machineRelevant: true };
    await setAgentBrain(
      { db: f.db },
      f.owner.id,
      f.org.id,
      f.agent.id,
      { brain: "claude_code", model: "opus", effort: "high" },
      {
        onResult: (r) => {
          liveRes = r;
        },
      },
    );
    expect(liveRes).toEqual({ changed: true, machineRelevant: false });

    // Switching brain to model: changed=true, machineRelevant=true.
    let switchRes = { changed: false, machineRelevant: false };
    await setAgentBrain(
      { db: f.db },
      f.owner.id,
      f.org.id,
      f.agent.id,
      { brain: "model" },
      {
        onResult: (r) => {
          switchRes = r;
        },
      },
    );
    expect(switchRes).toEqual({ changed: true, machineRelevant: true });
  });
});

describe("standingKey stability, deploy fallback, and session start counters", () => {
  test("volatile changes (teamMemory, new teammate) preserve warm session; instruction edit starts fresh with configuration-change", async () => {
    f = await setup();
    await setupClaudeAgent(f);
    const replaced: Array<{ previousSessionId: string; newSessionId: string; reason: string }> = [];
    const { brain, seen } = scriptedBrain("claude_code", () => [
      { type: "usage", input: 500, output: 50, source: "plan", lastContextTokens: 10_000, contextWindow: 200_000 },
      { type: "done", text: "ok" },
    ]);
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async (id) => statusOf(id) },
      onSessionReplaced: (ev) => {
        replaced.push({ previousSessionId: ev.previousSessionId, newSessionId: ev.newSessionId, reason: ev.reason });
      },
    });

    const q = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev oi",
    });
    await drainOutbox(f.db, handlers);
    const sid1 = seen[0]?.session?.id ?? "";
    expect(seen[0]?.session?.startReason).toBe("new-session");
    expect(sessionStartCounts()).toEqual({ "claude_code:new-session": 1 });

    // Add a teamMemory rule and a new teammate agent: both are volatile and must NOT break the warm session!
    await f.db.insert(schema.contextItems).values({
      orgId: f.org.id,
      kind: "rule",
      scopeType: "org",
      title: "Regra do time",
      content: "Sempre responder em português.",
      channelIds: [],
      createdByKind: "person",
      createdById: f.owner.id,
    });
    await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "QA", handle: "qa", role: "QA Engineer", instructions: "Test everything." },
      { model: "claude-sonnet-5-5" },
    );

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev e agora?",
      threadId: q.id,
    });
    await drainOutbox(f.db, handlers);
    expect(seen[1]?.session).toMatchObject({ id: sid1, resume: true });
    expect(replaced).toEqual([]);
    expect(sessionStartCounts()).toEqual({ "claude_code:new-session": 1 });

    // Now edit the agent's standing instructions: MUST start a fresh session with configuration-change!
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, {
      instructions: "Updated permanent instructions for @dev.",
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev mudou?",
      threadId: q.id,
    });
    await drainOutbox(f.db, handlers);
    const sid2 = seen[2]?.session?.id ?? "";
    expect(sid2).toBeTruthy();
    expect(sid2).not.toBe(sid1);
    expect(seen[2]?.session).toMatchObject({ resume: false, startReason: "configuration-change" });
    expect(replaced).toEqual([{ previousSessionId: sid1, newSessionId: sid2, reason: "configuration-change" }]);
    expect(sessionStartCounts()).toEqual({
      "claude_code:new-session": 1,
      "claude_code:configuration-change": 1,
    });
  });

  test("deploy-safe fallback: pre-deploy run with NULL standingKey resumes when promptKey matches", async () => {
    f = await setup();
    await setupClaudeAgent(f);
    const { brain, seen } = scriptedBrain("claude_code", () => [
      { type: "usage", input: 500, output: 50, source: "plan" },
      { type: "done", text: "ok" },
    ]);
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async (id) => statusOf(id) },
    });

    const q = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev antes do deploy",
    });
    await drainOutbox(f.db, handlers);
    const sid1 = seen[0]?.session?.id;

    // Simulate a pre-deploy state: remove standingKey from the run's transcript and remove the brain_sessions row.
    const [run1] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.orgId, f.org.id));
    if (!run1) throw new Error("missing run1");
    const t1 = { ...(run1.transcript as Record<string, unknown>) };
    delete t1.standingKey;
    await f.db.update(schema.agentRuns).set({ transcript: t1 }).where(eq(schema.agentRuns.id, run1.id));
    await f.db.delete(schema.brainSessions).where(eq(schema.brainSessions.orgId, f.org.id));

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev depois do deploy",
      threadId: q.id,
    });
    await drainOutbox(f.db, handlers);
    expect(seen[1]?.session).toMatchObject({ id: sid1, resume: true });
  });

  test("switching account creates a fresh brain_sessions row with account-switch and isolated compaction counters", async () => {
    f = await setup();
    const machineId = await setupClaudeAgent(f, { brain: "codex", brainModel: null, brainEffort: null });
    const [accA] = await f.db
      .insert(schema.machineAccounts)
      .values({
        id: Bun.randomUUIDv7(),
        orgId: f.org.id,
        machineId,
        kind: "codex",
        label: "Conta A",
        status: "active",
        createdBy: f.owner.id,
      })
      .returning();
    const [accB] = await f.db
      .insert(schema.machineAccounts)
      .values({
        id: Bun.randomUUIDv7(),
        orgId: f.org.id,
        machineId,
        kind: "codex",
        label: "Conta B",
        status: "active",
        createdBy: f.owner.id,
      })
      .returning();
    if (!accA || !accB) throw new Error("missing accounts");
    await f.db.update(schema.agents).set({ brainAccountId: accA.id }).where(eq(schema.agents.id, f.agent.id));

    const { brain, seen } = scriptedBrain("codex", () => [
      { type: "usage", input: 500, output: 50, source: "plan", lastContextTokens: 170_000, contextWindow: 200_000 },
      { type: "done", text: "ok" },
    ]);
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { codex: () => brain },
      machines: {
        status: async (id) => statusOf(id, { protocol: Math.max(ACCOUNTS_PROTOCOL, MACHINE_PROTOCOL_VERSION) }),
      },
    });

    const q = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev na conta A",
    });
    await drainOutbox(f.db, handlers);
    const sidA = seen[0]?.session?.id ?? "";
    expect(sidA).toBeTruthy();

    // Poison account A's brain_sessions compaction brake.
    await f.db
      .update(schema.brainSessions)
      .set({ failedCompactions: 2, compactionStoppedReason: "failed" })
      .where(and(eq(schema.brainSessions.orgId, f.org.id), eq(schema.brainSessions.id, sidA)));

    // Switch agent to account B: must start a fresh session with account-switch and clean budget counters!
    await f.db.update(schema.agents).set({ brainAccountId: accB.id }).where(eq(schema.agents.id, f.agent.id));

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev na conta B",
      threadId: q.id,
    });
    await drainOutbox(f.db, handlers);
    const sidB = seen[1]?.session?.id ?? "";
    expect(sidB).toBeTruthy();
    expect(sidB).not.toBe(sidA);
    expect(seen[1]?.session).toMatchObject({ resume: false, startReason: "account-switch" });

    const [rowB] = await f.db
      .select()
      .from(schema.brainSessions)
      .where(and(eq(schema.brainSessions.orgId, f.org.id), eq(schema.brainSessions.id, sidB)));
    expect(rowB).toBeDefined();
    expect(rowB?.accountId).toBe(accB.id);
    expect(rowB?.failedCompactions).toBe(0);
    expect(rowB?.compactionStoppedReason).toBeNull();
  });

  test("computer/plan brain on Automático uses fixed pinned model with zero judge calls", async () => {
    let judgeCalls = 0;
    f = await setup({
      judge: (kind, id) => {
        if (kind === "auto_model") judgeCalls++;
        return kind === "auto_model" ? (id === "tier" ? "large" : "high") : undefined;
      },
    });
    await setupClaudeAgent(f, { brain: "claude_code", brainModel: AUTO_MODEL, brainEffort: AUTO_MODEL });
    const { brain, seen } = scriptedBrain("claude_code", () => [
      { type: "usage", input: 500, output: 50, source: "plan" },
      { type: "done", text: "ok" },
    ]);
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async (id) => statusOf(id) },
    });

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev analisa a arquitetura inteira e cria um plano detalhado",
    });
    await drainOutbox(f.db, handlers);
    expect(judgeCalls).toBe(0);
    expect(seen[0]?.model).toBe("opus");
    expect(seen[0]?.effort).toBe("high");
  });
});
