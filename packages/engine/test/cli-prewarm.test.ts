import { afterEach, expect, test } from "bun:test";
import { BRAIN_PREWARM_PROTOCOL } from "@talos/adapters/machine-protocol";
import { eq, schema } from "@talos/db";
import { createCliPrewarm, PREWARM_EVERY_MS, PREWARM_RECENT_MS } from "../src/cli-prewarm";
import { openAgentDm, openPersonAgentDm } from "../src/dms";
import type { MachineHub } from "../src/machine-hub";
import { type Fixture, setup } from "./fixtures";

let f: Fixture | undefined;
afterEach(() => f?.close());

const MACHINE = "0193dddd-0000-7000-8000-000000000001";
const SESSION = "0193aaaa-0000-7000-8000-000000000001";

function fakeHub(protocol = BRAIN_PREWARM_PROTOCOL, online = true) {
  const calls: { machineId: string; request: Record<string, unknown> }[] = [];
  const hub = {
    status: async (machineId: string) => ({ id: machineId, online, protocol }),
    call: async (machineId: string, request: Record<string, unknown>) => {
      calls.push({ machineId, request });
      return { status: "started" };
    },
  } as unknown as Pick<MachineHub, "call" | "status">;
  return { hub, calls };
}

async function session(
  fx: Fixture,
  conversation: string,
  over: Partial<typeof schema.agentCliSessions.$inferInsert> = {},
) {
  await fx.db.insert(schema.agentCliSessions).values({
    id: crypto.randomUUID(),
    orgId: fx.org.id,
    agentId: fx.agent.id,
    conversation,
    brain: "claude_code",
    sessionId: SESSION,
    machineId: MACHINE,
    ...over,
  });
}

test("typing in a DM asks the computer of its agent's session to start it, once a minute", async () => {
  f = await setup();
  const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
  await session(f, dm.id);
  let now = Date.now();
  const { hub, calls } = fakeHub();
  const warm = createCliPrewarm({ db: f.db, hub, now: () => now });
  const where = { orgId: f.org.id, channelId: dm.id, threadId: null };
  expect(await warm.typing(where)).toBe(1);
  expect(calls).toEqual([
    {
      machineId: MACHINE,
      request: { op: "brain.prewarm", agent: { id: f.agent.id, handle: f.agent.handle }, session: SESSION },
    },
  ]);
  // The next frames while they keep typing ask nothing.
  now += 3_000;
  expect(await warm.typing(where)).toBe(0);
  now += PREWARM_EVERY_MS;
  expect(await warm.typing(where)).toBe(1);
  // A reply in a thread of that DM reaches the DM's session too.
  expect(await warm.typing({ ...where, threadId: crypto.randomUUID() })).toBe(1);
});

test("nothing is asked in a shared channel or a DM between agents (someone else may be addressed)", async () => {
  f = await setup();
  const { hub, calls } = fakeHub();
  await session(f, f.general.id);
  expect(
    await createCliPrewarm({ db: f.db, hub }).typing({ orgId: f.org.id, channelId: f.general.id, threadId: null }),
  ).toBe(0);
  const [other] = await f.db
    .insert(schema.agents)
    .values({ orgId: f.org.id, name: "Infra", handle: "infra", model: f.agent.model })
    .returning();
  const between = await openAgentDm(f.db, f.org.id, f.agent.id, other?.id ?? "");
  await session(f, between.id, { sessionId: "0193aaaa-0000-7000-8000-000000000002" });
  expect(
    await createCliPrewarm({ db: f.db, hub }).typing({ orgId: f.org.id, channelId: between.id, threadId: null }),
  ).toBe(0);
  expect(calls).toHaveLength(0);
});

test("nothing is asked of an older runner, a computer that is off, a closed session or another conversation", async () => {
  f = await setup();
  const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
  const where = { orgId: f.org.id, channelId: dm.id, threadId: null };
  await session(f, dm.id);
  for (const [protocol, online] of [
    [BRAIN_PREWARM_PROTOCOL - 1, true],
    [BRAIN_PREWARM_PROTOCOL, false],
  ] as const) {
    const { hub, calls } = fakeHub(protocol, online);
    expect(await createCliPrewarm({ db: f.db, hub }).typing(where)).toBe(0);
    expect(calls).toHaveLength(0);
  }
  const { hub, calls } = fakeHub();
  expect(await createCliPrewarm({ db: f.db, hub }).typing({ ...where, channelId: crypto.randomUUID() })).toBe(0);
  await f.db.update(schema.agentCliSessions).set({ state: "closed" });
  expect(await createCliPrewarm({ db: f.db, hub }).typing(where)).toBe(0);
  await f.db.update(schema.agentCliSessions).set({ state: "live", brain: "codex" });
  expect(await createCliPrewarm({ db: f.db, hub }).typing(where)).toBe(0);
  await f.db.update(schema.agentCliSessions).set({ brain: "claude_code" });
  await f.db.update(schema.agents).set({ archivedAt: new Date() }).where(eq(schema.agents.id, f.agent.id));
  expect(await createCliPrewarm({ db: f.db, hub }).typing(where)).toBe(0);
  expect(calls).toHaveLength(0);
});

test("a person back in the DM the next morning: a session that last answered 14 hours ago is warmed, a 2-day-old not", async () => {
  f = await setup();
  const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
  const where = { orgId: f.org.id, channelId: dm.id, threadId: null };
  await session(f, dm.id, { lastTurnAt: new Date(Date.now() - 14 * 60 * 60_000) });
  const { hub, calls } = fakeHub();
  expect(await createCliPrewarm({ db: f.db, hub }).typing(where)).toBe(1);
  expect(calls).toHaveLength(1);
  await f.db.update(schema.agentCliSessions).set({ lastTurnAt: new Date(Date.now() - PREWARM_RECENT_MS - 60_000) });
  expect(await createCliPrewarm({ db: f.db, hub }).typing(where)).toBe(0);
  expect(calls).toHaveLength(1);
});
