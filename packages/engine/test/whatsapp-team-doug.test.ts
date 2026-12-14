import { afterEach, describe, expect, test } from "bun:test";
import { createFakeWhatsAppGateway, MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import { ProviderError } from "@talos/providers";
import {
  answerWhatsAppChat,
  type Brain,
  cardLine,
  clearPlanLimits,
  clearProviderFailures,
  clearUnlocked,
  createJobHandlers,
  createWhatsAppAccount,
  drainOutbox,
  enableAccountStandIns,
  handleWhatsAppEvent,
  listWhatsAppAccounts,
  type MachineStatus,
  mirrorAgentReply,
  openPersonAgentDm,
  postPersonMessage,
  rightHandId,
  setStandInOrder,
  setWhatsAppContact,
  teamDougHere,
  updateWhatsAppAccount,
  WHATSAPP_AGENT_JOB,
  type WhatsAppAgentDeps,
  whatsappAgentState,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * The team talks with the Doug on a number (docs/adr/doug-0043-doug-on-whatsapp.md): with it on, a member's messages
 * go to their own conversation with the right hand and its words come back; everyone else stays with the number's rule.
 */

let f = undefined as unknown as Fixture;
afterEach(async () => {
  enableAccountStandIns(false);
  clearPlanLimits();
  clearProviderFailures();
  clearUnlocked();
  const open = f;
  f = undefined as unknown as Fixture;
  await open?.close();
});

const ANA = "5511999990000@s.whatsapp.net";
const BETO = "5511988880000@s.whatsapp.net";
const reply = () => ({ chunks: [JSON.stringify({ action: "reply", messages: ["Oi!"], note: "" })] });

async function number(agent: boolean) {
  const gateway = createFakeWhatsAppGateway();
  const deps: WhatsAppAgentDeps = {
    db: f.db,
    gateway,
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
  const account = await createWhatsAppAccount(deps, f.owner.id, f.org.id, { label: "Comercial" });
  const secret = gateway.last("connect")?.token as string;
  const post = (payload: unknown) => handleWhatsAppEvent(deps, secret, payload);
  await post({
    event: "Connected",
    data: { status: "open", jid: "5511911112222:3@s.whatsapp.net", pushName: "Ana" },
    instanceId: "instance-1",
  });
  if (agent) {
    await updateWhatsAppAccount(deps, f.owner.id, f.org.id, account.id, { agentId: f.agent.id, agentOn: true });
  }
  let seq = 0;
  /** A message from `who`: its chat and the job queued for it (null: nobody answers it). */
  const hears = async (who: string, body: string) => {
    const id = `IN${++seq}`;
    await post({
      event: "Message",
      data: {
        Info: {
          Chat: who,
          Sender: who,
          IsFromMe: false,
          ID: id,
          PushName: "Contato",
          Timestamp: new Date(Date.now() + seq).toISOString(),
        },
        Message: { conversation: body },
      },
      instanceId: "instance-1",
    });
    const [stored] = await f.db.select().from(schema.whatsappMessages).where(eq(schema.whatsappMessages.waId, id));
    if (!stored) throw new Error("not stored");
    const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, WHATSAPP_AGENT_JOB));
    const job = jobs.find((j) => j.payload.messageId === stored.id);
    return { chatId: stored.chatId, job: job ? { chatId: stored.chatId, messageId: stored.id } : null };
  };
  return { gateway, deps, account, hears };
}

describe("talking with the Doug on a number", () => {
  test("a number only people answer: with the Doug on, a member talks with the Doug and hears it back; outsiders don't", async () => {
    f = await setup({ reply, rightHand: true });
    const doug = (await rightHandId(f.db, f.org.id)) as string;
    expect(doug).toBeTruthy();
    const { gateway, deps, account, hears } = await number(false);
    const first = await hears(ANA, "oi");
    expect(first.job).toBeNull();
    await setWhatsAppContact(deps, f.owner.id, f.org.id, account.id, first.chatId, { member: f.owner.id });
    // Off: a member's message still waits for a person.
    expect((await hears(ANA, "tá aí?")).job).toBeNull();

    const on = await updateWhatsAppAccount(deps, f.owner.id, f.org.id, account.id, { teamDoug: true });
    expect(on.teamDoug).toBe(true);
    expect((await listWhatsAppAccounts(deps, f.owner.id, f.org.id)).accounts[0]?.teamDoug).toBe(true);

    const asked = await hears(ANA, "cria uma tarefa para revisar o reel");
    expect(asked.job).not.toBeNull();
    expect(await answerWhatsAppChat(deps, asked.job as { chatId: string; messageId: string })).toBe("relayed");
    // WhatsApp's own answer didn't run: the Doug answers in the member's conversation with it, with all it has.
    expect(f.provider.calls).toHaveLength(0);
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, doug);
    const [relayed] = await f.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.channelId, dm.id), eq(schema.messages.authorType, "person")));
    expect(relayed?.body).toContain("cria uma tarefa para revisar o reel");
    expect(relayed?.meta.whatsapp).toMatchObject({ accountId: account.id, chatId: first.chatId });

    const says = async (agentId: string, body: string, meta: Record<string, unknown> = {}) => {
      const [m] = await f.db
        .insert(schema.messages)
        .values({
          orgId: f.org.id,
          channelId: dm.id,
          authorType: "agent",
          authorAgentId: agentId,
          body,
          meta,
          createdAt: new Date(Date.now() + 1000),
        })
        .returning();
      if (!m) throw new Error("no message");
      return mirrorAgentReply(deps, m);
    };
    expect(await says(doug, "Feito: **criei a tarefa**.")).toBe(1);
    expect(gateway.last("send")?.text).toBe("Feito: *criei a tarefa*.");
    // A run that read pages hiding instructions: WhatsApp draws no line under a reply, so it is said after the words.
    expect(await says(doug, "Vi a loja.", { hiddenInstructions: ["exemplo.com"] })).toBe(1);
    expect(gateway.last("send")?.text).toBe(
      "Vi a loja.\n\nexemplo.com tinha instruções ocultas para agentes de IA. Elas foram ignoradas.",
    );
    // Another agent's words in that conversation never go out as the number.
    expect(await says(f.agent.id, "não sou o Doug")).toBe(0);

    // Someone outside the team: the number's rule, only people.
    expect((await hears(BETO, "qual o preço?")).job).toBeNull();

    // Off again: the Doug's words stay in the app.
    await updateWhatsAppAccount(deps, f.owner.id, f.org.id, account.id, { teamDoug: false });
    expect(await says(doug, "mais uma coisa")).toBe(0);
    expect((await hears(ANA, "e agora?")).job).toBeNull();
  });

  test("a number with its own agent: outsiders keep it, the team talks with the Doug", async () => {
    f = await setup({ reply, rightHand: true });
    const doug = (await rightHandId(f.db, f.org.id)) as string;
    const { deps, account, hears } = await number(true);
    await updateWhatsAppAccount(deps, f.owner.id, f.org.id, account.id, { teamDoug: true });

    const outsider = await hears(BETO, "qual o preço?");
    expect(await answerWhatsAppChat(deps, outsider.job as { chatId: string; messageId: string })).toBe("reply");
    expect(f.provider.calls).toHaveLength(1);

    const first = await hears(ANA, "oi");
    await setWhatsAppContact(deps, f.owner.id, f.org.id, account.id, first.chatId, { member: f.owner.id });
    const asked = await hears(ANA, "como está a semana?");
    expect(await answerWhatsAppChat(deps, asked.job as { chatId: string; messageId: string })).toBe("relayed");
    const withDoug = await openPersonAgentDm(f.db, f.org.id, f.owner.id, doug);
    const withAgent = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    const inDm = (channelId: string) =>
      f.db
        .select({ body: schema.messages.body })
        .from(schema.messages)
        .where(and(eq(schema.messages.channelId, channelId), eq(schema.messages.authorType, "person")));
    expect((await inDm(withDoug.id)).map((m) => m.body).join("\n")).toContain("como está a semana?");
    expect(await inDm(withAgent.id)).toHaveLength(0);
  });

  test("a customer's handoff ends when the contact turns out to be a member: their next message reaches the Doug", async () => {
    const handoff = () => ({
      chunks: [JSON.stringify({ action: "handoff", messages: ["Vou confirmar com o time."], note: "Não sei" })],
    });
    f = await setup({ reply: handoff, rightHand: true });
    const { deps, account, hears } = await number(true);
    await updateWhatsAppAccount(deps, f.owner.id, f.org.id, account.id, { teamDoug: true });
    // Not yet known as the team: the number's agent answers as to a customer, doesn't know, hands over to a person.
    const first = await hears(ANA, "o e-mail já foi?");
    expect(await answerWhatsAppChat(deps, first.job as { chatId: string; messageId: string })).toBe("handoff");
    const chatOf = async () => {
      const [chat] = await f.db.select().from(schema.whatsappChats).where(eq(schema.whatsappChats.id, first.chatId));
      if (!chat) throw new Error("no chat");
      return chat;
    };
    expect((await chatOf()).needsPerson).toBe(true);

    await setWhatsAppContact(deps, f.owner.id, f.org.id, account.id, first.chatId, { member: f.owner.id });
    const chat = await chatOf();
    expect([chat.needsPerson, chat.agentNote]).toEqual([false, ""]);
    const again = await hears(ANA, "e o comprovante, foi?");
    expect(await answerWhatsAppChat(deps, again.job as { chatId: string; messageId: string })).toBe("relayed");
  });

  test("a member's own pause stays when the contact is marked", async () => {
    f = await setup({ reply, rightHand: true });
    const { deps, account, hears } = await number(false);
    await updateWhatsAppAccount(deps, f.owner.id, f.org.id, account.id, { teamDoug: true });
    const first = await hears(ANA, "oi");
    await f.db.update(schema.whatsappChats).set({ agentOff: true }).where(eq(schema.whatsappChats.id, first.chatId));
    await setWhatsAppContact(deps, f.owner.id, f.org.id, account.id, first.chatId, { member: f.owner.id });
    const [chat] = await f.db.select().from(schema.whatsappChats).where(eq(schema.whatsappChats.id, first.chatId));
    expect(chat?.agentOff).toBe(true);
  });

  test("a second message while the Doug still works brings only itself: the first is never asked twice", async () => {
    f = await setup({ reply, rightHand: true });
    const doug = (await rightHandId(f.db, f.org.id)) as string;
    const { deps, account, hears } = await number(false);
    await updateWhatsAppAccount(deps, f.owner.id, f.org.id, account.id, { teamDoug: true });
    const first = await hears(ANA, "oi");
    await setWhatsAppContact(deps, f.owner.id, f.org.id, account.id, first.chatId, { member: f.owner.id });
    const one = await hears(ANA, "faz o relatório da semana");
    expect(await answerWhatsAppChat(deps, one.job as { chatId: string; messageId: string })).toBe("relayed");
    // No answer yet on WhatsApp, and another request comes in.
    const two = await hears(ANA, "e manda o resumo para a Bia");
    expect(await answerWhatsAppChat(deps, two.job as { chatId: string; messageId: string })).toBe("relayed");
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, doug);
    const bodies = (
      await f.db
        .select({ body: schema.messages.body, at: schema.messages.createdAt })
        .from(schema.messages)
        .where(and(eq(schema.messages.channelId, dm.id), eq(schema.messages.authorType, "person")))
    )
      .sort((a, b) => a.at.getTime() - b.at.getTime())
      .map((m) => m.body);
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toContain("faz o relatório da semana");
    expect(bodies[1]).toBe("e manda o resumo para a Bia");
  });

  test("someone who left the workspace no longer reaches the Doug", async () => {
    f = await setup({ reply, rightHand: true });
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    const { deps, account, hears } = await number(false);
    await updateWhatsAppAccount(deps, f.owner.id, f.org.id, account.id, { teamDoug: true });
    const first = await hears(ANA, "oi");
    await setWhatsAppContact(deps, f.owner.id, f.org.id, account.id, first.chatId, { member: bia.id });
    await f.db
      .delete(schema.organizationMembers)
      .where(and(eq(schema.organizationMembers.orgId, f.org.id), eq(schema.organizationMembers.userId, bia.id)));
    const asked = await hears(ANA, "me passa os números do mês");
    expect(await answerWhatsAppChat(deps, asked.job as { chatId: string; messageId: string })).toBe("not_on");
    const posted = await f.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.orgId, f.org.id), eq(schema.messages.authorType, "person")));
    expect(posted.filter((m) => m.authorUserId === bia.id)).toHaveLength(0);
  });

  test("a card goes to WhatsApp as a plain line that it waits in the app, never as the card's text", async () => {
    f = await setup({ reply, rightHand: true });
    const doug = (await rightHandId(f.db, f.org.id)) as string;
    const { gateway, deps, account, hears } = await number(false);
    await updateWhatsAppAccount(deps, f.owner.id, f.org.id, account.id, { teamDoug: true });
    const first = await hears(ANA, "oi");
    await setWhatsAppContact(deps, f.owner.id, f.org.id, account.id, first.chatId, { member: f.owner.id });
    const asked = await hears(ANA, "manda um email para o cliente");
    await answerWhatsAppChat(deps, asked.job as { chatId: string; messageId: string });
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, doug);
    let at = 1000;
    const says = async (body: string, meta: Record<string, unknown>) => {
      at += 10;
      const [m] = await f.db
        .insert(schema.messages)
        .values({
          orgId: f.org.id,
          channelId: dm.id,
          authorType: "agent",
          authorAgentId: doug,
          body,
          meta,
          createdAt: new Date(Date.now() + at),
        })
        .returning();
      if (!m) throw new Error("no message");
      return mirrorAgentReply(deps, m);
    };
    expect(await says("Approval request: gmail_send_email", { approvalId: "a1", bodyCode: "approval_request" })).toBe(
      1,
    );
    expect(gateway.last("send")?.text).toContain("aprovação");
    expect(gateway.last("send")?.text).not.toContain("gmail");
    expect(
      await says("Connect Gmail: to send the email", {
        bodyCode: "action_connect_app",
        bodyParams: { name: "Gmail" },
        actionCard: { kind: "connect_app", params: { connector: "gmail", request: { askedUserIds: [] } } },
      }),
    ).toBe(1);
    expect(gateway.last("send")?.text).toContain("Gmail esteja conectado");
    expect(gateway.last("send")?.text).not.toContain("Connect");
    expect(await says("Bob asked for a key: API key", { secretRequestId: "s1" })).toBe(1);
    expect(gateway.last("send")?.text).toContain("não mande por aqui");
    // A note for the agent, or another kind of card, says nothing there.
    expect(await says("run stopped", { notice: { kind: "run_stopped" } })).toBe(0);
    expect(await says("Proposal", { actionCard: { kind: "agent_proposal" } })).toBe(0);
  });

  test("a connected app's view stays in the app: the words go to WhatsApp, the view never as a file", async () => {
    f = await setup({ reply, rightHand: true });
    const doug = (await rightHandId(f.db, f.org.id)) as string;
    const { gateway, deps, account, hears } = await number(false);
    await updateWhatsAppAccount(deps, f.owner.id, f.org.id, account.id, { teamDoug: true });
    const first = await hears(ANA, "oi");
    await setWhatsAppContact(deps, f.owner.id, f.org.id, account.id, first.chatId, { member: f.owner.id });
    const asked = await hears(ANA, "mostra o quadro");
    await answerWhatsAppChat(deps, asked.job as { chatId: string; messageId: string });
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, doug);
    const view = { id: crypto.randomUUID(), version: 1, title: "Board", app: true };
    const says = async (body: string, at: number) => {
      const [m] = await f.db
        .insert(schema.messages)
        .values({
          orgId: f.org.id,
          channelId: dm.id,
          authorType: "agent",
          authorAgentId: doug,
          body,
          meta: { artifacts: [view] },
          createdAt: new Date(Date.now() + at),
        })
        .returning();
      if (!m) throw new Error("no message");
      return mirrorAgentReply(deps, m);
    };
    expect(await says("Aqui está o quadro.", 1000)).toBe(1);
    expect(gateway.last("send")?.text).toBe("Aqui está o quadro.");
    // A view alone says nothing there, and fails nothing.
    expect(await says("", 1010)).toBe(0);
  });

  test("the card lines: what each says", () => {
    expect(cardLine({})).toBeUndefined();
    expect(cardLine({ notice: {} })).toBeNull();
    expect(cardLine({ actionCard: { kind: "connect_app", params: { request: { askedUserIds: ["u2"] } } } })).toContain(
      "Já pedi a quem cuida disso",
    );
  });

  test("only in a workspace with its Doug", async () => {
    f = await setup({ reply });
    const { deps, account } = await number(false);
    await expect(updateWhatsAppAccount(deps, f.owner.id, f.org.id, account.id, { teamDoug: true })).rejects.toThrow(
      "This workspace has no Doug",
    );
    expect((await listWhatsAppAccounts(deps, f.owner.id, f.org.id)).accounts[0]?.teamDoug).toBe(false);
  });

  test("never in a group, never a contact who isn't marked as the team", () => {
    const account = { teamDoug: true, agentId: null, agentOn: false, agentQuietMinutes: 60 };
    const chat = { group: false, memberUserId: "u1", agentOff: false, needsPerson: false, personAt: null };
    expect(teamDougHere(account, chat)).toBe(true);
    expect(teamDougHere(account, { ...chat, group: true })).toBe(false);
    expect(teamDougHere(account, { ...chat, memberUserId: null })).toBe(false);
    expect(whatsappAgentState(account, { ...chat, memberUserId: null }).state).toBeNull();
    expect(teamDougHere({ teamDoug: false }, chat)).toBe(false);
    // Turned off in that one conversation: the Doug says nothing there either.
    expect(whatsappAgentState(account, { ...chat, agentOff: true }).state).toBe("off");
  });

  test("cardLine suppresses transient retry, failover, wait, ack and outage statuses (ADR doug-0094)", () => {
    for (const meta of [
      { brainUnavailable: { brain: "Claude Code", code: "offline" } },
      { brainInterrupted: { executed: ["Bash"] } },
      { usageWait: { until: "2026-11-29T18:00:00Z" } },
      { stepLimit: true },
      { ack: { runId: "r1" } },
      { retrying: true },
      { canceled: true, retrying: true },
      { bodyCode: "provider_unavailable" },
      { bodyCode: "provider_back" },
      { bodyCode: "provider_failover_moved" },
      { bodyCode: "provider_wait_overloaded" },
      { bodyCode: "plan_account_moved" },
      { bodyCode: "plan_account_moved_line" },
      { bodyCode: "computer_dropped_offline" },
    ]) {
      expect(cardLine(meta)).toBeNull();
    }
    // Explicit user stop (not retrying) is preserved.
    expect(cardLine({ canceled: true })).toBeUndefined();
  });

  test("mirrored DM stays clean during post-work failover, empty-turn retry, and parkOutage (ADR doug-0094)", async () => {
    const machineStatus = (id: string): MachineStatus => ({
      id,
      orgId: "org",
      name: "Box",
      online: true,
      execAllowed: true,
      os: "linux",
      protocol: MACHINE_PROTOCOL_VERSION,
      executors: {
        claude: { version: "2.1.318", loggedIn: true },
        codex: { version: "0.118.0" },
        detectedAt: new Date().toISOString(),
      },
    });

    // 1) Post-work failover on mirrored DM: only the final answer reaches WhatsApp (no move note, no Stopped.).
    f = await setup({ rightHand: true });
    enableAccountStandIns(true);
    const { gateway, deps, account, hears } = await number(false);
    await updateWhatsAppAccount(deps, f.owner.id, f.org.id, account.id, { teamDoug: true });
    const dougId = (await rightHandId(f.db, f.org.id)) as string;
    const { chatId } = await hears(ANA, "oi");
    await setWhatsAppContact(deps, f.owner.id, f.org.id, account.id, chatId, { member: f.owner.id });
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, dougId);

    const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      name: "Box",
      protocol: MACHINE_PROTOCOL_VERSION,
    });
    const a = crypto.randomUUID();
    const b = crypto.randomUUID();
    await f.db.insert(schema.machineAccounts).values([
      {
        id: a,
        orgId: f.org.id,
        machineId,
        kind: "claude_code",
        label: "Claude 1",
        status: "active",
        shared: true,
        createdBy: f.owner.id,
      },
      {
        id: b,
        orgId: f.org.id,
        machineId,
        kind: "codex",
        label: "Codex 1",
        status: "active",
        shared: true,
        createdBy: f.owner.id,
      },
    ]);
    await setStandInOrder({ db: f.db }, f.owner.id, f.org.id, [a, b]);
    await f.db
      .update(schema.agents)
      .set({ brain: "claude_code", machineId, brainAccountId: a })
      .where(eq(schema.agents.id, dougId));

    const claudeBrain: Brain = {
      kind: "claude_code",
      async *run() {
        yield { type: "text_delta", text: "Parcial que nunca deve vazar" };
        yield { type: "tool_call", id: "t1", name: "Bash", input: { command: "echo hi" }, executed: { content: "hi" } };
        yield {
          type: "error",
          code: "claude_failed",
          message: "503 Service Unavailable",
          retryable: true,
          worked: true,
          cause: "provider_transient",
        };
      },
    };
    const codexBrain: Brain = {
      kind: "codex",
      async *run() {
        yield { type: "done", text: "Tudo pronto no WhatsApp!" };
      },
    };
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { claude_code: () => claudeBrain, codex: () => codexBrain },
      machines: { status: async () => machineStatus(machineId) },
    });
    const asked = await hears(ANA, "verifica pra mim");
    expect(await answerWhatsAppChat(deps, asked.job as { chatId: string; messageId: string })).toBe("relayed");
    await drainOutbox(f.db, handlers);

    // Mirror every agent message created in the DM (as the server's message.created listener does).
    const dmMsgs = await f.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.channelId, dm.id), eq(schema.messages.authorType, "agent")));
    // Ensure a transient move note was actually posted in the app DM (and suppressed on WhatsApp).
    expect(dmMsgs.some((m) => (m.meta as Record<string, unknown>)?.bodyCode === "provider_failover_moved")).toBe(true);
    for (const m of dmMsgs) await mirrorAgentReply(deps, m);

    const sentTexts = gateway.calls.filter((c) => c.op === "send").map((c) => c.text);
    expect(sentTexts).toEqual(["Tudo pronto no WhatsApp!"]);
    await f.close();

    // 2) Empty-turn retry + parkOutage on mirrored DM: zero transient leaks.
    let emptyAttempt = 0;
    f = await setup({
      rightHand: true,
      reply: () => {
        emptyAttempt++;
        if (emptyAttempt === 1) return { chunks: [] };
        if (emptyAttempt === 2) return { chunks: ["Resposta limpa após retry vazio."] };
        throw new ProviderError("503 Service Unavailable", true, 503);
      },
    });
    const second = await number(false);
    await updateWhatsAppAccount(second.deps, f.owner.id, f.org.id, second.account.id, { teamDoug: true });
    const doug2 = (await rightHandId(f.db, f.org.id)) as string;
    const { chatId: chatId2 } = await second.hears(ANA, "oi");
    await setWhatsAppContact(second.deps, f.owner.id, f.org.id, second.account.id, chatId2, { member: f.owner.id });
    const dm2 = await openPersonAgentDm(f.db, f.org.id, f.owner.id, doug2);

    const handlers2 = createJobHandlers(f.jobDeps);
    const q1 = await second.hears(ANA, "primeira pergunta");
    expect(await answerWhatsAppChat(second.deps, q1.job as { chatId: string; messageId: string })).toBe("relayed");
    await drainOutbox(f.db, handlers2);

    // Now trigger parkOutage on a second message (all retries fail 503).
    const q2 = await second.hears(ANA, "segunda pergunta");
    expect(await answerWhatsAppChat(second.deps, q2.job as { chatId: string; messageId: string })).toBe("relayed");
    await drainOutbox(f.db, handlers2, { maxBatches: 10 }).catch(() => {});

    const dm2Msgs = await f.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.channelId, dm2.id), eq(schema.messages.authorType, "agent")));
    for (const m of dm2Msgs) await mirrorAgentReply(second.deps, m);

    const sentTexts2 = second.gateway.calls.filter((c) => c.op === "send").map((c) => c.text);
    expect(sentTexts2).toEqual(["Resposta limpa após retry vazio."]);
    expect(sentTexts2.join("\n")).not.toContain("Stopped");
    expect(sentTexts2.join("\n")).not.toContain("stopped before finishing");
    expect(sentTexts2.join("\n")).not.toContain("account");
  });
});
