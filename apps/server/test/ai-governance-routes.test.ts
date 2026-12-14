import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

/** Inventário, Revisões and Incidentes over the API (docs/adr/doug-0152-auditable-ai-governance.md, part 2). */

setDefaultTimeout(60_000);
let t: TestServer;
afterEach(() => t.close());

test("inventory, assessments, reviews and incidents: read by the governance hub, written by who may", async () => {
  t = await createTestServer();
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const bia = await joinByInvitation(t, owner, orgId, "bia@example.com");
  const org = `/api/app/organizations/${orgId}`;
  const gov = `${org}/ai-governance`;
  const ada = (await (await owner(`${org}/agents`, { json: { name: "Ada", handle: "ada" } })).json()) as { id: string };

  // "Nunca perguntar" needs a reason.
  const bare = await owner(`${org}/agents/${ada.id}`, { method: "PATCH", json: { approvalsLevel: "never" } });
  expect(bare.status).toBe(400);
  expect(((await bare.json()) as { error: { code: string } }).error.code).toBe("aiGov.neverAskReasonRequired");

  const inventory = (await (await owner(`${gov}/inventory`)).json()) as {
    systems: { agentId: string; riskTier: string }[];
  };
  expect(inventory.systems.find((s) => s.agentId === ada.id)?.riskTier).toBe("unassessed");
  expect((await bia(`${gov}/inventory`)).status).toBe(403);

  const card = (await (await owner(`${gov}/agents/${ada.id}`)).json()) as { history: { action: string }[] };
  expect(card.history.some((h) => h.action === "agent.created")).toBe(true);

  const questionnaire = (await (await owner(`${gov}/questionnaire`)).json()) as { questions: { id: string }[] };
  const answers = Object.fromEntries(questionnaire.questions.map((q) => [q.id, q.id === "moves_money"]));
  const saved = await owner(`${gov}/agents/${ada.id}/assessments`, { json: { answers } });
  expect(saved.status).toBe(201);
  expect(((await saved.json()) as { riskTier: string }).riskTier).toBe("medium");

  const opened = await owner(`${gov}/access-reviews`, { json: {} });
  expect(opened.status).toBe(201);
  const review = (await opened.json()) as { id: string };
  expect((await owner(`${gov}/access-reviews`, { json: {} })).status).toBe(409);
  expect((await bia(`${gov}/access-reviews`, { json: {} })).status).toBe(403);
  const detail = (await (await owner(`${gov}/access-reviews/${review.id}`)).json()) as {
    items: { id: string; currentlyGranted: boolean }[];
  };
  expect(detail.items.length).toBeGreaterThan(0);
  expect(detail.items.every((i) => typeof i.currentlyGranted === "boolean")).toBe(true);

  const refreshed = await owner(`${gov}/access-reviews/${review.id}/refresh`, { json: {} });
  expect(refreshed.status).toBe(200);
  expect((await bia(`${gov}/access-reviews/${review.id}/refresh`, { json: {} })).status).toBe(403);

  const batchIds = detail.items.map((i) => i.id);
  const batched = await owner(`${gov}/access-reviews/${review.id}/decide-batch`, {
    json: { itemIds: batchIds, decision: "keep" },
  });
  expect(batched.status).toBe(200);
  expect(((await batched.json()) as { decided: number }).decided).toBe(batchIds.length);
  const closed = await owner(`${gov}/access-reviews/${review.id}/close`, { json: {} });
  expect(((await closed.json()) as { status: string }).status).toBe("done");

  // Open another review and cancel it, then verify a fresh one can be opened.
  const second = (await (await owner(`${gov}/access-reviews`, { json: {} })).json()) as { id: string };
  expect((await bia(`${gov}/access-reviews/${second.id}/cancel`, { json: {} })).status).toBe(403);
  const cancelled = await owner(`${gov}/access-reviews/${second.id}/cancel`, { json: {} });
  expect(cancelled.status).toBe(200);
  expect(((await cancelled.json()) as { status: string }).status).toBe("cancelled");
  const third = await owner(`${gov}/access-reviews`, { json: {} });
  expect(third.status).toBe(201);

  expect((await owner(`${gov}/access-review-cadence`, { method: "PUT", json: { everyMonths: 5 } })).status).toBe(400);
  const cadence = await owner(`${gov}/access-review-cadence`, { method: "PUT", json: { everyMonths: 6 } });
  expect(((await cadence.json()) as { everyMonths: number }).everyMonths).toBe(6);

  expect((await bia(`${gov}/incidents`, { json: { title: "x", severity: "low" } })).status).toBe(403);
  const filed = await owner(`${gov}/incidents`, {
    json: { title: "Wrong reply", severity: "low", cause: "Bad brief" },
  });
  expect(filed.status).toBe(201);
  const incident = (await filed.json()) as { id: string };
  const done = await owner(`${gov}/incidents/${incident.id}`, { method: "PATCH", json: { status: "closed" } });
  expect(((await done.json()) as { status: string; closedAt: string | null }).closedAt).not.toBeNull();

  // Seed an operational incident and confirm /ai-governance/incidents reconciles with /governance/data-foundation.
  const [channel] = await t.db.select().from(schema.channels).where(eq(schema.channels.orgId, orgId)).limit(1);
  if (!channel) throw new Error("expected a channel");
  await t.db.insert(schema.teamIncidents).values({
    orgId,
    targetAgentId: ada.id,
    channelId: channel.id,
    kind: "failed",
    errorCode: "run.timeout",
    detail: "Ada timed out",
    status: "reported",
  });
  const listed = (await (await owner(`${gov}/incidents`)).json()) as {
    incidents: { id: string }[];
    operationalIncidents: { agentId: string; agentName: string | null; status: string; summary: string }[];
    operationalSummary: { recentTotal: number; openCount: number; windowDays: number };
  };
  expect(listed.incidents).toHaveLength(1);
  expect(listed.operationalIncidents).toHaveLength(1);
  expect(listed.operationalIncidents[0]).toMatchObject({
    agentId: ada.id,
    agentName: "Ada",
    status: "reported",
    summary: "Ada timed out",
  });
  expect(listed.operationalSummary).toEqual({ recentTotal: 1, openCount: 1, windowDays: 30 });
  const foundation = (await (await owner(`${org}/governance/data-foundation`)).json()) as {
    items: { protocol: string; facts: Record<string, number | string> }[];
  };
  expect(foundation.items.find((i) => i.protocol === "observability")?.facts).toEqual({
    incidents: 1,
    open: 1,
    formalIncidents: 1,
    openFormal: 0,
  });

  const oversight = await owner(`${gov}/oversight?months=3`);
  expect(((await oversight.json()) as { months: string[] }).months).toHaveLength(3);
  expect((await owner(`${gov}/data-flows`)).status).toBe(200);
});
