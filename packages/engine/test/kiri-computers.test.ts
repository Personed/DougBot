import { afterEach, expect, test } from "bun:test";
import type { SandboxLauncher } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  createAgent,
  issueManagedMachine,
  machineActivity,
  pollDeviceToken,
  postPersonMessage,
  provisionKiriComputers,
  reconcileServerSandboxes,
  setAgentComputerTarget,
} from "../src";
import { workspaceHomeId } from "../src/agents";
import { type Fixture, setup } from "./fixtures";

/** Kiri computers: one dedicated machine and container per agent, asleep only with that agent. */

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

function fakeLauncher() {
  const running = new Set<string>();
  const launched: { orgId: string; machineId?: string; enrollCode: string }[] = [];
  const started: string[] = [];
  const stopped: string[] = [];
  const key = (orgId: string, machineId?: string) => `${orgId}:${machineId}`;
  const launcher: SandboxLauncher = {
    async launch(input) {
      launched.push(input);
      running.add(key(input.orgId, input.machineId));
    },
    async start(orgId, machineId) {
      started.push(machineId ?? orgId);
      running.add(key(orgId, machineId));
    },
    stop(orgId, machineId) {
      stopped.push(machineId ?? orgId);
      running.delete(key(orgId, machineId));
    },
    running: (orgId, machineId) => running.has(key(orgId, machineId)),
    stopAll: () => running.clear(),
  };
  return { launcher, launched, started, stopped };
}

const dedicatedRow = async (agentId: string) => {
  const [row] = await f.db
    .select()
    .from(schema.machines)
    .where(and(eq(schema.machines.orgId, f.org.id), eq(schema.machines.dedicatedAgentId, agentId)));
  return row ?? null;
};

test("provisioning gives an agent without a computer its own dedicated machine and Kiri container", async () => {
  f = await setup();
  const { launcher, launched } = fakeLauncher();

  const first = await provisionKiriComputers({ db: f.db, launcher, pubsub: f.pubsub });
  expect(first.started).toEqual([f.agent.id]);
  expect(launched).toHaveLength(1);
  expect(launched[0]?.machineId).toBeTruthy();
  expect(launched[0]?.enrollCode).toMatch(/^[\w-]{20,200}$/);

  const machine = await dedicatedRow(f.agent.id);
  expect(machine?.kind).toBe("managed");
  expect(machine?.dedicatedAgentId).toBe(f.agent.id);
  expect(machine?.name).toContain(f.agent.name);
  expect(launched[0]?.machineId).toBe(machine?.id);
  const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
  expect(agent?.machineId).toBe(machine?.id);

  const second = await provisionKiriComputers({ db: f.db, launcher, pubsub: f.pubsub });
  expect(second.started).toEqual([]);
  expect(launched).toHaveLength(1);

  const grant = await pollDeviceToken({ db: f.db, pubsub: f.pubsub }, launched[0]?.enrollCode ?? "");
  expect(grant).toMatchObject({ ok: true, machineId: machine?.id, dedicated: true });
});

test("a dedicated computer can't be given to another agent", async () => {
  f = await setup();
  const [machine] = await f.db
    .insert(schema.machines)
    .values({ orgId: f.org.id, kind: "managed", dedicatedAgentId: f.agent.id, name: "Dedicated" })
    .returning();
  if (!machine) throw new Error("no machine");
  const other = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ops", handle: "ops" },
    { model: "claude-sonnet-5-5" },
  );
  await expect(
    setAgentComputerTarget({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, other.id, machine.id),
  ).rejects.toMatchObject({
    code: "machine.dedicated",
  });
  await expect(
    setAgentComputerTarget({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.agent.id, machine.id),
  ).resolves.toMatchObject({ kind: "machine", machineId: machine.id });
});

test("an agent the shared managed computer adopted moves to a dedicated computer, never the other way around", async () => {
  f = await setup();
  const shared = await issueManagedMachine({ db: f.db }, f.org.id);
  if (!shared) throw new Error("no shared machine");
  const accountId = crypto.randomUUID();
  await f.db.insert(schema.machineAccounts).values({
    id: accountId,
    orgId: f.org.id,
    machineId: shared.machineId,
    kind: "claude_code",
    label: "Old computer",
    status: "active",
  });
  await f.db
    .update(schema.agents)
    .set({ machineId: shared.machineId, brainAccountId: accountId })
    .where(eq(schema.agents.id, f.agent.id));
  const { launcher } = fakeLauncher();

  const result = await provisionKiriComputers({ db: f.db, launcher, pubsub: f.pubsub });
  expect(result.started).toEqual([f.agent.id]);
  const machine = await dedicatedRow(f.agent.id);
  expect(machine?.id).not.toBe(shared.machineId);
  const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
  expect(agent?.machineId).toBe(machine?.id);
  expect(agent?.brainAccountId).toBeNull();
});

test("only the dedicated agent's queued or running work keeps its computer awake", async () => {
  f = await setup();
  const otherAgent = crypto.randomUUID();
  const [machine] = await f.db
    .insert(schema.machines)
    .values({ orgId: f.org.id, kind: "managed", dedicatedAgentId: otherAgent, name: "Dedicated" })
    .returning();
  if (!machine) throw new Error("no machine");
  await f.db.insert(schema.agentRuns).values({
    orgId: f.org.id,
    agentId: f.agent.id,
    channelId: f.general.id,
    threadRootId: crypto.randomUUID(),
    triggerMessageId: crypto.randomUUID(),
    trigger: "mention",
    hop: 1,
  });

  expect((await machineActivity(f.db, machine)).busy).toBe(false);
  await f.db.update(schema.machines).set({ dedicatedAgentId: f.agent.id }).where(eq(schema.machines.id, machine.id));
  expect((await machineActivity(f.db, machine)).busy).toBe(true);
});

test("a dedicated computer whose enrollment expired before pairing gets a new code, but one in flight is left alone", async () => {
  f = await setup();
  const now = new Date();
  const [machine] = await f.db
    .insert(schema.machines)
    .values({ orgId: f.org.id, kind: "managed", dedicatedAgentId: f.agent.id, name: "Dedicated" })
    .returning();
  if (!machine) throw new Error("no machine");
  const accountId = crypto.randomUUID();
  await f.db.insert(schema.machineAccounts).values({
    id: accountId,
    orgId: f.org.id,
    machineId: machine.id,
    kind: "claude_code",
    label: "Same computer",
    status: "active",
  });
  await f.db
    .update(schema.agents)
    .set({ machineId: machine.id, brainAccountId: accountId })
    .where(eq(schema.agents.id, f.agent.id));
  const { launcher, launched } = fakeLauncher();
  expect((await provisionKiriComputers({ db: f.db, launcher, now: () => now })).started).toEqual([f.agent.id]);
  expect(launched).toHaveLength(1);
  const firstCode = launched[0]?.enrollCode;
  await f.db.insert(schema.machineDeviceCodes).values({
    orgId: f.org.id,
    deviceCodeHash: "in-flight",
    userCode: "ABCD-EFGH",
    status: "confirmed",
    machineId: machine.id,
    expiresAt: new Date(now.getTime() + 60_000),
    createdAt: now,
  });
  expect((await provisionKiriComputers({ db: f.db, launcher, now: () => now })).started).toEqual([]);
  expect(launched).toHaveLength(1);

  await f.db
    .update(schema.machineDeviceCodes)
    .set({ expiresAt: new Date(now.getTime() - 1_000) })
    .where(eq(schema.machineDeviceCodes.machineId, machine.id));
  expect((await provisionKiriComputers({ db: f.db, launcher, now: () => now })).started).toEqual([f.agent.id]);
  expect(launched).toHaveLength(2);
  expect(launched[1]?.enrollCode).not.toBe(firstCode);
  const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
  expect(agent?.brainAccountId).toBe(accountId);
});

test("an idle dedicated computer stops by machine id and wakes by the same machine id", async () => {
  f = await setup();
  const [machine] = await f.db
    .insert(schema.machines)
    .values({
      orgId: f.org.id,
      kind: "managed",
      dedicatedAgentId: f.agent.id,
      name: "Dedicated",
      lastSeenAt: new Date(),
    })
    .returning();
  if (!machine) throw new Error("no machine");
  const { launcher, started, stopped } = fakeLauncher();
  launcher.running = () => true;

  const slept = await reconcileServerSandboxes({ db: f.db, launcher, idleMs: 0 });
  expect(slept.errors).toEqual([]);
  expect(stopped).toEqual([machine.id]);

  launcher.running = () => false;
  await f.db.update(schema.machines).set({ wantedAt: new Date() }).where(eq(schema.machines.id, machine.id));
  const waking = await reconcileServerSandboxes({ db: f.db, launcher });
  expect(waking.errors).toEqual([]);
  expect(started).toEqual([machine.id]);
});

test("posting to an agent on a sleeping dedicated computer wakes that computer at once", async () => {
  f = await setup();
  const [machine] = await f.db
    .insert(schema.machines)
    .values({
      orgId: f.org.id,
      kind: "managed",
      dedicatedAgentId: f.agent.id,
      name: "Dedicated",
      standbyAt: new Date(),
    })
    .returning();
  if (!machine) throw new Error("no machine");
  await f.db.update(schema.agents).set({ machineId: machine.id }).where(eq(schema.agents.id, f.agent.id));

  const [before] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
  expect(before?.machineId).toBe(machine.id);
  const message = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: `@${f.agent.handle} wake up`,
  });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, message.id));
  expect(run?.agentId).toBe(f.agent.id);
  const [after] = await f.db.select().from(schema.machines).where(eq(schema.machines.id, machine.id));
  expect(after?.wantedAt).not.toBeNull();
  expect(after?.wantedAt && after.standbyAt ? after.wantedAt > after.standbyAt : false).toBe(true);
  const { launcher, started } = fakeLauncher();
  const waking = await reconcileServerSandboxes({ db: f.db, launcher });
  expect(waking.errors).toEqual([]);
  expect(started).toEqual([machine.id]);
});

test("a dedicated computer is never the shared workspace home a new agent adopts", async () => {
  f = await setup();
  const [machine] = await f.db
    .insert(schema.machines)
    .values({ orgId: f.org.id, kind: "managed", dedicatedAgentId: f.agent.id, name: "Dedicated", tokenHash: "token" })
    .returning();
  if (!machine) throw new Error("no machine");
  expect(await workspaceHomeId(f.db, f.org.id)).toBeNull();
  const [shared] = await f.db
    .insert(schema.machines)
    .values({ orgId: f.org.id, kind: "managed", name: "Shared", tokenHash: "shared" })
    .returning();
  if (!shared) throw new Error("no shared machine");
  expect(await workspaceHomeId(f.db, f.org.id)).toBe(shared.id);
});

test("reconciliation advances through every batch of dedicated computers", async () => {
  f = await setup();
  const ids: string[] = [];
  for (let index = 0; index < 3; index++) {
    const [machine] = await f.db
      .insert(schema.machines)
      .values({
        orgId: f.org.id,
        kind: "managed",
        dedicatedAgentId: crypto.randomUUID(),
        name: `Dedicated ${index}`,
        lastSeenAt: new Date(),
      })
      .returning();
    if (!machine) throw new Error("no machine");
    ids.push(machine.id);
  }
  const { launcher, stopped } = fakeLauncher();
  launcher.running = () => true;

  const result = await reconcileServerSandboxes({ db: f.db, launcher, idleMs: 0 }, 2);
  expect(result.errors).toEqual([]);
  expect(stopped.sort()).toEqual(ids.sort());
});
