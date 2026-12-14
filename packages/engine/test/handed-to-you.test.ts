import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import type { ModelRequest } from "@talos/providers";
import { systemText } from "@talos/providers";
import { createAgent, drainOutbox, insertMessage, openDm, postPersonMessage, type ToolContext } from "../src";
import { handedToYou } from "../src/handed-to-you";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

/** A run of @dev in #general asked by `userId`, and its tool context. */
async function devRunFor(userId: string, body: string): Promise<ToolContext> {
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId },
    body,
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
    })
    .returning();
  if (!run) throw new Error("no run");
  return {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: f.general.id,
    threadRootId: trigger.id,
    triggerMessageId: trigger.id,
  };
}

const NOTE = "Pedido da Ana: corrigir 5 pontos da página de vídeo achados no teste de QA.";

describe("what other agents handed you (ADR 0034 addendum 2026-12-09)", () => {
  test("asked in the DM whether the QA findings came, the agent reads the note another run of its own is fixing", async () => {
    const prompts: string[] = [];
    f = await setup({
      askAgent: true,
      reply: (req: ModelRequest) => {
        if (JSON.stringify(req.messages.at(-1)?.content).includes("recebendo os erros")) {
          prompts.push(systemText(req.system ?? ""));
        }
        return { chunks: ["ok"] };
      },
    });
    const junin = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      {
        name: "Junin",
        handle: "junin",
        role: "Developer",
        instructions: "You fix code.",
        credentialId: f.credential.id,
      },
      { model: "claude-sonnet-5-5" },
    );
    const bob = await addMember(f.db, f.org.id, "member", "bob");

    // The Doug's run (here @dev), asked by the owner, hands the findings to @junin agent to agent.
    const asker = await devRunFor(f.owner.id, "@dev passa os erros do QA pro junin");
    const told = await f.tools?.invoke(asker, {
      toolUseId: "tu_note",
      name: "tell_agent",
      input: { agent: "@junin", message: NOTE },
    });
    expect(told).toMatchObject({ type: "result", output: { content: expect.stringContaining("Handed to @junin") } });
    const [note] = await f.db.select().from(schema.agentConsultations);
    expect(note).toMatchObject({ kind: "note", targetAgentId: junin.id });

    // Junin's run on the note is at work (as at 14:21–14:23 in production) when the owner asks in another conversation.
    if (note?.targetRunId) {
      await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, note.targetRunId));
    } else {
      const [running] = await f.db
        .insert(schema.agentRuns)
        .values({
          orgId: f.org.id,
          agentId: junin.id,
          channelId: note?.channelId ?? f.general.id,
          threadRootId: note?.messageId ?? "",
          triggerMessageId: note?.messageId ?? "",
          trigger: "mention",
          hop: 2,
          status: "running",
        })
        .returning();
      await f.db
        .update(schema.agentConsultations)
        .set({ targetRunId: running?.id })
        .where(eq(schema.agentConsultations.id, note?.id ?? ""));
    }
    const lines = await handedToYou(f.db, {
      orgId: f.org.id,
      agentId: junin.id,
      runId: crypto.randomUUID(),
      personId: f.owner.id,
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("a note from @dev");
    expect(lines[0]).toContain("corrigir 5 pontos");
    expect(lines[0]).toContain("another run of yours is working on it right now");

    // Someone who was not where it was asked reads nothing of it.
    expect(
      await handedToYou(f.db, { orgId: f.org.id, agentId: junin.id, runId: crypto.randomUUID(), personId: bob.id }),
    ).toEqual([]);

    // The real path: the owner asks Junin in their DM, and the run's prompt holds the note and where it stands.
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: junin.id });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, {
      body: "vc ta recebendo os erros do QA do @dev?",
    });
    await drainOutbox(f.db, f.handlers);
    const prompt = prompts.at(-1) ?? "";
    expect(prompt).toContain("# What other agents handed you lately");
    expect(prompt).toContain("a note from @dev");
    expect(prompt).toContain("never say nothing came when it shows here");
  });

  test("an answered note says so, with what was answered", async () => {
    f = await setup({ askAgent: true });
    const junin = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      {
        name: "Junin",
        handle: "junin",
        role: "Developer",
        instructions: "You fix code.",
        credentialId: f.credential.id,
      },
      { model: "claude-sonnet-5-5" },
    );
    const asker = await devRunFor(f.owner.id, "@dev passa os erros do QA pro junin");
    await f.tools?.invoke(asker, {
      toolUseId: "tu_note",
      name: "tell_agent",
      input: { agent: "@junin", message: NOTE },
    });
    await f.db
      .update(schema.agentConsultations)
      .set({ status: "answered", answer: "Corrigi os 5 pontos na PR 3.", answeredAt: new Date() });
    const [line] = await handedToYou(f.db, {
      orgId: f.org.id,
      agentId: junin.id,
      runId: crypto.randomUUID(),
      personId: f.owner.id,
    });
    expect(line).toContain("you answered at");
    expect(line).toContain("Corrigi os 5 pontos na PR 3.");
  });
});
