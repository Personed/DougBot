import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  CLI_REVIEW_JOB,
  cliSkillsFor,
  createJobHandlers,
  drainOutbox,
  REVIEW_EVERY_TURNS,
  REVIEW_IDLE_TURNS,
  reviewCliSession,
  reviewDue,
  unloadIdleSessions,
} from "../src";
import { cliAgent, post, scriptedCli, statusOf } from "./cli-session-fixtures";
import { type Fixture, setup } from "./fixtures";

/** Learning in the background, skills as the CLI's own (docs/adr/doug-0068-agent-as-cli-session.md §6). */

let f: Fixture;
afterEach(() => f?.close());

test("due after its turn count, or idle with a few turns unreviewed", () => {
  const b = { id: "b", orgId: "o", turns: REVIEW_EVERY_TURNS, reviewedTurns: 0 };
  expect(reviewDue(b, false)).toBe(true);
  expect(reviewDue({ ...b, turns: REVIEW_EVERY_TURNS - 1 }, false)).toBe(false);
  expect(reviewDue({ ...b, turns: REVIEW_IDLE_TURNS }, true)).toBe(true);
  expect(reviewDue({ ...b, turns: REVIEW_IDLE_TURNS - 1 }, true)).toBe(false);
});

test("an idle session is reviewed: its finished runs' learning is queued once, its turns marked; skills go to the CLI", async () => {
  f = await setup();
  await cliAgent(f);
  const { brain, seen } = scriptedCli(() => [
    { type: "usage", input: 40, output: 5, source: "plan", model: "claude-sonnet-5-5" },
    { type: "done", text: "ok" },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const skill = await f.db
    .insert(schema.skills)
    .values({
      orgId: f.org.id,
      slug: "relatorio",
      name: "Relatório",
      description: "Monta o relatório.",
      body: "1. Leia o Drive.",
      source: "custom",
      useCount: 3,
    } as never)
    .returning();
  await f.db
    .insert(schema.agentSkills)
    .values({ orgId: f.org.id, agentId: f.agent.id, skillId: skill[0]?.id as string });
  expect(await cliSkillsFor(f.db, f.org.id, f.agent.id)).toEqual([
    { slug: "relatorio", description: "Monta o relatório.", body: "1. Leia o Drive." },
  ]);

  const question = await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  for (const text of ["@dev dois", "@dev três"]) {
    await post(f, text, question.id);
    await drainOutbox(f.db, handlers);
  }
  expect(seen[0]?.skills).toEqual([{ slug: "relatorio", description: "Monta o relatório.", body: "1. Leia o Drive." }]);
  const inThread = async () =>
    (await f.db.select().from(schema.agentCliSessions)).find((b) => b.conversation === question.id);
  expect((await inThread())?.turns).toBe(2);
  await f.db.update(schema.agentCliSessions).set({ turns: REVIEW_IDLE_TURNS, lastTurnAt: new Date(0) });
  await unloadIdleSessions(f.db);
  const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, CLI_REVIEW_JOB));
  expect(jobs.length).toBeGreaterThanOrEqual(1);

  const binding = await inThread();
  const out = await reviewCliSession(f.db, { orgId: f.org.id, bindingId: binding?.id as string });
  expect(out.queued).toBeGreaterThanOrEqual(1);
  expect((await inThread())?.reviewedTurns).toBe(REVIEW_IDLE_TURNS);
  // Once: the same runs aren't queued again.
  expect((await reviewCliSession(f.db, { orgId: f.org.id, bindingId: binding?.id as string })).queued).toBe(0);
});
