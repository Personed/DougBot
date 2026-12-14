import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema, sql } from "@talos/db";
import {
  answerRowOf,
  createAgent,
  createFakeJudge,
  insertMessage,
  JevOffError,
  type Judge,
  jevReport,
  jevTable,
  judgmentErrorOf,
  labelRoutingOutcomes,
  OUTCOME_WINDOW_MS,
  purgeJudgments,
  withJudgeFallback,
  withJudgmentLog,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

const later = () => new Date(Date.now() + OUTCOME_WINDOW_MS + 60_000);
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function say(body: string, mentions: string[] = []) {
  const m = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body,
  });
  if (mentions.length > 0)
    await f.db.execute(
      sql`UPDATE "messages" SET "mentioned_agent_ids" = ${`{${mentions.join(",")}}`}::uuid[] WHERE "id" = ${m.id}`,
    );
  return m;
}

async function decide(messageId: string, picked: string[]) {
  const [row] = await f.db
    .insert(schema.routingDecisions)
    .values({
      orgId: f.org.id,
      channelId: f.general.id,
      messageId,
      strategy: "jev",
      candidates: [],
      selectedAgentIds: picked,
    })
    .returning();
  return row!;
}

async function run(messageId: string, agentId: string, status: "done" | "running", spoke: boolean) {
  const [r] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId,
      channelId: f.general.id,
      threadRootId: messageId,
      triggerMessageId: messageId,
      trigger: "router",
      hop: 1,
      status,
    })
    .returning();
  if (spoke)
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId, runId: r!.id, hop: 1 },
      body: "pronto",
    });
  return r!;
}

const outcomeOf = async (id: string) =>
  (await f.db.select().from(schema.routingDecisions).where(eq(schema.routingDecisions.id, id)))[0]?.outcome;

describe("routing outcomes", () => {
  test("each outcome from what happened next", async () => {
    f = await setup();
    const other = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Ops", handle: "ops" },
      { model: "claude-sonnet-5-5" },
    );

    // Picked, answered, nobody turned elsewhere.
    const a = await say("quanto vendemos hoje?");
    const kept = await decide(a.id, [f.agent.id]);
    await run(a.id, f.agent.id, "done", true);

    // Picked, but the person called another agent right after.
    const b = await say("e o deploy?");
    const redirected = await decide(b.id, [f.agent.id]);
    await run(b.id, f.agent.id, "done", true);
    await say("@ops vê isso", [other.id]);

    // Picked, and the agent passed without a word.
    const c = await say("alguém viu o relatório?");
    const declined = await decide(c.id, [f.agent.id]);
    await run(c.id, f.agent.id, "done", false);

    // Nobody picked, and the person called an agent next.
    const d = await say("preciso de ajuda com a planilha");
    const missed = await decide(d.id, []);
    await say("@dev me ajuda", [f.agent.id]);

    // Nobody picked, the person moved on.
    const e = await say("bom dia pessoal");
    const quiet = await decide(e.id, []);

    // Picked, its run still going: waits.
    const g = await say("refaz o deploy");
    const going = await decide(g.id, [f.agent.id]);
    await run(g.id, f.agent.id, "running", false);

    // Too recent: nothing labeled yet.
    expect(await labelRoutingOutcomes(f.db)).toBe(0);

    const labeled = await labelRoutingOutcomes(f.db, later());
    // Only the person's very next message speaks of a pick: `kept`'s is `redirected`'s question, which calls nobody.
    expect(await outcomeOf(kept.id)).toBe("kept");
    expect(await outcomeOf(redirected.id)).toBe("redirected");
    expect(await outcomeOf(declined.id)).toBe("declined");
    expect(await outcomeOf(missed.id)).toBe("missed");
    expect(await outcomeOf(going.id)).toBeNull();
    expect(labeled).toBe(5);
    expect(await outcomeOf(quiet.id)).toBe("quiet");

    const report = await jevReport(f.db, { since: new Date(Date.now() - 3600_000), until: later() });
    const jev = report.routing.find((s) => s.strategy === "jev")!;
    expect(jev.total).toBe(6);
    expect(jev.labeled).toBe(5);
    expect(jev.outcomes).toEqual({ kept: 1, redirected: 1, declined: 1, missed: 1, quiet: 1 });
    expect(jev.wrongRate).toBe(3 / 5);
  });

  test("an agent's message is labeled other, never right or wrong", async () => {
    f = await setup();
    const m = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
      body: "feito",
    });
    const d = await decide(m.id, []);
    await labelRoutingOutcomes(f.db, later());
    expect(await outcomeOf(d.id)).toBe("other");
  });
});

describe("judgment log", () => {
  test("keeps answers as numbers, failures as words, and the fallback apart", async () => {
    f = await setup();
    const failing: Judge = {
      name: "jev",
      async ask() {
        throw new JevOffError();
      },
    };
    const fallback = createFakeJudge((_kind, id) =>
      id === "stop" ? { noul: 0.5 } : { choice: "a", probabilities: { a: 0.9 } },
    );
    const judge = withJudgeFallback(withJudgmentLog(failing, f.db), withJudgmentLog(fallback, f.db, "llm"));
    const answers = await judge.ask({
      orgId: f.org.id,
      kind: "stop_request",
      state: { latest_message: "para tudo" },
      questions: {
        stop: { type: "noul", instructions: "stop?", criteria: { true: "yes", false: "no" } },
        who: { type: "choice", instructions: "who?", criteria: { a: "A", b: "B" } },
      },
    });
    expect(answers.stop?.noul).toBe(0.5);
    await settle();

    const rows = await f.db.select().from(schema.jevJudgments);
    expect(rows).toHaveLength(2);
    const off = rows.find((r) => r.judge === "jev")!;
    const llm = rows.find((r) => r.judge === "llm")!;
    expect(off.error).toBe("off");
    expect(off.answers).toEqual({});
    expect(llm.error).toBeNull();
    expect(llm.answers).toEqual({ stop: { t: "noul", p: 0.5 }, who: { t: "choice", c: "a", p: 0.9 } });
    // Nothing anyone wrote is kept.
    expect(JSON.stringify(rows)).not.toContain("para tudo");

    const report = await jevReport(f.db, { since: new Date(Date.now() - 3600_000), until: later() });
    expect(report.judgments).toEqual([
      expect.objectContaining({ kind: "stop_request", total: 2, answered: { llm: 1 }, failed: { off: 1 }, unsure: 1 }),
    ]);
    expect(jevTable(report)).toContain("stop_request");

    expect(await purgeJudgments(f.db, new Date(Date.now() + 31 * 86_400_000))).toBe(2);
  });

  test("errors read as listed words", () => {
    expect(judgmentErrorOf(new JevOffError())).toBe("off");
    expect(judgmentErrorOf(new Error("platform_cap"))).toBe("capped");
    expect(judgmentErrorOf(new Error("judge: a calibrated judge is required (no Jev)"))).toBe("calibrated");
    expect(judgmentErrorOf(new Error("TypeSafe answered 429"))).toBe("limited");
    expect(judgmentErrorOf(new Error("TypeSafe answered 402"))).toBe("refused");
    expect(judgmentErrorOf(new Error("TypeSafe answered 503"))).toBe("down");
    expect(judgmentErrorOf(new Error("TypeSafe didn't answer"))).toBe("timeout");
    expect(judgmentErrorOf(new Error("judge: the model didn't answer with JSON"))).toBe("bad_answer");
    expect(judgmentErrorOf(new Error("something else"))).toBe("failed");
  });

  test("answer rows", () => {
    expect(answerRowOf("score", { score: 1.2345, probabilities: { "0": 0.1, "1": 0.7, "2": 0.2 } })).toEqual({
      t: "score",
      s: 1.235,
      p: 0.7,
    });
    expect(answerRowOf("box", { box: { top: 0, left: 0, bottom: 1, right: 1 }, confidence: 0.8 })).toEqual({
      t: "box",
      p: 0.8,
    });
    expect(answerRowOf("noul", undefined)).toEqual({ t: "noul" });
  });
});
