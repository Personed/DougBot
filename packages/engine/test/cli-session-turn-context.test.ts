import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  CONTEXT_UPDATE_HEAD,
  contextSections,
  createJobHandlers,
  drainOutbox,
  planTurnContext,
  resendContext,
  sectionHashes,
} from "../src";
import { cliAgent, post, scriptedCli, statusOf } from "./cli-session-fixtures";
import { type Fixture, setup } from "./fixtures";

/** A stable system prompt, and what changed in the turn (docs/adr/doug-0068-agent-as-cli-session.md §3). */

let f: Fixture;
afterEach(() => f?.close());

const SYSTEM = "You are Dev.\n\n# Instructions\nBe brief.\n\n# Team\n- @ana\n\n# Rules\nNo secrets.";

test("sections are cut at their headings, the preamble too", () => {
  const sections = contextSections(SYSTEM);
  expect([...sections.keys()]).toEqual(["", "Instructions", "Team", "Rules"]);
  expect(sections.get("Team")).toBe("# Team\n- @ana");
});

test("a new session sends today's text whole; a resumed one keeps its text and gets only what changed", () => {
  const fresh = planTurnContext(null, SYSTEM, true);
  expect(fresh).toMatchObject({ system: SYSTEM, update: "" });

  const edited = SYSTEM.replace("Be brief.", "Be thorough.").replace("\n\n# Rules\nNo secrets.", "");
  const next = planTurnContext(fresh.delivered, edited, true);
  expect(next.system).toBe(SYSTEM);
  expect(next.update.startsWith(CONTEXT_UPDATE_HEAD)).toBe(true);
  expect(next.update).toContain("# Instructions\nBe thorough.");
  expect(next.update).not.toContain("# Team");
  expect(next.update).toContain('# No longer applies\n- "Rules"');

  // Told: the same text next turn says nothing.
  expect(planTurnContext(next.delivered, edited, true).update).toBe("");
  // Not resumed (the CLI starts over): today's text whole, nothing to update.
  expect(planTurnContext(next.delivered, edited, false)).toMatchObject({ system: edited, update: "" });
  // A failed turn: said again.
  expect(resendContext(next.delivered).sections).toEqual(sectionHashes(SYSTEM));
});

test("on: an edit to the instructions keeps the session and its system text; the turn says what changed", async () => {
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
  const question = await post(f, "@dev oi");
  await drainOutbox(f.db, handlers);
  await post(f, "@dev de novo", question.id);
  await drainOutbox(f.db, handlers);
  expect(seen[1]?.session?.resume).toBe(true);
  expect(seen[1]?.thisTurn ?? "").not.toContain("# Context update");

  await f.db
    .update(schema.agents)
    .set({ instructions: "Responda sempre com um haicai sobre o pedido." })
    .where(eq(schema.agents.id, f.agent.id));
  await post(f, "@dev e agora?", question.id);
  await drainOutbox(f.db, handlers);
  expect(seen[2]?.session).toMatchObject({ id: seen[1]?.session?.id, resume: true });
  expect(seen[2]?.system).toBe(seen[1]?.system ?? "");
  expect(seen[2]?.system).not.toContain("haicai");
  expect(seen[2]?.thisTurn).toContain(CONTEXT_UPDATE_HEAD);
  expect(seen[2]?.thisTurn).toContain("Responda sempre com um haicai sobre o pedido.");

  await post(f, "@dev mais uma", question.id);
  await drainOutbox(f.db, handlers);
  expect(seen[3]?.thisTurn ?? "").not.toContain(CONTEXT_UPDATE_HEAD);
  const [binding] = (await f.db.select().from(schema.agentCliSessions)).filter((b) => b.conversation === question.id);
  expect(binding?.turns).toBeGreaterThanOrEqual(2);
});
