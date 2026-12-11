import { afterEach, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import {
  CONVERSATION_SESSION_CAP,
  conversationResumes,
  createJobHandlers,
  decideApproval,
  drainOutbox,
  executeToolForRun,
  grantScopes,
  IN_PROGRESS_HEADER,
  listApprovals,
  SESSION_CAP_NOTE,
  SUMMARY_HEADER,
} from "../src";
import { cliAgent, post, scriptedCli, statusOf } from "./cli-session-fixtures";
import { type Fixture, setup } from "./fixtures";
import { ALL_GITHUB_SCOPES, fakeGithub } from "./tool-fixtures";

/**
 * A conversation's session up to a cap (docs/adr/doug-0068-agent-as-cli-session.md, addendum 2026-12-06): a DM, a
 * mention's thread, a task's or a file's conversation resumes its session while it holds less than
 * `CONVERSATION_SESSION_CAP`; past it the next run starts a new one with a handoff. A run is never cut in the middle.
 */

let f: Fixture;
afterEach(() => f?.close());

/** A CLI whose turns report `maxContext` (the largest context one call read). */
const sizedCli = (maxContext: number) => {
  const { brain, seen } = scriptedCli(() => [
    {
      type: "usage",
      input: maxContext * 3,
      output: 5,
      source: "plan",
      model: "claude-sonnet-5-5",
      calls: 3,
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

const handoffSteps = async () =>
  (await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.kind, "context")))
    .map((s) => (s.data as { sessionHandoff?: { reason?: string } }).sessionHandoff)
    .filter((h) => h !== undefined);

test("conversationResumes: under the cap, or of unknown size", () => {
  expect(conversationResumes(null)).toBe(true);
  expect(conversationResumes(CONVERSATION_SESSION_CAP - 1)).toBe(true);
  expect(conversationResumes(CONVERSATION_SESSION_CAP)).toBe(false);
});

test("below the cap a conversation resumes its session", async () => {
  f = await setup();
  await cliAgent(f);
  const { seen, handlers } = sizedCli(CONVERSATION_SESSION_CAP - 10_000);
  await post(f, "@dev oi, tudo bem?");
  await drainOutbox(f.db, handlers);
  await post(f, "@dev e o relatório?");
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(2);
  expect(seen[1]?.session).toMatchObject({ id: seen[0]?.session?.id, resume: true });
  expect(seen[1]?.handoff).toBeUndefined();
});

test("past the cap the next run starts a new session, handed the summary, the work in progress and the messages", async () => {
  f = await setup();
  await cliAgent(f);
  const { seen, handlers } = sizedCli(CONVERSATION_SESSION_CAP + 1_000);
  const root = await post(f, "@dev prepara o relatório de vendas de novembro");
  await drainOutbox(f.db, handlers);
  // What the first run left: a goal it set, and the thread's saved summary.
  const [first] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
  if (!first) throw new Error("no run");
  await f.db
    .update(schema.agentRuns)
    .set({
      transcript: {
        ...(first.transcript as Record<string, unknown>),
        goal: { goal: "Relatório de vendas de novembro", doneWhen: ["planilha salva no Drive"] },
      },
    })
    .where(eq(schema.agentRuns.id, first.id));
  await f.db.insert(schema.contextItems).values({
    orgId: f.org.id,
    kind: "thread_summary",
    scopeType: "thread",
    scopeId: first.threadRootId,
    title: "Relatório",
    content: "Pediram o relatório de vendas de novembro; faltam os números do Sul.",
    sourceIds: [],
    channelIds: [f.general.id],
    trust: "high",
  });

  await post(f, "@dev e os números do Sul?", root.id);
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(2);
  expect(seen[1]?.session?.resume).toBe(false);
  expect(seen[1]?.session?.id).not.toBe(seen[0]?.session?.id);
  const handoff = seen[1]?.handoff ?? "";
  expect(handoff).toContain(SESSION_CAP_NOTE);
  expect(handoff).toContain(SUMMARY_HEADER);
  expect(handoff).toContain("faltam os números do Sul");
  expect(handoff).toContain(IN_PROGRESS_HEADER);
  expect(handoff).toContain("Relatório de vendas de novembro; done when: planilha salva no Drive");
  expect(handoff).toContain("prepara o relatório de vendas de novembro");
  expect((await handoffSteps()).map((h) => h?.reason)).toContain("session_cap");
  // The conversation's binding follows the new session.
  const bound = await f.db
    .select()
    .from(schema.agentCliSessions)
    .where(and(eq(schema.agentCliSessions.orgId, f.org.id), eq(schema.agentCliSessions.agentId, f.agent.id)));
  expect(bound.map((b) => b.sessionId)).toContain(seen[1]?.session?.id ?? "none");
});

test("an agent outside the CLI session mode is capped the same way", async () => {
  f = await setup();
  await cliAgent(f, { cliSession: false });
  const { seen, handlers } = sizedCli(CONVERSATION_SESSION_CAP + 1_000);
  await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  await post(f, "@dev e agora?");
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(2);
  expect(seen[1]?.session?.resume).toBe(false);
  expect(seen[1]?.session?.id).not.toBe(seen[0]?.session?.id);
  expect(seen[1]?.handoff).toContain(SESSION_CAP_NOTE);
});

test("a long run past the cap is never cut in the middle: its pause resumes the same session", async () => {
  const gh = fakeGithub();
  f = await setup({ toolSources: [gh.source] });
  await grantScopes(f.db, f.org.id, f.agent.id, ALL_GITHUB_SCOPES);
  const machineId = await cliAgent(f);
  const { brain, seen } = scriptedCli(async function* (n, turn) {
    if (n === 0) {
      const result = await executeToolForRun(
        f.jobDeps,
        { orgId: turn.orgId, agentId: turn.agentId, runId: turn.runId, machineId },
        {
          id: "call-1",
          name: "github_merge_pr",
          input: { repo: "acme/app", pr: 42, why: "CI passed on the PR and it was reviewed: merging ships the fix." },
        },
      );
      yield { type: "tool_call", id: "call-1", name: "github_merge_pr", input: {}, executed: result };
      yield {
        type: "usage",
        input: 900_000,
        output: 2,
        source: "plan",
        calls: 6,
        maxContext: CONVERSATION_SESSION_CAP * 3,
      };
      yield { type: "done", text: "Pedi aprovação para o merge." };
      return;
    }
    yield { type: "done", text: "Merge feito." };
  });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev faz o merge do PR 42");
  await drainOutbox(f.db, handlers);
  const [approval] = await listApprovals(f.db, f.owner.id, f.org.id, { status: "pending" });
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, approval?.id ?? "", {
    decision: "approve",
  });
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(2);
  expect(seen[1]?.session).toMatchObject({ id: seen[0]?.session?.id, resume: true });
  expect(seen[1]?.handoff).toBeUndefined();
});

/**
 * Twenty messages of one conversation through a CLI that keeps what each session read, in production's measured shape
 * (14 days of interactive computer turns, doug-0068 addendum 2026-12-06): every call reads the system text and tools
 * (`BASE`), the session's history and the turn; a run adds ~7.6k tokens (p50); a resumed session makes 3 calls, a new
 * one 4 (it finds its place again), and a new session after a cut reads an 8k-token handoff. A call's time is the
 * measured p50 for its context (3.8 s under 100k, 5.4 s to 140k, 7.3 s past). Claude Code compacts on its own near
 * its window (`NATIVE`), down to `BASE` plus a 20k summary. "Before" is the same run with every size reported tiny,
 * so the cap never applies.
 */
async function twentyMessages(policy: "before" | "cap") {
  f = await setup();
  await cliAgent(f);
  const BASE = 45_000;
  const GROWTH = 7_600;
  const HANDOFF = 8_000;
  const NATIVE = 160_000;
  const read = new Map<string, number>();
  const turns: { input: number; calls: number; ms: number; largest: number; resumed: boolean }[] = [];
  const tokens = (text: string | undefined) => Math.ceil((text?.length ?? 0) / 4);
  const msPerCall = (context: number) => (context < 100_000 ? 3_800 : context < 140_000 ? 5_400 : 7_300);
  const { brain } = scriptedCli((_n, turn) => {
    const id = turn.session?.id ?? "none";
    const t = turn as typeof turn & { thisTurn?: string };
    const resumed = turn.session?.resume === true;
    let history = resumed ? (read.get(id) ?? 0) : turn.handoff ? HANDOFF : 0;
    if (BASE + history > NATIVE) history = 20_000;
    const sent = tokens(t.thisTurn) + tokens(turn.messages.map((m) => m.content).join(""));
    const calls = resumed ? 3 : 4;
    let input = 0;
    let largest = 0;
    let ms = 0;
    for (let call = 0; call < calls; call++) {
      const context = BASE + history + sent + (GROWTH * call) / calls;
      input += context;
      ms += msPerCall(context);
      largest = Math.max(largest, context);
    }
    turns.push({ input, calls, ms, largest, resumed });
    read.set(id, history + sent + GROWTH);
    const maxContext = policy === "before" ? 1_000 : Math.round(largest);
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
  for (let i = 1; i <= 20; i++) {
    await post(f, `@dev pedido ${i}: continua o relatório`);
    await drainOutbox(f.db, handlers);
  }
  await f.close();
  const sum = (k: "input" | "calls" | "ms") => turns.reduce((a, b) => a + b[k], 0);
  return {
    turns,
    input: sum("input"),
    calls: sum("calls"),
    ms: sum("ms"),
    largest: Math.max(...turns.map((x) => x.largest)),
    resumed: turns.filter((x) => x.resumed).length,
  };
}

test("twenty messages of one conversation: no cap (before) against the 80k cap", async () => {
  const before = await twentyMessages("before");
  const after = await twentyMessages("cap");
  for (const [name, r] of [
    ["before", before],
    ["cap", after],
  ] as const)
    console.log(
      `conversation x20 ${name}: ${r.turns.length} turns, ${r.resumed} resumed, ${r.calls} calls, input ${r.input}, ` +
        `model time ${(r.ms / 1000).toFixed(1)} s, largest call ${Math.round(r.largest)}`,
    );
  expect(before.turns).toHaveLength(20);
  expect(after.turns).toHaveLength(20);
  expect(before.resumed).toBe(19);
  // Most messages still resume; a few start a session with a handoff.
  expect(after.resumed).toBeGreaterThanOrEqual(14);
  expect(after.input).toBeLessThan(before.input);
  expect(after.ms).toBeLessThan(before.ms);
  // No call reads past the cap by more than one run.
  expect(after.largest).toBeLessThan(CONVERSATION_SESSION_CAP + 20_000);
}, 60_000);
