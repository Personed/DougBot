import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { bridgeToolsFor, createAgent, drainOutbox, invokeToolForRun, postPersonMessage, sendMessageCall } from "../src";
import { type Fixture, setup } from "./fixtures";

/** Delegation (docs/adr/doug-0068-agent-as-cli-session.md §8): send_message and await_event over consultations. */

let f: Fixture;
afterEach(() => f?.close());

test("send_message maps onto ask_agent or tell_agent", () => {
  expect(sendMessageCall({ to: "@nino", text: "As fotos?" })).toEqual({
    ok: true,
    name: "ask_agent",
    input: { agent: "@nino", question: "As fotos?" },
  });
  expect(sendMessageCall({ to: "@nino", text: "Faça as capas", expect_reply: false })).toEqual({
    ok: true,
    name: "tell_agent",
    input: { agent: "@nino", message: "Faça as capas" },
  });
  expect(sendMessageCall({ to: "", text: "x" }).ok).toBe(false);
});

test("on: send_message makes the other agent's turn as a consultation; await_event says what is pending and settled", async () => {
  f = await setup({ chatTools: true, askAgent: true });
  const nino = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Nino", handle: "nino", role: "Fotos", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
  await drainOutbox(f.db, f.handlers);
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
  if (!run) throw new Error("no run");
  await f.db.update(schema.agents).set({ cliSession: true }).where(eq(schema.agents.id, f.agent.id));
  const id = { orgId: f.org.id, agentId: f.agent.id, runId: run.id, machineId: "" };
  const deps = { db: f.db, pubsub: f.pubsub, tools: f.tools };

  const listed = (await bridgeToolsFor(deps, id)).map((t) => t.name);
  expect(listed).toEqual(expect.arrayContaining(["send_message", "await_event"]));

  const sent = await invokeToolForRun(deps, id, {
    id: "m1",
    name: "send_message",
    input: { to: "@nino", text: "Quais fotos da semana?" },
  });
  expect(sent.result.isError).toBeFalsy();
  const [consultation] = await f.db.select().from(schema.agentConsultations);
  expect(consultation).toMatchObject({
    askerRunId: run.id,
    targetAgentId: nino.id,
    question: "Quais fotos da semana?",
  });
  expect(await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, nino.id))).toHaveLength(1);

  const waiting = JSON.parse(
    (await invokeToolForRun(deps, id, { id: "w1", name: "await_event", input: {} })).result.content,
  );
  expect(waiting.pending).toEqual([expect.objectContaining({ to: "@nino", text: "Quais fotos da semana?" })]);

  await f.db
    .update(schema.agentConsultations)
    .set({ status: "answered" })
    .where(eq(schema.agentConsultations.id, consultation?.id as string));
  const after = JSON.parse(
    (await invokeToolForRun(deps, id, { id: "w2", name: "await_event", input: {} })).result.content,
  );
  expect(after).toMatchObject({ pending: [], settled: [expect.objectContaining({ status: "answered" })] });
});
