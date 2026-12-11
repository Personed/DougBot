import { afterEach, expect, test } from "bun:test";
import { schema } from "@talos/db";
import { type BrainEvent, createJobHandlers, drainOutbox } from "../src";
import { cliAgent, post, scriptedCli, statusOf } from "./cli-session-fixtures";
import { type Fixture, setup } from "./fixtures";

/**
 * "Intelligent, pure, proactive" (docs/adr/doug-0068-agent-as-cli-session.md): a CLI session's own loop decides when
 * its turn is done; no judge nudges it on, the code's bounds stay.
 */

let f: Fixture;
afterEach(() => f?.close());

const run = (cliSession: boolean) => async () => {
  f = await setup({
    judge: (kind, _id, state) =>
      kind === "follow_through" ? (String(state.reply).includes("vou ") ? "continue" : "done") : undefined,
  });
  await cliAgent(f, { cliSession });
  const ran: BrainEvent = {
    type: "tool_call",
    id: "t1",
    name: "Bash",
    input: { command: "bun run lint" },
    executed: { content: "ok" },
  };
  const { brain, seen } = scriptedCli((n) => [
    ran,
    { type: "done", text: n === 0 ? "Rodei o lint; vou corrigir agora." : "Corrigido." },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev arruma o lint");
  await drainOutbox(f.db, handlers);
  const judged = (f.context.judge as unknown as { calls: { kind: string }[] }).calls.filter(
    (c) => c.kind === "follow_through",
  );
  const nudged = (await f.db.select().from(schema.agentRunSteps)).filter((s) => typeof s.data.nudged === "string");
  return { turns: seen.length, judged: judged.length, nudged: nudged.length };
};

test("on: the CLI's reply ends the run, never judged nor nudged", async () => {
  expect(await run(true)()).toEqual({ turns: 1, judged: 0, nudged: 0 });
});

test("off: the follow-through judge nudges a promise on, as before", async () => {
  const off = await run(false)();
  expect(off.turns).toBe(2);
  expect(off.judged).toBeGreaterThan(0);
  expect(off.nudged).toBe(1);
});
