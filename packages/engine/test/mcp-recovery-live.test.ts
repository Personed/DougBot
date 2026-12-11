import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { eq, schema } from "@talos/db";
import {
  acceptCustomSuggestion,
  type CustomDeps,
  connectCustomServer,
  createConnectorToolSource,
  createToolGateway,
  postPersonMessage,
  saveCustomTools,
  type ToolContext,
} from "../src";
import { connectOverHttp, type McpConnect, tolerantMcpFetch } from "../src/connectors/mcp";
import { allowPrivateOutbound } from "../src/net-guard";
import { type Fixture, setup } from "./fixtures";

/**
 * Recovery against a real MCP server on a local socket (the SDK's own streamable HTTP transport, over `Bun.serve`),
 * reached by the connection's own client (docs/adr/doug-0132-mcp-mid-turn-recovery.md).
 */

beforeAll(() => allowPrivateOutbound());
afterAll(() => allowPrivateOutbound(false));

let f: Fixture | undefined;
const servers: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop();
  const current = f;
  f = undefined;
  await current?.close();
});

const OBJECT = { type: "object", properties: { id: { type: "number" } } };
const TOOLS: Record<string, unknown>[] = [
  { name: "list_tickets", description: "List open tickets", inputSchema: OBJECT, annotations: { readOnlyHint: true } },
  { name: "close_ticket", description: "Close a ticket", inputSchema: OBJECT },
];

/** `json`: answers as JSON; otherwise as an event stream, the SDK's default. */
function liveServer(options: { json: boolean }) {
  const state = {
    tools: TOOLS,
    ran: [] as string[],
    /** The next call of this tool never answers; `taken` resolves once the server has it. */
    stall: null as null | { tool: string; taken: () => void },
  };
  let sessions = new Map<string, WebStandardStreamableHTTPServerTransport>();
  let http: ReturnType<typeof Bun.serve> | null = null;
  let port = 0;
  const handle = async (req: Request) => {
    const id = req.headers.get("mcp-session-id");
    const held = id ? sessions.get(id) : undefined;
    if (held) return held.handleRequest(req);
    if (id) {
      return new Response('{"jsonrpc":"2.0","error":{"code":-32001,"message":"Session not found"},"id":null}', {
        status: 404,
      });
    }
    const here = sessions;
    const transport: WebStandardStreamableHTTPServerTransport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      enableJsonResponse: options.json,
      onsessioninitialized: (made) => void here.set(made, transport),
    });
    const server = new Server({ name: "tickets", version: "1" }, { capabilities: { tools: {}, logging: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: state.tools as never }));
    server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
      const name = request.params.name;
      state.ran.push(name);
      const stall = state.stall;
      if (stall?.tool === name) {
        state.stall = null;
        // Something on the wire first, so an event stream's headers have left before the server dies.
        await extra.sendNotification({ method: "notifications/message", params: { level: "info", data: "working" } });
        setTimeout(stall.taken, 50);
        await new Promise(() => {});
      }
      return { content: [{ type: "text" as const, text: `${name} done` }] };
    });
    await server.connect(transport);
    return transport.handleRequest(req);
  };
  const live = {
    state,
    start() {
      http = Bun.serve({ port, hostname: "127.0.0.1", idleTimeout: 0, fetch: handle });
      port = http.port ?? port;
    },
    /** Dies with every connection and session it had. */
    async stop() {
      const dying = http;
      http = null;
      sessions = new Map();
      await dying?.stop(true);
    },
    async restart() {
      await live.stop();
      live.start();
    },
    url: () => `http://127.0.0.1:${port}/mcp`,
  };
  live.start();
  servers.push(live);
  return live;
}

type Live = ReturnType<typeof liveServer>;

async function connected(live: Live) {
  const fx = await setup();
  f = fx;
  const connect: McpConnect = (connection, headers) =>
    connectOverHttp({ ...connection, serverUrl: live.url() }, headers);
  const warnings: { message: string; data?: Record<string, unknown> }[] = [];
  const deps: CustomDeps = {
    db: fx.db,
    keyWrappers: [fx.keyWrapper],
    publicUrl: "https://chat.example.com",
    resolveHost: async () => ["93.184.216.34"],
    connect,
    log: { warn: (message, data) => warnings.push({ message, data }) },
  };
  const res = await connectCustomServer(deps, fx.owner.id, fx.org.id, {
    serverUrl: "https://tickets.example.com/mcp",
    apiKey: "key_FAKE_secret_123456",
    label: "Tickets",
  });
  if (res.status !== "connected") throw new Error(`expected connected, got ${res.status}`);
  await acceptCustomSuggestion(deps, fx.owner.id, fx.org.id, res.server.id);
  // The write runs on its own here: what's watched is the connection, not the approval card.
  await saveCustomTools(deps, fx.owner.id, fx.org.id, res.server.id, {
    label: "Tickets",
    tools: [{ name: "close_ticket", access: "write", label: "Close a ticket" }],
  });
  const source = createConnectorToolSource(deps);
  const message = await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
    body: "x",
  });
  const [row] = await fx.db
    .insert(schema.agentRuns)
    .values({
      orgId: fx.org.id,
      agentId: fx.agent.id,
      channelId: fx.general.id,
      threadRootId: message.id,
      triggerMessageId: message.id,
      trigger: "mention",
      hop: 1,
    })
    .returning();
  const ctx: ToolContext = {
    db: fx.db,
    orgId: fx.org.id,
    agentId: fx.agent.id,
    runId: row?.id ?? "",
    channelId: fx.general.id,
    threadRootId: message.id,
    triggerMessageId: message.id,
  };
  const gateway = createToolGateway({ sources: [source] });
  const call = async (name: string) => {
    const out = await gateway.invoke(ctx, { toolUseId: crypto.randomUUID(), name, input: { id: 1 } });
    if (out.type !== "result") throw new Error(`expected a result, got ${out.type}`);
    return out.output;
  };
  const listed = async () => (await source.tools(ctx)).map((t) => t.name).sort();
  return { fx, deps, source, gateway, ctx, call, listed, warnings, id: res.server.id };
}

for (const json of [true, false]) {
  describe(`a live MCP server answering ${json ? "as JSON" : "as an event stream"}`, () => {
    test("restarted between the listing and the call: the call runs", async () => {
      const live = liveServer({ json });
      const { listed, call } = await connected(live);
      expect(await listed()).toEqual(["tickets_close_ticket", "tickets_list_tickets"]);
      await live.restart();
      const out = await call("tickets_close_ticket");
      expect(out.isError).toBeFalsy();
      expect(live.state.ran).toEqual(["close_ticket"]);
    });

    test("killed in the middle of a write: said at once, to be checked, and never sent again", async () => {
      const live = liveServer({ json });
      const { listed, call } = await connected(live);
      await listed();
      const taken = Promise.withResolvers<void>();
      live.state.stall = { tool: "close_ticket", taken: () => taken.resolve() };
      const started = Date.now();
      const pending = call("tickets_close_ticket");
      await taken.promise;
      // Back at once: a call sent again would reach it.
      await live.restart();
      const out = await pending;
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(out.isError).toBe(true);
      // Our own words stand outside the block of outside text.
      expect(out.content.split("<external_data")[0]).toContain(
        "Tickets: the connection to the server dropped. The call may have reached the server: check whether it took effect",
      );
      expect(out.content).not.toContain("key_FAKE_secret_123456");
      await Bun.sleep(400);
      expect(live.state.ran).toEqual(["close_ticket"]);
    }, 30_000);

    test("killed in the middle of a read: asked again on the server that came back", async () => {
      const live = liveServer({ json });
      const { listed, call } = await connected(live);
      await listed();
      const taken = Promise.withResolvers<void>();
      live.state.stall = { tool: "list_tickets", taken: () => taken.resolve() };
      const pending = call("tickets_list_tickets");
      await taken.promise;
      await live.restart();
      const out = await pending;
      expect(out.isError).toBeFalsy();
      expect(out.content).toContain("list_tickets done");
      expect(live.state.ran).toEqual(["list_tickets", "list_tickets"]);
    }, 30_000);

    test("empty at first and filled a moment later: the call has it listed again and runs", async () => {
      const live = liveServer({ json });
      const { listed, call } = await connected(live);
      live.state.tools = [];
      expect(await listed()).toEqual([]);
      live.state.tools = TOOLS;
      expect((await call("tickets_list_tickets")).isError).toBeFalsy();
    });

    test("down when the run starts and up when the tool is called: the call runs", async () => {
      const live = liveServer({ json });
      const { listed, call, id, fx } = await connected(live);
      await live.stop();
      expect(await listed()).toEqual([]);
      live.start();
      expect((await call("tickets_close_ticket")).isError).toBeFalsy();
      const [row] = await fx.db
        .select()
        .from(schema.connectorConnections)
        .where(eq(schema.connectorConnections.id, id));
      expect(row?.status).toBe("active");
    });

    test("a self-referencing schema and a broken one among good tools cost only the broken one", async () => {
      const live = liveServer({ json });
      live.state.tools = [
        ...TOOLS,
        { name: "itself", inputSchema: { type: "object", $ref: "#" } },
        { name: "text", inputSchema: { type: "string" } },
      ];
      const { listed, call, warnings } = await connected(live);
      expect(await listed()).toEqual(["tickets_close_ticket", "tickets_itself", "tickets_list_tickets"]);
      expect(warnings.some((w) => w.data?.tool === "text")).toBe(true);
      expect((await call("tickets_list_tickets")).isError).toBeFalsy();
    });
  });
}

describe("an event stream that ends without its answer", () => {
  const post = (id: number) => ({ method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call" }) });
  const stream = (text: string, end: "close" | "error") => {
    let sent = false;
    return new Response(
      new ReadableStream<Uint8Array>({
        pull(c) {
          if (!sent) {
            sent = true;
            c.enqueue(new TextEncoder().encode(text));
          } else if (end === "close") c.close();
          else c.error(Object.assign(new Error("aborted"), { code: "ECONNRESET" }));
        },
      }),
      { headers: { "content-type": "text/event-stream" } },
    );
  };
  const read = async (text: string, end: "close" | "error", init: RequestInit = post(7)) =>
    (await tolerantMcpFetch(async () => stream(text, end))("https://x.example.com/mcp", init)).text();
  const LOST = 'data: {"jsonrpc":"2.0","id":7,"error":{"code":-32000,"message":"Connection closed"}}';

  for (const end of ["close", "error"] as const) {
    test(`${end}: answered as a closed connection`, async () => {
      expect(await read(": ping\n\n", end)).toContain(LOST);
      // Cut in the middle of an event: the half is ended first.
      expect(await read('data: {"jsonrpc":"2.0","id":7,"res', end)).toContain(`\n\n${LOST}\n\n`);
    });
  }

  test("an answer that arrived, a stream that can be resumed and a plain GET are left alone", async () => {
    expect(await read('data: {"jsonrpc":"2.0","id":7,"result":{}}\n\n', "close")).not.toContain("Connection closed");
    expect(await read("id: 1\ndata:\n\n", "close")).not.toContain("Connection closed");
    expect(await read(": ping\n\n", "close", { method: "GET" })).not.toContain("Connection closed");
    await expect(read("id: 1\ndata:\n\n", "error")).rejects.toThrow();
  });

  test("our own side closing the session isn't a dropped connection", async () => {
    const closed = new AbortController();
    closed.abort();
    await expect(read(": ping\n\n", "error", { ...post(7), signal: closed.signal })).rejects.toThrow();
  });
});
