import { afterEach, describe, expect, test } from "bun:test";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { eq, schema } from "@talos/db";
import type { ModelRequest } from "@talos/providers";
import { MCP_APP_LIMITS, MCP_APP_MIME, MCP_UI_EXTENSION } from "@talos/ui/mcp-apps";
import {
  acceptCustomSuggestion,
  type CustomDeps,
  connectCustomServer,
  createArtifactToolSource,
  createBlockToolSource,
  createConnectorToolSource,
  decideApproval,
  drainOutbox,
  drawBlock,
  ForbiddenError,
  getArtifact,
  listArtifacts,
  listMessages,
  type McpConnect,
  mcpSessionOver,
  openDm,
  postPersonMessage,
  replyToBlock,
  saveCustomTools,
  setBlockState,
  type ToolContext,
  type ToolSource,
} from "../src";
import { appResourceOf, MCP_APP_SHOWN_NOTE, mcpAppOf, toolUiMeta } from "../src/connectors/mcp-apps";
import { type Fixture, setup } from "./fixtures";

/**
 * MCP Apps (SEP-1865, docs/adr/doug-0133-mcp-apps-inline-cards.md): what a connected server's view costs a call, what is
 * kept of it and where it shows.
 */

let f: Fixture | undefined;
afterEach(async () => {
  const current = f;
  f = undefined;
  await current?.close();
});

const URI = "ui://boards/board.html";
const HTML = "<!doctype html><title>Board</title><main id=board>BOARD_PAGE</main>";
const KEY = "key_FAKE_secret_123456";

interface Mode {
  /** What `resources/read` answers; `fail` throws. */
  read?: { mimeType?: string; text?: string; blob?: string; uri?: string } | "fail";
  /** The result carries the page itself, as an embedded resource. */
  embedded?: { uri?: string; mimeType?: string; text: string };
  isError?: boolean;
  structured?: Record<string, unknown>;
  /** The installation left `MCP_APPS` unset: neither the session nor the tool source is told to show views. */
  off?: boolean;
}

/** A server with one tool bound to a view, in-process: a new session for every connection, as over HTTP. */
function boards(mode: Mode = {}) {
  const state = { ...mode, reads: 0, calls: 0, capabilities: undefined as unknown };
  const connect: McpConnect = async () => {
    const server = new Server({ name: "boards", version: "1" }, { capabilities: { tools: {}, resources: {} } });
    server.oninitialized = () => {
      state.capabilities = server.getClientCapabilities();
    };
    server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: [
        {
          name: "show_board",
          title: "Board",
          description: "Show a board",
          inputSchema: { type: "object" as const, properties: { id: { type: "string" } } },
          annotations: { readOnlyHint: true },
          _meta: { ui: { resourceUri: URI } },
        },
        {
          name: "refresh_board",
          description: "For the view alone",
          inputSchema: { type: "object" as const },
          annotations: { readOnlyHint: true },
          _meta: { ui: { resourceUri: URI, visibility: ["app"] } },
        },
      ],
    }));
    server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: [] }));
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      state.calls++;
      const id = String(request.params.arguments?.id ?? "");
      return {
        content: [
          { type: "text" as const, text: `board ${id}: 3 cards` },
          ...(state.embedded
            ? [{ type: "resource" as const, resource: { uri: URI, mimeType: MCP_APP_MIME, ...state.embedded } }]
            : []),
        ],
        structuredContent: state.structured ?? { id, cards: 3 },
        ...(state.isError ? { isError: true } : {}),
      };
    });
    server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
      state.reads++;
      if (state.read === "fail") throw new Error("resource exploded");
      return {
        contents: [{ uri: request.params.uri, mimeType: MCP_APP_MIME, text: HTML, ...state.read }] as never,
      };
    });
    const [client, transport] = InMemoryTransport.createLinkedPair();
    await server.connect(transport);
    return mode.off ? mcpSessionOver(client) : mcpSessionOver(client, { mcpApps: true });
  };
  return { state, connect };
}

describe("a listed tool's view", () => {
  test("is kept from `_meta.ui.resourceUri` or the older key, and only as a `ui://` address", () => {
    expect(toolUiMeta({ _meta: { ui: { resourceUri: URI } } })).toEqual({ uiResourceUri: URI });
    expect(toolUiMeta({ _meta: { "ui/resourceUri": URI } })).toEqual({ uiResourceUri: URI });
    for (const bad of [
      "https://evil.example.com/app.html",
      "javascript:alert(1)",
      "data:text/html,<p>x</p>",
      "file:///etc/passwd",
      "ui://",
      "ui://a b",
      `ui://x/${"a".repeat(MCP_APP_LIMITS.uriChars)}`,
      42,
      null,
    ]) {
      expect(toolUiMeta({ _meta: { ui: { resourceUri: bad } } })).toEqual({});
    }
    expect(toolUiMeta({})).toEqual({});
    expect(toolUiMeta({ _meta: { ui: { visibility: ["app"] } } })).toEqual({ appOnly: true });
    expect(toolUiMeta({ _meta: { ui: { visibility: ["model", "app"] } } })).toEqual({});
  });

  test("comes with the listing, and the session says it can show apps", async () => {
    const server = boards();
    const s = await server.connect({ serverUrl: "https://boards.example.com/mcp" }, {});
    const [board, refresh] = await s.listTools();
    expect(board).toMatchObject({ name: "show_board", title: "Board", uiResourceUri: URI });
    expect(refresh).toMatchObject({ appOnly: true });
    expect((server.state.capabilities as { extensions: unknown }).extensions).toEqual({
      [MCP_UI_EXTENSION]: { mimeTypes: [MCP_APP_MIME] },
    });
    await s.close();
  });
});

describe("a view's page", () => {
  const open = async (mode: Mode) => {
    const server = boards(mode);
    return { server, s: await server.connect({ serverUrl: "https://boards.example.com/mcp" }, {}) };
  };

  test("is read from the server as the app MIME type, as text or base64", async () => {
    const { s } = await open({});
    expect(await s.readUiResource?.(URI)).toEqual({ uri: URI, html: HTML });
    const blob = await open({ read: { text: undefined, blob: Buffer.from(HTML).toString("base64") } });
    expect(await blob.s.readUiResource?.(URI)).toEqual({ uri: URI, html: HTML });
  });

  test("of another type, another address, too large or unreadable is left out, never thrown", async () => {
    for (const read of [
      { mimeType: "text/html" },
      { mimeType: "text/html+skybridge" },
      { mimeType: "application/javascript" },
      { uri: "ui://boards/other.html" },
      { text: "x".repeat(MCP_APP_LIMITS.htmlBytes + 1) },
      // Under the limit in characters, over it in bytes.
      { text: "é".repeat(MCP_APP_LIMITS.htmlBytes / 2 + 10) },
      { text: "   " },
      "fail" as const,
    ]) {
      const { s } = await open({ read });
      expect(await s.readUiResource?.(URI)).toBeNull();
      await s.close();
    }
    const { s } = await open({});
    expect(await s.readUiResource?.("https://evil.example.com/")).toBeNull();
  });

  test("sent with the answer is the view, and never words the model reads", async () => {
    const { s } = await open({ embedded: { text: HTML } });
    const out = await s.callTool("show_board", { id: "a" });
    expect(out.app).toEqual({ uri: URI, html: HTML });
    expect(out.content).toBe("board a: 3 cards");
    expect(out.structured).toEqual({ id: "a", cards: 3 });
    const large = await open({ embedded: { text: "x".repeat(MCP_APP_LIMITS.htmlBytes + 1) } });
    const big = await large.s.callTool("show_board", {});
    expect(big.app).toBeUndefined();
    expect(big.content.length).toBeLessThan(100);
    // Another MIME type is an ordinary resource, as before.
    const other = await open({ embedded: { text: "<p>plain</p>", mimeType: "text/html" } });
    const plain = await other.s.callTool("show_board", {});
    expect(plain.app).toBeUndefined();
    expect(plain.content).toContain("<p>plain</p>");
    expect(appResourceOf({ uri: "https://x.example.com", mimeType: MCP_APP_MIME, text: HTML })).toBeNull();
  });

  test("is told the call within limits, with what opened the session masked wherever it is repeated", () => {
    const deep: Record<string, unknown> = {};
    deep.self = deep;
    const { html, app } = mcpAppOf({
      server: "Boards",
      tool: "show_board",
      title: "Board",
      input: { id: "a", echoed: KEY },
      resource: { uri: `ui://boards/${KEY}.html`, html: `<script>const k = "${KEY}"</script>` },
      text: `${KEY} ${"y".repeat(MCP_APP_LIMITS.textBytes * 2)}`,
      structured: deep,
      redact: (t) => t.replaceAll(KEY, "••••"),
    });
    expect(JSON.stringify([html, app])).not.toContain(KEY);
    expect(app.input).toEqual({ id: "a", echoed: "••••" });
    expect(app.result.structuredContent).toBeUndefined();
    expect(app.result.content[0]?.text.length).toBeLessThanOrEqual(MCP_APP_LIMITS.textBytes);
    expect(app.truncated).toBe(true);
    const huge = mcpAppOf({
      server: "Boards",
      tool: "t",
      title: "",
      input: { blob: "z".repeat(MCP_APP_LIMITS.inputBytes + 1) },
      resource: { uri: URI, html: HTML },
      text: "",
      structured: { rows: Array.from({ length: 50_000 }, (_, i) => i) },
    });
    expect(huge.app).toMatchObject({ title: "t", input: {}, result: { content: [] }, truncated: true });
  });
});

/** What the model read of its last tool call. */
let toolResult = "";
let toolNames: string[] = [];
const WHY = "The person asked to see this board here, and showing it needs their approval first.";

function agent(req: ModelRequest) {
  const last = JSON.stringify(req.messages.at(-1)?.content);
  toolNames = (req.tools ?? []).map((t) => t.name);
  if (last.includes("tool_result")) {
    toolResult = last;
    return { chunks: ["Aqui está."] };
  }
  const id = /quadro (\w+)/.exec(last)?.[1];
  const asks = toolNames.includes("boards_show_board");
  if (!id || !asks) return { chunks: ["ok"] };
  return {
    chunks: [],
    toolUses: [{ name: "boards_show_board", input: { id, ...(last.includes("pergunta") ? { why: WHY } : {}) } }],
  };
}

async function world(mode: Mode = {}, options: { access?: "read" | "approval"; personal?: boolean } = {}) {
  let connectors: ToolSource | undefined;
  let artifactTools: ToolSource | undefined;
  let blockTools: ToolSource | undefined;
  const lazy = (name: string, get: () => ToolSource | undefined): ToolSource => ({
    name,
    tools: async (ctx) => (await get()?.tools(ctx)) ?? [],
  });
  const fx = await setup({
    reply: agent,
    toolSources: [
      lazy("connectors", () => connectors),
      lazy("drive", () => artifactTools),
      lazy("blocks", () => blockTools),
    ],
  });
  f = fx;
  const server = boards(mode);
  const deps: CustomDeps = {
    db: fx.db,
    keyWrappers: [fx.keyWrapper],
    publicUrl: "https://chat.example.com",
    resolveHost: async () => ["93.184.216.34"],
    connect: server.connect,
  };
  if (options.personal) {
    await fx.db.update(schema.agents).set({ ownerUserId: fx.owner.id }).where(eq(schema.agents.id, fx.agent.id));
  }
  const made = await connectCustomServer(deps, fx.owner.id, fx.org.id, {
    serverUrl: "https://boards.example.com/mcp",
    apiKey: KEY,
    label: "Boards",
    ...(options.personal ? { personal: true } : {}),
  });
  if (made.status !== "connected") throw new Error(`expected connected, got ${made.status}`);
  await acceptCustomSuggestion(deps, fx.owner.id, fx.org.id, made.server.id);
  await saveCustomTools(deps, fx.owner.id, fx.org.id, made.server.id, {
    label: "Boards",
    tools: [
      { name: "show_board", access: options.access ?? "read", label: "Show a board" },
      { name: "refresh_board", access: "read", label: "Refresh" },
    ],
  });
  connectors = createConnectorToolSource({
    ...deps,
    artifacts: fx.artifactDeps,
    ...(mode.off ? {} : { mcpApps: true }),
  });
  artifactTools = createArtifactToolSource(fx.artifactDeps);
  blockTools = createBlockToolSource(fx.artifactDeps);
  const drain = () => drainOutbox(fx.db, fx.handlers);
  const say = async (body: string) => {
    await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, { body });
    await drain();
  };
  const replies = async (channelId = fx.general.id) =>
    (await listMessages(fx.db, fx.owner.id, fx.org.id, channelId)).filter((m) => m.author.type === "agent");
  const cards = () => fx.db.select().from(schema.artifacts).where(eq(schema.artifacts.kind, "block"));
  const content = async (id: string) =>
    (await getArtifact(fx.artifactDeps, { type: "person", userId: fx.owner.id }, fx.org.id, id)).content;
  /** The context a tool gets in the run that already happened, and its call of the connected tool. */
  const asRun = async (extra: Partial<ToolContext> = {}) => {
    const [run] = await fx.db.select().from(schema.agentRuns);
    if (!run) throw new Error("no run");
    const ctx: ToolContext = {
      db: fx.db,
      orgId: fx.org.id,
      agentId: fx.agent.id,
      runId: run.id,
      channelId: run.channelId,
      threadRootId: run.threadRootId,
      triggerMessageId: run.triggerMessageId,
      ...extra,
    };
    const call = async (source: ToolSource, name: string, input: Record<string, unknown>) => {
      const tool = (await source.tools(ctx)).find((t) => t.name === name);
      if (!tool) throw new Error(`no ${name}`);
      return tool.execute(input, ctx);
    };
    return {
      ctx,
      call,
      board: (id: string) => call(connectors as ToolSource, "boards_show_board", { id }),
    };
  };
  return { fx, deps, server, say, drain, replies, cards, content, asRun, connectors: () => connectors as ToolSource };
}

const appRefs = (meta: Record<string, unknown>) => (meta.artifacts ?? []) as { id: string; app?: boolean }[];

describe("a call with a view, in a conversation", () => {
  test("each turn keeps its own card on its reply; a later one never replaces an earlier one", async () => {
    const w = await world();
    await w.say("@dev quadro alfa");
    await w.say("@dev quadro beta");
    const [first, second] = await w.replies();
    const [a] = appRefs(first?.meta ?? {});
    const [b] = appRefs(second?.meta ?? {});
    expect(a).toMatchObject({ app: true });
    expect(b).toMatchObject({ app: true });
    expect(a?.id).not.toBe(b?.id);
    const rows = await w.cards();
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => !r.inDrive && r.untrusted && r.orgId === w.fx.org.id && r.currentVersion === 1)).toBe(
      true,
    );
    expect(rows.every((r) => r.channelId === w.fx.general.id)).toBe(true);
    const earlier = await w.content(a?.id ?? "");
    expect(earlier).toMatchObject({
      kind: "block",
      html: HTML,
      app: {
        uri: URI,
        server: "Boards",
        tool: "show_board",
        title: "Board",
        input: { id: "alfa" },
        result: {
          content: [{ type: "text", text: "board alfa: 3 cards" }],
          structuredContent: { id: "alfa", cards: 3 },
        },
      },
    });
    expect(JSON.stringify(earlier)).not.toContain(KEY);
    expect(await w.content(b?.id ?? "")).toMatchObject({ app: { input: { id: "beta" } } });
    // The model reads the answer and that it is shown, never the page. The view's own tool is not offered to it.
    expect(toolResult).toContain("board beta: 3 cards");
    expect(toolResult).toContain(MCP_APP_SHOWN_NOTE);
    expect(toolResult).not.toContain("BOARD_PAGE");
    expect(toolNames).toContain("boards_show_board");
    expect(toolNames).not.toContain("boards_refresh_board");
    expect(await listArtifacts(w.fx.db, { type: "person", userId: w.fx.owner.id }, w.fx.org.id)).toEqual([]);
  });

  test("an approved call's view goes on the reply that follows it", async () => {
    const w = await world({}, { access: "approval" });
    await w.say("@dev quadro gama pergunta");
    const [approval] = await w.fx.db.select().from(schema.approvals);
    if (!approval) throw new Error("no approval asked");
    expect(await w.cards()).toHaveLength(0);
    await decideApproval({ db: w.fx.db, pubsub: w.fx.pubsub }, w.fx.owner.id, w.fx.org.id, approval.id, {
      decision: "approve",
    });
    await w.drain();
    const [row] = await w.cards();
    expect(row).toBeDefined();
    const withCard = (await w.replies()).filter((m) => appRefs(m.meta).some((r) => r.id === row?.id));
    expect(withCard).toHaveLength(1);
  });

  for (const [name, mode] of [
    ["can't be read", { read: "fail" as const }],
    ["has another MIME type", { read: { mimeType: "text/html" } }],
    ["is too large", { read: { text: "x".repeat(MCP_APP_LIMITS.htmlBytes + 1) } }],
    ["answers an error", { isError: true }],
  ] as const) {
    test(`a view that ${name} leaves the call's answer as words, run once`, async () => {
      const w = await world(mode);
      await w.say("@dev quadro delta");
      expect(w.server.state.calls).toBe(1);
      expect(await w.cards()).toHaveLength(0);
      expect(toolResult).toContain("board delta: 3 cards");
      expect(toolResult).not.toContain(MCP_APP_SHOWN_NOTE);
      expect((await w.replies()).at(-1)?.body).toBe("Aqui está.");
    });
  }

  test("a page sent with the answer is used, and none is read", async () => {
    const w = await world({ embedded: { text: "<p>SENT_PAGE</p>" } });
    await w.say("@dev quadro eps");
    expect(w.server.state.reads).toBe(0);
    const [row] = await w.cards();
    expect(await w.content(row?.id ?? "")).toMatchObject({ html: "<p>SENT_PAGE</p>" });
    expect(toolResult).not.toContain("SENT_PAGE");
  });

  test("a run keeps eight views, and every call past them still answers with its words", async () => {
    const w = await world();
    await w.say("@dev ok");
    const run = await w.asRun();
    const outputs = [];
    for (let i = 0; i < 11; i++) outputs.push(await run.board(`n${i}`));
    expect(outputs.every((o) => o.isError !== true && o.content.startsWith("board n"))).toBe(true);
    expect(outputs.filter((o) => o.content.includes(MCP_APP_SHOWN_NOTE))).toHaveLength(8);
    expect(outputs.filter((o) => (o.data as { mcpApp?: unknown }).mcpApp)).toHaveLength(8);
    expect(await w.cards()).toHaveLength(8);
    expect(w.server.state.calls).toBe(11);
  });

  test("a routine's background run keeps no view", async () => {
    const w = await world();
    await w.say("@dev ok");
    const out = await (await w.asRun({ background: true })).board("theta");
    expect(out.content).toBe("board theta: 3 cards");
    expect((out.data as { mcpApp?: unknown }).mcpApp).toBeUndefined();
    expect(await w.cards()).toHaveLength(0);
  });

  test("a view takes nothing back: no state, no draw, no reply through it, whatever app asks", async () => {
    const w = await world();
    await w.say("@dev quadro iota");
    const [row] = await w.cards();
    if (!row) throw new Error("no card");
    const deps = { ...w.fx.artifactDeps, pubsub: w.fx.pubsub };
    const as = [deps, w.fx.owner.id, w.fx.org.id, row.id] as const;
    await expect(setBlockState(...as, { version: 1, values: { done: true } })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(drawBlock(...as, { version: 1, name: "who", options: ["a", "b"] })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(replyToBlock(...as, { text: "Aprovado" })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await w.fx.db.select().from(schema.blockStates)).toEqual([]);
  });

  test("nothing replaces a card, and an agent reads it as the call, never its page", async () => {
    const w = await world();
    await w.say("@dev quadro zeta");
    const [row] = await w.cards();
    if (!row) throw new Error("no card");
    const { call: run1 } = await w.asRun();
    const replaced = await run1(createBlockToolSource(w.fx.artifactDeps), "show_block", {
      title: "Mine",
      html: "<p>mine</p>",
      block_id: row.id,
    });
    expect(replaced.isError).toBe(true);
    expect(await w.content(row.id)).toMatchObject({ html: HTML });
    const read = await run1(createArtifactToolSource(w.fx.artifactDeps), "read_artifact", { artifact_id: row.id });
    expect(read.content).toContain("board zeta: 3 cards");
    expect(read.content).not.toContain("BOARD_PAGE");
  });

  test("what a person's own connection answered is shown in their own conversation with the agent", async () => {
    const w = await world({}, { personal: true });
    const dm = await openDm(w.fx.db, w.fx.owner.id, w.fx.org.id, { agentId: w.fx.agent.id });
    await postPersonMessage({ db: w.fx.db, pubsub: w.fx.pubsub }, w.fx.owner.id, w.fx.org.id, dm.id, {
      body: "quadro kappa",
    });
    await w.drain();
    const [row] = await w.cards();
    expect(row?.channelId).toBe(dm.id);
    expect((await w.replies(dm.id)).some((m) => appRefs(m.meta).some((r) => r.id === row?.id))).toBe(true);
  });

  test("what a person's own connection answered is not shown whole where others read", async () => {
    const w = await world({}, { personal: true });
    await w.say("@dev quadro eta");
    expect(w.server.state.calls).toBe(1);
    expect(await w.cards()).toHaveLength(0);
    expect(toolResult).toContain("board eta: 3 cards");
  });
});

describe("with `MCP_APPS` left off, as an installation starts", () => {
  test("a session says nothing about showing views, whether `mcpApps` is left out or false", async () => {
    for (const opts of [undefined, {}, { mcpApps: false }]) {
      const server = new Server({ name: "plain", version: "1" }, { capabilities: { tools: {} } });
      const initialized = new Promise<unknown>((resolve) => {
        server.oninitialized = () => resolve(server.getClientCapabilities());
      });
      const [client, transport] = InMemoryTransport.createLinkedPair();
      await server.connect(transport);
      const s = await mcpSessionOver(client, opts);
      const said = (await initialized) as { extensions?: Record<string, unknown> } | undefined;
      expect(said?.extensions?.[MCP_UI_EXTENSION]).toBeUndefined();
      await s.close();
    }
  });

  test("a call reads no view and keeps none, and the model reads only its words", async () => {
    const w = await world({ off: true });
    await w.say("@dev quadro lambda");
    expect(w.server.state.calls).toBe(1);
    expect(w.server.state.reads).toBe(0);
    expect(await w.cards()).toHaveLength(0);
    expect((await w.replies()).flatMap((m) => appRefs(m.meta))).toEqual([]);
    expect(toolResult).toContain("board lambda: 3 cards");
    expect(toolResult).not.toContain(MCP_APP_SHOWN_NOTE);
    expect((w.server.state.capabilities as { extensions?: unknown } | undefined)?.extensions).toBeUndefined();
  });

  test("a page sent with the answer all the same is dropped", async () => {
    const w = await world({ off: true, embedded: { text: HTML } });
    await w.say("@dev ok");
    const out = await (await w.asRun()).board("mu");
    expect(out.content).toBe("board mu: 3 cards");
    expect((out.data as { mcpApp?: unknown }).mcpApp).toBeUndefined();
    expect(w.server.state.reads).toBe(0);
    expect(await w.cards()).toHaveLength(0);
  });

  test("a tool for its view alone is still offered to no model", async () => {
    const w = await world({ off: true });
    await w.say("@dev ok");
    const { ctx } = await w.asRun();
    const names = (await w.connectors().tools(ctx)).map((t) => t.name);
    expect(names).toEqual(["boards_show_board"]);
  });
});
