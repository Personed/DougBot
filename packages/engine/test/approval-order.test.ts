import { afterEach, expect, test } from "bun:test";
import { asc, eq, schema } from "@dougbot/db";
import { decideApproval, drainOutbox, expireApprovals, postPersonMessage, type ToolSource } from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const WHY = "A pessoa pediu para responder os e-mails de feedback.";
const FIRST = "3f2a9c1e-5b7d-4e8f-a1c2-d3e4f5a6b7c8";
const SECOND = "7c1d2e3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f";
const _THIRD = "9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b";

const sent: string[] = [];
const mail: ToolSource = {
  name: "mail",
  tools: async () => [
    {
      name: "reply_to_received_email",
      description: "Reply to a received email",
      scope: "",
      sensitive: true,
      inputSchema: {
        type: "object",
        properties: { email_id: { type: "string" }, subject: { type: "string" }, text: { type: "string" } },
      },
      execute: async (input) => {
        sent.push((input as { text: string }).text);
        return { content: "sent" };
      },
    },
  ],
};

const reply = (emailId: string, text: string) => ({
  name: "reply_to_received_email",
  input: { email_id: emailId, subject: "Re: Feedback", text, why: WHY },
});

/** What each model call got, in order: a resumed run reads there why its action didn't run. */
const prompts: string[] = [];

/**
 * Two runs of the agent in one conversation, each asking for one reply (docs/adr/doug-0152-task-scoped-cards.md): each
 * request on its own run's card, never one shared card.
 */
async function twoRuns() {
  sent.length = 0;
  prompts.length = 0;
  f = await setup({
    toolSources: [mail],
    reply: (req, call) => {
      prompts.push(JSON.stringify(req));
      if (call === 1) return { chunks: ["Primeira resposta pronta."], toolUses: [reply(FIRST, "Primeira")] };
      if (call === 2) return { chunks: ["Segunda resposta pronta."], toolUses: [reply(SECOND, "Segunda")] };
      return { chunks: ["Feito."] };
    },
  });
  const post = (body: string, threadId?: string) =>
    postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body, threadId });
  const ask = await post("@dev responde o primeiro feedback");
  await drainOutbox(f.db, f.handlers);
  // Sent while the first run waits on its approval: a run of its own, with a card of its own.
  await post("@dev e responde o segundo também", ask.id);
  await drainOutbox(f.db, f.handlers);
  const rows = await f.db.select().from(schema.approvals).orderBy(asc(schema.approvals.createdAt));
  const [first, second] = rows;
  if (!first || !second) throw new Error("two requests expected");
  expect(second.runId).not.toBe(first.runId);
  expect(first.messageId).not.toBeNull();
  expect(second.messageId).not.toBeNull();
  expect(second.messageId).not.toBe(first.messageId);
  return { first, second };
}

const decide = (id: string, decision: "approve" | "refuse") =>
  decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, id, { decision });

const row = async (id: string) => (await f.db.select().from(schema.approvals)).find((r) => r.id === id) ?? null;
const runStatus = async (id: string | null) =>
  (await f.db.select().from(schema.agentRuns)).find((r) => r.id === id)?.status;

test("two tasks, two cards: the later one approved first runs at once, never waiting behind the other", async () => {
  const { first, second } = await twoRuns();
  await decide(second.id, "approve");
  await drainOutbox(f.db, f.handlers);
  expect(sent).toEqual(["Segunda"]);
  expect((await row(second.id))?.executedAt).not.toBeNull();
  expect(await runStatus(second.runId)).toBe("done");
  // The first task still waits on its own card, untouched.
  expect((await row(first.id))?.status).toBe("pending");
  expect(await runStatus(first.runId)).toBe("waiting_approval");

  await decide(first.id, "approve");
  await drainOutbox(f.db, f.handlers);
  expect(sent).toEqual(["Segunda", "Primeira"]);
});

test("refusing one task's request never keeps another task's approved action from running", async () => {
  const { first, second } = await twoRuns();
  await decide(second.id, "approve");
  await drainOutbox(f.db, f.handlers);
  await decide(first.id, "refuse");
  await drainOutbox(f.db, f.handlers);
  expect(sent).toEqual(["Segunda"]);
  const kept = await row(second.id);
  expect(kept?.result).not.toMatchObject({ notRunAfter: first.id });
  expect(prompts.some((p) => p.includes("Not done:"))).toBe(false);
  expect(await runStatus(second.runId)).toBe("done");
});

test("one task's request expiring leaves the other task's card and action alone", async () => {
  const { first, second } = await twoRuns();
  await f.db
    .update(schema.approvals)
    .set({ expiresAt: new Date(Date.now() - 60_000) })
    .where(eq(schema.approvals.id, first.id));
  await expireApprovals({ db: f.db, pubsub: f.pubsub });
  await drainOutbox(f.db, f.handlers);
  expect((await row(first.id))?.status).toBe("expired");
  expect((await row(second.id))?.status).toBe("pending");
  await decide(second.id, "approve");
  await drainOutbox(f.db, f.handlers);
  expect(sent).toEqual(["Segunda"]);
});

/** One run asking for two replies in one turn: both on its one card, in its own order. */
async function oneRunTwoAsks() {
  sent.length = 0;
  prompts.length = 0;
  f = await setup({
    toolSources: [mail],
    reply: (req, call) => {
      prompts.push(JSON.stringify(req));
      if (call === 1)
        return { chunks: ["Duas respostas prontas."], toolUses: [reply(FIRST, "a1"), reply(SECOND, "a2")] };
      return { chunks: ["Feito."] };
    },
  });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev responde os dois feedbacks",
  });
  await drainOutbox(f.db, f.handlers);
  const [a1, a2] = await f.db.select().from(schema.approvals).orderBy(asc(schema.approvals.createdAt));
  if (!a1 || !a2) throw new Error("two requests expected");
  expect(a2.runId).toBe(a1.runId);
  expect(a2.messageId).toBe(a1.messageId);
  return { a1, a2 };
}

test("within one task: approved before the request asked ahead of it was refused, it doesn't run, and the agent reads why", async () => {
  const { a1, a2 } = await oneRunTwoAsks();
  await decide(a2.id, "approve");
  await drainOutbox(f.db, f.handlers);
  expect(sent).toEqual([]);
  await decide(a1.id, "refuse");
  await drainOutbox(f.db, f.handlers);
  expect(sent).toEqual([]);
  const kept = await row(a2.id);
  expect(kept?.status).toBe("approved");
  expect(kept?.executedAt).toBeNull();
  expect(kept?.result).toMatchObject({ isError: true, notRunAfter: a1.id });
  // The earlier request named with its values: two requests of one tool tell apart.
  expect((kept?.result as { content?: string } | null)?.content).toContain("text=a1");
  expect(prompts.some((p) => p.includes("Not done:") && p.includes("was refused after this one was approved"))).toBe(
    true,
  );
  expect(await runStatus(a2.runId)).toBe("done");
});

test("within one task: both approved, they run in the order asked", async () => {
  const { a1, a2 } = await oneRunTwoAsks();
  await decide(a2.id, "approve");
  await decide(a1.id, "approve");
  await drainOutbox(f.db, f.handlers);
  expect(sent).toEqual(["a1", "a2"]);
});
