import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

/** "Tentar novamente" and "Tentar em outro modelo" on a failed turn, over HTTP. */

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  await current?.close();
});

test("a failed run is retried once, by its people, through the gateway's checks; anything else is refused", async () => {
  t = await createTestServer({ reply: () => ({ chunks: ["ok"] }) });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const org = `/api/app/organizations/${orgId}`;
  const res = await owner(`${org}/channels/${channelId}/messages`, { json: { body: "@dev revisa o PR" } });
  expect(res.status).toBe(201);
  const asked = (await res.json()) as { id: string };
  await t.drain();
  const [run] = await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, asked.id));
  if (!run) throw new Error("no run");

  // Done, not failed: nothing to retry.
  const done = await owner(`${org}/runs/${run.id}/retry`, { json: {} });
  expect(done.status).toBe(409);
  expect(((await done.json()) as { error: { code: string } }).error.code).toBe("run.not_retryable");
  expect((await owner(`${org}/runs/${crypto.randomUUID()}/retry`, { json: {} })).status).toBe(404);

  await t.db.update(schema.agentRuns).set({ status: "failed" }).where(eq(schema.agentRuns.id, run.id));
  const badModel = await owner(`${org}/runs/${run.id}/retry`, { json: { model: "no-such-model-9" } });
  expect(badModel.status).toBe(400);
  expect(((await badModel.json()) as { error: { code: string } }).error.code).toBe("run.retry_model_unknown");
  expect((await owner(`${org}/runs/${run.id}/retry`, { json: { accountId: "nope" } })).status).toBe(400);

  const retried = await owner(`${org}/runs/${run.id}/retry`, { json: {} });
  expect(retried.status).toBe(200);
  const { runId } = (await retried.json()) as { runId: string };
  expect(runId).not.toBe(run.id);
  const again = await owner(`${org}/runs/${run.id}/retry`, { json: {} });
  expect(again.status).toBe(409);
  await t.drain();
  const [after] = await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, runId));
  expect(after?.status).toBe("done");
});
