import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import {
  addChannelMember,
  buildRunContext,
  insertMessage,
  listSessions,
  openPersonAgentDm,
  postPersonMessage,
  reopenSession,
  sessionMessages,
  startSession,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/**
 * Reopening an earlier session brings it back whole (docs/adr/doug-0056-conversation-sessions.md, addendum
 * 2026-11-21): the agents' replies, their approval cards and what their runs delivered come back with the people's
 * messages, even from a run still waiting on someone, while the session that was current keeps them hidden.
 */

let f = undefined as unknown as Fixture;
afterEach(async () => {
  const open = f;
  f = undefined as unknown as Fixture;
  await open?.close();
});

const tick = () => new Promise((r) => setTimeout(r, 15));

async function say(userId: string, channelId: string, body: string) {
  const message = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, channelId, { body });
  const [run] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(and(eq(schema.agentRuns.orgId, f.org.id), eq(schema.agentRuns.triggerMessageId, message.id)));
  await tick();
  if (!run) throw new Error("no run");
  return run;
}

/** What the agent's run posted: its result, and an approval card it waits on (the run stays waiting). */
async function agentWork(channelId: string, runId: string) {
  for (const [body, meta] of [
    ["Resultado: o relatório da semana está pronto", {}],
    ["Preciso da sua aprovação para enviar o e-mail ao cliente", { approvalId: crypto.randomUUID() }],
  ] as const) {
    await f.db.transaction((tx) =>
      insertMessage(tx, {
        orgId: f.org.id,
        channelId,
        author: { type: "agent", agentId: f.agent.id, runId, hop: 1 },
        body,
        meta,
      }),
    );
  }
  await f.db.update(schema.agentRuns).set({ status: "waiting_approval" }).where(eq(schema.agentRuns.id, runId));
  await tick();
}

const contextOf = async (run: typeof schema.agentRuns.$inferSelect) =>
  JSON.stringify((await buildRunContext(f.db, run, f.agent, { maxMessages: 40 })).messages);

const AGENT_LINES = ["o relatório da semana está pronto", "aprovação para enviar o e-mail ao cliente"];

async function reopenFlow(channelId: string, author: string, ask: string) {
  const asked = await say(author, channelId, ask);
  await agentWork(channelId, asked.id);

  // A new session: the run still waits, so it is held in the session before, and nothing of it shows here.
  const started = await startSession(f.db, author, f.org.id, channelId);
  expect(started?.heldRunIds).toEqual([asked.id]);
  await tick();
  const fresh = await say(author, channelId, `${channelId === f.general.id ? "@dev " : ""}Outro assunto agora`);
  await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, fresh.id));
  const inNew = await contextOf(fresh);
  for (const line of [...AGENT_LINES, "Faz o relatório"]) expect(inNew).not.toContain(line);

  // Back to the first session: the person's message, the agent's result and its approval card are all there.
  const reopened = await reopenSession(f.db, author, f.org.id, channelId, null);
  // The waiting run is the reopened session's own: not held away from it.
  expect(reopened?.heldRunIds).toEqual([]);
  await tick();
  const again = await say(author, channelId, `${channelId === f.general.id ? "@dev " : ""}E então, mandou?`);
  const back = await contextOf(again);
  for (const line of [...AGENT_LINES, "Faz o relatório"]) expect(back).toContain(line);
  // The session it replaced stays out.
  expect(back).not.toContain("Outro assunto agora");
  // And the waiting run, reading again, still has what it was asked (its own replies are in its transcript).
  expect(await contextOf(asked)).toContain("Faz o relatório");
  return listSessions(f.db, author, f.org.id, channelId);
}

describe("reopening an earlier session", () => {
  test("in a DM, the agent's result and approval card come back", async () => {
    f = await setup({ reply: () => ({ chunks: ["ok"] }) });
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const sessions = await reopenFlow(dm.id, f.owner.id, "Faz o relatório da semana e manda pro cliente");
    expect(sessions.filter((s) => s.current)).toHaveLength(1);
  });

  test("in a channel, the same for everyone there", async () => {
    f = await setup({ reply: () => ({ chunks: ["ok"] }) });
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    await reopenFlow(f.general.id, bia.id, "@dev Faz o relatório da semana e manda pro cliente");
  });

  test("a run held by the pencil answers late, and its answer comes back with the session it reopens", async () => {
    f = await setup({ reply: () => ({ chunks: ["ok"] }) });
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const asked = await say(f.owner.id, dm.id, "Arruma o soltar arquivo na caixa de mensagem");
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, asked.id));
    await startSession(f.db, f.owner.id, f.org.id, dm.id);
    await tick();
    const other = await say(f.owner.id, dm.id, "Outro assunto agora");
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, other.id));
    // The held run finishes after the pencil: its answer is the first session's.
    await f.db.transaction((tx) =>
      insertMessage(tx, {
        orgId: f.org.id,
        channelId: dm.id,
        author: { type: "agent", agentId: f.agent.id, runId: asked.id, hop: 1 },
        body: "A PR #39 está aberta",
      }),
    );
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, asked.id));
    await tick();

    const reopened = await reopenSession(f.db, f.owner.id, f.org.id, dm.id, null);
    await tick();
    const shown = JSON.stringify(await sessionMessages(f.db, f.owner.id, f.org.id, dm.id, reopened?.id ?? ""));
    expect(shown).toContain("A PR #39 está aberta");
    expect(shown).not.toContain("Outro assunto agora");
    const again = await say(f.owner.id, dm.id, "E a PR, já dá pra mesclar?");
    const back = await contextOf(again);
    expect(back).toContain("A PR #39 está aberta");
    expect(back).toContain("Arruma o soltar arquivo");
    expect(back).not.toContain("Outro assunto agora");
  });
});

describe("going back and forth between session tabs", () => {
  test("ten switches keep every message of the first conversation", async () => {
    f = await setup({ reply: () => ({ chunks: ["ok"] }) });
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const first = await say(f.owner.id, dm.id, "Primeira mensagem da conversa original");
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, first.id));
    const second = await say(f.owner.id, dm.id, "Segunda mensagem da conversa original");
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, second.id));
    const other = await startSession(f.db, f.owner.id, f.org.id, dm.id);
    await tick();
    const elsewhere = await say(f.owner.id, dm.id, "Assunto da outra aba");
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, elsewhere.id));

    // Tab A is the first session (id null), tab B the new one: each switch reopens the other tab's latest session.
    let a: string | null = null;
    let b: string | null = other?.id ?? null;
    for (let i = 0; i < 10; i++) {
      const toA = await reopenSession(f.db, f.owner.id, f.org.id, dm.id, a);
      a = toA?.id ?? null;
      await tick();
      const toB = await reopenSession(f.db, f.owner.id, f.org.id, dm.id, b);
      b = toB?.id ?? null;
      await tick();
    }
    const back = await reopenSession(f.db, f.owner.id, f.org.id, dm.id, a);
    await tick();
    // No stretch was added for switches with nothing said: the first conversation's stretch is still carried.
    expect(back?.spans.length).toBeLessThanOrEqual(2);
    const shown = JSON.stringify(await sessionMessages(f.db, f.owner.id, f.org.id, dm.id, back?.id ?? ""));
    expect(shown).toContain("Primeira mensagem da conversa original");
    expect(shown).toContain("Segunda mensagem da conversa original");
    expect(shown).not.toContain("Assunto da outra aba");
    const again = await say(f.owner.id, dm.id, "E agora, onde paramos?");
    const context = await contextOf(again);
    expect(context).toContain("Primeira mensagem da conversa original");
    expect(context).toContain("Segunda mensagem da conversa original");
    expect(context).not.toContain("Assunto da outra aba");
  });

  test("an empty new tab reopened stays empty and new", async () => {
    f = await setup({ reply: () => ({ chunks: ["ok"] }) });
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const asked = await say(f.owner.id, dm.id, "Uma conversa que já existia");
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, asked.id));
    const empty = await startSession(f.db, f.owner.id, f.org.id, dm.id);
    await tick();
    // Peek at the first tab, then come back to the empty one.
    await reopenSession(f.db, f.owner.id, f.org.id, dm.id, null);
    await tick();
    const back = await reopenSession(f.db, f.owner.id, f.org.id, dm.id, empty?.id ?? "");
    await tick();
    expect(back?.spans).toEqual([]);
    const current = (await listSessions(f.db, f.owner.id, f.org.id, dm.id)).find((s) => s.current);
    expect(current?.id).toBe(back?.id ?? "");
    expect(current?.spans).toEqual([]);
    expect(current?.messages).toBe(0);
  });
});
