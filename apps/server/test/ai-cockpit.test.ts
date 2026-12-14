import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION, type RunnerAccountInfo, type ServerFrame } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import { browser, createTestServer, joinByInvitation, pairComputer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(() => t.close());

const RUNNER = {
  hostname: "cockpit-mac",
  os: "darwin",
  arch: "arm64",
  version: "0.9.0",
  protocol: MACHINE_PROTOCOL_VERSION,
  workspace: "/Users/owner/agentes",
};

const A1 = "0193dddd-0000-4000-8000-000000000101";
const A2 = "0193dddd-0000-4000-8000-000000000102";

function connectRunner() {
  const hub = t.engine.machineHub;
  const reply = (frame: unknown) => hub.message(conn, JSON.stringify(frame));
  const conn = hub.open({
    send(text: string) {
      const frame = JSON.parse(text) as ServerFrame;
      if (frame.type !== "request") return;
      setTimeout(() => void reply({ type: "result", id: frame.id, ok: true, data: {} }), 1);
    },
    close() {},
  });
  return {
    hello: (token: string, accounts: RunnerAccountInfo[]) =>
      hub.message(conn, JSON.stringify({ type: "hello", token, ...RUNNER, exec: true, accounts })),
  };
}

test("cockpit endpoints: account policy, stand-in models, agent brain extensions, get cockpit, batch update", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, reply: () => ({ chunks: ["ok"] }) });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId } = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}${path}`, init);

  const member = browser(t);
  await signUp(member, "m@example.com");
  await joinByInvitation(t, owner, orgId, "m@example.com", { role: "member", as: member });
  const asMember = (path: string, init?: Parameters<typeof member>[1]) =>
    member(`/api/app/organizations/${orgId}${path}`, init);

  const mac = await pairComputer(t, api, { ...RUNNER, exec: true }, { name: "Mac" });
  const runner = connectRunner();
  await runner.hello(mac.token, [
    { id: A1, kind: "claude_code", loggedIn: true, email: "one@example.com", plan: "max" },
    { id: A2, kind: "claude_code", loggedIn: true, email: "two@example.com", plan: "pro" },
  ]);

  // Move owner's two accounts into queue with a reserve model map.
  const orderRes = await api("/ai-accounts/stand-in-order", {
    method: "PUT",
    json: { accountIds: [A1, A2], efforts: { [A2]: "medium" }, models: { [A2]: "haiku" } },
  });
  expect(orderRes.status).toBe(200);
  expect(await orderRes.json()).toEqual({ accountIds: [A1, A2] });

  // Non-owner cannot mutate owner's account policy.
  expect(
    (
      await asMember(`/ai-accounts/${A1}/policy`, {
        method: "PUT",
        json: { accountRole: "isolated" },
      })
    ).status,
  ).toBe(403);

  // Update policy on A1 (`maxWindowPercent: 70`, `allowedOrigins: ["chat"]`) & promote A2 to Conta #1.
  const policyRes = await api(`/ai-accounts/${A1}/policy`, {
    method: "PUT",
    json: { policy: { maxWindowPercent: 70, allowedOrigins: ["chat"] } },
  });
  expect(policyRes.status).toBe(200);
  expect(await policyRes.json()).toMatchObject({
    id: A1,
    accountRole: "queue",
    useOrder: 1,
    policy: { maxWindowPercent: 70, allowedOrigins: ["chat"] },
  });

  const promoteRes = await api(`/ai-accounts/${A2}/policy`, {
    method: "PUT",
    json: { makePrimary: true },
  });
  expect(promoteRes.status).toBe(200);
  expect(await promoteRes.json()).toMatchObject({ id: A2, accountRole: "queue", useOrder: 1, standInModel: "haiku" });

  // Bind computer and update per-agent routineBrain, handoffBrain, and brainChain via /brain.
  await t.db.update(schema.agents).set({ machineId: mac.machineId }).where(eq(schema.agents.id, agentId));
  const brainRes = await api(`/agents/${agentId}/brain`, {
    method: "PUT",
    json: {
      brain: "claude_code",
      account: A2,
      routineBrain: { brain: "model", model: "claude-haiku-5-5", account: null, effort: "low" },
      handoffBrain: { brain: "claude_code", account: A1, model: "sonnet", effort: null },
      brainChain: {
        mode: "queue",
        followPrimary: true,
        end: "api",
        apiFallback: { model: "claude-sonnet-5-5" },
      },
    },
  });
  expect(brainRes.status).toBe(200);
  expect(await brainRes.json()).toMatchObject({
    brain: "claude_code",
    account: A2,
    routineBrain: { brain: "model", model: "claude-haiku-5-5", effort: "low" },
    handoffBrain: { brain: "claude_code", account: A1, model: "sonnet" },
    brainChain: { mode: "queue", followPrimary: true, end: "api" },
  });

  // Load cockpit and verify unified view.
  const cockpitRes = await api("/ai-cockpit");
  expect(cockpitRes.status).toBe(200);
  const cockpit = (await cockpitRes.json()) as {
    accounts: { id: string; useOrder: number | null; standInModel: string | null }[];
    agents: { agentId: string; brainChain: { mode: string } | null }[];
  };
  expect(cockpit.accounts.find((a) => a.id === A2)?.useOrder).toBe(1);
  expect(cockpit.accounts.find((a) => a.id === A1)?.useOrder).toBe(2);
  expect(cockpit.agents.some((a) => a.agentId === agentId && a.brainChain?.mode === "queue")).toBe(true);

  // Batch update via cockpit.
  const batchRes = await api("/ai-cockpit/batch", {
    method: "POST",
    json: {
      agentIds: [agentId],
      patch: { contextTokens: 400_000, brainChain: { mode: "pinned" } },
    },
  });
  expect(batchRes.status).toBe(200);
  expect(await batchRes.json()).toEqual({ updatedIds: [agentId], skipped: [] });

  // Single-row update on Doug (right hand) with `scope: "workspace"` persists and reads back in `/ai-cockpit`.
  const cockpitBefore = (await (await api("/ai-cockpit")).json()) as {
    agents: {
      agentId: string;
      rightHand: boolean;
      brain: string;
      account: string | null;
      brainChain: { mode: string; followPrimary?: boolean; end?: string } | null;
      routineBrain: { brain: string; account: string | null } | null;
    }[];
  };
  const dougBefore = cockpitBefore.agents.find((a) => a.rightHand);
  if (dougBefore) {
    const dougSave = await api(`/agents/${dougBefore.agentId}/brain`, {
      method: "PUT",
      json: {
        scope: "workspace",
        brain: "claude_code",
        account: A1,
        brainChain: { mode: "queue", followPrimary: true, end: "stop" },
        routineBrain: { brain: "claude_code", account: A2, model: null, effort: null },
      },
    });
    expect(dougSave.status).toBe(200);
    const cockpitAfter = (await (await api("/ai-cockpit")).json()) as typeof cockpitBefore;
    expect(cockpitAfter.agents.find((a) => a.agentId === dougBefore.agentId)).toMatchObject({
      brain: "claude_code",
      account: A1,
      brainChain: { mode: "queue", followPrimary: true, end: "stop" },
      routineBrain: { brain: "claude_code", account: A2 },
    });
  }

  // Dry-run Stand-in Queue Simulator (`POST /ai-cockpit/simulate`, 0 tokens):
  // Chat runs on A2 (pinned in batch update above), routine uses `routineBrain` (paid API `claude-haiku-5-5`).
  const simChatRes = await api("/ai-cockpit/simulate", {
    method: "POST",
    json: { agentId, context: "chat" },
  });
  expect(simChatRes.status).toBe(200);
  const simChat = (await simChatRes.json()) as {
    outcome: string;
    source: string;
    accountId: string | null;
    chainSteps: { status: string; accountId: string | null }[];
  };
  expect(simChat.outcome).toBe("ready");
  expect(simChat.source).toBe("subscription");
  expect(simChat.accountId).toBe(A2);
  expect(simChat.chainSteps[0]?.status).toBe("selected");

  const simRoutineBefore = await api("/ai-cockpit/simulate", {
    method: "POST",
    json: { agentId, context: "routine" },
  });
  expect(simRoutineBefore.status).toBe(200);
  expect(await simRoutineBefore.json()).toMatchObject({
    context: "routine",
    outcome: "ready",
    source: "paid_api",
    model: "claude-haiku-5-5",
  });

  // Enable workspace guardrail `blockPaidApis: true` -> routine paid API simulation is now blocked!
  const policyBlockRes = await api("/governance/policies", {
    method: "PUT",
    json: { aiSources: { blockPaidApis: true } },
  });
  expect(policyBlockRes.status).toBe(200);
  expect(await policyBlockRes.json()).toMatchObject({
    aiSources: { allowSubscriptions: true, allowFreeModels: true, blockPaidApis: true },
  });

  const simRoutineBlocked = await api("/ai-cockpit/simulate", {
    method: "POST",
    json: { agentId, context: "routine" },
  });
  expect(simRoutineBlocked.status).toBe(200);
  expect(await simRoutineBlocked.json()).toMatchObject({
    context: "routine",
    outcome: "blocked",
    source: "none",
    reason: "paid_api_blocked",
  });

  // Subscription chat simulation remains ready even with paid APIs blocked!
  const simChatStillReady = await api("/ai-cockpit/simulate", {
    method: "POST",
    json: { agentId, context: "chat" },
  });
  expect(simChatStillReady.status).toBe(200);
  expect(await simChatStillReady.json()).toMatchObject({
    context: "chat",
    outcome: "ready",
    source: "subscription",
    accountId: A2,
  });
});
