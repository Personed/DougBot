import { afterEach, beforeEach, expect, test } from "bun:test";
import { ACCOUNTS_PROTOCOL, createFakeZimMedia, MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  type Brain,
  createJobHandlers,
  drainOutbox,
  type MachineStatus,
  openPersonAgentDm,
  postPersonMessage,
  RIGHT_HAND,
  rightHandStandIn,
  STAND_IN_LINE,
  setAgentBrain,
} from "../src";
import {
  chargeHouseAi,
  forgetHouseBalances,
  HOUSE_AI_LABEL,
  HOUSE_AI_MODEL,
  type HouseAi,
  houseAiState,
  houseAiView,
  houseThinker,
  setHouseAi,
  settleHouseAiCharges,
  settleRelayHouseAiCharges,
} from "../src/house-ai";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/*
 * docs/adr/doug-0047-house-ai.md: the house AI is the last stand-in of the Doug, after its plan, the person's other
 * plans and the workspace's key; only where the workspace turned it on, under its monthly limit and with credits in the
 * wallet. Each call is recorded through the Model Gateway and charged once to the wallet by its usage row.
 */

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});
beforeEach(() => forgetHouseBalances());

type Charge = Parameters<HouseAi["media"]["chargeAi"]>[1];

function fakeHouse(balance = 500) {
  const charges: Charge[] = [];
  const seen = new Map<string, number>();
  const wallet = { balance };
  const house: HouseAi = {
    apiKey: "house-key",
    media: {
      balance: async () => ({ balance: wallet.balance }),
      chargeAi: async (_orgId, input) => {
        charges.push(input);
        const kept = seen.get(input.idempotencyKey);
        if (kept !== undefined) return { credits: kept, unpaid: 0, balance: wallet.balance, repeated: true };
        const credits = Math.min(3, wallet.balance);
        wallet.balance -= credits;
        seen.set(input.idempotencyKey, credits);
        return { credits, unpaid: 0, balance: wallet.balance, repeated: false };
      },
    },
  };
  return { house, charges, wallet };
}

test("it stands in only where the workspace turned it on, under its limit and with credits", async () => {
  const { house, wallet } = fakeHouse();
  f = await setup({ house });
  const fx = f;
  const orgId = fx.org.id;
  expect(await houseAiState(fx.db, null, orgId)).toBe("unconfigured");
  expect(await houseAiState(fx.db, house, orgId)).toBe("off");
  const thinker = houseThinker(fx.agent);
  expect(await fx.gateway.hasModelCredential(thinker)).toBe(false);

  const view = await setHouseAi(fx.db, house, fx.owner.id, orgId, { on: true, monthlyCredits: 5 });
  expect(view).toMatchObject({ available: true, on: true, monthlyCredits: 5, state: "ready", editable: true });
  expect(await fx.gateway.hasModelCredential(thinker)).toBe(true);

  // The month's credits reached the limit.
  await fx.db.insert(schema.houseAiUses).values({ id: crypto.randomUUID(), orgId, model: HOUSE_AI_MODEL, credits: 5 });
  expect(await houseAiState(fx.db, house, orgId)).toBe("limit");
  expect(await fx.gateway.hasModelCredential(thinker)).toBe(false);
  await setHouseAi(fx.db, house, fx.owner.id, orgId, { monthlyCredits: null });
  expect(await houseAiState(fx.db, house, orgId)).toBe("ready");

  // An empty wallet.
  wallet.balance = 0;
  forgetHouseBalances();
  expect(await houseAiState(fx.db, house, orgId)).toBe("empty");
  await expect(
    fx.gateway.stream({
      orgId,
      agentId: fx.agent.id,
      agent: thinker,
      system: "s",
      messages: [{ role: "user", content: "oi" }],
      maxTokens: 300,
      onDelta() {},
    }),
  ).rejects.toThrow("Add an API key");

  // Only who configures turns it on.
  const audit = await fx.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "house_ai.changed"));
  expect(audit.length).toBe(2);
  expect((await houseAiView(fx.db, null, fx.owner.id, orgId)).available).toBe(false);
});

test("a call goes through the gateway on the house key and is charged once, by its usage row", async () => {
  const { house, charges } = fakeHouse();
  f = await setup({ house });
  const fx = f;
  await setHouseAi(fx.db, house, fx.owner.id, fx.org.id, { on: true });
  const result = await fx.gateway.stream({
    orgId: fx.org.id,
    agentId: fx.agent.id,
    agent: houseThinker(fx.agent),
    system: "s",
    messages: [{ role: "user", content: "oi" }],
    maxTokens: 300,
    onDelta() {},
  });
  await fx.gateway.settledHouseCharges();
  expect(fx.provider.calls.at(-1)?.apiKey).toBe("house-key");
  expect(fx.provider.calls.at(-1)?.request.model).toBe(HOUSE_AI_MODEL);
  const [usage] = await fx.db
    .select()
    .from(schema.usageRecords)
    .where(eq(schema.usageRecords.id, result.usageRecordId));
  expect(usage).toMatchObject({ billedTo: "house", provider: "deepseek", credentialId: null, agentId: fx.agent.id });
  expect(charges.map((c) => c.idempotencyKey)).toEqual([result.usageRecordId]);
  const [use] = await fx.db.select().from(schema.houseAiUses);
  expect(use).toMatchObject({ id: result.usageRecordId, orgId: fx.org.id, credits: 3 });
  expect(use?.chargedAt).not.toBeNull();

  // The same call charged again (a retry): one row, the wallet's key the same, nothing taken twice.
  await chargeHouseAi(fx.db, house, {
    orgId: fx.org.id,
    agentId: fx.agent.id,
    usageRecordId: result.usageRecordId,
    inputTokens: 1,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 1,
  });
  expect(await fx.db.select().from(schema.houseAiUses)).toHaveLength(1);
  expect(new Set(charges.map((c) => c.idempotencyKey)).size).toBe(1);
});

const WALTERS = "0193eeee-0000-4000-8000-0000000000a1";
const statusOf = (id: string, over: Partial<MachineStatus> = {}): MachineStatus => ({
  id,
  orgId: "org",
  name: "MacBook",
  online: true,
  execAllowed: true,
  os: "darwin",
  protocol: MACHINE_PROTOCOL_VERSION,
  executors: { claude: { version: "2.1.318", loggedIn: true }, detectedAt: new Date().toISOString() },
  ...over,
});

/** The Doug on Walter's plan, on a laptop that is away. */
async function dougAway(house: HouseAi) {
  const fx = await setup({ rightHand: true, house });
  f = fx;
  const laptop = (
    await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
      name: "MacBook",
      protocol: ACCOUNTS_PROTOCOL,
    })
  ).machineId;
  await fx.db.insert(schema.machineAccounts).values({
    id: WALTERS,
    orgId: fx.org.id,
    machineId: laptop,
    kind: "claude_code",
    label: "Claude Max",
    status: "active",
    createdBy: fx.owner.id,
    shared: true,
  });
  const lodi = async () => {
    const [row] = await fx.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
    if (!row) throw new Error("no right hand");
    return row;
  };
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, (await lodi()).id, {
    brain: "claude_code",
    account: WALTERS,
  });
  await setAgentBrain({ db: fx.db }, fx.owner.id, fx.org.id, (await lodi()).id, { onlyOwner: false });
  const machines = {
    status: async (id: string) => statusOf(id, { online: false, lastSeenAt: new Date(0).toISOString() }),
  };
  return { fx, agent: await lodi(), machines };
}

test("the Doug's chain: the workspace's key before the house AI, the house AI before nothing", async () => {
  const { house } = fakeHouse();
  const { fx, agent, machines } = await dougAway(house);
  const deps = { db: fx.db, gateway: fx.gateway, machines };
  await setHouseAi(fx.db, house, fx.owner.id, fx.org.id, { on: true });
  // The key is there: it stands in, not the house AI.
  expect(await rightHandStandIn(deps, agent, fx.owner.id, "machine_offline")).toMatchObject({ via: "main" });
  // No key: the house AI.
  await fx.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  expect(await rightHandStandIn(deps, agent, fx.owner.id, "machine_offline")).toMatchObject({
    brain: "model",
    via: HOUSE_AI_LABEL,
    house: true,
  });
  // Off: nothing.
  await setHouseAi(fx.db, house, fx.owner.id, fx.org.id, { on: false });
  expect(await rightHandStandIn(deps, agent, fx.owner.id, "machine_offline")).toBeNull();
});

test("no plan and no key: the Doug answers with the house AI and says so under the reply", async () => {
  const { house, charges } = fakeHouse();
  const { fx, agent, machines } = await dougAway(house);
  await fx.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  await setHouseAi(fx.db, house, fx.owner.id, fx.org.id, { on: true });
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      yield { type: "done", text: "from the plan" };
    },
  };
  const handlers = createJobHandlers({ ...fx.jobDeps, brains: { claude_code: () => brain }, machines });
  const dm = await openPersonAgentDm(fx.db, fx.org.id, fx.owner.id, agent.id);
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, dm.id, { body: "Hi" });
  await drainOutbox(fx.db, handlers);
  await fx.gateway.settledHouseCharges();
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agent.id));
  expect(run).toMatchObject({ status: "done", brain: "model" });
  expect(fx.provider.calls.length).toBeGreaterThan(0);
  expect(fx.provider.calls.every((c) => c.request.model === HOUSE_AI_MODEL && c.apiKey === "house-key")).toBe(true);
  const lines = (await fx.db.select().from(schema.messages).where(eq(schema.messages.channelId, dm.id))).filter(
    (m) => m.meta.bodyCode === STAND_IN_LINE,
  );
  expect(lines.map((m) => m.body)).toEqual([`Answered with ${HOUSE_AI_LABEL}: the computer Claude Max is on is away.`]);
  const usage = await fx.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.billedTo, "house"));
  expect(usage.length).toBe(fx.provider.calls.length);
  expect(charges.map((c) => c.idempotencyKey).sort()).toEqual(usage.map((u) => u.id).sort());
});

test("a call the wallet didn't take when it was made is charged later, once", async () => {
  const { house, charges } = fakeHouse();
  f = await setup({ house });
  const fx = f;
  const orgId = fx.org.id;
  const down: HouseAi = {
    ...house,
    media: {
      ...house.media,
      chargeAi: async () => {
        throw new Error("service unavailable");
      },
    },
  };
  const usageRecordId = crypto.randomUUID();
  const call = {
    orgId,
    agentId: fx.agent.id,
    usageRecordId,
    inputTokens: 1000,
    cacheReadTokens: 200,
    cacheWriteTokens: 50,
    outputTokens: 300,
  };
  const wait = setTimeout;
  // No waiting between the tries here.
  globalThis.setTimeout = ((done: () => void) => wait(done, 0)) as typeof setTimeout;
  try {
    expect(await chargeHouseAi(fx.db, down, call)).toBeNull();
  } finally {
    globalThis.setTimeout = wait;
  }
  const [owed] = await fx.db.select().from(schema.houseAiUses).where(eq(schema.houseAiUses.id, usageRecordId));
  expect(owed).toMatchObject({ chargedAt: null, inputTokens: 1050, cachedInputTokens: 200, outputTokens: 300 });

  // Too soon: its own tries come first.
  expect(await settleHouseAiCharges(fx.db, house)).toBe(0);
  const later = new Date(Date.now() + 10 * 60_000);
  expect(await settleHouseAiCharges(fx.db, house, later)).toBe(1);
  expect(charges).toEqual([
    {
      idempotencyKey: usageRecordId,
      model: HOUSE_AI_MODEL,
      inputTokens: 1050,
      cachedInputTokens: 200,
      outputTokens: 300,
    },
  ]);
  // Charged: never again.
  expect(await settleHouseAiCharges(fx.db, house, later)).toBe(0);
  const [paid] = await fx.db.select().from(schema.houseAiUses).where(eq(schema.houseAiUses.id, usageRecordId));
  expect(paid?.credits).toBe(3);
  expect(paid?.chargedAt).not.toBeNull();
});

test("a reserve AI call the relay served that the wallet service refuses for good is parked, never sent again", async () => {
  f = await setup();
  const media = createFakeZimMedia({ credits: 1000 });
  const old = new Date(Date.now() - 10 * 60_000);
  const row = (id: string) => ({
    id,
    wallet: "r_wallet",
    model: HOUSE_AI_MODEL,
    inputTokens: 1000,
    cachedInputTokens: 0,
    outputTokens: 100,
    createdAt: old,
  });
  await f.db
    .insert(schema.walletRelayAiCharges)
    .values([row("0193aaaa-0000-7000-8000-000000000001"), row("0193aaaa-0000-7000-8000-000000000002")]);
  const warned: string[] = [];
  const log = { warn: (m: string) => warned.push(m) };
  // The first one is refused for good (400): parked, and the one behind it still goes.
  media.failNext(400, "bad_request");
  expect(await settleRelayHouseAiCharges(f.db, media, new Date(), 200, log)).toBe(1);
  const rows = await f.db.select().from(schema.walletRelayAiCharges).orderBy(schema.walletRelayAiCharges.id);
  expect(rows.map((r) => [r.failedAt !== null, r.chargedAt !== null])).toEqual([
    [true, false],
    [false, true],
  ]);
  expect(warned).toEqual(["Doug Wallet: the wallet service refused a batch of charges; it is parked"]);
  // Never sent again.
  const asked = media.calls.length;
  expect(await settleRelayHouseAiCharges(f.db, media, new Date(), 200, log)).toBe(0);
  expect(media.calls.length).toBe(asked);
});
