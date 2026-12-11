import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

/** One-off tasks through the app's API (docs/adr/doug-0153-one-off-scheduled-tasks.md). */

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({
    reply: () => ({ chunks: ["Feito."] }),
    schedules: { "dia 15 de janeiro de 2030 às 17h": { at: "2030-01-15T17:00" } },
  });
});
afterEach(() => t.close());

async function owner() {
  const person = browser(t);
  await signUp(person, "owner@example.com");
  const { orgId, channelId, agentId } = await seedOrg(person);
  const api = (path: string, init?: Parameters<typeof person>[1]) =>
    person(`/api/app/organizations/${orgId}${path}`, init);
  return { api, orgId, channelId, agentId };
}

test("parse-schedule: a single moment is an answer only with allowOnce; a schedule that repeats is read as before", async () => {
  const { api } = await owner();
  const phrase = "dia 15 de janeiro de 2030 às 17h";
  // The routine's box: a moment is no schedule.
  expect(await (await api("/routines/parse-schedule", { json: { phrase } })).json()).toMatchObject({ ok: false });
  // The one-off task's box: the moment itself, in the zone asked.
  expect(
    await (
      await api("/routines/parse-schedule", { json: { phrase, timezone: "America/Sao_Paulo", allowOnce: true } })
    ).json(),
  ).toMatchObject({ ok: true, once: true, at: "2030-01-15T20:00:00.000Z", timezone: "America/Sao_Paulo" });
  // A schedule that repeats is still a schedule there (the form says to pick a routine).
  const repeats = await (
    await api("/routines/parse-schedule", { json: { phrase: "dias úteis às 9h", allowOnce: true } })
  ).json();
  expect(repeats).toMatchObject({ ok: true, cron: "0 9 * * 1-5" });
  expect(repeats).not.toHaveProperty("once");
});

test("a one-off task paused and turned back on keeps its moment; past it, turning it on says so", async () => {
  const { api, agentId, channelId } = await owner();
  const at = new Date(Date.now() + 2 * 3600_000);
  at.setUTCSeconds(0, 0);
  const created = await api("/routines", {
    json: {
      agentId,
      prompt: "Mande o relatório no canal.",
      target: { type: "channel", channelId },
      trigger: { type: "once", at: at.toISOString(), timezone: "UTC" },
    },
  });
  expect(created.status).toBe(201);
  const routine = (await created.json()) as { id: string; nextRunAt: string };
  expect(routine.nextRunAt).toBe(at.toISOString());

  const paused = await api(`/routines/${routine.id}`, { method: "PATCH", json: { active: false } });
  expect(await paused.json()).toMatchObject({ active: false, nextRunAt: null });
  const resumed = await api(`/routines/${routine.id}`, { method: "PATCH", json: { active: true } });
  expect(await resumed.json()).toMatchObject({ active: true, nextRunAt: at.toISOString() });

  await api(`/routines/${routine.id}`, { method: "PATCH", json: { active: false } });
  await t.db
    .update(schema.routines)
    .set({ onceAt: new Date(Date.now() - 3600_000) })
    .where(eq(schema.routines.id, routine.id));
  const late = await api(`/routines/${routine.id}`, { method: "PATCH", json: { active: true } });
  expect(late.status).toBe(400);
  expect(await late.json()).toMatchObject({ error: { code: "routine.once_in_past" } });
});
