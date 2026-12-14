import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  type BrainEvent,
  createIssue,
  createJobHandlers,
  drainOutbox,
  pieceOf,
  ROUTINE_SESSION_CAP,
  ROUTINE_STEPS_HEADER,
  routineResumes,
  unwrapCatalogEvent,
} from "../src";
import { cliAgent, post, scriptedCli, statusOf } from "./cli-session-fixtures";
import { type Fixture, setup } from "./fixtures";
import { channelRoutine, fire, minutesFromNow } from "./routine-fixtures";

/**
 * One CLI session per piece of work, across the surfaces (docs/adr/doug-0068-agent-as-cli-session.md, addendum
 * 2026-11-26): a task's session goes on in its conversation and survives a move; a routine binds a new session at each
 * firing (addendum 2026-12-05); anything else stays its conversation's.
 */

let f: Fixture;
afterEach(() => f?.close());

const cli = () => {
  const { brain, seen } = scriptedCli(() => [
    { type: "usage", input: 40, output: 5, source: "plan", model: "claude-sonnet-5-5" },
    { type: "done", text: "ok" },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  return { seen, handlers };
};
const bindings = () => f.db.select().from(schema.agentCliSessions);

test("a task: its session is bound to the task, so a follow-up in its thread resumes it", async () => {
  f = await setup();
  await cliAgent(f);
  const { seen, handlers } = cli();
  const issue = await createIssue({ db: f.db, pubsub: f.pubsub }, { type: "person", userId: f.owner.id }, f.org.id, {
    title: "Relatório da semana",
  });
  const root = await post(f, "Tarefa: relatório da semana");
  await f.db.update(schema.issues).set({ threadRootId: root.id }).where(eq(schema.issues.id, issue.id));
  await drainOutbox(f.db, handlers);

  await post(f, "@dev começa por favor", root.id);
  await drainOutbox(f.db, handlers);
  await post(f, "@dev o cliente pediu um ajuste", root.id);
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(2);
  expect(seen[1]?.session).toMatchObject({ id: seen[0]?.session?.id, resume: true });
  const [bound] = await bindings();
  expect(bound?.conversation).toBe(issue.id);
});

/** A CLI whose turns report `maxContext` (the largest context one call read). */
const sizedCli = (maxContext: number) => {
  const { brain, seen } = scriptedCli(() => [
    {
      type: "usage",
      input: maxContext * 4,
      output: 5,
      source: "plan",
      model: "claude-sonnet-5-5",
      calls: 4,
      maxContext,
    },
    { type: "done", text: "ok" },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  return { seen, handlers };
};

test("a routine below the cap: the next firing resumes the last firing's session (doug-0068 addendum 2026-12-06)", async () => {
  f = await setup();
  await cliAgent(f);
  const { seen, handlers } = sizedCli(ROUTINE_SESSION_CAP - 13_000);
  const routine = await channelRoutine(f);
  await fire(f, routine.id, minutesFromNow(-2), "manual");
  await drainOutbox(f.db, handlers);
  await fire(f, routine.id, minutesFromNow(-1), "manual");
  await drainOutbox(f.db, handlers);
  expect(seen.length).toBeGreaterThanOrEqual(2);
  const first = seen[0]?.session;
  const last = seen.at(-1)?.session;
  expect(first?.resume).toBe(false);
  expect(last).toMatchObject({ id: first?.id, resume: true });
  expect((seen.at(-1) as { cliSession?: boolean }).cliSession).toBe(true);
  const bound = (await bindings()).find((b) => b.conversation === routine.id);
  expect(bound?.sessionId).toBe(first?.id);
});

test("a routine past the cap: the next firing starts a new session, told the last firing's steps", async () => {
  f = await setup();
  await cliAgent(f);
  const { seen, handlers } = sizedCli(ROUTINE_SESSION_CAP + 1_000);
  const routine = await channelRoutine(f);
  await fire(f, routine.id, minutesFromNow(-2), "manual");
  await drainOutbox(f.db, handlers);
  // The command the first firing ran through the bridge, as the Tool Gateway records it.
  const [firstRun] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
  if (!firstRun) throw new Error("no run");
  await f.db.insert(schema.agentRunSteps).values([
    {
      orgId: f.org.id,
      runId: firstRun.id,
      seq: 100,
      kind: "tool_call",
      data: { name: "Bash", toolUseId: "t1", builtIn: true, input: { command: "ls /srv/relatorios/semana" } },
    },
    { orgId: f.org.id, runId: firstRun.id, seq: 101, kind: "tool_result", data: { name: "Bash", toolUseId: "t1" } },
  ]);
  await fire(f, routine.id, minutesFromNow(-1), "manual");
  await drainOutbox(f.db, handlers);
  expect(seen.length).toBeGreaterThanOrEqual(2);
  const first = seen[0];
  const last = seen.at(-1);
  expect(first?.session?.resume).toBe(false);
  expect(last?.session?.resume).toBe(false);
  expect(last?.session?.id).not.toBe(first?.session?.id);
  // The first firing had nothing before it; the new session reads what the last one ran.
  expect(first?.handoff ?? "").not.toContain(ROUTINE_STEPS_HEADER);
  expect(last?.handoff).toContain(ROUTINE_STEPS_HEADER);
  expect(last?.handoff).toContain("$ ls /srv/relatorios/semana (completed)");
  const bound = (await bindings()).find((b) => b.conversation === routine.id);
  expect(bound?.sessionId).toBe(last?.session?.id);
});

test("routineResumes: only a known size under the cap", () => {
  expect(routineResumes(null)).toBe(false);
  expect(routineResumes(ROUTINE_SESSION_CAP - 1)).toBe(true);
  expect(routineResumes(ROUTINE_SESSION_CAP)).toBe(false);
});

test("a conversation still resumes its session from one message to the next", async () => {
  f = await setup();
  await cliAgent(f);
  const { seen, handlers } = cli();
  await post(f, "@dev oi, tudo bem?");
  await drainOutbox(f.db, handlers);
  await post(f, "@dev e o relatório?");
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(2);
  expect(seen[1]?.session).toMatchObject({ id: seen[0]?.session?.id, resume: true });
});

/**
 * Ten firings of a routine through a CLI that keeps what each session read, in production's measured shape
 * (docs/adr/doug-0068 addenda 2026-12-05 and 2026-12-06): every call reads the system text and tools (`BASE`, ~47k
 * on a new session's calls), the session's history and the turn; each firing adds ~1.6k tokens of results and
 * answers; a new session makes 6 calls (it finds its way again), a resumed one 4. "Cold" is what a call reads past
 * the session's cached prefix: all of a new session's first call, then only what came since.
 * Front A (a session per firing) is the same run with every size reported over the cap.
 */
async function tenFirings(policy: "per-firing" | "cap") {
  f = await setup();
  await cliAgent(f);
  const BASE = 45_000;
  const GROWTH = 1600;
  const read = new Map<string, number>();
  const firings: { input: number; calls: number; cold: number; resumed: boolean }[] = [];
  const tokens = (text: string | undefined) => Math.ceil((text?.length ?? 0) / 4);
  const { brain } = scriptedCli((_n, turn) => {
    const id = turn.session?.id ?? "none";
    const t = turn as typeof turn & { thisTurn?: string };
    const resumed = turn.session?.resume === true;
    const history = resumed ? (read.get(id) ?? 0) : 0;
    const sent = tokens(turn.system) + tokens(t.thisTurn) + tokens(turn.messages.map((m) => m.content).join(""));
    const calls = resumed ? 4 : 6;
    let input = 0;
    let largest = 0;
    for (let call = 0; call < calls; call++) {
      const context = BASE + history + sent + (GROWTH * call) / calls;
      input += context;
      largest = Math.max(largest, context);
    }
    const cold = (resumed ? sent : BASE + sent) + GROWTH;
    firings.push({ input, calls, cold, resumed });
    read.set(id, history + sent + GROWTH);
    const maxContext = policy === "per-firing" ? ROUTINE_SESSION_CAP + largest : Math.round(largest);
    return [
      { type: "usage", input, output: 5, source: "plan", model: "claude-sonnet-5-5", calls, maxContext },
      { type: "done", text: "ok" },
    ];
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const routine = await channelRoutine(f);
  for (let i = 10; i >= 1; i--) {
    await fire(f, routine.id, minutesFromNow(-i), "manual");
    await drainOutbox(f.db, handlers);
  }
  await f.close();
  const sum = (k: "input" | "calls" | "cold") => firings.reduce((a, b) => a + b[k], 0);
  return {
    firings,
    input: sum("input"),
    calls: sum("calls"),
    cold: sum("cold"),
    resumed: firings.filter((x) => x.resumed).length,
  };
}

test("ten routine firings: a session per firing (front A) against resuming under the cap", async () => {
  const a = await tenFirings("per-firing");
  const e = await tenFirings("cap");
  for (const [name, r] of [
    ["A, per firing", a],
    ["E, cap", e],
  ] as const)
    console.log(
      `routine x10 ${name}: ${r.firings.length} turns, ${r.resumed} resumed, ${r.calls} calls, input ${r.input}, ` +
        `cold ${r.cold}, largest call ${Math.max(...r.firings.map((x) => x.input / x.calls)).toFixed(0)}`,
    );
  expect(a.firings).toHaveLength(10);
  expect(e.firings).toHaveLength(10);
  expect(a.resumed).toBe(0);
  // Under the cap most firings resume: fewer calls, fewer tokens read and far fewer read past the cache.
  expect(e.resumed).toBeGreaterThanOrEqual(7);
  expect(e.calls).toBeLessThan(a.calls);
  expect(e.input).toBeLessThan(a.input);
  expect(e.cold).toBeLessThan(a.cold / 2);
  // And no firing's session grows past the cap by more than one firing.
  for (const x of e.firings) expect(x.input / x.calls).toBeLessThan(ROUTINE_SESSION_CAP + 6_000);
});

test("pieceOf: a routine's brief or call, a task's ids, else the conversation", async () => {
  f = await setup();
  const run = { orgId: f.org.id, channelId: f.general.id, issueId: null };
  const routineId = crypto.randomUUID();
  expect(
    await pieceOf(f.db, run, f.general.id, {
      routineBrief: { routineId, routineRunId: crypto.randomUUID(), deliverTo: { channelId: f.general.id } },
    }),
  ).toEqual({ kind: "routine", id: routineId });
  expect(await pieceOf(f.db, run, f.general.id, { routine: { id: routineId, name: "x" } })).toEqual({
    kind: "routine",
    id: routineId,
  });
  const issueId = crypto.randomUUID();
  expect(await pieceOf(f.db, run, f.general.id, { issueId })).toEqual({ kind: "task", id: issueId });
  expect(await pieceOf(f.db, { ...run, issueId }, f.general.id, {})).toEqual({ kind: "task", id: issueId });
  expect(await pieceOf(f.db, run, f.general.id, {})).toEqual({ kind: "conversation", id: f.general.id });
});

test("the apps read a catalog call as the tool it called; searches and waits aren't shown", () => {
  const call = (name: string, input: unknown): BrainEvent => ({
    type: "tool_call",
    id: "t",
    name,
    input,
    executed: { content: "ok" },
  });
  expect(unwrapCatalogEvent(call("tool_call", { name: "create_issue", arguments: { title: "x" } }))).toMatchObject({
    name: "create_issue",
    input: { title: "x" },
  });
  expect(unwrapCatalogEvent(call("send_message", { to: "@nino", text: "fotos?" }))).toMatchObject({
    name: "ask_agent",
    input: { agent: "@nino", question: "fotos?" },
  });
  expect(unwrapCatalogEvent(call("send_message", { to: "@nino", text: "capas", expect_reply: false }))).toMatchObject({
    name: "tell_agent",
  });
  for (const hidden of ["tool_search", "tool_describe", "await_event"])
    expect(unwrapCatalogEvent(call(hidden, {}))).toBeNull();
  expect(unwrapCatalogEvent({ type: "tool_started", id: "t", name: "tool_call" })).toBeNull();
  expect(unwrapCatalogEvent(call("Bash", { command: "ls" }))).toMatchObject({ name: "Bash" });
});
