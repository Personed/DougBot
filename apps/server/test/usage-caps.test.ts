import { afterEach, beforeEach, expect, test } from "bun:test";
import { schema } from "@talos/db";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({
    env: { ALLOW_SIGNUP: "true" },
    reply: () => ({ chunks: ["ok"], usage: { inputTokens: 600, outputTokens: 500 } }),
  });
});
afterEach(() => t.close());

async function setupWorkspace() {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const seeded = await seedOrg(owner);

  const member = browser(t);
  await signUp(member, "ana@example.com");
  const { url } = (await (
    await owner(`/api/app/organizations/${seeded.orgId}/invitations`, {
      json: { email: "ana@example.com", role: "member" },
    })
  ).json()) as { url: string };
  await member(`/api/app/invitations/${url.split("/invite/")[1]}/accept`, { json: {} });

  const api = (b: typeof owner) => (path: string, init?: Parameters<typeof owner>[1]) =>
    b(`/api/app/organizations/${seeded.orgId}${path}`, init);

  return { ...seeded, owner: api(owner), member: api(member), rawRequest: t.app.request };
}

test("usage caps REST API: permissions, validation, money hiding, and per-agent caps", async () => {
  const w = await setupWorkspace();

  const initial = await w.owner("/usage/caps");
  expect(initial.status).toBe(200);
  expect(await initial.json()).toMatchObject({
    stops: "unattended",
    money: true,
    canEdit: true,
    workspace: {},
    agents: {},
  });

  // Member cannot modify caps
  const forbidden = await w.member("/usage/caps", {
    method: "PUT",
    json: { workspace: { dailyTokens: 1000 } },
  });
  expect(forbidden.status).toBe(403);

  // Validation rejects negative / fractional token values
  const invalid = await w.owner("/usage/caps", {
    method: "PUT",
    json: { workspace: { dailyTokens: 100.5 } },
  });
  expect(invalid.status).toBe(400);

  // Owner configures both workspace and agent caps with custom alert thresholds
  const invalidAlerts = await w.owner("/usage/caps", {
    method: "PUT",
    json: { alertPercents: [100] },
  });
  expect(invalidAlerts.status).toBe(400);

  const saved = await w.owner("/usage/caps", {
    method: "PUT",
    json: {
      stops: "everything",
      workspace: { dailyUsd: 15, monthlyTokens: 50_000 },
      alertPercents: [90, 50, 75],
    },
  });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({
    stops: "everything",
    alertPercents: [50, 75, 90],
    workspace: { dailyUsd: 15, monthlyTokens: 50_000 },
  });

  const savedAgent = await w.owner(`/agents/${w.agentId}/usage/caps`, {
    method: "PUT",
    json: { dailyTokens: 2000, monthlyUsd: 30 },
  });
  expect(savedAgent.status).toBe(200);
  expect(await savedAgent.json()).toMatchObject({
    agentId: w.agentId,
    alertPercents: [50, 75, 90],
    limits: { dailyTokens: 2000, monthlyUsd: 30 },
  });

  // Member sees only token caps/totals and never sees USD fields
  const memberView = (await (await w.member("/usage/caps")).json()) as {
    money: boolean;
    canEdit: boolean;
    workspace: Record<string, unknown>;
    totals: { today: Record<string, unknown> };
  };
  expect(memberView).toMatchObject({
    money: false,
    canEdit: false,
    workspace: { monthlyTokens: 50_000 },
  });
  expect(memberView.workspace.dailyUsd).toBeUndefined();
  expect(memberView.totals.today.usd).toBeUndefined();

  const memberAgentView = await (await w.member(`/agents/${w.agentId}/usage/caps`)).json();
  expect(memberAgentView).toMatchObject({
    money: false,
    canEdit: false,
    limits: { dailyTokens: 2000 },
  });
});

test("POST /api/hooks/:token returns 429 with Retry-After and records usage_cap when cap is reached", async () => {
  const w = await setupWorkspace();

  const created = await w.owner("/routines", {
    json: {
      agentId: w.agentId,
      prompt: "Process event.",
      target: { type: "channel", channelId: w.channelId },
      trigger: { type: "webhook" },
    },
  });
  expect(created.status).toBe(201);
  const routine = (await created.json()) as { id: string; trigger: { url: string } };

  // Record 1,000 tokens of usage and set dailyTokens cap = 500
  await t.db.insert(schema.usageRecords).values({
    orgId: w.orgId,
    agentId: w.agentId,
    credentialId: w.credentialId,
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    requestedModel: "claude-sonnet-5-5",
    inputTokens: 900,
    outputTokens: 100,
    costNanoUsd: 1_000_000,
  });
  const setRes = await w.owner("/usage/caps", {
    method: "PUT",
    json: { stops: "unattended", workspace: { dailyTokens: 500 } },
  });
  expect(setRes.status).toBe(200);

  const hookUrl = new URL(routine.trigger.url);
  const res = await t.app.request(hookUrl.pathname + hookUrl.search, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.9" },
    body: JSON.stringify({ event: "deploy" }),
  });
  expect(res.status).toBe(429);
  expect(Number(res.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
  const body = (await res.json()) as { error: { code: string; params: { resetsAt: string } } };
  expect(body.error.code).toBe("usage_cap");
  expect(body.error.params.resetsAt).toMatch(/T00:00:00\.000Z$/);

  const hookCalls = (await (await w.owner(`/routines/${routine.id}/hook`)).json()) as {
    calls: { outcome: string; status: number; runId: string | null }[];
  };
  expect(hookCalls.calls[0]).toMatchObject({ outcome: "usage_cap", status: 429, runId: null });
});
