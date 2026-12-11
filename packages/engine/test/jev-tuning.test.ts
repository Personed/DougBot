import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema, sql } from "@talos/db";
import {
  BAND,
  createAgent,
  insertMessage,
  labelJudgmentTruths,
  MENTION_WAKE_THRESHOLD,
  nextBar,
  noteJudgmentEvidence,
  OUTCOME_WINDOW_MS,
  type OutboxJob,
  refreshTunedBars,
  resetTuningForTests,
  STEP,
  suggestBar,
  TOOL_GROUP_THRESHOLD,
  TUNABLE,
  tunedBar,
  tuneThresholds,
  tuningTable,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  resetTuningForTests();
  await f?.close();
});

const later = () => new Date(Date.now() + OUTCOME_WINDOW_MS + 60_000);
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

async function run(triggerMessageId: string, agentId: string, status: "done" | "running" = "done") {
  const [r] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId,
      channelId: f.general.id,
      threadRootId: triggerMessageId,
      triggerMessageId,
      trigger: "mention",
      hop: 1,
      status,
    })
    .returning();
  return r!;
}

const say = (body: string, author: { type: "person"; userId: string } | { type: "agent"; agentId: string }) =>
  insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: author.type === "agent" ? { ...author, runId: null, hop: 1, stretchId: null } : author,
    body,
  });

const mention = (messageId: string, agentIds: string[]) =>
  f.db.execute(
    sql`UPDATE "messages" SET "mentioned_agent_ids" = ${`{${agentIds.join(",")}}`}::uuid[] WHERE "id" = ${messageId}`,
  );

const truthOf = async (id: string) =>
  (await f.db.select().from(schema.jevJudgments).where(eq(schema.jevJudgments.id, id)))[0]?.truth;

describe("the bars", () => {
  test("each kind's code bar is the one its caller reads, and its costs give it back", () => {
    expect(TUNABLE.tool_groups!.codeBar).toBe(TOOL_GROUP_THRESHOLD);
    expect(TUNABLE.mention_needs_nothing!.codeBar).toBe(1 - MENTION_WAKE_THRESHOLD);
    for (const k of Object.values(TUNABLE))
      expect(k.costFalseYes / (k.costFalseYes + k.costFalseNo)).toBeCloseTo(k.codeBar, 6);
  });

  test("a judge whose probabilities are right keeps the code's bar; one that is off moves it", () => {
    const kind = TUNABLE.tool_groups!;
    // Calibrated: of the answers at p, a share p is true.
    const calibrated = Array.from({ length: 19 }, (_, i) => (i + 1) / 20).flatMap((p) =>
      Array.from({ length: 20 }, (_, j) => ({ p, truth: j < Math.round(p * 20) })),
    );
    expect(suggestBar(kind, calibrated).bar).toBeCloseTo(0.3, 6);
    // Overconfident yes: nothing under 0.55 is ever true.
    const off = [
      ...Array.from({ length: 80 }, (_, i) => ({ p: 0.05 + (i % 9) * 0.05, truth: false })),
      ...Array.from({ length: 80 }, (_, i) => ({ p: 0.55 + (i % 9) * 0.05, truth: true })),
    ];
    const s = suggestBar(kind, off);
    expect(s.bar).toBe(0.5);
    expect(s.errorAtSuggested).toBe(0);
    expect(s.errorAtCode).toBeGreaterThan(0);
    // Too few labels, or of one truth only: no suggestion.
    expect(suggestBar(kind, off.slice(0, 50)).bar).toBeNull();
    expect(
      suggestBar(
        kind,
        off.filter((x) => x.truth),
      ).bar,
    ).toBeNull();
  });

  test("a bar moves a step at a time and never past the band", () => {
    const kind = TUNABLE.tool_groups!;
    expect(nextBar(kind, 0.3, 0.9)).toBeCloseTo(0.3 + STEP, 6);
    expect(nextBar(kind, 0.3 + BAND, 0.9)).toBeCloseTo(0.3 + BAND, 6);
    expect(nextBar(kind, 0.3, 0.28)).toBeCloseTo(0.28, 6);
    expect(nextBar(kind, 0.3, 0)).toBeCloseTo(0.25, 6);
  });
});

describe("truths", () => {
  test("tool groups: a group is needed when the run used one of its tools", async () => {
    f = await setup();
    const m = await say("abre o issue #12", { type: "person", userId: f.owner.id });
    const r = await run(m.id, f.agent.id);
    const [j] = await f.db
      .insert(schema.jevJudgments)
      .values({
        orgId: f.org.id,
        kind: "tool_groups",
        judge: "jev",
        ms: 100,
        runId: r.id,
        answers: { g0: { t: "noul", p: 0.2, k: "github" }, g1: { t: "noul", p: 0.8, k: "drive" }, g2: { t: "noul" } },
      })
      .returning();
    noteJudgmentEvidence(f.db, r.id, "tool_groups", "github");
    noteJudgmentEvidence(f.db, r.id, "tool_groups", "github");
    await settle();
    expect(await labelJudgmentTruths(f.db)).toBe(0);
    expect(await labelJudgmentTruths(f.db, later())).toBe(1);
    expect(await truthOf(j!.id)).toEqual({ g0: true, g1: false });
  });

  test("tool groups: a run still going waits", async () => {
    f = await setup();
    const m = await say("e agora?", { type: "person", userId: f.owner.id });
    const r = await run(m.id, f.agent.id, "running");
    await f.db
      .insert(schema.jevJudgments)
      .values({ orgId: f.org.id, kind: "tool_groups", judge: "jev", ms: 1, runId: r.id, answers: {} });
    expect(await labelJudgmentTruths(f.db, later())).toBe(0);
  });

  test("mentions: woken and passed, woken and spoke, asleep and called again, asleep and left alone", async () => {
    f = await setup();
    const make = (handle: string) =>
      createAgent(f.db, f.owner.id, f.org.id, { name: handle, handle }, { model: "claude-sonnet-5-5" });
    const [passed, spoke, again, alone] = await Promise.all(["pa", "sp", "ag", "al"].map(make));
    const m = await say("valeu @pa @sp @ag @al", { type: "agent", agentId: f.agent.id });
    const r1 = await run(m.id, passed!.id);
    const r2 = await run(m.id, spoke!.id);
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: spoke!.id, runId: r2.id, hop: 2 },
      body: "feito",
    });
    void r1;
    const next = await say("@ag e aquele relatório?", { type: "person", userId: f.owner.id });
    await mention(next.id, [again!.id]);
    const [j] = await f.db
      .insert(schema.jevJudgments)
      .values({
        orgId: f.org.id,
        kind: "mention_needs_nothing",
        judge: "jev",
        ms: 100,
        subjectId: m.id,
        answers: {
          nothing_0: { t: "noul", p: 0.3, k: passed!.id },
          nothing_1: { t: "noul", p: 0.1, k: spoke!.id },
          nothing_2: { t: "noul", p: 0.9, k: again!.id },
          nothing_3: { t: "noul", p: 0.95, k: alone!.id },
        },
      })
      .returning();
    expect(await labelJudgmentTruths(f.db, later())).toBe(1);
    expect(await truthOf(j!.id)).toEqual({ nothing_0: true, nothing_1: false, nothing_2: false, nothing_3: true });
  });
});

describe("tuning", () => {
  test("labels move the bar a step, the callers read it, and the code's bar wins when it changes", async () => {
    f = await setup();
    const answers = [
      ...Array.from({ length: 80 }, (_, i) => ({ p: 0.05 + (i % 9) * 0.05, truth: false })),
      ...Array.from({ length: 80 }, (_, i) => ({ p: 0.55 + (i % 9) * 0.05, truth: true })),
    ];
    await f.db.insert(schema.jevJudgments).values(
      answers.map((a) => ({
        orgId: f.org.id,
        kind: "tool_groups",
        judge: "jev",
        ms: 1,
        answers: { g0: { t: "noul", p: a.p, k: "github" } },
        truth: { g0: a.truth },
      })),
    );
    expect(tunedBar("tool_groups", 0.3)).toBe(0.3);
    const tuned = await tuneThresholds(f.db);
    expect(tuned.find((t) => t.kind === "tool_groups")).toMatchObject({ from: 0.3, to: 0.35 });
    // A kind with too few labels keeps the code's bar.
    expect(tuned.find((t) => t.kind === "mention_needs_nothing")).toMatchObject({ from: 0.4, to: 0.4 });
    await refreshTunedBars(f.db);
    expect(tunedBar("tool_groups", 0.3)).toBe(0.35);
    expect(tunedBar("tool_groups", 0.25)).toBe(0.25);
    // Not again within the week.
    expect(await tuneThresholds(f.db)).toEqual([]);
    expect(await tuneThresholds(f.db, new Date(Date.now() + 8 * 86_400_000))).toHaveLength(2);
    await refreshTunedBars(f.db);
    expect(tunedBar("tool_groups", 0.3)).toBe(0.4);
    expect(await tuningTable(f.db)).toContain("tool_groups");
  });

  test("a mention's bar tuned after the handlers were built is the one the next wake reads", async () => {
    // The judge: 65% sure the message asks the agent it names, past the code's bar (60%), short of a tuned 70%.
    f = await setup({ judge: (kind) => (kind === "mention_needs_nothing" ? 0.35 : undefined) });
    const nova = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Nova", handle: "nova", role: "Dev", credentialId: f.credential.id },
      { model: "claude-sonnet-5-5" },
    );
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: nova.id });
    const wakes = async (body: string) => {
      const m = await say(body, { type: "agent", agentId: nova.id });
      await f.handlers["message.posted"]?.({ orgId: f.org.id, payload: { messageId: m.id } } as unknown as OutboxJob, {
        finalAttempt: false,
      });
      const runs = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, m.id));
      return runs.some((r) => r.agentId === f.agent.id);
    };
    // The workers' tick loads the tuned bar after boot, when the handlers already exist.
    await f.db.insert(schema.jevThresholds).values({
      kind: "mention_needs_nothing",
      bar: 0.3,
      codeBar: 1 - MENTION_WAKE_THRESHOLD,
      suggested: 0.3,
      labeled: 200,
    });
    await refreshTunedBars(f.db);
    expect(await wakes("@dev confere isso")).toBe(false);
    resetTuningForTests();
    expect(await wakes("@dev confere aquilo")).toBe(true);
  });
});
