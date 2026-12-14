import { afterEach, describe, expect, test } from "bun:test";
import { createFakeWhatsAppGateway } from "/adapters";
import { and, eq, schema } from "/db";
import {
  answerWhatsAppChat,
  createMetaWhatsAppAccount,
  createOrganization,
  createWhatsAppAccount,
  handleWhatsAppEvent,
  listWhatsAppAccountShares,
  listWhatsAppAccounts,
  listWhatsAppChats,
  listWhatsAppMessages,
  makeWhatsAppLinkCode,
  mirrorAgentReply,
  mirrorGroupAgentReply,
  openPersonAgentDm,
  postPersonMessage,
  rightHandId,
  runGroupAutopilot,
  setSharedGroupWorkspace,
  shareWhatsAppAccount,
  unshareWhatsAppAccount,
  WHATSAPP_AGENT_JOB,
  WHATSAPP_GROUP_AUTOPILOT_JOB,
  type WhatsAppAgentDeps,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/**
 * Shared Doug WhatsApp number across workspaces (docs/adr/doug-0172-shared-doug-whatsapp.md):
 * one connected number (Evolution QR or Meta Cloud API) can serve the Doug across multiple workspaces managed by
 * the same person — for both 1:1 DMs (`/ws` switching) and WhatsApp groups (`/ws` or UI binding) — with strict
 * tenant isolation.
 */

let f = undefined as unknown as Fixture;
afterEach(async () => {
  const open = f;
  f = undefined as unknown as Fixture;
  await open?.close();
});

const MEMBER_JID = "5511999990000@s.whatsapp.net";
const CLIENT_JID = "5511977770000@s.whatsapp.net";
const GROUP_JID = "120363000000000001@g.us";

async function setupSharedEnv() {
  f = await setup({ rightHand: true });
  const { organization: orgB } = await createOrganization(f.db, f.owner.id, { name: "Agencia Beta" });
  const dougA = (await rightHandId(f.db, f.org.id)) as string;
  const dougB = (await rightHandId(f.db, orgB.id)) as string;
  const gateway = createFakeWhatsAppGateway();
  const deps: WhatsAppAgentDeps = {
    db: f.db,
    gateway,
    metaGateway: gateway,
    keyWrappers: [f.keyWrapper],
    pubsub: f.pubsub,
    hookBase: "http://agentes:3000",
    models: f.gateway,
    machines: null,
    context: f.context,
    sleep: async () => {},
    relay: (userId, orgId, channelId, input) =>
      postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, orgId, channelId, input),
  };
  const account = await createWhatsAppAccount(deps, f.owner.id, f.org.id, { label: "Doug Central" });
  const secret = gateway.last("connect")?.webhookUrl.split("/").at(-1) as string;
  const post = (payload: unknown) => handleWhatsAppEvent(deps, secret, payload);
  await post({
    event: "Connected",
    data: { status: "open", jid: "5511911112222:3@s.whatsapp.net", pushName: "Doug" },
    instanceId: "instance-1",
  });
  let seq = 0;
  const hears = async (chat: string, body: string, sender = chat) => {
    const id = `MSG${++seq}`;
    const isGroup = chat.endsWith("@g.us");
    await post({
      event: "Message",
      data: {
        Info: {
          Chat: chat,
          Sender: sender,
          IsFromMe: false,
          IsGroup: isGroup,
          ID: id,
          PushName: "Pessoa",
          Timestamp: new Date(Date.now() + seq).toISOString(),
        },
        Message: { conversation: body },
      },
      instanceId: "instance-1",
    });
    const [stored] = await f.db.select().from(schema.whatsappMessages).where(eq(schema.whatsappMessages.waId, id));
    if (!stored) throw new Error("message not stored");
    const jobs = await f.db
      .select()
      .from(schema.outbox)
      .where(eq(schema.outbox.kind, isGroup ? WHATSAPP_GROUP_AUTOPILOT_JOB : WHATSAPP_AGENT_JOB));
    const job = jobs.find((j) => j.payload.messageId === stored.id);
    return {
      chatId: stored.chatId,
      messageId: stored.id,
      job: job ? { orgId: job.orgId, chatId: stored.chatId, messageId: stored.id } : null,
    };
  };
  return { orgB, dougA, dougB, gateway, deps, account, hears };
}

describe("shared Doug WhatsApp across workspaces (doug-0172)", () => {
  test("shares both Evolution and Meta numbers, enforces permissions, and isolates home client chats", async () => {
    const { orgB, deps, account, hears } = await setupSharedEnv();
    const meta = await createMetaWhatsAppAccount(deps, f.owner.id, f.org.id, {
      label: "Doug Oficial Meta",
      phoneNumberId: "1234567890",
      accessToken: "meta-token",
    });

    // Non-manager in orgB cannot share
    const outsider = await addMember(f.db, f.org.id, "member", "Bob");
    await expect(shareWhatsAppAccount(deps, outsider.id, f.org.id, account.id, orgB.id)).rejects.toThrow();

    // Owner manages both workspaces: can share both Evolution and Meta numbers
    const shares = await shareWhatsAppAccount(deps, f.owner.id, f.org.id, account.id, orgB.id);
    expect(shares.sharedWith.map((s) => s.orgId)).toEqual([orgB.id]);
    await shareWhatsAppAccount(deps, f.owner.id, f.org.id, meta.account.id, orgB.id);

    // Org B sees both shared numbers in its WhatsApp overview
    const orgBOverview = await listWhatsAppAccounts(deps, f.owner.id, orgB.id);
    const sharedIds = orgBOverview.accounts.filter((a) => a.shared).map((a) => a.id);
    expect(sharedIds).toContain(account.id);
    expect(sharedIds).toContain(meta.account.id);
    expect(orgBOverview.accounts.find((a) => a.id === account.id)?.sharedFromOrgName).toBe(f.org.name);

    // Home client writes to the number: Org B MUST NOT see this client chat or read its messages
    const clientMsg = await hears(CLIENT_JID, "Oi, quero orçamento");
    const orgBChats = await listWhatsAppChats(deps, f.owner.id, orgB.id, account.id);
    expect(orgBChats.chats.find((c) => c.id === clientMsg.chatId)).toBeUndefined();
    await expect(listWhatsAppMessages(deps, f.owner.id, orgB.id, account.id, clientMsg.chatId)).rejects.toThrow();
  });

  test("1:1 DM: link code in shared workspace routes to its Doug and /ws switches workspaces", async () => {
    const { orgB, dougA, dougB, gateway, deps, account, hears } = await setupSharedEnv();
    await shareWhatsAppAccount(deps, f.owner.id, f.org.id, account.id, orgB.id);

    // Generate link code in Org B and send it on WhatsApp
    const { code } = await makeWhatsAppLinkCode(f.db, orgB.id, f.owner.id);
    const linked = await hears(MEMBER_JID, code);
    expect(linked.job).toBeNull();
    expect(gateway.last("send")?.text).toContain("Agencia Beta");

    // Next message routes to Org B's Doug (NOT Org A's!)
    const msgB = await hears(MEMBER_JID, "Qual o status do projeto Beta?");
    expect(msgB.job?.orgId).toBe(orgB.id);
    const outcomeB = await answerWhatsAppChat(deps, { chatId: msgB.chatId, messageId: msgB.messageId });
    expect(outcomeB).toBe("relayed");

    const dmB = await openPersonAgentDm(f.db, orgB.id, f.owner.id, dougB);
    const dmBMessages = await f.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.orgId, orgB.id), eq(schema.messages.channelId, dmB.id)));
    expect(dmBMessages.some((m) => m.body.includes("projeto Beta"))).toBe(true);

    // Mirror Org B's Doug reply back to WhatsApp
    const mirrored = await mirrorAgentReply(deps, {
      id: Bun.randomUUIDv7(),
      orgId: orgB.id,
      channelId: dmB.id,
      threadId: null,
      authorType: "agent",
      authorAgentId: dougB,
      body: "Projeto Beta está em dia!",
      createdAt: new Date(Date.now() + 5000),
      meta: {},
    });
    expect(mirrored).toBe(1);
    expect(gateway.last("send")?.text).toBe("Projeto Beta está em dia!");

    // Switch active workspace via `/ws` command to Org A (home workspace)
    const listCmd = await hears(MEMBER_JID, "/ws");
    expect(listCmd.job).toBeNull();
    expect(gateway.last("send")?.text).toContain("Agencia Beta");

    const switchCmd = await hears(MEMBER_JID, "/ws 1");
    expect(switchCmd.job).toBeNull();
    expect(gateway.last("send")?.text).toContain(f.org.name);

    // Subsequent message now routes to Org A's Doug!
    const msgA = await hears(MEMBER_JID, "Agora fala do workspace A");
    expect(msgA.job?.orgId).toBe(f.org.id);
    const outcomeA = await answerWhatsAppChat(deps, { chatId: msgA.chatId, messageId: msgA.messageId });
    expect(outcomeA).toBe("relayed");
    const dmA = await openPersonAgentDm(f.db, f.org.id, f.owner.id, dougA);
    const dmAMessages = await f.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.orgId, f.org.id), eq(schema.messages.channelId, dmA.id)));
    expect(dmAMessages.some((m) => m.body.includes("workspace A"))).toBe(true);
  });

  test("groups: /ws binds a group to a shared workspace and runs autopilot under that workspace's Doug", async () => {
    const { orgB, dougB, gateway, deps, account, hears } = await setupSharedEnv();
    await shareWhatsAppAccount(deps, f.owner.id, f.org.id, account.id, orgB.id);

    // Link owner's phone on the shared number first
    const { code } = await makeWhatsAppLinkCode(f.db, orgB.id, f.owner.id);
    await hears(MEMBER_JID, code);

    // Bind the group to Org B via `/ws Agencia Beta` right inside the group
    const bindCmd = await hears(GROUP_JID, "/ws Agencia Beta", MEMBER_JID);
    expect(bindCmd.job).toBeNull();
    expect(gateway.last("send")?.text).toContain("Agencia Beta");

    // Org B now sees this bound group in its WhatsApp chat list
    const orgBChats = await listWhatsAppChats(deps, f.owner.id, orgB.id, account.id);
    expect(orgBChats.chats.some((c) => c.id === bindCmd.chatId && c.group)).toBe(true);

    // Mentioning Doug in the group enqueues autopilot under Org B!
    const groupMsg = await hears(GROUP_JID, "Doug, resume as tarefas de hoje", MEMBER_JID);
    expect(groupMsg.job?.orgId).toBe(orgB.id);

    const outcome = await runGroupAutopilot(deps, {
      chatId: groupMsg.chatId,
      messageId: groupMsg.messageId,
      called: true,
    });
    expect(outcome).toBe("posted");

    // Verify the private channel was created inside Org B (not Org A) and reply mirrors back to the group
    const [config] = await f.db
      .select()
      .from(schema.whatsappGroupConfigs)
      .where(eq(schema.whatsappGroupConfigs.chatId, groupMsg.chatId));
    expect(config?.orgId).toBe(orgB.id);
    expect(config?.linkedChannelId).toBeTruthy();

    const [run] = await f.db
      .select()
      .from(schema.agentRuns)
      .where(and(eq(schema.agentRuns.orgId, orgB.id), eq(schema.agentRuns.agentId, dougB)));
    expect(run).toBeTruthy();

    const sent = await mirrorGroupAgentReply(deps, {
      id: Bun.randomUUIDv7(),
      orgId: orgB.id,
      channelId: config?.linkedChannelId as string,
      threadId: null,
      authorType: "agent",
      authorAgentId: dougB,
      agentRunId: run?.id as string,
      body: "Tudo organizado no workspace Beta!",
      createdAt: new Date(Date.now() + 5000),
      meta: {},
    });
    expect(sent).toBe(1);
    expect(gateway.last("send")?.text).toContain("Tudo organizado no workspace Beta!");

    // Rebinding via API back to home org and unsharing cleans up routes & configs
    await setSharedGroupWorkspace(deps, f.owner.id, f.org.id, account.id, groupMsg.chatId, f.org.id);
    await unshareWhatsAppAccount(deps, f.owner.id, orgB.id, account.id, orgB.id);
    const afterShares = await listWhatsAppAccountShares(f.db, f.owner.id, f.org.id, account.id);
    expect(afterShares.sharedWith).toEqual([]);
  });
});
