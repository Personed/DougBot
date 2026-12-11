import { afterEach, describe, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  addChannelMember,
  clearRoutineBrain,
  createAgent,
  createDashboard,
  createScheduleToolSource,
  createWidget,
  drainOutbox,
  ensureRightHand,
  ForbiddenError,
  getRoutineBrain,
  getRoutineView,
  insertMessage,
  type MachineStatus,
  resolveBrain,
  routineBrainOf,
  runRoutineNow,
  setAgentBrain,
  setAgentComputerTarget,
  setAgentEditors,
  setRonda,
  setRoutineBrain,
  syncWidgetRoutine,
  type ToolContext,
  type ToolDefinition,
  undoAgentAction,
  updateRoutine,
  updateWidget,
  withRondaModel,
  withRoutineBrain,
} from "../src";
import { agentAiState } from "../src/ai-status";
import { widgetAi } from "../src/dashboards/refresh-fire";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";
import { agentRunRow, briefs, channelRoutine, fire, routineDeps } from "./routine-fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  const current = f;
  f = undefined;
  await current?.close();
});

const ACC_OWNER = "0193eeee-0000-4000-8000-000000000101";
const ACC_OTHER = "0193eeee-0000-4000-8000-000000000102";

async function seedComputerWithAccounts(fx: Fixture, actorId = fx.owner.id) {
  const paired = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, actorId, fx.org.id, { name: "Mac" });
  const now = new Date();
  await fx.db
    .update(schema.machines)
    .set({
      online: true,
      lastSeenAt: now,
      protocol: MACHINE_PROTOCOL_VERSION,
      os: "darwin",
      execAllowed: true,
      executors: {
        claude: { version: "2.1.318", loggedIn: true },
        codex: { version: "0.101.0" },
        detectedAt: now.toISOString(),
      },
    })
    .where(eq(schema.machines.id, paired.machineId));
  await fx.db.insert(schema.machineAccounts).values([
    {
      id: ACC_OWNER,
      orgId: fx.org.id,
      machineId: paired.machineId,
      kind: "claude_code",
      label: "Claude Owner",
      status: "active",
      serves: "everyone",
      shared: true,
      createdBy: fx.owner.id,
    },
    {
      id: ACC_OTHER,
      orgId: fx.org.id,
      machineId: paired.machineId,
      kind: "codex",
      label: "ChatGPT Team",
      status: "active",
      serves: "everyone",
      shared: true,
      createdBy: fx.owner.id,
    },
  ]);
  return paired.machineId;
}

describe("routine brain (doug-0085)", () => {
  test("API model override runs on the routine's model, records routine_runs.brain and usage_records.model, and leaves agent.model untouched", async () => {
    const seenModels: string[] = [];
    f = await setup({
      reply: (req) => {
        seenModels.push(req.model);
        return { chunks: ["Nada novo."] };
      },
    });
    const fx = f;
    const routine = await channelRoutine(fx);
    expect(routine.brain).toMatchObject({ kind: "model", own: false, model: null });

    const brainDeps = { db: fx.db, pubsub: fx.pubsub, gateway: fx.gateway };
    const updated = await setRoutineBrain(brainDeps, fx.owner.id, fx.org.id, routine.id, {
      model: "claude-haiku-5-5",
      brain: { brain: "model", effort: "low" },
    });
    expect(updated.own).toBe(true);
    expect(updated.brain).toBe("model");
    expect(updated.apiModel).toBe("claude-haiku-5-5");
    expect(updated.effort).toBe("low");

    const view = await getRoutineView(fx.db, fx.owner.id, fx.org.id, routine.id);
    expect(view.brain).toMatchObject({
      kind: "model",
      own: true,
      model: "claude-haiku-5-5",
      effort: "low",
    });

    await runRoutineNow(routineDeps(fx), fx.owner.id, fx.org.id, routine.id);
    await drainOutbox(fx.db, fx.handlers);

    expect(seenModels).toContain("claude-haiku-5-5");
    const [agentAfter] = await fx.db.select().from(schema.agents).where(eq(schema.agents.id, fx.agent.id));
    expect(agentAfter?.model).toBe(fx.agent.model);

    const [rr] = await fx.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.routineId, routine.id));
    expect(rr?.brain).toBe("model");

    const usage = await fx.db
      .select()
      .from(schema.usageRecords)
      .where(and(eq(schema.usageRecords.orgId, fx.org.id), eq(schema.usageRecords.runId, rr?.agentRunId ?? "")));
    expect(usage.length).toBeGreaterThan(0);
    expect(usage.every((u) => u.model === "claude-haiku-5-5")).toBe(true);

    // Clearing restores the agent's own AI and audits `routine.brain_changed`.
    const cleared = await clearRoutineBrain(brainDeps, fx.owner.id, fx.org.id, routine.id);
    expect(cleared.own).toBe(false);
    expect(cleared.apiModel).toBe(fx.agent.model);

    const audits = await fx.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, fx.org.id), eq(schema.auditLog.action, "routine.brain_changed")));
    expect(audits).toHaveLength(2);
  });

  test("withRoutineBrain resolves across all 3 points (executor, select, ai-status) and keeps backward compatibility with RoutineBrief.model and Right Hand opening", async () => {
    f = await setup({ reply: () => ({ chunks: ["ok"] }) });
    const fx = f;
    const machineId = await seedComputerWithAccounts(fx);
    await setAgentComputerTarget({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.agent.id, machineId);
    await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, fx.agent.id, {
      brain: "claude_code",
      account: ACC_OWNER,
      model: "claude-sonnet-5-5",
    });

    // Routine set to API model while agent is on `claude_code`:
    const routine = await channelRoutine(fx, { brain: { model: "claude-haiku-5-5" } });
    const rr = await fire(fx, routine.id, new Date());
    expect(rr.brain).toBe("model");
    const run = await agentRunRow(fx, rr.agentRunId);
    const [storedAgent] = await fx.db.select().from(schema.agents).where(eq(schema.agents.id, fx.agent.id));
    if (!storedAgent) throw new Error("missing agent");

    const resolvedAgent = await withRoutineBrain(fx.db, storedAgent, run);
    expect(resolvedAgent.brain).toBe("model");
    expect(resolvedAgent.model).toBe("claude-haiku-5-5");
    expect(await withRondaModel(fx.db, storedAgent, run)).toMatchObject({
      brain: "model",
      model: "claude-haiku-5-5",
    });

    const offlineMachines = {
      status: async (id: string): Promise<MachineStatus> => ({
        id,
        orgId: fx.org.id,
        name: "Mac",
        online: false,
        execAllowed: true,
        os: "darwin",
        protocol: MACHINE_PROTOCOL_VERSION,
        executors: { detectedAt: new Date().toISOString() },
      }),
    };
    const plan = await resolveBrain({ db: fx.db, machines: offlineMachines }, storedAgent, run, run.channelId);
    expect(plan.kind).toBe("model");
    const ai = await agentAiState({ db: fx.db, gateway: fx.gateway, machines: offlineMachines }, storedAgent, run);
    expect(ai.state).toBe("ready");

    // Legacy ronda `target.model` compatibility + Right Hand `opening` exception:
    await ensureRightHand(fx.db, fx.org.id);
    const [doug] = await fx.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, "right_hand")));
    if (!doug) throw new Error("no right hand");
    await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, doug.id, {
      brain: "claude_code",
      account: ACC_OWNER,
    });
    const rondaView = await setRonda(
      { db: fx.db, pubsub: fx.pubsub },
      fx.owner.id,
      fx.org.id,
      doug.id,
      "hourly",
      "America/Sao_Paulo",
      "claude-haiku-5-5",
    );
    expect(rondaView.routineId).toBeTruthy();
    // Opening slot (first of the day on Right Hand): omits `model`/`brain` and records `claude_code`!
    const openingRun = await fire(fx, rondaView.routineId as string, new Date("2026-11-29T12:00:00Z"), "schedule");
    expect(openingRun.brain).toBe("claude_code");
    const allBriefs = await briefs(fx);
    const openingBrief = allBriefs.find(
      (m) => (m.meta.routineBrief as { routineRunId?: string })?.routineRunId === openingRun.id,
    );
    expect((openingBrief?.meta.routineBrief as { model?: string; brain?: unknown })?.model).toBeUndefined();
    expect((openingBrief?.meta.routineBrief as { model?: string; brain?: unknown })?.brain).toBeUndefined();
  });

  test("syncWidgetRoutine preserves routines.brain, and widgetAi stays ready on an API model when the agent's computer is offline", async () => {
    f = await setup({ reply: () => ({ chunks: ["ok"] }) });
    const fx = f;
    const machineId = await seedComputerWithAccounts(fx);
    await ensureRightHand(fx.db, fx.org.id);
    const [doug] = await fx.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, "right_hand")));
    if (!doug) throw new Error("no right hand");
    // Put Right Hand on a personal/owner-only Claude plan on an offline computer, and remove any fallback org key for a moment:
    await fx.db.update(schema.machineAccounts).set({ serves: "owner" }).where(eq(schema.machineAccounts.id, ACC_OWNER));
    await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, doug.id, {
      brain: "claude_code",
      account: ACC_OWNER,
    });

    const offlineMachines = {
      status: async (id: string): Promise<MachineStatus> => ({
        id: id || machineId,
        orgId: fx.org.id,
        name: "Mac",
        online: false,
        lastSeenAt: new Date(Date.now() - 3_600_000).toISOString(),
        execAllowed: true,
        os: "darwin",
        protocol: MACHINE_PROTOCOL_VERSION,
        executors: { detectedAt: new Date().toISOString() },
      }),
    };
    const dashDeps = { db: fx.db, pubsub: fx.pubsub, context: fx.context };
    const board = await createDashboard(dashDeps, fx.owner.id, fx.org.id, {
      title: "Operação",
      audience: "workspace",
      editPolicy: "owner",
    });
    const widget = await createWidget(dashDeps, fx.owner.id, fx.org.id, board.id, {
      title: "Vendas",
      prompt: "Mostre as vendas de hoje.",
      agentId: doug.id,
      format: "auto",
      schedule: "hour",
    });
    const routineId = (await syncWidgetRoutine(dashDeps, fx.org.id, widget.id, { ensure: true })) ?? "";
    expect(routineId).toBeTruthy();

    // Set routine brain to API model (`claude-haiku-5-5`):
    await setRoutineBrain({ db: fx.db, pubsub: fx.pubsub, gateway: fx.gateway }, fx.owner.id, fx.org.id, routineId, {
      model: "claude-haiku-5-5",
    });

    // Editing the widget triggers `syncWidgetRoutine`, which rewrites `routines.target`; `routines.brain` MUST stay intact!
    await updateWidget(dashDeps, fx.owner.id, fx.org.id, widget.id, {
      title: "Vendas atualizadas",
      prompt: "Mostre as vendas da semana.",
    });
    await syncWidgetRoutine(dashDeps, fx.org.id, widget.id, { ensure: true });
    const [routineAfterSync] = await fx.db.select().from(schema.routines).where(eq(schema.routines.id, routineId));
    expect(routineBrainOf(routineAfterSync?.brain)).toEqual({
      brain: "model",
      model: "claude-haiku-5-5",
      account: null,
      effort: null,
    });

    // And `widgetAi` checks availability against the routine's API model, NOT blocking on the offline computer:
    const [boardRow] = await fx.db.select().from(schema.dashboards).where(eq(schema.dashboards.id, board.id));
    const [widgetRow] = await fx.db
      .select()
      .from(schema.dashboardWidgets)
      .where(eq(schema.dashboardWidgets.id, widget.id));
    if (!boardRow || !widgetRow) throw new Error("missing board/widget");
    const status = await widgetAi(
      { ...dashDeps, ai: { gateway: fx.gateway, machines: offlineMachines } },
      widgetRow,
      boardRow,
    );
    expect(status?.noAi).toBeNull();
    expect(status?.agent.brain).toBe("model");
    expect(status?.agent.model).toBe("claude-haiku-5-5");
  });

  test("permissions: ownsOrManagesAgent can pick any plan/account, while managesRoutinesOf can only pick org API models or model/effort on the agent's own plan/account", async () => {
    f = await setup();
    const fx = f;
    const machineId = await seedComputerWithAccounts(fx);
    await setAgentComputerTarget({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.agent.id, machineId);
    await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, fx.agent.id, {
      brain: "claude_code",
      account: ACC_OWNER,
      onlyOwner: false,
    });

    // Bia is added to agent's `editorUserIds` (which gives `managesRoutinesOf`, NOT `ownsOrManagesAgent`!):
    const bia = await addMember(fx.db, fx.org.id, "member", "bia");
    const caio = await addMember(fx.db, fx.org.id, "member", "caio");
    await addChannelMember(fx.db, fx.owner.id, fx.org.id, fx.general.id, { userId: bia.id });
    await setAgentEditors(fx.db, fx.owner.id, fx.org.id, fx.agent.id, { userIds: [bia.id], roleIds: [] });

    const routine = await channelRoutine(fx, {}, bia.id);
    const brainDeps = { db: fx.db, pubsub: fx.pubsub };

    // Caio (unrelated member) cannot view or edit the routine's brain:
    await expect(getRoutineBrain(brainDeps, caio.id, fx.org.id, routine.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      setRoutineBrain(brainDeps, caio.id, fx.org.id, routine.id, { model: "claude-haiku-5-5" }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    // Bia (`!fullAccess`) sees only the agent's current account (`ACC_OWNER`) and `model` + `claude_code`:
    const biaView = await getRoutineBrain(brainDeps, bia.id, fx.org.id, routine.id);
    expect(biaView.fullAccess).toBe(false);
    expect(biaView.accounts.map((a) => a.id)).toEqual([ACC_OWNER]);
    expect(biaView.options.find((o) => o.kind === "codex")?.available).toBe(false);

    // Bia CAN pick an API model whose provider key exists in the org (`anthropic` is seeded by `setup()`):
    const biaApi = await setRoutineBrain(brainDeps, bia.id, fx.org.id, routine.id, { model: "claude-haiku-5-5" });
    expect(biaApi.own).toBe(true);
    expect(biaApi.brain).toBe("model");
    expect(biaApi.apiModel).toBe("claude-haiku-5-5");

    // Bia CANNOT pick an OpenAI model when no OpenAI/OpenRouter key exists in the org:
    await expect(
      setRoutineBrain(brainDeps, bia.id, fx.org.id, routine.id, { model: "gpt-6.1-sol" }),
    ).rejects.toMatchObject({ code: "brain.model_unavailable" });

    // Bia CAN adjust `model` and `effort` within the agent's existing `claude_code` + `ACC_OWNER`:
    const biaSamePlan = await setRoutineBrain(brainDeps, bia.id, fx.org.id, routine.id, {
      brain: { brain: "claude_code", account: ACC_OWNER, model: "claude-haiku-5-5", effort: "low" },
    });
    expect(biaSamePlan).toMatchObject({
      own: true,
      brain: "claude_code",
      account: ACC_OWNER,
      model: "claude-haiku-5-5",
      effort: "low",
    });

    // Bia CANNOT switch to another plan (`codex`) or another account (`ACC_OTHER` or `null`):
    await expect(
      setRoutineBrain(brainDeps, bia.id, fx.org.id, routine.id, {
        brain: { brain: "codex", account: ACC_OTHER },
      }),
    ).rejects.toMatchObject({ code: "brain.not_allowed" });
    await expect(
      setRoutineBrain(brainDeps, bia.id, fx.org.id, routine.id, {
        brain: { brain: "claude_code", account: null },
      }),
    ).rejects.toMatchObject({ code: "brain.not_allowed" });

    // Owner (`ownsOrManagesAgent`) CAN switch freely to `codex` + `ACC_OTHER`:
    const ownerSwitch = await setRoutineBrain(brainDeps, fx.owner.id, fx.org.id, routine.id, {
      brain: { brain: "codex", account: ACC_OTHER, effort: "high" },
    });
    expect(ownerSwitch).toMatchObject({
      fullAccess: true,
      own: true,
      brain: "codex",
      account: ACC_OTHER,
      effort: "high",
    });
  });

  test("changing agentId in updateRoutine clears computer-plan brains and revalidates API model overrides", async () => {
    f = await setup();
    const fx = f;
    const machineId = await seedComputerWithAccounts(fx);
    await setAgentComputerTarget({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.agent.id, machineId);
    await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, fx.agent.id, {
      brain: "claude_code",
      account: ACC_OWNER,
      onlyOwner: false,
    });

    const agentB = await createAgent(
      fx.db,
      fx.owner.id,
      fx.org.id,
      { name: "Ops", handle: "ops" },
      { model: "claude-sonnet-5-5" },
    );
    await addChannelMember(fx.db, fx.owner.id, fx.org.id, fx.general.id, { agentId: agentB.id });

    // 1. Computer-plan routine brain is cleared when moving to `agentB`:
    const rPlan = await channelRoutine(fx);
    await setRoutineBrain({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, rPlan.id, {
      brain: { brain: "claude_code", account: ACC_OWNER, effort: "low" },
    });
    const movedPlan = await updateRoutine(routineDeps(fx), fx.owner.id, fx.org.id, rPlan.id, { agentId: agentB.id });
    expect(movedPlan.brain.own).toBe(false);
    expect(movedPlan.brain.kind).toBe("model");

    // 2. Valid org API model override stays when moving back to `fx.agent`:
    await setRoutineBrain({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, rPlan.id, {
      model: "claude-haiku-5-5",
    });
    const movedApi = await updateRoutine(routineDeps(fx), fx.owner.id, fx.org.id, rPlan.id, { agentId: fx.agent.id });
    expect(movedApi.brain).toMatchObject({ kind: "model", own: true, model: "claude-haiku-5-5" });
  });

  test("schedule tools (create_routine / update_routine) set and clear model, and undoAgentAction restores routines.brain", async () => {
    f = await setup();
    const fx = f;
    const trigger = await insertMessage(fx.db, {
      orgId: fx.org.id,
      channelId: fx.general.id,
      author: { type: "person", userId: fx.owner.id },
      body: "crie uma rotina leve",
    });
    const [run] = await fx.db
      .insert(schema.agentRuns)
      .values({
        orgId: fx.org.id,
        agentId: fx.agent.id,
        channelId: fx.general.id,
        threadRootId: trigger.id,
        triggerMessageId: trigger.id,
        trigger: "mention",
        hop: 0,
        status: "running",
      })
      .returning();
    const ctx: ToolContext = {
      db: fx.db,
      orgId: fx.org.id,
      agentId: fx.agent.id,
      runId: run?.id ?? "",
      channelId: fx.general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
    };
    const tools: ToolDefinition[] = await createScheduleToolSource({
      pubsub: fx.pubsub,
      context: fx.context,
    }).tools(ctx);
    const byName = new Map(tools.map((t) => [t.name, t]));

    const created = await byName.get("create_routine")?.execute(
      {
        title: "Checagem rápida",
        prompt: "Olhe os alertas recentes.",
        schedule: "0 9 * * *",
        model: "claude-haiku-5-5",
      },
      ctx,
    );
    expect(created?.isError).toBeFalsy();
    const routineId = (created?.data as { routine?: { id?: string } })?.routine?.id ?? "";
    expect((await getRoutineView(fx.db, fx.owner.id, fx.org.id, routineId)).brain).toMatchObject({
      kind: "model",
      own: true,
      model: "claude-haiku-5-5",
    });

    // Update routine back to `"agent"` and then undo the action:
    const reset = await byName.get("update_routine")?.execute(
      {
        id: routineId,
        model: "agent",
      },
      ctx,
    );
    expect(reset?.isError).toBeFalsy();
    expect((await getRoutineView(fx.db, fx.owner.id, fx.org.id, routineId)).brain.own).toBe(false);

    const actions = await fx.db
      .select()
      .from(schema.agentActions)
      .where(and(eq(schema.agentActions.orgId, fx.org.id), eq(schema.agentActions.kind, "routine.updated")));
    expect(actions).toHaveLength(1);

    await undoAgentAction({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, actions[0]?.id ?? "");
    expect((await getRoutineView(fx.db, fx.owner.id, fx.org.id, routineId)).brain).toMatchObject({
      kind: "model",
      own: true,
      model: "claude-haiku-5-5",
    });
  });
});
