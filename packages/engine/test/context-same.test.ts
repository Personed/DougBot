import { afterEach, expect, test } from "bun:test";
import { asc, schema } from "@talos/db";
import type { EmbeddingProvider } from "@talos/providers";
import { createFakeEmbeddings } from "@talos/providers/testing";
import {
  createApiKeyConnection,
  createConnectorToolSource,
  createJobHandlers,
  drainOutbox,
  enableCaches,
  indexSource,
  insertContextItem,
  shareListingReads,
  type ToolSource,
} from "../src";
import { cliAgent, post, scriptedCli, statusOf } from "./cli-session-fixtures";
import { fakeGithubMcp } from "./fake-mcp";
import { type Fixture, setup } from "./fixtures";

/**
 * The per-process caches and the reads one listing of tools shares (`tools/listing-memo.ts`) make a run's context
 * stage cheaper, never different: the same conversation builds the same prompt, tools and transcript, byte for byte,
 * with them on as with every read made apart.
 */

let f: Fixture | undefined;
afterEach(async () => {
  enableCaches(false);
  shareListingReads(true);
  await f?.close();
  f = undefined;
});

/** Ids, times and hashes differ from one database to the next; nothing else may. */
const same = (v: unknown) =>
  JSON.stringify(v, null, 1)
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>")
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, "<t>")
    .replace(/"[0-9a-f]{64}"/g, '"<hash>"')
    .replace(/"gapMs": \d+/g, '"gapMs": 0')
    .replace(/\d{1,2}:\d{2} for ana/g, "<hh:mm> for ana");

/** What a slow network costs each call in `slow` conversations: a connector's listing, a query's embedding. */
const NETWORK_MS = 300;

async function conversation(fast: boolean, slow = false) {
  // A connected server that takes `NETWORK_MS` to list its tools, and embeddings that take as long (ADR 0017).
  let connectors: ToolSource | undefined;
  const lazy: ToolSource = {
    name: "connectors",
    tools: (ctx) => connectors?.tools(ctx) ?? Promise.resolve([]),
    reload: (ctx, names) => connectors?.reload?.(ctx, names) ?? Promise.resolve({ reloaded: false, problems: [] }),
  };
  const fake = createFakeEmbeddings();
  const started = performance.now();
  const connectSpans: { start: number; end: number }[] = [];
  const embeddingSpans: { start: number; end: number; texts: string[] }[] = [];
  const embeddings: EmbeddingProvider = {
    id: "slow",
    model: fake.model,
    embed: async (texts, options) => {
      const start = performance.now() - started;
      await Bun.sleep(NETWORK_MS);
      const result = await fake.embed(texts, options);
      embeddingSpans.push({ start, end: performance.now() - started, texts: [...texts] });
      return result;
    },
  };
  f = await setup({
    ...(slow ? { toolSources: [lazy], embeddings: { provider: embeddings, kinds: ["context_item"] } } : {}),
    rightHand: true,
    contextTools: true,
    askUser: true,
    permissionTools: true,
    askAgent: true,
    react: true,
    sayNow: true,
    followUps: true,
    artifactTools: true,
    blockTools: true,
    chatTools: true,
    issueTools: true,
    calendarTools: true,
    skillTools: true,
    scheduleTools: true,
    wikiTools: true,
    machines: true,
    workTools: true,
    toolsOnDemand: true,
  });
  await cliAgent(f);
  const fx = f;
  if (slow) {
    const mcp = fakeGithubMcp();
    const deps = { db: fx.db, keyWrappers: [fx.keyWrapper], publicUrl: "https://chat.example.com" };
    await createApiKeyConnection(deps, fx.owner.id, fx.org.id, { connector: "github", apiKey: "ghp_FAKE_123456" });
    connectors = createConnectorToolSource({
      ...deps,
      connect: async (c, headers) => {
        const start = performance.now() - started;
        await Bun.sleep(NETWORK_MS);
        const session = await mcp.connect(c, headers);
        connectSpans.push({ start, end: performance.now() - started });
        return session;
      },
    });
    const item = await insertContextItem(fx.db, {
      orgId: fx.org.id,
      kind: "fact",
      scopeType: "agent",
      scopeId: fx.agent.id,
      agentId: fx.agent.id,
      channelIds: [fx.general.id],
      title: "Relatório de vendas",
      content: "O relatório de vendas sai da planilha Vendas 2026, aba Resumo.",
      evidence: [{ type: "self", ref: fx.agent.id, agentId: fx.agent.id, at: new Date().toISOString() }],
      createdByKind: "agent",
      createdById: fx.agent.id,
    });
    await indexSource(fx.context, { orgId: fx.org.id, kind: "context_item", sourceId: item.id });
  }
  enableCaches(fast);
  shareListingReads(fast);
  const { brain, seen } = scriptedCli(() => [
    { type: "usage", input: 40, output: 5, source: "plan", model: "claude-sonnet-5-5" },
    { type: "done", text: "ok" },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const first = await post(f, "@dev oi, pode olhar o relatório de vendas?");
  await drainOutbox(f.db, handlers);
  for (let i = 0; i < 3; i++) {
    // A routine sends the same brief every time: in a slow conversation, the same words come back.
    await post(
      f,
      slow ? "@dev oi, pode olhar o relatório de vendas?" : `@dev mais uma coisa ${i}`,
      i % 2 ? first.id : undefined,
    );
    await drainOutbox(f.db, handlers);
  }
  const runs = await f.db.select().from(schema.agentRuns).orderBy(asc(schema.agentRuns.createdAt));
  const out = same({
    turns: seen.map((t) => ({ system: t.system, thisTurn: t.thisTurn, tools: t.tools })),
    runs: runs.map((r) => {
      const t = (r.transcript ?? {}) as Record<string, unknown>;
      return { status: r.status, system: t.system, messages: t.messages, toolGroups: t.toolGroups };
    }),
  });
  enableCaches(false);
  await f.close();
  f = undefined;
  return { out, turns: seen.length, connectSpans, embeddingSpans };
}

test("a run's context comes out the same, byte for byte, with the caches and shared reads on as with them off", async () => {
  const apart = await conversation(false);
  const shared = await conversation(true);
  expect(apart.turns).toBe(4);
  expect(shared.out).toBe(apart.out);
});

test("with a slow connector and slow embeddings, warm caches build the same context, and the stage doesn't wait twice", async () => {
  const apart = await conversation(false, true);
  const warm = await conversation(true, true);
  expect(apart.turns).toBe(4);
  expect(warm.out).toBe(apart.out);
  // The listing's tools and the memory reach the prompt, both ways.
  expect(apart.out).toContain("github_pull_request_read");
  expect(apart.out).toContain("Vendas 2026");

  // The first connector listing and the first memory embedding overlap: neither waits for the other's network.
  const query = "@dev oi, pode olhar o relatório de vendas?";
  const embeddedQuery = (run: typeof warm) =>
    run.embeddingSpans.filter((span) => span.texts.length === 1 && span.texts[0] === query);
  const firstQuery = embeddedQuery(warm)[0];
  const firstConnect = warm.connectSpans[0];
  if (!firstQuery || !firstConnect)
    throw new Error("the first run did not list tools while embedding its memory query");
  expect(firstQuery.start).toBeLessThan(firstConnect.end);
  expect(firstConnect.start).toBeLessThan(firstQuery.end);

  // The warm conversation embeds that same brief once; without the vector cache, every one of the four runs does.
  expect(embeddedQuery(warm)).toHaveLength(1);
  expect(embeddedQuery(apart)).toHaveLength(4);
}, 60_000);
