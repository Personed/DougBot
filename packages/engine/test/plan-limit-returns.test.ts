import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  type Brain,
  type BrainEvent,
  type BrainTurn,
  clearPlanLimits,
  clearProviderFailures,
  createJobHandlers,
  drainOutbox,
  type MachineStatus,
  notePlanLimit,
  planLimitOf,
  postPersonMessage,
  setStandInOrder,
  usageWaitKey,
  wakeOnRoom,
} from "../src";
import { type AccountReturn, accountReturns, failoverAccountIds, firstReturn } from "../src/spill";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * A run at its plan's limit waits for the first of its accounts to have room again, each account with its own reset:
 * never for the reserve it happened to be on last (a Claude account back at 00:20 read as the reserve's 03:00).
 */

let f: Fixture;
afterEach(() => {
  clearPlanLimits();
  clearProviderFailures();
  const fx: Fixture | undefined = f;
  f = undefined as unknown as Fixture;
  return fx?.close();
});

const MACHINE = "0193eeee-0000-4000-8000-00000000c001";
const later = (ms: number) => new Date(Date.now() + ms);
const iso = (ms: number) => later(ms).toISOString();

test("a refusal with no time never erases the reset already seen for that account", () => {
  const now = Date.now();
  const back = now + 3600_000;
  notePlanLimit(MACHINE, "claude_code", new Date(back).toISOString(), now, "a");
  // A failover notes the same limit again with no time.
  notePlanLimit(MACHINE, "claude_code", undefined, now + 1000, "a");
  expect(planLimitOf(MACHINE, "claude_code", "a", null, now + 2000)).toEqual({ until: back });
  // A later refusal that says a time replaces it.
  const sooner = now + 600_000;
  notePlanLimit(MACHINE, "claude_code", new Date(sooner).toISOString(), now + 3000, "a");
  expect(planLimitOf(MACHINE, "claude_code", "a", null, now + 4000)).toEqual({ until: sooner });
  // Once that reset passed, a refusal with no time is an unknown reset again, never the old time.
  notePlanLimit(MACHINE, "claude_code", undefined, sooner + 1000, "a");
  expect(planLimitOf(MACHINE, "claude_code", "a", null, sooner + 2000)).toEqual({ until: null });
});

test("the account that resets first is chosen with its own label, never another's time", () => {
  const now = Date.parse("2026-12-11T23:00:00.000Z");
  const returns: AccountReturn[] = [
    { accountId: "a", kind: "claude_code", label: "Claude", limited: true, resetsAt: "2026-12-12T00:20:00.000Z" },
    {
      accountId: "b",
      kind: "opencode",
      label: "OpenCode Go",
      provider: "opencode",
      limited: true,
      resetsAt: "2026-12-12T03:10:00.000Z",
    },
    // Room now, or a reset already past: neither is a return to wait for.
    { accountId: "c", kind: "codex", label: "ChatGPT", limited: false, resetsAt: null },
    { accountId: "d", kind: "codex", label: "ChatGPT 2", limited: true, resetsAt: "2026-12-11T22:00:00.000Z" },
  ];
  expect(firstReturn(returns, now)).toMatchObject({
    accountId: "a",
    label: "Claude",
    resetsAt: "2026-12-12T00:20:00.000Z",
  });
  expect(firstReturn(returns.slice(1), now)).toMatchObject({ accountId: "b", label: "OpenCode Go" });
  expect(firstReturn([], now)).toBeNull();
});

test("the accounts a run's failovers tried are read back from their keys, on that computer only", () => {
  expect(
    failoverAccountIds(
      [
        `account:${MACHINE}:claude_code:a`,
        `account:${MACHINE}:opencode:b`,
        `account:${MACHINE}:claude_code:own`,
        "account:other-machine:codex:c",
        "api:org:platform:sonnet",
      ],
      MACHINE,
    ),
  ).toEqual(["a", "b"]);
  expect(failoverAccountIds(undefined, MACHINE)).toEqual([]);
});

const statusOf = (id: string): MachineStatus => ({
  id,
  orgId: "org",
  name: "MacBook",
  online: true,
  execAllowed: true,
  os: "darwin",
  protocol: MACHINE_PROTOCOL_VERSION,
  executors: {
    claude: { version: "2.1.318", loggedIn: true },
    codex: { version: "9.9.9" },
    detectedAt: new Date().toISOString(),
  },
});

const full = (resetsAt: string) => ({
  windows: [{ kind: "five_hour", usedPercent: 100, resetsAt }],
  source: "turn",
  at: new Date().toISOString(),
});

/** The agent on its owner's Claude account, with a ChatGPT account and an OpenCode Go key in the same order. */
async function world() {
  f = await setup();
  const fx = f;
  const deps = { db: fx.db, pubsub: fx.pubsub, publicUrl: "https://agentes.chat" };
  const { machineId } = await pairMachine(deps, fx.owner.id, fx.org.id, {
    name: "MacBook",
    hostname: "mac",
    os: "darwin",
    arch: "arm64",
    version: "0.8.0",
    protocol: MACHINE_PROTOCOL_VERSION,
    workspace: "/Users/w/agentes",
    exec: true,
  });
  const ids = { claude: crypto.randomUUID(), gpt: crypto.randomUUID(), go: crypto.randomUUID() };
  const row = { orgId: fx.org.id, machineId, createdBy: fx.owner.id, status: "active" as const, shared: true };
  await fx.db.insert(schema.machineAccounts).values([
    { ...row, id: ids.claude, kind: "claude_code", label: "Claude", createdAt: new Date(1000) },
    { ...row, id: ids.gpt, kind: "codex", label: "ChatGPT", createdAt: new Date(2000) },
    {
      ...row,
      id: ids.go,
      kind: "opencode",
      label: "OpenCode Go",
      provider: "opencode",
      authMethod: "api_key",
      createdAt: new Date(3000),
    },
  ]);
  await fx.db
    .update(schema.agents)
    .set({ machineId, brain: "claude_code", brainModel: "sonnet", brainAccountId: ids.claude })
    .where(eq(schema.agents.id, fx.agent.id));
  await setStandInOrder(fx, fx.owner.id, fx.org.id, [ids.claude, ids.gpt]);
  return { fx, machineId, ids };
}

test("each account's reset is read under its own name: a coding plan's beside the Claude account's", async () => {
  const { fx, machineId, ids } = await world();
  const claudeBack = iso(3600_000);
  const goBack = iso(4 * 3600_000);
  await fx.db
    .update(schema.machineAccounts)
    .set({ usage: full(claudeBack) as never })
    .where(eq(schema.machineAccounts.id, ids.claude));
  await fx.db
    .update(schema.machineAccounts)
    .set({ usage: full(goBack) as never })
    .where(eq(schema.machineAccounts.id, ids.go));
  const returns = await accountReturns(fx.db, fx.org.id, machineId, [ids.claude, ids.go, ids.gpt, ids.claude]);
  expect(returns).toEqual([
    { accountId: ids.claude, kind: "claude_code", label: "Claude", limited: true, resetsAt: claudeBack },
    {
      accountId: ids.go,
      kind: "opencode",
      label: "OpenCode Go",
      provider: "opencode",
      limited: true,
      resetsAt: goBack,
    },
    { accountId: ids.gpt, kind: "codex", label: "ChatGPT", limited: false, resetsAt: null },
  ]);
  expect(firstReturn(returns)?.label).toBe("Claude");
});

type Wait = {
  waitKey?: string;
  resetsAt?: string;
  wakeKeys?: string[];
  returnsFirst?: { label: string; kind: string; resetsAt: string };
  plan?: string;
};

test("its own account back first: the run leaves the reserve it moved to, waits for its own reset and wakes on it", async () => {
  const { fx, machineId, ids } = await world();
  const claudeBack = iso(3600_000);
  const reserveBack = iso(4 * 3600_000);
  const seen: BrainTurn[] = [];
  const refuses = (resetsAt: string): BrainEvent[] => [
    { type: "limit", resetsAt },
    { type: "error", code: "plan_limit", message: "You've hit your limit", worked: false },
  ];
  const claude: Brain = {
    kind: "claude_code",
    async *run(turn) {
      seen.push({ ...turn, system: "", messages: [] });
      yield* refuses(claudeBack);
    },
  };
  const codex: Brain = {
    kind: "codex",
    async *run(turn) {
      seen.push({ ...turn, system: "", messages: [] });
      yield* refuses(reserveBack);
    },
  };
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => claude, codex: () => codex },
    machines: { status: async (id) => statusOf(id) },
    planLimitGraceMs: 50,
  });
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
    body: "@dev oi",
  });
  await drainOutbox(fx.db, handlers);

  // Claude refused, the ChatGPT reserve took the turn and refused too.
  expect(seen.map((t) => t.account?.id)).toEqual([ids.claude, ids.gpt]);
  const [run] = await fx.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  const t = (run?.transcript ?? {}) as { accountMove?: unknown; waitingForBrain?: Wait };
  // Left the reserve: its next claim starts on its own account.
  expect(t.accountMove).toBeUndefined();
  const wait = t.waitingForBrain;
  // The Claude account's reset, under its own name, never the reserve's later one.
  expect(wait?.resetsAt).toBe(claudeBack);
  expect(wait?.returnsFirst).toEqual({ label: "Claude", kind: "claude_code", resetsAt: claudeBack });
  expect(wait?.plan).toBe("Claude");
  const claudeKey = usageWaitKey({ code: "plan_limit", machineId, kind: "claude_code", accountId: ids.claude });
  const reserveKey = usageWaitKey({ code: "plan_limit", machineId, kind: "codex", accountId: ids.gpt });
  expect(wait?.waitKey).toBe(claudeKey);
  expect(wait?.wakeKeys).toContain(reserveKey);

  // The Claude account reads room again: the run is woken on it.
  const room = {
    windows: [{ kind: "five_hour", usedPercent: 3, resetsAt: iso(5 * 3600_000) }],
    source: "turn",
    at: iso(1000),
  };
  expect(await wakeOnRoom(fx.db, fx.org.id, machineId, "claude_code", ids.claude, room as never)).toEqual([
    run?.id as string,
  ]);
});

test("the reserve's renewal wakes the run too, though it waits in its own account's line", async () => {
  const { fx, machineId, ids } = await world();
  const seen: BrainTurn[] = [];
  const refuses = (resetsAt: string): BrainEvent[] => [
    { type: "limit", resetsAt },
    { type: "error", code: "plan_limit", message: "You've hit your limit", worked: false },
  ];
  const claude: Brain = {
    kind: "claude_code",
    async *run(turn) {
      seen.push({ ...turn, system: "", messages: [] });
      yield* refuses(iso(4 * 3600_000));
    },
  };
  const codex: Brain = {
    kind: "codex",
    async *run(turn) {
      seen.push({ ...turn, system: "", messages: [] });
      yield* refuses(iso(3600_000));
    },
  };
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { claude_code: () => claude, codex: () => codex },
    machines: { status: async (id) => statusOf(id) },
    planLimitGraceMs: 50,
  });
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
    body: "@dev oi",
  });
  await drainOutbox(fx.db, handlers);
  const [run] = await fx.db.select().from(schema.agentRuns);
  const wait = (run?.transcript as { waitingForBrain?: Wait } | undefined)?.waitingForBrain;
  // The reserve comes back first this time: its time, under its name.
  expect(wait?.returnsFirst).toMatchObject({ label: "ChatGPT", kind: "codex" });
  const room = {
    windows: [{ kind: "five_hour", usedPercent: 3, resetsAt: iso(5 * 3600_000) }],
    source: "turn",
    at: iso(1000),
  };
  expect(await wakeOnRoom(fx.db, fx.org.id, machineId, "codex", ids.gpt, room as never)).toEqual([run?.id as string]);
});
