import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION, type MachineRequest, type PlanUsage } from "@talos/adapters";
import { and, eq, isNull, schema } from "@talos/db";
import {
  accountFailureKey,
  accountLoginStatus,
  beginAccountLogin,
  ConflictError,
  clearPlanLimits,
  clearProviderFailures,
  ForbiddenError,
  type MachineStatus,
  noteAiLimit,
  notePlanLimit,
  noteProviderFailure,
  planLimitOf,
  providerFailureHeld,
  recheckAiAccount,
  recheckStuckPlans,
  syncMachineAccounts,
  withoutStaleLimit,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * ADR doug-0003, addendum 2026-12-11: an account read as at its limit always has a way out. Signing in to it again
 * (or connecting the same Google account once more) asks the plan again, its owner can ask without signing in
 * ("Verificar de novo"), a limit the engine no longer believes stops showing, and a runner repeating the last reading
 * it holds never puts back what the server dropped.
 */

let f: Fixture | undefined;
afterEach(async () => {
  clearPlanLimits();
  clearProviderFailures();
  await f?.close();
  f = undefined;
});

const G1 = "0193dddd-0000-4000-8000-0000000000c1";
const EMAIL = "joao@example.com";
const HOUR = 3_600_000;

/** A Gemini account read at its limit: Google refused a turn, and its five-hour window is full until later. */
const stuck = (at: string, resetsAt = new Date(Date.now() + 3 * HOUR).toISOString()): PlanUsage => ({
  windows: [{ kind: "five_hour", usedPercent: 100, resetsAt }],
  limited: true,
  models: { "gemini-4-neon-high": { at, until: resetsAt } },
  source: "probe",
  at,
});

async function world() {
  f = await setup();
  const fx = f;
  const { machineId } = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, { name: "Box" });
  await fx.db
    .update(schema.machines)
    .set({
      os: "linux",
      protocol: MACHINE_PROTOCOL_VERSION,
      executors: { antigravity: { version: "1.5.23" }, detectedAt: new Date().toISOString() },
    })
    .where(eq(schema.machines.id, machineId));
  const calls: MachineRequest[] = [];
  const hub = {
    status: async (): Promise<MachineStatus> => ({
      id: machineId,
      orgId: fx.org.id,
      name: "Box",
      online: true,
      execAllowed: true,
      os: "linux",
      protocol: MACHINE_PROTOCOL_VERSION,
      executors: {},
    }),
    call: async (_id: string, req: MachineRequest) => {
      calls.push(req);
      if (req.op === "account" && req.action === "begin") return { url: "https://accounts.google.com/o/oauth2/auth" };
      if (req.op === "account" && req.action === "status")
        return {
          state: "done",
          account: { id: req.loginId, kind: "antigravity", loggedIn: true, email: EMAIL, shared: true },
        };
      return {};
    },
  };
  const deps = { db: fx.db, pubsub: fx.pubsub, hub } as unknown as Parameters<typeof beginAccountLogin>[0];
  await fx.db.insert(schema.machineAccounts).values({
    id: G1,
    orgId: fx.org.id,
    machineId,
    kind: "antigravity",
    label: "Gemini",
    status: "active",
    shared: true,
    email: EMAIL,
    createdBy: fx.owner.id,
    usage: stuck(new Date(Date.now() - 2 * HOUR).toISOString()),
  });
  await fx.db
    .update(schema.agents)
    .set({ machineId, brain: "antigravity", brainAccountId: G1 })
    .where(eq(schema.agents.id, fx.agent.id));
  // Held back everywhere it can be: this process's cache, a refused sign-in's hold, and its open alert.
  notePlanLimit(machineId, "antigravity", new Date(Date.now() + 3 * HOUR).toISOString(), Date.now(), G1);
  noteProviderFailure(accountFailureKey(machineId, "antigravity", G1), "authentication");
  await noteAiLimit({ db: fx.db }, { orgId: fx.org.id, accountId: G1, agentId: fx.agent.id });
  const usageOf = async () =>
    (await fx.db.select().from(schema.machineAccounts).where(eq(schema.machineAccounts.id, G1)))[0]?.usage;
  const openAlerts = async () =>
    fx.db
      .select()
      .from(schema.aiLimitAlerts)
      .where(and(eq(schema.aiLimitAlerts.accountId, G1), isNull(schema.aiLimitAlerts.endedAt)));
  /** Nothing of this process holds it any more: what remains is the stored reading's own full window. */
  const cleared = () =>
    planLimitOf(machineId, "antigravity", G1, null) === null &&
    providerFailureHeld(accountFailureKey(machineId, "antigravity", G1)) === null;
  return { fx, machineId, deps, calls, usageOf, openAlerts, cleared };
}

test("signing in again to a Gemini account at its limit asks the plan again", async () => {
  const { fx, machineId, deps, calls, usageOf, openAlerts, cleared } = await world();
  expect(await openAlerts()).toHaveLength(1);
  expect(cleared()).toBe(false);
  const login = await beginAccountLogin(deps, fx.owner.id, fx.org.id, machineId, "antigravity", G1);
  expect(await accountLoginStatus(deps, fx.owner.id, fx.org.id, machineId, login.loginId)).toMatchObject({
    state: "done",
    account: { id: G1, status: "active" },
  });
  const usage = await usageOf();
  // The refusal and the models' own limits go; the full window, a reading with its reset, stays.
  expect(usage?.limited).toBeUndefined();
  expect(usage?.models).toBeUndefined();
  expect(usage?.windows).toHaveLength(1);
  expect(await openAlerts()).toEqual([]);
  expect(cleared()).toBe(true);
  // Its computer is asked to read its usage now.
  expect(calls).toContainEqual({ op: "account", action: "list", fresh: [G1] });
});

test("connecting the same Google account again is still refused, and clears the one here", async () => {
  const { fx, machineId, deps, calls, usageOf, openAlerts, cleared } = await world();
  const login = await beginAccountLogin(deps, fx.owner.id, fx.org.id, machineId, "antigravity");
  expect(await accountLoginStatus(deps, fx.owner.id, fx.org.id, machineId, login.loginId)).toMatchObject({
    state: "failed",
    duplicate: { label: "Gemini", account: { id: G1, status: "active" } },
  });
  expect((await usageOf())?.limited).toBeUndefined();
  expect(await openAlerts()).toEqual([]);
  expect(cleared()).toBe(true);
  expect(calls).toContainEqual({ op: "account", action: "list", fresh: [G1] });
});

test("Verificar de novo: its owner asks without signing in; nobody else, and never while signed out", async () => {
  const { fx, machineId, deps, usageOf, openAlerts, cleared } = await world();
  const member = await addMember(fx.db, fx.org.id, "member", "bea");
  expect(await recheckAiAccount(deps, member.id, fx.org.id, G1).catch((e) => e)).toBeInstanceOf(ForbiddenError);
  await recheckAiAccount(deps, fx.owner.id, fx.org.id, G1);
  expect((await usageOf())?.limited).toBeUndefined();
  expect(await openAlerts()).toEqual([]);
  expect(cleared()).toBe(true);
  await fx.db.update(schema.machineAccounts).set({ status: "signed_out" }).where(eq(schema.machineAccounts.id, G1));
  expect(await recheckAiAccount(deps, fx.owner.id, fx.org.id, G1).catch((e) => e)).toBeInstanceOf(ConflictError);
  expect(machineId).toBeTruthy();
});

test("a limit the engine no longer believes stops showing on the minute's sweep, and stays gone", async () => {
  const { fx, machineId, deps, usageOf } = await world();
  const now = Date.now();
  const read = new Date(now - 6 * HOUR).toISOString();
  // A refusal with no window full, whose window reset since: the engine already lets turns through.
  const refused: PlanUsage = {
    windows: [{ kind: "five_hour", usedPercent: 40, resetsAt: new Date(now - HOUR).toISOString() }],
    limited: true,
    source: "probe",
    at: read,
  };
  expect(withoutStaleLimit(refused, now)).toEqual({ ...refused, limited: undefined } as unknown as PlanUsage);
  // A full window that never said its reset, read hours ago: what is no longer known goes.
  const weekly = { kind: "seven_day" as const, usedPercent: 60, resetsAt: new Date(now - HOUR).toISOString() };
  const unknown: PlanUsage = {
    windows: [{ kind: "five_hour", usedPercent: 100 }, weekly],
    source: "probe",
    at: read,
  };
  expect(withoutStaleLimit(unknown, now)?.windows).toEqual([weekly]);
  // Still held (a full window with its reset ahead, or a refusal just now): nothing to drop.
  expect(withoutStaleLimit(stuck(read), now)).toBeNull();
  expect(withoutStaleLimit({ ...unknown, at: new Date(now - 60_000).toISOString() }, now)).toBeNull();

  await fx.db.update(schema.machineAccounts).set({ usage: unknown }).where(eq(schema.machineAccounts.id, G1));
  await recheckStuckPlans({ db: fx.db, hub: deps.hub }, now);
  const swept = await usageOf();
  expect(swept?.windows).toEqual([weekly]);
  // The runner, unable to read the plan again, repeats the reading it holds: nothing new, nothing put back.
  await syncMachineAccounts({ db: fx.db, pubsub: fx.pubsub }, fx.org.id, machineId, [
    { id: G1, kind: "antigravity", loggedIn: true, email: EMAIL, shared: true, usage: unknown },
  ]);
  expect((await usageOf())?.windows).toEqual([weekly]);
  // A newer reading is kept as said.
  const later = { ...unknown, at: new Date(now).toISOString() };
  await syncMachineAccounts({ db: fx.db, pubsub: fx.pubsub }, fx.org.id, machineId, [
    { id: G1, kind: "antigravity", loggedIn: true, email: EMAIL, shared: true, usage: later },
  ]);
  expect((await usageOf())?.windows).toEqual(later.windows);
});
