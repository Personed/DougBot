import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import {
  createContextToolSource,
  createToolGateway,
  decideProposal,
  insertMessage,
  openPersonAgentDm,
  proposeChange,
  type ToolContext,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

/** An idea of the fixture's agent: a rule for its instructions, carrying a routine to make (or not). */
async function idea(routine: boolean, change = "Toda sexta às 17h, monte o relatório da semana.") {
  const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
  const made = await proposeChange(
    { db: f.db, pubsub: f.pubsub, judge: f.context.judge },
    {
      orgId: f.org.id,
      agentId: f.agent.id,
      target: "agent_instructions",
      change,
      rationale: "Relatório toda sexta: já fiz 3 vezes à mão.",
      requesterId: f.owner.id,
      ...(routine
        ? {
            routine: {
              name: "Relatório toda sexta",
              prompt: "Monte o relatório da semana dos clientes e me mostre antes de mandar.",
              rule: { freq: "weekly", byWeekday: ["FR"], time: "17:00" },
              channelId: dm.id,
              threadId: null,
            },
          }
        : {}),
    },
  );
  const [p] = made.proposals;
  if (!p) throw new Error("no proposal");
  return { p, dm };
}

const routinesOf = () =>
  f.db
    .select()
    .from(schema.routines)
    .where(and(eq(schema.routines.orgId, f.org.id), eq(schema.routines.agentId, f.agent.id)));
const instructions = async () =>
  (await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id)))[0]?.instructions ?? "";

describe("an idea that is a routine to make (Decisões' Criar rotina)", () => {
  test("accepting it makes the routine as the person, in the conversation it names, and leaves the text alone", async () => {
    f = await setup();
    const { p, dm } = await idea(true);
    expect(p.routine?.name).toBe("Relatório toda sexta");
    const before = await instructions();
    const decided = await decideProposal(f.db, f.owner.id, f.org.id, p.id, "accept", { pubsub: f.pubsub });
    expect(decided.status).toBe("accepted");
    const made = await routinesOf();
    expect(made).toHaveLength(1);
    expect(made[0]?.name).toBe("Relatório toda sexta");
    expect(made[0]?.createdByUserId).toBe(f.owner.id);
    expect(made[0]?.triggerType).toBe("schedule");
    expect(JSON.stringify(made[0]?.target)).toContain(dm.id);
    expect(JSON.stringify(made[0]?.rule)).toContain("FR");
    // Its text is not the agent's to carry: the routine asks it each Friday.
    expect(await instructions()).toBe(before);
  });

  test("three people pressing Criar rotina at once make one routine; the others are told it was decided", async () => {
    f = await setup();
    const { p } = await idea(true);
    const results = await Promise.allSettled(
      [0, 1, 2].map(() => decideProposal(f.db, f.owner.id, f.org.id, p.id, "accept", { pubsub: f.pubsub })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(refused).toHaveLength(2);
    for (const r of refused) expect(String(r.reason)).toContain("already decided");
    expect(await routinesOf()).toHaveLength(1);
  });

  test("a routine the person may not make leaves the idea open, and nothing is made", async () => {
    f = await setup();
    const { p } = await idea(true);
    // The routine names a conversation that doesn't exist: making it fails, and the claim rolls back with it.
    await f.db
      .update(schema.contextProposals)
      .set({ routine: { ...(p.routine as object), channelId: crypto.randomUUID() } as never })
      .where(eq(schema.contextProposals.id, p.id));
    await expect(decideProposal(f.db, f.owner.id, f.org.id, p.id, "accept", { pubsub: f.pubsub })).rejects.toBeTruthy();
    expect(await routinesOf()).toHaveLength(0);
    const [row] = await f.db.select().from(schema.contextProposals).where(eq(schema.contextProposals.id, p.id));
    expect(row?.status).toBe("pending");
  });

  test("a plain idea changes the text and makes no routine; refusing a routine idea makes none", async () => {
    f = await setup();
    const plain = await idea(false);
    expect(plain.p.routine ?? null).toBeNull();
    await decideProposal(f.db, f.owner.id, f.org.id, plain.p.id, "accept", { pubsub: f.pubsub });
    expect(await instructions()).toContain("Toda sexta às 17h");
    expect(await routinesOf()).toHaveLength(0);
    const asked = await idea(true, "Toda segunda, revise a pauta.");
    await decideProposal(f.db, f.owner.id, f.org.id, asked.p.id, "reject", { pubsub: f.pubsub });
    expect(await routinesOf()).toHaveLength(0);
  });
});

describe("the agent's own idea with a routine (propose_instruction_change's `routine`)", () => {
  /** @dev's run on Ana's own words in #general: a text change she may make would apply at once. */
  async function run(): Promise<ToolContext> {
    const trigger = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "toda sexta você monta o relatório na mão, né?",
    });
    const [r] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: trigger.id,
        triggerMessageId: trigger.id,
        trigger: "mention",
        hop: 1,
        status: "done",
      })
      .returning();
    if (!r) throw new Error("no run");
    return {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: r.id,
      channelId: f.general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
    };
  }
  async function propose(input: Record<string, unknown>) {
    const tools = createToolGateway({ sources: [createContextToolSource(f.context)] });
    const res = await tools.invoke(await run(), {
      toolUseId: `tu_${crypto.randomUUID()}`,
      name: "propose_instruction_change",
      input,
    });
    if (res.type !== "result") throw new Error(`not a result: ${res.type}`);
    return res.output as { content: string; isError?: boolean };
  }
  const pending = () =>
    f.db
      .select()
      .from(schema.contextProposals)
      .where(and(eq(schema.contextProposals.orgId, f.org.id), eq(schema.contextProposals.status, "pending")));

  test("a draft with a schedule waits on the card with its routine, and accepting it makes that routine here", async () => {
    f = await setup();
    const before = await instructions();
    const out = await propose({
      target: "my_instructions",
      change: "Toda sexta às 17h, monto o relatório da semana.",
      reason: "Já montei 3 vezes à mão.",
      routine: {
        name: "Relatório toda sexta",
        prompt: "Monte o relatório da semana dos clientes e mostre antes de mandar.",
        schedule: "0 17 * * 5",
      },
    });
    expect(out.isError).toBeFalsy();
    // Never made at once, though Ana may decide: the card waits for her Criar rotina.
    expect(out.content).not.toContain("Applied");
    const [p] = await pending();
    expect(p?.routine).toMatchObject({ name: "Relatório toda sexta", channelId: f.general.id });
    expect(JSON.stringify(p?.routine?.rule)).toContain("FR");
    expect(await routinesOf()).toHaveLength(0);
    await decideProposal(f.db, f.owner.id, f.org.id, p?.id ?? "", "accept", { pubsub: f.pubsub });
    const made = await routinesOf();
    expect(made).toHaveLength(1);
    expect(made[0]?.name).toBe("Relatório toda sexta");
    expect(JSON.stringify(made[0]?.target)).toContain(f.general.id);
    expect(await instructions()).toBe(before);
  });

  test("a schedule that can't be read, too often, or a draft on another target is refused and proposes nothing", async () => {
    f = await setup();
    const draft = (schedule: string) => ({ name: "Relatório", prompt: "Monte o relatório.", schedule });
    const base = { target: "my_instructions", change: "Monto o relatório toda semana." };
    for (const input of [
      { ...base, routine: draft("99 99 * * *") },
      { ...base, routine: draft("* * * * *") },
      { ...base, target: "org_context", routine: draft("0 17 * * 5") },
    ]) {
      const out = await propose(input);
      expect(out.isError).toBe(true);
    }
    expect(await pending()).toHaveLength(0);
  });
});
