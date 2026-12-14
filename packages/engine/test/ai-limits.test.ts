import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  aiLimitAlertsFor,
  type Brain,
  type BrainEvent,
  chooseBackup,
  clearAiLimit,
  clearPlanLimits,
  createJobHandlers,
  drainOutbox,
  type MachineStatus,
  noteAiLimit,
  postPersonMessage,
  reviewAiLimitReading,
  setStandInOrder,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * ADR doug-0003, addendum 2026-11-27: an AI account at its limit with agents stopped on it and nothing to stand in
 * shows its owner an alert until it has room again, with one notice per episode.
 */

let f: Fixture;
afterEach(() => {
  clearPlanLimits();
  const fx: Fixture | undefined = f;
  f = undefined as unknown as Fixture;
  return fx?.close();
});

const RUNNER = {
  hostname: "box",
  os: "linux" as const,
  arch: "x64",
  version: "0.8.0",
  protocol: MACHINE_PROTOCOL_VERSION,
  workspace: "/home/agentes/agentes",
};

const statusOf = (machineId: string): MachineStatus => ({
  id: machineId,
  orgId: "org",
  name: "Box",
  online: true,
  execAllowed: true,
  os: "linux",
  protocol: MACHINE_PROTOCOL_VERSION,
  executors: { claude: { version: "2.1.0" }, detectedAt: new Date().toISOString() },
});

/** Dev thinks with `owner`'s Claude account (`a`); the same person has a second one (`b`) on that computer. */
async function accounts(fx: Fixture, owner = fx.owner.id) {
  const deps = { db: fx.db, pubsub: fx.pubsub, publicUrl: "https://agentes.chat" };
  const { machineId } = await pairMachine(deps, fx.owner.id, fx.org.id, { name: "Box", ...RUNNER, exec: true });
  const [a, b] = [crypto.randomUUID(), crypto.randomUUID()];
  const row = { orgId: fx.org.id, machineId, kind: "claude_code", createdBy: owner };
  await fx.db.insert(schema.machineAccounts).values([
    { ...row, id: a, label: "Claude", plan: "max", createdAt: new Date(1000) },
    { ...row, id: b, label: "Claude 2", createdAt: new Date(2000) },
  ]);
  await fx.db
    .update(schema.agents)
    .set({ machineId, brain: "claude_code", brainAccountId: a, brainFallback: false })
    .where(eq(schema.agents.id, fx.agent.id));
  return { machineId, a, b };
}

const refusing: Brain = {
  kind: "claude_code",
  async *run(): AsyncGenerator<BrainEvent> {
    yield { type: "error", code: "plan_limit", message: "Weekly limit reached", worked: false };
  },
};

async function ask(fx: Fixture, body = "@dev faz o deploy") {
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => refusing },
    machines: { status: async (id) => statusOf(id) },
    planLimitGraceMs: 50,
  });
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, { body });
  await drainOutbox(fx.db, handlers);
}

const notices = (fx: Fixture) =>
  fx.db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.orgId, fx.org.id), eq(schema.notifications.kind, "ai_limit")));

test("a turn the plan refuses with nothing to stand in: its owner sees the alert, the backup it could use, and one notice", async () => {
  f = await setup();
  const { a, b } = await accounts(f);
  await ask(f);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");

  const [alert, ...more] = await aiLimitAlertsFor(f, f.owner.id, f.org.id);
  expect(more).toHaveLength(0);
  expect(alert).toMatchObject({
    accountId: a,
    label: "Claude",
    plan: "max",
    mine: true,
    agents: [{ id: f.agent.id, name: f.agent.name }],
    backup: { accountId: b, label: "Claude 2" },
  });

  // Another stop on the same episode: the same alert, no second notice.
  await ask(f, "@dev e o outro deploy?");
  expect(await aiLimitAlertsFor(f, f.owner.id, f.org.id)).toHaveLength(1);
  const sent = await notices(f);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.userId).toBe(f.owner.id);
  expect(sent[0]?.latest).toMatchObject({ title: "Claude", plan: "max", names: [f.agent.name] });
});

test("no alert while a stand-in covers: an account of the owner's order with room", async () => {
  f = await setup();
  const { a, b } = await accounts(f);
  await noteAiLimit(f, { orgId: f.org.id, accountId: a, agentId: f.agent.id });
  expect(await aiLimitAlertsFor(f, f.owner.id, f.org.id)).toHaveLength(1);
  await setStandInOrder(f, f.owner.id, f.org.id, [b]);
  expect(await aiLimitAlertsFor(f, f.owner.id, f.org.id)).toHaveLength(0);
});

test("a stand-in that covers from the start: no notice either", async () => {
  f = await setup();
  const { a, b } = await accounts(f);
  await setStandInOrder(f, f.owner.id, f.org.id, [b]);
  await noteAiLimit(f, { orgId: f.org.id, accountId: a, agentId: f.agent.id });
  expect(await notices(f)).toHaveLength(0);
});

test("Usar … como backup: one click puts it at the end of the order and the alert goes", async () => {
  f = await setup();
  const { a, b } = await accounts(f);
  await noteAiLimit(f, { orgId: f.org.id, accountId: a, agentId: f.agent.id });
  expect(await chooseBackup(f, f.owner.id, f.org.id, a, b)).toEqual({ accountIds: [b] });
  const [row] = await f.db.select().from(schema.machineAccounts).where(eq(schema.machineAccounts.id, b));
  expect(row?.useOrder).toBe(1);
  expect(await aiLimitAlertsFor(f, f.owner.id, f.org.id)).toHaveLength(0);

  // Only the caller's own accounts.
  const bruna = await addMember(f.db, f.org.id, "member", "Bruna");
  await expect(chooseBackup(f, bruna.id, f.org.id, a, b)).rejects.toThrow();
  await expect(chooseBackup(f, f.owner.id, f.org.id, a, a)).rejects.toThrow();
});

test("it ends at its reset, and its notice is done", async () => {
  f = await setup();
  const { a } = await accounts(f);
  const now = Date.now();
  await noteAiLimit(f, {
    orgId: f.org.id,
    accountId: a,
    agentId: f.agent.id,
    resetsAt: new Date(now + 3600_000).toISOString(),
    now,
  });
  const [alert] = await aiLimitAlertsFor(f, f.owner.id, f.org.id, now);
  expect(alert?.until).toBe(new Date(now + 3600_000).toISOString());
  expect(await aiLimitAlertsFor(f, f.owner.id, f.org.id, now + 2 * 3600_000)).toHaveLength(0);
  const [episode] = await f.db.select().from(schema.aiLimitAlerts);
  expect(episode?.endedAt).not.toBeNull();
  expect((await notices(f))[0]?.doneAt).not.toBeNull();

  // The next limit is a new episode: its alert shows again, its notice waits an hour after the last one.
  await noteAiLimit(f, { orgId: f.org.id, accountId: a, agentId: f.agent.id, now: now + 2 * 3600_000 });
  expect(await aiLimitAlertsFor(f, f.owner.id, f.org.id, now + 2 * 3600_000)).toHaveLength(1);
  expect(await f.db.select().from(schema.aiLimitAlerts)).toHaveLength(2);
});

test("a turn that goes through ends it", async () => {
  f = await setup();
  const { a } = await accounts(f);
  await noteAiLimit(f, { orgId: f.org.id, accountId: a, agentId: f.agent.id });
  await clearAiLimit(f, f.org.id, a);
  expect(await aiLimitAlertsFor(f, f.owner.id, f.org.id)).toHaveLength(0);
});

const reading = (used: number, at = Date.now()) => ({
  windows: [{ kind: "five_hour" as const, usedPercent: used, resetsAt: new Date(at + 3600_000).toISOString() }],
  source: "probe" as const,
  at: new Date(at).toISOString(),
});

test("a reading at its limit opens it for the agents set on it; a newer one with room ends it", async () => {
  f = await setup();
  const { a, b } = await accounts(f);
  const now = Date.now();
  await reviewAiLimitReading(f, f.org.id, a, reading(100, now), now);
  const [alert] = await aiLimitAlertsFor(f, f.owner.id, f.org.id, now);
  expect(alert?.agents).toEqual([{ id: f.agent.id, name: f.agent.name }]);
  expect(alert?.until).toBe(new Date(now + 3600_000).toISOString());

  // An older reading with room doesn't end it; a newer one does.
  await reviewAiLimitReading(f, f.org.id, a, reading(20, now - 60_000), now);
  expect(await aiLimitAlertsFor(f, f.owner.id, f.org.id, now)).toHaveLength(1);
  await reviewAiLimitReading(f, f.org.id, a, reading(20, now + 60_000), now + 60_000);
  expect(await aiLimitAlertsFor(f, f.owner.id, f.org.id, now + 60_000)).toHaveLength(0);

  // An account nobody thinks with stops nobody: no alert.
  await reviewAiLimitReading(f, f.org.id, b, reading(100, now), now);
  expect(await aiLimitAlertsFor(f, f.owner.id, f.org.id, now)).toHaveLength(0);
});

test("who sees it: its owner, and administrators for an account that serves everyone, never with its backup", async () => {
  f = await setup();
  const bruna = await addMember(f.db, f.org.id, "member", "Bruna");
  const carla = await addMember(f.db, f.org.id, "member", "Carla");
  const { a } = await accounts(f, bruna.id);
  await noteAiLimit(f, { orgId: f.org.id, accountId: a, agentId: f.agent.id });
  await f.db.update(schema.machineAccounts).set({ email: "bruna@estudio.com" }).where(eq(schema.machineAccounts.id, a));
  // Its owner reads which account by its email (ADR doug-0003, addendum 2026-11-28); nobody else gets it.
  expect((await aiLimitAlertsFor(f, bruna.id, f.org.id))[0]).toMatchObject({ mine: true, email: "bruna@estudio.com" });
  // The workspace's owner is an administrator: theirs to change the agents' AI, not to set Bruna's order.
  expect((await aiLimitAlertsFor(f, f.owner.id, f.org.id))[0]).toMatchObject({
    mine: false,
    backup: null,
    email: null,
  });
  expect(await aiLimitAlertsFor(f, carla.id, f.org.id)).toHaveLength(0);
  expect((await notices(f)).map((n) => n.userId).sort()).toEqual([bruna.id, f.owner.id].sort());

  await f.db.update(schema.machineAccounts).set({ serves: "owner" }).where(eq(schema.machineAccounts.id, a));
  expect(await aiLimitAlertsFor(f, f.owner.id, f.org.id)).toHaveLength(0);
  expect(await aiLimitAlertsFor(f, bruna.id, f.org.id)).toHaveLength(1);
});
