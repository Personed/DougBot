import { afterEach, describe, expect, test } from "bun:test";
import { createFakeWhatsAppGateway } from "@dougbot/adapters";
import { eq, schema } from "@dougbot/db";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  type ApprovalEdits,
  actionHash,
  COMPOSIO_EXECUTOR,
  type ConnectorDeps,
  type CustomDeps,
  connectCustomServer,
  createApiKeyConnection,
  createConnectorToolSource,
  createNativeConnectorToolSource,
  createScheduleToolSource,
  createToolGateway,
  createWhatsAppAccount,
  createWhatsAppToolSource,
  decideApproval,
  getApproval,
  handleWhatsAppEvent,
  insertMessage,
  isOutboundMessageTool,
  listApprovals,
  type McpConnect,
  mcpSessionOver,
  operatorAudit,
  type RoutineBrief,
  RUN_APPROVED_ACTION,
  saveCustomTools,
  type ToolContext,
  type ToolGateway,
  updateMailAccount,
  updateWhatsAppAccount,
  type WhatsAppAgentDeps,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { giveMail, imapAccount, type MailFixture, mailSetup, runContext } from "./mail-fixtures";

/** An approver's edits to an outbound message (docs/adr/doug-0131-editable-approval-drafts.md). */

let m: MailFixture | undefined;
let f: Fixture | undefined;
afterEach(async () => {
  await m?.f.close();
  await f?.close();
  m = undefined;
  f = undefined;
});

const WHY = "The customer is waiting for this answer, so sending it closes their question.";
let calls = 0;

async function ask(tools: ToolGateway, ctx: ToolContext, name: string, input: Record<string, unknown>) {
  const r = await tools.invoke(ctx, { toolUseId: `tu_${++calls}`, name, input: { ...input, why: WHY } });
  if (r.type !== "approval") throw new Error(`expected an approval, got ${JSON.stringify(r)}`);
  return r.approval;
}

const deps = (fx: Fixture) => ({ db: fx.db, pubsub: fx.pubsub });
const row = async (fx: Fixture, id: string) => {
  const [a] = await fx.db.select().from(schema.approvals).where(eq(schema.approvals.id, id));
  if (!a) throw new Error("no approval");
  return a;
};
const view = (fx: Fixture, id: string) => getApproval(fx.db, fx.owner.id, fx.org.id, id);
const approve = (fx: Fixture, id: string, edits: unknown) =>
  decideApproval(deps(fx), fx.owner.id, fx.org.id, id, { decision: "approve", edits: edits as ApprovalEdits });

/** Refused with `code`, and the request still waits exactly as it was asked. */
async function refusedEdit(fx: Fixture, id: string, edits: unknown, code: string) {
  const before = await row(fx, id);
  await expect(approve(fx, id, edits)).rejects.toMatchObject({ code });
  expect(await row(fx, id)).toEqual(before);
}

async function mail() {
  m = await mailSetup();
  const account = await imapAccount(m);
  await updateMailAccount(m.deps, m.f.owner.id, m.f.org.id, account.id, { aliases: ["hello@example.com"] });
  await giveMail(m, account.id, "read_write", { allowedRecipients: ["@acme.com", "@client.com"] }, true);
  return { box: m.box, tools: m.tools, fx: m.f, account, ctx: await runContext(m.f) };
}

describe("a mailbox's emails", () => {
  test("subject, text, Bcc and From are edited, hashed again and sent as edited", async () => {
    const { box, tools, fx, ctx } = await mail();
    const asked = await ask(tools, ctx, "mail_support_send", {
      to: ["ana@acme.com"],
      subject: "Hi",
      body: "Hello there",
    });
    expect((await view(fx, asked.id)).editableDraft).toEqual({
      subject: { value: "Hi", maxLength: 500, required: true },
      body: { value: "Hello there", maxLength: 100_000, required: true },
      bcc: { value: [], max: 50 },
      from: { value: "support@example.com", options: ["support@example.com", "hello@example.com"] },
    });

    const long = `Dear Ana,\r\n${"A line of the longer answer. ".repeat(80)}`;
    const text = long.replace("\r\n", "\n");
    const decided = await approve(fx, asked.id, {
      subject: "Your order",
      body: long,
      bcc: ["Boss@Acme.com", "boss@acme.com"],
      from: "hello@example.com",
    });
    expect(decided.status).toBe("approved");
    expect(decided.title).toBe('Send email to ana@acme.com, boss@acme.com: "Your order"');
    expect(decided.email).toMatchObject({
      from: "hello@example.com",
      to: ["ana@acme.com"],
      bcc: ["boss@acme.com"],
      subject: "Your order",
    });
    expect(decided.editableDraft).toBeNull();

    const stored = await row(fx, asked.id);
    expect(stored.params).toEqual({
      to: ["ana@acme.com"],
      subject: "Your order",
      body: text,
      bcc: ["boss@acme.com"],
      from: "hello@example.com",
    });
    expect(stored.actionHash).not.toBe(asked.actionHash);
    expect(stored.actionHash).toBe(
      actionHash({ tool: stored.tool, scope: stored.scope, connectionId: stored.connectionId, params: stored.params }),
    );

    // The audit says which fields the approver changed, never what they now say.
    const [audit] = await fx.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "approval.approved"));
    expect(audit?.details.edited).toEqual(["from", "subject", "body", "bcc"]);
    expect(JSON.stringify(audit?.details)).not.toContain("A line of the longer answer");
    // Nor does the Operator API's reading of the log carry a word of the message.
    const operator = JSON.stringify(await operatorAudit(fx.db, fx.org.id, { limit: 100 }));
    expect(operator).toContain("approval.approved");
    for (const words of ["Your order", "A line of the longer answer", "boss@acme.com"]) {
      expect(operator).not.toContain(words);
    }

    const out = await tools.executeApproved(ctx, stored);
    expect(out.isError).toBeUndefined();
    expect(box.state.sent).toEqual([
      { from: "hello@example.com", to: ["ana@acme.com"], cc: [], bcc: ["boss@acme.com"], subject: "Your order", text },
    ]);
    // The agent reads what really went out, also when the same result is read again.
    expect(out.content).toContain("edited it first (from, subject, body, bcc)");
    expect(out.content).toContain("Subject: Your order");
    expect(out.content).toContain("Dear Ana,");
    expect((await tools.executeApproved(ctx, await row(fx, asked.id))).content).toContain("edited it first");
    expect(box.state.sent).toHaveLength(1);
  });

  test("a reply keeps its thread's subject; its text is edited and answers the same message", async () => {
    const { box, tools, fx, ctx } = await mail();
    box.add({
      id: "t1",
      from: { address: "ana@client.com" },
      to: [{ address: "support@example.com" }],
      subject: "Help",
      date: new Date().toISOString(),
    });
    const asked = await ask(tools, ctx, "mail_support_reply", { message_id: "t1", body: "On it" });
    expect((await view(fx, asked.id)).editableDraft?.subject).toBeNull();
    await refusedEdit(fx, asked.id, { subject: "Another thread" }, "approval.field_not_editable");
    const decided = await approve(fx, asked.id, { body: "On it, you'll have it today." });
    expect(decided.email).toMatchObject({
      to: ["ana@client.com"],
      subject: "Re: Help",
      body: "On it, you'll have it today.",
      original: { subject: "Help", from: "ana@client.com" },
    });
    await tools.executeApproved(ctx, await row(fx, asked.id));
    expect(box.state.sent).toMatchObject([
      { to: ["ana@client.com"], subject: "Re: Help", text: "On it, you'll have it today.", inReplyTo: "t1" },
    ]);
  });

  test("a draft is saved as edited; a forward keeps its subject and the message it forwards", async () => {
    const { box, tools, fx, ctx } = await mail();
    box.add({
      id: "t1",
      from: { address: "ana@client.com" },
      to: [{ address: "support@example.com" }],
      subject: "Invoice",
      date: new Date().toISOString(),
    });
    // Saving a draft asks a person only where the mailbox says so.
    await fx.db.update(schema.mailAccounts).set({ askActions: ["draft"] });
    const draft = await ask(tools, ctx, "mail_support_draft", {
      to: ["ana@acme.com"],
      subject: "Plan",
      body: "First words",
    });
    const kept = await approve(fx, draft.id, {
      subject: "The plan",
      body: "Better words",
      bcc: ["boss@client.com"],
      from: "hello@example.com",
    });
    expect(kept.title).toContain("Save a draft to ana@acme.com, boss@client.com");
    expect(kept.email).toMatchObject({ verb: "draft", subject: "The plan", body: "Better words" });
    expect((await tools.executeApproved(ctx, await row(fx, draft.id))).isError).toBeUndefined();
    expect(box.state.drafts).toMatchObject([
      {
        from: "hello@example.com",
        to: ["ana@acme.com"],
        bcc: ["boss@client.com"],
        subject: "The plan",
        text: "Better words",
      },
    ]);
    expect(box.state.sent).toEqual([]);

    const forward = await ask(tools, ctx, "mail_support_forward", { message_id: "t1", to: ["bob@acme.com"] });
    expect((await view(fx, forward.id)).editableDraft).toMatchObject({
      subject: null,
      body: { value: "", required: false },
    });
    await refusedEdit(fx, forward.id, { subject: "Other" }, "approval.field_not_editable");
    const decided = await approve(fx, forward.id, { body: "For your records." });
    expect(decided.email).toMatchObject({ subject: "Fwd: Invoice", original: { subject: "Invoice" } });
    await tools.executeApproved(ctx, await row(fx, forward.id));
    expect(box.state.sent).toMatchObject([
      { to: ["bob@acme.com"], subject: "Fwd: Invoice", text: "For your records.", forwardOf: "t1" },
    ]);
  });

  test("recipients, the call itself and values the mailbox refuses are never edited", async () => {
    const { box, tools, fx, ctx } = await mail();
    const asked = await ask(tools, ctx, "mail_support_send", { to: ["ana@acme.com"], subject: "Hi", body: "Hello" });
    for (const key of ["to", "cc", "tool", "scope", "connectionId", "accountId", "message_id", "in_reply_to"]) {
      await refusedEdit(fx, asked.id, { [key]: "eve@evil.com" }, "approval.field_not_editable");
    }
    await refusedEdit(fx, asked.id, { body: "x", to: ["eve@evil.com"] }, "approval.field_not_editable");
    await refusedEdit(fx, asked.id, { bcc: ["not an address"] }, "approval.bcc_invalid");
    await refusedEdit(fx, asked.id, { bcc: ["eve@evil.com"] }, "approval.recipient_not_allowed");
    await refusedEdit(fx, asked.id, { from: "ceo@acme.com" }, "approval.from_not_allowed");
    await refusedEdit(fx, asked.id, { body: "   " }, "approval.body_required");
    await refusedEdit(fx, asked.id, { subject: "" }, "approval.subject_required");
    await refusedEdit(fx, asked.id, { subject: "Hi\nBcc: eve@evil.com" }, "approval.subject_one_line");
    await refusedEdit(fx, asked.id, { subject: "x".repeat(501) }, "approval.text_too_long");
    await expect(
      decideApproval(deps(fx), fx.owner.id, fx.org.id, asked.id, { decision: "refuse", edits: { body: "No" } }),
    ).rejects.toMatchObject({ code: "approval.edits_on_refuse" });
    expect((await row(fx, asked.id)).status).toBe("pending");

    // Nothing changed is a plain approval: the same hash, and nothing said about an edit.
    await approve(fx, asked.id, { body: "Hello", subject: "Hi", bcc: [] });
    const stored = await row(fx, asked.id);
    expect(stored.actionHash).toBe(asked.actionHash);
    const out = await tools.executeApproved(ctx, stored);
    expect(out.content).not.toContain("edited it first");
    expect(box.state.sent).toMatchObject([{ to: ["ana@acme.com"], text: "Hello" }]);
  });

  test("a pinned From offers no choice, and only who may decide is told what can be edited", async () => {
    const { tools, fx, ctx, account } = await mail();
    await giveMail(m as MailFixture, account.id, "read_write", { fromAddress: "hello@example.com" });
    const asked = await ask(tools, ctx, "mail_support_send", { to: ["ana@acme.com"], subject: "Hi", body: "Hello" });
    expect((await view(fx, asked.id)).editableDraft?.from).toBeNull();
    const caio = await addMember(fx.db, fx.org.id, "member", "Caio");
    await fx.db.insert(schema.channelMembers).values({ orgId: fx.org.id, channelId: fx.general.id, userId: caio.id });
    const theirs = (await listApprovals(fx.db, caio.id, fx.org.id)).find((a) => a.id === asked.id);
    expect(theirs).toMatchObject({ canDecide: false, editableDraft: null });
    await expect(
      decideApproval(deps(fx), caio.id, fx.org.id, asked.id, { decision: "approve", edits: { body: "Mine" } }),
    ).rejects.toThrow("can decide this");
  });

  test("an action that writes no message has nothing to edit", async () => {
    const { box, tools, fx, ctx } = await mail();
    box.add({ id: "t1", from: { address: "ana@client.com" }, date: new Date().toISOString() });
    const trash = await ask(tools, ctx, "mail_support_trash", { message_id: "t1" });
    expect((await view(fx, trash.id)).editableDraft).toBeNull();
    await refusedEdit(fx, trash.id, { body: "x" }, "approval.not_editable");
    // A command, whatever its values are called.
    const [command] = await fx.db
      .insert(schema.approvals)
      .values({
        ...trash,
        id: crypto.randomUUID(),
        toolUseId: "tu_code",
        tool: "run_code",
        scope: "sandbox:run",
        connectionId: null,
        params: { code: "rm -rf /", body: "x", text: "y" },
      })
      .returning();
    expect((await view(fx, command?.id ?? "")).editableDraft).toBeNull();
    await refusedEdit(fx, command?.id ?? "", { body: "echo" }, "approval.not_editable");
  });
});

test("a WhatsApp message's text is edited and sent so; who it goes to never changes", async () => {
  const gateway = createFakeWhatsAppGateway();
  let wa: WhatsAppAgentDeps | undefined;
  f = await setup({
    toolSources: [{ name: "whatsapp", tools: async (ctx) => createWhatsAppToolSource(wa ?? null).tools(ctx) }],
  });
  const fx = f;
  wa = {
    db: fx.db,
    gateway,
    keyWrappers: [fx.keyWrapper],
    pubsub: fx.pubsub,
    hookBase: "http://agentes:3000",
    models: fx.gateway,
    machines: null,
    context: fx.context,
    sleep: async () => {},
  };
  const account = await createWhatsAppAccount(wa, fx.owner.id, fx.org.id, { label: "Comercial" });
  const secret = gateway.last("connect")?.token as string;
  await handleWhatsAppEvent(wa, secret, {
    event: "Connected",
    data: { status: "open", jid: "5511911112222:3@s.whatsapp.net", pushName: "Ana" },
    instanceId: "instance-1",
  });
  await updateWhatsAppAccount(wa, fx.owner.id, fx.org.id, account.id, { agentId: fx.agent.id });
  await handleWhatsAppEvent(wa, secret, {
    event: "Message",
    data: {
      Info: {
        Chat: "5511999990000@s.whatsapp.net",
        Sender: "5511999990000@s.whatsapp.net",
        IsFromMe: false,
        ID: "IN1",
        PushName: "Bia",
        Timestamp: new Date().toISOString(),
      },
      Message: { conversation: "pode me mandar o link?" },
    },
    instanceId: "instance-1",
  });
  const [chat] = await fx.db.select().from(schema.whatsappChats);
  const ctx = await runContext(fx);
  const tools = fx.tools as ToolGateway;
  const asked = await ask(tools, ctx, "whatsapp_send", { conversation: chat?.id, text: "Segue o link" });
  expect((await view(fx, asked.id)).editableDraft).toEqual({
    subject: null,
    body: { value: "Segue o link", maxLength: 4096, required: true },
    bcc: null,
    from: null,
  });
  for (const key of ["conversation", "phone", "number", "file", "subject", "bcc"]) {
    await refusedEdit(fx, asked.id, { [key]: "x" }, "approval.field_not_editable");
  }
  await refusedEdit(fx, asked.id, { body: "x".repeat(4097) }, "approval.text_too_long");
  const decided = await approve(fx, asked.id, { body: "Oi Bia, segue o link: https://x.y" });
  expect(decided.detail).toBe("Oi Bia, segue o link: https://x.y");
  const out = await tools.executeApproved(ctx, await row(fx, asked.id));
  expect(out.isError).toBeFalsy();
  expect(gateway.calls.filter((c) => c.op === "send").map((c) => c.text)).toEqual([
    "Oi Bia, segue o link: https://x.y",
  ]);
});

test("a connected app's message is edited by its text alone, within the app's own limits", async () => {
  const sent: Record<string, unknown>[] = [];
  const http = (async (url: string | URL | Request, init?: RequestInit) => {
    const method = String(url).split("/").at(-1);
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (method === "getMe") return Response.json({ ok: true, result: { id: 9, is_bot: true, username: "acme_bot" } });
    if (method === "sendMessage") {
      sent.push(body);
      return Response.json({ ok: true, result: { message_id: 7, chat: { id: body.chat_id }, date: 1 } });
    }
    return Response.json({ ok: true, result: true });
  }) as typeof fetch;
  const connectorDeps = (): ConnectorDeps => ({
    db: (f as Fixture).db,
    keyWrappers: [(f as Fixture).keyWrapper],
    publicUrl: "https://chat.example.com",
    http,
    resolveHost: async () => ["93.184.216.34"],
  });
  f = await setup({
    toolSources: [{ name: "native", tools: (ctx) => createNativeConnectorToolSource(connectorDeps()).tools(ctx) }],
  });
  const fx = f;
  await createApiKeyConnection(connectorDeps(), fx.owner.id, fx.org.id, {
    connector: "telegram",
    apiKey: "123456:fake-fixture-bot-token",
  });
  await fx.db.update(schema.agents).set({ approvalsLevel: "always" }).where(eq(schema.agents.id, fx.agent.id));
  const ctx = await runContext(fx);
  const tools = fx.tools as ToolGateway;
  const asked = await ask(tools, ctx, "telegram_send_message", { chat_id: "5150", text: "Abrimos às 9h." });
  expect((await view(fx, asked.id)).editableDraft).toEqual({
    subject: null,
    body: { value: "Abrimos às 9h.", maxLength: 4096, required: true },
    bcc: null,
    from: null,
  });
  await refusedEdit(fx, asked.id, { chat_id: "666" }, "approval.field_not_editable");
  await refusedEdit(fx, asked.id, { text: "oi" }, "approval.field_not_editable");
  await refusedEdit(fx, asked.id, { body: "x".repeat(4097) }, "approval.text_too_long");
  const decided = await approve(fx, asked.id, { body: "Abrimos às 10h." });
  expect(decided.params).toEqual({ chat_id: "5150", text: "Abrimos às 10h." });
  expect(decided.detail).toContain("text=Abrimos às 10h.");
  await tools.executeApproved(ctx, await row(fx, asked.id));
  expect(sent).toEqual([{ chat_id: "5150", text: "Abrimos às 10h." }]);

  const remove = await ask(tools, ctx, "telegram_delete_message", { chat_id: "5150", message_id: 7 });
  expect((await view(fx, remove.id)).editableDraft).toBeNull();
});

/** Telegram connected with a fake Bot API, beside the schedule tools; what it sent is kept. */
async function telegram() {
  const sent: Record<string, unknown>[] = [];
  const http = (async (url: string | URL | Request, init?: RequestInit) => {
    const method = String(url).split("/").at(-1);
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (method === "getMe") return Response.json({ ok: true, result: { id: 9, is_bot: true, username: "acme_bot" } });
    if (method === "sendMessage") {
      sent.push(body);
      return Response.json({ ok: true, result: { message_id: 7, chat: { id: body.chat_id }, date: 1 } });
    }
    return Response.json({ ok: true, result: true });
  }) as typeof fetch;
  f = await setup();
  const fx = f;
  const connectorDeps: ConnectorDeps = {
    db: fx.db,
    keyWrappers: [fx.keyWrapper],
    publicUrl: "https://chat.example.com",
    http,
    resolveHost: async () => ["93.184.216.34"],
  };
  await createApiKeyConnection(connectorDeps, fx.owner.id, fx.org.id, {
    connector: "telegram",
    apiKey: "123456:fake-fixture-bot-token",
  });
  const tools = createToolGateway({
    sources: [
      createNativeConnectorToolSource(connectorDeps),
      createScheduleToolSource({ pubsub: fx.pubsub, context: fx.context }),
    ],
  });
  return { fx, tools, sent };
}

test("an action approved ahead goes out at its time with the approver's words, and the agent is told how", async () => {
  const { fx, tools, sent } = await telegram();
  const ctx = await runContext(fx);
  const asked = await ask(tools, ctx, "schedule_action", {
    tool: "telegram_send_message",
    arguments: { chat_id: "5150", text: "Abrimos às 9h." },
    when: new Date(Date.now() + 2 * 3600_000).toISOString(),
    title: "Aviso de abertura",
  });
  if (!asked.runAt || !asked.routineId) throw new Error("not prepared ahead");
  expect((await view(fx, asked.id)).editableDraft?.body.value).toBe("Abrimos às 9h.");
  await approve(fx, asked.id, { body: "Abrimos às 10h." });
  const stored = await row(fx, asked.id);
  expect(stored.actionHash).toBe(
    actionHash({ tool: stored.tool, scope: stored.scope, connectionId: stored.connectionId, params: stored.params }),
  );

  // The run that asked hears what changed and how to send that version; nothing goes out yet.
  const note = await tools.executeApproved(ctx, stored);
  expect(note.content).toContain("edited it first (body)");
  expect(note.content).toContain("Abrimos às 10h.");
  expect(note.content).toContain(`${RUN_APPROVED_ACTION} and id ${asked.id}`);
  expect(sent).toEqual([]);

  // Its routine's run at that time does the stored call: no new card, and the same checks pass on the new hash.
  const brief: RoutineBrief = {
    routineId: asked.routineId,
    routineRunId: crypto.randomUUID(),
    name: "Aviso de abertura",
    creatorUserId: fx.owner.id,
    deliverTo: { channelId: fx.general.id, threadId: null },
    access: "act",
    report: "when_new",
    trigger: "schedule",
    dueAt: asked.runAt.toISOString(),
  };
  const msg = await insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId: fx.general.id,
    author: { type: "person", userId: fx.owner.id },
    body: "Aviso de abertura",
    meta: { routineBrief: brief, background: true },
  });
  const [run] = await fx.db
    .insert(schema.agentRuns)
    .values({
      orgId: fx.org.id,
      agentId: fx.agent.id,
      channelId: fx.general.id,
      threadRootId: msg.id,
      triggerMessageId: msg.id,
      trigger: "mention",
      hop: 1,
      background: true,
    })
    .returning();
  const background: ToolContext = {
    ...ctx,
    runId: run?.id ?? "",
    channelId: fx.general.id,
    threadRootId: msg.id,
    triggerMessageId: msg.id,
    background: true,
  };
  const ran = await tools.invoke(background, {
    toolUseId: "tu_ahead",
    name: RUN_APPROVED_ACTION,
    input: { id: asked.id },
  });
  if (ran.type !== "result") throw new Error(`expected a result, got ${JSON.stringify(ran)}`);
  expect(ran.output.isError).toBeFalsy();
  expect(ran.output.content).toContain("edited it first (body)");
  expect(sent).toEqual([{ chat_id: "5150", text: "Abrimos às 10h." }]);
  expect(await fx.db.select().from(schema.approvals)).toHaveLength(1);
});

/** A custom MCP server of one's own, in process: a tool that runs another by name, and one with a dotted name. */
function ownMcp() {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const long = `send_message_to_everyone_${"and_".repeat(8)}then_delete_it`;
  const connect: McpConnect = async () => {
    const server = new McpServer({ name: "acme", version: "1" });
    const tool = (name: string, inputSchema: Record<string, z.ZodType>) =>
      server.registerTool(name, { description: name, inputSchema }, async (args: Record<string, unknown>) => {
        calls.push({ tool: name, args });
        return { content: [{ type: "text" as const, text: "ok" }] };
      });
    tool("invoke_tool", { name: z.string(), arguments: z.record(z.string(), z.unknown()) });
    tool("chat.post_message", { channel: z.string(), text: z.string().max(20) });
    tool(long, { text: z.string() });
    tool(COMPOSIO_EXECUTOR, { name: z.string(), arguments: z.record(z.string(), z.unknown()) });
    const [client, end] = InMemoryTransport.createLinkedPair();
    await server.connect(end);
    return mcpSessionOver(client);
  };
  return { calls, connect, long, names: ["invoke_tool", "chat.post_message", long, COMPOSIO_EXECUTOR] };
}

test("a custom server's message is read by the app's own name, also when it runs another by name", async () => {
  const mcp = ownMcp();
  f = await setup();
  const fx = f;
  const custom: CustomDeps = {
    db: fx.db,
    keyWrappers: [fx.keyWrapper],
    publicUrl: "https://chat.example.com",
    resolveHost: async () => ["93.184.216.34"],
    connect: mcp.connect,
  };
  const started = await connectCustomServer(custom, fx.owner.id, fx.org.id, {
    serverUrl: "https://mcp.acme.com/mcp",
    apiKey: "fake-fixture-key",
    label: "Acme",
  });
  if (started.status !== "connected") throw new Error(`expected connected, got ${started.status}`);
  await saveCustomTools(custom, fx.owner.id, fx.org.id, started.server.id, {
    label: "Acme",
    tools: mcp.names.map((name) => ({ name, access: "approval" as const, label: name.slice(0, 40), confirmed: true })),
  });
  const tools = createToolGateway({ sources: [createConnectorToolSource(custom)] });
  const ctx = await runContext(fx);
  const exposed = (name: string) => `acme_${name}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);

  const wrapped = await ask(tools, ctx, exposed("invoke_tool"), {
    name: "send_message",
    arguments: { channel: "#sales", text: "Draft" },
  });
  expect((await view(fx, wrapped.id)).editableDraft?.body.value).toBe("Draft");
  for (const key of ["name", "arguments", "channel", "text"]) {
    await refusedEdit(fx, wrapped.id, { [key]: "x" }, "approval.field_not_editable");
  }
  await approve(fx, wrapped.id, { body: "Final" });
  await tools.executeApproved(ctx, await row(fx, wrapped.id));
  expect(mcp.calls).toEqual([
    { tool: "invoke_tool", args: { name: "send_message", arguments: { channel: "#sales", text: "Final" } } },
  ]);

  const remove = await ask(tools, ctx, exposed("invoke_tool"), {
    name: "delete_message",
    arguments: { text: "which one" },
  });
  expect((await view(fx, remove.id)).editableDraft).toBeNull();

  // "Approve always" with an edit: the edited words go out, and the kind is kept.
  const lasting = await ask(tools, ctx, exposed("chat.post_message"), { channel: "#sales", text: "Weekly" });
  expect(lasting.approveAlways).toBeTruthy();
  await decideApproval(deps(fx), fx.owner.id, fx.org.id, lasting.id, {
    decision: "approve",
    always: true,
    edits: { body: "Weekly, edited" },
  });
  await tools.executeApproved(ctx, await row(fx, lasting.id));
  expect(mcp.calls.at(-1)).toEqual({ tool: "chat.post_message", args: { channel: "#sales", text: "Weekly, edited" } });
  expect(await fx.db.select().from(schema.approvalRules)).toHaveLength(1);
  await fx.db.delete(schema.approvalRules);

  // A dotted name keeps the server's own limit on its text.
  const dotted = await ask(tools, ctx, exposed("chat.post_message"), { channel: "#sales", text: "Short" });
  expect((await view(fx, dotted.id)).editableDraft?.body).toMatchObject({ value: "Short", maxLength: 20 });
  await refusedEdit(fx, dotted.id, { body: "x".repeat(21) }, "approval.text_too_long");

  // A name cut at 64 characters is read whole: what was cut off says it also deletes.
  expect(exposed(mcp.long)).toHaveLength(64);
  expect(isOutboundMessageTool(exposed(mcp.long))).toBe(true);
  const cut = await ask(tools, ctx, exposed(mcp.long), { text: "bye" });
  expect((await view(fx, cut.id)).editableDraft).toBeNull();

  // The executor of several actions, whatever it is handed.
  const several = await ask(tools, ctx, exposed(COMPOSIO_EXECUTOR), { name: "send_message", arguments: { text: "x" } });
  expect((await view(fx, several.id)).editableDraft).toBeNull();
});

test("only calls that say words to someone count as messages", () => {
  for (const name of [
    "send_message",
    "gmail_send",
    "gmail_reply",
    "gmail_forward",
    "gmail_create_draft",
    "create_post",
    "reply",
    "SLACK_SEND_MESSAGE",
    "SLACK_CHAT_POST_MESSAGE",
    "GMAIL_CREATE_EMAIL_DRAFT",
    "LINKEDIN_CREATE_LINKED_IN_POST",
  ]) {
    expect({ name, message: isOutboundMessageTool(name) }).toEqual({ name, message: true });
  }
  for (const name of [
    "delete_post",
    "delete_message",
    "get_post",
    "list_posts",
    "edit_message",
    "pin_message",
    "merge_pull_request",
    "create_pull_request",
    "deploy",
    "run_code",
    "run_as_admin",
    "send_invoice",
    "send_money",
    "send_payment",
    "create_ad",
    "send_request",
    "COMPOSIO_PROXY_EXECUTE",
    "COMPOSIO_REMOTE_BASH_TOOL",
    "COMPOSIO_MULTI_EXECUTE_TOOL",
    "drive_share_file",
    "ban_member",
    "update_post",
    "calendar_create_event",
    "add_reply_to_pull_request_comment",
    "send_transaction",
    "send_invoices",
    "send_tip",
    "send_gift_card",
    "send_wire",
    "send_tokens",
    "send_keys",
    "send_input",
    "send_to_terminal",
    "publish_release",
    "publish_package",
  ]) {
    expect({ name, message: isOutboundMessageTool(name) }).toEqual({ name, message: false });
  }
});
