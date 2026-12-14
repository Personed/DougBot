import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  createJobHandlers,
  drainOutbox,
  SESSION_IDLE_MS,
  SESSION_MAX_INPUT_TOKENS,
  startSession,
  unloadIdleSessions,
} from "../src";
import { cliAgent, post, scriptedCli, statusOf } from "./cli-session-fixtures";
import { type Fixture, setup } from "./fixtures";

/** One long-lived CLI session per agent and conversation (docs/adr/doug-0068-agent-as-cli-session.md §2). */

let f: Fixture;
afterEach(() => f?.close());

const bindings = () => f.db.select().from(schema.agentCliSessions);

test("on: the conversation's bound session is resumed whatever its size or age; Nova sessão binds a new one", async () => {
  f = await setup();
  const machineId = await cliAgent(f);
  let input = 40;
  const { brain, seen } = scriptedCli(() => [
    { type: "usage", input, output: 5, source: "plan", model: "claude-sonnet-5-5" },
    { type: "done", text: "ok" },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const question = await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  const [first] = await bindings();
  expect(first).toMatchObject({
    orgId: f.org.id,
    agentId: f.agent.id,
    brain: "claude_code",
    sessionId: seen[0]?.session?.id,
    machineId,
    state: "live",
  });

  // A thread opened on the answer goes on in its session, bound to the thread from then on.
  const inThread = async () => (await bindings()).find((b) => b.conversation === question.id);
  // Past the token limit the default path would start fresh: the bound session goes on.
  input = SESSION_MAX_INPUT_TOKENS * 2;
  await post(f, "@dev e agora?", question.id);
  await drainOutbox(f.db, handlers);
  expect(seen[1]?.session).toMatchObject({ id: seen[0]?.session?.id, resume: true });

  // Idle past the hour, and unloaded meanwhile: resumed from disk, live again.
  const stale = new Date(Date.now() - SESSION_IDLE_MS - 1000);
  await f.db.update(schema.agentRuns).set({ finishedAt: stale, updatedAt: stale });
  await f.db.update(schema.agentCliSessions).set({ lastTurnAt: stale });
  expect((await unloadIdleSessions(f.db)).length).toBe(2);
  expect((await inThread())?.state).toBe("unloaded");
  await post(f, "@dev voltei", question.id);
  await drainOutbox(f.db, handlers);
  expect(seen[2]?.session).toMatchObject({ id: seen[0]?.session?.id, resume: true });
  expect((await inThread())?.state).toBe("live");

  // "Nova sessão" in the conversation: a new CLI session, bound in place of the old one.
  await startSession(f.db, f.owner.id, f.org.id, f.general.id);
  await post(f, "@dev assunto novo", question.id);
  await drainOutbox(f.db, handlers);
  expect(seen[3]?.session?.resume).toBe(false);
  expect(seen[3]?.session?.id).not.toBe(seen[0]?.session?.id);
  expect((await inThread())?.sessionId).toBe(seen[3]?.session?.id);
});

test("off: no binding, the default session rules", async () => {
  f = await setup();
  await cliAgent(f, { cliSession: false });
  const { brain, seen } = scriptedCli(() => [{ type: "done", text: "ok" }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(1);
  expect(await bindings()).toEqual([]);
  expect((await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id)))[0]?.cliSession).toBe(false);
});
