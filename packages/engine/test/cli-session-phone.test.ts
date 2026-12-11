import { afterEach, expect, test } from "bun:test";
import { schema } from "@talos/db";
import { type BrainEvent, createJobHandlers, drainOutbox } from "../src";
import { cliAgent, post, scriptedCli, statusOf } from "./cli-session-fixtures";
import { type Fixture, setup } from "./fixtures";

/**
 * What the apps read from a CLI session's run, the phone included (docs/adr/doug-0068-agent-as-cli-session.md,
 * addendum 2026-11-26): the same live events as any computer run, the same reply, and steps named by the tools it
 * called, never `tool_call`, `tool_search` or `await_event`.
 */

let f: Fixture;
afterEach(() => f?.close());

const SCRIPT: BrainEvent[] = [
  { type: "tool_call", id: "s1", name: "tool_search", input: { query: "tarefa" }, executed: { content: "[]" } },
  {
    type: "tool_call",
    id: "c1",
    name: "tool_call",
    input: { name: "create_issue", arguments: { title: "Relatório" } },
    executed: { content: "Tarefa #1 criada." },
  },
  { type: "tool_call", id: "w1", name: "await_event", input: {}, executed: { content: "{}" } },
  { type: "text_delta", text: "Criei a tarefa " },
  { type: "text_delta", text: "do relatório." },
  { type: "done", text: "Criei a tarefa do relatório." },
];

async function runOnce(cliSession: boolean) {
  f = await setup();
  await cliAgent(f, { cliSession });
  const events = f.listen(f.general.id);
  const { brain } = scriptedCli(() => SCRIPT);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev cria a tarefa do relatório");
  await drainOutbox(f.db, handlers);
  const reply = events.find(
    (e) =>
      e.type === "message.created" &&
      (e as { message?: { author: { type: string } } }).message?.author.type === "agent",
  ) as { message: { body: string } } | undefined;
  // The live step chips the apps draw (`agent.step`), and the saved steps.
  const named = [
    ...events.flatMap((e) => (e.type === "agent.step" && typeof e.tool === "string" ? [e.tool] : [])),
    ...(await f.db.select().from(schema.agentRunSteps)).flatMap((s) =>
      typeof (s.data as { name?: unknown }).name === "string" ? [(s.data as { name: string }).name] : [],
    ),
  ];
  const types = [...new Set(events.map((e) => e.type))].sort();
  await f.close();
  f = undefined as unknown as Fixture;
  return { reply: reply?.message.body, named, types, raw: JSON.stringify(events) };
}

test("on: the same live events and reply as off; the steps name the inner tools", async () => {
  const off = await runOnce(false);
  const on = await runOnce(true);
  expect(on.types).toEqual(off.types);
  expect(on.reply).toBe("Criei a tarefa do relatório.");
  expect(on.reply).toBe(off.reply);
  expect(on.named).toContain("create_issue");
  for (const hidden of ["tool_call", "tool_search", "await_event"]) {
    expect(on.named).not.toContain(hidden);
    expect(on.raw).not.toContain(`"name":"${hidden}"`);
  }
});
