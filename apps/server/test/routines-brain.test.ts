import { afterEach, beforeEach, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
let seenModels: string[] = [];

beforeEach(async () => {
  seenModels = [];
  t = await createTestServer({
    env: { ALLOW_SIGNUP: "true" },
    reply: (req) => {
      seenModels.push(req.model);
      return { chunks: ["Checado."] };
    },
  });
});

afterEach(() => t.close());

test("GET/PUT/DELETE /routines/{routineId}/brain sets, runs with, and clears a routine's own AI", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId, agentId } = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}${path}`, init);

  // Create routine with initial `brain` override:
  const createRes = await api("/routines", {
    json: {
      name: "Monitor leve",
      agentId,
      prompt: "Verifique novidades curtas.",
      target: { type: "channel", channelId },
      trigger: { type: "schedule", phrase: "dias úteis às 9h" },
      brain: { model: "claude-haiku-5-5" },
    },
  });
  expect(createRes.status).toBe(201);
  const routine = (await createRes.json()) as {
    id: string;
    brain: { kind: string; own?: boolean; model?: string | null };
  };
  expect(routine.brain).toMatchObject({ kind: "model", own: true, model: "claude-haiku-5-5" });

  // GET /routines/{id}/brain reflects `own: true` and `apiModel`:
  const getRes = await api(`/routines/${routine.id}/brain`);
  expect(getRes.status).toBe(200);
  expect(await getRes.json()).toMatchObject({
    own: true,
    brain: "model",
    apiModel: "claude-haiku-5-5",
    fullAccess: true,
  });

  // PUT /routines/{id}/brain updates effort:
  const putRes = await api(`/routines/${routine.id}/brain`, {
    method: "PUT",
    json: {
      model: "claude-haiku-5-5",
      brain: { brain: "model", effort: "low" },
    },
  });
  expect(putRes.status).toBe(200);
  expect(await putRes.json()).toMatchObject({
    own: true,
    brain: "model",
    apiModel: "claude-haiku-5-5",
    effort: "low",
  });

  // Run now and verify `routine_runs.brain` + `usage_records.model`:
  const runRes = await api(`/routines/${routine.id}/run`, { json: {} });
  expect(runRes.status).toBe(200);
  await t.drain();
  expect(seenModels).toContain("claude-haiku-5-5");

  const [rr] = await t.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.routineId, routine.id));
  expect(rr?.brain).toBe("model");
  const usage = await t.db
    .select()
    .from(schema.usageRecords)
    .where(and(eq(schema.usageRecords.orgId, orgId), eq(schema.usageRecords.runId, rr?.agentRunId ?? "")));
  expect(usage.length).toBeGreaterThan(0);
  expect(usage.every((u) => u.model === "claude-haiku-5-5")).toBe(true);

  // DELETE /routines/{id}/brain restores the agent's own AI:
  const delRes = await api(`/routines/${routine.id}/brain`, { method: "DELETE" });
  expect(delRes.status).toBe(200);
  expect(await delRes.json()).toMatchObject({ own: false });

  const listRes = await api("/routines");
  const listed = ((await listRes.json()) as { routines: { id: string; brain: { own?: boolean } }[] }).routines.find(
    (r) => r.id === routine.id,
  );
  expect(listed?.brain.own).toBe(false);
});
