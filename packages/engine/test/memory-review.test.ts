import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import {
  addChannelMember,
  closeThread,
  createAgent,
  createCredential,
  createJobHandlers,
  createOrganization,
  dismissSkillSuggestion,
  drainOutbox,
  enableCaches,
  enqueueIdleMemoryReviews,
  ForbiddenError,
  fenceFor,
  flushHeldNotices,
  getMemoryReviewSettings,
  insertMessage,
  MEMORY_REVIEW_IDLE_MS,
  MEMORY_REVIEW_JOB,
  MEMORY_REVIEW_TURN_LINE,
  NotFoundError,
  openDm,
  postPersonMessage,
  recordReviewTurn,
  runMemoryReviewJob,
  SKILL_REVISION_TURN_LINE,
  saveSkillSuggestion,
  setAgentAudience,
  setAgentEditors,
  setAgentPaused,
  setMemoryReviewSettings,
  setSeparateOperation,
  setWorkspacePause,
  startSession,
  ValidationError,
} from "../src";
import { addMember, addUser, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  enableCaches(false);
  await f?.close();
});

async function createRunRow(
  fixture: Fixture,
  opts: {
    agentId?: string;
    channelId: string;
    threadRootId?: string;
    triggerMessageId?: string;
    status?: "queued" | "running" | "done" | "failed";
    background?: boolean;
  },
) {
  const triggerMessageId = opts.triggerMessageId ?? Bun.randomUUIDv7();
  const [run] = await fixture.db
    .insert(schema.agentRuns)
    .values({
      orgId: fixture.org.id,
      agentId: opts.agentId ?? fixture.agent.id,
      channelId: opts.channelId,
      threadRootId: opts.threadRootId ?? triggerMessageId,
      triggerMessageId,
      trigger: "mention",
      hop: 1,
      status: opts.status ?? "done",
      background: opts.background ?? false,
    })
    .returning();
  if (!run) throw new Error("run insert failed");
  return run;
}

describe("MemoryReview orchestrator, triggers, concurrency and skill modes", () => {
  test("settings read/write with audit and exclusions (channel, routine, agentsDm, failed run, interval 0)", async () => {
    f = await setup();
    const initial = await getMemoryReviewSettings(f.db, f.owner.id, f.org.id);
    expect(initial).toEqual({ interval: 0, skillLearning: "automatic", canEdit: true });

    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    const dmMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: f.owner.id },
      body: "Oi",
    });

    // Interval 0 (Off): nothing queued.
    const offRun = await createRunRow(f, { channelId: dm.id });
    expect(await recordReviewTurn({ db: f.db }, offRun, { memoryCommitted: false })).toBe(false);

    // Enable 10 turns / automatic.
    const updated = await setMemoryReviewSettings(f.db, f.owner.id, f.org.id, {
      interval: 10,
      skillLearning: "automatic",
    });
    expect(updated).toEqual({ interval: 10, skillLearning: "automatic", canEdit: true });

    // Channel (non-DM): excluded.
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "No canal",
    });
    const chRun = await createRunRow(f, { channelId: f.general.id });
    expect(await recordReviewTurn({ db: f.db }, chRun, { memoryCommitted: false })).toBe(false);

    // Routine (background): excluded.
    const bgRun = await createRunRow(f, { channelId: dm.id, background: true });
    expect(await recordReviewTurn({ db: f.db }, bgRun, { memoryCommitted: false })).toBe(false);

    // Failed run: excluded.
    const failedRun = await createRunRow(f, { channelId: dm.id, status: "failed" });
    expect(await recordReviewTurn({ db: f.db }, failedRun, { memoryCommitted: false })).toBe(false);

    // Agent-only DM: excluded.
    const otherAgent = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Ops", handle: "ops", role: "Ops", instructions: "Ops.", credentialId: f.credential.id },
      { model: "claude-sonnet-5-5" },
    );
    const [agentsDm] = await f.db
      .insert(schema.channels)
      .values({
        orgId: f.org.id,
        kind: "dm",
        name: "agents-dm",
        dmKey: [f.agent.id, otherAgent.id]
          .sort()
          .map((id) => `a:${id}`)
          .join("|"),
      })
      .returning();
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: agentsDm!.id,
      author: { type: "agent", agentId: otherAgent.id, runId: null, hop: 1, stretchId: null },
      body: "Hey peer",
    });
    const adRun = await createRunRow(f, { channelId: agentsDm!.id });
    expect(await recordReviewTurn({ db: f.db }, adRun, { memoryCommitted: false })).toBe(false);

    const states = await f.db
      .select()
      .from(schema.memoryReviewState)
      .where(eq(schema.memoryReviewState.orgId, f.org.id));
    expect(states).toHaveLength(0);
  });

  test("triggers: turn count, memoryCommitted reset, idle sweep, chat clear, and side thread close", async () => {
    f = await setup();
    await setMemoryReviewSettings(f.db, f.owner.id, f.org.id, { interval: 10, skillLearning: "automatic" });
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    const dmMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: f.owner.id },
      body: "Vamos começar",
    });

    // 3 turns -> not at interval 10 yet.
    for (let i = 0; i < 3; i++) {
      const r = await createRunRow(f, { channelId: dm.id });
      expect(await recordReviewTurn({ db: f.db }, r, { memoryCommitted: false })).toBe(false);
    }

    // memoryCommitted resets counter to 0, keeping cursor when skillLearning !== "off".
    const commitRun = await createRunRow(f, { channelId: dm.id });
    await recordReviewTurn({ db: f.db }, commitRun, { memoryCommitted: true });
    const [state] = await f.db
      .select()
      .from(schema.memoryReviewState)
      .where(eq(schema.memoryReviewState.channelId, dm.id));
    expect(state?.turnsSinceReview).toBe(0);
    expect(state?.lastReviewedMessageId).toBeNull();

    // 3 turns + 16 min idle -> idle sweep enqueues MEMORY_REVIEW_JOB.
    for (let i = 0; i < 3; i++) {
      const r = await createRunRow(f, { channelId: dm.id });
      await recordReviewTurn({ db: f.db }, r, { memoryCommitted: false });
    }
    const future = new Date(Date.now() + MEMORY_REVIEW_IDLE_MS + 60_000);
    const queuedIdle = await enqueueIdleMemoryReviews({ db: f.db }, future);
    expect(queuedIdle).toBe(1);

    // Clear outbox to test turn-count trigger reaching 10.
    await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, MEMORY_REVIEW_JOB));
    for (let i = 0; i < 6; i++) {
      const r = await createRunRow(f, { channelId: dm.id });
      expect(await recordReviewTurn({ db: f.db }, r, { memoryCommitted: false })).toBe(false);
    }
    const tenth = await createRunRow(f, { channelId: dm.id });
    expect(await recordReviewTurn({ db: f.db }, tenth, { memoryCommitted: false })).toBe(true);

    // Clear outbox and test "Nova sessão" (chat clear).
    await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, MEMORY_REVIEW_JOB));
    await startSession(f.db, f.owner.id, f.org.id, dm.id);
    const clearJobs = await f.db
      .select()
      .from(schema.outbox)
      .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, MEMORY_REVIEW_JOB)));
    expect(clearJobs).toHaveLength(1);
    const clearPayload = clearJobs[0]?.payload as { reason?: string } | undefined;
    expect(clearPayload?.reason).toBe("clear");

    // Side thread inside DM: 1 turn + closeThread -> triggers review.
    await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, MEMORY_REVIEW_JOB));
    const reply = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      threadId: dmMsg.id,
      author: { type: "person", userId: f.owner.id },
      body: "Thread lateral",
    });
    const threadRun = await createRunRow(f, {
      channelId: dm.id,
      threadRootId: dmMsg.id,
      triggerMessageId: reply.id,
    });
    await recordReviewTurn({ db: f.db }, threadRun, { memoryCommitted: false });
    await closeThread({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dmMsg.id);
    const closeJobs = await f.db
      .select()
      .from(schema.outbox)
      .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, MEMORY_REVIEW_JOB)));
    expect(closeJobs).toHaveLength(1);
    const closePayload = closeJobs[0]?.payload as { reason?: string; threadId?: string } | undefined;
    expect(closePayload?.reason).toBe("thread_closed");
    expect(closePayload?.threadId).toBe(dmMsg.id);
  });

  test("automatic mode writes memory + skill in 2 calls, holds notice during active run, and flushes on turn end", async () => {
    let callCount = 0;
    f = await setup({
      reply: () => {
        callCount++;
        if (callCount === 1) {
          return {
            chunks: [
              JSON.stringify({
                skill: {
                  action: "create",
                  signal: "correction",
                  name: "Relatorio semanal",
                  message: "Sempre ordenar métricas por receita antes de enviar o relatório.",
                },
                operations: [
                  { type: "add", text: "Cliente Aurora usa deploy às sextas", inclusion: "essential", kind: "fact" },
                ],
              }),
            ],
          };
        }
        return {
          chunks: [
            JSON.stringify({
              description: "Gera o relatório semanal ordenado por receita.",
              instructions: "# Relatório semanal\n1. Coletar métricas.\n2. Ordenar por receita decrescente.",
            }),
          ],
        };
      },
    });
    await setMemoryReviewSettings(f.db, f.owner.id, f.org.id, { interval: 10, skillLearning: "automatic" });
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    const m1 = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: f.owner.id },
      body: "O cliente Aurora faz deploy às sextas e no relatório semanal sempre ordene por receita.",
    });

    // Simulate an active running turn during the review so silent lines are held instead of interrupting.
    const activeRun = await createRunRow(f, {
      channelId: dm.id,
      triggerMessageId: m1.id,
      status: "running",
    });

    const result = await runMemoryReviewJob(f.context, {
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: dm.id,
      threadId: null,
      reason: "turns",
    });

    expect(result.status).toBe("done");
    expect(result.changes).toBe(1);
    expect(result.skillAction).toBe("created");
    expect(callCount).toBe(2);

    // Notices were held because a run was active.
    const [state] = await f.db
      .select()
      .from(schema.memoryReviewState)
      .where(eq(schema.memoryReviewState.channelId, dm.id));
    expect(state?.heldNotices).toHaveLength(2);

    // Completing the run flushes both silent notices to the DM.
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, activeRun.id));
    const flushed = await flushHeldNotices(
      { db: f.db, pubsub: f.pubsub },
      { orgId: f.org.id, agentId: f.agent.id, channelId: dm.id, threadId: null },
    );
    expect(flushed).toBe(2);

    const dmMsgs = await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, dm.id));
    expect(dmMsgs.some((m) => (m.meta as Record<string, unknown>)?.memoryReview === true)).toBe(true);
    expect(dmMsgs.some((m) => m.body.includes("Skill criada"))).toBe(true);

    // Separate operation fence catches "Aurora" from the saved local fact even without reflectThread.
    await setSeparateOperation(f.db, f.owner.id, f.org.id, { on: true });
    const otherOrgId = crypto.randomUUID();
    const fence = await fenceFor(f.db, [f.org.id, otherOrgId]);
    expect(fence.on).toBe(true);
    expect(fence.foreignTo("Prepare o relatório do Aurora amanhã", otherOrgId)).toBe(true);
  });

  test("ask mode posts suggestion card and saveSkillSuggestion runs writer idempotently without full turn", async () => {
    let callCount = 0;
    f = await setup({
      reply: () => {
        callCount++;
        if (callCount === 1) {
          return {
            chunks: [
              JSON.stringify({
                skill: {
                  action: "create",
                  signal: "technique",
                  name: "Deploy sem downtime",
                  message: "Quer que eu salve uma skill com o passo de drenar conexões antes do deploy?",
                },
                operations: [],
              }),
            ],
          };
        }
        return {
          chunks: [
            JSON.stringify({
              description: "Executa deploy drenando conexões antes do restart.",
              instructions: "# Deploy sem downtime\n1. Drenar conexões ativas.\n2. Reiniciar o serviço.",
            }),
          ],
        };
      },
    });
    await setMemoryReviewSettings(f.db, f.owner.id, f.org.id, { interval: 10, skillLearning: "ask" });
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: f.owner.id },
      body: "Sempre drene as conexões antes de reiniciar no deploy.",
    });

    const review = await runMemoryReviewJob(f.context, {
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: dm.id,
      threadId: null,
    });
    expect(review.status).toBe("done");
    expect(review.skillAction).toBe("suggested");
    expect(callCount).toBe(1);

    const dmMsgs = await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, dm.id));
    const card = dmMsgs.find((m) => (m.meta as Record<string, unknown>)?.skillSuggestion != null);
    expect(card).toBeDefined();

    // Clicking Save runs the tool-less writer (1 call) and marks saved.
    const saved1 = await saveSkillSuggestion(f.context, f.owner.id, f.org.id, f.agent.id, card!.id);
    expect(saved1.alreadySaved).toBe(false);
    expect(saved1.action).toBe("created");
    expect(callCount).toBe(2);

    // Second click is idempotent (no extra model call).
    const saved2 = await saveSkillSuggestion(f.context, f.owner.id, f.org.id, f.agent.id, card!.id);
    expect(saved2.alreadySaved).toBe(true);
    expect(saved2.skillId).toBe(saved1.skillId);
    expect(callCount).toBe(2);

    // No agent_run was created by Save.
    const runs = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.orgId, f.org.id));
    expect(runs).toHaveLength(0);
  });

  test("automatic writer failure falls back to Ask-first card, and concurrent job defers cleanly", async () => {
    let callCount = 0;
    f = await setup({
      reply: () => {
        callCount++;
        if (callCount === 1) {
          return {
            chunks: [
              JSON.stringify({
                skill: {
                  action: "create",
                  signal: "correction",
                  name: "Revisao de codigo",
                  message: "Sempre rodar lint antes de abrir PR.",
                },
                operations: [],
              }),
            ],
          };
        }
        // Second call returns invalid JSON -> writer fails -> falls back to Ask card!
        return { chunks: ["not valid json"] };
      },
    });
    await setMemoryReviewSettings(f.db, f.owner.id, f.org.id, { interval: 10, skillLearning: "automatic" });
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: f.owner.id },
      body: "Sempre rode lint antes de abrir PR.",
    });

    const res = await runMemoryReviewJob(f.context, {
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: dm.id,
      threadId: null,
    });
    expect(res.status).toBe("done");
    expect(res.skillAction).toBe("suggested");

    // Dismissing the fallback card marks it dismissed.
    const dmMsgs = await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, dm.id));
    const card = dmMsgs.find((m) => (m.meta as Record<string, unknown>)?.skillSuggestion != null);
    expect(card).toBeDefined();
    await dismissSkillSuggestion(f.db, f.owner.id, f.org.id, f.agent.id, card!.id);

    // Concurrency test: mark running_since = now and verify second call defers & sets pending = true.
    await f.db
      .update(schema.memoryReviewState)
      .set({ runningSince: new Date(), pending: false })
      .where(eq(schema.memoryReviewState.channelId, dm.id));
    const deferred = await runMemoryReviewJob(f.context, {
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: dm.id,
      threadId: null,
      reason: "clear",
    });
    expect(deferred.status).toBe("deferred");
    const [st] = await f.db
      .select()
      .from(schema.memoryReviewState)
      .where(eq(schema.memoryReviewState.channelId, dm.id));
    expect(st?.pending).toBe(true);
    expect(st?.pendingReason).toBe("clear");
  });

  test("saveSkillSuggestion and dismissSkillSuggestion enforce agent edit rights, authorAgentId match, and org isolation", async () => {
    let modelCalls = 0;
    f = await setup({
      reply: () => {
        modelCalls++;
        return {
          chunks: [
            JSON.stringify({
              description: "Generates the weekly audit digest.",
              instructions: "# Weekly audit digest\n1. Query open tasks.\n2. Format totals and send.",
            }),
          ],
        };
      },
    });

    // Private agent owned by `owner` (audience = owner only) + another agent owned by `owner`.
    await setAgentAudience(f.db, f.owner.id, f.org.id, f.agent.id, { mode: "owner", userIds: [] });
    const otherAgent = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Ops", handle: "ops", role: "Ops", instructions: "Ops.", credentialId: f.credential.id },
      { model: "claude-sonnet-5-5" },
    );

    // Ordinary member, named editor, and a member with `manage_agents` key alone (not admin, outside private audience).
    const member = await addMember(f.db, f.org.id, "member", "member");
    const editor = await addMember(f.db, f.org.id, "member", "editor");
    const keyOnly = await addMember(f.db, f.org.id, "member", "keyonly");
    for (const u of [member, editor, keyOnly]) {
      await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: u.id });
    }
    const [manageRole] = await f.db
      .insert(schema.orgRoles)
      .values({ orgId: f.org.id, name: "Managers", kind: "custom", permissions: ["manage_agents"] })
      .returning();
    if (!manageRole) throw new Error("manageRole insert failed");
    await f.db
      .insert(schema.organizationMemberRoles)
      .values({ orgId: f.org.id, userId: keyOnly.id, roleId: manageRole.id });
    await setAgentEditors(f.db, f.owner.id, f.org.id, f.agent.id, { userIds: [editor.id], roleIds: [] });

    // Second organization and outsider.
    const outsider = await addUser(f.db, "outsider");
    const otherOrg = await createOrganization(f.db, outsider.id, { name: "Other Org" });
    const otherCred = await createCredential(f.db, f.keyWrapper, outsider.id, otherOrg.organization.id, {
      provider: "anthropic",
      label: "other",
      apiKey: "sk-other-key",
    });
    const otherOrgAgent = await createAgent(
      f.db,
      outsider.id,
      otherOrg.organization.id,
      { name: "Other", handle: "other", role: "Helper", instructions: "Help.", credentialId: otherCred.id },
      { model: "claude-sonnet-5-5" },
    );

    // Post skill-suggestion cards for f.agent in the shared #general channel (readable by all org members).
    const cardToSave = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
      body: "Salvar skill weekly-audit?",
      meta: {
        memoryReview: true,
        skillSuggestion: {
          action: "create",
          name: "weekly-audit",
          lesson: "Sempre conferindo totais antes de publicar.",
          status: "pending",
        },
      },
    });
    const cardToDismiss = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
      body: "Salvar skill discard-me?",
      meta: {
        memoryReview: true,
        skillSuggestion: {
          action: "create",
          name: "discard-me",
          lesson: "Passo dispensável.",
          status: "pending",
        },
      },
    });
    const plainMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
      body: "Resposta comum do agente.",
    });

    // Ordinary member with channel read but no edit right is refused on save and dismiss; no LLM call made.
    await expect(saveSkillSuggestion(f.context, member.id, f.org.id, f.agent.id, cardToSave.id)).rejects.toThrow(
      ForbiddenError,
    );
    await expect(dismissSkillSuggestion(f.db, member.id, f.org.id, f.agent.id, cardToDismiss.id)).rejects.toThrow(
      ForbiddenError,
    );
    expect(modelCalls).toBe(0);

    // Member with `manage_agents` workspace key alone cannot touch another person's private agent.
    await expect(saveSkillSuggestion(f.context, keyOnly.id, f.org.id, f.agent.id, cardToSave.id)).rejects.toThrow(
      ForbiddenError,
    );
    await expect(dismissSkillSuggestion(f.db, keyOnly.id, f.org.id, f.agent.id, cardToDismiss.id)).rejects.toThrow(
      ForbiddenError,
    );
    expect(modelCalls).toBe(0);

    // Passing another agent's messageId is refused even when caller can edit the target agent.
    await expect(saveSkillSuggestion(f.context, f.owner.id, f.org.id, otherAgent.id, cardToSave.id)).rejects.toThrow(
      NotFoundError,
    );
    await expect(dismissSkillSuggestion(f.db, f.owner.id, f.org.id, otherAgent.id, cardToDismiss.id)).rejects.toThrow(
      NotFoundError,
    );

    // Non-suggestion message from the same agent is refused.
    await expect(saveSkillSuggestion(f.context, f.owner.id, f.org.id, f.agent.id, plainMsg.id)).rejects.toThrow(
      ValidationError,
    );
    await expect(dismissSkillSuggestion(f.db, f.owner.id, f.org.id, f.agent.id, plainMsg.id)).rejects.toThrow(
      ValidationError,
    );

    // Another org is refused (both targeting f.org and passing card id under otherOrg).
    await expect(saveSkillSuggestion(f.context, outsider.id, f.org.id, f.agent.id, cardToSave.id)).rejects.toThrow(
      ForbiddenError,
    );
    await expect(dismissSkillSuggestion(f.db, outsider.id, f.org.id, f.agent.id, cardToDismiss.id)).rejects.toThrow(
      ForbiddenError,
    );
    await expect(
      saveSkillSuggestion(f.context, outsider.id, otherOrg.organization.id, otherOrgAgent.id, cardToSave.id),
    ).rejects.toThrow(NotFoundError);
    await expect(
      dismissSkillSuggestion(f.db, outsider.id, otherOrg.organization.id, otherOrgAgent.id, cardToDismiss.id),
    ).rejects.toThrow(NotFoundError);
    expect(modelCalls).toBe(0);

    // Named editor can save and dismiss.
    const saved = await saveSkillSuggestion(f.context, editor.id, f.org.id, f.agent.id, cardToSave.id);
    expect(saved.alreadySaved).toBe(false);
    expect(saved.action).toBe("created");
    expect(modelCalls).toBe(1);

    const dismissed = await dismissSkillSuggestion(f.db, editor.id, f.org.id, f.agent.id, cardToDismiss.id);
    expect(dismissed).toEqual({ dismissed: true });
    const [reloaded] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, cardToDismiss.id));
    expect((reloaded?.meta as { skillSuggestion?: { status?: string } })?.skillSuggestion?.status).toBe("dismissed");
  });

  test("changing memory review settings invalidates the org cache for the very next run", async () => {
    const seenPrompts: string[] = [];
    f = await setup({
      askAgent: true,
      reply: (req) => {
        if (!req.outputSchema) {
          seenPrompts.push(typeof req.system === "string" ? req.system : req.system.map((b) => b.text).join("\n"));
        }
        return { chunks: [req.outputSchema ? '{"needs_agent":0,"scores":[],"reason":"none"}' : "ok"] };
      },
    });
    enableCaches(true);
    const handlers = createJobHandlers(f.jobDeps);
    const postDeps = { db: f.db, pubsub: f.pubsub };

    // Run 1: default interval 0 -> cached as off, turn line absent.
    await postPersonMessage(postDeps, f.owner.id, f.org.id, f.general.id, { body: "@dev primeiro turno" });
    await drainOutbox(f.db, handlers);
    expect(seenPrompts).toHaveLength(1);
    expect(seenPrompts[0]).not.toContain(MEMORY_REVIEW_TURN_LINE);

    // Enable interval 10 + automatic -> cache invalidated, next run sees both turn lines.
    await setMemoryReviewSettings(f.db, f.owner.id, f.org.id, { interval: 10, skillLearning: "automatic" });
    await postPersonMessage(postDeps, f.owner.id, f.org.id, f.general.id, { body: "@dev segundo turno" });
    await drainOutbox(f.db, handlers);
    expect(seenPrompts).toHaveLength(2);
    expect(seenPrompts[1]).toContain(MEMORY_REVIEW_TURN_LINE);
    expect(seenPrompts[1]).toContain(SKILL_REVISION_TURN_LINE);

    // Switch skillLearning to ask -> cache invalidated, skill revision line dropped while memory review stays on.
    await setMemoryReviewSettings(f.db, f.owner.id, f.org.id, { skillLearning: "ask" });
    await postPersonMessage(postDeps, f.owner.id, f.org.id, f.general.id, { body: "@dev terceiro turno" });
    await drainOutbox(f.db, handlers);
    expect(seenPrompts).toHaveLength(3);
    expect(seenPrompts[2]).toContain(MEMORY_REVIEW_TURN_LINE);
    expect(seenPrompts[2]).not.toContain(SKILL_REVISION_TURN_LINE);

    // Disable again -> cache invalidated, next run drops memory review guidance.
    await setMemoryReviewSettings(f.db, f.owner.id, f.org.id, { interval: 0 });
    await postPersonMessage(postDeps, f.owner.id, f.org.id, f.general.id, { body: "@dev quarto turno" });
    await drainOutbox(f.db, handlers);
    expect(seenPrompts).toHaveLength(4);
    expect(seenPrompts[3]).not.toContain(MEMORY_REVIEW_TURN_LINE);
  });

  test("guardrails pause (autonomy, allAgents, agentIds) stops memory review jobs and idle sweep without calling the model", async () => {
    let modelCalls = 0;
    f = await setup({
      reply: () => {
        modelCalls++;
        return { chunks: ['{"operations":[],"skill":null}'] };
      },
    });
    await setMemoryReviewSettings(f.db, f.owner.id, f.org.id, { interval: 10, skillLearning: "ask" });
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    for (let i = 0; i < 3; i++) {
      await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: dm.id,
        author: { type: "person", userId: f.owner.id },
        body: `Turno ${i}`,
      });
      const run = await createRunRow(f, { channelId: dm.id });
      await recordReviewTurn({ db: f.db }, run, { memoryCommitted: false });
    }
    const future = new Date(Date.now() + MEMORY_REVIEW_IDLE_MS + 60_000);
    const payload = { orgId: f.org.id, agentId: f.agent.id, channelId: dm.id, threadId: null, reason: "idle" };

    // 1. pause.autonomy blocks both enqueueIdleMemoryReviews and runMemoryReviewJob.
    await setWorkspacePause(f.db, f.owner.id, f.org.id, { autonomy: true, reason: "pause autonomous" });
    expect(await enqueueIdleMemoryReviews({ db: f.db }, future)).toBe(0);
    expect(await runMemoryReviewJob(f.context, payload)).toEqual({ status: "skipped", changes: 0 });
    expect(modelCalls).toBe(0);

    // 2. pause.allAgents blocks both enqueueIdleMemoryReviews and runMemoryReviewJob.
    await setWorkspacePause(f.db, f.owner.id, f.org.id, { autonomy: false, allAgents: true, reason: "pause all" });
    expect(await enqueueIdleMemoryReviews({ db: f.db }, future)).toBe(0);
    expect(await runMemoryReviewJob(f.context, payload)).toEqual({ status: "skipped", changes: 0 });
    expect(modelCalls).toBe(0);

    // 3. pause.agentIds blocks that agent specifically.
    await setWorkspacePause(f.db, f.owner.id, f.org.id, { allAgents: false });
    await setAgentPaused(f.db, f.owner.id, f.org.id, f.agent.id, { paused: true, reason: "pause dev" });
    expect(await enqueueIdleMemoryReviews({ db: f.db }, future)).toBe(0);
    expect(await runMemoryReviewJob(f.context, payload)).toEqual({ status: "skipped", changes: 0 });
    expect(modelCalls).toBe(0);

    // 4. saveSkillSuggestion (human clicked Save): blocked by agentIds/allAgents, allowed under autonomy-only pause.
    const sugCard = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
      body: "Salvar skill de relatório?",
      meta: {
        skillSuggestion: {
          action: "create",
          name: "relatorio-mensal",
          lesson: "Gerar relatório mensal padronizado.",
          status: "pending",
        },
      },
    });
    await expect(saveSkillSuggestion(f.context, f.owner.id, f.org.id, f.agent.id, sugCard.id)).rejects.toThrow(
      ForbiddenError,
    );
    expect(modelCalls).toBe(0);

    await setAgentPaused(f.db, f.owner.id, f.org.id, f.agent.id, { paused: false });
    await setWorkspacePause(f.db, f.owner.id, f.org.id, { allAgents: true });
    await expect(saveSkillSuggestion(f.context, f.owner.id, f.org.id, f.agent.id, sugCard.id)).rejects.toThrow(
      ForbiddenError,
    );
    expect(modelCalls).toBe(0);

    // 5. Once unpaused, idle sweep enqueues and runMemoryReviewJob runs normally.
    await setWorkspacePause(f.db, f.owner.id, f.org.id, { allAgents: false, autonomy: false });
    expect(await enqueueIdleMemoryReviews({ db: f.db }, future)).toBe(1);
    expect((await runMemoryReviewJob(f.context, payload)).status).toBe("done");
    expect(modelCalls).toBe(1);
  });
});
