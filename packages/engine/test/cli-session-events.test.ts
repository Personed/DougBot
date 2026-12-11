import { afterEach, expect, test } from "bun:test";
import { schema } from "@talos/db";
import { createJobHandlers, drainOutbox, projectRun, workEventsOf } from "../src";
import { cliAgent, post, scriptedCli, statusOf } from "./cli-session-fixtures";
import { type Fixture, setup } from "./fixtures";

/** Events and projections (docs/adr/doug-0068-agent-as-cli-session.md §9). */

let f: Fixture;
afterEach(() => f?.close());

test("the fold: turns, tools, usage, the last turn's state and text", () => {
  const p = projectRun([
    { seq: 1, type: "turn_started", payload: {} },
    { seq: 2, type: "tool_called", payload: { id: "t1", name: "Bash", isError: false } },
    { seq: 3, type: "usage", payload: { input: 10, output: 2 } },
    { seq: 4, type: "turn_failed", payload: { code: "plan_limit" } },
    { seq: 5, type: "turn_started", payload: {} },
    { seq: 6, type: "steer_read", payload: { uuids: ["u1"] } },
    { seq: 7, type: "turn_done", payload: { text: "Feito." } },
  ]);
  expect(p).toEqual({
    turns: 2,
    state: "done",
    tools: [{ id: "t1", name: "Bash", isError: false }],
    text: "Feito.",
    steered: ["u1"],
    inputTokens: 10,
    outputTokens: 2,
    lastError: "plan_limit",
  });
});

test("on: a CLI session's turns are logged in order, and their projection agrees with the run", async () => {
  f = await setup();
  await cliAgent(f);
  const { brain } = scriptedCli(() => [
    { type: "tool_call", id: "t1", name: "Bash", input: { command: "ls" }, executed: { content: "a.txt" } },
    { type: "usage", input: 40, output: 5, source: "plan", model: "claude-sonnet-5-5" },
    { type: "done", text: "Achei o a.txt." },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev o que tem na pasta?");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  const events = await workEventsOf(f.db, f.org.id, run.id);
  expect(events.map((e) => [e.seq, e.type])).toEqual([
    [1, "turn_started"],
    [2, "tool_called"],
    [3, "usage"],
    [4, "turn_done"],
  ]);
  expect(run.status).toBe("done");
  const projected = projectRun(events);
  expect(projected).toMatchObject({ turns: 1, state: "done", text: "Achei o a.txt.", inputTokens: 40 });
  expect(projected.tools.map((t) => t.name)).toEqual(["Bash"]);
  expect((await f.db.select().from(schema.agentWorkEvents))[0]?.orgId).toBe(f.org.id);
});
