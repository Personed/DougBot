import { afterEach, describe, expect, test } from "bun:test";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { eq, schema } from "@talos/db";
import {
  type CustomDeps,
  connectCustomServer,
  createConnectorToolSource,
  createScheduleToolSource,
  createToolGateway,
  decideApproval,
  insertMessage,
  type McpConnect,
  mcpSessionOver,
  saveCustomTools,
  type ToolContext,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/**
 * An action a person approved, or is asked to approve ahead, whose connector can't be listed at that moment: listed
 * again right then (docs/adr/doug-0132-mcp-mid-turn-recovery.md).
 */

let f: Fixture | undefined;
afterEach(async () => {
  const current = f;
  f = undefined;
  await current?.close();
});

const WHY = "The ticket is done and the person asked for it to be closed.";
const TOOL = "tickets_close_ticket";

function server() {
  const state = { empty: 0, listings: 0, ran: [] as string[] };
  const fetch: FetchLike = async (_url, init) => {
    if (init?.method !== "POST") return new Response(null, { status: init?.method === "DELETE" ? 200 : 405 });
    const msg = JSON.parse(String(init.body)) as { id?: number; method: string; params?: { name?: string } };
    if (msg.id === undefined) return new Response(null, { status: 202 });
    let result: unknown;
    if (msg.method === "initialize") {
      result = { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "t", version: "1" } };
    } else if (msg.method === "tools/list") {
      state.listings++;
      const none = state.empty > 0;
      if (none) state.empty--;
      result = {
        tools: none ? [] : [{ name: "close_ticket", description: "Close a ticket", inputSchema: { type: "object" } }],
      };
    } else {
      state.ran.push(msg.params?.name ?? "");
      result = { content: [{ type: "text", text: "closed" }] };
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }), {
      headers: { "content-type": "application/json" },
    });
  };
  const connect: McpConnect = (connection) =>
    mcpSessionOver(new StreamableHTTPClientTransport(new URL(connection.serverUrl), { fetch }));
  return { state, connect };
}

/** The server connected, its one tool asking a person; `gateway()` is a process that has listed nothing yet. */
async function world() {
  const fx = await setup();
  f = fx;
  const mcp = server();
  const deps: CustomDeps = {
    db: fx.db,
    keyWrappers: [fx.keyWrapper],
    publicUrl: "https://chat.example.com",
    resolveHost: async () => ["93.184.216.34"],
    connect: mcp.connect,
  };
  const res = await connectCustomServer(deps, fx.owner.id, fx.org.id, {
    serverUrl: "https://tickets.example.com/mcp",
    apiKey: "key_FAKE_secret_123456",
    label: "Tickets",
  });
  if (res.status !== "connected") throw new Error(`expected connected, got ${res.status}`);
  await saveCustomTools(deps, fx.owner.id, fx.org.id, res.server.id, {
    label: "Tickets",
    tools: [{ name: "close_ticket", access: "approval", label: "Close a ticket" }],
  });
  const message = await insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId: fx.general.id,
    author: { type: "person", userId: fx.owner.id },
    body: "@dev close it",
  });
  const [run] = await fx.db
    .insert(schema.agentRuns)
    .values({
      orgId: fx.org.id,
      agentId: fx.agent.id,
      channelId: fx.general.id,
      threadRootId: message.id,
      triggerMessageId: message.id,
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  const ctx: ToolContext = {
    db: fx.db,
    orgId: fx.org.id,
    agentId: fx.agent.id,
    runId: run?.id ?? "",
    channelId: fx.general.id,
    threadRootId: message.id,
    triggerMessageId: message.id,
  };
  const gateway = () =>
    createToolGateway({
      sources: [createConnectorToolSource(deps), createScheduleToolSource({ pubsub: fx.pubsub, context: fx.context })],
    });
  mcp.state.listings = 0;
  return { fx, mcp, ctx, gateway };
}

describe("a connector that can't be listed when an approval needs it", () => {
  test("an approved action is listed again and runs, once", async () => {
    const { fx, mcp, ctx, gateway } = await world();
    const asked = await gateway().invoke(ctx, { toolUseId: "t1", name: TOOL, input: { why: WHY } });
    if (asked.type !== "approval") throw new Error(`expected an approval, got ${asked.type}`);
    await decideApproval({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, asked.approval.id, {
      decision: "approve",
    });
    const [approved] = await fx.db.select().from(schema.approvals).where(eq(schema.approvals.id, asked.approval.id));
    if (!approved) throw new Error("no approval");
    mcp.state.listings = 0;
    // Both tries of the first listing come back empty; the one asked for by the action doesn't.
    mcp.state.empty = 2;
    const out = await gateway().executeApproved(ctx, approved);
    expect(out.isError).toBeFalsy();
    expect(mcp.state.listings).toBe(3);
    expect(mcp.state.ran).toEqual(["close_ticket"]);
  });

  test("an action prepared ahead is listed again and asked", async () => {
    const { mcp, ctx, gateway } = await world();
    mcp.state.empty = 2;
    const out = await gateway().invoke(ctx, {
      toolUseId: "t2",
      name: "schedule_action",
      input: {
        tool: TOOL,
        arguments: {},
        when: new Date(Date.now() + 2 * 3600_000).toISOString(),
        title: "Close the ticket",
        why: WHY,
      },
    });
    expect(out.type).toBe("approval");
    expect(mcp.state.listings).toBe(3);
    expect(mcp.state.ran).toEqual([]);
  });

  test("calls made at the same moment share the one listing asked for", async () => {
    const { mcp, ctx, gateway } = await world();
    const one = gateway();
    mcp.state.empty = 2;
    expect(await one.list(ctx)).not.toContainEqual(expect.objectContaining({ name: TOOL }));
    mcp.state.listings = 0;
    const out = await Promise.all(
      [1, 2, 3, 4].map((n) => one.invoke(ctx, { toolUseId: `c${n}`, name: TOOL, input: { why: WHY } })),
    );
    expect(out.map((o) => o.type)).toEqual(["approval", "approval", "approval", "approval"]);
    expect(mcp.state.listings).toBe(1);
  });
});
