import { afterEach, describe, expect, test } from "bun:test";
import { createFakeLiveActivitySender } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  addChannelMember,
  addRunStep,
  createAgent,
  drainOutbox,
  endLiveActivity,
  joinChannel,
  LIVE_ACTIVITY_LINGER_MS,
  LIVE_ACTIVITY_MAX_MS,
  LIVE_ACTIVITY_REFRESH_MS,
  liveActivityStartFor,
  liveActivityStateFor,
  liveAnswers,
  livePhaseOf,
  liveSteps,
  liveSummary,
  liveTitle,
  liveUrgent,
  postPersonMessage,
  registerLiveActivity,
  sameLiveState,
  setLiveActivityPresence,
  syncLiveActivities,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const TOKEN = "ab12".repeat(20);
const facts = { waitingMachineId: null, pending: null, brainWait: null, outage: false };

/** The owner asks the agent for work: the message and the activity's start, the run still in line. */
async function asked(body = "@dev revisa a Lâmina 21") {
  f ??= await setup();
  const message = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body,
  });
  const start = await liveActivityStartFor(f.db, f.owner.id, f.org.id, message.id, "pt-BR");
  if (!start) throw new Error("no run");
  return { message, start };
}

/** A second agent of the workspace, in `general`. */
async function rosa() {
  const agent = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    {
      name: "Rosa",
      handle: "rosa",
      role: "Design",
      instructions: "Answer briefly.",
      credentialId: f.agent.credentialId,
    },
    { model: "claude-sonnet-5-5" },
  );
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: agent.id });
  return agent;
}

/** A run parked on a question to the person (`ask_user`), with its choices. */
async function waitOnQuestion(runId: string, agentId: string, choices: string[] | null) {
  const [question] = await f.db
    .insert(schema.agentQuestions)
    .values({
      orgId: f.org.id,
      runId,
      agentId,
      channelId: f.general.id,
      toolUseId: "tu-1",
      text: "Fiz duas capas para a Ipê. Qual vai?",
      choices,
      expiresAt: new Date(Date.now() + 3600_000),
    })
    .returning();
  if (!question) throw new Error("no question");
  await f.db
    .update(schema.agentRuns)
    .set({
      status: "waiting_input",
      transcript: { pending: { calls: [{ toolUseId: "tu-1", name: "ask_user", questionId: question.id }] } },
    })
    .where(eq(schema.agentRuns.id, runId));
  return question;
}

describe("Live Activities: what one shows", () => {
  test("the words of what was asked, the answers a lock screen can carry, a plan's line", () => {
    expect(liveTitle({ body: "@dev, revisa a Lâmina 21" })).toBe("revisa a Lâmina 21");
    expect(liveTitle({ issueTitle: "Lâmina 21", body: "@dev faz" })).toBe("Lâmina 21");
    expect(liveAnswers(["Vai a 1", "Ver as duas"])).toEqual(["Vai a 1", "Ver as duas"]);
    expect(liveAnswers(["Sim"])).toEqual(["Sim"]);
    // Too many, too long, or none: the lock screen offers none and a tap opens the conversation.
    expect(liveAnswers(["a", "b", "c", "d"])).toEqual([]);
    expect(liveAnswers(["Uma resposta comprida demais para um botão"])).toEqual([]);
    expect(liveAnswers(null)).toEqual([]);
    const plan = [
      { text: "roteiro", state: "done" as const },
      { text: "cortes", state: "done" as const },
      { text: "legendas", state: "now" as const },
      { text: "exportar", state: "next" as const },
    ];
    expect(liveSteps(plan, "pt-BR")).toEqual({ stepsDone: 2, steps: 4, stepLine: "3 de 4 · legendas" });
    expect(liveSteps(plan, "en").stepLine).toBe("3 of 4 · legendas");
    expect(liveSteps(null, "pt-BR")).toEqual({ stepsDone: 0, steps: 0, stepLine: "" });
  });

  test("where a run is for the person: their wait, work (a colleague's answer too), in line, or ended", () => {
    expect(livePhaseOf({ ...facts, status: "running" })).toBe("work");
    expect(livePhaseOf({ ...facts, status: "running", waitingMachineId: "m" })).toBe("queued");
    expect(livePhaseOf({ ...facts, status: "waiting_approval" })).toBe("wait");
    const asked = { calls: [{ questionId: "q" }] };
    expect(livePhaseOf({ ...facts, status: "waiting_input", pending: asked })).toBe("wait");
    expect(livePhaseOf({ ...facts, status: "waiting_input", brainWait: { code: "plan_limit" } })).toBe("queued");
    const colleague = { calls: [{ waitId: "w1" }] };
    expect(livePhaseOf({ ...facts, status: "waiting_input", pending: colleague }, new Set(["w1"]))).toBe("work");
    expect(livePhaseOf({ ...facts, status: "waiting_input", pending: colleague })).toBe("wait");
    expect(livePhaseOf({ ...facts, status: "canceled" })).toBe("stopped");
    expect(livePhaseOf({ ...facts, status: "failed" })).toBe("failed");
  });

  test("only a new wait on the person lights the screen; the first push after the app repeats it quietly", () => {
    const work = { phase: "work", agentId: "a", questionId: "" };
    const wait = { phase: "wait" as const, agentId: "a", questionId: "q" } as Parameters<typeof liveUrgent>[1];
    expect(liveUrgent(work, wait)).toBe(true);
    expect(liveUrgent({ ...work, phase: "wait", questionId: "q" }, wait)).toBe(false);
    expect(liveUrgent(null, wait)).toBe(false);
    expect(sameLiveState({ ...wait, faces: ["a"] }, { ...wait, faces: ["a"] } as typeof wait)).toBe(true);
  });

  test("the person's own work, the agent and what was asked, from the message that started it", async () => {
    const { start } = await asked();
    expect(start.agentName).toBe("Dev");
    expect(start.since).toBeGreaterThan(0);
    expect(start.state).toMatchObject({
      phase: "queued",
      agentName: "Dev",
      role: "Developer",
      line: "Na fila · revisa a Lâmina 21",
      open: 1,
      faces: [start.agentId],
      channelId: f.general.id,
      threadId: "",
      stale: "Abra o app para ver como está",
    });
    expect(start.state.color).toMatch(/^#[0-9a-f]{6}$/);
    // At work, with the plan its computer brain keeps: the segments and the step under way.
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, start.runId));
    await addRunStep(f.db, { id: start.runId, orgId: f.org.id }, "context", {
      plan: [
        { text: "ler", state: "done" },
        { text: "revisar", state: "now" },
        { text: "responder", state: "next" },
      ],
    });
    const now = await liveActivityStateFor(f.db, f.owner.id, f.org.id, { since: start.since, locale: "pt-BR" });
    expect(now?.ended).toBe(false);
    expect(now?.state).toMatchObject({
      phase: "work",
      line: "revisa a Lâmina 21",
      stepsDone: 1,
      steps: 3,
      stepLine: "2 de 3 · revisar",
    });
  });

  test("several agents: the one waiting on the person in front with its question and answers, the others as faces", async () => {
    f = await setup();
    const second = await rosa();
    const dev = await asked("@dev revisa a Lâmina 21");
    const rosaAsk = await asked("@rosa faz a capa do carrossel");
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, dev.start.runId));
    const question = await waitOnQuestion(rosaAsk.start.runId, second.id, ["Vai a 1", "Ver as duas"]);
    const now = await liveSummary(f.db, {
      userId: f.owner.id,
      orgId: f.org.id,
      since: new Date(dev.start.since * 1000),
      locale: "pt-BR",
    });
    expect(now?.state).toMatchObject({
      phase: "wait",
      agentName: "Rosa",
      role: "Design",
      line: "Espera você · faz a capa do carrossel",
      detail: "“Fiz duas capas para a Ipê. Qual vai?”",
      answers: ["Vai a 1", "Ver as duas"],
      questionId: question.id,
      open: 2,
      faces: [second.id, dev.start.agentId],
    });
    // A question for someone else is no answer of theirs: no buttons for it here.
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    await f.db
      .update(schema.agentQuestions)
      .set({ requestedForUserId: bia.id })
      .where(eq(schema.agentQuestions.id, question.id));
    const other = await liveActivityStateFor(f.db, f.owner.id, f.org.id, { since: dev.start.since, locale: "pt-BR" });
    expect(other?.state).toMatchObject({ answers: [], questionId: "", detail: "" });
  });

  test("once everything ended: the last to end, with what it delivered, staying an hour", async () => {
    const { start } = await asked();
    await drainOutbox(f.db, f.handlers);
    await addRunStep(f.db, { id: start.runId, orgId: f.org.id }, "tool_result", {
      name: "create_issue",
      data: { issue: { number: 42 } },
    });
    const later = new Date(Date.now() + 60_000);
    const done = await liveActivityStateFor(f.db, f.owner.id, f.org.id, { since: start.since, locale: "pt-BR" }, later);
    expect(done?.ended).toBe(true);
    expect(done?.state).toMatchObject({ phase: "done", line: "revisa a Lâmina 21", detail: "#42", open: 0 });
    // Ended within half a minute of its start, alone: gone at once.
    expect(done?.dismissInMs).toBe(0);
    await f.db
      .update(schema.agentRuns)
      .set({ finishedAt: new Date(start.since * 1000 + 120_000) })
      .where(eq(schema.agentRuns.id, start.runId));
    const slow = await liveSummary(f.db, {
      userId: f.owner.id,
      orgId: f.org.id,
      since: new Date(start.since * 1000),
      locale: "pt-BR",
      now: later,
    });
    expect(slow?.dismissInMs).toBe(LIVE_ACTIVITY_LINGER_MS);
    // An hour after it ended there is nothing left to show.
    const gone = await liveSummary(f.db, {
      userId: f.owner.id,
      orgId: f.org.id,
      since: new Date(start.since * 1000),
      locale: "pt-BR",
      now: new Date(start.since * 1000 + 120_000 + LIVE_ACTIVITY_LINGER_MS + 60_000),
    });
    expect(gone).toBeNull();
  });
});

describe("Live Activities: pushed while the app is closed", () => {
  test("nothing while the app shows it; once away, the whole state quietly, then each change once and the end", async () => {
    const { start } = await asked();
    await registerLiveActivity(f.db, f.owner.id, f.org.id, { token: TOKEN, since: start.since, locale: "pt-BR" });
    const sender = createFakeLiveActivitySender();
    // A fresh token is the app's own activity, which it updates itself.
    expect(await syncLiveActivities({ db: f.db, sender })).toBe(0);
    expect(await setLiveActivityPresence(f.db, f.owner.id, TOKEN, false)).toBe(true);
    expect(await syncLiveActivities({ db: f.db, sender })).toBe(1);
    expect(sender.sent[0]).toMatchObject({ to: TOKEN, event: "update", urgent: false, state: { phase: "queued" } });
    expect(sender.sent[0]?.staleAt).toBeInstanceOf(Date);
    // Nothing changed: nothing sent, until the stale date needs moving.
    expect(await syncLiveActivities({ db: f.db, sender })).toBe(0);
    const refresh = new Date(Date.now() + LIVE_ACTIVITY_REFRESH_MS + 1000);
    expect(await syncLiveActivities({ db: f.db, sender, now: () => refresh })).toBe(1);

    await drainOutbox(f.db, f.handlers);
    expect(await syncLiveActivities({ db: f.db, sender })).toBe(1);
    const end = sender.sent.at(-1);
    expect(end).toMatchObject({ event: "end", urgent: true, state: { phase: "done" } });
    expect(end?.dismissAt).toBeInstanceOf(Date);
    const [row] = await f.db.select().from(schema.liveActivities);
    expect(row?.endedAt).toBeInstanceOf(Date);
    expect(await syncLiveActivities({ db: f.db, sender })).toBe(0);
  });

  test("a new wait on the person goes urgent; while the app is open only the end goes", async () => {
    f = await setup();
    const { start } = await asked();
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, start.runId));
    await registerLiveActivity(f.db, f.owner.id, f.org.id, { token: TOKEN, since: start.since, locale: "pt-BR" });
    await setLiveActivityPresence(f.db, f.owner.id, TOKEN, false);
    const sender = createFakeLiveActivitySender();
    expect(await syncLiveActivities({ db: f.db, sender })).toBe(1);
    await waitOnQuestion(start.runId, start.agentId, ["Sim", "Não"]);
    expect(await syncLiveActivities({ db: f.db, sender })).toBe(1);
    expect(sender.sent[1]).toMatchObject({ urgent: true, state: { phase: "wait", answers: ["Sim", "Não"] } });
    // Back in the app: it shows the activity itself; the run's end still goes.
    await setLiveActivityPresence(f.db, f.owner.id, TOKEN, true);
    await f.db
      .update(schema.agentRuns)
      .set({ status: "running", transcript: null })
      .where(eq(schema.agentRuns.id, start.runId));
    expect(await syncLiveActivities({ db: f.db, sender })).toBe(0);
    await f.db
      .update(schema.agentRuns)
      .set({ status: "failed", finishedAt: new Date() })
      .where(eq(schema.agentRuns.id, start.runId));
    expect(await syncLiveActivities({ db: f.db, sender })).toBe(1);
    expect(sender.sent.at(-1)).toMatchObject({ event: "end", state: { phase: "failed" } });
  });

  test("only the person who sent it, and only a member; a token is never taken over", async () => {
    const { message, start } = await asked();
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    await expect(liveActivityStartFor(f.db, bia.id, f.org.id, message.id, "pt-BR")).rejects.toThrow();
    const outsider = await addMember(f.db, f.org.id, "member", "Caio");
    await f.db.delete(schema.organizationMembers).where(eq(schema.organizationMembers.userId, outsider.id));
    await expect(
      liveActivityStateFor(f.db, outsider.id, f.org.id, { since: start.since, locale: "pt-BR" }),
    ).rejects.toThrow();
    // Bia's state shows only her own work: none here.
    expect(await liveActivityStateFor(f.db, bia.id, f.org.id, { since: start.since, locale: "pt-BR" })).toBeNull();

    await registerLiveActivity(f.db, f.owner.id, f.org.id, { token: TOKEN, since: start.since, locale: "pt-BR" });
    await joinChannel(f.db, bia.id, f.org.id, f.general.id);
    await expect(
      registerLiveActivity(f.db, bia.id, f.org.id, { token: TOKEN, since: start.since, locale: "pt-BR" }),
    ).rejects.toThrow();
    expect(await setLiveActivityPresence(f.db, bia.id, TOKEN, false)).toBe(false);
    const [row] = await f.db.select().from(schema.liveActivities);
    expect(row).toMatchObject({ userId: f.owner.id });
  });

  test("an activity Apple says is gone, one ended on the phone, and one past eight hours are sent no more", async () => {
    const { start } = await asked();
    const away = async (token: string) => {
      await registerLiveActivity(f.db, f.owner.id, f.org.id, { token, since: start.since, locale: "en" });
      await setLiveActivityPresence(f.db, f.owner.id, token, false);
    };
    await away(TOKEN);
    expect(await syncLiveActivities({ db: f.db, sender: createFakeLiveActivitySender({ gone: [TOKEN] }) })).toBe(0);
    const [gone] = await f.db.select().from(schema.liveActivities);
    expect(gone?.endedAt).toBeInstanceOf(Date);

    // Registered again (a new activity), then ended on the phone.
    const other = "cd34".repeat(20);
    await away(other);
    expect(await endLiveActivity(f.db, f.owner.id, other)).toBe(true);
    expect(await syncLiveActivities({ db: f.db, sender: createFakeLiveActivitySender() })).toBe(0);

    // A third, eight hours on: ended with an end push.
    const late = "ef56".repeat(20);
    await away(late);
    const fresh = createFakeLiveActivitySender();
    const later = new Date(start.since * 1000 + LIVE_ACTIVITY_MAX_MS + 1000);
    await f.db
      .update(schema.agentRuns)
      .set({ status: "running" })
      .where(and(eq(schema.agentRuns.id, start.runId), eq(schema.agentRuns.orgId, f.org.id)));
    expect(await syncLiveActivities({ db: f.db, sender: fresh, now: () => later })).toBe(1);
    expect(fresh.sent[0]?.event).toBe("end");
    const open = await f.db.select().from(schema.liveActivities).where(eq(schema.liveActivities.token, late));
    expect(open[0]?.endedAt).toBeInstanceOf(Date);
  });

  test("work that left nothing to show takes its activity off the lock screen at once", async () => {
    const { start } = await asked();
    await registerLiveActivity(f.db, f.owner.id, f.org.id, { token: TOKEN, since: start.since, locale: "pt-BR" });
    await setLiveActivityPresence(f.db, f.owner.id, TOKEN, false);
    // Released before it started (another agent took the message): no work of the person's to show.
    await f.db
      .update(schema.agentRuns)
      .set({ status: "canceled", finishedAt: new Date() })
      .where(eq(schema.agentRuns.id, start.runId));
    const sender = createFakeLiveActivitySender();
    expect(await syncLiveActivities({ db: f.db, sender })).toBe(1);
    expect(sender.sent[0]).toMatchObject({ to: TOKEN, event: "end" });
    expect(sender.sent[0]?.dismissAt?.getTime()).toBeLessThanOrEqual(Date.now());
    const [row] = await f.db.select().from(schema.liveActivities);
    expect(row?.endedAt).toBeInstanceOf(Date);
  });

  test("without a sender (the push relay) nothing is sent and nothing ends", async () => {
    const { start } = await asked();
    await registerLiveActivity(f.db, f.owner.id, f.org.id, { token: TOKEN, since: start.since, locale: "en" });
    expect(await syncLiveActivities({ db: f.db, sender: null })).toBe(0);
    const [row] = await f.db.select().from(schema.liveActivities);
    expect(row?.endedAt).toBeNull();
  });
});
