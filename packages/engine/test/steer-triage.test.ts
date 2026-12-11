import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  createAgent,
  createJobHandlers,
  ELSEWHERE_SURE,
  isMessageForSomeoneElse,
  type Judge,
  type JudgeAnswer,
  type JudgeRequest,
  type OutboxJob,
  openDm,
  postPersonMessage,
  type RouterStrategy,
  setWorkspaceBusyMessageMode,
  stopChecksSettled,
} from "../src";
import { markTriage, TRIAGE_GRACE_MS, takeInbox, unreadNow } from "../src/run-inbox";
import { type AgentRun, addRunStep } from "../src/runs";
import { ROUTE_RELEASED_JOB } from "../src/steering";
import { answerSteering, type Fixture, setup } from "./fixtures";

/**
 * Narrow shared-channel release check (`isMessageForSomeoneElse`, docs/adr/doug-0091-steer-like-lab.md):
 * only unmentioned messages in multi-person channels consult the judge. DMs, `@mentions`, quotes of the agent,
 * and `steer: "now"` never call the judge.
 */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

/** A judge that answers `steer_elsewhere` with `noul` and records every request it received. */
function asking(noul: number | undefined) {
  const seen: JudgeRequest[] = [];
  const judge: Judge = {
    name: "fake",
    ask: async (request): Promise<Record<string, JudgeAnswer>> => {
      seen.push(request);
      return noul !== undefined ? { elsewhere: { noul } } : {};
    },
  };
  return { judge, seen };
}

describe("isMessageForSomeoneElse", () => {
  const input = {
    orgId: "o",
    text: "Maria, viu o e-mail do cliente?",
    agentName: "Dev",
    task: "Relatório de outubro",
    fromAsker: true,
  };

  test("returns true only when noul meets ELSEWHERE_SURE, with task and writer context", async () => {
    const sure = asking(ELSEWHERE_SURE + 0.05);
    expect(await isMessageForSomeoneElse(sure.judge, input)).toBe(true);
    expect(sure.seen[0]).toMatchObject({
      kind: "steer_elsewhere",
      state: {
        agent: "Dev",
        task_in_progress: "Relatório de outubro",
        written_by: "the person who asked for the task",
        message: "Maria, viu o e-mail do cliente?",
      },
    });
    const question = sure.seen[0]?.questions.elsewhere as { type: string };
    expect(question.type).toBe("noul");

    const unsure = asking(ELSEWHERE_SURE - 0.05);
    expect(await isMessageForSomeoneElse(unsure.judge, input)).toBe(false);
    expect(await isMessageForSomeoneElse(asking(undefined).judge, input)).toBe(false);
  });

  test("without the task it says the agent is at work; blank text asks nothing", async () => {
    const bare = asking(0.9);
    expect(await isMessageForSomeoneElse(bare.judge, { ...input, task: null, fromAsker: false })).toBe(true);
    expect(bare.seen[0]?.state).toEqual({
      agent: "Dev",
      agent_is_working_on_a_task: true,
      written_by: "someone else in the channel",
      message: "Maria, viu o e-mail do cliente?",
    });
    const none = asking(1);
    expect(await isMessageForSomeoneElse(none.judge, { ...input, text: "   " })).toBe(false);
    expect(none.seen).toHaveLength(0);
  });
});

describe("a message sent while the agent works", () => {
  const deps = () => ({ db: f.db, pubsub: f.pubsub });
  const runs = () => f.db.select().from(schema.agentRuns);
  const runById = async (id: string) => (await runs()).find((r) => r.id === id);

  /** Judge returning true (elsewhere) for messages in `elsewhere` set, false for everything else. */
  const elsewhereJudge = (messages: Set<string>): Judge => ({
    name: "fake",
    ask: async (request): Promise<Record<string, JudgeAnswer>> =>
      request.kind === "steer_elsewhere"
        ? { elsewhere: { noul: messages.has(String(request.state.message)) ? 0.92 : 0.1 } }
        : {},
  });

  async function working(brain: "model" | "claude_code" = "model", tool: string | null = "run_code") {
    f = await setup();
    const question = await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, {
      body: "@dev monta o relatório de outubro",
    });
    const [run] = await runs();
    if (!run) throw new Error("no run");
    await f.db
      .update(schema.agentRuns)
      .set({ status: "running", ...(brain === "model" ? {} : { brain }) })
      .where(eq(schema.agentRuns.id, run.id));
    if (tool) await addRunStep(f.db, run, "tool_call", { toolUseId: "c-1", name: tool, input: {} });
    return { run, threadId: question.id };
  }

  async function send(threadId: string, body: string, judge: Judge, extra: { replyTo?: string; steer?: "now" } = {}) {
    const sent = await postPersonMessage({ ...deps(), judge }, f.owner.id, f.org.id, f.general.id, {
      body,
      threadId,
      ...extra,
    });
    await stopChecksSettled();
    return sent;
  }

  test("in a channel, a line for someone else never reaches the task: the router decides who answers it", async () => {
    const { run, threadId } = await working();
    const events = f.listen(f.general.id);
    const body = "Maria, você viu o e-mail do cliente?";
    const sent = await send(threadId, body, elsewhereJudge(new Set([body])));
    const kept = (await runById(run.id)) as AgentRun;
    expect(kept.pendingMessageIds).not.toContain(sent.id);
    expect(kept.afterMessageIds).toEqual([]);
    expect(await takeInbox(f.db, run.id)).toEqual([]);
    const [stored] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, sent.id));
    expect(stored?.meta.steeredRunIds).toBeUndefined();
    expect(stored?.meta.triage).toBeUndefined();
    expect(events.filter((e) => e.type === "agent.run.released")).toEqual([
      expect.objectContaining({
        type: "agent.run.released",
        channelId: f.general.id,
        agentId: f.agent.id,
        runId: run.id,
        messageId: sent.id,
      }),
    ]);
    const asked: unknown[] = [];
    const strategy: RouterStrategy = {
      name: "jev",
      async decide(decision) {
        asked.push(decision);
        return { agents: [] };
      },
    };
    const handlers = createJobHandlers({
      ...f.jobDeps,
      router: { enabled: true, model: "claude-haiku-5-5", strategy },
    });
    const [job] = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, ROUTE_RELEASED_JOB));
    expect(job?.payload).toEqual({ messageId: sent.id, agentId: f.agent.id });
    await handlers[ROUTE_RELEASED_JOB]?.(job as OutboxJob, { finalAttempt: false });
    for (const decision of asked as { candidates: { agentId: string }[] }[])
      expect(decision.candidates.map((c) => c.agentId)).not.toContain(f.agent.id);
    expect(events.some((e) => e.type === "message.routed" && e.messageId === sent.id)).toBe(true);
    expect((await runById(run.id))?.pendingMessageIds).not.toContain(sent.id);
    expect((await runById(run.id))?.status).toBe("running");
  });

  test("in queue mode, a line for someone else in a shared channel is released from after_message_ids too", async () => {
    const { run, threadId } = await working();
    await setWorkspaceBusyMessageMode(f.db, f.owner.id, f.org.id, "queue");
    const body = "Maria, viu o e-mail?";
    const sent = await send(threadId, body, elsewhereJudge(new Set([body])));
    const kept = (await runById(run.id)) as AgentRun;
    expect(kept.pendingMessageIds).not.toContain(sent.id);
    expect(kept.afterMessageIds).not.toContain(sent.id);
    const [stored] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, sent.id));
    expect(stored?.meta.steeredRunIds).toBeUndefined();
    const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, ROUTE_RELEASED_JOB));
    expect(jobs.some((j) => j.payload.messageId === sent.id)).toBe(true);
  });

  test("for someone else: only an agent the message speaks to answers it, never the best placed nor one by rule", async () => {
    const { run, threadId } = await working();
    const other = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Sofia", handle: "sofia" },
      { model: "claude-sonnet-5-5" },
    );
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: other.id });
    const body = "Maria, te mandei a proposta por e-mail";
    const sent = await send(threadId, body, elsewhereJudge(new Set([body])));
    const strategy: RouterStrategy = {
      name: "jev",
      decide: async () => ({
        agents: [{ agentId: other.id, score: 0.7 }],
        needsAgent: 0.56,
        best: { agentId: other.id, confidence: 0.66 },
      }),
    };
    const handlers = createJobHandlers({
      ...f.jobDeps,
      router: { enabled: true, model: "claude-haiku-5-5", strategy },
    });
    const [job] = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, ROUTE_RELEASED_JOB));
    await handlers[ROUTE_RELEASED_JOB]?.(job as OutboxJob, { finalAttempt: false });
    const [decision] = await f.db
      .select()
      .from(schema.routingDecisions)
      .where(eq(schema.routingDecisions.messageId, sent.id));
    expect(decision?.selectedAgentIds).toEqual([]);
    expect((await runs()).filter((r) => r.agentId === other.id)).toEqual([]);
    expect((await runById(run.id))?.pendingMessageIds).not.toContain(sent.id);

    const toSofia = "Sofia, vê esse erro de login quando puder";
    const named = await send(threadId, toSofia, elsewhereJudge(new Set([toSofia])));
    const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, ROUTE_RELEASED_JOB));
    const next = jobs.find((j) => j.payload.messageId === named.id);
    await handlers[ROUTE_RELEASED_JOB]?.(next as OutboxJob, { finalAttempt: false });
    const [routed] = await f.db
      .select()
      .from(schema.routingDecisions)
      .where(eq(schema.routingDecisions.messageId, named.id));
    expect(routed?.selectedAgentIds).toEqual([other.id]);
  });

  test("a line for the agent, or one the judge isn't sure of, stays in the task as before", async () => {
    const { run, threadId } = await working();
    const body = "Maria, depois confere o que o Dev achou";
    const unsure = asking(ELSEWHERE_SURE - 0.1);
    const sent = await send(threadId, body, unsure.judge);
    expect((await runById(run.id))?.pendingMessageIds).toContain(sent.id);
    const [stored] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, sent.id));
    expect(stored?.meta.steeredRunIds).toEqual([run.id]);
    expect(stored?.meta.triage).toBeUndefined();
  });

  test("zero judge calls in DMs, @mentions, quotes of the agent, and steer: now", async () => {
    const { run, threadId } = await working();
    // 1. @mentioning the agent in a shared channel -> zero judge calls.
    const mention = asking(0.99);
    const sentMention = await send(threadId, "@dev a Maria já mandou o arquivo?", mention.judge);
    expect((await runById(run.id))?.pendingMessageIds).toContain(sentMention.id);
    expect(mention.seen).toHaveLength(0);

    // 2. Quoting the agent's own message in a shared channel -> zero judge calls.
    const [agentMsg] = await f.db
      .insert(schema.messages)
      .values({
        orgId: f.org.id,
        channelId: f.general.id,
        threadId,
        authorType: "agent",
        authorAgentId: f.agent.id,
        agentRunId: run.id,
        body: "Começando o relatório.",
      })
      .returning();
    if (!agentMsg) throw new Error("missing agent msg");
    const quoted = asking(0.99);
    const sentQuote = await send(threadId, "usa os números de setembro", quoted.judge, { replyTo: agentMsg.id });
    expect((await runById(run.id))?.pendingMessageIds).toContain(sentQuote.id);
    expect(quoted.seen).toHaveLength(0);

    // 3. steer: "now" in a shared channel -> zero judge calls.
    const urgent = asking(0.99);
    const sentNow = await send(threadId, "troca pra setembro", urgent.judge, { steer: "now" });
    expect((await runById(run.id))?.pendingMessageIds).toContain(sentNow.id);
    expect(urgent.seen).toHaveLength(0);

    // 4. A DM with the agent -> zero judge calls.
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    await postPersonMessage(deps(), f.owner.id, f.org.id, dm.id, { body: "monta o relatório de outubro" });
    const dmRun = (await runs()).find((r) => r.channelId === dm.id);
    if (!dmRun) throw new Error("no run");
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, dmRun.id));
    const inDm = asking(0.99);
    const sentInDm = await postPersonMessage({ ...deps(), judge: inDm.judge }, f.owner.id, f.org.id, dm.id, {
      body: "Maria, viu isso?",
    });
    await stopChecksSettled();
    expect((await runById(dmRun.id))?.pendingMessageIds).toContain(sentInDm.id);
    expect(inDm.seen).toHaveLength(0);
  });

  test("the run waits a moment for a message under triage, never past the grace, and not at all without one", async () => {
    const { run, threadId } = await working();
    const sent = await send(threadId, "inclui o gráfico por região", elsewhereJudge(new Set()));
    let start = Date.now();
    expect(await unreadNow(f.db, run.id, { awaitTriage: true })).toEqual([sent.id]);
    expect(Date.now() - start).toBeLessThan(TRIAGE_GRACE_MS / 2);
    const message = { id: sent.id, orgId: f.org.id, createdAt: new Date(sent.createdAt) };
    await markTriage(f.db, message, true);
    setTimeout(() => void markTriage(f.db, message, false), 300);
    start = Date.now();
    expect(await takeInbox(f.db, run.id, { awaitTriage: true })).toEqual([sent.id]);
    const waited = Date.now() - start;
    expect(waited).toBeGreaterThanOrEqual(250);
    expect(waited).toBeLessThan(TRIAGE_GRACE_MS + 500);
  });

  test("a computer brain never gets a line for someone else in its turn, but gets lines meant for it immediately", async () => {
    const { run, threadId } = await working("claude_code");
    const delivered: string[] = [];
    const live = answerSteering(f, (await runById(run.id)) as AgentRun, {
      take: async () => {
        const ids = await takeInbox(f.db, run.id);
        delivered.push(...ids);
        return ids;
      },
    });
    live.steerable(async (msgs) => ({ status: "accepted", accepted: msgs.map((m) => m.uuid) }));
    try {
      const other = "João, me manda o link da reunião?";
      const sentOther = await send(threadId, other, elsewhereJudge(new Set([other])));
      expect(delivered).not.toContain(sentOther.id);
      expect((await runById(run.id))?.pendingMessageIds).not.toContain(sentOther.id);

      const forAgent = "inclui o gráfico por região também";
      const sentForAgent = await send(threadId, forAgent, elsewhereJudge(new Set([other])));
      expect(delivered).toContain(sentForAgent.id);
    } finally {
      live.close();
    }
  });
});
