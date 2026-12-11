import { afterEach, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import { systemText } from "@talos/providers";
import {
  type AgentRun,
  addChannelMember,
  agentMachines,
  buildRunContext,
  CHANNEL_LEAD_PROMPT,
  channelLeadPrompt,
  createAgent,
  createArtifact,
  createOrganization,
  getAgent,
  linkAccountMachine,
  listAccountPersonalMachines,
  listChannelMembers,
  listMachineLinks,
  MULTI_MACHINE_LEAD_LINE,
  multiMachinePrompt,
  type RouterStrategy,
  type RoutingCandidate,
  resolveOrgMachine,
  routeMessage,
  setAgentComputerTarget,
  setWorkspaceComputers,
  speakerFor,
  type ToolContext,
  teamPrompt,
  unlinkAccountMachine,
  workspaceMachineRoster,
} from "../src";
import { loadTeam } from "../src/team";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine, RUNNER } from "./machine-fixtures";

let f: Fixture;
afterEach(async () => {
  setWorkspaceComputers(false);
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const deps = () => ({ db: f.db, pubsub: f.pubsub });
const pair = async (userId: string, orgId: string, name: string, os = "linux") =>
  (await pairMachine(deps(), userId, orgId, { name, ...RUNNER, os })).machineId;
const online = (id: string) =>
  f.db.update(schema.machines).set({ online: true, lastSeenAt: new Date() }).where(eq(schema.machines.id, id));

async function addAgent(handle: string, role: string) {
  const agent = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: handle[0]?.toUpperCase() + handle.slice(1), handle, role, credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: agent.id });
  return agent;
}

/** Ana with a PC and a notebook in one workspace, one agent on each. */
async function pcAndNotebook() {
  const pc = await pair(f.owner.id, f.org.id, "PC", "windows");
  const notebook = await pair(f.owner.id, f.org.id, "Notebook", "darwin");
  await online(pc);
  await online(notebook);
  const builder = await addAgent("builder", "Builds the app");
  const tester = await addAgent("tester", "Runs the tests");
  await setAgentComputerTarget(deps(), f.owner.id, f.org.id, builder.id, pc);
  await setAgentComputerTarget(deps(), f.owner.id, f.org.id, tester.id, notebook);
  return { pc, notebook, builder, tester };
}

async function runOf(agentId: string, body: string): Promise<AgentRun> {
  const { insertMessage } = await import("../src");
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body,
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId,
      channelId: f.general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      stretchId: trigger.id,
    })
    .returning();
  if (!run) throw new Error("no run");
  return run;
}

const ctxOf = (run: AgentRun): ToolContext => ({
  db: f.db,
  orgId: run.orgId,
  agentId: run.agentId,
  runId: run.id,
  channelId: run.channelId,
  threadRootId: run.threadRootId,
  triggerMessageId: run.triggerMessageId,
});

for (const workspaceComputers of [false, true]) {
  test(`an agent on the PC and another on the notebook (workspace computers ${workspaceComputers ? "on" : "off"})`, async () => {
    f = await setup();
    setWorkspaceComputers(workspaceComputers);
    const { pc, notebook, builder, tester } = await pcAndNotebook();
    const byAgent = await agentMachines(f.db, f.org.id, [builder.id, tester.id, f.agent.id]);
    expect(byAgent.get(builder.id)).toMatchObject({ id: pc, name: "PC", os: "windows", online: true, linked: false });
    expect(byAgent.get(tester.id)).toMatchObject({ id: notebook, name: "Notebook", os: "darwin", online: true });
    expect(byAgent.has(f.agent.id)).toBe(false);
    // A member who didn't pair them can't make them their agent's home where workspaces have their own computer.
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const own = await createAgent(
      f.db,
      bia.id,
      f.org.id,
      { name: "Own", handle: "own" },
      { model: "claude-sonnet-5-5" },
    );
    const refused = setAgentComputerTarget(deps(), bia.id, f.org.id, own.id, pc);
    await expect(refused).rejects.toMatchObject({
      code: workspaceComputers ? "device.not_home" : "machine.forbidden",
    });
  });
}

test("the team, the channel's members and find_agent say which computer each agent works on", async () => {
  f = await setup({ askAgent: true });
  const { pc, builder, tester } = await pcAndNotebook();
  const team = await loadTeam(f.db, f.org.id);
  expect(team.find((a) => a.id === builder.id)?.machineId).toBe(pc);
  const machines = await agentMachines(
    f.db,
    f.org.id,
    team.map((a) => a.id),
  );
  const talks = await speakerFor(f.db, f.org.id, f.owner.id);
  const prompt = teamPrompt(team, f.agent.id, f.owner.id, new Set(), talks, false, machines);
  expect(prompt).toContain("@builder (Builds the app, computer: PC)");
  expect(prompt).toContain("@tester (Runs the tests, computer: Notebook)");

  const members = await listChannelMembers(f.db, f.owner.id, f.org.id, f.general.id);
  expect(members.find((m) => m.id === builder.id)).toMatchObject({
    type: "agent",
    machine: { id: pc, name: "PC", online: true, linked: false },
  });
  expect(members.find((m) => m.id === f.agent.id)).toMatchObject({ type: "agent", machine: null });

  if (!f.tools) throw new Error("no tools");
  const run = await runOf(f.agent.id, "quem roda no notebook?");
  const found = await f.tools.invoke(ctxOf(run), {
    toolUseId: "tu_find",
    name: "find_agent",
    input: { machine: "note" },
  });
  const text = JSON.stringify(found);
  expect(text).toContain("@tester");
  expect(text).not.toContain("@builder");
  expect(text).toContain('Works on: computer \\"Notebook\\" (macOS, online)');
  await f.db
    .update(schema.machines)
    .set({ online: false })
    .where(eq(schema.machines.id, (await agentMachines(f.db, f.org.id, [tester.id])).get(tester.id)?.id ?? ""));
  const onlineOnly = JSON.stringify(
    await f.tools.invoke(ctxOf(run), { toolUseId: "tu_online", name: "find_agent", input: { online_only: true } }),
  );
  expect(onlineOnly).toContain("@builder");
  expect(onlineOnly).not.toContain("@tester");
});

test("a channel across two computers: each agent reads where the others work and how to split the work; the lead too", async () => {
  f = await setup();
  const { builder } = await pcAndNotebook();
  const run = await runOf(builder.id, "@builder build and test the release");
  const agent = await getAgent(f.db, f.org.id, builder.id);
  if (!agent) throw new Error("no agent");
  const context = await buildRunContext(f.db, run, agent, { maxMessages: 20, toolsAvailable: true, team: true });
  const text = systemText(context.system);
  expect(text).toContain('Tester (@tester, Runs the tests, on computer "Notebook" (macOS, online))');
  expect(text).toContain("# Computers in this conversation");
  expect(text).toContain('- computer "PC" (Windows, online): @builder');
  expect(text).toContain("tell_agent");
  expect(text).toContain("Drive files (artifact_ids)");

  expect(channelLeadPrompt(false)).toBe(CHANNEL_LEAD_PROMPT);
  expect(channelLeadPrompt(true)).toContain(MULTI_MACHINE_LEAD_LINE);
  expect(multiMachinePrompt([])).toBe("");
});

test("a channel whose agents share one computer reads nothing about computers", async () => {
  f = await setup();
  const pc = await pair(f.owner.id, f.org.id, "PC");
  const builder = await addAgent("builder", "Builds the app");
  const tester = await addAgent("tester", "Runs the tests");
  await setAgentComputerTarget(deps(), f.owner.id, f.org.id, builder.id, pc);
  await setAgentComputerTarget(deps(), f.owner.id, f.org.id, tester.id, pc);
  const agent = await getAgent(f.db, f.org.id, builder.id);
  if (!agent) throw new Error("no agent");
  const context = await buildRunContext(f.db, await runOf(builder.id, "@builder go"), agent, {
    maxMessages: 20,
    toolsAvailable: true,
  });
  expect(systemText(context.system)).not.toContain("# Computers in this conversation");
});

test("the router reads which computer each candidate works on when they span several", async () => {
  f = await setup();
  await pcAndNotebook();
  const seen: RoutingCandidate[][] = [];
  const strategy: RouterStrategy = {
    name: "fixed",
    async decide(input) {
      seen.push(input.candidates);
      return { agents: input.candidates.map((c) => ({ agentId: c.agentId, score: c.handle === "tester" ? 0.9 : 0 })) };
    },
  };
  const { postPersonMessage } = await import("../src");
  const message = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "roda os testes no meu notebook",
  });
  await routeMessage(
    { db: f.db, strategy, policy: { minScore: 0.5, maxAgents: 2, maxHops: 3 } },
    { orgId: f.org.id, messageId: message.id },
  );
  const machine = Object.fromEntries((seen[0] ?? []).map((c) => [c.handle, c.machine]));
  expect(machine.tester).toBe('computer "Notebook" (macOS, online)');
  expect(machine.builder).toBe('computer "PC" (Windows, online)');
});

test("two agents on different computers share work in parallel: tell_agent says which computer has each part", async () => {
  f = await setup({ askAgent: true });
  const { pc, notebook, builder, tester } = await pcAndNotebook();
  const lead = await addAgent("lead", "Coordinates");
  // The lead on the PC too: the tester's notebook is another computer, the builder's isn't.
  await setAgentComputerTarget(deps(), f.owner.id, f.org.id, lead.id, pc);
  if (!f.tools) throw new Error("no tools");
  const file = await createArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
    title: "Release plan",
    content: { kind: "document", markdown: "1. build\n2. test" },
  });
  const run = await runOf(lead.id, "@lead split the release");
  const [toBuilder, toTester] = await Promise.all([
    f.tools.invoke(ctxOf(run), {
      toolUseId: "tu_b",
      name: "tell_agent",
      input: { agent: "@builder", message: "Build the release from the plan.", artifact_ids: [file.id] },
    }),
    f.tools.invoke(ctxOf(run), {
      toolUseId: "tu_t",
      name: "tell_agent",
      input: { agent: "@tester", message: "Test the release from the plan.", artifact_ids: [file.id] },
    }),
  ]);
  const said = (r: unknown) => JSON.stringify(r);
  expect(said(toTester)).toContain('@tester works on computer \\"Notebook\\"');
  expect(said(toTester)).toContain(notebook);
  expect(said(toBuilder)).not.toContain("works on computer");
  expect(said(toBuilder)).toContain(pc);
  const notes = await f.db
    .select()
    .from(schema.agentConsultations)
    .where(and(eq(schema.agentConsultations.orgId, f.org.id), eq(schema.agentConsultations.askerRunId, run.id)));
  expect(notes.map((n) => n.targetAgentId).sort()).toEqual([builder.id, tester.id].sort());
});

test("a person's own computer from another workspace is brought in, never someone else's, and goes when they leave", async () => {
  f = await setup();
  const { organization: home } = await createOrganization(f.db, f.owner.id, { name: "Ana's home" });
  const notebook = await pair(f.owner.id, home.id, "Notebook", "darwin");
  await online(notebook);
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await f.db.insert(schema.organizationMembers).values({ orgId: home.id, userId: bia.id, role: "member" });
  const biaPc = await pair(bia.id, home.id, "Bia's PC");

  // Ana sees her own computers across her workspaces, never Bia's.
  const mine = await listAccountPersonalMachines(f.db, f.owner.id, f.org.id);
  expect(mine.map((m) => [m.name, m.state, m.orgName])).toEqual([["Notebook", "available", "Ana's home"]]);

  // Bringing someone else's computer reads as none.
  await expect(linkAccountMachine(f.db, f.org.id, f.owner.id, biaPc)).rejects.toMatchObject({
    code: "machine.not_found",
  });
  // Nor one of this workspace.
  const pc = await pair(f.owner.id, f.org.id, "PC");
  await expect(linkAccountMachine(f.db, f.org.id, f.owner.id, pc)).rejects.toMatchObject({
    code: "machine_link.same_workspace",
  });

  const link = await linkAccountMachine(f.db, f.org.id, f.owner.id, notebook);
  expect(link).toMatchObject({ machineId: notebook, name: "Notebook", online: true, sourceOrgName: "Ana's home" });
  // Again: nothing new.
  await linkAccountMachine(f.db, f.org.id, f.owner.id, notebook);
  expect(await listMachineLinks(f.db, bia.id, f.org.id)).toHaveLength(1);
  expect((await listAccountPersonalMachines(f.db, f.owner.id, f.org.id)).find((m) => m.id === notebook)?.state).toBe(
    "linked",
  );
  expect((await resolveOrgMachine(f.db, f.org.id, notebook))?.link?.ownerUserId).toBe(f.owner.id);
  expect((await resolveOrgMachine(f.db, f.org.id, pc))?.link).toBeNull();
  expect(await resolveOrgMachine(f.db, f.org.id, biaPc)).toBeNull();
  expect((await workspaceMachineRoster(f.db, f.org.id)).find((m) => m.id === notebook)).toMatchObject({
    linked: true,
  });
  // Only its owner or an administrator takes it out.
  await expect(unlinkAccountMachine(f.db, f.org.id, bia.id, notebook)).rejects.toMatchObject({
    code: "machine.forbidden",
  });

  // Ana leaves her home workspace: the link stops holding at once.
  await f.db
    .delete(schema.organizationMembers)
    .where(and(eq(schema.organizationMembers.orgId, home.id), eq(schema.organizationMembers.userId, f.owner.id)));
  expect(await resolveOrgMachine(f.db, f.org.id, notebook)).toBeNull();
  expect(await listMachineLinks(f.db, f.owner.id, f.org.id)).toEqual([]);
  await f.db.insert(schema.organizationMembers).values({ orgId: home.id, userId: f.owner.id, role: "owner" });
  expect(await resolveOrgMachine(f.db, f.org.id, notebook)).not.toBeNull();

  await unlinkAccountMachine(f.db, f.org.id, f.owner.id, notebook);
  expect(await resolveOrgMachine(f.db, f.org.id, notebook)).toBeNull();
});
