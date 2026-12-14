import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { openMcpStreams } from "@talos/engine";
import { connectApp, mcp } from "./ai-apps";
import { browser, createTestServer, ORIGIN, seedOrg, signUp, type TestServer } from "./harness";

/** `/mcp` sessions, progress and the event stream (docs/adr/doug-0159-mcp-events.md). */

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({ reply: () => ({ chunks: ["Here is the launch copy."] }) });
});
afterEach(() => t.close());

async function setup() {
  const b = browser(t);
  await signUp(b, "owner@example.com");
  const seeded = await seedOrg(b);
  const app = await connectApp(t, b, seeded.orgId);
  return { b, app, ...seeded };
}

const INIT = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1.0.0" } },
};

type Frame = {
  id?: string;
  data?: { method?: string; id?: number; params?: Record<string, unknown>; result?: unknown };
};

/** Reads server-sent events until `done` says enough, or `ms` pass. */
async function readFrames(body: ReadableStream<Uint8Array>, done: (frames: Frame[]) => boolean, ms = 5000) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const frames: Frame[] = [];
  const deadline = Date.now() + ms;
  while (!done(frames)) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    const chunk = await Promise.race([reader.read(), Bun.sleep(left).then(() => null)]);
    if (!chunk || chunk.done) break;
    text += decoder.decode(chunk.value, { stream: true });
    let end = text.indexOf("\n\n");
    while (end >= 0) {
      const block = text.slice(0, end);
      text = text.slice(end + 2);
      const frame: Frame = {};
      for (const line of block.split("\n")) {
        if (line.startsWith("id: ")) frame.id = line.slice(4);
        if (line.startsWith("data: ")) frame.data = JSON.parse(line.slice(6));
      }
      if (frame.data) frames.push(frame);
      end = text.indexOf("\n\n");
    }
  }
  return { frames, stop: () => reader.cancel().catch(() => {}) };
}

describe("stateless JSON stays as it was", () => {
  test("an app that takes only JSON: no session, the same JSON answers", async () => {
    const { app } = await setup();
    const init = await mcp(t, app.access, INIT, { accept: "application/json" });
    expect(init.status).toBe(200);
    expect(init.headers.get("content-type")).toContain("application/json");
    expect(init.headers.get("mcp-session-id")).toBeNull();
    const call = await mcp(
      t,
      app.access,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "list_agents", arguments: {}, _meta: { progressToken: "p1" } },
      },
      { accept: "application/json" },
    );
    expect(call.headers.get("content-type")).toContain("application/json");
    expect(call.headers.get("content-length")).not.toBeNull();
    expect(await t.db.select().from(schema.mcpSessions)).toEqual([]);
    // Without a session GET and DELETE are 405, as before.
    for (const method of ["GET", "DELETE"]) {
      const res = await t.app.request("/mcp", { method, headers: { authorization: `Bearer ${app.access}` } });
      expect([res.status, res.headers.get("allow")]).toEqual([405, "POST"]);
    }
  });

  test("a call with no progress token is JSON even from an app that takes streams", async () => {
    const { app } = await setup();
    const res = await mcp(t, app.access, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "send_to_agent", arguments: { agent: "@dev", message: "Hi", wait_seconds: 0 } },
    });
    expect(res.headers.get("content-type")).toContain("application/json");
    expect(
      ((await res.json()) as { result: { structuredContent: { status: string } } }).result.structuredContent.status,
    ).toBe("still_running");
  });
});

describe("progress on a POST answered as a stream", () => {
  test("send_to_agent with a progress token: notifications/progress, then the answer", async () => {
    const { app } = await setup();
    const res = await mcp(t, app.access, {
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: {
        name: "send_to_agent",
        arguments: { agent: "@dev", message: "Write the launch copy", wait_seconds: 20 },
        _meta: { progressToken: "task-1" },
      },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("content-length")).toBeNull();
    await Bun.sleep(50);
    await t.drain();
    const { frames } = await readFrames(res.body as ReadableStream<Uint8Array>, (f) => f.some((x) => x.data?.id === 9));
    const progress = frames.filter((f) => f.data?.method === "notifications/progress");
    expect(progress.length).toBeGreaterThan(0);
    expect(progress[0]?.data?.params).toMatchObject({ progressToken: "task-1", progress: 1 });
    const counts = progress.map((f) => f.data?.params?.progress as number);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    const answer = frames.find((f) => f.data?.id === 9)?.data?.result as {
      structuredContent: { status: string; reply: { untrusted_text: string } };
    };
    expect(answer.structuredContent.status).toBe("done");
    expect(answer.structuredContent.reply.untrusted_text).toContain("launch copy");
    // Progress comes before the answer.
    expect(frames.findIndex((f) => f.data?.method === "notifications/progress")).toBeLessThan(
      frames.findIndex((f) => f.data?.id === 9),
    );
  });
});

describe("sessions and the GET stream", () => {
  test("initialize opens a session; subscribe; GET pushes what changes; DELETE ends it", async () => {
    const { app } = await setup();
    const init = await mcp(t, app.access, INIT);
    const sessionId = init.headers.get("mcp-session-id") ?? "";
    expect(sessionId).toMatch(/^mcps_[0-9A-Za-z]{32}$/);
    const capabilities = ((await init.json()) as { result: { capabilities: { resources?: { subscribe?: boolean } } } })
      .result.capabilities;
    expect(capabilities.resources?.subscribe).toBe(true);
    const [row] = await t.db.select().from(schema.mcpSessions);
    expect(row?.id).toBe(sessionId);
    expect(row?.subscribedUris).toEqual([]);

    // A task first, so there is a conversation to watch.
    const sent = await mcp(
      t,
      app.access,
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "send_to_agent",
          arguments: { agent: "@dev", message: "Write the launch copy", wait_seconds: 0 },
        },
      },
      { "mcp-session-id": sessionId },
    );
    const channelId = ((await sent.json()) as { result: { structuredContent: { channel: { id: string } } } }).result
      .structuredContent.channel.id;

    const unknown = await mcp(
      t,
      app.access,
      {
        jsonrpc: "2.0",
        id: 3,
        method: "resources/subscribe",
        params: { uri: "talos://channels/00000000-0000-4000-8000-000000000000" },
      },
      { "mcp-session-id": sessionId },
    );
    expect(((await unknown.json()) as { error: { code: number } }).error.code).toBe(-32602);
    for (const uri of [`talos://channels/${channelId}`, "talos://tasks"]) {
      const ok = await mcp(
        t,
        app.access,
        { jsonrpc: "2.0", id: 4, method: "resources/subscribe", params: { uri } },
        { "mcp-session-id": sessionId },
      );
      expect(((await ok.json()) as { result: unknown }).result).toEqual({});
    }
    const [watching] = await t.db.select().from(schema.mcpSessions);
    expect(watching?.subscribedUris).toEqual([`talos://channels/${channelId}`, "talos://tasks"]);

    const stream = await t.app.request("/mcp", {
      method: "GET",
      headers: { authorization: `Bearer ${app.access}`, "mcp-session-id": sessionId, accept: "text/event-stream" },
    });
    expect(stream.status).toBe(200);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    expect(openMcpStreams()).toBe(1);
    await t.drain();
    const { frames, stop } = await readFrames(stream.body as ReadableStream<Uint8Array>, (f) =>
      f.some((x) => x.data?.params?.type === "run_finished"),
    );
    const updated = frames.filter((f) => f.data?.method === "notifications/resources/updated");
    expect(updated.map((f) => f.data?.params?.uri)).toContain(`talos://channels/${channelId}`);
    expect(updated.map((f) => f.data?.params?.uri)).toContain("talos://tasks");
    const reply = frames.find(
      (f) =>
        f.data?.method === "notifications/talos/event" &&
        f.data.params?.type === "message" &&
        f.data.params.author_kind === "agent",
    );
    expect(reply?.data?.params).toMatchObject({
      channel_id: channelId,
      url: `${ORIGIN}/org/${(await t.db.select().from(schema.organizations))[0]?.id}/channels/${channelId}`,
    });
    expect((reply?.data?.params?.untrusted_text as string) ?? "").toContain("launch copy");
    expect(reply?.data?.params?.notice).toContain("untrusted_text");
    expect(frames.every((f) => typeof f.id === "string")).toBe(true);
    await stop();
    await Bun.sleep(10);
    expect(openMcpStreams()).toBe(0);

    // Another connection's token never reaches this session.
    const wrongAccess = `${app.access.slice(0, -1)}${app.access.endsWith("x") ? "y" : "x"}`;
    const other = await mcp(t, wrongAccess, { jsonrpc: "2.0", id: 5, method: "tools/list" });
    expect(other.status).toBe(401);

    const gone = await t.app.request("/mcp", {
      method: "DELETE",
      headers: { authorization: `Bearer ${app.access}`, "mcp-session-id": sessionId },
    });
    expect(gone.status).toBe(204);
    expect(await t.db.select().from(schema.mcpSessions)).toEqual([]);
    const after = await t.app.request("/mcp", {
      method: "GET",
      headers: { authorization: `Bearer ${app.access}`, "mcp-session-id": sessionId },
    });
    expect(after.status).toBe(404);
    const posted = await mcp(
      t,
      app.access,
      { jsonrpc: "2.0", id: 6, method: "tools/list" },
      { "mcp-session-id": sessionId },
    );
    expect(posted.status).toBe(404);
  });

  test("an expired session is gone; a session of another connection is not found", async () => {
    const { b, orgId, app } = await setup();
    const init = await mcp(t, app.access, INIT);
    const sessionId = init.headers.get("mcp-session-id") ?? "";
    const second = await connectApp(t, b, orgId, { name: "Cursor" });
    const theirs = await t.app.request("/mcp", {
      method: "GET",
      headers: { authorization: `Bearer ${second.access}`, "mcp-session-id": sessionId },
    });
    expect(theirs.status).toBe(404);
    await t.db
      .update(schema.mcpSessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.mcpSessions.id, sessionId));
    const expired = await t.app.request("/mcp", {
      method: "GET",
      headers: { authorization: `Bearer ${app.access}`, "mcp-session-id": sessionId },
    });
    expect(expired.status).toBe(404);
  });
});
