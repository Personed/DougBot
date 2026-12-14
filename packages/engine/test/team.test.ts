import { afterEach, expect, test } from "bun:test";
import { countQueries, eq, inArray, schema } from "@talos/db";
import type { ModelRequest } from "@talos/providers";
import { systemText } from "@talos/providers";
import {
  addChannelMember,
  agentScopeNames,
  createAgent,
  createAgentGroup,
  createCredential,
  createFindAgentToolSource,
  drainOutbox,
  enableCaches,
  enqueue,
  FIND_AGENT_TOOL,
  forgetTeam,
  INBOX_JOB,
  insertMessage,
  loadDelegatorAgentStats,
  type MachineStatus,
  NO_PERSON,
  postPersonMessage,
  rosterScopeNames,
  setAgentAudience,
  startOrJoinRun,
  summarizeScopes,
  teamPrompt,
  teamStatus,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

let f: Fixture;
afterEach(() => f?.close());

const post = (body: string) =>
  postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });

const addAgent = (name: string, handle: string, role: string, instructions = "") =>
  createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name, handle, role, instructions, credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );

test("a big team is only a count with a pointer to find_agent", () => {
  const team = Array.from({ length: 20 }, (_, i) => ({
    id: `a${i}`,
    name: `A${i}`,
    handle: `a${i}`,
    role: "",
    instructions: "",
    ownerUserId: null,
    audienceMode: "everyone" as const,
    audienceUserIds: [],
    audienceRoleIds: [],
    editorUserIds: [],
    editorRoleIds: [],
    consultable: true,
    brain: "model",
    autonomyBrakes: {},
    reportsToAgentId: null,
    groupId: null,
    groupName: null,
  }));
  const text = teamPrompt(team, "a0", null, new Set(), NO_PERSON);
  expect(text).toContain("19 other agents work in this organization.");
  expect(text).not.toContain("@a1");
  // Who owns it first, beside the roster (doug-0142 §3), then a question or the work, and what comes of either comes
  // back by itself (ADR 0095).
  expect(text).toContain(
    "Before you ask one or hand it work, call `find_agent` with what you need, even when you think you know who: it says who owns it, what each one can do and whom you can reach here.",
  );
  expect(text).toContain(
    "Then `ask_agent` for an answer, or `tell_agent` to hand its owner the whole job with what it needs, instead of saying you can't or sending the person to it. What comes of either reaches you here by itself",
  );
});

test("an agent knows the org's other agents it can work with, even outside its channels", async () => {
  const requests: ModelRequest[] = [];
  f = await setup({
    askAgent: true,
    reply: (req) => {
      requests.push(req);
      return { chunks: ["ok"] };
    },
  });
  await addAgent("Infra", "infra", "Infrastructure");
  const qa = await addAgent("QA", "qa", "Testes");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: qa.id });
  // Nobody can talk to this one: it never shows up.
  const hidden = await addAgent("Secret", "secret", "Finance");
  await f.db
    .update(schema.agents)
    .set({ audienceMode: "owner", ownerUserId: null, consultable: false })
    .where(eq(schema.agents.id, hidden.id));

  await post("@dev oi");
  await drainOutbox(f.db, f.handlers);

  const prompt = systemText(requests[0]?.system ?? []);
  expect(prompt).toContain("# Your team\nOther agents in this organization: @infra (Infrastructure).");
  expect(prompt).toContain("`find_agent`");
  expect(prompt).not.toContain("@secret");
  // QA is a channel member: described in "Where you are", not repeated in the team.
  expect(prompt).not.toMatch(/Other agents in this organization:[^\n]*@qa/);
});

test("an agent reads how its teammates are now, not what older messages say: no AI yet, busy, or ready when called", async () => {
  const requests: ModelRequest[] = [];
  f = await setup({
    askAgent: true,
    reply: (req) => {
      requests.push(req);
      return { chunks: ["ok"] };
    },
  });
  const rui = await addAgent("Rui", "rui", "Backend");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: rui.id });
  // Her card from before she had an AI is still in the channel.
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "agent", agentId: rui.id, runId: null, hop: 0, stretchId: null },
    body: "I can't answer yet: I have no AI connected.",
    meta: { bodyCode: "no_ai" },
  });
  // On heavy work now: a run going for five minutes.
  await f.db.insert(schema.agentRuns).values({
    orgId: f.org.id,
    agentId: rui.id,
    channelId: f.general.id,
    threadRootId: crypto.randomUUID(),
    triggerMessageId: crypto.randomUUID(),
    trigger: "mention",
    hop: 0,
    status: "running",
    startedAt: new Date(Date.now() - 5 * 60_000),
    heartbeatAt: new Date(),
  });
  // Otto's own key was revoked: he has no AI.
  const key = await createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
    provider: "anthropic",
    label: "otto",
    apiKey: "sk-ant-test-key-otto-5678",
  });
  await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Otto", handle: "otto", role: "Front", instructions: "", credentialId: key.id },
    { model: "claude-sonnet-5-5" },
  );
  await f.db
    .update(schema.providerCredentials)
    .set({ revokedAt: new Date() })
    .where(eq(schema.providerCredentials.id, key.id));
  // Lia has an AI and hasn't worked for a while: idle, which for an agent means a mention wakes her at once.
  await addAgent("Lia", "lia", "Revisora de código");

  await post("@dev o Rui e o Otto já têm IA?");
  await drainOutbox(f.db, f.handlers);

  const prompt = systemText(requests[0]?.system ?? []);
  expect(prompt).toContain("# Your teammates now\n");
  expect(prompt).toContain("@rui: busy, on heavy work");
  expect(prompt).toContain("@otto: no AI connected yet");
  expect(prompt).toContain("- @lia: has an AI, answers when called\n");
  expect(prompt).not.toMatch(/@[a-z]+: away/);
  expect(prompt).toContain("This is how they are now: it outweighs what older messages here say about them");
});

test("find_agent searches by what agents do and shows what they can do", async () => {
  const results: string[] = [];
  f = await setup({
    askAgent: true,
    reply: (req) => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("tool_result")) {
        results.push(last);
        return { chunks: ["done"] };
      }
      return { chunks: [], toolUses: [{ name: "find_agent", input: { query: "deploy de staging" } }] };
    },
  });
  await addAgent("Infra", "infra", "Infrastructure", "Cuida dos servidores e do deploy no Railway.");
  await addAgent("Design", "design", "Designer", "Faz telas e protótipos.");

  await post("@dev quem faz deploy?");
  await drainOutbox(f.db, f.handlers);

  const out = results[0] ?? "";
  expect(out).toContain("@infra: Infra, Infrastructure");
  expect(out).toContain("Files (Drive)");
  expect(out).toContain("Responsible person:");
  expect(out).not.toContain("@design");
  expect(out).not.toContain("@dev:");
});

test("a teammate's department is in the team context, by name", async () => {
  const requests: ModelRequest[] = [];
  f = await setup({
    askAgent: true,
    reply: (req) => {
      requests.push(req);
      return { chunks: ["ok"] };
    },
  });
  const infra = await addAgent("Infra", "infra", "Infrastructure");
  await createAgentGroup({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
    name: "Plataforma",
    agentIds: [infra.id],
  });

  await post("@dev oi");
  await drainOutbox(f.db, f.handlers);

  const prompt = systemText(requests[0]?.system ?? []);
  expect(prompt).toContain("@infra (Infrastructure, department: Plataforma)");
});

test("a private agent stays out of a teammate's find_agent, but not its owner's", async () => {
  const results: string[] = [];
  f = await setup({
    askAgent: true,
    reply: (req) => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("tool_result")) {
        results.push(last);
        return { chunks: ["done"] };
      }
      return { chunks: [], toolUses: [{ name: "find_agent", input: {} }] };
    },
  });
  const walt = await addMember(f.db, f.org.id, "member", "walt");
  const duda = await addMember(f.db, f.org.id, "member", "duda");
  for (const who of [walt, duda]) await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: who.id });
  const bento = await addAgent("Bento", "bento", "Finanças pessoais");
  await f.db.update(schema.agents).set({ ownerUserId: duda.id }).where(eq(schema.agents.id, bento.id));
  // Owner-only, yet it takes consultations: before, any teammate's agent found it.
  await setAgentAudience(f.db, duda.id, f.org.id, bento.id, { mode: "owner", userIds: [], roleIds: [] });
  forgetTeam(f.org.id);
  const ask = async (userId: string) => {
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, f.general.id, { body: "@dev quem há?" });
    await drainOutbox(f.db, f.handlers);
    return results.at(-1) ?? "";
  };

  expect(await ask(walt.id)).not.toContain("@bento");
  expect(await ask(duda.id)).toContain("@bento");
});

test("find_agent says which department an agent is in", async () => {
  const results: string[] = [];
  f = await setup({
    askAgent: true,
    reply: (req) => {
      const last = JSON.stringify(req.messages.at(-1)?.content);
      if (last.includes("tool_result")) {
        results.push(last);
        return { chunks: ["done"] };
      }
      return { chunks: [], toolUses: [{ name: "find_agent", input: { query: "deploy" } }] };
    },
  });
  const infra = await addAgent("Infra", "infra", "Infrastructure", "Cuida do deploy no Railway.");
  await createAgentGroup({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
    name: "Plataforma",
    agentIds: [infra.id],
  });

  await post("@dev quem faz deploy?");
  await drainOutbox(f.db, f.handlers);

  expect(results[0] ?? "").toContain("Department: Plataforma");
});

test("team_status names the department of the agents it lists", async () => {
  f = await setup();
  const infra = await addAgent("Infra", "infra", "Infrastructure");
  await createAgentGroup({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
    name: "Plataforma",
    agentIds: [infra.id],
  });
  const out = await teamStatus(f.db, f.org.id, f.owner.id);
  expect(out).toContain("Departments:\n- Plataforma: @infra");
});

test("a whole-connection grant is named after its connector, not 'Connector'", async () => {
  f = await setup();
  const [conn] = await f.db
    .insert(schema.connectorConnections)
    .values({
      orgId: f.org.id,
      connector: "sentry",
      label: "Sentry",
      toolPrefix: "sentry",
      serverUrl: "https://mcp.sentry.dev",
      authType: "none",
    })
    .returning();
  await f.db
    .insert(schema.agentScopes)
    .values({ orgId: f.org.id, agentId: f.agent.id, connectionId: conn?.id ?? null, scope: "connector:*" });
  const names = await agentScopeNames(f.db, f.org.id, [f.agent.id]);
  expect(names.map((n) => n.scope)).toContain("sentry:*");
  expect(names.map((n) => n.scope)).not.toContain("connector:*");
});

test("a teammate's Drive says whether it reads files, spreadsheets included", () => {
  expect(summarizeScopes(["drive:read", "drive:write", "issues:read"])).toBe(
    "Files (Drive), spreadsheets and documents included, Issues",
  );
  expect(summarizeScopes(["drive:write"])).toBe("Files (Drive), without reading them");
  expect(summarizeScopes(["issues:read"])).toBe("Issues");
  expect(summarizeScopes([])).toBe("conversation only");
});

test("another agent's computer, browser and desktop are stated only where its computer serves them", async () => {
  f = await setup();
  // Granted to every new agent.
  const qa = await addAgent("QA", "qa", "Testes");
  const roster = async (machines?: { status(id: string): Promise<MachineStatus | null> }) =>
    summarizeScopes((await rosterScopeNames(f.db, machines, f.org.id, [qa.id])).map((s) => s.scope));
  const none = await roster();
  expect(none).toContain("Files (Drive)");
  expect(none).not.toMatch(/Code|Browser|Desktop/);

  // A computer whose browser is on and ready, and no desktop use: Code and Browser.
  const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "MacBook" });
  await f.db.update(schema.agents).set({ machineId }).where(eq(schema.agents.id, qa.id));
  const served = await roster({
    status: async (id) =>
      id === machineId
        ? {
            id,
            orgId: f.org.id,
            name: "MacBook",
            online: false,
            execAllowed: true,
            os: "darwin",
            protocol: 12,
            executors: { browser: { available: true, version: "0.39.1" } },
            paused: null,
            access: { folders: [], tools: { claude: true, codex: true, commands: true, browser: true } },
          }
        : null,
  });
  expect(served).toContain("Code");
  expect(served).toContain("Browser");
  expect(served).not.toContain("Desktop");
});

test("the roster reads a computer once, however many agents share it", async () => {
  f = await setup({ machines: true });
  const ids = (await Promise.all(["qa", "ops", "web"].map((h) => addAgent(h.toUpperCase(), h, "")))).map((a) => a.id);
  const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "MacBook" });
  await f.db.update(schema.agents).set({ machineId }).where(inArray(schema.agents.id, ids));
  enableCaches();
  try {
    // A running server has the agents cached.
    await rosterScopeNames(f.db, f.machineHub, f.org.id, ids);
    const { queries } = await countQueries(() => rosterScopeNames(f.db, f.machineHub, f.org.id, ids));
    // Their scopes, the code environment's switch and the computer.
    expect(queries).toBeLessThanOrEqual(3);
  } finally {
    enableCaches(false);
  }
});

test("find_agent and loadDelegatorAgentStats expose working/queued/ready status, queuedMessages, turnStartedAt, waitingFor, and lastActivityAt (ADR doug-0090)", async () => {
  f = await setup({ askAgent: true, reply: () => ({ chunks: ["ok"] }) });
  const infra = await addAgent("Infra", "infra", "Infrastructure");
  const ops = await addAgent("Ops", "ops", "Operations");
  const qa = await addAgent("QA", "qa", "Quality");

  // 1. Infra: working on a running turn with 2 pending messages + 1 parked task_limit wake.
  const m1 = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "@infra check deploy",
  });
  const mExtra1 = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "extra 1",
  });
  const mExtra2 = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "extra 2",
  });
  const sInfra = await startOrJoinRun(f.db, m1, infra.id, "mention");
  const infraRunId = sInfra && "created" in sInfra ? sInfra.created.id : "";
  const startedAt = new Date("2026-11-29T10:00:00.000Z");
  await f.db
    .update(schema.agentRuns)
    .set({
      status: "running",
      startedAt,
      workingSince: startedAt,
      pendingMessageIds: [mExtra1.id],
      afterMessageIds: [mExtra2.id],
    })
    .where(eq(schema.agentRuns.id, infraRunId));
  await enqueue(f.db, {
    orgId: f.org.id,
    kind: INBOX_JOB,
    payload: { messageId: mExtra2.id, agentId: infra.id, trigger: "dm", look: 1, parkReason: "task_limit" },
    dedupeKey: `inbox:${infra.id}:parked`,
  });

  // 2. Ops: waiting_approval + a queued run -> status "queued", waitingFor ["approval"].
  const mOps1 = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "@ops run migration",
  });
  const sOps1 = await startOrJoinRun(f.db, mOps1, ops.id, "mention");
  const opsRun1Id = sOps1 && "created" in sOps1 ? sOps1.created.id : "";
  await f.db.update(schema.agentRuns).set({ status: "waiting_approval" }).where(eq(schema.agentRuns.id, opsRun1Id));
  const mOps2 = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "@ops second task",
  });
  await startOrJoinRun(f.db, mOps2, ops.id, "mention", { alongside: true });

  // 3. QA: idle -> status "ready", queuedMessages 0, turnStartedAt null, waitingFor [].
  const stats = await loadDelegatorAgentStats(f.db, f.org.id, [infra.id, ops.id, qa.id]);
  expect(stats.get(infra.id)).toMatchObject({
    status: "working",
    queuedMessages: 3, // 1 pending + 1 after + 1 parked INBOX_JOB
    turnStartedAt: startedAt.toISOString(),
    waitingFor: ["task_limit"],
  });
  expect(stats.get(infra.id)?.lastActivityAt).toBeTruthy();

  expect(stats.get(ops.id)).toMatchObject({
    status: "queued",
    queuedMessages: 1,
    turnStartedAt: null,
    waitingFor: ["approval"],
  });

  expect(stats.get(qa.id)).toEqual({
    agentId: qa.id,
    status: "ready",
    queuedMessages: 0,
    turnStartedAt: null,
    waitingFor: [],
    lastActivityAt: null,
  });

  // Verify find_agent returns both text and structured `data.agents`.
  const callerMsg = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "@dev who is free?",
  });
  const callerStart = await startOrJoinRun(f.db, callerMsg, f.agent.id, "mention");
  const callerRunId = callerStart && "created" in callerStart ? callerStart.created.id : "";
  const ctx = {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: callerRunId,
    channelId: f.general.id,
    threadRootId: callerMsg.id,
    triggerMessageId: callerMsg.id,
  };
  const findTool = (await createFindAgentToolSource().tools(ctx)).find((t) => t.name === FIND_AGENT_TOOL);
  if (!findTool) throw new Error("expected find_agent tool");
  const out = await findTool.execute({}, ctx);
  expect(out.content).toContain("State: working, queued: 3");
  expect(out.content).toContain("waiting: task_limit");
  expect(out.content).toContain("State: queued, queued: 1, waiting: approval");
  expect(out.content).toContain("State: ready");
  const dataAgents = (out.data as { agents?: Array<{ handle: string; status: string; queuedMessages: number }> })
    ?.agents;
  expect(dataAgents?.find((a) => a.handle === "infra")).toMatchObject({
    status: "working",
    queuedMessages: 3,
    waitingFor: ["task_limit"],
  });
  expect(dataAgents?.find((a) => a.handle === "qa")).toMatchObject({
    status: "ready",
    queuedMessages: 0,
    waitingFor: [],
  });
});
