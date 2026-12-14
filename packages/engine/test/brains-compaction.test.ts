import { afterEach, describe, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION, SESSION_COMPACTION_PROTOCOL } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  type Brain,
  type BrainEvent,
  type BrainTurn,
  clearPlanLimits,
  compactionModeOf,
  createJobHandlers,
  drainOutbox,
  EMPTY_COMPACTION_STATE,
  effectiveWindow,
  type MachineStatus,
  onCompactionResult,
  onProviderRetry,
  onUsageObserved,
  planPreTurnCompaction,
  postPersonMessage,
  resetSessionStartCounts,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * Context compaction & retry notices (docs/adr/doug-0093-stable-cli-session.md §6):
 * ownership matrix, 80% pre-turn threshold, safety brakes, provider retries, handoff rotation hook,
 * and backward compatibility with pre-protocol-73 runners.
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
  protocol: SESSION_COMPACTION_PROTOCOL,
  executors: {
    claude: { version: "2.1.300", loggedIn: true },
    codex: { version: "0.170.0" },
    antigravity: { version: "1.0.0" },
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

async function setupComputerAgent(
  fx: Fixture,
  brain: "claude_code" | "codex" | "antigravity",
  extra: Partial<typeof schema.agents.$inferInsert> = {},
) {
  const deps = { db: fx.db, pubsub: fx.pubsub, publicUrl: "https://agentes.chat" };
  const paired = await pairMachine(deps, fx.owner.id, fx.org.id, { name: "MacBook", ...RUNNER, exec: true });
  await fx.db
    .update(schema.agents)
    .set({ brain, brainModel: null, machineId: paired.machineId, ...extra })
    .where(eq(schema.agents.id, fx.agent.id));
  return paired.machineId;
}

describe("compaction ownership matrix and pure budget state", () => {
  test("compactionModeOf maps every brain kind and respects protocol 73 gate", () => {
    expect(compactionModeOf("claude_code", SESSION_COMPACTION_PROTOCOL)).toBe("native");
    expect(compactionModeOf("claude_code", 60)).toBe("native");
    expect(compactionModeOf("codex", SESSION_COMPACTION_PROTOCOL)).toBe("events");
    expect(compactionModeOf("codex", SESSION_COMPACTION_PROTOCOL - 1)).toBe("unsupported");
    expect(compactionModeOf("codex", undefined)).toBe("unsupported");
    expect(compactionModeOf("antigravity", SESSION_COMPACTION_PROTOCOL)).toBe("handoff");
    expect(compactionModeOf("cursor", SESSION_COMPACTION_PROTOCOL)).toBe("unsupported");
    expect(compactionModeOf("opencode", SESSION_COMPACTION_PROTOCOL)).toBe("unsupported");
    expect(compactionModeOf("grok", SESSION_COMPACTION_PROTOCOL)).toBe("unsupported");
    expect(compactionModeOf("model", SESSION_COMPACTION_PROTOCOL)).toBe("unsupported");
  });

  test("effectiveWindow never invents a cap when both provider and user cap are unknown", () => {
    expect(effectiveWindow(null, null)).toBeNull();
    expect(effectiveWindow(0, null)).toBeNull();
    expect(effectiveWindow(258_400, null)).toBe(258_400);
    expect(effectiveWindow(258_400, 200_000)).toBe(200_000);
    expect(effectiveWindow(128_000, 200_000)).toBe(128_000);
    expect(effectiveWindow(null, 400_000)).toBe(400_000);
  });

  test("pre-turn 80% threshold uses ceil(chars/4) + lastUsedTokens and ignores unknown windows", () => {
    // Unknown window never triggers.
    expect(
      planPreTurnCompaction({ ...EMPTY_COMPACTION_STATE, lastUsedTokens: 190_000 }, "events", "x".repeat(4000), null)
        .action,
    ).toBe("none");
    // Native and unsupported modes never trigger engine pre-turn compaction.
    expect(
      planPreTurnCompaction(
        { ...EMPTY_COMPACTION_STATE, lastUsedTokens: 170_000, contextWindow: 200_000 },
        "native",
        "oi",
        null,
      ).action,
    ).toBe("none");
    expect(
      planPreTurnCompaction(
        { ...EMPTY_COMPACTION_STATE, lastUsedTokens: 170_000, contextWindow: 200_000 },
        "unsupported",
        "oi",
        null,
      ).action,
    ).toBe("none");
    // Below 80%: 159_000 + ceil(400/4)=100 = 159_100 < 160_000 → none.
    expect(
      planPreTurnCompaction(
        { ...EMPTY_COMPACTION_STATE, lastUsedTokens: 159_000, contextWindow: 200_000 },
        "events",
        "a".repeat(400),
        null,
      ),
    ).toEqual({ action: "none", estimatedTokens: 159_100, window: 200_000 });
    // At 80% (159_000 + ceil(4000/4)=1000 = 160_000 >= 160_000) → compact_first for events, rotate_handoff for handoff.
    expect(
      planPreTurnCompaction(
        { ...EMPTY_COMPACTION_STATE, lastUsedTokens: 159_000, contextWindow: 200_000 },
        "events",
        "a".repeat(4000),
        null,
      ),
    ).toEqual({ action: "compact_first", estimatedTokens: 160_000, window: 200_000 });
    expect(
      planPreTurnCompaction(
        { ...EMPTY_COMPACTION_STATE, lastUsedTokens: 159_000, contextWindow: 200_000 },
        "handoff",
        "a".repeat(4000),
        null,
      ),
    ).toEqual({ action: "rotate_handoff", estimatedTokens: 160_000, window: 200_000 });
  });

  test("minimum growth guard prevents redundant compaction after a recent compaction", () => {
    // Window 200_000 → min growth = max(1024, floor(200_000 * 0.05)) = 10_000.
    const state = {
      ...EMPTY_COMPACTION_STATE,
      lastUsedTokens: 165_000,
      contextWindow: 200_000,
      lastCompactedTokens: 160_000,
    };
    // Growth = 5_000 < 10_000 → suppressed.
    expect(planPreTurnCompaction(state, "events", "oi", null).action).toBe("none");
    // Growth = 10_000 >= 10_000 → allowed.
    expect(planPreTurnCompaction({ ...state, lastUsedTokens: 170_000 }, "events", "oi", null).action).toBe(
      "compact_first",
    );
  });

  test("missing usage never resets lastUsedTokens to zero", () => {
    const start = { ...EMPTY_COMPACTION_STATE, lastUsedTokens: 140_000, contextWindow: 200_000 };
    const { next } = onUsageObserved(start, { lastContextTokens: undefined, contextWindow: undefined }, null, false);
    expect(next.lastUsedTokens).toBe(140_000);
    expect(next.contextWindow).toBe(200_000);
  });

  test("brake 1: two post-compaction usages >= 70% emit context_compaction_ineffective and stop until < 70%", () => {
    const s = { ...EMPTY_COMPACTION_STATE, lastUsedTokens: 170_000, contextWindow: 200_000 };
    // 1st compaction completed + post-compaction usage still 75% (150k/200k).
    const c1 = onCompactionResult(s, { status: "completed", trigger: "requested" }, null);
    expect(c1.awaitingPostCompactionUsage).toBe(true);
    const u1 = onUsageObserved(c1.next, { lastContextTokens: 150_000, contextWindow: 200_000 }, null, true);
    expect(u1.notice).toBeUndefined();
    expect(u1.next.ineffectiveCompactions).toBe(1);
    expect(u1.next.compactionStoppedReason).toBeNull();
    // 2nd compaction completed + post-compaction usage still 72% (144k/200k) → brake fires.
    const c2 = onCompactionResult(u1.next, { status: "completed", trigger: "requested" }, null);
    const u2 = onUsageObserved(c2.next, { lastContextTokens: 144_000, contextWindow: 200_000 }, null, true);
    expect(u2.notice).toEqual({ kind: "context_compaction_ineffective", percent: 72 });
    expect(u2.next.ineffectiveCompactions).toBe(2);
    expect(u2.next.compactionStoppedReason).toBe("ineffective");
    // While stopped, planPreTurnCompaction returns none even above 80%.
    expect(planPreTurnCompaction({ ...u2.next, lastUsedTokens: 185_000 }, "events", "oi", null).action).toBe("none");
    // Dropping below 70% (130k/200k = 65%) resets the brake.
    const u3 = onUsageObserved(u2.next, { lastContextTokens: 130_000, contextWindow: 200_000 }, null, false);
    expect(u3.next.ineffectiveCompactions).toBe(0);
    expect(u3.next.compactionStoppedReason).toBeNull();
  });

  test("brake 2: two failed/timed_out compactions emit context_compaction_stopped; unsupported never increments", () => {
    const s = { ...EMPTY_COMPACTION_STATE, lastUsedTokens: 170_000, contextWindow: 200_000 };
    // unsupported (`codex exec`) never counts as a failure.
    const unsup = onCompactionResult(s, { status: "unsupported", trigger: "requested" }, null);
    expect(unsup.next.failedCompactions).toBe(0);
    expect(unsup.next.compactionStoppedReason).toBeNull();
    expect(unsup.notice).toBeUndefined();
    // 1st failure: count = 1, no notice yet.
    const f1 = onCompactionResult(unsup.next, { status: "failed", trigger: "requested" }, null);
    expect(f1.next.failedCompactions).toBe(1);
    expect(f1.next.compactionStoppedReason).toBeNull();
    expect(f1.notice).toBeUndefined();
    // 2nd failure (timed_out): count = 2, brake fires.
    const f2 = onCompactionResult(f1.next, { status: "timed_out", trigger: "requested" }, null);
    expect(f2.next.failedCompactions).toBe(2);
    expect(f2.next.compactionStoppedReason).toBe("failed");
    expect(f2.notice).toEqual({ kind: "context_compaction_stopped" });
    // While stopped, planPreTurnCompaction returns none.
    expect(planPreTurnCompaction(f2.next, "events", "oi", null).action).toBe("none");
    // Dropping below 80% resets failure brake.
    const drop = onUsageObserved(f2.next, { lastContextTokens: 150_000, contextWindow: 200_000 }, null, false);
    expect(drop.next.failedCompactions).toBe(0);
    expect(drop.next.compactionStoppedReason).toBeNull();
  });

  test("provider retry notifies on 3rd attempt once per turn and sets compactionPending when >= 50%", () => {
    const low = { ...EMPTY_COMPACTION_STATE, lastUsedTokens: 60_000, contextWindow: 200_000 };
    expect(onProviderRetry(low, 2, "events", null, false).notify).toBe(false);
    const rLow = onProviderRetry(low, 3, "events", null, false);
    expect(rLow.notify).toBe(true);
    expect(rLow.largeContext).toBe(false);
    expect(rLow.next.compactionPending).toBe(false);
    // Deduplicated within the same turn.
    expect(onProviderRetry(rLow.next, 4, "events", null, true).notify).toBe(false);

    // High context (>= 50%) sets compactionPending for events/handoff, not for native.
    const high = { ...EMPTY_COMPACTION_STATE, lastUsedTokens: 110_000, contextWindow: 200_000 };
    const rHigh = onProviderRetry(high, 3, "events", null, false);
    expect(rHigh.notify).toBe(true);
    expect(rHigh.largeContext).toBe(true);
    expect(rHigh.next.compactionPending).toBe(true);
    expect(planPreTurnCompaction(rHigh.next, "events", "oi", null).action).toBe("compact_first");
    const rNative = onProviderRetry(high, 3, "native", null, false);
    expect(rNative.notify).toBe(true);
    expect(rNative.largeContext).toBe(false);
    expect(rNative.next.compactionPending).toBe(false);
  });
});

describe("executor integration with PGlite", () => {
  test("Codex protocol 73 compacts at 80%, fires quiet context_compaction_stopped notice after 2 failures without waking a new run", async () => {
    f = await setup();
    await setupComputerAgent(f, "codex");
    const { brain, seen } = scriptedBrain("codex", (turn, n) => {
      if (n === 0) {
        return [
          {
            type: "usage",
            input: 1000,
            output: 100,
            source: "plan",
            lastContextTokens: 170_000,
            contextWindow: 200_000,
          },
          { type: "done", text: "turno 1" },
        ];
      }
      // Turns 2 and 3 receive compactFirst and report failed compaction (growing by >= 5% so min-growth allows turn 3).
      if (turn.compactFirst) {
        return [
          { type: "compaction", status: "failed", trigger: "requested", reason: "compact boom" },
          {
            type: "usage",
            input: 1000,
            output: 100,
            source: "plan",
            lastContextTokens: n === 1 ? 182_000 : 194_000,
            contextWindow: 200_000,
          },
          { type: "done", text: `turno ${n + 1}` },
        ];
      }
      return [
        { type: "usage", input: 1000, output: 100, source: "plan", lastContextTokens: 194_000, contextWindow: 200_000 },
        { type: "done", text: `turno ${n + 1}` },
      ];
    });
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { codex: () => brain },
      machines: { status: async (id) => statusOf(id) },
    });

    const q = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev primeiro",
    });
    await drainOutbox(f.db, handlers);
    expect(seen[0]?.compactFirst).toBeUndefined();

    // Turn 2: 170k/200k >= 80% → sends compactFirst, fails once (no brake yet).
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev segundo",
      threadId: q.id,
    });
    await drainOutbox(f.db, handlers);
    expect(seen[1]?.compactFirst).toBe(true);
    expect(seen[1]?.session?.resume).toBe(true);

    // Turn 3: grew by 12k >= 10k min growth, 2nd failure → brake fires quiet notice, no extra run woken.
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev terceiro",
      threadId: q.id,
    });
    await drainOutbox(f.db, handlers);
    expect(seen[2]?.compactFirst).toBe(true);
    const msgs = await f.db.select().from(schema.messages).where(eq(schema.messages.orgId, f.org.id));
    const notices = msgs.filter(
      (m) => (m.meta?.notice as { kind?: string } | undefined)?.kind === "context_compaction_stopped",
    );
    expect(notices.length).toBe(1);
    const runsAfter3 = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.orgId, f.org.id));
    expect(runsAfter3.length).toBe(3);

    // Turn 4: brake is active → compactFirst is NOT sent.
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev quarto",
      threadId: q.id,
    });
    await drainOutbox(f.db, handlers);
    expect(seen[3]?.compactFirst).toBeUndefined();
    expect(seen[3]?.session?.id).toBe(seen[0]?.session?.id);
  });

  test("Codex protocol 73 sets compactionPending on 3rd provider retry >= 50% and emits quiet provider_retrying notice", async () => {
    f = await setup();
    await setupComputerAgent(f, "codex");
    const { brain, seen } = scriptedBrain("codex", (_turn, n) => {
      if (n === 0) {
        return [
          {
            type: "usage",
            input: 500,
            output: 100,
            source: "plan",
            lastContextTokens: 120_000,
            contextWindow: 200_000,
          },
          { type: "done", text: "ok 1" },
        ];
      }
      if (n === 1) {
        return [
          { type: "provider_retry", attempt: 1, error: "503" },
          { type: "provider_retry", attempt: 2, error: "503" },
          { type: "provider_retry", attempt: 3, error: "503" },
          { type: "provider_retry", attempt: 4, error: "503" },
          {
            type: "usage",
            input: 500,
            output: 100,
            source: "plan",
            lastContextTokens: 125_000,
            contextWindow: 200_000,
          },
          { type: "done", text: "ok 2" },
        ];
      }
      return [
        { type: "compaction", status: "completed", trigger: "requested" },
        { type: "usage", input: 500, output: 100, source: "plan", lastContextTokens: 40_000, contextWindow: 200_000 },
        { type: "done", text: "ok 3" },
      ];
    });
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { codex: () => brain },
      machines: { status: async (id) => statusOf(id) },
    });

    const q = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev primeiro",
    });
    await drainOutbox(f.db, handlers);

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev segundo",
      threadId: q.id,
    });
    await drainOutbox(f.db, handlers);
    const msgs = await f.db.select().from(schema.messages).where(eq(schema.messages.orgId, f.org.id));
    const retryNotices = msgs.filter(
      (m) => (m.meta?.notice as { kind?: string } | undefined)?.kind === "provider_retrying",
    );
    expect(retryNotices.length).toBe(1);
    expect((retryNotices[0]?.meta?.notice as { refs?: Record<string, string> })?.refs?.largeContext).toBe("1");

    // Turn 3: still below 80% (125k/200k = 62.5%), but compactionPending forces compactFirst!
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev terceiro",
      threadId: q.id,
    });
    await drainOutbox(f.db, handlers);
    expect(seen[2]?.compactFirst).toBe(true);
    // And notice never woke an extra run.
    const runs = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.orgId, f.org.id));
    expect(runs.length).toBe(3);
  });

  test("Codex on older protocol 72 runner never sends compactFirst", async () => {
    f = await setup();
    await setupComputerAgent(f, "codex");
    const { brain, seen } = scriptedBrain("codex", () => [
      { type: "usage", input: 500, output: 100, source: "plan", lastContextTokens: 180_000, contextWindow: 200_000 },
      { type: "done", text: "ok" },
    ]);
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { codex: () => brain },
      machines: { status: async (id) => statusOf(id, { protocol: SESSION_COMPACTION_PROTOCOL - 1 }) },
    });
    const q = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev um",
    });
    await drainOutbox(f.db, handlers);
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev dois",
      threadId: q.id,
    });
    await drainOutbox(f.db, handlers);
    expect(seen[1]?.compactFirst).toBeUndefined();
  });

  test("Antigravity (handoff mode) rotates session at 80%, invokes onSessionReplaced and rebinds agent_cli_sessions", async () => {
    f = await setup();
    await setupComputerAgent(f, "antigravity", { cliSession: true });
    const replaced: Array<{ previousSessionId: string; newSessionId: string; reason: string }> = [];
    const { brain, seen } = scriptedBrain("antigravity", (_turn, n) => [
      {
        type: "usage",
        input: 500,
        output: 100,
        source: "plan",
        lastContextTokens: n === 0 ? 170_000 : 20_000,
        contextWindow: 200_000,
      },
      { type: "done", text: `ok ${n + 1}` },
    ]);
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { antigravity: () => brain },
      machines: { status: async (id) => statusOf(id) },
      onSessionReplaced: (ev) => {
        replaced.push({ previousSessionId: ev.previousSessionId, newSessionId: ev.newSessionId, reason: ev.reason });
      },
    });

    const q = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev primeiro",
    });
    await drainOutbox(f.db, handlers);
    const firstId = seen[0]?.session?.id ?? "";
    expect(firstId).toBeTruthy();

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev segundo",
      threadId: q.id,
    });
    await drainOutbox(f.db, handlers);
    const secondId = seen[1]?.session?.id ?? "";
    expect(secondId).toBeTruthy();
    expect(secondId).not.toBe(firstId);
    expect(seen[1]?.session?.resume).toBe(false);
    expect(seen[1]?.session?.startReason).toBe("retired-session");
    expect(replaced).toEqual([{ previousSessionId: firstId, newSessionId: secondId, reason: "retired-session" }]);

    // Verify agent_cli_sessions binding was updated to the rotated session so turn 3 resumes it!
    const bindings = await f.db
      .select()
      .from(schema.agentCliSessions)
      .where(eq(schema.agentCliSessions.agentId, f.agent.id));
    expect(bindings.some((b) => b.sessionId === secondId)).toBe(true);
  });

  test("autoCompact=false suppresses automatic threshold compaction while manual compactionPending + instructions run and clear", async () => {
    f = await setup();
    await setupComputerAgent(f, "codex");
    await f.db.update(schema.agents).set({ autoCompact: false }).where(eq(schema.agents.id, f.agent.id));

    const { brain, seen } = scriptedBrain("codex", (_turn, n) => {
      if (n === 2) {
        return [
          { type: "compaction", status: "completed", trigger: "requested" },
          { type: "usage", input: 500, output: 100, source: "plan", lastContextTokens: 30_000, contextWindow: 200_000 },
          { type: "done", text: "ok 3" },
        ];
      }
      return [
        { type: "usage", input: 500, output: 100, source: "plan", lastContextTokens: 180_000, contextWindow: 200_000 },
        { type: "done", text: `ok ${n + 1}` },
      ];
    });
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { codex: () => brain },
      machines: { status: async (id) => statusOf(id) },
    });

    const q = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev primeiro",
    });
    await drainOutbox(f.db, handlers);

    // 90% usage on Turn 1, but autoCompact is off → Turn 2 must NOT auto-compact.
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev segundo",
      threadId: q.id,
    });
    await drainOutbox(f.db, handlers);
    expect(seen[1]?.compactFirst).toBeUndefined();
    expect(seen[1]?.autoCompact).toBe(false);

    // Manual /compact overrides both autoCompact=false and active brakes, and forwards instructions.
    const [bs] = await f.db.select().from(schema.brainSessions).where(eq(schema.brainSessions.agentId, f.agent.id));
    if (!bs) throw new Error("expected brain session");
    await f.db
      .update(schema.brainSessions)
      .set({
        compactionPending: true,
        compactionInstructions: "keep migration order",
        compactionStoppedReason: "failed",
      })
      .where(eq(schema.brainSessions.id, bs.id));

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev terceiro",
      threadId: q.id,
    });
    await drainOutbox(f.db, handlers);
    expect(seen[2]?.compactFirst).toBe(true);
    expect(seen[2]?.compactInstructions).toBe("keep migration order");
    expect(seen[2]?.autoCompact).toBe(false);

    const [cleared] = await f.db.select().from(schema.brainSessions).where(eq(schema.brainSessions.id, bs.id));
    expect(cleared?.compactionPending).toBe(false);
    expect(cleared?.compactionInstructions).toBeNull();
  });

  test("native Claude Code session still honors manual compactionPending + instructions when autoCompact=false", async () => {
    f = await setup();
    await setupComputerAgent(f, "claude_code");
    await f.db.update(schema.agents).set({ autoCompact: false }).where(eq(schema.agents.id, f.agent.id));

    const { brain, seen } = scriptedBrain("claude_code", (_turn, n) =>
      n === 1
        ? [
            { type: "compaction", status: "completed", trigger: "requested" },
            {
              type: "usage",
              input: 400,
              output: 80,
              source: "plan",
              lastContextTokens: 25_000,
              contextWindow: 200_000,
            },
            { type: "done", text: "compacted" },
          ]
        : [
            {
              type: "usage",
              input: 400,
              output: 80,
              source: "plan",
              lastContextTokens: 40_000,
              contextWindow: 200_000,
            },
            { type: "done", text: "ok" },
          ],
    );
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => brain },
      machines: { status: async (id) => statusOf(id) },
    });

    const q = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev iniciar",
    });
    await drainOutbox(f.db, handlers);

    const [bs] = await f.db.select().from(schema.brainSessions).where(eq(schema.brainSessions.agentId, f.agent.id));
    if (!bs) throw new Error("expected brain session");
    await f.db
      .update(schema.brainSessions)
      .set({ compactionPending: true, compactionInstructions: "focus on failing tests" })
      .where(eq(schema.brainSessions.id, bs.id));

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev continuar",
      threadId: q.id,
    });
    await drainOutbox(f.db, handlers);

    expect(seen[1]?.compactFirst).toBe(true);
    expect(seen[1]?.compactInstructions).toBe("focus on failing tests");
    expect(seen[1]?.autoCompact).toBe(false);

    const [cleared] = await f.db.select().from(schema.brainSessions).where(eq(schema.brainSessions.id, bs.id));
    expect(cleared?.compactionPending).toBe(false);
    expect(cleared?.compactionInstructions).toBeNull();
  });
});
