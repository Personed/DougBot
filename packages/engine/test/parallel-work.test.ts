import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  type Judge,
  type JudgeRequest,
  openDm,
  postPersonMessage,
  setWorkspaceBusyMessageMode,
  stopChecksSettled,
} from "../src";
import { activeHere, alongsideHere, siblingRuns } from "../src/parallel-work";
import { othersHere, takeInbox } from "../src/run-inbox";
import { type AgentRun, addRunStep } from "../src/runs";
import { type Fixture, setup } from "./fixtures";

/**
 * Parallel work (docs/adr/doug-0038-parallel-work.md, amended by docs/adr/doug-0091-steer-like-lab.md):
 * automatic judge-triggered parallel forks are removed; messages in steer/queue mode stay with the active run.
 * Deterministic quote-to-sibling routing (`toQuotedSibling` + `moveToSibling`) and sibling context (`alongsideHere`)
 * still operate whenever multiple runs of an agent are active in the same conversation (for instance, a run paused on
 * an approval alongside a fresh run).
 */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

describe("parallel work without automatic judge fork", () => {
  const deps = () => ({ db: f.db, pubsub: f.pubsub });
  const runs = () => f.db.select().from(schema.agentRuns);
  const runById = async (id: string) => (await runs()).find((r) => r.id === id) as AgentRun;

  async function working(ageMs = 120_000) {
    f = await setup();
    const question = await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, {
      body: "@dev monta o relatório de outubro",
    });
    const [run] = await runs();
    if (!run) throw new Error("no run");
    await f.db
      .update(schema.agentRuns)
      .set({ status: "running", startedAt: new Date(Date.now() - ageMs) })
      .where(eq(schema.agentRuns.id, run.id));
    await addRunStep(f.db, run, "tool_call", { toolUseId: "c-1", name: "run_code", input: {} });
    return { run, threadId: question.id };
  }

  test("messages in steer or queue mode never auto-fork a parallel run", async () => {
    const { run, threadId } = await working();
    const asked: JudgeRequest[] = [];
    const judge: Judge = {
      name: "fake",
      ask: async (request) => {
        asked.push(request);
        return { elsewhere: { noul: 0.05 } };
      },
    };
    // In default steer mode: stays in pendingMessageIds of the running task, never forks.
    const steerMsg = await postPersonMessage({ ...deps(), judge }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev pesquisa hotéis em Recife para o evento de março",
      threadId,
    });
    await stopChecksSettled();
    expect(await runs()).toHaveLength(1);
    expect((await runById(run.id)).pendingMessageIds).toContain(steerMsg.id);
    expect((await runById(run.id)).afterMessageIds).toEqual([]);
    expect(asked).toHaveLength(0);

    // In queue mode: goes to afterMessageIds of the running task, never forks.
    await setWorkspaceBusyMessageMode(f.db, f.owner.id, f.org.id, "queue");
    const queueMsg = await postPersonMessage({ ...deps(), judge }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev monta também a lista de convidados",
      threadId,
    });
    await stopChecksSettled();
    expect(await runs()).toHaveLength(1);
    expect((await runById(run.id)).afterMessageIds).toEqual([queueMsg.id]);
    expect(asked).toHaveLength(0);
  });

  test("in a DM too: a new request stays on the active run instead of auto-forking", async () => {
    f = await setup();
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    await postPersonMessage(deps(), f.owner.id, f.org.id, dm.id, { body: "monta o relatório de outubro" });
    const [run] = await runs();
    if (!run) throw new Error("no run");
    await f.db
      .update(schema.agentRuns)
      .set({ status: "running", startedAt: new Date(Date.now() - 120_000) })
      .where(eq(schema.agentRuns.id, run.id));
    await addRunStep(f.db, run, "tool_call", { toolUseId: "c-1", name: "run_code", input: {} });
    const sent = await postPersonMessage(deps(), f.owner.id, f.org.id, dm.id, {
      body: "pesquisa hotéis em Recife para o evento",
    });
    await stopChecksSettled();
    expect(await runs()).toHaveLength(1);
    expect((await runById(run.id)).pendingMessageIds).toContain(sent.id);
  });

  test("deterministic quote-to-sibling routing and alongsideHere work across active sibling runs (steer and queue)", async () => {
    const { run, threadId } = await working();
    // Create a second active sibling run in the same conversation (as happens alongside a held/parallel run).
    const [secondMsg] = await f.db
      .insert(schema.messages)
      .values({
        orgId: f.org.id,
        channelId: f.general.id,
        threadId,
        authorType: "person",
        authorUserId: f.owner.id,
        body: "pesquisa hotéis em Recife para o evento de março",
      })
      .returning();
    if (!secondMsg) throw new Error("missing second trigger");
    const [beside] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: threadId,
        triggerMessageId: secondMsg.id,
        trigger: "mention",
        hop: 0,
        status: "running",
      })
      .returning();
    if (!beside) throw new Error("missing sibling run");

    expect(await activeHere(f.db, run)).toBe(2);
    expect((await siblingRuns(f.db, beside)).map((s) => s.run.id)).toEqual([run.id]);
    expect(await alongsideHere(f.db, beside)).toContain("monta o relatório de outubro");
    expect(await alongsideHere(f.db, run)).toContain("pesquisa hotéis em Recife");
    const read = await othersHere(f.db, run);
    expect(read.held).toBeNull();
    expect(read.runs.map((r) => r.id)).toEqual([beside.id]);
    expect(await alongsideHere(f.db, run, read.runs)).toBe(await alongsideHere(f.db, run));

    // In steer mode: quoting the older run moves the reply from the newest run (`beside`) to `run` with zero judge calls.
    const events = f.listen(f.general.id);
    const silent: JudgeRequest[] = [];
    const judge: Judge = {
      name: "fake",
      ask: async (r) => {
        silent.push(r);
        return {};
      },
    };
    const quoting = await postPersonMessage({ ...deps(), judge }, f.owner.id, f.org.id, f.general.id, {
      body: "esse aqui, usa só as lojas do Nordeste",
      threadId,
      replyTo: threadId,
    });
    await stopChecksSettled();
    expect((await runById(run.id)).pendingMessageIds).toContain(quoting.id);
    expect((await runById(beside.id)).pendingMessageIds).not.toContain(quoting.id);
    const [stored] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, quoting.id));
    expect(stored?.meta.steeredRunIds).toEqual([run.id]);
    expect(events).toContainEqual(
      expect.objectContaining({ type: "agent.run.redispatched", runId: beside.id, newRunId: run.id }),
    );
    expect(silent).toEqual([]);
    expect(await takeInbox(f.db, run.id)).toEqual([quoting.id]);

    // In queue mode: the message initially lands in `beside.afterMessageIds` and moves to `run.afterMessageIds`.
    await setWorkspaceBusyMessageMode(f.db, f.owner.id, f.org.id, "queue");
    const quotingQueued = await postPersonMessage({ ...deps(), judge }, f.owner.id, f.org.id, f.general.id, {
      body: "e inclui o total geral também",
      threadId,
      replyTo: threadId,
    });
    await stopChecksSettled();
    expect((await runById(run.id)).afterMessageIds).toContain(quotingQueued.id);
    expect((await runById(run.id)).pendingMessageIds).not.toContain(quotingQueued.id);
    expect((await runById(beside.id)).afterMessageIds).not.toContain(quotingQueued.id);
    expect(silent).toEqual([]);
  });

  test("alone, a run hears of no other work", async () => {
    const { run } = await working();
    expect(await alongsideHere(f.db, run)).toBeNull();
  });
});
