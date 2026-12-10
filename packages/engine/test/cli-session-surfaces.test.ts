import { afterEach, expect, test } from "bun:test";
import { createFakeApprovalPortal, createFakeWhatsAppGateway, type PortalItem } from "@dougbot/adapters";
import { and, eq, schema } from "@dougbot/db";
import {
  addReviewNote,
  createBlockToolSource,
  createFileArtifact,
  createJobHandlers,
  createLiveFile,
  createWhatsAppAccount,
  decideVideoReview,
  drainOutbox,
  ensureRightHand,
  handleWhatsAppEvent,
  openFileConversation,
  openPersonAgentDm,
  portalTaskOf,
  portalTasksTick,
  postPersonMessage,
  replyToBlock,
  sendForReview,
  setWhatsAppContact,
  type ToolContext,
  updateWhatsAppAccount,
  type VideoReviewDeps,
  WHATSAPP_AGENT_JOB,
  type WhatsAppAgentDeps,
} from "../src";
import { deliverNotice, publishDelivery } from "../src/delivery";
import { cliAgent, post, scriptedCli, statusOf } from "./cli-session-fixtures";
import { type Fixture, setup } from "./fixtures";

/**
 * Every surface that makes an agent work, with the agent as a CLI session (docs/adr/doug-0068-agent-as-cli-session.md,
 * addendum 2026-11-26, "The audit"): each one is triggered through the engine function production calls, and its turn
 * is bound to the piece of work the addendum names, so a follow-up on the same piece resumes the same CLI session.
 */

let f: Fixture;
afterEach(async () => {
  const open = f as Fixture | undefined;
  f = undefined as unknown as Fixture;
  await open?.close();
});

/** The scripted Claude Code: each turn reports usage, so the next turn on the piece resumes its session. */
const cli = (extra: Partial<Parameters<typeof createJobHandlers>[0]> = {}) => {
  const { brain, seen } = scriptedCli(() => [
    { type: "usage", input: 40, output: 5, source: "plan", model: "claude-sonnet-5-5" },
    { type: "done", text: "ok" },
  ]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    ...extra,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  return { seen, handlers };
};

/** The agent's bindings, one per piece it worked on. */
const bindingsOf = (agentId: string) =>
  f.db.select().from(schema.agentCliSessions).where(eq(schema.agentCliSessions.agentId, agentId));
const runsOf = (agentId: string) => f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, agentId));

/** Every turn after the first resumed the first one's session. */
function resumedAll(seen: { session?: { id: string; resume: boolean } }[]) {
  const id = seen[0]?.session?.id;
  expect(id).toBeTruthy();
  for (const turn of seen.slice(1)) expect(turn.session).toMatchObject({ id, resume: true });
}

test("a live file: a message in the file's own conversation binds the file, and the next one resumes it", async () => {
  f = await setup();
  await cliAgent(f);
  const { seen, handlers } = cli();
  const byDev = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id, threadId: null };
  const canvas = await createLiveFile(f.artifactDeps, byDev, f.org.id, { kind: "canvas", title: "Campanha" });
  const at = await openFileConversation(f.artifactDeps, f.owner.id, f.org.id, canvas.id);
  const deps = { db: f.db, pubsub: f.pubsub };

  await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, {
    body: "@dev faz variações",
    threadId: at.rootId,
  });
  await drainOutbox(f.db, handlers);
  await postPersonMessage(deps, f.owner.id, f.org.id, at.channelId, { body: "@dev mais clara", threadId: at.rootId });
  await drainOutbox(f.db, handlers);

  expect((await runsOf(f.agent.id)).filter((r) => r.channelId === at.channelId)).toHaveLength(2);
  expect(seen).toHaveLength(2);
  resumedAll(seen);
  expect((await bindingsOf(f.agent.id)).map((b) => b.conversation)).toEqual([canvas.id]);
});

test("a review decision: it lands in the thread the video was sent from, and a second decision resumes it", async () => {
  f = await setup();
  await cliAgent(f);
  const { seen, handlers } = cli();
  const reviews: VideoReviewDeps = {
    db: f.db,
    pubsub: f.pubsub,
    artifacts: f.artifactDeps,
    engines: () => [],
    publicUrl: "https://doug.example/",
  };
  const video = (name: string) =>
    createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: name,
      name,
      bytes: new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]),
      contentType: "video/mp4",
      channelId: f.general.id,
    });
  // The agent sends the video from a run in a thread of #general (its tool call, as `send_for_review` makes it).
  const root = await post(f, "Corte do short da semana");
  const ctx = {
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: crypto.randomUUID(),
    channelId: f.general.id,
    threadRootId: root.id,
    triggerMessageId: crypto.randomUUID(),
  };
  const v1 = await video("short-01.mp4");
  const { review } = await sendForReview(reviews, ctx, { artifactId: v1.id, title: "Short 01" });
  expect(review.threadId).toBe(root.id);

  await addReviewNote(reviews, f.owner.id, f.org.id, review.id, { version: 1, atMs: 4_000, body: "logo maior" });
  await decideVideoReview(reviews, f.owner.id, f.org.id, review.id, { decision: "changes" });
  await drainOutbox(f.db, handlers);
  const v2 = await video("short-01-v2.mp4");
  await sendForReview(reviews, ctx, { artifactId: v2.id, reviewId: review.id });
  await decideVideoReview(reviews, f.owner.id, f.org.id, review.id, { decision: "approve" });
  await drainOutbox(f.db, handlers);

  expect(await runsOf(f.agent.id)).toHaveLength(2);
  expect(seen).toHaveLength(2);
  resumedAll(seen);
  expect((await bindingsOf(f.agent.id)).map((b) => b.conversation)).toEqual([root.id]);
});

test("the portal: a client's change starts the task's agent, and a second change resumes the task's session", async () => {
  f = await setup();
  await cliAgent(f);
  const { seen, handlers } = cli();
  const deps = { db: f.db, pubsub: f.pubsub, log: { warn: () => {} } };
  await ensureRightHand(f.db, f.org.id);
  const item: PortalItem = {
    client: f.general.name,
    id: "p1",
    title: "Reel de lançamento",
    type: "reel",
    status: "sent",
    scheduledFor: null,
    publishedAt: null,
    createdAt: null,
    updatedAt: null,
    editor: null,
    caption: "",
    files: 1,
    video: true,
    version: 1,
    missing: [],
    released: false,
    lastNote: null,
    postUrl: null,
    link: "https://portal.example/p1",
  };
  const portal = createFakeApprovalPortal({ items: [item] });
  const card = await portal.createCard(f.general.name, { title: "Reel", item: item.id, members: [f.agent.id] });
  await portalTasksTick(deps, portal);
  const task = await portalTaskOf(f.db, f.org.id, card.id);
  if (!task) throw new Error("no task");

  // The client asks for a change: the tick ends in `askAgentToImplement` for the agent that has the task.
  item.status = "adjust_requested";
  item.lastNote = { at: "2026-11-14T10:00:00-03:00", by: "client", text: "mais curto" };
  expect((await portalTasksTick(deps, portal))?.changes).toMatchObject([{ to: "adjusting" }]);
  await drainOutbox(f.db, handlers);
  const first = seen.length;
  expect(first).toBeGreaterThan(0);
  // And again before the new version is up: one more request, the same task.
  item.lastNote = { at: "2026-11-14T10:20:00-03:00", by: "client", text: "e a cor" };
  expect((await portalTasksTick(deps, portal))?.changes).toMatchObject([{ from: "adjusting", to: "adjusting" }]);
  await drainOutbox(f.db, handlers);

  const runs = await runsOf(f.agent.id);
  expect(runs.length).toBeGreaterThanOrEqual(2);
  expect(runs.every((r) => r.issueId === task.id || r.channelId === task.conversationChannelId)).toBe(true);
  expect(seen.length).toBeGreaterThan(first);
  resumedAll(seen);
  expect((await bindingsOf(f.agent.id)).map((b) => b.conversation)).toEqual([task.id]);
});

test("a block's reply: it goes where the block is, and resumes the session that showed it", async () => {
  f = await setup();
  await cliAgent(f);
  const { seen, handlers } = cli();
  const asked = await post(f, "@dev simula o desconto");
  await drainOutbox(f.db, handlers);
  const [run] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(and(eq(schema.agentRuns.agentId, f.agent.id), eq(schema.agentRuns.triggerMessageId, asked.id)));
  if (!run) throw new Error("no run");
  // The block that run showed, made by its own `show_block`.
  const ctx: ToolContext = {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: run.channelId,
    threadRootId: run.threadRootId,
    triggerMessageId: run.triggerMessageId,
  };
  const show = (await createBlockToolSource(f.artifactDeps).tools(ctx)).find((t) => t.name === "show_block");
  if (!show) throw new Error("no show_block");
  const shown = await show.execute(
    { title: "Simulador", html: '<ac-slider name="x" label="X" min="0" max="10"></ac-slider>' },
    ctx,
  );
  const block = (shown.data as { artifact: { id: string } }).artifact;

  const reply = await replyToBlock({ ...f.artifactDeps, pubsub: f.pubsub }, f.owner.id, f.org.id, block.id, {
    text: "Usar 15%",
  });
  expect(reply.meta.blockReply).toMatchObject({ id: block.id });
  await drainOutbox(f.db, handlers);

  expect(await runsOf(f.agent.id)).toHaveLength(2);
  expect(seen).toHaveLength(2);
  resumedAll(seen);
  expect((await bindingsOf(f.agent.id)).map((b) => b.conversation)).toEqual([f.general.id]);
});

test("a WhatsApp member: relayed into their conversation with the agent, whose session the next message resumes", async () => {
  f = await setup();
  await cliAgent(f);
  const gateway = createFakeWhatsAppGateway();
  const whatsapp: WhatsAppAgentDeps = {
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
  // The job that answers a number's chat is the production one: `answerWhatsAppChat` → `relayToMember`.
  const { seen, handlers } = cli({ whatsapp });
  const account = await createWhatsAppAccount(whatsapp, f.owner.id, f.org.id, { label: "Comercial" });
  const secret = gateway.last("connect")?.token as string;
  const event = (payload: unknown) => handleWhatsAppEvent(whatsapp, secret, payload);
  await event({
    event: "Connected",
    data: { status: "open", jid: "5511911112222:3@s.whatsapp.net", pushName: "Ana" },
    instanceId: "instance-1",
  });
  const ANA = "5511999990000@s.whatsapp.net";
  let seq = 0;
  const hears = async (body: string) => {
    const id = `IN${++seq}`;
    await event({
      event: "Message",
      data: {
        Info: {
          Chat: ANA,
          Sender: ANA,
          IsFromMe: false,
          ID: id,
          PushName: "Ana",
          Timestamp: new Date(Date.now() + seq).toISOString(),
        },
        Message: { conversation: body },
      },
      instanceId: "instance-1",
    });
    const [stored] = await f.db.select().from(schema.whatsappMessages).where(eq(schema.whatsappMessages.waId, id));
    if (!stored) throw new Error("not stored");
    return stored.chatId;
  };
  // Ana writes before the number has its agent; she is marked as the workspace's member, then the agent is put on.
  const chatId = await hears("oi");
  await setWhatsAppContact(whatsapp, f.owner.id, f.org.id, account.id, chatId, { member: f.owner.id });
  await updateWhatsAppAccount(whatsapp, f.owner.id, f.org.id, account.id, { agentId: f.agent.id, agentOn: true });

  // The number waits a few seconds before answering (`agentWaitSeconds`): past that wait, the queued job runs.
  const answer = async () => {
    await f.db
      .update(schema.outbox)
      .set({ nextAttemptAt: new Date() })
      .where(and(eq(schema.outbox.kind, WHATSAPP_AGENT_JOB), eq(schema.outbox.status, "pending")));
    await drainOutbox(f.db, handlers);
  };
  await hears("manda o relatório da semana");
  await answer();
  await hears("e o do mês também");
  await answer();

  const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
  const relayed = await f.db
    .select({ meta: schema.messages.meta })
    .from(schema.messages)
    .where(and(eq(schema.messages.channelId, dm.id), eq(schema.messages.authorType, "person")));
  expect(relayed.length).toBe(2);
  expect(relayed.every((m) => (m.meta.whatsapp as { chatId?: string } | undefined)?.chatId === chatId)).toBe(true);
  expect((await runsOf(f.agent.id)).filter((r) => r.channelId === dm.id)).toHaveLength(2);
  expect(seen).toHaveLength(2);
  resumedAll(seen);
  expect((await bindingsOf(f.agent.id)).map((b) => b.conversation)).toEqual([dm.id]);
});

test("a notice: a wait's result delivered into the conversation that waits resumes that conversation's session", async () => {
  f = await setup();
  await cliAgent(f);
  const { seen, handlers } = cli();
  const root = await post(f, "Deploy da semana");
  await post(f, "@dev sobe o staging", root.id);
  await drainOutbox(f.db, handlers);

  const delivered = await f.db.transaction((tx) =>
    deliverNotice(tx, {
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadId: root.id,
      hop: 0,
      stretchId: null,
      notice: { kind: "wait_result", text: "Staging is on Railway.", from: "@infra" },
    }),
  );
  await publishDelivery(f.pubsub, delivered);
  expect(delivered.runs).toHaveLength(1);
  await drainOutbox(f.db, handlers);

  expect(await runsOf(f.agent.id)).toHaveLength(2);
  expect(seen).toHaveLength(2);
  resumedAll(seen);
  expect((await bindingsOf(f.agent.id)).map((b) => b.conversation)).toEqual([root.id]);
});
