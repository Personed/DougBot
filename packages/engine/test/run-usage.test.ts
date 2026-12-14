import { afterEach, describe, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  addRunStep,
  type Brain,
  createAgent,
  createIssue,
  createJobHandlers,
  createTeamUsageToolSource,
  createToolGateway,
  drainOutbox,
  insertMessage,
  type MachineStatus,
  openPersonAgentDm,
  postPersonMessage,
  RIGHT_HAND,
  runsUsage,
  runsUsageCsv,
  runUsageDetail,
  TEAM_USAGE_TOOL,
  type ToolContext,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * Usage run by run (docs/adr/0063-usage-views.md, addendum 2026-12-11): each run's tokens by kind, its task and its
 * tools, what each reader may see of it, the CSV, one run's steps, and the right hand's `team_usage`.
 */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const HOUR = 3_600_000;

async function run(agentId: string, channelId: string, extra: { issueId?: string; at?: Date } = {}) {
  const triggerMessageId = crypto.randomUUID();
  const [row] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId,
      channelId,
      threadRootId: triggerMessageId,
      triggerMessageId,
      trigger: "mention",
      hop: 1,
      status: "done",
      createdAt: extra.at ?? new Date(Date.now() - HOUR),
      finishedAt: new Date((extra.at ?? new Date(Date.now() - HOUR)).getTime() + 120_000),
      ...(extra.issueId ? { issueId: extra.issueId } : {}),
    })
    .returning({ id: schema.agentRuns.id, orgId: schema.agentRuns.orgId });
  if (!row) throw new Error("no run");
  return row;
}

async function used(
  r: { id: string },
  agentId: string,
  t: { input: number; output: number; read?: number; write?: number },
) {
  await f.db.insert(schema.usageRecords).values({
    orgId: f.org.id,
    agentId,
    kind: "agent",
    runId: r.id,
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    requestedModel: "claude-sonnet-5-5",
    inputTokens: t.input,
    outputTokens: t.output,
    cacheReadTokens: t.read ?? 0,
    cacheWriteTokens: t.write ?? 0,
    costNanoUsd: 1_000_000,
    billedTo: "org",
  });
}

const window = () => ({ from: new Date(Date.now() - 24 * HOUR), to: new Date(Date.now() + HOUR) });

describe("usage run by run", () => {
  test("each run with its four kinds of token, its task and its tool calls; money only for who may see it", async () => {
    f = await setup();
    const task = await createIssue({ db: f.db, pubsub: f.pubsub }, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Banner da campanha",
    });
    const onTask = await run(f.agent.id, f.general.id, { issueId: task.id });
    await used(onTask, f.agent.id, { input: 1000, output: 200, read: 50_000, write: 3000 });
    await used(onTask, f.agent.id, { input: 500, output: 100, read: 60_000 });
    await addRunStep(f.db, onTask, "tool_call", { toolUseId: "a", name: "read_spreadsheet" });
    await addRunStep(f.db, onTask, "tool_call", { toolUseId: "b", name: "read_file" });
    const quiet = await run(f.agent.id, f.general.id);
    // A run with no model call is no line.
    void quiet;

    const list = await runsUsage(f.db, f.owner.id, f.org.id, window());
    expect(list.runs).toHaveLength(1);
    const [row] = list.runs;
    expect(row?.task).toEqual({ id: task.id, number: task.number, title: "Banner da campanha" });
    expect(row?.place?.channelId).toBe(f.general.id);
    expect(row?.hidden).toBe(false);
    expect(row?.toolCalls).toBe(2);
    expect(row?.usage).toMatchObject({
      inputTokens: 1500,
      outputTokens: 300,
      cacheReadTokens: 110_000,
      cacheWriteTokens: 3000,
      tokens: 114_800,
      calls: 2,
    });
    expect(list.money).toBe(true);
    expect(row?.usage.costUsd).toBeCloseTo(0.002, 9);

    const member = await addMember(f.db, f.org.id, "member", "bia");
    await f.db
      .insert(schema.channelMembers)
      .values({ orgId: f.org.id, channelId: f.general.id, userId: member.id })
      .onConflictDoNothing();
    const theirs = await runsUsage(f.db, member.id, f.org.id, window());
    expect(theirs.money).toBe(false);
    expect(theirs.runs[0]?.usage.costUsd).toBeNull();
    expect(theirs.runs[0]?.usage.tokens).toBe(114_800);
  });

  test("a run whose place the reader can't read: its numbers only, and only for who may see the workspace's usage", async () => {
    f = await setup();
    const member = await addMember(f.db, f.org.id, "member", "bia");
    const dm = await openPersonAgentDm(f.db, f.org.id, member.id, f.agent.id);
    const theirs = await run(f.agent.id, dm.id);
    await used(theirs, f.agent.id, { input: 10, output: 5 });

    const owner = await runsUsage(f.db, f.owner.id, f.org.id, window());
    expect(owner.runs).toHaveLength(1);
    expect(owner.runs[0]).toMatchObject({ hidden: true, place: null, task: null, agentHandle: "dev" });

    // The member reads their own DM: whole.
    const own = await runsUsage(f.db, member.id, f.org.id, window());
    expect(own.runs[0]).toMatchObject({ hidden: false, place: { channelId: dm.id, kind: "dm", name: null } });

    // Another plain member: nothing of it.
    const other = await addMember(f.db, f.org.id, "member", "caio");
    expect((await runsUsage(f.db, other.id, f.org.id, window())).runs).toHaveLength(0);
    await expect(runUsageDetail(f.db, other.id, f.org.id, theirs.id)).rejects.toThrow("Run not found");
  });

  test("the period, the agent and the limit", async () => {
    f = await setup();
    const old = await run(f.agent.id, f.general.id, { at: new Date(Date.now() - 48 * HOUR) });
    await used(old, f.agent.id, { input: 1, output: 1 });
    for (let i = 0; i < 3; i++) await used(await run(f.agent.id, f.general.id), f.agent.id, { input: 1, output: 1 });
    const all = await runsUsage(f.db, f.owner.id, f.org.id, window());
    expect(all.runs).toHaveLength(3);
    const two = await runsUsage(f.db, f.owner.id, f.org.id, { ...window(), limit: 2 });
    expect(two.runs).toHaveLength(2);
    expect(two.truncated).toBe(true);
    const nobody = await runsUsage(f.db, f.owner.id, f.org.id, { ...window(), agentId: crypto.randomUUID() });
    expect(nobody.runs).toHaveLength(0);
  });

  test("the CSV: one line per run, the kinds apart, money for who may see it, formulas defused", async () => {
    f = await setup();
    const task = await createIssue({ db: f.db, pubsub: f.pubsub }, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "=SUM(A1)",
    });
    const r = await run(f.agent.id, f.general.id, { issueId: task.id });
    await used(r, f.agent.id, { input: 100, output: 20, read: 3000, write: 40 });
    const csv = runsUsageCsv(await runsUsage(f.db, f.owner.id, f.org.id, window()));
    const [head, line] = csv.trim().split("\r\n");
    expect(head).toBe(
      "run_id,started_at,finished_at,seconds,agent,handle,status,conversation,task_number,task,models,model_calls,tool_calls,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,total_tokens,cost_usd,cost_estimated",
    );
    expect(line).toContain(",120,Dev,dev,done,general,");
    expect(line).toContain(",'=SUM(A1),claude-sonnet-5-5,1,0,100,20,3000,40,3160,");
    const member = await addMember(f.db, f.org.id, "member", "bia");
    await f.db
      .insert(schema.channelMembers)
      .values({ orgId: f.org.id, channelId: f.general.id, userId: member.id })
      .onConflictDoNothing();
    const plain = runsUsageCsv(await runsUsage(f.db, member.id, f.org.id, window()));
    expect(plain.split("\r\n")[0]).not.toContain("cost_usd");
  });

  test("one run's steps: each model call's tokens, its tools with failures, pictures and what their results weighed", async () => {
    f = await setup();
    const r = await run(f.agent.id, f.general.id);
    await used(r, f.agent.id, { input: 300, output: 50, read: 9000 });
    await addRunStep(f.db, r, "model_call", {
      turn: 1,
      model: "claude-sonnet-5-5",
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 4000,
      cacheWriteTokens: 0,
    });
    await addRunStep(f.db, r, "tool_call", { toolUseId: "a", name: "read_file" });
    await addRunStep(f.db, r, "tool_result", { toolUseId: "a", name: "read_file", contentChars: 12_000, images: 1 });
    await addRunStep(f.db, r, "tool_call", { toolUseId: "b", name: "read_file" });
    await addRunStep(f.db, r, "tool_result", { toolUseId: "b", name: "read_file", contentChars: 8000, isError: true });
    await addRunStep(f.db, r, "tool_call", { toolUseId: "c", name: "web_search" });
    await addRunStep(f.db, r, "tool_result", { toolUseId: "c", name: "web_search", contentChars: 500 });
    // A turn a person cut records no usage: no line.
    await addRunStep(f.db, r, "model_call", { turn: 2, stopReason: "interrupted" });
    await addRunStep(f.db, r, "model_call", {
      turn: 2,
      model: "claude-sonnet-5-5",
      inputTokens: 200,
      outputTokens: 30,
      cacheReadTokens: 5000,
      cacheWriteTokens: 0,
    });

    const detail = await runUsageDetail(f.db, f.owner.id, f.org.id, r.id);
    expect(detail.run.runId).toBe(r.id);
    expect(detail.calls.map((c) => [c.turn, c.inputTokens, c.cacheReadTokens])).toEqual([
      [1, 100, 4000],
      [2, 200, 5000],
    ]);
    expect(detail.tools).toEqual([
      { name: "read_file", calls: 2, errors: 1, images: 1, resultChars: 20_000 },
      { name: "web_search", calls: 1, errors: 0, images: 0, resultChars: 500 },
    ]);
  });
  test("a computer brain's call: its cache apart from the fresh input, as the run's total says", async () => {
    f = await setup();
    const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      os: "darwin",
      protocol: MACHINE_PROTOCOL_VERSION,
      workspace: "/Users/w/agentes",
      exec: true,
    });
    await f.db.update(schema.agents).set({ machineId, brain: "codex" }).where(eq(schema.agents.id, f.agent.id));
    const status = (id: string): MachineStatus => ({
      id,
      orgId: f.org.id,
      name: "MacBook",
      online: true,
      execAllowed: true,
      os: "darwin",
      protocol: MACHINE_PROTOCOL_VERSION,
      executors: { codex: { version: "0.200.0", loggedIn: true }, detectedAt: new Date().toISOString() },
    });
    // The runner's `input` counts the cache too: 159,100 read, 90,000 of them from the cache.
    const brain: Brain = {
      kind: "codex",
      async *run() {
        yield { type: "usage", input: 159_100, output: 198, cacheRead: 90_000, source: "plan", model: "gpt-5.5" };
        yield { type: "done", text: "ok" };
      },
    };
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { codex: () => brain },
      machines: { status: async (id) => status(id) },
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, handlers);

    const [r] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
    if (!r) throw new Error("no run");
    const detail = await runUsageDetail(f.db, f.owner.id, f.org.id, r.id);
    expect(detail.calls.map((c) => [c.inputTokens, c.cacheReadTokens, c.cacheWriteTokens])).toEqual([
      [69_100, 90_000, 0],
    ]);
    expect([detail.run.usage.inputTokens, detail.run.usage.cacheReadTokens]).toEqual([69_100, 90_000]);
  });

  test("consolidates agent consultation handoffs (single-hop and multi-hop) under the originating task", async () => {
    f = await setup();
    const designer = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Designer", handle: "designer", role: "Design", instructions: "Help.", credentialId: f.credential.id },
      { model: "claude-sonnet-5-5" },
    );
    const reviewer = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Reviewer", handle: "reviewer", role: "Review", instructions: "Help.", credentialId: f.credential.id },
      { model: "claude-sonnet-5-5" },
    );
    const task = await createIssue({ db: f.db, pubsub: f.pubsub }, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Campanha de lançamento",
    });

    // Root run on the task.
    const rootRun = await run(f.agent.id, f.general.id, { issueId: task.id, at: new Date(Date.now() - 30 * 60_000) });
    await used(rootRun, f.agent.id, { input: 1000, output: 200 });

    // Private agent-to-agent DM channels for the consultations.
    const [dm1] = await f.db
      .insert(schema.channels)
      .values({ orgId: f.org.id, kind: "dm", name: "dev-designer", dmKey: `ag:${f.agent.id}:${designer.id}` })
      .returning({ id: schema.channels.id });
    const [dm2] = await f.db
      .insert(schema.channels)
      .values({ orgId: f.org.id, kind: "dm", name: "designer-reviewer", dmKey: `ag:${designer.id}:${reviewer.id}` })
      .returning({ id: schema.channels.id });
    if (!dm1 || !dm2) throw new Error("no dm");

    // Hop 1: Dev hands off to Designer (in separate DM, no issueId on the run).
    const hop1Run = await run(designer.id, dm1.id, { at: new Date(Date.now() - 20 * 60_000) });
    await used(hop1Run, designer.id, { input: 2000, output: 400 });
    await f.db.insert(schema.agentConsultations).values({
      orgId: f.org.id,
      askerRunId: rootRun.id,
      askerAgentId: f.agent.id,
      targetAgentId: designer.id,
      channelId: dm1.id,
      messageId: crypto.randomUUID(),
      targetRunId: hop1Run.id,
      waitId: `w-${crypto.randomUUID()}`,
      question: "Crie a arte da campanha",
      chain: [f.agent.id],
      status: "answered",
      kind: "note",
      expiresAt: new Date(Date.now() + HOUR),
    });

    // Hop 2: Designer asks Reviewer (2 hops away from the originating task).
    const hop2Run = await run(reviewer.id, dm2.id, { at: new Date(Date.now() - 10 * 60_000) });
    await used(hop2Run, reviewer.id, { input: 500, output: 100 });
    await f.db.insert(schema.agentConsultations).values({
      orgId: f.org.id,
      askerRunId: hop1Run.id,
      askerAgentId: designer.id,
      targetAgentId: reviewer.id,
      channelId: dm2.id,
      messageId: crypto.randomUUID(),
      targetRunId: hop2Run.id,
      waitId: `w-${crypto.randomUUID()}`,
      question: "Revise o texto da arte",
      chain: [f.agent.id, designer.id],
      status: "answered",
      kind: "question",
      expiresAt: new Date(Date.now() + HOUR),
    });

    // Unrelated consultation with no task stays task: null.
    const freeRoot = await run(f.agent.id, f.general.id, { at: new Date(Date.now() - 5 * 60_000) });
    await used(freeRoot, f.agent.id, { input: 100, output: 20 });
    const freeHop = await run(designer.id, dm1.id, { at: new Date(Date.now() - 4 * 60_000) });
    await used(freeHop, designer.id, { input: 150, output: 30 });
    await f.db.insert(schema.agentConsultations).values({
      orgId: f.org.id,
      askerRunId: freeRoot.id,
      askerAgentId: f.agent.id,
      targetAgentId: designer.id,
      channelId: dm1.id,
      messageId: crypto.randomUUID(),
      targetRunId: freeHop.id,
      waitId: `w-${crypto.randomUUID()}`,
      question: "Pergunta avulsa",
      chain: [f.agent.id],
      status: "answered",
      kind: "question",
      expiresAt: new Date(Date.now() + HOUR),
    });

    const list = await runsUsage(f.db, f.owner.id, f.org.id, window());
    const byId = new Map(list.runs.map((r) => [r.runId, r]));

    expect(byId.get(rootRun.id)?.task).toEqual({ id: task.id, number: task.number, title: "Campanha de lançamento" });
    expect(byId.get(rootRun.id)?.handoff).toBeNull();

    expect(byId.get(hop1Run.id)?.task).toEqual({ id: task.id, number: task.number, title: "Campanha de lançamento" });
    expect(byId.get(hop1Run.id)?.handoff).toEqual({
      fromRunId: rootRun.id,
      fromAgentId: f.agent.id,
      fromAgentName: "Dev",
      kind: "note",
    });

    expect(byId.get(hop2Run.id)?.task).toEqual({ id: task.id, number: task.number, title: "Campanha de lançamento" });
    expect(byId.get(hop2Run.id)?.handoff).toEqual({
      fromRunId: hop1Run.id,
      fromAgentId: designer.id,
      fromAgentName: "Designer",
      kind: "question",
    });

    expect(byId.get(freeHop.id)?.task).toBeNull();
    expect(byId.get(freeHop.id)?.handoff?.fromRunId).toBe(freeRoot.id);

    // A plain member who sees the task (even without reading the agent-to-agent DM) sees all task handoff runs.
    const member = await addMember(f.db, f.org.id, "member", "bia");
    const memberList = await runsUsage(f.db, member.id, f.org.id, window());
    const memberById = new Map(memberList.runs.map((r) => [r.runId, r]));
    expect(memberById.get(hop1Run.id)).toMatchObject({
      hidden: false,
      place: null,
      task: { id: task.id, number: task.number, title: "Campanha de lançamento" },
      handoff: { fromRunId: rootRun.id, fromAgentName: "Dev", kind: "note" },
    });
    expect(memberById.get(hop2Run.id)?.task?.id).toBe(task.id);
    // Detail drilldown works for the handoff run too.
    const hopDetail = await runUsageDetail(f.db, member.id, f.org.id, hop1Run.id);
    expect(hopDetail.run.task?.id).toBe(task.id);
    expect(hopDetail.run.handoff?.fromAgentName).toBe("Dev");
  });
});

describe("team_usage, the right hand's read of the team's usage", () => {
  const rightHandOf = async () => {
    const [row] = await f.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
    if (!row) throw new Error("no right hand");
    return row;
  };

  async function rightHandRun(userId: string, channelId?: string): Promise<ToolContext> {
    const rh = await rightHandOf();
    const place = channelId ?? (await openPersonAgentDm(f.db, f.org.id, userId, rh.id)).id;
    const trigger = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: place,
      author: { type: "person", userId },
      body: "quanto o time gastou hoje?",
    });
    const [r] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: rh.id,
        channelId: place,
        threadRootId: trigger.id,
        triggerMessageId: trigger.id,
        trigger: "mention",
        hop: 1,
        status: "running",
      })
      .returning();
    if (!r) throw new Error("no run");
    return {
      db: f.db,
      orgId: f.org.id,
      agentId: rh.id,
      runId: r.id,
      channelId: place,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
    };
  }

  const gateway = () => createToolGateway({ sources: [createTeamUsageToolSource()] });
  async function use(ctx: ToolContext, input: Record<string, unknown> = {}) {
    const res = await gateway().invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name: TEAM_USAGE_TOOL, input });
    if (res.type !== "result") throw new Error(`not a result: ${res.type}`);
    return res.output as { content: string; isError?: boolean };
  }

  test("only the right hand has it", async () => {
    f = await setup({ rightHand: true });
    const ctx = await rightHandRun(f.owner.id);
    expect((await gateway().granted(ctx)).map((t) => t.name)).toContain(TEAM_USAGE_TOOL);
    expect((await gateway().granted({ ...ctx, agentId: f.agent.id })).map((t) => t.name)).not.toContain(
      TEAM_USAGE_TOOL,
    );
  });

  test("every agent's tokens, its runs, and one run's steps; never money; not in a shared conversation", async () => {
    f = await setup({ rightHand: true });
    const today = await run(f.agent.id, f.general.id, { at: new Date(Date.now() - 60_000) });
    await used(today, f.agent.id, { input: 4000, output: 1000, read: 90_000, write: 2000 });
    await addRunStep(f.db, today, "model_call", {
      turn: 1,
      model: "claude-sonnet-5-5",
      inputTokens: 4000,
      outputTokens: 1000,
      cacheReadTokens: 90_000,
      cacheWriteTokens: 2000,
    });
    await addRunStep(f.db, today, "tool_call", { toolUseId: "a", name: "read_spreadsheet" });
    await addRunStep(f.db, today, "tool_result", { toolUseId: "a", name: "read_spreadsheet", contentChars: 3000 });
    const ctx = await rightHandRun(f.owner.id);

    const team = await use(ctx);
    expect(team.isError).toBeFalsy();
    expect(team.content).toContain(
      "- Dev (@dev): today 4,000 fresh input, 1,000 output (5,000 together, what the caps count), 90,000 read from the prompt cache, 2,000 written to it;",
    );
    expect(team.content).not.toContain("US$");

    const runs = await use(ctx, { agent: "@dev" });
    expect(runs.isError).toBeFalsy();
    expect(runs.content).toContain(`run_id ${today.id}`);
    expect(runs.content).toContain("4,000 fresh input, 1,000 output, 90,000 cache read, 2,000 cache written");
    expect(runs.content).toContain("#general");

    const steps = await use(ctx, { run_id: today.id });
    expect(steps.isError).toBeFalsy();
    expect(steps.content).toContain("- read_spreadsheet: 1 calls, results 3,000 characters.");

    expect((await use(ctx, { agent: "nobody" })).isError).toBe(true);

    // In a channel others read, the runs would show what only this person may see: refused.
    const shared = await rightHandRun(f.owner.id, f.general.id);
    expect((await use(shared)).isError).toBe(true);
  });
});
