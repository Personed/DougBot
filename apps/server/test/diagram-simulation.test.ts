import { expect, setDefaultTimeout, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { createAgent, createConversationArtifact } from "@talos/engine";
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
