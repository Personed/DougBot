import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema, sql } from "@talos/db";
import {
  type AgentProposalCard,
  agentProposalOf,
  createProposedAgent,
  createSetupToolSource,
  createToolGateway,
  defaultKnowledgeHint,
  ensureRightHand,
  insertMessage,
  LOCAL_SCRIPTS_KNOWLEDGE,
  matchingDefaultKnowledge,
  ownComputersLine,
  RIGHT_HAND,
  rightHandPrompt,
  type ToolContext,
  WEB_SCRAPING_KNOWLEDGE,
} from "../src";
import { addMember, type Fixture, setup, withAgentGoal } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/** Agents on the person's own computer, running their own scripts (docs/adr/doug-0166-agents-on-the-persons-computer.md). */

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

/** A run of @dev on a message `userId` wrote in #general. */
async function runFor(fx: Fixture, userId: string, body: string): Promise<ToolContext> {
  const trigger = await insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId: fx.general.id,
    author: { type: "person", userId },
    body,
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

async function propose(fx: Fixture, ctx: ToolContext, input: Record<string, unknown>) {
  const tools = createToolGateway({
    sources: [createSetupToolSource({ pubsub: fx.pubsub, ai: { gateway: fx.gateway } })],
  });
  const res = await tools.invoke(ctx, {
    toolUseId: `tu_${crypto.randomUUID()}`,
    name: "propose_agent",
    input: withAgentGoal("propose_agent", input),
  });
  if (res.type !== "result") throw new Error(`not a result: ${res.type}`);
  return res.output;
}

const cardOf = async (fx: Fixture, id: string) => {
  const [m] = await fx.db.select().from(schema.messages).where(eq(schema.messages.id, id));
  return agentProposalOf(m?.meta) as AgentProposalCard;
};

const SCOUT = {
  name: "Olheiro",
  handle: "olheiro",
  role: "Concorrentes",
  instructions: "Roda os scripts de busca da Ana no PC dela e resume o que mudou nas concorrentes.",
  why: "Você pediu para rodar seus scripts de busca todo dia.",
  routine: { schedule: "0 9 * * *", prompt: "Roda os scripts de busca e resume.", title: "Concorrentes" },
};

describe("propose_agent with the asker's computer", () => {
  test("names a computer the asker connected; another person's, or none, is refused with what it can name", async () => {
    f = await setup();
    const pc = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "PC da Ana" });
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    await pairMachine({ db: f.db, pubsub: f.pubsub }, bia.id, f.org.id, { name: "Note da Bia" });

    const refused = await propose(f, await runFor(f, f.owner.id, "roda meus scripts"), {
      ...SCOUT,
      computer: "Note da Bia",
    });
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain('"PC da Ana"');

    const out = await propose(f, await runFor(f, f.owner.id, "roda meus scripts no meu pc todo dia"), {
      ...SCOUT,
      computer: "pc da ana",
    });
    expect(out.isError).toBeUndefined();
    expect(out.content).toContain("It works on PC da Ana.");
    const id = (out.data as { agentProposal: { messageId: string } }).agentProposal.messageId;
    expect((await cardOf(f, id)).params.draft.computer).toEqual({
      machineId: pc.machineId,
      name: "PC da Ana",
      ownerUserId: f.owner.id,
    });

    // Someone with no computer of their own: told how they connect one.
    const caio = await addMember(f.db, f.org.id, "admin", "caio");
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: caio.id });
    const none = await propose(f, await runFor(f, caio.id, "roda meus scripts"), {
      ...SCOUT,
      handle: "olheiro2",
      computer: "meu pc",
    });
    expect(none.isError).toBe(true);
    expect(none.content).toContain("desktop app");
  });

  test("its AI is an account on that computer, never one signed in elsewhere", async () => {
    f = await setup();
    const pc = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "PC", exec: true });
    const mac = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "Mac", exec: true });
    await f.db.insert(schema.machineAccounts).values({
      id: "0193aaaa-0000-4000-8000-0000000000a1",
      orgId: f.org.id,
      machineId: mac.machineId,
      kind: "claude_code",
      label: "Claude do Mac",
      status: "active",
      createdBy: f.owner.id,
    });
    const out = await propose(f, await runFor(f, f.owner.id, "roda meus scripts no pc"), {
      ...SCOUT,
      computer: "PC",
    });
    const id = (out.data as { agentProposal: { messageId: string } }).agentProposal.messageId;
    expect((await cardOf(f, id)).params.draft.ai).toEqual({ kind: "model" });

    const made = await createProposedAgent(
      { db: f.db, pubsub: f.pubsub, gateway: f.gateway },
      f.owner.id,
      f.org.id,
      id,
    );
    const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, made.agent.id));
    expect(agent?.machineId).toBe(pc.machineId);
    expect((await cardOf(f, id)).applied?.machineIds).toEqual([pc.machineId]);
    const [notice] = (
      await f.db
        .select()
        .from(schema.messages)
        .where(sql`${schema.messages.meta}->'notice'->>'kind' = 'proposal_result'`)
    ).map((m) => m.meta.notice as { text: string });
    expect(notice?.text).toContain("works on PC, the computer its owner connected");
  });

  test("only who connected it gives it: another admin creates the agent, and the computer waits for its owner", async () => {
    f = await setup();
    const pc = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "PC da Ana" });
    const out = await propose(f, await runFor(f, f.owner.id, "roda meus scripts no meu pc"), {
      ...SCOUT,
      computer: "PC da Ana",
    });
    const id = (out.data as { agentProposal: { messageId: string } }).agentProposal.messageId;
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: bia.id });
    const made = await createProposedAgent({ db: f.db, pubsub: f.pubsub, gateway: f.gateway }, bia.id, f.org.id, id);
    const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, made.agent.id));
    expect(agent?.machineId).not.toBe(pc.machineId);
    expect((await cardOf(f, id)).applied?.machineIds).toEqual([]);
  });
});

describe("the Doug knows the person's own computer", () => {
  test("in their DM only, the computers they connected, with what to do there", async () => {
    f = await setup();
    await ensureRightHand(f.db, f.org.id);
    const [doug] = await f.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
    if (!doug) throw new Error("no right hand");
    await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { name: "PC da Ana", os: "windows" });
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const prompt = (personId: string, inDm: boolean) =>
      rightHandPrompt({ db: f.db }, { orgId: f.org.id, agent: doug, personId, inDm });

    const mine = await prompt(f.owner.id, true);
    expect(mine).toContain("# Their own computer");
    expect(mine).toContain('"PC da Ana" (Windows)');
    expect(mine).toContain("propose_agent with `computer`");
    expect(await prompt(f.owner.id, false)).not.toContain("# Their own computer");
    expect(await prompt(bia.id, true)).not.toContain("PC da Ana");
    expect(ownComputersLine([])).toBe("");
  });
});

describe("built-in knowledge for the person's scripts", () => {
  test("called for by their own scripts, never by writing new code or other work", () => {
    for (const text of [
      "no meu pc eu tenho vários scripts de busca por Python",
      "da pra criar script dentro dos agentes? eles acionarem no caso pra rodar no pc",
      "roda meus scripts todo dia",
      "run my python scripts on my laptop",
      "executa o script no computador",
    ])
      expect([text, LOCAL_SCRIPTS_KNOWLEDGE.matches(text)]).toEqual([text, true]);
    for (const text of [
      "oi",
      "escreve um script python que soma dois números",
      "prepara o relatório da semana",
      "faz o deploy no cloudflare",
      "cria uma peça visual editorial",
    ])
      expect([text, LOCAL_SCRIPTS_KNOWLEDGE.matches(text)]).toEqual([text, false]);
    expect(matchingDefaultKnowledge("roda meus scripts de scraping").map((k) => k.slug)).toEqual([
      "web-scraping",
      "local-scripts",
    ]);
    expect(defaultKnowledgeHint()).toContain("local-scripts");
  });

  test("runs the scripts where they are, and web scraping's first rung names it", () => {
    expect(LOCAL_SCRIPTS_KNOWLEDGE.body).toContain("start_task com `cwd`");
    expect(LOCAL_SCRIPTS_KNOWLEDGE.body).toContain("request_folder_access");
    expect(WEB_SCRAPING_KNOWLEDGE.body).toContain("guia local-scripts");
  });
});
