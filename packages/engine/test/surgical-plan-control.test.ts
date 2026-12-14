import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  agentAiState,
  batchSetAiCockpit,
  brainAccountFor,
  chainStandIn,
  clearPlanLimits,
  clearUnlocked,
  createAgent,
  createCredential,
  enableAccountStandIns,
  getAiCockpit,
  insertMessage,
  type MachineStatus,
  machineAgents,
  openPersonAgentDm,
  postPersonMessage,
  RIGHT_HAND,
  resolveBrain,
  rightHandStandIn,
  setAccountPolicy,
  setAgentBrain,
  setStandInOrder,
  ValidationError,
  withRoutineBrain,
} from "../src";
import { nextAccountPlan } from "../src/spill";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";
import { channelRoutine, fire } from "./routine-fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  enableAccountStandIns(false);
  clearPlanLimits();
  clearUnlocked();
  const current = f;
  f = undefined;
  await current?.close();
});

const RUNNER = {
  hostname: "cockpit-box",
  os: "darwin" as const,
  arch: "arm64",
  version: "0.9.0",
  protocol: MACHINE_PROTOCOL_VERSION,
  workspace: "/Users/owner/agentes",
};

const statusOf = (machineId: string, mode?: "system"): MachineStatus => ({
  id: machineId,
  orgId: "org",
  name: "Mac",
  online: true,
  execAllowed: true,
  os: "darwin",
  protocol: MACHINE_PROTOCOL_VERSION,
  executors: {
    claude: { version: "2.1.318", loggedIn: true },
    codex: { version: "0.101.0" },
    antigravity: { version: "1.5.9" },
    ...(mode ? { mode } : {}),
    detectedAt: new Date().toISOString(),
  },
});

const reading = (usedPercent: number) => ({
  source: "probe" as const,
  at: new Date().toISOString(),
  windows: [{ kind: "seven_day" as const, usedPercent, resetsAt: new Date(Date.now() + 86_400_000).toISOString() }],
});

async function seedAccounts(fx: Fixture, machineMode?: "system") {
  const { machineId } = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
    name: "Mac",
    ...RUNNER,
    exec: true,
  });
  await fx.db
    .update(schema.machines)
    .set({
      online: true,
      execAllowed: true,
      protocol: MACHINE_PROTOCOL_VERSION,
      executors: {
        claude: { version: "2.1.318", loggedIn: true },
        codex: { version: "0.101.0" },
        antigravity: { version: "1.5.9" },
        ...(machineMode ? { mode: machineMode } : {}),
        detectedAt: new Date().toISOString(),
      },
    })
    .where(eq(schema.machines.id, machineId));
  const ids = {
    c1: crypto.randomUUID(),
    c2: crypto.randomUUID(),
    iso: crypto.randomUUID(),
    gpt: crypto.randomUUID(),
  };
  await fx.db.insert(schema.machineAccounts).values([
    {
      id: ids.c1,
      orgId: fx.org.id,
      machineId,
      kind: "claude_code",
      label: "Claude #1",
      status: "active",
      createdBy: fx.owner.id,
      serves: "everyone",
      shared: machineMode === "system",
      createdAt: new Date(1000),
    },
    {
      id: ids.c2,
      orgId: fx.org.id,
      machineId,
      kind: "claude_code",
      label: "Claude Reserva",
      status: "active",
      createdBy: fx.owner.id,
      serves: "everyone",
      shared: machineMode === "system",
      createdAt: new Date(2000),
    },
    {
      id: ids.iso,
      orgId: fx.org.id,
      machineId,
      kind: "claude_code",
      label: "Claude Isolada",
      status: "active",
      createdBy: fx.owner.id,
      serves: "everyone",
      shared: false,
      createdAt: new Date(3000),
    },
    {
      id: ids.gpt,
      orgId: fx.org.id,
      machineId,
      kind: "codex",
      label: "ChatGPT Reserva",
      status: "active",
      createdBy: fx.owner.id,
      serves: "everyone",
      shared: machineMode === "system",
      createdAt: new Date(4000),
    },
  ]);
  await fx.db
    .update(schema.agents)
    .set({ machineId, brain: "claude_code", brainModel: "sonnet", brainAccountId: ids.c1 })
    .where(eq(schema.agents.id, fx.agent.id));
  const [agent] = await fx.db.select().from(schema.agents).where(eq(schema.agents.id, fx.agent.id));
  if (!agent) throw new Error("missing agent");
  return { machineId, ids, agent };
}

async function seedChatRun(fx: Fixture, agentId: string) {
  const msg = await insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId: fx.general.id,
    author: { type: "person", userId: fx.owner.id },
    body: "Olá",
  });
  const [run] = await fx.db
    .insert(schema.agentRuns)
    .values({
      orgId: fx.org.id,
      agentId,
      channelId: fx.general.id,
      triggerMessageId: msg.id,
      threadRootId: msg.id,
      trigger: "mention",
      hop: 1,
      status: "queued",
    })
    .returning();
  if (!run) throw new Error("missing run");
  return run;
}

test("slot policy: queue order, primary promotion, isolated/paused compaction, and standInModel validation", async () => {
  f = await setup();
  const { ids } = await seedAccounts(f);
  await setStandInOrder({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, [ids.c1, ids.c2, ids.iso], undefined, {
    [ids.c2]: "haiku",
  });

  // Isolate `c2`: removes it from queue and compacts remaining queue to [1, 2].
  const isolated = await setAccountPolicy({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, ids.c2, {
    accountRole: "isolated",
    standInModel: "opus",
    policy: { maxWindowPercent: 75, allowedOrigins: ["chat"] },
  });
  expect(isolated.accountRole).toBe("isolated");
  expect(isolated.useOrder).toBeNull();
  expect(isolated.standInModel).toBe("opus");
  expect(isolated.policy).toEqual({ maxWindowPercent: 75, allowedOrigins: ["chat"] });

  const afterIsolate = await f.db.select().from(schema.machineAccounts);
  const byId = new Map(afterIsolate.map((r) => [r.id, r]));
  expect(byId.get(ids.c1)?.useOrder).toBe(1);
  expect(byId.get(ids.iso)?.useOrder).toBe(2);

  // Promote `iso` to Account #1 (`makePrimary`).
  const promoted = await setAccountPolicy({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, ids.iso, {
    makePrimary: true,
  });
  expect(promoted.accountRole).toBe("queue");
  expect(promoted.useOrder).toBe(1);
  const afterPromote = await f.db.select().from(schema.machineAccounts);
  expect(afterPromote.find((r) => r.id === ids.c1)?.useOrder).toBe(2);

  // Pause `c1`: compacts remaining queue.
  const paused = await setAccountPolicy({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, ids.c1, {
    accountRole: "paused",
  });
  expect(paused.accountRole).toBe("paused");
  expect(paused.useOrder).toBeNull();

  // Reject out-of-range ceiling.
  await expect(
    setAccountPolicy({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, ids.c2, {
      policy: { maxWindowPercent: 5 },
    }),
  ).rejects.toThrow(ValidationError);
});

test("ceiling (maxWindowPercent), isolated/paused roles, standInModel, and nextAccountPlan", async () => {
  f = await setup();
  const { machineId, ids } = await seedAccounts(f);
  await setStandInOrder({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, [ids.c1, ids.c2, ids.gpt]);
  await setAccountPolicy({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, ids.iso, {
    accountRole: "isolated",
  });
  await setAccountPolicy({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, ids.c1, {
    policy: { maxWindowPercent: 70 },
  });
  await setAccountPolicy({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, ids.c2, {
    standInModel: "haiku",
    policy: { maxWindowPercent: 80 },
  });

  // Usage 74% exceeds c1's 70% ceiling -> escalates to c2 with standInModel `haiku`.
  await f.db
    .update(schema.machineAccounts)
    .set({ usage: reading(74) })
    .where(eq(schema.machineAccounts.id, ids.c1));
  await f.db
    .update(schema.machineAccounts)
    .set({ usage: reading(20) })
    .where(eq(schema.machineAccounts.id, ids.c2));
  const fxAgent = async () => {
    if (!f) throw new Error("missing fixture");
    const [row] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    if (!row) throw new Error("missing agent");
    return row;
  };
  const agent = await fxAgent();
  const own = await brainAccountFor(f.db, agent, "claude_code", machineId);
  const standIn = await chainStandIn(
    f.db,
    f.org.id,
    "claude_code",
    machineId,
    own,
    Date.now(),
    undefined,
    undefined,
    "sonnet",
    {
      origin: "chat",
      agentId: agent.id,
    },
  );
  expect(standIn?.account.id).toBe(ids.c2);
  expect(standIn?.model).toBe("haiku");

  // `nextAccountPlan` during failover respects ceilings & isolated role (`iso` is excluded even with 0% usage).
  await f.db
    .update(schema.machineAccounts)
    .set({ usage: reading(82) })
    .where(eq(schema.machineAccounts.id, ids.c2));
  await f.db
    .update(schema.machineAccounts)
    .set({ usage: reading(0) })
    .where(eq(schema.machineAccounts.id, ids.iso));
  const next = await nextAccountPlan(
    { db: f.db, machines: { status: async (id) => statusOf(id) } },
    agent,
    {
      kind: "claude_code",
      account: { id: ids.c1, label: "Claude #1", status: "active" },
      session: { id: "s1", resume: false, machineId, cwd: RUNNER.workspace },
    },
    [],
  );
  expect(next.plan).toBeNull();

  // Pinned isolated account works when explicitly pinned; paused account reports unavailable.
  const run = await seedChatRun(f, agent.id);
  await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, agent.id, {
    account: ids.iso,
    brainChain: { mode: "pinned" },
  });
  const pinnedAgent = await fxAgent();
  const resolvedIso = await resolveBrain(
    { db: f.db, machines: { status: async (id) => statusOf(id) } },
    pinnedAgent,
    run,
    run.threadRootId,
  );
  expect(resolvedIso.account?.id).toBe(ids.iso);
  expect(resolvedIso.unavailable).toBeUndefined();

  await setAccountPolicy({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, ids.iso, { accountRole: "paused" });
  const resolvedPaused = await resolveBrain(
    { db: f.db, machines: { status: async (id) => statusOf(id) } },
    pinnedAgent,
    run,
    run.threadRootId,
  );
  expect(resolvedPaused.unavailable?.code).toBe("plan_limit");
  expect(resolvedPaused.unavailable?.message).toContain("paused in DougBot");
  const aiPaused = await agentAiState(
    { db: f.db, gateway: f.gateway, machines: { status: async (id) => statusOf(id) } },
    pinnedAgent,
    run,
  );
  expect(aiPaused).toEqual({ state: "waiting" });
});

test("allowedOrigins splits human chat vs routines vs handoffs, and withRoutineBrain honors handoffBrain", async () => {
  f = await setup();
  const { machineId, ids, agent } = await seedAccounts(f);
  await setStandInOrder({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, [ids.c1, ids.c2]);
  await setAccountPolicy({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, ids.c1, {
    policy: { allowedOrigins: ["chat"] },
  });
  await f.db
    .update(schema.machineAccounts)
    .set({ usage: reading(10) })
    .where(eq(schema.machineAccounts.id, ids.c1));
  await f.db
    .update(schema.machineAccounts)
    .set({ usage: reading(10) })
    .where(eq(schema.machineAccounts.id, ids.c2));

  // Routine run: `c1` rejects origin `routine` -> escalates to `c2`.
  const routine = await channelRoutine(f);
  const rRun = await fire(f, routine.id, new Date("2026-12-11T10:00:00Z"));
  const routineAgentRun = await f.db
    .select()
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.id, rRun.agentRunId ?? ""))
    .then(([r]) => r);
  if (!routineAgentRun) throw new Error("missing routine agent run");
  const resolvedRoutine = await resolveBrain(
    { db: f.db, machines: { status: async (id) => statusOf(id) } },
    agent,
    routineAgentRun,
    routineAgentRun.threadRootId,
  );
  expect(resolvedRoutine.account?.id).toBe(ids.c2);

  // Bot-to-bot handoff run via `agentConsultations`: uses agent's configured `handoffBrain` (`gpt`).
  const target = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    {
      name: "Reviewer",
      handle: "rev",
      role: "Code Review",
      instructions: "Review",
    },
    { model: "claude-sonnet-5-5" },
  );
  await f.db
    .update(schema.agents)
    .set({ machineId, brain: "claude_code", brainAccountId: ids.c1 })
    .where(eq(schema.agents.id, target.id));
  await setAgentBrain({ db: f.db }, f.owner.id, f.org.id, target.id, {
    handoffBrain: { brain: "codex", account: ids.gpt, model: "gpt-6-luna", effort: "low" },
  });
  const [targetRow] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, target.id));
  if (!targetRow) throw new Error("missing target");
  const askerRun = await seedChatRun(f, agent.id);
  const targetRun = await seedChatRun(f, target.id);
  const [dm] = await f.db
    .select()
    .from(schema.channels)
    .where(and(eq(schema.channels.orgId, f.org.id)));
  if (!dm) throw new Error("missing channel");
  await f.db.insert(schema.agentConsultations).values({
    orgId: f.org.id,
    askerRunId: askerRun.id,
    askerAgentId: agent.id,
    targetAgentId: target.id,
    channelId: dm.id,
    messageId: targetRun.triggerMessageId,
    targetRunId: targetRun.id,
    waitId: "w-1",
    question: "Check this diff",
    chain: [agent.id, target.id],
    expiresAt: new Date(Date.now() + 60_000),
  });
  const resolvedTarget = await withRoutineBrain(f.db, targetRow, targetRun);
  expect(resolvedTarget.brain).toBe("codex");
  expect(resolvedTarget.brainAccountId).toBe(ids.gpt);
  expect(resolvedTarget.brainModel).toBe("gpt-6-luna");
});

test("system-mode machine allows shared stand-in accounts in chainStandIn and machineAgents", async () => {
  f = await setup();
  enableAccountStandIns();
  const { machineId, ids, agent } = await seedAccounts(f, "system");
  await setStandInOrder({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, [ids.c1, ids.c2]);
  await f.db
    .update(schema.machineAccounts)
    .set({ usage: reading(95) })
    .where(eq(schema.machineAccounts.id, ids.c1));

  const own = await brainAccountFor(f.db, agent, "claude_code", machineId);
  expect(own?.id).toBe(ids.c2);
  expect(own?.standsInFor?.id).toBe(ids.c1);

  enableAccountStandIns(false);
  const direct = await chainStandIn(f.db, f.org.id, "claude_code", machineId, {
    id: ids.c1,
    label: "Claude #1",
    status: "active",
  });
  expect(direct?.account.id).toBe(ids.c2);

  const mAgents = await machineAgents(f.db, f.org.id, machineId);
  const devEntry = mAgents.find((m) => m.id === agent.id);
  expect(devEntry?.accounts).toContain(ids.c2);
});

test("brainChain followPrimary and end=api fallback + cockpit get and batch updates", async () => {
  f = await setup();
  const { machineId, ids } = await seedAccounts(f, "system");
  const cred = await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
    provider: "anthropic",
    label: "Work key",
    apiKey: "sk-ant-test-key-0001",
  });
  await setStandInOrder({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, [ids.gpt, ids.c1]);
  await setAccountPolicy({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, ids.gpt, {
    policy: { maxWindowPercent: 90 },
  });
  await setAccountPolicy({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, ids.c1, {
    policy: { maxWindowPercent: 90 },
  });
  await f.db
    .update(schema.machineAccounts)
    .set({ usage: reading(95) })
    .where(eq(schema.machineAccounts.id, ids.gpt));
  await f.db
    .update(schema.machineAccounts)
    .set({ usage: reading(95) })
    .where(eq(schema.machineAccounts.id, ids.c1));

  const fx = f;
  const second = await createAgent(
    fx.db,
    fx.owner.id,
    fx.org.id,
    {
      name: "Atlas",
      handle: "atlas",
      role: "Ops",
      instructions: "Ops",
    },
    { model: "claude-sonnet-5-5" },
  );
  await fx.db.update(schema.agents).set({ machineId }).where(eq(schema.agents.id, second.id));
  const member = await addMember(fx.db, fx.org.id, "member", "Bia");

  // Batch update both agents via cockpit: followPrimary + end="api" + routineBrain + contextTokens.
  const batchRes = await batchSetAiCockpit({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
    agentIds: [fx.agent.id, second.id, crypto.randomUUID()],
    patch: {
      chat: { brain: "codex", account: ids.gpt },
      routineBrain: { brain: "model", model: "claude-haiku-5-5", account: null, effort: "low", credentialId: cred.id },
      handoffBrain: { brain: "claude_code", account: ids.c1, model: "sonnet", effort: null },
      brainChain: {
        mode: "queue",
        followPrimary: true,
        end: "api",
        apiFallback: { model: "claude-sonnet-5-5", credentialId: cred.id },
      },
      contextTokens: 200_000,
    },
  });
  expect(batchRes.updatedIds).toEqual([fx.agent.id, second.id]);
  expect(batchRes.skipped).toHaveLength(1);

  // Member trying batch update is skipped per agent (`403`).
  const memberRes = await batchSetAiCockpit({ db: fx.db, pubsub: fx.pubsub }, member.id, fx.org.id, {
    agentIds: [second.id],
    patch: { contextTokens: 400_000 },
  });
  expect(memberRes.updatedIds).toEqual([]);
  expect(memberRes.skipped).toHaveLength(1);

  // With both queue slots past 90% and end="api", resolveBrain falls back cleanly to API key model.
  const [devRow] = await fx.db.select().from(schema.agents).where(eq(schema.agents.id, fx.agent.id));
  if (!devRow) throw new Error("missing devRow");
  const run = await seedChatRun(fx, fx.agent.id);
  const resolved = await resolveBrain(
    { db: fx.db, machines: { status: async (id) => statusOf(id) }, gateway: fx.gateway },
    devRow,
    run,
    run.threadRootId,
  );
  expect(resolved.kind).toBe("model");
  expect(resolved.model).toBe("claude-sonnet-5-5");
  expect(resolved.credentialId).toBe(cred.id);

  // Cockpit payload lists accounts, roles, policies, and agents in one call.
  const cockpit = await getAiCockpit({ db: fx.db }, fx.owner.id, fx.org.id);
  expect(cockpit.accounts.length).toBeGreaterThanOrEqual(4);
  const cockpitDev = cockpit.agents.find((a) => a.agentId === fx.agent.id);
  expect(cockpitDev?.brainChain?.end).toBe("api");
  expect(cockpitDev?.contextTokens).toBe(200_000);
  expect(cockpitDev?.routineBrain?.brain).toBe("model");
  expect(cockpitDev?.handoffBrain?.account).toBe(ids.c1);
});

test("right hand (Doug): workspace scope persists in getAiCockpit and respects brainChain end=stop, end=api, and followPrimary", async () => {
  f = await setup({ rightHand: true });
  const fx = f;
  const { machineId, ids } = await seedAccounts(fx, "system");
  const admin = await addMember(fx.db, fx.org.id, "admin", "Caio");
  const member = await addMember(fx.db, fx.org.id, "member", "Bia");
  const adminAccId = crypto.randomUUID();
  await fx.db.insert(schema.machineAccounts).values({
    id: adminAccId,
    orgId: fx.org.id,
    machineId,
    kind: "claude_code",
    label: "Caio Claude",
    status: "active",
    createdBy: admin.id,
    serves: "everyone",
    shared: true,
    createdAt: new Date(5000),
  });
  const [doug] = await fx.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
  if (!doug) throw new Error("missing right hand");

  await setStandInOrder({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, [ids.c1, ids.c2]);
  await setAccountPolicy({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, ids.iso, {
    accountRole: "isolated",
  });

  // Owner configures Doug via `scope: "workspace"` with chain, routineBrain, and handoffBrain.
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, doug.id, {
    scope: "workspace",
    brain: "claude_code",
    account: ids.c1,
    brainChain: { mode: "queue", followPrimary: true, end: "stop" },
    routineBrain: { brain: "claude_code", account: ids.c2, model: "haiku", effort: null },
    handoffBrain: { brain: "codex", account: ids.gpt, model: null, effort: null },
  });

  const ownerCockpit = await getAiCockpit({ db: fx.db }, fx.owner.id, fx.org.id);
  const cockpitDoug = ownerCockpit.agents.find((a) => a.agentId === doug.id);
  expect(cockpitDoug).toMatchObject({
    rightHand: true,
    canEdit: true,
    canUsePlans: true,
    brain: "claude_code",
    account: ids.c1,
    computer: { machineId, name: "Mac" },
    brainChain: { mode: "queue", followPrimary: true, end: "stop" },
    routineBrain: { brain: "claude_code", account: ids.c2, model: "haiku" },
    handoffBrain: { brain: "codex", account: ids.gpt },
  });

  // Admin managing Doug sees `canEdit: true` and `canUsePlans: true`; member sees both false.
  const adminCockpit = await getAiCockpit({ db: fx.db }, admin.id, fx.org.id);
  expect(adminCockpit.agents.find((a) => a.agentId === doug.id)).toMatchObject({
    canEdit: true,
    canUsePlans: true,
  });
  const memberCockpit = await getAiCockpit({ db: fx.db }, member.id, fx.org.id);
  expect(memberCockpit.agents.find((a) => a.agentId === doug.id)).toMatchObject({
    canEdit: false,
    canUsePlans: false,
  });

  // Admin can also update Doug's workspace brain to their own plan with `scope: "workspace"`.
  await setAgentBrain({ db: fx.db }, admin.id, fx.org.id, doug.id, {
    scope: "workspace",
    brain: "claude_code",
    account: adminAccId,
    brainChain: { mode: "queue", followPrimary: false, end: "stop" },
  });
  expect(
    (await getAiCockpit({ db: fx.db }, admin.id, fx.org.id)).agents.find((a) => a.agentId === doug.id),
  ).toMatchObject({
    account: adminAccId,
    brainChain: { mode: "queue", end: "stop" },
  });

  // Restore owner's plan with `end: "stop"` and test runtime enforcement.
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, doug.id, {
    scope: "workspace",
    brain: "claude_code",
    account: ids.c1,
    brainChain: { mode: "queue", followPrimary: true, end: "stop" },
  });
  await setAccountPolicy({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, ids.c1, {
    policy: { maxWindowPercent: 80 },
  });
  await setAccountPolicy({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, ids.c2, {
    policy: { maxWindowPercent: 80 },
  });
  await fx.db
    .update(schema.machineAccounts)
    .set({ usage: reading(95) })
    .where(eq(schema.machineAccounts.id, ids.c1));
  await fx.db
    .update(schema.machineAccounts)
    .set({ usage: reading(95) })
    .where(eq(schema.machineAccounts.id, ids.c2));
  await fx.db
    .update(schema.machineAccounts)
    .set({ usage: reading(0) })
    .where(eq(schema.machineAccounts.id, ids.iso));
  // Mark adminAccId and gpt paused so only `iso` (isolated) and the workspace's paid API key have room.
  await fx.db
    .update(schema.machineAccounts)
    .set({ accountRole: "paused" })
    .where(eq(schema.machineAccounts.id, adminAccId));
  await fx.db
    .update(schema.machineAccounts)
    .set({ accountRole: "paused" })
    .where(eq(schema.machineAccounts.id, ids.gpt));

  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, doug.id);
  const msg = await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, {
    body: "Olá Doug",
  });
  const [dougRun] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, msg.id));
  if (!dougRun) throw new Error("missing doug run");
  const [dougStopped] = await fx.db.select().from(schema.agents).where(eq(schema.agents.id, doug.id));
  if (!dougStopped) throw new Error("missing doug");

  const machines = { status: async (id: string) => statusOf(id, "system") };
  // With `end: "stop"`, Doug MUST NOT fall back to the workspace's paid API key or draft an isolated account.
  expect(
    await rightHandStandIn({ db: fx.db, gateway: fx.gateway, machines }, dougStopped, fx.owner.id, "plan_limit"),
  ).toBeNull();
  const resolvedStop = await resolveBrain({ db: fx.db, machines, gateway: fx.gateway }, dougStopped, dougRun, dm.id);
  expect(resolvedStop.kind).not.toBe("model");
  expect(resolvedStop.unavailable?.code).toBe("plan_limit");
  expect(await agentAiState({ db: fx.db, gateway: fx.gateway, machines }, dougStopped, dougRun)).toEqual({
    state: "waiting",
  });

  // Switching `end` to `"api"` deterministically falls back to the configured API model/credential.
  const cred = await createCredential(fx.db, fx.keyWrapper, fx.owner.id, fx.org.id, {
    provider: "anthropic",
    label: "Fallback key",
    apiKey: "sk-ant-test-key-0002",
  });
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, doug.id, {
    scope: "workspace",
    brainChain: {
      mode: "queue",
      followPrimary: true,
      end: "api",
      apiFallback: { model: "claude-sonnet-5-5", credentialId: cred.id },
    },
  });
  const [dougApi] = await fx.db.select().from(schema.agents).where(eq(schema.agents.id, doug.id));
  if (!dougApi) throw new Error("missing doug");
  const resolvedApi = await resolveBrain({ db: fx.db, machines, gateway: fx.gateway }, dougApi, dougRun, dm.id);
  expect(resolvedApi.kind).toBe("model");
  expect(resolvedApi.model).toBe("claude-sonnet-5-5");
  expect(resolvedApi.credentialId).toBe(cred.id);

  // With `followPrimary: true`, promoting `gpt` to primary queue slot routes Doug to `gpt`.
  await fx.db
    .update(schema.machineAccounts)
    .set({ usage: reading(10) })
    .where(eq(schema.machineAccounts.id, ids.gpt));
  await setAccountPolicy({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, ids.gpt, {
    accountRole: "queue",
    makePrimary: true,
  });
  const resolvedPrimary = await resolveBrain({ db: fx.db, machines, gateway: fx.gateway }, dougApi, dougRun, dm.id);
  expect(resolvedPrimary.kind).toBe("codex");
  expect(resolvedPrimary.account?.id).toBe(ids.gpt);
  expect(resolvedPrimary.unavailable).toBeUndefined();
});
