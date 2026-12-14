import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import {
  addChannelMember,
  bridgeToolsFor,
  caches,
  catalogList,
  createAgent,
  createChannel,
  createContextToolSource,
  createHistoryToolSource,
  createOrganization,
  DIRECT_TOOLS,
  describeTools,
  HISTORY_READ_TOOL,
  HISTORY_SEARCH_TOOL,
  type HistoryPageResult,
  insertMessage,
  invokeToolForRun,
  listSessions,
  openAgentDm,
  openDm,
  type RoutineBrief,
  type RunAuthority,
  reopenSession,
  searchTools,
  startSession,
  type ToolContext,
} from "../src";
import { isCore, RARE_TOOLS } from "../src/tools/directory";
import { toolKind, toolPolicy } from "../src/tools/run-policy";
import { addMember, addUser, type Fixture, setup } from "./fixtures";

/**
 * Built-in `history_search` and `history_read` tools, strict conversation-bound recall, reset boundaries,
 * HTML page extraction, work steps, and bounded paging in `read_conversation`
 * (docs/adr/doug-0092-history-recall-and-session-handoff.md).
 */

let f = undefined as unknown as Fixture;
afterEach(async () => {
  const open = f;
  f = undefined as unknown as Fixture;
  await open?.close();
});

async function makeRunContext(opts: {
  channelId: string;
  triggerMessageId: string;
  threadRootId?: string;
  agentId?: string;
  requesterUserId?: string;
  createdAt?: Date;
}): Promise<{ runId: string; ctx: ToolContext }> {
  const runId = Bun.randomUUIDv7();
  const agentId = opts.agentId ?? f.agent.id;
  await f.db.insert(schema.agentRuns).values({
    id: runId,
    orgId: f.org.id,
    agentId,
    channelId: opts.channelId,
    threadRootId: opts.threadRootId ?? opts.triggerMessageId,
    triggerMessageId: opts.triggerMessageId,
    trigger: "mention",
    hop: 1,
    status: "running",
    transcript: opts.requesterUserId ? { requesterUserId: opts.requesterUserId } : {},
    ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
  });
  return {
    runId,
    ctx: {
      db: f.db,
      orgId: f.org.id,
      agentId,
      runId,
      channelId: opts.channelId,
      threadRootId: opts.threadRootId ?? opts.triggerMessageId,
      triggerMessageId: opts.triggerMessageId,
    },
  };
}

async function callHistoryTool(
  name: "history_search" | "history_read",
  ctx: ToolContext,
  input: Record<string, unknown>,
) {
  const tools = await createHistoryToolSource().tools(ctx);
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`missing tool ${name}`);
  return tool.execute(input, ctx);
}

describe("history_search", () => {
  test("searches only the calling conversation with default 5, max 10, excerpt <= 400, output <= 8000, multi-term, phrases, cursor, after, and 0 model calls", async () => {
    f = await setup({ contextTools: true });
    const baseAt = Date.now() - 10 * 86_400_000;
    const inserted = [];
    for (let i = 0; i < 14; i++) {
      const m = await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        author:
          i % 2 === 0
            ? { type: "person", userId: f.owner.id }
            : { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
        body: `${"prefixo ".repeat(30)}relatório financeiro trimestral item-${i} "frase exata do fechamento" ${"sufixo ".repeat(40)}`,
        createdAt: new Date(baseAt + i * 3600_000),
      });
      inserted.push(m);
    }
    const trigger = inserted.at(-1);
    if (!trigger) throw new Error("missing trigger");
    const { ctx } = await makeRunContext({
      channelId: f.general.id,
      triggerMessageId: trigger.id,
      requesterUserId: f.owner.id,
    });

    const callsBefore = f.provider.calls.length;

    // Default limit = 5
    const page1 = await callHistoryTool("history_search", ctx, { query: "relatório trimestral" });
    expect(page1.isError).toBeUndefined();
    expect(page1.content.length).toBeLessThanOrEqual(8_000);
    const parsed1 = JSON.parse(page1.content) as HistoryPageResult;
    expect(parsed1.messages).toHaveLength(5);
    expect(typeof parsed1.nextCursor).toBe("string");
    for (const m of parsed1.messages) {
      expect(m.text.length).toBeLessThanOrEqual(400);
      expect(m.text.toLowerCase()).toContain("relatório");
    }

    // Cursor pagination + max limit = 10
    const page2 = await callHistoryTool("history_search", ctx, {
      query: "relatório trimestral",
      cursor: parsed1.nextCursor,
      limit: 10,
    });
    expect(page2.isError).toBeUndefined();
    const parsed2 = JSON.parse(page2.content) as HistoryPageResult;
    expect(parsed2.messages).toHaveLength(9);
    expect(parsed2.nextCursor).toBeNull();
    const ids1 = new Set(parsed1.messages.map((m) => m.messageId));
    for (const m of parsed2.messages) {
      expect(ids1.has(m.messageId)).toBe(false);
    }

    // Quoted phrase search
    const phraseRes = await callHistoryTool("history_search", ctx, {
      query: '"frase exata do fechamento" item-3',
    });
    expect(phraseRes.isError).toBeUndefined();
    const phraseParsed = JSON.parse(phraseRes.content) as HistoryPageResult;
    expect(phraseParsed.messages).toHaveLength(1);
    expect(phraseParsed.messages[0]?.messageId).toBe(inserted[3]?.id);

    // `after` filter (ISO timestamp)
    const cutoffIso = inserted[10]?.createdAt.toISOString();
    const afterRes = await callHistoryTool("history_search", ctx, {
      query: "relatório",
      after: cutoffIso,
      limit: 10,
    });
    expect(afterRes.isError).toBeUndefined();
    const afterParsed = JSON.parse(afterRes.content) as HistoryPageResult;
    expect(afterParsed.messages.map((m) => m.messageId)).toEqual([
      inserted[13]?.id ?? "",
      inserted[12]?.id ?? "",
      inserted[11]?.id ?? "",
      inserted[10]?.id ?? "",
    ]);

    // `after` relative window (`24h`)
    const recentMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "relatório urgente de hoje",
      createdAt: new Date(),
    });
    const relRes = await callHistoryTool("history_search", ctx, {
      query: "relatório",
      after: "24h",
    });
    const relParsed = JSON.parse(relRes.content) as HistoryPageResult;
    expect(relParsed.messages.map((m) => m.messageId)).toEqual([recentMsg.id]);

    // Zero model calls
    expect(f.provider.calls.length).toBe(callsBefore);
  });

  test("enforces serialized output cap <= 8,000 chars even with dense escape-heavy text", async () => {
    f = await setup();
    let lastId = "";
    for (let i = 0; i < 10; i++) {
      const m = await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        author: { type: "person", userId: f.owner.id },
        body: `alvo-${i} ${'\\"linha\\"\n\t'.repeat(200)}`,
      });
      lastId = m.id;
    }
    const { ctx } = await makeRunContext({
      channelId: f.general.id,
      triggerMessageId: lastId,
      requesterUserId: f.owner.id,
    });
    const res = await callHistoryTool("history_search", ctx, { query: "alvo", limit: 10 });
    expect(res.isError).toBeUndefined();
    expect(res.content.length).toBeLessThanOrEqual(8_000);
  });
});

describe("history_read", () => {
  test("reads recent messages (default 10, max 20, <= 16,000 chars), supports before cursor and messageId, and slices long messages via offset/nextOffset", async () => {
    f = await setup();
    const baseAt = Date.now() - 3600_000;
    const msgs = [];
    for (let i = 0; i < 25; i++) {
      const m = await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        author:
          i % 2 === 0
            ? { type: "person", userId: f.owner.id }
            : { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
        body: `mensagem sequencial ${i}`,
        createdAt: new Date(baseAt + i * 1000),
      });
      msgs.push(m);
    }
    const hugeBody = `INICIO-${"bloco-de-texto-longo-".repeat(900)}-FIM`;
    const hugeMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
      body: hugeBody,
      createdAt: new Date(baseAt + 30_000),
    });

    const { ctx } = await makeRunContext({
      channelId: f.general.id,
      triggerMessageId: hugeMsg.id,
      requesterUserId: f.owner.id,
    });
    const callsBefore = f.provider.calls.length;

    // Default limit = 10
    const recentRes = await callHistoryTool("history_read", ctx, {});
    expect(recentRes.isError).toBeUndefined();
    expect(recentRes.content.length).toBeLessThanOrEqual(16_000);
    const recent = JSON.parse(recentRes.content) as HistoryPageResult;
    expect(recent.messages.length).toBeLessThanOrEqual(10);
    expect(typeof recent.nextCursor).toBe("string");

    // Page backwards using `before` cursor
    const olderByCursor = JSON.parse(
      (await callHistoryTool("history_read", ctx, { before: recent.nextCursor, limit: 20 })).content,
    ) as HistoryPageResult;
    expect(olderByCursor.messages.length).toBeGreaterThan(0);
    const recentIds = new Set(recent.messages.map((m) => m.messageId));
    for (const m of olderByCursor.messages) {
      expect(recentIds.has(m.messageId)).toBe(false);
    }

    // Page backwards using raw `messageId` in `before` (returns messages older than pivot, newest-first)
    const pivotMsg = msgs[5];
    if (!pivotMsg) throw new Error("missing pivotMsg");
    const olderById = JSON.parse(
      (await callHistoryTool("history_read", ctx, { before: pivotMsg.id, limit: 10 })).content,
    ) as HistoryPageResult;
    expect(olderById.messages.map((m) => m.messageId)).toEqual(
      msgs
        .slice(0, 5)
        .reverse()
        .map((m) => m.id),
    );

    // Read huge message by `messageId` + `offset` / `nextOffset`
    let offset = 0;
    let reconstructed = "";
    let safety = 0;
    for (;;) {
      const partRes = await callHistoryTool("history_read", ctx, { messageId: hugeMsg.id, offset });
      expect(partRes.isError).toBeUndefined();
      expect(partRes.content.length).toBeLessThanOrEqual(16_000);
      const part = JSON.parse(partRes.content) as HistoryPageResult;
      expect(part.messages).toHaveLength(1);
      const item = part.messages[0];
      if (!item) throw new Error("missing item");
      reconstructed += item.text;
      if (item.nextOffset === null) break;
      expect(item.nextOffset).toBeGreaterThan(offset);
      offset = item.nextOffset;
      if (++safety > 10) throw new Error("too many offset slices");
    }
    expect(reconstructed).toBe(hugeBody);
    expect(safety).toBeGreaterThanOrEqual(1);

    // Rejects invalid argument combinations clearly
    const wrongCursorKey = await callHistoryTool("history_read", ctx, { cursor: "abc" });
    expect(wrongCursorKey.isError).toBe(true);
    expect(wrongCursorKey.content).toContain("before");
    expect((await callHistoryTool("history_read", ctx, { messageId: hugeMsg.id, before: pivotMsg.id })).isError).toBe(
      true,
    );
    expect((await callHistoryTool("history_read", ctx, { offset: 10 })).isError).toBe(true);
    expect((await callHistoryTool("history_read", ctx, { messageId: hugeMsg.id, workStepsOffset: 10 })).isError).toBe(
      true,
    );

    expect(f.provider.calls.length).toBe(callsBefore);
  });

  test("extracts HTML block visualPageText on messageId read, shows title + page hint in list mode, and falls back to source when script-only", async () => {
    f = await setup();
    const msgWithHtml = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
      body: "Aqui está o painel visual:",
      meta: {
        block: {
          title: "Painel de Receita",
          html: "<html><head><title>Hidden Head</title><style>body{color:red}</style></head><body><h1>Receita Q3</h1><p>R$ 1.250.000,00 &amp; crescendo</p><script>console.log('secret script')</script></body></html>",
        },
      },
    });

    const msgScriptOnly = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
      body: "Gráfico em canvas:",
      meta: {
        block: {
          title: "Canvas Chart",
          html: "<canvas id='chart'></canvas><script>drawChart([10, 20, 30])</script>",
        },
      },
    });

    const { ctx } = await makeRunContext({
      channelId: f.general.id,
      triggerMessageId: msgScriptOnly.id,
      requesterUserId: f.owner.id,
    });

    // List mode: shows title + page hint on `entry.page`, does not inline the extracted HTML body
    const listRes = JSON.parse((await callHistoryTool("history_read", ctx, { limit: 5 })).content) as HistoryPageResult;
    const listedHtml = listRes.messages.find((m) => m.messageId === msgWithHtml.id);
    expect(listedHtml?.text).toBe("Aqui está o painel visual:");
    expect(listedHtml?.page).toContain("Painel de Receita");
    expect(listedHtml?.page).toContain("history_read with this messageId");

    // messageId mode: extracts visible text without <script>/<style>/<head>
    const singleHtml = JSON.parse(
      (await callHistoryTool("history_read", ctx, { messageId: msgWithHtml.id })).content,
    ) as HistoryPageResult;
    expect(singleHtml.messages[0]?.text).toContain("Receita Q3");
    expect(singleHtml.messages[0]?.text).toContain("R$ 1.250.000,00 & crescendo");
    expect(singleHtml.messages[0]?.text).not.toContain("secret script");
    expect(singleHtml.messages[0]?.text).not.toContain("Hidden Head");

    // Script-only HTML block falls back to trimmed HTML source
    const singleScript = JSON.parse(
      (await callHistoryTool("history_read", ctx, { messageId: msgScriptOnly.id })).content,
    ) as HistoryPageResult;
    expect(singleScript.messages[0]?.text).toContain("drawChart([10, 20, 30])");
  });

  test("includeWorkSteps returns captured tool steps without raw reasoning or full tool results, redacts secrets, and paginates with workStepsOffset", async () => {
    f = await setup();
    const trigger = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "Roda o deploy",
    });
    const { runId, ctx } = await makeRunContext({
      channelId: f.general.id,
      triggerMessageId: trigger.id,
      requesterUserId: f.owner.id,
    });
    const reply = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId, hop: 1 },
      body: "Deploy concluído.",
    });

    // Insert model_call step with thinking (must NEVER appear), tool_call + tool_result with secret and huge output
    await f.db.insert(schema.agentRunSteps).values([
      {
        orgId: f.org.id,
        runId,
        seq: 1,
        kind: "model_call",
        data: { thinking: "PENSAMENTO SECRETO INTERNO QUE NUNCA DEVE VAZAR" },
      },
      {
        orgId: f.org.id,
        runId,
        seq: 2,
        kind: "tool_call",
        data: {
          toolUseId: "tc-1",
          name: "Bash",
          input: {
            command: "curl -H 'Authorization: Bearer ghp_1234567890abcdefghijklmnopqrstuvwx' https://api.example.com",
          },
        },
      },
      {
        orgId: f.org.id,
        runId,
        seq: 3,
        kind: "tool_result",
        data: {
          toolUseId: "tc-1",
          name: "Bash",
          isError: false,
          content: "CORPO COMPLETO GIGANTE DO TOOL RESULT QUE NAO DEVE ENTRAR",
        },
      },
      {
        orgId: f.org.id,
        runId,
        seq: 4,
        kind: "tool_call",
        data: { toolUseId: "tc-2", name: "deploy_service", input: { target: "prod-api" } },
      },
      {
        orgId: f.org.id,
        runId,
        seq: 5,
        kind: "tool_result",
        data: {
          toolUseId: "tc-2",
          name: "deploy_service",
          isError: true,
          content: "Falha de token sk-1234567890abcdefghijklmnopqrstuvwx na conexão\nSegunda linha ignorada",
        },
      },
    ]);

    const res1 = JSON.parse(
      (await callHistoryTool("history_read", ctx, { messageId: reply.id, includeWorkSteps: true })).content,
    ) as HistoryPageResult;
    const msg1 = res1.messages[0];
    if (!msg1) throw new Error("missing msg1");
    expect(msg1.workSteps).toBeDefined();
    expect(msg1.workSteps).not.toContain("PENSAMENTO SECRETO INTERNO");
    expect(msg1.workSteps).not.toContain("CORPO COMPLETO GIGANTE DO TOOL RESULT");
    expect(msg1.workSteps).not.toContain("ghp_1234567890");
    expect(msg1.workSteps).not.toContain("sk-1234567890");
    expect(msg1.workSteps).toContain("$ curl");
    expect(msg1.workSteps).toContain("tool deploy_service (failed)");
    expect(msg1.workSteps).toContain("Falha de token");
    expect(msg1.workSteps).not.toContain("Segunda linha ignorada");

    // Graceful degradation on a user message without agentRunId
    const userRes = JSON.parse(
      (await callHistoryTool("history_read", ctx, { messageId: trigger.id, includeWorkSteps: true })).content,
    ) as HistoryPageResult;
    expect(userRes.messages[0]?.workSteps).toBe("Captured work steps are unavailable.");
  });
});

describe("ownership & leak prevention matrix", () => {
  test("1. blocks reading or searching another channel or another thread in the same org", async () => {
    f = await setup();
    const otherChannel = await createChannel(f.db, f.owner.id, f.org.id, { name: "outro-canal", visibility: "public" });
    await addChannelMember(f.db, f.owner.id, f.org.id, otherChannel.id, { agentId: f.agent.id });
    const otherChannelMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: otherChannel.id,
      author: { type: "person", userId: f.owner.id },
      body: "segredo do outro canal",
    });

    const threadRootA = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "raiz thread A",
    });
    const threadReplyA = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: threadRootA.id,
      author: { type: "person", userId: f.owner.id },
      body: "resposta na thread A",
    });

    const threadRootB = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "raiz thread B",
    });
    const threadReplyB = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: threadRootB.id,
      author: { type: "person", userId: f.owner.id },
      body: "resposta na thread B",
    });

    // Calling from thread A
    const { ctx: ctxThreadA } = await makeRunContext({
      channelId: f.general.id,
      threadRootId: threadRootA.id,
      triggerMessageId: threadReplyA.id,
      requesterUserId: f.owner.id,
    });

    // Cannot read message from another channel
    expect((await callHistoryTool("history_read", ctxThreadA, { messageId: otherChannelMsg.id })).isError).toBe(true);
    // Cannot read message from thread B
    expect((await callHistoryTool("history_read", ctxThreadA, { messageId: threadReplyB.id })).isError).toBe(true);
    expect((await callHistoryTool("history_read", ctxThreadA, { before: threadReplyB.id })).isError).toBe(true);

    // Search in thread A never finds messages from otherChannel or thread B
    const searchA = JSON.parse(
      (await callHistoryTool("history_search", ctxThreadA, { query: "resposta" })).content,
    ) as HistoryPageResult;
    expect(searchA.messages.map((m) => m.messageId)).toEqual([threadReplyA.id]);
  });

  test("2. enforces strict multi-tenant isolation across org_id", async () => {
    f = await setup();
    const outsider = await addUser(f.db, "outsider");
    const { organization: org2, general: org2General } = await createOrganization(f.db, outsider.id, {
      name: "Outra Org",
    });
    const org2Msg = await insertMessage(f.db, {
      orgId: org2.id,
      channelId: org2General.id,
      author: { type: "person", userId: outsider.id },
      body: "segredo corporativo org2",
    });

    const org1Msg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "mensagem org1",
    });
    const { ctx } = await makeRunContext({
      channelId: f.general.id,
      triggerMessageId: org1Msg.id,
      requesterUserId: f.owner.id,
    });

    expect((await callHistoryTool("history_read", ctx, { messageId: org2Msg.id })).isError).toBe(true);
    expect((await callHistoryTool("history_read", ctx, { before: org2Msg.id })).isError).toBe(true);
    const searchRes = JSON.parse(
      (await callHistoryTool("history_search", ctx, { query: "corporativo" })).content,
    ) as HistoryPageResult;
    expect(searchRes.messages).toHaveLength(0);
  });

  test("3. blocks reading a DM the caller cannot read (even for an admin) and blocks a member removed from a private channel", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const caio = await addMember(f.db, f.org.id, "member", "caio");

    // Private DM between bia and the agent
    const biaDm = await openDm(f.db, bia.id, f.org.id, { agentId: f.agent.id });
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: biaDm.id,
      author: { type: "person", userId: bia.id },
      body: "meu salário privado é 15000",
    });
    const ownerAsk = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "quero ler o dm da bia",
    });

    // If a run in biaDm has triggerMessageId authored by f.owner (org owner/admin, NOT in biaDm), channelReaderSql blocks it!
    const { ctx: adminSnoopingCtx } = await makeRunContext({
      channelId: biaDm.id,
      triggerMessageId: ownerAsk.id,
      requesterUserId: f.owner.id,
    });
    expect((await callHistoryTool("history_read", adminSnoopingCtx, {})).isError).toBe(true);
    expect((await callHistoryTool("history_search", adminSnoopingCtx, { query: "salário" })).isError).toBe(true);

    // Private channel from which caio was removed
    const priv = await createChannel(f.db, f.owner.id, f.org.id, { name: "conselho", visibility: "private" });
    await addChannelMember(f.db, f.owner.id, f.org.id, priv.id, { agentId: f.agent.id });
    await addChannelMember(f.db, f.owner.id, f.org.id, priv.id, { userId: caio.id });
    const caioMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: priv.id,
      author: { type: "person", userId: caio.id },
      body: "ata confidencial do conselho",
    });
    // Remove caio from private channel
    await f.db
      .delete(schema.channelMembers)
      .where(
        and(
          eq(schema.channelMembers.orgId, f.org.id),
          eq(schema.channelMembers.channelId, priv.id),
          eq(schema.channelMembers.userId, caio.id),
        ),
      );
    const { ctx: removedMemberCtx } = await makeRunContext({
      channelId: priv.id,
      triggerMessageId: caioMsg.id,
      requesterUserId: caio.id,
    });
    expect((await callHistoryTool("history_read", removedMemberCtx, {})).isError).toBe(true);
    expect((await callHistoryTool("history_search", removedMemberCtx, { query: "confidencial" })).isError).toBe(true);
  });

  test("4. isolates agents-only DM by person (agentsDmReads): Person A never reads Person B's messages or work steps", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const otherAgent = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Ops", handle: "ops", role: "Ops", instructions: "Help.", credentialId: f.credential.id },
      { model: "claude-sonnet-5-5" },
    );
    const agentsDm = await openAgentDm(f.db, f.org.id, f.agent.id, otherAgent.id);

    // Run & message for owner (Person A)
    const msgOwnerAsk = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "pergunta da Ana",
    });
    const { runId: runOwner } = await makeRunContext({
      channelId: agentsDm.id,
      triggerMessageId: msgOwnerAsk.id,
      requesterUserId: f.owner.id,
    });
    const msgForOwner = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: agentsDm.id,
      author: { type: "agent", agentId: otherAgent.id, runId: runOwner, hop: 1 },
      body: "segredo-da-ana-no-dm-de-agentes",
    });

    // Run & message for bia (Person B)
    const msgBiaAsk = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: bia.id },
      body: "pergunta da Bia",
    });
    const { runId: runBia, ctx: ctxBia } = await makeRunContext({
      channelId: agentsDm.id,
      triggerMessageId: msgBiaAsk.id,
      requesterUserId: bia.id,
    });
    const msgForBia = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: agentsDm.id,
      author: { type: "agent", agentId: f.agent.id, runId: runBia, hop: 1 },
      body: "segredo-da-bia-no-dm-de-agentes",
    });

    // Bia's run in agentsDm can read Bia's message, but NEVER Ana's message
    const biaRead = JSON.parse((await callHistoryTool("history_read", ctxBia, {})).content) as HistoryPageResult;
    expect(biaRead.messages.map((m) => m.messageId)).toEqual([msgForBia.id]);
    expect((await callHistoryTool("history_read", ctxBia, { messageId: msgForOwner.id })).isError).toBe(true);

    const biaSearch = JSON.parse(
      (await callHistoryTool("history_search", ctxBia, { query: "segredo" })).content,
    ) as HistoryPageResult;
    expect(biaSearch.messages.map((m) => m.messageId)).toEqual([msgForBia.id]);
  });

  test("5. respects 'Nova sessão' (conversation_sessions) resets across history_search, history_read, and read_conversation, and restores spans on reopenSession", async () => {
    f = await setup({ contextTools: true });
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    const t0 = Date.now() - 120_000;

    const preMsg1 = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: f.owner.id },
      body: "código antigo 998811",
      createdAt: new Date(t0),
    });
    const preMsg2 = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
      body: "anotado código antigo 998811",
      createdAt: new Date(t0 + 1000),
    });

    // Cursor taken before the reset
    const { ctx: preCtx } = await makeRunContext({
      channelId: dm.id,
      triggerMessageId: preMsg2.id,
      requesterUserId: f.owner.id,
      createdAt: new Date(t0 + 2000),
    });
    const preRead = JSON.parse(
      (await callHistoryTool("history_read", preCtx, { limit: 1 })).content,
    ) as HistoryPageResult;
    expect(typeof preRead.nextCursor).toBe("string");

    // Start a new session ("Nova sessão")
    await startSession(f.db, f.owner.id, f.org.id, dm.id);
    await new Promise((r) => setTimeout(r, 25));

    const postMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: f.owner.id },
      body: "nova conversa limpa",
    });
    const { ctx: postCtx } = await makeRunContext({
      channelId: dm.id,
      triggerMessageId: postMsg.id,
      requesterUserId: f.owner.id,
    });

    // history_search cannot see pre-reset messages
    const postSearch = JSON.parse(
      (await callHistoryTool("history_search", postCtx, { query: "998811" })).content,
    ) as HistoryPageResult;
    expect(postSearch.messages).toHaveLength(0);

    // history_read cannot see pre-reset messages, even by explicit messageId or pre-reset cursor
    const postRead = JSON.parse((await callHistoryTool("history_read", postCtx, {})).content) as HistoryPageResult;
    expect(postRead.messages.map((m) => m.messageId)).toEqual([postMsg.id]);
    expect((await callHistoryTool("history_read", postCtx, { messageId: preMsg1.id })).isError).toBe(true);
    expect((await callHistoryTool("history_read", postCtx, { before: preRead.nextCursor })).isError).toBe(true);

    // read_conversation also respects the reset boundary
    const contextTools = await createContextToolSource(f.context).tools(postCtx);
    const readConv = contextTools.find((t) => t.name === "read_conversation");
    if (!readConv) throw new Error("missing read_conversation");
    const convRes = await readConv.execute({}, postCtx);
    expect(convRes.content).toContain("nova conversa limpa");
    expect(convRes.content).not.toContain("998811");
    expect((await readConv.execute({ message: preMsg1.id }, postCtx)).isError).toBe(true);

    // Reopen the first session (id = null): pre-reset messages are visible again, and post-reset span is excluded!
    await reopenSession(f.db, f.owner.id, f.org.id, dm.id, null);
    await new Promise((r) => setTimeout(r, 25));
    const reopenedMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: f.owner.id },
      body: "de volta à primeira sessão",
    });
    const { ctx: reopenedCtx } = await makeRunContext({
      channelId: dm.id,
      triggerMessageId: reopenedMsg.id,
      requesterUserId: f.owner.id,
    });
    const reopenedRead = JSON.parse(
      (await callHistoryTool("history_read", reopenedCtx, {})).content,
    ) as HistoryPageResult;
    expect(reopenedRead.messages.map((m) => m.messageId)).toEqual([reopenedMsg.id, preMsg2.id, preMsg1.id]);
    expect(await listSessions(f.db, f.owner.id, f.org.id, dm.id)).toHaveLength(3);
  });

  test("6. rejects tampered cursors, non-existent anchors, and query-swapped search cursors", async () => {
    f = await setup();
    const m1 = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "termo-alfa 1",
    });
    const m2 = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "termo-alfa 2",
    });
    const { ctx } = await makeRunContext({
      channelId: f.general.id,
      triggerMessageId: m2.id,
      requesterUserId: f.owner.id,
    });

    const s1 = JSON.parse(
      (await callHistoryTool("history_search", ctx, { query: "termo-alfa", limit: 1 })).content,
    ) as HistoryPageResult;
    expect(typeof s1.nextCursor).toBe("string");

    // Reusing cursor with a different query fails closed
    const swappedQuery = await callHistoryTool("history_search", ctx, {
      query: "outro-termo",
      cursor: s1.nextCursor,
    });
    expect(swappedQuery.isError).toBe(true);

    // Forged cursor with non-existent anchorMessageId fails closed
    const forged = Buffer.from(
      JSON.stringify({
        v: 1,
        scope: "channel",
        channelId: f.general.id,
        threadRootId: null,
        resetSessionId: null,
        anchorMessageId: "0193ffff-0000-7000-8000-999999999999",
      }),
      "utf8",
    ).toString("base64url");
    expect((await callHistoryTool("history_read", ctx, { before: forged })).isError).toBe(true);
    expect(m1.id).toBeDefined();
  });
});

describe("deferred registration, run policy, and read_conversation head+tail paging", () => {
  test("history_search and history_read are deferred (outside DIRECT_TOOLS, inside RARE_TOOLS), discoverable, and allowed by run-policy for person, unattended, and routine", async () => {
    f = await setup({ contextTools: true });
    expect(DIRECT_TOOLS.has(HISTORY_SEARCH_TOOL)).toBe(false);
    expect(DIRECT_TOOLS.has(HISTORY_READ_TOOL)).toBe(false);
    expect(RARE_TOOLS.has(HISTORY_SEARCH_TOOL)).toBe(true);
    expect(RARE_TOOLS.has(HISTORY_READ_TOOL)).toBe(true);

    // Run policy classifies both as read tools allowed across person, unattended, and routine
    const personAuth: RunAuthority = { kind: "person", personId: f.owner.id };
    const unattendedAuth: RunAuthority = { kind: "unattended", personId: null, reason: "agent" };
    const routineBrief: RoutineBrief = {
      routineId: "00000000-0000-4000-8000-000000000001",
      routineRunId: "00000000-0000-4000-8000-000000000002",
      name: "Rotina Diária",
      creatorUserId: f.owner.id,
      deliverTo: { channelId: f.general.id, threadId: null },
      access: "read",
      report: "when_new",
      trigger: "schedule",
      dueAt: new Date().toISOString(),
    };
    const routineAuth: RunAuthority = { kind: "routine", personId: null, brief: routineBrief };

    for (const name of [HISTORY_SEARCH_TOOL, HISTORY_READ_TOOL]) {
      const spec = { name, scope: "context:read", connectionId: null };
      expect(toolKind(spec)).toEqual({ kind: "read" });
      expect(toolPolicy(personAuth, spec)).toEqual({ action: "allow" });
      expect(toolPolicy(unattendedAuth, spec)).toEqual({ action: "allow" });
      expect(toolPolicy(routineAuth, spec)).toEqual({ action: "allow" });
    }

    const msg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "mensagem para catálogo diferido",
    });
    const { runId, ctx } = await makeRunContext({
      channelId: f.general.id,
      triggerMessageId: msg.id,
      requesterUserId: f.owner.id,
    });
    const rawTools = await createHistoryToolSource().tools(ctx);
    for (const t of rawTools) {
      expect(isCore(t)).toBe(false);
    }

    // cliSession catalog: hidden from direct list, discoverable via searchTools/describeTools and callable via tool_call
    const cliCatalog = catalogList(rawTools);
    expect(cliCatalog.map((t) => t.name)).not.toContain(HISTORY_READ_TOOL);
    expect(cliCatalog.map((t) => t.name)).not.toContain(HISTORY_SEARCH_TOOL);
    expect(searchTools(rawTools, { query: "history_read" }).map((t) => t.name)).toContain(HISTORY_READ_TOOL);
    expect(describeTools(rawTools, { names: [HISTORY_SEARCH_TOOL] })[0]).toMatchObject({
      name: HISTORY_SEARCH_TOOL,
      inputSchema: expect.any(Object),
    });

    await f.db.update(schema.agents).set({ cliSession: true }).where(eq(schema.agents.id, f.agent.id));
    caches.agents.clear();
    const bridgeId = { orgId: f.org.id, agentId: f.agent.id, runId, machineId: "" };
    const bridgeDeps = { db: f.db, pubsub: f.pubsub, tools: f.tools };
    const listed = await bridgeToolsFor(bridgeDeps, bridgeId);
    expect(listed.map((t) => t.name)).not.toContain(HISTORY_READ_TOOL);

    const calledCli = await invokeToolForRun(bridgeDeps, bridgeId, {
      id: "tc-hist-1",
      name: "tool_call",
      input: { name: "history_read", arguments: { limit: 1 } },
    });
    expect(calledCli.result.isError).toBeFalsy();
    expect(calledCli.result.content).toContain("mensagem para catálogo diferido");

    // Removing context:read scope from agentScopes blocks history_read
    await f.db
      .delete(schema.agentScopes)
      .where(and(eq(schema.agentScopes.orgId, f.org.id), eq(schema.agentScopes.agentId, f.agent.id)));
    caches.agents.clear();
    const blockedRes = await invokeToolForRun(bridgeDeps, bridgeId, {
      id: "tc-blocked-1",
      name: "tool_call",
      input: { name: "history_read", arguments: { limit: 1 } },
    });
    expect(blockedRes.result.isError).toBe(true);
  });

  test("read_conversation applies head+tail truncation with messageId and offset hint on long messages", async () => {
    f = await setup({ contextTools: true });
    const longBody = `COMECO_LONGO_${"🔥".repeat(900)}_FINAL_LONGO`;
    const m = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: longBody,
    });
    const { ctx } = await makeRunContext({
      channelId: f.general.id,
      triggerMessageId: m.id,
      requesterUserId: f.owner.id,
    });
    const tools = await createContextToolSource(f.context).tools(ctx);
    const readConv = tools.find((t) => t.name === "read_conversation");
    if (!readConv) throw new Error("missing read_conversation");
    const res = await readConv.execute({}, ctx);
    expect(res.isError).toBeUndefined();
    expect(res.content).toContain("COMECO_LONGO_");
    expect(res.content).toContain("_FINAL_LONGO");
    expect(res.content).toContain(`use history_read with messageId "${m.id}" and offset `);
  });
});
