import { afterEach, describe, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import { customModelId, setCustomModels } from "@talos/providers";
import {
  clearPlanLimits,
  clearProviderFailures,
  clearUnlocked,
  createAgent,
  createCredential,
  createModelGateway,
  enableAccountStandIns,
  ensureRightHand,
  getGuardrailsConfig,
  HOUSE_AI_CREDENTIAL,
  HOUSE_AI_MODEL,
  insertMessage,
  type MachineStatus,
  notePlanLimit,
  PaidApiBlockedError,
  RIGHT_HAND,
  resolveBrain,
  resolveReviewModel,
  rightHandStandIn,
  setAccountPolicy,
  setWorkspacePause,
  simulateAgentBrain,
  updateGuardrailPolicies,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  enableAccountStandIns(false);
  clearPlanLimits();
  clearProviderFailures();
  clearUnlocked();
  const current = f;
  f = undefined;
  if (current) {
    setCustomModels(current.org.id, {});
    await current.close();
  }
});

const RUNNER = {
  hostname: "sim-box",
  os: "darwin" as const,
  arch: "arm64",
  version: "0.9.0",
  protocol: MACHINE_PROTOCOL_VERSION,
  workspace: "/Users/owner/agentes",
};

const statusOf = (machineId: string, online = true): MachineStatus => ({
  id: machineId,
  orgId: "org",
  name: "Mac Studio",
  online,
  execAllowed: true,
  os: "darwin",
  protocol: MACHINE_PROTOCOL_VERSION,
  executors: {
    claude: { version: "2.1.318", loggedIn: true },
    codex: { version: "0.101.0" },
    opencode: { version: "1.2.0" },
    detectedAt: new Date().toISOString(),
  },
});

const reading = (usedPercent: number) => ({
  source: "probe" as const,
  at: new Date().toISOString(),
  windows: [{ kind: "seven_day" as const, usedPercent, resetsAt: new Date(Date.now() + 86_400_000).toISOString() }],
});

async function seedComputerAndAccounts(fx: Fixture) {
  const { machineId } = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
    name: "Mac Studio",
    ...RUNNER,
    exec: true,
  });
  await fx.db
    .update(schema.machines)
    .set({
      online: true,
      lastSeenAt: new Date(),
      execAllowed: true,
      protocol: MACHINE_PROTOCOL_VERSION,
      executors: {
        claude: { version: "2.1.318", loggedIn: true },
        codex: { version: "0.101.0" },
        opencode: { version: "1.2.0" },
        detectedAt: new Date().toISOString(),
      },
    })
    .where(eq(schema.machines.id, machineId));

  const a1 = crypto.randomUUID();
  const a2 = crypto.randomUUID();
  await fx.db.insert(schema.machineAccounts).values([
    {
      id: a1,
      orgId: fx.org.id,
      machineId,
      kind: "claude_code",
      label: "Claude Principal",
      status: "active",
      createdBy: fx.owner.id,
      serves: "everyone",
      useOrder: 1,
      accountRole: "queue",
      usage: reading(25),
    },
    {
      id: a2,
      orgId: fx.org.id,
      machineId,
      kind: "codex",
      label: "Codex Reserva",
      status: "active",
      createdBy: fx.owner.id,
      serves: "everyone",
      useOrder: 2,
      accountRole: "queue",
      standInModel: "gpt-6.2-sol",
      standInEffort: "medium",
      usage: reading(10),
    },
  ]);
  return { machineId, a1, a2 };
}

async function dummyRun(fx: Fixture, agentId: string) {
  const msg = await insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId: fx.general.id,
    author: { type: "person", userId: fx.owner.id },
    body: "hello",
  });
  const [run] = await fx.db
    .insert(schema.agentRuns)
    .values({
      orgId: fx.org.id,
      agentId,
      channelId: fx.general.id,
      threadRootId: msg.id,
      triggerMessageId: msg.id,
      trigger: "mention",
      hop: 0,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("run insert failed");
  return run;
}

async function seedUnpricedCustomModel(fx: Fixture) {
  const cred = await createCredential(
    fx.db,
    fx.keyWrapper,
    fx.owner.id,
    fx.org.id,
    {
      provider: "custom",
      label: "Local Ollama",
      apiKey: "sk-local-ollama-test",
      endpoint: {
        style: "openai",
        baseURL: "http://127.0.0.1:11434/v1",
        models: [{ id: "qwen-local", check: "ok" }],
      },
    },
    { net: { allowPrivate: true } },
  );
  const modelId = customModelId(cred.id, "qwen-local");
  setCustomModels(fx.org.id, {
    [modelId]: {
      provider: "custom",
      label: "qwen-local",
      prices: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      serverSideFallback: false,
      unpriced: true,
    },
  });
  return { cred, modelId };
}

describe("Global paid-API block guardrail (aiSources)", () => {
  test("defaults preserve existing behavior (blockPaidApis: false, subscriptions & free allowed)", async () => {
    f = await setup();
    const cfg = await getGuardrailsConfig(f.db, f.org.id);
    expect(cfg.aiSources).toEqual({
      allowSubscriptions: true,
      allowFreeModels: true,
      blockPaidApis: false,
    });

    const res = await f.gateway.stream({
      orgId: f.org.id,
      agentId: f.agent.id,
      system: "hi",
      messages: [{ role: "user", content: "ping" }],
      maxTokens: 128,
      onDelta: () => {},
    });
    expect(res.text).toBe("Echo: ping.");
  });

  test("resolveBrain blocks paid API models, end=api paid fallback, and custom paid API slots while allowing subscriptions and free models", async () => {
    f = await setup();
    const { machineId, a1 } = await seedComputerAndAccounts(f);
    const { cred: freeCred, modelId: freeModel } = await seedUnpricedCustomModel(f);

    await updateGuardrailPolicies(f.db, f.owner.id, f.org.id, {
      aiSources: { blockPaidApis: true },
    });

    const machines = { status: async (id: string) => (id === machineId ? statusOf(id) : null) };

    // 1) Direct paid API brain (`brain === "model"` on paid catalog model) -> refused with `paid_api_blocked`.
    const paidRun = await dummyRun(f, f.agent.id);
    const paidPlan = await resolveBrain(
      { db: f.db, machines, gateway: f.gateway },
      f.agent,
      paidRun,
      paidRun.channelId,
    );
    expect(paidPlan.kind).toBe("model");
    expect(paidPlan.unavailable?.code).toBe("paid_api_blocked");

    // 2) Free zero-price API model -> ALLOWED!
    const freeApiAgent = { ...f.agent, brain: "model" as const, model: freeModel, credentialId: freeCred.id };
    const freeApiPlan = await resolveBrain(
      { db: f.db, machines, gateway: f.gateway },
      freeApiAgent,
      paidRun,
      paidRun.channelId,
    );
    expect(freeApiPlan.kind).toBe("model");
    expect(freeApiPlan.unavailable).toBeUndefined();

    // 3) Subscription brain (`claude_code`) -> ALLOWED!
    const subAgent = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      {
        name: "SubBot",
        handle: "subbot",
        model: "claude-sonnet-5-5",
      },
      { model: "claude-sonnet-5-5" },
    );
    await f.db
      .update(schema.agents)
      .set({
        brain: "claude_code",
        machineId,
        brainAccountId: a1,
        brainChain: { mode: "pinned", end: "api", apiFallback: { model: "claude-sonnet-5-5" } },
      })
      .where(eq(schema.agents.id, subAgent.id));
    const [reloadedSub] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, subAgent.id));
    if (!reloadedSub) throw new Error("sub agent missing");
    const subRun = await dummyRun(f, reloadedSub.id);
    const subPlan = await resolveBrain(
      { db: f.db, machines, gateway: f.gateway },
      reloadedSub,
      subRun,
      subRun.channelId,
    );
    expect(subPlan.kind).toBe("claude_code");
    expect(subPlan.unavailable).toBeUndefined();

    // 4) Subscription hits plan limit with `brainChain.end === "api"` on paid model -> refuses paid API fallback!
    notePlanLimit(machineId, "claude_code", new Date(Date.now() + 3600_000).toISOString(), Date.now(), a1);
    const blockedFallbackPlan = await resolveBrain(
      { db: f.db, machines, gateway: f.gateway },
      reloadedSub,
      subRun,
      subRun.channelId,
    );
    expect(blockedFallbackPlan.kind).not.toBe("model");
    expect(blockedFallbackPlan.unavailable?.code).toBe("paid_api_blocked");
    clearPlanLimits();

    // 5) OpenCode free tier (`opencode` without account, labFree) -> ALLOWED!
    const freeOcAgent = {
      ...reloadedSub,
      brain: "opencode",
      brainAccountId: null,
      brainModel: "opencode/deepseek-v4.1-flash-free",
      labFrom: {
        brain: "model",
        brainModel: null,
        brainAccountId: null,
        cliSession: false,
        via: "agent" as const,
        at: new Date().toISOString(),
      },
    };
    const freeOcPlan = await resolveBrain(
      { db: f.db, machines, gateway: f.gateway },
      freeOcAgent,
      subRun,
      subRun.channelId,
    );
    expect(freeOcPlan.kind).toBe("opencode");
    expect(freeOcPlan.unavailable).toBeUndefined();

    // 6) `fallbackMode === "custom"` with paid API slot -> does NOT fall back to paid API slot.
    await f.db.update(schema.agents).set({ fallbackMode: "custom" }).where(eq(schema.agents.id, reloadedSub.id));
    await f.db.insert(schema.agentAiFallbacks).values({
      orgId: f.org.id,
      agentId: reloadedSub.id,
      position: 1,
      kind: "api",
      provider: "anthropic",
      model: "claude-sonnet-5-5",
    });
    notePlanLimit(machineId, "claude_code", new Date(Date.now() + 3600_000).toISOString(), Date.now(), a1);
    const [customSub] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, reloadedSub.id));
    if (!customSub) throw new Error("custom sub missing");
    const customBlocked = await resolveBrain(
      { db: f.db, machines, gateway: f.gateway },
      customSub,
      subRun,
      subRun.channelId,
    );
    expect(customBlocked.kind).not.toBe("model");
    expect(customBlocked.customSlot).toBeUndefined();
    expect(customBlocked.unavailable?.code).toBe("paid_api_blocked");
  });

  test("rightHandStandIn blocks workspace paid API keys and paid house_ai when blockPaidApis is true, while allowing subscription stand-ins", async () => {
    f = await setup();
    const { machineId, a1, a2 } = await seedComputerAndAccounts(f);
    await ensureRightHand(f.db, f.org.id);
    const [doug] = await f.db.select().from(schema.agents).where(eq(schema.agents.builtin, RIGHT_HAND));
    if (!doug) throw new Error("right hand missing");

    await f.db
      .update(schema.agents)
      .set({ brain: "claude_code", brainAccountId: a1, machineId, model: "claude-sonnet-5-5" })
      .where(eq(schema.agents.id, doug.id));
    const [reloadedDoug] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, doug.id));
    if (!reloadedDoug) throw new Error("doug missing");

    // Fake gateway where both org API and house_ai have credentials ready.
    const fakeGateway = {
      hasModelCredential: async () => true,
    };
    const machines = { status: async (id: string) => (id === machineId ? statusOf(id) : null) };

    await updateGuardrailPolicies(f.db, f.owner.id, f.org.id, {
      aiSources: { blockPaidApis: true },
    });

    // Subscription stand-in (a2) is STILL allowed when a1 fails!
    const subStandIn = await rightHandStandIn(
      { db: f.db, gateway: fakeGateway, machines },
      reloadedDoug,
      f.owner.id,
      "plan_limit",
    );
    expect(subStandIn?.brain).toBe("codex");
    expect(subStandIn?.brainAccountId).toBe(a2);

    // When only key/house stand-ins are eligible (`keyOnly: true`), BOTH workspace API key and house_ai are blocked!
    const blockedKeyOrHouse = await rightHandStandIn(
      { db: f.db, gateway: fakeGateway, machines },
      reloadedDoug,
      f.owner.id,
      "plan_limit",
      { keyOnly: true },
    );
    expect(blockedKeyOrHouse).toBeNull();

    // When blockPaidApis is turned off again, key stand-in resumes working.
    await updateGuardrailPolicies(f.db, f.owner.id, f.org.id, {
      aiSources: { blockPaidApis: false },
    });
    const allowedKey = await rightHandStandIn(
      { db: f.db, gateway: fakeGateway, machines },
      reloadedDoug,
      f.owner.id,
      "plan_limit",
      { keyOnly: true },
    );
    expect(allowedKey?.brain).toBe("model");
  });

  test("resolveReviewModel returns null (no_model) for paid models and house_ai when blockPaidApis is true, but allows free/unpriced models", async () => {
    f = await setup();
    const { cred: freeCred, modelId: freeModel } = await seedUnpricedCustomModel(f);

    await updateGuardrailPolicies(f.db, f.owner.id, f.org.id, {
      aiSources: { blockPaidApis: true },
    });

    const paidResult = await resolveReviewModel(
      { db: f.db, gateway: f.gateway, summaryModel: "claude-haiku-5-5" },
      { ...f.agent, model: "claude-sonnet-5-5" },
    );
    expect(paidResult).toBeNull();

    // Even when gateway reports house_ai ready, blockPaidApis prevents selecting house_ai.
    const fakeHouseGateway = {
      ...f.gateway,
      hasModelCredential: async () => true,
    };
    const houseBlocked = await resolveReviewModel(
      { db: f.db, gateway: fakeHouseGateway, summaryModel: "claude-haiku-5-5" },
      { ...f.agent, brain: "claude_code", brainModel: null, credentialId: null },
    );
    expect(houseBlocked).toBeNull();

    // Unpriced custom endpoint model IS allowed!
    const freeResult = await resolveReviewModel(
      { db: f.db, gateway: f.gateway, summaryModel: "claude-haiku-5-5" },
      { ...f.agent, model: freeModel, credentialId: freeCred.id },
    );
    expect(freeResult?.model).toBe(freeModel);
  });

  test("gateway.stream, complete, and completeForAgent throw PaidApiBlockedError on paid org/house/wallet calls when blockPaidApis is true", async () => {
    f = await setup();
    const { cred: freeCred, modelId: freeModel } = await seedUnpricedCustomModel(f);

    await updateGuardrailPolicies(f.db, f.owner.id, f.org.id, {
      aiSources: { blockPaidApis: true },
    });

    // 1) stream() with paid org model -> PaidApiBlockedError
    await expect(
      f.gateway.stream({
        orgId: f.org.id,
        agentId: f.agent.id,
        system: "hi",
        messages: [{ role: "user", content: "ping" }],
        maxTokens: 128,
        onDelta: () => {},
      }),
    ).rejects.toThrow(PaidApiBlockedError);

    // 2) complete() with paid org model -> PaidApiBlockedError
    await expect(
      f.gateway.complete({
        orgId: f.org.id,
        kind: "summary",
        model: "claude-haiku-5-5",
        system: "hi",
        messages: [{ role: "user", content: "ping" }],
        maxTokens: 128,
      }),
    ).rejects.toThrow(PaidApiBlockedError);

    // 3) completeForAgent() with paid model -> PaidApiBlockedError
    await expect(
      f.gateway.completeForAgent({
        orgId: f.org.id,
        agentId: f.agent.id,
        model: "claude-haiku-5-5",
        system: "hi",
        messages: [{ role: "user", content: "ping" }],
        maxTokens: 128,
      }),
    ).rejects.toThrow(PaidApiBlockedError);

    // 4) house_ai call via stream() -> PaidApiBlockedError
    await f.db
      .insert(schema.organizationSettings)
      .values({ orgId: f.org.id, houseAi: true })
      .onConflictDoUpdate({ target: schema.organizationSettings.orgId, set: { houseAi: true } });
    const houseGw = createModelGateway({
      db: f.db,
      keyWrappers: [f.keyWrapper],
      providers: { anthropic: f.provider, deepseek: f.provider, custom: f.provider },
      platformCredentials: { resolve: async () => null },
      house: {
        apiKey: "sk-house-test",
        media: {
          balance: async () => ({ balance: 1000 }),
          chargeAi: async () => ({ credits: 1, unpaid: 0, balance: 999, repeated: false }),
        },
      },
    });
    await expect(
      houseGw.stream({
        orgId: f.org.id,
        agentId: f.agent.id,
        agent: { ...f.agent, model: HOUSE_AI_MODEL, credentialId: HOUSE_AI_CREDENTIAL },
        system: "hi",
        messages: [{ role: "user", content: "ping" }],
        maxTokens: 128,
        onDelta: () => {},
      }),
    ).rejects.toThrow(PaidApiBlockedError);

    // 5) Zero-price unpriced custom model through gateway.stream -> ALLOWED (even with blockPaidApis: true)!
    const freeRes = await houseGw.stream({
      orgId: f.org.id,
      agentId: f.agent.id,
      agent: { ...f.agent, model: freeModel, credentialId: freeCred.id },
      system: "hi",
      messages: [{ role: "user", content: "ping" }],
      maxTokens: 128,
      onDelta: () => {},
    });
    expect(freeRes.text).toBe("Echo: ping.");
  });
});

describe("Stand-in Queue Simulator (simulateAgentBrain, dry-run 0 tokens)", () => {
  test("evaluates chat, routine, and handoff contexts with 0 provider calls", async () => {
    f = await setup();
    const { machineId, a1, a2 } = await seedComputerAndAccounts(f);
    const bot = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      {
        name: "OpsBot",
        handle: "opsbot",
        model: "claude-sonnet-5-5",
      },
      { model: "claude-sonnet-5-5" },
    );
    await f.db
      .update(schema.agents)
      .set({
        brain: "claude_code",
        machineId,
        brainAccountId: a1,
        brainChain: { mode: "queue", followPrimary: true, end: "api", apiFallback: { model: "claude-sonnet-5-5" } },
        routineBrain: { brain: "codex", account: a2, model: "gpt-6.2-sol", effort: "low" },
        handoffBrain: { brain: "model", account: null, model: "claude-haiku-5-5", effort: null },
      })
      .where(eq(schema.agents.id, bot.id));

    const machines = { status: async (id: string) => (id === machineId ? statusOf(id) : null) };
    const callsBefore = f.provider.calls.length;

    // Chat context: runs on primary a1, lists a2 + api as backups.
    const chatSim = await simulateAgentBrain(
      { db: f.db, machines, gateway: f.gateway },
      { orgId: f.org.id, userId: f.owner.id, agentId: bot.id, context: "chat" },
    );
    expect(chatSim.outcome).toBe("ready");
    expect(chatSim.source).toBe("subscription");
    expect(chatSim.accountId).toBe(a1);
    expect(chatSim.accountLabel).toBe("Claude Principal");
    expect(chatSim.machineName).toBe("Mac Studio");
    expect(chatSim.chainSteps[0]?.status).toBe("selected");
    expect(chatSim.chainSteps.some((s) => s.accountId === a2 && s.status === "available_backup")).toBe(true);

    // Routine context: uses `routineBrain` (a2 on codex).
    const routineSim = await simulateAgentBrain(
      { db: f.db, machines, gateway: f.gateway },
      { orgId: f.org.id, userId: f.owner.id, agentId: bot.id, context: "routine" },
    );
    expect(routineSim.outcome).toBe("ready");
    expect(routineSim.source).toBe("subscription");
    expect(routineSim.accountId).toBe(a2);
    expect(routineSim.model).toBe("gpt-6.2-sol");
    expect(routineSim.effort).toBe("low");

    // Handoff context: uses `handoffBrain` (API model `claude-haiku-5-5`).
    const handoffSim = await simulateAgentBrain(
      { db: f.db, machines, gateway: f.gateway },
      { orgId: f.org.id, userId: f.owner.id, agentId: bot.id, context: "handoff" },
    );
    expect(handoffSim.outcome).toBe("ready");
    expect(handoffSim.source).toBe("paid_api");
    expect(handoffSim.model).toBe("claude-haiku-5-5");

    // Zero provider calls made (0 tokens spent).
    expect(f.provider.calls.length).toBe(callsBefore);
  });

  test("spills over to stand-in when primary hits ceiling or is paused, and blocks end=api when blockPaidApis is true", async () => {
    f = await setup();
    const { machineId, a1, a2 } = await seedComputerAndAccounts(f);
    const bot = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      {
        name: "QueueBot",
        handle: "queuebot",
        model: "claude-sonnet-5-5",
      },
      { model: "claude-sonnet-5-5" },
    );
    await f.db
      .update(schema.agents)
      .set({
        brain: "claude_code",
        machineId,
        brainAccountId: a1,
        brainChain: { mode: "queue", followPrimary: true, end: "api", apiFallback: { model: "claude-sonnet-5-5" } },
      })
      .where(eq(schema.agents.id, bot.id));

    const machines = { status: async (id: string) => (id === machineId ? statusOf(id) : null) };

    // Set primary a1 usage to 75% with ceiling 70% -> skips primary (`skipped_ceiling`) and selects stand-in a2!
    await setAccountPolicy({ db: f.db }, f.owner.id, f.org.id, a1, {
      policy: { maxWindowPercent: 70 },
    });
    await f.db
      .update(schema.machineAccounts)
      .set({ usage: reading(75) })
      .where(eq(schema.machineAccounts.id, a1));

    const ceilingSim = await simulateAgentBrain(
      { db: f.db, machines, gateway: f.gateway },
      { orgId: f.org.id, userId: f.owner.id, agentId: bot.id, context: "chat" },
    );
    expect(ceilingSim.outcome).toBe("stand_in");
    expect(ceilingSim.source).toBe("subscription");
    expect(ceilingSim.accountId).toBe(a2);
    expect(ceilingSim.chainSteps[0]?.status).toBe("skipped_ceiling");
    expect(ceilingSim.chainSteps[1]?.status).toBe("selected");

    // Pause primary a1 AND rate-limit reserve a2 -> falls back to API (`stand_in`, `paid_api`).
    await f.db.update(schema.machineAccounts).set({ accountRole: "paused" }).where(eq(schema.machineAccounts.id, a1));
    await f.db
      .update(schema.machineAccounts)
      .set({ usage: reading(100) })
      .where(eq(schema.machineAccounts.id, a2));

    const apiFallbackSim = await simulateAgentBrain(
      { db: f.db, machines, gateway: f.gateway },
      { orgId: f.org.id, userId: f.owner.id, agentId: bot.id, context: "chat" },
    );
    expect(apiFallbackSim.outcome).toBe("stand_in");
    expect(apiFallbackSim.source).toBe("paid_api");
    expect(apiFallbackSim.model).toBe("claude-sonnet-5-5");
    expect(apiFallbackSim.chainSteps[0]?.status).toBe("skipped_paused");
    expect(apiFallbackSim.chainSteps[1]?.status).toBe("skipped_limited");
    expect(apiFallbackSim.chainSteps[2]?.status).toBe("selected");

    // Turn on `blockPaidApis: true` -> API fallback is blocked (`skipped_blocked_paid_api`) and outcome is `blocked`!
    await updateGuardrailPolicies(f.db, f.owner.id, f.org.id, {
      aiSources: { blockPaidApis: true },
    });
    const blockedSim = await simulateAgentBrain(
      { db: f.db, machines, gateway: f.gateway },
      { orgId: f.org.id, userId: f.owner.id, agentId: bot.id, context: "chat" },
    );
    expect(blockedSim.outcome).toBe("blocked");
    expect(blockedSim.source).toBe("none");
    expect(blockedSim.reason).toBe("paid_api_blocked");
    expect(blockedSim.chainSteps.some((s) => s.status === "skipped_blocked_paid_api")).toBe(true);

    // Workspace autonomy pause blocks routine simulations cleanly.
    await setWorkspacePause(f.db, f.owner.id, f.org.id, { autonomy: true });
    const pausedSim = await simulateAgentBrain(
      { db: f.db, machines, gateway: f.gateway },
      { orgId: f.org.id, userId: f.owner.id, agentId: bot.id, context: "routine" },
    );
    expect(pausedSim.outcome).toBe("blocked");
    expect(pausedSim.reason).toBe("guardrail_autonomy_paused");
  });
});
