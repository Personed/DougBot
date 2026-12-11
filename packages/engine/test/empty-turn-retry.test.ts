import { afterEach, describe, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  ANSWER_NUDGE,
  type Brain,
  type BrainTurn,
  cancelRun,
  clearPlanLimits,
  clearProviderFailures,
  clearUnlocked,
  createJobHandlers,
  createPassToolSource,
  createRoutine,
  drainOutbox,
  enableAccountStandIns,
  enqueue,
  listMessages,
  type MachineStatus,
  openPersonAgentDm,
  postPersonMessage,
  runRoutineNow,
  setStandInOrder,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  enableAccountStandIns(false);
  clearPlanLimits();
  clearProviderFailures();
  clearUnlocked();
  await f?.close();
  f = undefined;
});

const statusOf = (id: string): MachineStatus => ({
  id,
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

describe("zero-step empty turn retry (ADR doug-0094)", () => {
  test("DM: 1st empty answer prefers backup_models without ANSWER_NUDGE", async () => {
    let call = 0;
    f = await setup({
      reply: (req) => {
        call++;
        if (call === 1) return { chunks: [] };
        expect(req.model).toBe("claude-haiku-5-5");
        expect(JSON.stringify(req.messages)).not.toContain(ANSWER_NUDGE);
        return { chunks: ["Resposta pelo backup."] };
      },
    });
    await f.db
      .update(schema.agents)
      .set({ backupModels: [{ model: "claude-haiku-5-5" }] })
      .where(eq(schema.agents.id, f.agent.id));

    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, { body: "oi, tudo certo?" });
    await drainOutbox(f.db, f.handlers);

    expect(f.provider.calls.map((c) => c.request.model)).toEqual([f.agent.model, "claude-haiku-5-5"]);
    const msgs = await listMessages(f.db, f.owner.id, f.org.id, dm.id);
    const agentReplies = msgs
      .filter((m) => m.author.type === "agent" && m.author.id === f!.agent.id)
      .map((m) => m.body);
    expect(agentReplies).toEqual(["Resposta pelo backup."]);
    const [run] = await f.db.select().from(schema.agentRuns);
    expect(run?.status).toBe("done");
    const steps = await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.runId, run!.id));
    expect(
      steps.some(
        (s) =>
          s.kind === "context" && (s.data as { emptyRetry?: { switched?: boolean } }).emptyRetry?.switched === true,
      ),
    ).toBe(true);
  });

  test("thread: 1st empty with no backup retries once on same model with original prompt", async () => {
    let call = 0;
    f = await setup({
      reply: (req) => {
        call++;
        if (call === 1) return { chunks: ["   "] };
        expect(JSON.stringify(req.messages)).not.toContain(ANSWER_NUDGE);
        return { chunks: ["Respondido na segunda tentativa."] };
      },
    });
    const root = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "tópico de teste",
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      threadId: root.id,
      body: "@dev resume a thread",
    });
    await drainOutbox(f.db, f.handlers);

    expect(f.provider.calls).toHaveLength(2);
    const [run] = await f.db.select().from(schema.agentRuns);
    expect(run?.status).toBe("done");
    const msgs = await listMessages(f.db, f.owner.id, f.org.id, f.general.id, { threadId: root.id });
    expect(msgs.filter((m) => m.author.type === "agent" && m.author.id === f!.agent.id).map((m) => m.body)).toEqual([
      "Respondido na segunda tentativa.",
    ]);
  });

  test("channel task (viaRoutine): 1st empty retries once and succeeds instead of immediate empty_reply", async () => {
    let call = 0;
    f = await setup({
      reply: () => {
        call++;
        if (call === 1) return { chunks: [] };
        return { chunks: ["Relatório diário pronto."] };
      },
    });
    const msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev poste o relatório diário no canal.",
    });
    await f.db
      .update(schema.messages)
      .set({ meta: { viaRoutine: { id: crypto.randomUUID(), name: "Daily report" } } })
      .where(eq(schema.messages.id, msg.id));
    await drainOutbox(f.db, f.handlers);

    expect(f.provider.calls).toHaveLength(2);
    const [done] = await f.db.select().from(schema.agentRuns);
    expect(done?.background).toBe(false);
    expect(done?.status).toBe("done");
    const msgs = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
    expect(
      msgs.some(
        (m) => m.author.type === "agent" && m.author.id === f!.agent.id && m.body === "Relatório diário pronto.",
      ),
    ).toBe(true);
  });

  test("2nd consecutive zero-step empty fails immediately with empty_reply (no ANSWER_NUDGE, no 3rd try)", async () => {
    f = await setup({ reply: () => ({ chunks: [] }) });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev oi",
    });
    await drainOutbox(f.db, f.handlers);

    expect(f.provider.calls).toHaveLength(2);
    const [run] = await f.db.select().from(schema.agentRuns);
    expect(run?.status).toBe("failed");
    expect(run?.error).toBe("empty_reply");
  });

  test("computer brain: 1st empty fails over cross-brain in use_order quietly in fresh session", async () => {
    f = await setup();
    enableAccountStandIns(true);
    const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      name: "Box",
      protocol: MACHINE_PROTOCOL_VERSION,
    });
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    await f.db.insert(schema.machineAccounts).values([
      {
        id: a,
        orgId: f.org.id,
        machineId,
        kind: "claude_code",
        label: "Claude 1",
        status: "active",
        shared: true,
        createdBy: f.owner.id,
      },
      {
        id: b,
        orgId: f.org.id,
        machineId,
        kind: "codex",
        label: "Codex 1",
        status: "active",
        shared: true,
        createdBy: f.owner.id,
      },
    ]);
    await setStandInOrder({ db: f.db }, f.owner.id, f.org.id, [a, b]);
    await f.db
      .update(schema.agents)
      .set({ brain: "claude_code", machineId, brainAccountId: a })
      .where(eq(schema.agents.id, f.agent.id));

    const seen: { kind: string; turn: BrainTurn }[] = [];
    const claudeBrain: Brain = {
      kind: "claude_code",
      async *run(turn) {
        seen.push({ kind: "claude_code", turn });
        yield { type: "done", text: "" };
      },
    };
    const codexBrain: Brain = {
      kind: "codex",
      async *run(turn) {
        seen.push({ kind: "codex", turn });
        yield { type: "done", text: "Codex respondeu." };
      },
    };
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => claudeBrain, codex: () => codexBrain },
      machines: { status: async () => statusOf(machineId) },
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, handlers);

    expect(seen.map((s) => s.kind)).toEqual(["claude_code", "codex"]);
    expect(seen[1]?.turn.session?.resume).toBe(false);
    expect(seen[1]?.turn.trigger).not.toContain(ANSWER_NUDGE);
    const msgs = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
    // Quiet empty failover posts no intermediate move note.
    expect(msgs.filter((m) => m.author.type === "agent" && m.author.id === f!.agent.id).map((m) => m.body)).toEqual([
      "Codex respondeu.",
    ]);
  });

  test("exemption: mayPass (routed channel message) ends quietly in 1 call", async () => {
    f = await setup({
      toolSources: [createPassToolSource()],
      reply: () => ({ chunks: [] }),
    });
    const m = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "alguém sabe?",
    });
    const [routedRun] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: m.id,
        triggerMessageId: m.id,
        trigger: "router",
        hop: 1,
      })
      .returning();
    await enqueue(f.db, {
      orgId: f.org.id,
      kind: "agent_run.execute",
      payload: { orgId: f.org.id, runId: routedRun?.id ?? "" },
    });
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls).toHaveLength(1);
  });

  test("exemption: background routine with NO_REPLY ends done in 1 call", async () => {
    f = await setup({ reply: () => ({ chunks: ["NO_REPLY"] }) });
    const routineDeps = { db: f.db, pubsub: f.pubsub };
    const routine = await createRoutine(routineDeps, f.owner.id, f.org.id, {
      agentId: f.agent.id,
      name: "Quiet check",
      target: { type: "channel", channelId: f.general.id },
      trigger: { type: "schedule", phrase: "0 9 * * *" },
      prompt: "Verifique se há alertas; se não houver, fique quieto.",
    });
    await runRoutineNow(routineDeps, f.owner.id, f.org.id, routine.id);
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls).toHaveLength(1);
    const [bgDone] = await f.db.select().from(schema.agentRuns);
    expect(bgDone?.background).toBe(true);
    expect(bgDone?.status).toBe("done");
  });

  test("exemption: compaction turn never triggers empty retry or failover", async () => {
    f = await setup({ reply: () => ({ chunks: [] }) });
    await f.db
      .update(schema.agents)
      .set({ backupModels: [{ model: "claude-haiku-5-5" }] })
      .where(eq(schema.agents.id, f.agent.id));
    const compMsg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev compactar",
    });
    await f.db
      .update(schema.messages)
      .set({ meta: { compaction: true } })
      .where(eq(schema.messages.id, compMsg.id));
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls).toHaveLength(1);
  });

  test("exemption: plan mode turn never triggers empty retry or failover", async () => {
    f = await setup({ reply: () => ({ chunks: [] }) });
    await f.db
      .update(schema.agents)
      .set({ backupModels: [{ model: "claude-haiku-5-5" }] })
      .where(eq(schema.agents.id, f.agent.id));
    const planMsg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev planejar",
    });
    await f.db
      .update(schema.messages)
      .set({ meta: { planMode: true } })
      .where(eq(schema.messages.id, planMsg.id));
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls).toHaveLength(1);
  });

  test("exemption: user stop (canceled mid-turn) never triggers empty retry", async () => {
    let cancelNow!: () => Promise<void>;
    f = await setup({
      reply: () => {
        void cancelNow();
        return { chunks: [] };
      },
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev cancela",
    });
    const [cancelTarget] = await f.db.select().from(schema.agentRuns);
    const fx = f;
    const runId = cancelTarget?.id ?? "";
    cancelNow = async () => {
      await cancelRun({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, runId);
    };
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls).toHaveLength(1);
    const [canceled] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, runId));
    expect(canceled?.status).toBe("canceled");
  });
});
