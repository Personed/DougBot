import { expect, setDefaultTimeout, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { createAgent, createArtifact, createConversationArtifact } from "@talos/engine";
import { grantScopes, toolDenyScope } from "@talos/engine/tools/scopes";
import { browser, createTestServer, seedOrg, signUp } from "./harness";

setDefaultTimeout(20_000);

test("the diagram simulation route reads only the caller's current diagram and never creates a routine", async () => {
  const t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  try {
    const member = browser(t);
    const outsider = browser(t);
    await signUp(member, "member@example.com");
    await signUp(outsider, "outsider@example.com");
    const { orgId, channelId } = await seedOrg(member);
    const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, "member@example.com"));
    if (!user) throw new Error("no member");
    const agent = await createAgent(
      t.db,
      user.id,
      orgId,
      { name: "Inventory", handle: "inventory", role: "Stock" },
      { model: "claude-sonnet-5-5" },
    );
    const block = await createConversationArtifact(
      t.engine.artifacts,
      { type: "agent", agentId: agent.id, channelId },
      orgId,
      {
        title: "Inventory",
        content: {
          kind: "block",
          spec: {
            parts: [
              {
                type: "diagram",
                name: "inventory",
                label: "Inventory",
                description: "Order received, then finish.",
                nodes: [
                  { id: "order", label: "Order", role: "start", x: 0, y: 0 },
                  { id: "end", label: "End", role: "end", x: 100, y: 100 },
                ],
                edges: [{ id: "next", from: "order", to: "end", label: "Finish" }],
              },
            ],
          },
        },
      },
    );
    const path = `/api/app/organizations/${orgId}/blocks/${block.id}/diagram/simulation`;
    const json = {
      name: "inventory",
      version: 1,
      rev: 0,
      nodes: [
        { id: "order", op: "order_received" },
        { id: "end", op: "finish" },
      ],
      branches: {},
      sample: { sku: "synthetic", quantity: 1, stock: {} },
    };
    const denied = await outsider(path, { json });
    expect([403, 404]).toContain(denied.status);
    const response = await member(path, { json });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ mode: "simulation", version: 1, rev: 0, cost: 2, drafts: [] });
    expect(await t.db.select().from(schema.routines).where(eq(schema.routines.orgId, orgId))).toEqual([]);
    const stale = await member(path, { json: { ...json, rev: 1 } });
    expect(stale.status).toBe(409);
  } finally {
    await t.close();
  }
});

test("a frozen diagram needs approval and runs typed orders once with current Drive permissions", async () => {
  const t = await createTestServer();
  try {
    const owner = browser(t);
    await signUp(owner, "flow@example.com");
    const { orgId, channelId, agentId } = await seedOrg(owner);
    const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, "flow@example.com"));
    if (!user) throw new Error("no owner");
    const api = (path: string, init?: Parameters<typeof owner>[1]) =>
      owner(`/api/app/organizations/${orgId}${path}`, init);
    const actor = { type: "agent", agentId, channelId } as const;
    const block = await createConversationArtifact(t.engine.artifacts, actor, orgId, {
      title: "Inventory",
      content: {
        kind: "block",
        spec: {
          parts: [
            {
              type: "diagram",
              name: "inventory",
              label: "Inventory",
              description: "Review a draft.",
              nodes: [
                { id: "order", label: "Order", role: "start", x: 0, y: 0 },
                { id: "stock", label: "Stock", role: "step", x: 50, y: 0 },
                { id: "draft", label: "Draft", role: "step", x: 100, y: 0 },
                { id: "end", label: "End", role: "end", x: 100, y: 100 },
              ],
              edges: [
                { id: "one", from: "order", to: "stock", label: "Read" },
                { id: "two", from: "stock", to: "draft", label: "Draft" },
                { id: "three", from: "draft", to: "end", label: "Finish" },
              ],
            },
          ],
        },
      },
    });
    const table = await createArtifact(t.engine.artifacts, { type: "person", userId: user.id }, orgId, {
      title: "Inventory source",
      channelId,
      content: { kind: "table", columns: ["sku", "quantity"], rows: [["ABC", "15"]] },
    });
    const base = `/blocks/${block.id}/diagram`;
    const current = async (rev: number) => {
      const response = await api(`${base}/proposals?version=1&rev=${rev}&name=inventory`);
      expect(response.status).toBe(200);
      return await response.json();
    };
    const json = {
      name: "inventory",
      version: 1,
      rev: 0,
      stockArtifactId: table.id,
      nodes: [
        { id: "order", op: "order_received" },
        { id: "stock", op: "read_stock" },
        { id: "draft", op: "draft_reply" },
        { id: "end", op: "finish" },
      ],
      branches: {},
      sample: { sku: "ABC", quantity: 2, stock: { ABC: 1 } },
    };
    const propose = async (rev: number) => {
      const res = await api(`${base}/proposals`, { json: { ...json, rev } });
      expect(res.status).toBe(201);
      return (await res.json()) as { id: string; approvalId: string; graphHash: string };
    };
    const deny = () =>
      grantScopes(t.db, orgId, agentId, [{ connectionId: null, scope: toolDenyScope("read_artifact") }]);
    await deny();
    expect((await api(`${base}/proposals`, { json })).status).toBe(403);
    await t.db.delete(schema.agentScopes).where(eq(schema.agentScopes.scope, toolDenyScope("read_artifact")));
    await grantScopes(t.db, orgId, agentId, [{ connectionId: null, scope: "drive:read" }]);
    expect(
      (
        await api(`${base}/proposals`, {
          json: {
            ...json,
            nodes: json.nodes.map((node) => (node.id === "stock" ? { ...node, op: "connector.send" } : node)),
          },
        })
      ).status,
    ).toBe(400);
    const stale = await propose(0);
    expect(await current(0)).toEqual({ proposal: { ...stale, routineId: null } });
    expect(stale.graphHash).toMatch(/^[0-9a-f]{64}$/);
    const review = await api(`/approvals/${stale.approvalId}`);
    expect(review.status).toBe(200);
    expect(await review.json()).toMatchObject({
      params: {
        flowSteps: [
          "order: Receber pedido / Receive order (stock)",
          "stock: Ler estoque / Read stock (draft)",
          "draft: Preparar rascunho interno / Record internal draft (end)",
          "end: Finalizar / Finish",
        ],
        flowPlan: [
          { id: "order", op: "order_received", outputs: [{ to: "stock" }] },
          { id: "stock", op: "read_stock", outputs: [{ to: "draft" }] },
          { id: "draft", op: "draft_reply", outputs: [{ to: "end" }] },
          { id: "end", op: "finish", outputs: [] },
        ],
      },
    });
    const activate = (id: string) => api(`${base}/proposals/${id}/activate`, { json: {} });
    const approve = (id: string) => api(`/approvals/${id}/approve`, { json: {} });
    expect((await activate(stale.id)).status).toBe(409);
    expect(
      (
        await api(base, {
          json: {
            version: 1,
            name: "inventory",
            change: { type: "node", id: "order", expected: 0, label: "Order received" },
          },
        })
      ).status,
    ).toBe(200);
    expect((await approve(stale.approvalId)).status).toBe(409);
    const p = await propose(1);
    expect((await approve(p.approvalId)).status).toBe(200);
    const activations = await Promise.all([activate(p.id), activate(p.id)]);
    expect(activations.map((response) => response.status)).toEqual([200, 200]);
    const [{ routineId }, repeat] = (await Promise.all(activations.map((response) => response.json()))) as [
      { routineId: string },
      { routineId: string },
    ];
    expect(repeat.routineId).toBe(routineId);
    expect(await current(1)).toEqual({ proposal: { ...p, routineId } });
    expect(await current(2)).toEqual({ proposal: null });
    const [stored] = await t.db
      .select()
      .from(schema.diagramFlowProposals)
      .where(eq(schema.diagramFlowProposals.id, p.id));
    expect(stored).toMatchObject({ revision: 1, graphHash: p.graphHash, stockArtifactId: table.id, routineId });
    const path = `/routines/${routineId}`;
    const hook = (await (await api(`${path}/hook`)).json()) as { url: string };
    const send = (orderId: string, extra = {}) =>
      t.app.request(new URL(hook.url).pathname, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ orderId, sku: "ABC", quantity: 2, ...extra }),
      });
    expect((await send("invalid", { extra: "ignored?" })).status).toBe(400);
    const calls = await Promise.all([send("order-1"), send("order-1")]);
    expect(calls.map((response) => response.status)).toEqual([202, 202]);
    const deliveries = (await Promise.all(calls.map((response) => response.json()))) as {
      runId: string;
      duplicate?: boolean;
    }[];
    expect(deliveries.filter((delivery) => delivery.duplicate)).toHaveLength(1);
    expect(deliveries[0]?.runId).toBe(deliveries[1]?.runId);
    await t.drain();
    const runs = () => t.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.routineId, routineId));
    const [first] = await runs();
    expect(await runs()).toHaveLength(1);
    expect(first).toMatchObject({ status: "reported", agentRunId: null });
    expect(JSON.parse(first?.summary ?? "")).toMatchObject({
      orderId: "order-1",
      drafts: [{ sku: "ABC", available: 15 }],
    });
    const history = async () => {
      const response = await api(`${path}/runs`);
      expect(response.status).toBe(200);
      return (await response.json()) as { runs: { status: string; summary: string }[] };
    };
    expect((await history()).runs[0]?.summary).toContain('"available":15');
    await t.db.update(schema.artifacts).set({ inDrive: false }).where(eq(schema.artifacts.id, table.id));
    expect((await history()).runs[0]).toMatchObject({ status: "reported", summary: "" });
    const listing = await api("/routines");
    expect(listing.status).toBe(200);
    expect(await listing.json()).toMatchObject({
      routines: expect.arrayContaining([
        expect.objectContaining({
          id: routineId,
          recentRuns: [expect.objectContaining({ status: "reported", summary: "" })],
        }),
      ]),
    });
    await t.db.update(schema.artifacts).set({ inDrive: true }).where(eq(schema.artifacts.id, table.id));
    expect((await api(path, { method: "PATCH", json: { active: false } })).status).toBe(200);
    expect(await current(1)).toEqual({ proposal: { ...p, routineId } });
    expect((await send("paused")).status).toBe(404);
    expect((await api(path, { method: "PATCH", json: { active: true } })).status).toBe(200);
    await deny();
    expect((await send("order-2")).status).toBe(202);
    await t.drain();
    expect((await runs()).find((r) => r.dedupeKey === "order:order-2")).toMatchObject({
      status: "failed",
      agentRunId: null,
    });
    expect((await api(path, { method: "DELETE" })).status).toBe(204);
    expect((await send("revoked")).status).toBe(404);
    expect(await current(1)).toEqual({ proposal: null });
    expect((await activate(p.id)).status).toBe(404);
    await t.db.delete(schema.agentScopes).where(eq(schema.agentScopes.scope, toolDenyScope("read_artifact")));
    const replacement = await propose(1);
    expect(replacement.approvalId).not.toBe(p.approvalId);
    expect(await current(1)).toEqual({ proposal: { ...replacement, routineId: null } });
    expect((await activate(replacement.id)).status).toBe(409);
    expect((await approve(replacement.approvalId)).status).toBe(200);
    const activated = await activate(replacement.id);
    expect(activated.status).toBe(200);
    const replacementRoutine = (await activated.json()) as { routineId: string };
    expect(replacementRoutine.routineId).not.toBe(routineId);
    expect(await current(1)).toEqual({ proposal: { ...replacement, ...replacementRoutine } });
    expect(await runs()).toHaveLength(2);

    const replacementHook = (await (await api(`/routines/${replacementRoutine.routineId}/hook`)).json()) as {
      url: string;
    };
    await t.db.update(schema.agents).set({ monthlyBudgetNanoUsd: 0 }).where(eq(schema.agents.id, agentId));
    expect(
      (
        await t.app.request(new URL(replacementHook.url).pathname, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ orderId: "over-budget", sku: "ABC", quantity: 2 }),
        })
      ).status,
    ).toBe(202);
    await t.drain();
    const [blocked] = await t.db
      .select()
      .from(schema.routineRuns)
      .where(eq(schema.routineRuns.routineId, replacementRoutine.routineId));
    expect(blocked).toMatchObject({ status: "skipped", code: "budget_exceeded", agentRunId: null, summary: "" });
  } finally {
    await t.close();
  }
});
