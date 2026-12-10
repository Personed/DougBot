import { afterEach, describe, expect, test } from "bun:test";
import { createFakeWhatsAppGateway } from "@dougbot/adapters";
import { and, eq, schema } from "@dougbot/db";
import {
  createChatToolSource,
  createScheduleToolSource,
  createToolGateway,
  createWhatsAppAccount,
  createWhatsAppToolSource,
  decideApproval,
  drainOutbox,
  fireDueRoutines,
  handleWhatsAppEvent,
  type InvokeResult,
  insertMessage,
  listRoutines,
  type RoutineBrief,
  RUN_APPROVED_ACTION,
  setRoutineActive,
  setWorkspacePause,
  type ToolContext,
  updateGuardrailPolicies,
  updateWhatsAppAccount,
  type WhatsAppAgentDeps,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

/**
 * One-off tasks (docs/adr/doug-0153-one-off-scheduled-tasks.md): "envie uma mensagem pro John às 17h" is done once at
 * that time and never again, to the person it names, while routines that repeat keep their limits.
 */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

let seq = 0;
const invoke = (gateway: ReturnType<typeof createToolGateway>, ctx: ToolContext, name: string, input: object) =>
  gateway.invoke(ctx, { toolUseId: `call-${++seq}`, name, input: input as Record<string, unknown> });
function answered(result: InvokeResult) {
  if (result.type !== "result") throw new Error(`expected a result, got ${JSON.stringify(result)}`);
  return result.output;
}
function asked(result: InvokeResult) {
  if (result.type !== "approval") throw new Error(`expected an approval, got ${JSON.stringify(result)}`);
  return result.approval;
}

const inTwoHours = () => new Date(Date.now() + 2 * 3600_000).toISOString();
const routineRow = async (id: string) =>
  (await f.db.select().from(schema.routines).where(eq(schema.routines.id, id)))[0];

/** The gateway as the server runs it, with the scheduling and chat tools (and `more`). */
const gatewayOf = (fx: Fixture, more: Parameters<typeof createToolGateway>[0]["sources"] = []) =>
  createToolGateway({
    sources: [
      createScheduleToolSource({ pubsub: fx.pubsub, context: fx.context }),
      createChatToolSource({ pubsub: fx.pubsub, artifacts: fx.artifactDeps }),
      ...more,
    ],
  });

/** A run `@dev` does because the owner asked in #general. */
async function personRun(fx: Fixture): Promise<ToolContext> {
  const msg = await insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId: fx.general.id,
    author: { type: "person", userId: fx.owner.id },
    body: "@dev envie uma mensagem pro John às 17h",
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
      status: "running",
    })
    .returning();
  if (!run) throw new Error("no run");
  return {
    db: fx.db,
    orgId: fx.org.id,
    agentId: fx.agent.id,
    runId: run.id,
    channelId: fx.general.id,
    threadRootId: msg.id,
    triggerMessageId: msg.id,
  };
}

/** The background run of routine `routineId` for its slot at `dueAt`, its brief as the server writes it. */
async function routineRun(fx: Fixture, routineId: string, dueAt: Date): Promise<ToolContext> {
  const brief: RoutineBrief = {
    routineId,
    routineRunId: crypto.randomUUID(),
    name: "Tarefa",
    creatorUserId: fx.owner.id,
    deliverTo: { channelId: fx.general.id, threadId: null },
    access: "act",
    report: "always",
    trigger: "schedule",
    dueAt: dueAt.toISOString(),
  };
  const msg = await insertMessage(fx.db, {
    orgId: fx.org.id,
    channelId: fx.general.id,
    author: { type: "person", userId: fx.owner.id },
    body: "Tarefa",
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
  if (!run) throw new Error("no run");
  return {
    db: fx.db,
    orgId: fx.org.id,
    agentId: fx.agent.id,
    runId: run.id,
    channelId: fx.general.id,
    threadRootId: msg.id,
    triggerMessageId: msg.id,
    background: true,
  };
}

/** The agent's DM with `userId`, if one was opened. */
async function dmWith(userId: string) {
  const rows = await f.db
    .select({ id: schema.channels.id })
    .from(schema.channels)
    .innerJoin(schema.channelMembers, eq(schema.channelMembers.channelId, schema.channels.id))
    .where(and(eq(schema.channels.kind, "dm"), eq(schema.channelMembers.userId, userId)));
  return rows[0]?.id ?? null;
}

describe("schedule_once: the John example", () => {
  test("a member schedules a message to a colleague; at its minute, with no jitter, it goes once, word for word", async () => {
    f = await setup();
    const john = await addMember(f.db, f.org.id, "member", "john");
    const gateway = gatewayOf(f);
    const out = answered(
      await invoke(gateway, await personRun(f), "schedule_once", {
        title: "Mensagem pro John",
        at: inTwoHours(),
        message: "Oi John, a reunião de hoje mudou para as 18h.",
        recipient: { kind: "dm", user: john.id },
      }),
    );
    expect(out.isError).toBeFalsy();
    expect(out.content).toContain("happens once and never repeats");
    const id = (out.data as { routine: { id: string } }).routine.id;
    const row = await routineRow(id);
    expect(row).toMatchObject({ triggerType: "once", report: "always", active: true, access: "act" });
    expect(row?.onceAt?.getTime()).toBe(row?.nextRunAt?.getTime());
    expect(row?.target).toMatchObject({
      type: "conversation",
      recipient: { kind: "dm", userId: john.id },
      delivery: "send_exact",
    });
    // Listed as a one-off task, never as a routine that repeats.
    const [listed] = await listRoutines(f.db, f.owner.id, f.org.id);
    expect(listed?.trigger.type).toBe("once");

    // Its slot to the second: a one-off is never spread over the minute (a routine's offset).
    const at = row?.nextRunAt as Date;
    expect(await fireDueRoutines({ db: f.db, pubsub: f.pubsub, context: f.context }, at)).toBe(1);
    await drainOutbox(f.db, f.handlers);

    const dm = await dmWith(john.id);
    expect(dm).not.toBeNull();
    const sent = (await f.db.select().from(schema.messages)).filter((m) => m.channelId === dm);
    expect(sent.map((m) => [m.authorType, m.authorAgentId, m.body])).toEqual([
      ["agent", f.agent.id, "Oi John, a reunião de hoje mudou para as 18h."],
    ]);
    expect(sent[0]?.meta).toMatchObject({ routineId: id, onceTask: { byUserId: f.owner.id } });
    // No run: the words were the person's.
    expect((await f.db.select().from(schema.agentRuns)).filter((r) => r.background)).toEqual([]);
    const [ran] = await f.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.routineId, id));
    expect(ran).toMatchObject({ status: "reported" });
    // Done: off for good, nothing next.
    expect(await routineRow(id)).toMatchObject({ active: false, nextRunAt: null });
    expect(
      await fireDueRoutines({ db: f.db, pubsub: f.pubsub, context: f.context }, new Date(at.getTime() + 60_000)),
    ).toBe(0);
  });

  test("the person it was for left the workspace: nothing is sent and the task ends", async () => {
    f = await setup();
    const john = await addMember(f.db, f.org.id, "member", "john");
    const out = answered(
      await invoke(gatewayOf(f), await personRun(f), "schedule_once", {
        title: "Mensagem pro John",
        at: inTwoHours(),
        message: "Oi John",
        recipient: { kind: "dm", user: john.id },
      }),
    );
    const id = (out.data as { routine: { id: string } }).routine.id;
    await f.db
      .delete(schema.organizationMembers)
      .where(and(eq(schema.organizationMembers.orgId, f.org.id), eq(schema.organizationMembers.userId, john.id)));
    const at = (await routineRow(id))?.nextRunAt as Date;
    await fireDueRoutines({ db: f.db, pubsub: f.pubsub, context: f.context }, at);
    await drainOutbox(f.db, f.handlers);
    expect(await dmWith(john.id)).toBeNull();
    expect(await routineRow(id)).toMatchObject({ active: false, nextRunAt: null });
  });

  test("a time that repeats is refused and points to create_routine; a member who may post can schedule one", async () => {
    f = await setup();
    const gateway = gatewayOf(f);
    const ctx = await personRun(f);
    const repeat = answered(
      await invoke(gateway, ctx, "schedule_once", { title: "Resumo", at: "toda segunda às 9h", instructions: "x" }),
    );
    expect(repeat.isError).toBe(true);
    expect(repeat.content).toContain("create_routine");
    expect(await f.db.select().from(schema.routines)).toEqual([]);
  });
});

describe("a routine's run and DMs", () => {
  test("a one-off task's run may DM the person it names; a routine that repeats still may not", async () => {
    f = await setup();
    const john = await addMember(f.db, f.org.id, "member", "john");
    const gateway = gatewayOf(f);
    const out = answered(
      await invoke(gateway, await personRun(f), "schedule_once", {
        title: "Avisar o John",
        at: inTwoHours(),
        instructions: "Veja o status do deploy e conte ao John por DM.",
        recipient: { kind: "dm", user: john.id },
        delivery_mode: "run_agent",
      }),
    );
    const id = (out.data as { routine: { id: string } }).routine.id;
    const at = (await routineRow(id))?.nextRunAt as Date;
    const once = await routineRun(f, id, at);
    const dm = answered(await invoke(gateway, once, "send_dm", { person: "john", text: "O deploy terminou." }));
    expect(dm.isError).toBeFalsy();

    // The same ask from a routine that repeats: only its creator.
    const [recurring] = await f.db
      .insert(schema.routines)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        name: "Status diário",
        prompt: "Conte ao John o status.",
        target: { type: "channel", channelId: f.general.id },
        triggerType: "schedule",
        access: "act",
        nextRunAt: new Date(Date.now() + 3600_000),
        createdByUserId: f.owner.id,
      })
      .returning();
    const run = await routineRun(f, recurring?.id ?? "", new Date());
    const refused = answered(await invoke(gateway, run, "send_dm", { person: "john", text: "Status" }));
    expect(refused.isError).toBe(true);
    // Only the one-off's message reached John.
    const dm2 = await dmWith(john.id);
    const toJohn = (await f.db.select().from(schema.messages)).filter((m) => m.channelId === dm2);
    expect(toJohn.map((m) => m.body)).toEqual(["O deploy terminou."]);
  });
});

describe("pausing and resuming a one-off task", () => {
  test("its moment is kept through a pause; past, it can't be turned back on", async () => {
    f = await setup();
    const out = answered(
      await invoke(gatewayOf(f), await personRun(f), "schedule_once", {
        title: "Lembrar do relatório",
        at: inTwoHours(),
        instructions: "Mande o relatório no #general.",
      }),
    );
    const id = (out.data as { routine: { id: string } }).routine.id;
    const deps = { db: f.db, pubsub: f.pubsub, context: f.context };
    const before = (await routineRow(id))?.nextRunAt as Date;
    await setRoutineActive(deps, f.owner.id, f.org.id, id, false);
    expect(await routineRow(id)).toMatchObject({ active: false, nextRunAt: null, onceAt: before });
    await setRoutineActive(deps, f.owner.id, f.org.id, id, true);
    expect(await routineRow(id)).toMatchObject({ active: true, nextRunAt: before });

    await setRoutineActive(deps, f.owner.id, f.org.id, id, false);
    await f.db
      .update(schema.routines)
      .set({ onceAt: new Date(Date.now() - 3600_000) })
      .where(eq(schema.routines.id, id));
    await expect(setRoutineActive(deps, f.owner.id, f.org.id, id, true)).rejects.toMatchObject({
      code: "routine.once_in_past",
    });
    expect(await routineRow(id)).toMatchObject({ active: false, nextRunAt: null });
  });
});

describe("a WhatsApp message at a set time", () => {
  const ANA = "5511999990000@s.whatsapp.net";

  /** A connected number `@dev` answers, with Ana's conversation on it. */
  async function number() {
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
    };
    const account = await createWhatsAppAccount(deps, f.owner.id, f.org.id, { label: "Comercial" });
    const secret = gateway.last("connect")?.token as string;
    const post = (payload: unknown) => handleWhatsAppEvent(deps, secret, payload);
    await post({
      event: "Connected",
      data: { status: "open", jid: "5511911112222:3@s.whatsapp.net", pushName: "Ana" },
      instanceId: "instance-1",
    });
    await updateWhatsAppAccount(deps, f.owner.id, f.org.id, account.id, { agentId: f.agent.id, agentOn: false });
    await post({
      event: "Message",
      data: {
        Info: {
          Chat: ANA,
          Sender: ANA,
          IsFromMe: false,
          ID: "IN1",
          PushName: "Ana",
          Timestamp: new Date().toISOString(),
        },
        Message: { conversation: "Me avisa quando sair o pedido" },
      },
      instanceId: "instance-1",
    });
    const [chat] = await f.db.select().from(schema.whatsappChats);
    if (!chat) throw new Error("no chat");
    return { gateway, deps, chatId: chat.id };
  }

  test("approved now on a card, it goes out at its time by itself, once", async () => {
    f = await setup({ reply: () => ({ chunks: ["ok"] }) });
    const wa = await number();
    const gateway = gatewayOf(f, [createWhatsAppToolSource(wa.deps)]);
    const approval = asked(
      await invoke(gateway, await personRun(f), "schedule_once", {
        title: "Aviso pra Ana",
        at: inTwoHours(),
        message: "Ana, seu pedido saiu hoje!",
        recipient: { kind: "whatsapp", chat_id: wa.chatId },
      }),
    );
    expect(approval).toMatchObject({ status: "pending", tool: "whatsapp_send" });
    expect(approval.params).toMatchObject({ conversation: wa.chatId, text: "Ana, seu pedido saiu hoje!" });
    const routineId = approval.routineId as string;
    expect(await routineRow(routineId)).toMatchObject({ triggerType: "once", report: "always" });
    expect((await routineRow(routineId))?.target).toMatchObject({
      recipient: { kind: "whatsapp", chatId: wa.chatId },
    });
    await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, approval.id, { decision: "approve" });
    expect(wa.gateway.calls.filter((c) => c.op === "send")).toEqual([]);

    // Its run at its time: the approved message, with no new card.
    const run = await routineRun(f, routineId, approval.runAt as Date);
    const sent = answered(await invoke(gateway, run, RUN_APPROVED_ACTION, { id: approval.id }));
    expect(sent.isError).toBeFalsy();
    expect(wa.gateway.calls.filter((c) => c.op === "send").map((c) => c.text)).toEqual(["Ana, seu pedido saiu hoje!"]);
    // Only what was approved: other words from that run don't go out.
    const other = await invoke(gateway, run, "whatsapp_send", { conversation: wa.chatId, text: "Outra coisa" });
    expect(other.type === "result" ? other.output.isError : other.type).toBeTruthy();
    expect(wa.gateway.calls.filter((c) => c.op === "send")).toHaveLength(1);
  });

  test("the guardrails hold when it is scheduled: DLP and the kill switch refuse it", async () => {
    f = await setup({ reply: () => ({ chunks: ["ok"] }) });
    const wa = await number();
    const gateway = gatewayOf(f, [createWhatsAppToolSource(wa.deps)]);
    await updateGuardrailPolicies(f.db, f.owner.id, f.org.id, { dlp: { mode: "block", scope: "all_tools" } });
    const dlp = answered(
      await invoke(gateway, await personRun(f), "schedule_once", {
        title: "CPF pra Ana",
        at: inTwoHours(),
        message: "Ana, o CPF é 529.982.247-25",
        recipient: { kind: "whatsapp", chat_id: wa.chatId },
      }),
    );
    expect(dlp.isError).toBe(true);
    expect(await f.db.select().from(schema.routines)).toEqual([]);

    await updateGuardrailPolicies(f.db, f.owner.id, f.org.id, { dlp: { mode: "audit" } });
    await setWorkspacePause(f.db, f.owner.id, f.org.id, { allAgents: true });
    const paused = await invoke(gateway, await personRun(f), "schedule_once", {
      title: "Aviso pra Ana",
      at: inTwoHours(),
      message: "Ana, seu pedido saiu!",
      recipient: { kind: "whatsapp", chat_id: wa.chatId },
    });
    expect(paused.type === "result" ? paused.output.isError : true).toBe(true);
    expect(await f.db.select().from(schema.routines)).toEqual([]);
    expect(wa.gateway.calls.filter((c) => c.op === "send")).toEqual([]);
  });
});
