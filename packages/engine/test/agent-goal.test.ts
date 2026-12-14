import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { systemText } from "@talos/providers";
import {
  agentGoalBlock,
  buildRunContext,
  createAgent,
  createAgentFromProposal,
  createProposedAgent,
  createSetupToolSource,
  createToolGateway,
  insertMessage,
  NEW_AGENT_DEFAULTS,
  postPersonMessage,
  type ToolContext,
} from "../src";
import { leanSystem } from "../src/cli-session/lean";
import { type Fixture, setup } from "./fixtures";

/**
 * The agent's goal (docs/adr/doug-0162-agent-goal.md): the Doug infers it when it proposes an agent, the person fills
 * nothing, and the agent reads it in every run.
 */

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const GOAL = {
  goal: "Cliente agendado e confirmado",
  done_when: ["O horário está salvo na agenda", "O cliente recebeu a confirmação"],
};
const ADA = {
  name: "Ada",
  handle: "ada",
  role: "Agendamentos",
  instructions: "Marca os horários dos clientes.",
  channels: ["#general"],
  why: "Você pediu alguém para marcar os horários.",
};

async function runFor(fx: Fixture): Promise<ToolContext> {
  const trigger = await insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId: fx.general.id,
    author: { type: "person", userId: fx.owner.id },
    body: "cria um agente para marcar os horários",
  });
  const [run] = await fx.db
    .insert(schema.agentRuns)
    .values({
      orgId: fx.org.id,
      agentId: fx.agent.id,
      channelId: fx.general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      status: "done",
    })
    .returning();
  if (!run) throw new Error("no run");
  return {
    db: fx.db,
    orgId: fx.org.id,
    agentId: fx.agent.id,
    runId: run.id,
    channelId: fx.general.id,
    threadRootId: trigger.id,
    triggerMessageId: trigger.id,
  };
}

async function propose(fx: Fixture, input: Record<string, unknown>) {
  const tools = createToolGateway({
    sources: [createSetupToolSource({ pubsub: fx.pubsub, ai: { gateway: fx.gateway } })],
  });
  const res = await tools.invoke(await runFor(fx), {
    toolUseId: `tu_${crypto.randomUUID()}`,
    name: "propose_agent",
    input,
  });
  if (res.type !== "result") throw new Error(`not a result: ${res.type}`);
  return res.output;
}
const messageIdOf = (out: { data?: unknown }) =>
  (out.data as { agentProposal: { messageId: string } }).agentProposal.messageId;
const cards = async (fx: Fixture) =>
  (await fx.db.select().from(schema.messages).where(eq(schema.messages.orgId, fx.org.id))).filter(
    (m) => (m.meta as { actionCard?: { kind?: string } }).actionCard?.kind === "agent_proposal",
  );

describe("propose_agent", () => {
  test("without a goal and a check the card never goes up: it is the Doug's to infer, never a question", async () => {
    f = await setup();
    const none = await propose(f, ADA);
    expect(none.isError).toBe(true);
    const blank = await propose(f, { ...ADA, goal: "   ", done_when: [" "] });
    expect(blank.isError).toBe(true);
    expect(blank.content).toContain("never ask them");
    expect(await cards(f)).toHaveLength(0);
  });

  test("Criar: the agent is born with the goal on the card", async () => {
    f = await setup();
    const out = await propose(f, { ...ADA, ...GOAL });
    expect(out.isError).toBeUndefined();
    const made = await createProposedAgent(
      { db: f.db, pubsub: f.pubsub, gateway: f.gateway },
      f.owner.id,
      f.org.id,
      messageIdOf(out),
    );
    expect(made.agent.goal).toEqual({ goal: GOAL.goal, doneWhen: GOAL.done_when });
  });

  test("created from the review screen, which has no field for it, the card's goal still goes with it", async () => {
    f = await setup();
    const out = await propose(f, { ...ADA, ...GOAL });
    const agent = await createAgentFromProposal(
      { db: f.db, pubsub: f.pubsub },
      f.owner.id,
      f.org.id,
      messageIdOf(out),
      () =>
        createAgent(
          f.db,
          f.owner.id,
          f.org.id,
          { name: "Ada", handle: "ada", instructions: "Marca." },
          NEW_AGENT_DEFAULTS,
        ),
    );
    expect(agent.goal).toEqual({ goal: GOAL.goal, doneWhen: GOAL.done_when });
  });
});

describe("what the agent reads", () => {
  test("its goal right after its instructions, with set_goal carrying the checks; nothing when it has none", async () => {
    f = await setup();
    const trigger = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev marca a Clara amanhã às 10h",
    });
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, trigger.id));
    if (!run) throw new Error("no run");
    const without = systemText((await buildRunContext(f.db, run, f.agent, { maxMessages: 30 })).system);
    expect(without).not.toContain("# Your goal");

    const goal = { goal: GOAL.goal, doneWhen: GOAL.done_when };
    const text = systemText((await buildRunContext(f.db, run, { ...f.agent, goal }, { maxMessages: 30 })).system);
    expect(text).toContain(agentGoalBlock(goal));
    expect(text).toContain("- O cliente recebeu a confirmação");
    expect(text).toContain("set_goal");
    expect(text.indexOf("# Your goal")).toBeGreaterThan(text.indexOf("You are Dev"));
  });

  test("a CLI session keeps it among the sections that always stay", () => {
    const goal = agentGoalBlock({ goal: GOAL.goal, doneWhen: GOAL.done_when });
    const system = ["# Your instructions\nMarca os horários.", `# Team notes\n${"x".repeat(2_000)}`, goal].join("\n\n");
    const lean = leanSystem(system, 1_000);
    expect(lean.text).toContain(goal);
    expect(lean.dropped).toEqual(["Team notes"]);
  });

  test("an agent's goal block is empty without a goal", () => {
    expect(agentGoalBlock(null)).toBe("");
  });
});
