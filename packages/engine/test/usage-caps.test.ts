import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { createFakeWhatsAppGateway, createMemoryRateLimiter } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  answerWhatsAppChat,
  assertLiveVoiceAllowed,
  blockingCap,
  caches,
  capPeriodEnd,
  capStatesFor,
  capTokens,
  checkUsageCap,
  createAgent,
  createRoutine,
  createWhatsAppAccount,
  dayKeyUtc,
  dayStartUtc,
  drainOutbox,
  effectiveAlertPercents,
  ForbiddenError,
  getAgentUsageCapsView,
  getRoutineView,
  getUsageCapsView,
  handleWhatsAppEvent,
  measureCap,
  monthKeyUtc,
  normalizeAlertPercents,
  normalizeUsageCapLimits,
  normalizeUsageCapsConfig,
  orgUsageCapTotals,
  postPersonMessage,
  receiveRoutineHook,
  recordCapMarks,
  recordUsageCapActivity,
  retryAfterSeconds,
  runErrorDetail,
  setAgentUsageCaps,
  setUsageCaps,
  USAGE_CAP_JOB,
  UsageCapExceededError,
  type UsageCapLog,
  updateWhatsAppAccount,
  ValidationError,
  WEB_USAGE_PROVIDER,
  WHATSAPP_AGENT_JOB,
  type WhatsAppAgentDeps,
} from "../src";
import { addMember, type Fixture, SECRET, setup } from "./fixtures";
import { channelRoutine, fire, notificationsOf, routineDeps, routineRow } from "./routine-fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  setSystemTime();
  await f?.close();
  f = undefined;
});

const HOOKS = { publicUrl: "https://agentes.test", secret: SECRET };

async function addInfra(fx: Fixture) {
  return createAgent(
    fx.db,
    fx.owner.id,
    fx.org.id,
    {
      name: "Infra",
      handle: "infra",
      role: "Infrastructure",
      instructions: "Runbooks only.",
      credentialId: fx.credential.id,
    },
    { model: "claude-sonnet-5-5" },
  );
}

async function seedUsage(
  fx: Fixture,
  opts: {
    agentId?: string | null;
    costUsd?: number;
    inputTokens?: number;
    outputTokens?: number;
    provider?: string;
    createdAt?: Date;
  } = {},
) {
  await fx.db.insert(schema.usageRecords).values({
    orgId: fx.org.id,
    agentId: opts.agentId === undefined ? fx.agent.id : opts.agentId,
    credentialId: fx.credential.id,
    provider: opts.provider ?? "anthropic",
    model: "claude-sonnet-5-5",
    requestedModel: "claude-sonnet-5-5",
    inputTokens: opts.inputTokens ?? 0,
    outputTokens: opts.outputTokens ?? 0,
    costNanoUsd: Math.round((opts.costUsd ?? 0) * 1e9),
    ...(opts.createdAt ? { createdAt: opts.createdAt } : {}),
  });
}

describe("UTC period & cap math", () => {
  test("day/month keys, midnight & month rollover (Dec -> Jan, leap Feb), and capTokens", () => {
    const midDay = new Date("2026-06-15T14:32:10.500Z");
    expect(dayStartUtc(midDay).toISOString()).toBe("2026-06-15T00:00:00.000Z");
    expect(dayKeyUtc(midDay)).toBe("2026-06-15");
    expect(monthKeyUtc(midDay)).toBe("2026-06");
    expect(capPeriodEnd("day", midDay).toISOString()).toBe("2026-06-16T00:00:00.000Z");
    expect(capPeriodEnd("month", midDay).toISOString()).toBe("2026-07-01T00:00:00.000Z");

    const yearEnd = new Date("2026-12-31T23:59:59.999Z");
    expect(dayKeyUtc(yearEnd)).toBe("2026-12-31");
    expect(capPeriodEnd("day", yearEnd).toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(capPeriodEnd("month", yearEnd).toISOString()).toBe("2027-01-01T00:00:00.000Z");

    const leapFeb = new Date("2024-02-28T12:00:00.000Z");
    expect(capPeriodEnd("day", leapFeb).toISOString()).toBe("2024-02-29T00:00:00.000Z");
    expect(capPeriodEnd("month", leapFeb).toISOString()).toBe("2024-03-01T00:00:00.000Z");

    const nonLeapFeb = new Date("2025-02-28T12:00:00.000Z");
    expect(capPeriodEnd("day", nonLeapFeb).toISOString()).toBe("2025-03-01T00:00:00.000Z");

    expect(capTokens({ inputTokens: 1200, outputTokens: 350 })).toBe(1550);
    expect(capTokens({ inputTokens: -10, outputTokens: 50 })).toBe(50);
  });

  test("measureCap thresholds (79%, 80%, 100%, 999% clamp), normalization, and blockingCap latest resetsAt", () => {
    expect(measureCap(100, 79)).toEqual({ used: 79, limit: 100, percent: 79, warn: false, reached: false });
    expect(measureCap(100, 80)).toEqual({ used: 80, limit: 100, percent: 80, warn: true, reached: false });
    expect(measureCap(100, 99)).toEqual({ used: 99, limit: 100, percent: 99, warn: true, reached: false });
    expect(measureCap(100, 100)).toEqual({ used: 100, limit: 100, percent: 100, warn: true, reached: true });
    expect(measureCap(10, 500)).toEqual({ used: 500, limit: 10, percent: 999, warn: true, reached: true });

    expect(
      normalizeUsageCapLimits({ dailyUsd: 0, monthlyUsd: 12.5, dailyTokens: -1, monthlyTokens: 10_000.9 }),
    ).toEqual({ monthlyUsd: 12.5, monthlyTokens: 10_000 });
    expect(normalizeUsageCapsConfig({})).toEqual({ stops: "unattended", workspace: {}, agents: {} });

    const now = new Date("2026-06-15T12:00:00.000Z");
    const states = capStatesFor(
      "workspace",
      null,
      { dailyUsd: 5, monthlyUsd: 20, dailyTokens: 1000, monthlyTokens: 5000 },
      { dayUsd: 6, monthUsd: 25, dayTokens: 1000, monthTokens: 4000 },
      now,
    );
    const chosen = blockingCap(states);
    expect(chosen?.id).toBe("workspace:monthlyUsd");
    expect(chosen?.resetsAt).toBe("2026-07-01T00:00:00.000Z");
    expect(retryAfterSeconds("2026-06-15T12:00:45.000Z", now)).toBe(45);
  });
});

describe("PostgreSQL aggregation & CRUD visibility", () => {
  test("aggregates UTC day vs month USD/tokens across API + zero-cost plans, excluding web search & other orgs", async () => {
    f = await setup();
    const infra = await addInfra(f);
    const today = new Date("2026-08-10T15:00:00.000Z");
    const earlierMonth = new Date("2026-08-03T10:00:00.000Z");
    const lastMonth = new Date("2026-07-31T23:59:00.000Z");

    await seedUsage(f, { agentId: f.agent.id, costUsd: 1.5, inputTokens: 1000, outputTokens: 200, createdAt: today });
    await seedUsage(f, { agentId: infra.id, costUsd: 0, inputTokens: 4000, outputTokens: 500, createdAt: today });
    await seedUsage(f, {
      agentId: f.agent.id,
      costUsd: 4.0,
      inputTokens: 2000,
      outputTokens: 500,
      createdAt: earlierMonth,
    });
    await seedUsage(f, {
      agentId: f.agent.id,
      costUsd: 99,
      inputTokens: 999_999,
      outputTokens: 1,
      createdAt: lastMonth,
    });
    await seedUsage(f, {
      agentId: f.agent.id,
      costUsd: 10,
      inputTokens: 5000,
      outputTokens: 0,
      provider: WEB_USAGE_PROVIDER,
      createdAt: today,
    });

    const totals = await orgUsageCapTotals(f.db, f.org.id, today);
    expect(totals.workspace).toEqual({
      dayUsd: 1.5,
      monthUsd: 5.5,
      dayTokens: 5700,
      monthTokens: 8200,
    });
    expect(totals.agents.get(f.agent.id)).toEqual({
      dayUsd: 1.5,
      monthUsd: 5.5,
      dayTokens: 1200,
      monthTokens: 3700,
    });
    expect(totals.agents.get(infra.id)).toEqual({
      dayUsd: 0,
      monthUsd: 0,
      dayTokens: 4500,
      monthTokens: 4500,
    });
  });

  test("members without view_usage cannot write caps and never see USD caps/totals in views", async () => {
    f = await setup();
    const member = await addMember(f.db, f.org.id, "member", "Ana");
    await seedUsage(f, { costUsd: 3.25, inputTokens: 800, outputTokens: 200, createdAt: new Date() });

    await expect(setUsageCaps(f.db, member.id, f.org.id, { workspace: { dailyTokens: 5000 } })).rejects.toBeInstanceOf(
      ForbiddenError,
    );

    const saved = await setUsageCaps(f.db, f.owner.id, f.org.id, {
      stops: "unattended",
      workspace: { dailyUsd: 10, dailyTokens: 5000 },
    });
    expect(saved.money).toBe(true);
    expect(saved.canEdit).toBe(true);
    expect(saved.workspace).toEqual({ dailyUsd: 10, dailyTokens: 5000 });
    expect(saved.totals.today.usd).toBeCloseTo(3.25, 4);

    await setAgentUsageCaps(f.db, f.owner.id, f.org.id, f.agent.id, { monthlyUsd: 20, dailyTokens: 2000 });

    const memberView = await getUsageCapsView(f.db, member.id, f.org.id);
    expect(memberView.money).toBe(false);
    expect(memberView.canEdit).toBe(false);
    expect(memberView.workspace).toEqual({ dailyTokens: 5000 });
    expect(memberView.totals.today.usd).toBeUndefined();
    expect(memberView.totals.today.tokens).toBe(1000);
    expect(memberView.states.every((s) => s.unit === "tokens")).toBe(true);

    const memberAgentView = await getAgentUsageCapsView(f.db, member.id, f.org.id, f.agent.id);
    expect(memberAgentView.money).toBe(false);
    expect(memberAgentView.limits).toEqual({ dailyTokens: 2000 });
    expect(memberAgentView.states.map((s) => s.unit)).toEqual(["tokens"]);
  });
});

describe("unattended vs everything enforcement & no mid-turn cutoff", () => {
  test("unattended blocks scheduled/once routines (rescheduled, active kept), webhooks, autonomous handoffs, completeForAgent & WhatsApp — never human chat", async () => {
    f = await setup({
      askAgent: true,
      reply: (req) => {
        const last = JSON.stringify(req.messages.at(-1) ?? "");
        if (last.includes("tool_result")) return { chunks: ["Handled tool result cleanly."] };
        if (last.includes("ask_infra_now") && !JSON.stringify(req.messages).includes("asking @infra")) {
          return { chunks: [], toolUses: [{ name: "ask_agent", input: { agent: "@infra", question: "Check logs" } }] };
        }
        return { chunks: ["Human answer delivered!"] };
      },
    });
    const infra = await addInfra(f);

    const schedRoutine = await channelRoutine(f, { name: "Nightly" });
    const onceRoutine = await createRoutine(routineDeps(f), f.owner.id, f.org.id, {
      name: "One-off",
      agentId: f.agent.id,
      prompt: "Check release.",
      target: { type: "channel", channelId: f.general.id },
      trigger: { type: "once", at: new Date(Date.now() + 3600_000).toISOString() },
    });
    const hookRoutine = await createRoutine({ ...routineDeps(f), hooks: HOOKS }, f.owner.id, f.org.id, {
      name: "GitHub Hook",
      agentId: f.agent.id,
      prompt: "Handle event.",
      target: { type: "channel", channelId: f.general.id },
      trigger: { type: "webhook" },
    });
    const hookView = await getRoutineView(f.db, f.owner.id, f.org.id, hookRoutine.id, HOOKS);
    const hookToken =
      hookView?.trigger.type === "webhook" && hookView.trigger.url
        ? (hookView.trigger.url.split("/api/hooks/")[1] ?? "")
        : "";
    expect(hookToken).toBeTruthy();

    // Setup WhatsApp external auto-reply chat
    const waGateway = createFakeWhatsAppGateway();
    const waDeps: WhatsAppAgentDeps = {
      db: f.db,
      gateway: waGateway,
      keyWrappers: [f.keyWrapper],
      pubsub: f.pubsub,
      hookBase: "http://agentes:3000",
      models: f.gateway,
      machines: null,
      sleep: async () => undefined,
    };
    const account = await createWhatsAppAccount(waDeps, f.owner.id, f.org.id, { label: "Support" });
    const waSecret = waGateway.last("connect")?.token as string;
    await handleWhatsAppEvent(waDeps, waSecret, {
      event: "Connected",
      data: { status: "open", jid: "5511911112222:1@s.whatsapp.net", pushName: "Bot" },
      instanceId: "instance-1",
    });
    await updateWhatsAppAccount(waDeps, f.owner.id, f.org.id, account.id, { agentId: f.agent.id, agentOn: true });
    await handleWhatsAppEvent(waDeps, waSecret, {
      event: "Message",
      data: {
        Info: {
          Chat: "5511988887777@s.whatsapp.net",
          Sender: "5511988887777@s.whatsapp.net",
          IsFromMe: false,
          ID: "WA-CAP-1",
          PushName: "Customer",
          Timestamp: new Date().toISOString(),
        },
        Message: { conversation: "Need help" },
      },
      instanceId: "instance-1",
    });
    const [waJob] = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, WHATSAPP_AGENT_JOB));
    expect(waJob).toBeDefined();

    // Reach workspace daily token cap right now
    await seedUsage(f, { costUsd: 1, inputTokens: 1000, outputTokens: 500, createdAt: new Date() });
    await setUsageCaps(f.db, f.owner.id, f.org.id, {
      stops: "unattended",
      workspace: { dailyTokens: 1500 },
    });

    // 1. Human chat message STILL works in unattended mode!
    const callsBeforeHuman = f.provider.calls.length;
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev hello",
    });
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls.length).toBeGreaterThan(callsBeforeHuman);

    // 2. Manual routine run STILL runs in unattended mode; complete() ALSO works (personWaiting: true)
    const manualRun = await fire(f, schedRoutine.id, new Date(), "manual");
    expect(manualRun.status).toBe("started");
    const humanSummary = await f.gateway.complete({
      orgId: f.org.id,
      agentId: f.agent.id,
      kind: "summary",
      model: "claude-sonnet-5-5",
      system: "Summarize",
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 50,
    });
    expect(humanSummary.text).toBeTruthy();

    // 3. Background completeForAgent (personWaiting: false) IS blocked!
    await expect(
      f.gateway.completeForAgent({
        orgId: f.org.id,
        agentId: f.agent.id,
        model: "claude-sonnet-5-5",
        system: "Bg",
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 50,
      }),
    ).rejects.toBeInstanceOf(UsageCapExceededError);

    // 4. Scheduled routine is skipped with "usage_cap", stays active, accrues no failure streak
    const schedBlocked = await fire(f, schedRoutine.id, new Date(Date.now() + 60_000), "schedule");
    expect(schedBlocked).toMatchObject({ status: "skipped", code: "usage_cap", agentRunId: null });
    expect(await routineRow(f, schedRoutine.id)).toMatchObject({ active: true, failuresInRow: 0 });
    expect(await notificationsOf(f, "routine_failed")).toHaveLength(0);

    // 5. One-off scheduled routine stays active & reschedules nextRunAt to resetsAt
    const onceBlocked = await fire(f, onceRoutine.id, new Date(), "schedule");
    expect(onceBlocked).toMatchObject({ status: "skipped", code: "usage_cap" });
    const onceAfter = await routineRow(f, onceRoutine.id);
    expect(onceAfter.active).toBe(true);
    expect(onceAfter.nextRunAt?.toISOString()).toBe(capPeriodEnd("day", new Date()).toISOString());

    // 6. Webhook is rejected with 429 + outcome usage_cap
    const hookRes = await receiveRoutineHook(
      { db: f.db, pubsub: f.pubsub, hooks: HOOKS, keyWrappers: [f.keyWrapper], rateLimiter: createMemoryRateLimiter() },
      {
        token: hookToken,
        method: "POST",
        headers: new Headers({ "content-type": "application/json" }),
        read: async () => new TextEncoder().encode(JSON.stringify({ event: "ping" })),
      },
    );
    expect(hookRes).toMatchObject({ status: 429, code: "usage_cap" });
    if (hookRes.status === 429 && hookRes.code === "usage_cap") {
      expect(hookRes.retryAfterSeconds).toBeGreaterThan(0);
    }

    // 7. External WhatsApp auto-reply stops with "usage_cap" without calling provider
    const callsBeforeWa = f.provider.calls.length;
    if (!waJob) throw new Error("expected whatsapp job");
    const waOutcome = await answerWhatsAppChat(waDeps, {
      chatId: String(waJob.payload.chatId),
      messageId: String(waJob.payload.messageId),
    });
    expect(waOutcome).toBe("usage_cap");
    expect(f.provider.calls.length).toBe(callsBeforeWa);

    // 8. Autonomous handoff (ask_agent) refuses when target agent is over its cap under an unattended run,
    //    whereas under a human-initiated run (`personWaiting: true`) unattended mode lets ask_agent proceed.
    await setUsageCaps(f.db, f.owner.id, f.org.id, {
      stops: "unattended",
      agents: { [infra.id]: { dailyTokens: 100 } },
    });
    await seedUsage(f, { agentId: infra.id, inputTokens: 200, outputTokens: 0, createdAt: new Date() });

    const autoRoutine = await channelRoutine(f, {
      name: "Auto Handoff",
      prompt: "ask_infra_now",
    });
    await fire(f, autoRoutine.id, new Date(Date.now() + 120_000), "schedule");
    await drainOutbox(f.db, f.handlers);
    // In unattended routine (`personWaiting: false`), ask_agent refused to start an @infra consultation
    expect(await f.db.select().from(schema.agentConsultations)).toHaveLength(0);

    // Human message (`personWaiting: true`) still lets @dev consult @infra in unattended mode!
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev ask_infra_now",
    });
    await drainOutbox(f.db, f.handlers);
    expect(await f.db.select().from(schema.agentConsultations)).toHaveLength(1);
  });

  test("everything mode blocks turn 0 of human chat, complete(), manual routines & live voice, and a run's next turn once its own turns reach the cap", async () => {
    let turnCallCount = 0;
    f = await setup({
      contextTools: true,
      reply: () => {
        turnCallCount++;
        if (turnCallCount === 1) {
          // Tool use on turn 1 pushes the token total past the cap: turn 1 finishes, turn 2 never starts.
          return {
            chunks: [],
            usage: { inputTokens: 800, outputTokens: 200 },
            toolUses: [{ name: "search_context", input: { query: "status" } }],
          };
        }
        return {
          chunks: ["Finished the in-flight turn safely."],
          usage: { inputTokens: 100, outputTokens: 50 },
        };
      },
    });

    await setUsageCaps(f.db, f.owner.id, f.org.id, {
      stops: "everything",
      workspace: { dailyTokens: 900 },
    });

    // A human chat run starts BELOW the cap (0 < 900); its turn 1 reaches 1000 (>= 900) and finishes whole, and
    // the run stops before turn 2, saying when the cap resets, instead of running past it.
    const m1 = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev run step",
    });
    await drainOutbox(f.db, f.handlers);
    const [firstRun] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, m1.id));
    expect(firstRun?.status).toBe("failed");
    expect(firstRun?.error).toStartWith("usage_cap:");
    expect(turnCallCount).toBe(1);

    // Subsequent NEW turn (turn 0) is now blocked under "everything"!
    const callsBeforeBlocked = f.provider.calls.length;
    const m2 = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev another question",
    });
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls.length).toBe(callsBeforeBlocked);

    const [blockedRun] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, m2.id));
    expect(blockedRun?.status).toBe("failed");
    expect(blockedRun?.error).toStartWith("usage_cap:");
    expect(runErrorDetail(blockedRun?.error)).toMatchObject({ errorCode: "run.usage_cap" });
    expect(await notificationsOf(f, "run_failed")).toHaveLength(0);

    // Manual routine, complete(), and live voice are all blocked under "everything"
    const r = await channelRoutine(f, { name: "Manual check" });
    const manualBlocked = await fire(f, r.id, new Date(), "manual");
    expect(manualBlocked).toMatchObject({ status: "skipped", code: "usage_cap" });

    await expect(
      f.gateway.complete({
        orgId: f.org.id,
        agentId: f.agent.id,
        kind: "summary",
        model: "claude-sonnet-5-5",
        system: "s",
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 10,
      }),
    ).rejects.toBeInstanceOf(UsageCapExceededError);

    await expect(assertLiveVoiceAllowed(f.db, f.org.id, f.agent, f.owner.id)).rejects.toBeInstanceOf(
      UsageCapExceededError,
    );
  });
});

describe("80% silent amber warn, 100% single notification dedupe, visibility & UTC reset", () => {
  test("logs once silently at 80% (0 notices), sends exactly 1 notice at 100% per period+limit, hides USD from members, and resets on UTC rollover", async () => {
    f = await setup();
    const member = await addMember(f.db, f.org.id, "member", "Bia");
    const warnLogs: string[] = [];
    const log: UsageCapLog = { warn: (msg) => warnLogs.push(msg) };

    await setUsageCaps(f.db, f.owner.id, f.org.id, {
      stops: "unattended",
      workspace: { dailyUsd: 10 },
    });

    const day1 = new Date("2026-10-05T14:00:00.000Z");
    await seedUsage(f, { costUsd: 8.2, inputTokens: 100, outputTokens: 50, createdAt: day1 });

    const c80 = await checkUsageCap(f.db, f.org.id, { personWaiting: false, now: day1, log });
    expect(c80.blocked).toBeNull();
    expect(c80.states[0]).toMatchObject({ id: "workspace:dailyUsd", warn: true, reached: false, percent: 82 });

    // Record marks repeatedly at 82%: emits 1 warn log and ZERO notifications!
    await recordCapMarks(f.db, f.org.id, c80.states, c80.stops, { now: day1, log });
    await recordCapMarks(f.db, f.org.id, c80.states, c80.stops, { now: day1, log });
    await drainOutbox(f.db, f.handlers);
    expect(warnLogs).toHaveLength(1);
    expect(await notificationsOf(f, "usage_cap")).toHaveLength(0);

    // Cross 100% on day1
    await seedUsage(f, { costUsd: 2.0, inputTokens: 100, outputTokens: 50, createdAt: day1 });
    const c100a = await checkUsageCap(f.db, f.org.id, { personWaiting: false, now: day1, log });
    expect(c100a.blocked).toMatchObject({ id: "workspace:dailyUsd", reached: true, used: 10.2, limit: 10 });

    // Repeated gate checks & cache clears must STILL only enqueue & deliver ONE notice!
    caches.orgs.clear();
    await checkUsageCap(f.db, f.org.id, { personWaiting: false, now: day1, log });
    await recordCapMarks(f.db, f.org.id, c100a.states, c100a.stops, { now: day1, log });
    await drainOutbox(f.db, f.handlers);

    const outboxJobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, USAGE_CAP_JOB));
    expect(outboxJobs).toHaveLength(1);
    const notices = await notificationsOf(f, "usage_cap");
    expect(notices).toHaveLength(1);
    expect(notices[0]?.userId).toBe(f.owner.id);
    expect(notices.some((n) => n.userId === member.id)).toBe(false);
    expect(notices[0]?.latest).toMatchObject({
      reason: "workspace_day_usd",
      expiresAt: "2026-10-06T00:00:00.000Z",
      limitUsd: 10,
    });

    // Raising the limit creates a distinct dedupe key (`...:<newLimit>`): reaching 11 notifies once more
    await setUsageCaps(f.db, f.owner.id, f.org.id, {
      stops: "unattended",
      workspace: { dailyUsd: 11 },
    });
    await seedUsage(f, { costUsd: 1.0, inputTokens: 50, outputTokens: 50, createdAt: day1 });
    await checkUsageCap(f.db, f.org.id, { personWaiting: false, now: day1, log });
    await drainOutbox(f.db, f.handlers);
    expect(await notificationsOf(f, "usage_cap")).toHaveLength(2);

    // Next UTC day: automatically unblocked with ZERO reset notification
    const day2 = new Date("2026-10-06T00:00:01.000Z");
    const afterReset = await checkUsageCap(f.db, f.org.id, { personWaiting: false, now: day2, log });
    expect(afterReset.blocked).toBeNull();
    expect(afterReset.states[0]).toMatchObject({
      periodKey: "2026-10-06",
      used: 0,
      percent: 0,
      warn: false,
      reached: false,
    });
    await drainOutbox(f.db, f.handlers);
    expect(await notificationsOf(f, "usage_cap")).toHaveLength(2);
  });

  test("agent token cap notifies admin + agent owner without USD fields and counts across agent-specific bucket only", async () => {
    f = await setup();
    const infra = await addInfra(f);
    const today = new Date("2026-11-12T10:00:00.000Z");

    await setUsageCaps(f.db, f.owner.id, f.org.id, { stops: "unattended" });
    await setAgentUsageCaps(f.db, f.owner.id, f.org.id, f.agent.id, { dailyTokens: 1000 });

    await seedUsage(f, { agentId: infra.id, inputTokens: 2000, outputTokens: 0, createdAt: today });
    const devCheck = await checkUsageCap(f.db, f.org.id, { agentId: f.agent.id, personWaiting: false, now: today });
    expect(devCheck.blocked).toBeNull();
    const infraCheck = await checkUsageCap(f.db, f.org.id, { agentId: infra.id, personWaiting: false, now: today });
    expect(infraCheck.blocked).toBeNull();

    await seedUsage(f, { agentId: f.agent.id, inputTokens: 800, outputTokens: 300, createdAt: today });
    const devBlocked = await checkUsageCap(f.db, f.org.id, { agentId: f.agent.id, personWaiting: false, now: today });
    expect(devBlocked.blocked?.id).toBe(`agent:${f.agent.id}:dailyTokens`);
    expect(
      (await checkUsageCap(f.db, f.org.id, { agentId: infra.id, personWaiting: false, now: today })).blocked,
    ).toBeNull();

    await drainOutbox(f.db, f.handlers);
    const notices = await notificationsOf(f, "usage_cap");
    expect(notices).toHaveLength(1);
    expect(notices[0]?.latest).toMatchObject({
      reason: "agent_day_tokens",
      limitTokens: 1000,
    });
    expect(notices[0]?.latest.limitUsd).toBeUndefined();
    const rows = await f.db
      .select()
      .from(schema.notifications)
      .where(and(eq(schema.notifications.orgId, f.org.id), eq(schema.notifications.kind, "usage_cap")));
    expect(rows).toHaveLength(1);
  });
});

describe("configurable consumption alert thresholds beyond 80%", () => {
  test("validates, sorts, deduplicates, and caps alertPercents while keeping default [80] backward compatible", async () => {
    expect(normalizeAlertPercents(undefined)).toBeUndefined();
    expect(normalizeAlertPercents([])).toBeUndefined();
    expect(normalizeAlertPercents([90, 50, 75, 50, 0, 100, -1, 12.5])).toEqual([50, 75, 90]);
    expect(normalizeAlertPercents([10, 20, 30, 40, 50, 60, 70])).toEqual([10, 20, 30, 40, 50]);
    expect(effectiveAlertPercents(normalizeUsageCapsConfig({}))).toEqual([80]);
    expect(effectiveAlertPercents(normalizeUsageCapsConfig({ alertPercents: [90, 50] }))).toEqual([50, 90]);

    f = await setup();
    await expect(setUsageCaps(f.db, f.owner.id, f.org.id, { alertPercents: [0] })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(setUsageCaps(f.db, f.owner.id, f.org.id, { alertPercents: [100] })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(setUsageCaps(f.db, f.owner.id, f.org.id, { alertPercents: [75.5] })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(
      setUsageCaps(f.db, f.owner.id, f.org.id, { alertPercents: [10, 20, 30, 40, 50, 60] }),
    ).rejects.toBeInstanceOf(ValidationError);

    const saved = await setUsageCaps(f.db, f.owner.id, f.org.id, {
      workspace: { dailyUsd: 10 },
      alertPercents: [90, 50, 80, 50],
    });
    expect(saved.alertPercents).toEqual([50, 80, 90]);

    // Updating an agent's caps preserves workspace alertPercents
    const agentView = await setAgentUsageCaps(f.db, f.owner.id, f.org.id, f.agent.id, { dailyTokens: 1000 });
    expect(agentView.alertPercents).toEqual([50, 80, 90]);

    // Passing null resets back to default [80]
    const reset = await setUsageCaps(f.db, f.owner.id, f.org.id, { alertPercents: null });
    expect(reset.alertPercents).toEqual([80]);
  });

  test("evaluates and fires deduplicated notices across multiple configured thresholds (50%, 80%, 90%, 100%)", async () => {
    f = await setup();
    const member = await addMember(f.db, f.org.id, "member", "Caio");
    const warnLogs: string[] = [];
    const log: UsageCapLog = { warn: (msg) => warnLogs.push(msg) };
    const day1 = new Date("2026-10-10T10:00:00.000Z");

    await setUsageCaps(f.db, f.owner.id, f.org.id, {
      stops: "unattended",
      workspace: { dailyUsd: 10 },
      alertPercents: [50, 80, 90],
    });

    // At 45%: no warn, no notice
    await seedUsage(f, { costUsd: 4.5, inputTokens: 100, outputTokens: 50, createdAt: day1 });
    await recordUsageCapActivity(f.db, f.org.id, f.agent.id, { now: day1, log });
    await drainOutbox(f.db, f.handlers);
    expect(await notificationsOf(f, "usage_cap")).toHaveLength(0);

    // Cross 50% (55%): warn=true, 1 notice with percent=50; repeated calls dedupe!
    await seedUsage(f, { costUsd: 1.0, inputTokens: 100, outputTokens: 50, createdAt: day1 });
    const view55 = await getUsageCapsView(f.db, f.owner.id, f.org.id, day1);
    expect(view55.states[0]).toMatchObject({ warn: true, reached: false, percent: 55 });

    await recordUsageCapActivity(f.db, f.org.id, f.agent.id, { now: day1, log });
    await recordUsageCapActivity(f.db, f.org.id, f.agent.id, { now: day1, log });
    await drainOutbox(f.db, f.handlers);
    let notices = await notificationsOf(f, "usage_cap");
    expect(notices).toHaveLength(1);
    expect(notices[0]?.userId).toBe(f.owner.id);
    expect(notices.some((n) => n.userId === member.id)).toBe(false);
    expect(notices[0]?.latest).toMatchObject({ reason: "workspace_day_usd", percent: 50, limitUsd: 10 });

    // Cross 80% (82%): fires exactly 1 new notice for 80% (total 2)
    await seedUsage(f, { costUsd: 2.7, inputTokens: 100, outputTokens: 50, createdAt: day1 });
    await recordUsageCapActivity(f.db, f.org.id, f.agent.id, { now: day1, log });
    await recordUsageCapActivity(f.db, f.org.id, f.agent.id, { now: day1, log });
    await drainOutbox(f.db, f.handlers);
    notices = await notificationsOf(f, "usage_cap");
    expect(notices).toHaveLength(2);
    expect(notices.map((n) => Number(n.latest.percent)).sort((a, b) => a - b)).toEqual([50, 80]);

    // Cross 90% (92%): fires exactly 1 new notice for 90% (total 3)
    await seedUsage(f, { costUsd: 1.0, inputTokens: 100, outputTokens: 50, createdAt: day1 });
    await recordUsageCapActivity(f.db, f.org.id, f.agent.id, { now: day1, log });
    await drainOutbox(f.db, f.handlers);
    notices = await notificationsOf(f, "usage_cap");
    expect(notices).toHaveLength(3);
    expect(notices.map((n) => Number(n.latest.percent)).sort((a, b) => a - b)).toEqual([50, 80, 90]);

    // Cross 100% (105%): fires reached notice (total 4)
    await seedUsage(f, { costUsd: 1.3, inputTokens: 100, outputTokens: 50, createdAt: day1 });
    await recordUsageCapActivity(f.db, f.org.id, f.agent.id, { now: day1, log });
    await drainOutbox(f.db, f.handlers);
    notices = await notificationsOf(f, "usage_cap");
    expect(notices).toHaveLength(4);
    expect(notices.map((n) => Number(n.latest.percent)).sort((a, b) => a - b)).toEqual([50, 80, 90, 105]);
    expect(warnLogs).toHaveLength(4);
  });
});
