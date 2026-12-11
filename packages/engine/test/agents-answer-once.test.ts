import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { systemText } from "@talos/providers";
import {
  AGENT_CONDUCT_POLICY,
  approvalsLine,
  buildRunContext,
  createAgent,
  createAskUserToolSource,
  createReactToolSource,
  insertMessage,
  MENTION_RULE,
  openAgentDm,
  postPersonMessage,
  WHY_AN_AGENT_CALLED,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/**
 * What agents read so a person's question gets one answer, asked once: an approval asked with the action itself, no
 * "already answered", no relaying or public corrections between agents, numbers computed and kept in their units, a
 * chart and a linked message where they help.
 */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

async function channelRun(body = "@dev quantos pedidos entraram hoje?") {
  const ask = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, ask.id));
  if (!run) throw new Error("no run");
  return run;
}

test("an approval is asked with the action itself: its card is the question, never a text before it", async () => {
  const approvals = approvalsLine("risky", false);
  expect(approvals).toContain("Call the tool with your findings and concrete action in `action`/`why`");
  expect(approvals).toContain("a yes in the chat before the card approves nothing");
  expect(approvals).toContain("decide_approvals");
  expect(approvals).not.toContain("don't call its tool or `ask_user` for it");
  const [askUser] = await createAskUserToolSource().tools({} as never);
  expect(askUser?.description).toContain("Never to approve an action whose own card asks: call it.");
  expect(askUser?.description).not.toContain("a sensitive or irreversible action is next");
});

test("a question gets its answer directly, never 'already answered', with the earlier message linked", () => {
  expect(AGENT_CONDUCT_POLICY).toContain("or say 'already answered'");
  expect(AGENT_CONDUCT_POLICY).toContain("link it");
});

test("numbers are computed with code and kept in their source's units and currency", () => {
  expect(AGENT_CONDUCT_POLICY).toContain("compute math in code keeping units/currency");
});

test("with tools: a chart without being asked, earlier messages linked, questions on a card", async () => {
  f = await setup();
  const run = await channelRun();
  const text = systemText(
    (await buildRunContext(f.db, run, f.agent, { maxMessages: 10, toolsAvailable: true, askUser: true })).system,
  );
  // Reworded shorter in 47ebd89079 (chat replies only; files get full craft): still a chart whenever numbers are compared.
  expect(text).toContain(
    "In chat replies, compared numbers (categories, periods, trends, shares) get a ```chart JSON block",
  );
  expect(text).toContain("to a message, paste its link (a memory search gives it)");
  // One rule on mentions (doug-0142 §3): asking and handing work go through the tools, credit is a plain name.
  expect(text).toContain(MENTION_RULE);
  const [askUser] = await createAskUserToolSource().tools({} as never);
  expect(askUser?.description).toContain("never write any of them in your text too");
  expect(askUser?.description).toContain("Never to approve an action whose own card asks");
});

const qaAgent = () =>
  createAgent(f.db, f.owner.id, f.org.id, { name: "QA", handle: "qa" }, { model: "claude-sonnet-5-5" });

test("an ok, a thanks or an 'I'll wait' gets at most a reaction; a question card's question is never in the text too", async () => {
  const [reactTool] = await createReactToolSource({}).tools({} as never);
  expect(reactTool?.description).toContain(
    '"ok, go ahead", "I\'ll wait"; in Portuguese "valeu", "perfeito", "ok, pode seguir", "aguardo"',
  );
  expect(reactTool?.description).toContain("reply instead of reacting");
  const [askUser] = await createAskUserToolSource().tools({} as never);
  expect(askUser?.description).toContain("The card shows the question, its choices and your `why`: never write any");
  expect(askUser?.description).toContain("Never to approve an action whose own card asks: call it.");
});

test("with other agents in the channel: ask them with ask_agent, never restate, correct in private", async () => {
  f = await setup();
  const qa = await qaAgent();
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: qa.id });
  const run = await channelRun();
  const context = await buildRunContext(f.db, run, f.agent, { maxMessages: 10, toolsAvailable: true });
  const text = systemText(context.system);
  expect(text).toContain("ask it yourself with your tools when you need its answer (never by @mention)");
  expect(text).toContain(MENTION_RULE);
  expect(text).toContain("Never restate or confirm another agent's answer: add only what is new");
  expect(text).toContain("tell an agent whose answer is wrong privately, not here");
  expect(text).not.toContain("never to thank or confirm");
});

test("a consulted agent answers the agent that asked, never the people too; a woken one never restates", async () => {
  f = await setup();
  const qa = await qaAgent();
  const asking = await channelRun();
  const dm = await openAgentDm(f.db, f.org.id, f.agent.id, qa.id);
  const question = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: dm.id,
    author: { type: "agent", agentId: f.agent.id, runId: asking.id, hop: 1 },
    body: "Quantos pedidos entraram hoje?",
  });
  const [consulted] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: qa.id,
      channelId: dm.id,
      threadRootId: question.id,
      triggerMessageId: question.id,
      trigger: "dm",
      hop: 2,
    })
    .returning();
  if (!consulted) throw new Error("no run");
  const text = systemText((await buildRunContext(f.db, consulted, qa, { maxMessages: 10 })).system);
  expect(text).toContain("never ask another agent to pass something on to a person");
  expect(text).not.toContain("Never also answer the people yourself");
  expect(WHY_AN_AGENT_CALLED).toContain("never answer it again, restate its answer, confirm it or nitpick it here");
  expect(WHY_AN_AGENT_CALLED).toContain("tell that agent privately with tell_agent and pass");
});
