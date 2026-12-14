import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import {
  CONSULTATION_TTL_MS,
  createAgent,
  createInterruptAgentToolSource,
  enqueue,
  INBOX_JOB,
  INTERRUPT_AGENT_TOOL,
  insertMessage,
  isRunOwnedSolelyBy,
  openAgentDm,
  openDm,
  startOrJoinRun,
  type ToolContext,
} from "../src";
import { SYSTEM_STOP_REASONS, stopOf } from "../src/runs";
import { isCore, presentTools, RARE_TOOLS } from "../src/tools/directory";
import { toolPolicy } from "../src/tools/run-policy";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

async function makeAgent(name: string, handle = name.toLowerCase()) {
  return createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    {
      name,
      handle,
      role: `${name} agent`,
      instructions: `You are ${name}.`,
    },
    { model: f.agent.model },
  );
}

async function runInterrupt(
  callerAgentId: string,
  callerRunId: string,
  channelId: string,
  triggerMessageId: string,
  input: { agent: string; reason?: string },
) {
  const ctx: ToolContext = {
    db: f.db,
    orgId: f.org.id,
    agentId: callerAgentId,
    runId: callerRunId,
    channelId,
    threadRootId: triggerMessageId,
    triggerMessageId,
  };
  const source = createInterruptAgentToolSource({ pubsub: f.pubsub });
  const tool = (await source.tools(ctx)).find((t) => t.name === INTERRUPT_AGENT_TOOL);
  if (!tool) throw new Error("interrupt_agent tool not found");
  return tool.execute(input, ctx);
}

describe("interrupt_agent (ADR doug-0090)", () => {
  test("SYSTEM_STOP_REASONS includes delegator_interrupted and stopOf parses it", () => {
    expect(SYSTEM_STOP_REASONS).toContain("delegator_interrupted");
    expect(stopOf("delegator_interrupted")).toEqual({
      by: "system",
      userId: null,
      agentId: null,
      reason: "delegator_interrupted",
    });
  });

  test("refuses self-interruption and unknown/archived agents", async () => {
    f = await setup({ askAgent: true, reply: () => ({ chunks: ["ok"] }) });
    const msg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "@dev stop",
    });
    const started = await startOrJoinRun(f.db, msg, f.agent.id, "mention");
    const runId = started && "created" in started ? started.created.id : "";

    const selfOut = await runInterrupt(f.agent.id, runId, f.general.id, msg.id, { agent: "@dev" });
    expect(selfOut.isError).toBe(true);
    expect(selfOut.content).toContain("yourself");

    const ghostOut = await runInterrupt(f.agent.id, runId, f.general.id, msg.id, { agent: "@nonexistent" });
    expect(ghostOut.isError).toBe(true);

    const archived = await makeAgent("Old", "old");
    await f.db.update(schema.agents).set({ archivedAt: new Date() }).where(eq(schema.agents.id, archived.id));
    const archivedOut = await runInterrupt(f.agent.id, runId, f.general.id, msg.id, { agent: "@old" });
    expect(archivedOut.isError).toBe(true);
  });

  test("refuses to stop a colleague working on a channel turn, person DM, routine turn, or shared run", async () => {
    f = await setup({ askAgent: true, reply: () => ({ chunks: ["ok"] }) });
    const infra = await makeAgent("Infra");
    const ops = await makeAgent("Ops");

    const callerMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "@dev check",
    });
    const callerStarted = await startOrJoinRun(f.db, callerMsg, f.agent.id, "mention");
    const callerRunId = callerStarted && "created" in callerStarted ? callerStarted.created.id : "";

    // 1. Channel turn
    const chanMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "@infra help in channel",
    });
    const chanStart = await startOrJoinRun(f.db, chanMsg, infra.id, "mention");
    const chanRunId = chanStart && "created" in chanStart ? chanStart.created.id : "";
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, chanRunId));

    const chanRes = await runInterrupt(f.agent.id, callerRunId, f.general.id, callerMsg.id, { agent: "@infra" });
    expect(chanRes.isError).toBe(true);
    const [stillChan] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, chanRunId));
    expect(stillChan?.status).toBe("running");
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, chanRunId));

    // 2. Person DM turn
    const personDm = await openDm(f.db, f.owner.id, f.org.id, { agentId: infra.id });
    const dmMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: personDm.id,
      author: { type: "person", userId: f.owner.id },
      body: "private question",
    });
    const dmStart = await startOrJoinRun(f.db, dmMsg, infra.id, "dm");
    const dmRunId = dmStart && "created" in dmStart ? dmStart.created.id : "";
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, dmRunId));

    const dmRes = await runInterrupt(f.agent.id, callerRunId, f.general.id, callerMsg.id, { agent: "@infra" });
    expect(dmRes.isError).toBe(true);
    const [stillDm] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, dmRunId));
    expect(stillDm?.status).toBe("running");
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, dmRunId));

    // 3. Routine / background turn (even if placed in agents DM)
    const agentsDm = await openAgentDm(f.db, f.org.id, f.agent.id, infra.id);
    const routineTrigger = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: agentsDm.id,
      author: { type: "agent", agentId: f.agent.id, runId: callerRunId, hop: 1 },
      body: "scheduled check",
      meta: { routine: { id: Bun.randomUUIDv7() } },
    });
    const routineStart = await startOrJoinRun(f.db, routineTrigger, infra.id, "dm");
    const routineRunId = routineStart && "created" in routineStart ? routineStart.created.id : "";
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, routineRunId));

    const routineRes = await runInterrupt(f.agent.id, callerRunId, f.general.id, callerMsg.id, { agent: "@infra" });
    expect(routineRes.isError).toBe(true);
    expect(routineRes.content).toContain("routine");
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, routineRunId));

    // 4. Shared run (agents DM triggered by @dev, but also has an open consultation from @ops)
    const devAsk = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: agentsDm.id,
      author: { type: "agent", agentId: f.agent.id, runId: callerRunId, hop: 1 },
      body: "Check deploy",
    });
    const sharedStart = await startOrJoinRun(f.db, devAsk, infra.id, "dm");
    const sharedRunId = sharedStart && "created" in sharedStart ? sharedStart.created.id : "";
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, sharedRunId));
    const opsAsk = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: agentsDm.id,
      author: { type: "agent", agentId: ops.id, runId: null, hop: 1, stretchId: null },
      body: "Check metrics too",
    });
    await f.db.insert(schema.agentConsultations).values({
      id: Bun.randomUUIDv7(),
      orgId: f.org.id,
      askerRunId: callerRunId,
      askerAgentId: ops.id,
      targetAgentId: infra.id,
      channelId: agentsDm.id,
      messageId: opsAsk.id,
      targetRunId: sharedRunId,
      waitId: `async:${Bun.randomUUIDv7()}`,
      question: "Check metrics too",
      chain: [ops.id],
      expiresAt: new Date(Date.now() + CONSULTATION_TTL_MS),
    });

    const [sharedRow] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, sharedRunId));
    if (!sharedRow) throw new Error("expected sharedRow");
    expect(await isRunOwnedSolelyBy(f.db, sharedRow, f.agent.id)).toEqual({ owned: false, reason: "shared_run" });
    const sharedRes = await runInterrupt(f.agent.id, callerRunId, f.general.id, callerMsg.id, { agent: "@infra" });
    expect(sharedRes.isError).toBe(true);
    const [stillShared] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, sharedRunId));
    expect(stillShared?.status).toBe("running");
  });

  test("cancels queued asks first while preserving consult_reply notices and not stopping a non-owned active run", async () => {
    f = await setup({ askAgent: true, reply: () => ({ chunks: ["ok"] }) });
    const infra = await makeAgent("Infra");

    const callerMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "@dev work",
    });
    const callerStart = await startOrJoinRun(f.db, callerMsg, f.agent.id, "mention");
    const callerRunId = callerStart && "created" in callerStart ? callerStart.created.id : "";

    // Infra is currently working on a channel turn (not owned by @dev) and has BOTH a queued consult_reply
    // and a queued ask from @dev in its pendingMessageIds, PLUS a parked ask in outbox (INBOX_JOB).
    const chanMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "@infra busy in channel",
    });
    const activeStart = await startOrJoinRun(f.db, chanMsg, infra.id, "mention");
    const activeRunId = activeStart && "created" in activeStart ? activeStart.created.id : "";

    const dm = await openAgentDm(f.db, f.org.id, f.agent.id, infra.id);
    const queuedAskMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: f.agent.id, runId: callerRunId, hop: 1 },
      body: "Queued ask 1",
    });
    const consultReplyMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: infra.id, runId: null, hop: 1, stretchId: null },
      body: "Reply from another agent",
      meta: { notice: { kind: "consult_reply", text: "Reply from another agent", from: "@ops" } },
    });
    await f.db
      .update(schema.agentRuns)
      .set({ status: "running", pendingMessageIds: [queuedAskMsg.id, consultReplyMsg.id] })
      .where(eq(schema.agentRuns.id, activeRunId));

    const parkedAskMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: f.agent.id, runId: callerRunId, hop: 1 },
      body: "Parked ask 2",
    });
    await enqueue(f.db, {
      orgId: f.org.id,
      kind: INBOX_JOB,
      payload: { messageId: parkedAskMsg.id, agentId: infra.id, trigger: "dm" },
      dedupeKey: `inbox:${parkedAskMsg.id}:${infra.id}`,
    });

    const cQueuedId = Bun.randomUUIDv7();
    const cParkedId = Bun.randomUUIDv7();
    await f.db.insert(schema.agentConsultations).values([
      {
        id: cQueuedId,
        orgId: f.org.id,
        askerRunId: callerRunId,
        askerAgentId: f.agent.id,
        targetAgentId: infra.id,
        channelId: dm.id,
        messageId: queuedAskMsg.id,
        targetRunId: activeRunId,
        waitId: `async:${Bun.randomUUIDv7()}`,
        question: "Queued ask 1",
        chain: [f.agent.id],
        expiresAt: new Date(Date.now() + CONSULTATION_TTL_MS),
      },
      {
        id: cParkedId,
        orgId: f.org.id,
        askerRunId: callerRunId,
        askerAgentId: f.agent.id,
        targetAgentId: infra.id,
        channelId: dm.id,
        messageId: parkedAskMsg.id,
        targetRunId: null,
        waitId: `async:${Bun.randomUUIDv7()}`,
        question: "Parked ask 2",
        chain: [f.agent.id],
        expiresAt: new Date(Date.now() + CONSULTATION_TTL_MS),
      },
    ]);

    const res = await runInterrupt(f.agent.id, callerRunId, f.general.id, callerMsg.id, {
      agent: "@infra",
      reason: "Superseded by new plan",
    });
    expect(res.isError).toBeUndefined();
    expect(res.data).toMatchObject({ cancelledQueued: 2, stoppedRunIds: [], activeRefused: true });

    // Active non-owned run stays running AND its consult_reply notice was preserved in pendingMessageIds!
    const [afterActive] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, activeRunId));
    expect(afterActive?.status).toBe("running");
    expect(afterActive?.pendingMessageIds).toEqual([consultReplyMsg.id]);

    // Parked outbox wake was deleted.
    const remainingInboxJobs = await f.db
      .select()
      .from(schema.outbox)
      .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, INBOX_JOB)));
    expect(remainingInboxJobs).toHaveLength(0);

    // Both consultations closed as failed + reportedAt set (no bounce back).
    const rows = await f.db.select().from(schema.agentConsultations);
    expect(rows).toHaveLength(2);
    for (const r of rows) {
      expect(r.status).toBe("failed");
      expect(r.answer).toBe("interrupted by requester");
      expect(r.reportedAt).toBeInstanceOf(Date);
    }
  });

  test("stops a solely-owned active delegated run without bouncing a failure note back and records agent_interrupted notice", async () => {
    f = await setup({ askAgent: true, reply: () => ({ chunks: ["ok"] }) });
    const infra = await makeAgent("Infra");

    const callerMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "@dev delegate then cancel",
    });
    const callerStart = await startOrJoinRun(f.db, callerMsg, f.agent.id, "mention");
    const callerRunId = callerStart && "created" in callerStart ? callerStart.created.id : "";

    const dm = await openAgentDm(f.db, f.org.id, f.agent.id, infra.id);
    const askMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: f.agent.id, runId: callerRunId, hop: 1 },
      body: "Investigate staging logs",
    });
    const targetStart = await startOrJoinRun(f.db, askMsg, infra.id, "dm");
    const targetRunId = targetStart && "created" in targetStart ? targetStart.created.id : "";
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, targetRunId));

    const consultId = Bun.randomUUIDv7();
    await f.db.insert(schema.agentConsultations).values({
      id: consultId,
      orgId: f.org.id,
      askerRunId: callerRunId,
      askerAgentId: f.agent.id,
      targetAgentId: infra.id,
      channelId: dm.id,
      messageId: askMsg.id,
      targetRunId,
      waitId: `async:${Bun.randomUUIDv7()}`,
      question: "Investigate staging logs",
      chain: [f.agent.id],
      expiresAt: new Date(Date.now() + CONSULTATION_TTL_MS),
    });

    const res = await runInterrupt(f.agent.id, callerRunId, f.general.id, callerMsg.id, {
      agent: "@infra",
      reason: "Root cause already found locally",
    });
    expect(res.isError).toBeUndefined();
    expect(res.data).toMatchObject({ stoppedRunIds: [targetRunId], cancelledQueued: 0 });

    // Target run is canceled with `delegator_interrupted` (enum word, never leaking free-text reason).
    const [stopped] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, targetRunId));
    expect(stopped?.status).toBe("canceled");
    expect(stopped?.error).toBe("delegator_interrupted");

    // No consult_reply error bounced back to caller in #general.
    const generalMsgs = await f.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.orgId, f.org.id), eq(schema.messages.channelId, f.general.id)));
    expect(
      generalMsgs.filter((m) => (m.meta.notice as { kind?: string } | undefined)?.kind === "consult_reply"),
    ).toHaveLength(0);

    // Silent agent_interrupted notice was written in the agents' DM without creating a new run for Infra.
    const dmMsgs = await f.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.orgId, f.org.id), eq(schema.messages.channelId, dm.id)));
    const notice = dmMsgs.find((m) => (m.meta.notice as { kind?: string } | undefined)?.kind === "agent_interrupted");
    expect(notice).toBeDefined();
    expect((notice?.meta.notice as { text?: string } | undefined)?.text).toBe("Root cause already found locally");

    const infraRuns = await f.db
      .select()
      .from(schema.agentRuns)
      .where(and(eq(schema.agentRuns.orgId, f.org.id), eq(schema.agentRuns.agentId, infra.id)));
    expect(infraRuns).toHaveLength(1);
  });

  test("run-policy allows a routine to call interrupt_agent on work it delegated", () => {
    const decision = toolPolicy(
      { kind: "routine", personId: null, brief: null },
      { name: INTERRUPT_AGENT_TOOL, scope: "" },
      "risky",
    );
    expect(decision).toEqual({ action: "allow" });
  });

  test("interrupt_agent lives in RARE_TOOLS (on-demand via find_tools + use_tool) and stops delegated work", async () => {
    expect(RARE_TOOLS.has(INTERRUPT_AGENT_TOOL)).toBe(true);
    expect(isCore({ name: INTERRUPT_AGENT_TOOL, scope: "" })).toBe(false);

    f = await setup({ askAgent: true, toolsOnDemand: true, reply: () => ({ chunks: ["ok"] }) });
    const infra = await makeAgent("Infra");

    const callerMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "@dev stop infra",
    });
    const callerStarted = await startOrJoinRun(f.db, callerMsg, f.agent.id, "mention");
    const callerRunId = callerStarted && "created" in callerStarted ? callerStarted.created.id : "";

    const dm = await openAgentDm(f.db, f.org.id, f.agent.id, infra.id);
    const consultId = Bun.randomUUIDv7();
    const askMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: f.agent.id, runId: callerRunId, hop: 2 },
      body: "Check staging",
      meta: { consultation: { id: consultId, laneKey: `${f.general.id}:${callerMsg.id}` } },
    });
    const infraStart = await startOrJoinRun(f.db, askMsg, infra.id, "dm");
    const targetRunId = infraStart && "created" in infraStart ? infraStart.created.id : "";
    await f.db.insert(schema.agentConsultations).values({
      id: consultId,
      orgId: f.org.id,
      kind: "note",
      askerAgentId: f.agent.id,
      askerRunId: callerRunId,
      targetAgentId: infra.id,
      targetRunId,
      channelId: dm.id,
      messageId: askMsg.id,
      waitId: `async:${Bun.randomUUIDv7()}`,
      question: "Check staging",
      chain: [f.agent.id],
      laneKey: `${f.general.id}:${callerMsg.id}`,
      expiresAt: new Date(Date.now() + CONSULTATION_TTL_MS),
    });

    const ctx: ToolContext = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: callerRunId,
      channelId: f.general.id,
      threadRootId: callerMsg.id,
      triggerMessageId: callerMsg.id,
      loadedGroups: [],
    };
    if (!f.tools) throw new Error("missing tools");
    const granted = await f.tools.granted(ctx);
    const listed = presentTools(granted, undefined, []);
    expect(listed.some((t) => t.name === INTERRUPT_AGENT_TOOL)).toBe(false);

    const findTool = listed.find((t) => t.name === "find_tools");
    if (!findTool) throw new Error("missing find_tools");
    const found = await findTool.execute({ query: "stop delegated work" }, ctx);
    expect(found.content).toContain(INTERRUPT_AGENT_TOOL);

    const invoke = await f.tools.invoke(ctx, {
      toolUseId: `tu_${Bun.randomUUIDv7()}`,
      name: "use_tool",
      input: { tool: INTERRUPT_AGENT_TOOL, arguments: { agent: "@infra", reason: "Superseded" } },
    });
    expect(invoke.type).toBe("result");
    if (invoke.type === "result") expect(invoke.output.isError).toBeFalsy();
    const [stopped] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, targetRunId));
    expect(stopped?.status).toBe("canceled");
    expect(stopped?.error).toBe("delegator_interrupted");
  });
});
