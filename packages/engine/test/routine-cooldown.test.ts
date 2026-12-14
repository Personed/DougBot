import { afterEach, describe, expect, test } from "bun:test";
import { createMemoryRateLimiter } from "@talos/adapters";
import { asc, eq, schema } from "@talos/db";
import {
  closeRoutineRun,
  createRoutine,
  createScheduleToolSource,
  deleteRoutine,
  executeRoutineRun,
  fireRoutineEvent,
  getRoutineView,
  MAX_ROUTINE_COOLDOWN_MINUTES,
  managedWebhookRoutine,
  type RoutineInput,
  reapRoutineRuns,
  sendRoutineHookTest,
  setRoutineActive,
  startCooledRoutineRuns,
  updateRoutine,
} from "../src";
import { missStaleRoutineRun } from "../src/routine-firing";
import { pauseRoutine } from "../src/routine-state";
import { type Fixture, SECRET, setup } from "./fixtures";
import { agentRunRow, minutesFromNow, routineDeps, routineRow, routineRunRow } from "./routine-fixtures";

/** An event routine's cooldown: what arrives in it waits and starts one run when it ends (docs/adr/doug-0128). */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const COOLDOWN = 30;
const prRoutine = (input: Partial<RoutineInput> = {}) =>
  createRoutine(routineDeps(f), f.owner.id, f.org.id, {
    agentId: f.agent.id,
    prompt: "Revise os PRs novos.",
    target: { type: "channel", channelId: f.general.id },
    trigger: { type: "event", event: "github.pr_opened" },
    cooldownMinutes: COOLDOWN,
    ...input,
  });
const send = (n: number, key = `github:d${n}`) =>
  fireRoutineEvent(
    { db: f.db },
    f.org.id,
    "github.pr_opened",
    { summary: `PR #${n} opened`, number: n },
    { dedupeKey: key },
  );
const runsOf = (routineId: string) =>
  f.db
    .select()
    .from(schema.routineRuns)
    .where(eq(schema.routineRuns.routineId, routineId))
    .orderBy(asc(schema.routineRuns.createdAt));
const jobs = async (routineRunId: string) =>
  f.db
    .select()
    .from(schema.outbox)
    .where(eq(schema.outbox.dedupeKey, `routine.run:${routineRunId}`));
const cooled = (minutes: number) => startCooledRoutineRuns({ db: f.db }, minutesFromNow(minutes));

/** A routine whose first event ran and ended: it is now inside its cooldown. */
async function justRan(input: Partial<RoutineInput> = {}) {
  const routine = await prRoutine(input);
  await send(1);
  const [first] = await runsOf(routine.id);
  await executeRoutineRun(routineDeps(f), first?.id ?? "");
  const started = await routineRunRow(f, first?.id ?? "");
  await closeRoutineRun({ db: f.db, pubsub: f.pubsub }, await agentRunRow(f, started.agentRunId), {
    status: "done",
    text: "Revisado.",
  });
  return routine;
}

describe("event cooldown", () => {
  test("events in the cooldown wait in one run, merged and deduplicated, which starts once when it ends", async () => {
    f = await setup();
    const routine = await justRan();
    expect(await send(2)).toBe(1);
    expect(await send(3)).toBe(1);
    expect(await send(2)).toBe(0);
    expect(await send(1)).toBe(0);
    const [, waiting] = await runsOf(routine.id);
    expect(await runsOf(routine.id)).toHaveLength(2);
    expect(waiting?.event).toMatchObject({
      gathered: true,
      dedupeKeys: ["github:d2", "github:d3"],
      events: [{ number: 2 }, { number: 3 }],
    });
    expect(await jobs(waiting?.id ?? "")).toEqual([]);
    // Nothing is at work while it waits.
    const view = await getRoutineView(f.db, f.owner.id, f.org.id, routine.id);
    expect(view.cooldownMinutes).toBe(COOLDOWN);
    expect(view.state).not.toBe("running");

    expect(await cooled(COOLDOWN - 1)).toBe(0);
    await reapRoutineRuns({ db: f.db });
    expect(await jobs(waiting?.id ?? "")).toEqual([]);

    expect(await cooled(COOLDOWN + 1)).toBe(1);
    expect(await cooled(COOLDOWN + 1)).toBe(0);
    expect(await jobs(waiting?.id ?? "")).toHaveLength(1);
    await executeRoutineRun(routineDeps(f), waiting?.id ?? "");
    expect((await runsOf(routine.id))[1]).toMatchObject({ status: "started" });
    expect(await f.db.select().from(schema.agentRuns)).toHaveLength(2);
  });

  test("a cooldown longer than the catch-up window doesn't make what waited too late to run", async () => {
    f = await setup();
    const routine = await justRan({ cooldownMinutes: MAX_ROUTINE_COOLDOWN_MINUTES });
    await send(2);
    const [, waiting] = await runsOf(routine.id);
    // Its first event came almost a day ago: that is how long a day's cooldown holds it.
    const day = MAX_ROUTINE_COOLDOWN_MINUTES * 60_000;
    await f.db
      .update(schema.routineRuns)
      .set({ at: new Date(Date.now() - day + 60_000) })
      .where(eq(schema.routineRuns.id, waiting?.id ?? ""));
    await f.db
      .update(schema.routines)
      .set({ lastRunAt: new Date(Date.now() - day - 60_000) })
      .where(eq(schema.routines.id, routine.id));
    expect(await cooled(0)).toBe(1);
    await executeRoutineRun(routineDeps(f), waiting?.id ?? "");
    const started = await routineRunRow(f, waiting?.id ?? "");
    const late = (hours: number) =>
      missStaleRoutineRun({ db: f.db, pubsub: f.pubsub }, started.agentRunId ?? "", minutesFromNow(hours * 60));
    // Its computer is away for an hour, then for more than 12: only the second is too late.
    expect(await late(1)).toBe(false);
    expect((await routineRunRow(f, started.id)).status).toBe("started");
    expect(await late(13)).toBe(true);
    expect(await routineRunRow(f, started.id)).toMatchObject({ status: "missed", code: "stale" });
  });

  test("a burst stays one run, capped, the rest counted", async () => {
    f = await setup();
    const routine = await justRan();
    for (let n = 2; n <= 27; n++) await send(n);
    expect(await runsOf(routine.id)).toHaveLength(2);
    const [, waiting] = await runsOf(routine.id);
    expect(waiting?.event?.events as unknown[]).toHaveLength(20);
    expect(waiting?.event?.extra).toBe(6);
    expect(await cooled(COOLDOWN + 1)).toBe(1);
  });

  test("the reaper starts it too, once the cooldown is over", async () => {
    f = await setup();
    const routine = await justRan();
    await send(2);
    await reapRoutineRuns({ db: f.db }, minutesFromNow(COOLDOWN + 1));
    expect(await jobs((await runsOf(routine.id))[1]?.id ?? "")).toHaveLength(1);
  });

  test("paused, deleted or finished before it ends: what waited never runs", async () => {
    f = await setup();
    const paused = await justRan();
    await send(2);
    await setRoutineActive(routineDeps(f), f.owner.id, f.org.id, paused.id, false);
    expect((await runsOf(paused.id))[1]).toMatchObject({ status: "canceled", code: "paused" });
    expect(await cooled(COOLDOWN + 1)).toBe(0);

    await setRoutineActive(routineDeps(f), f.owner.id, f.org.id, paused.id, true);
    await send(3);
    await deleteRoutine(routineDeps(f), f.owner.id, f.org.id, paused.id);
    expect((await runsOf(paused.id))[2]).toMatchObject({ status: "canceled", code: "deleted" });
    expect(await cooled(COOLDOWN + 1)).toBe(0);
    expect(await f.db.select().from(schema.agentRuns)).toHaveLength(1);
  });

  test("a routine that turned itself off keeps what waited from running", async () => {
    f = await setup();
    const routine = await justRan();
    await send(2);
    // A pause of its own (failures, its creator gone) halts nothing: the waiting run is skipped when it is picked up.
    await pauseRoutine({ db: f.db }, await routineRow(f, routine.id), "failing");
    await cooled(0);
    const [, waiting] = await runsOf(routine.id);
    await executeRoutineRun(routineDeps(f), waiting?.id ?? "");
    expect((await runsOf(routine.id))[1]).toMatchObject({ status: "skipped", code: "paused" });
    expect(await f.db.select().from(schema.agentRuns)).toHaveLength(1);
  });

  test("taking the cooldown away starts what waited; no cooldown, no wait", async () => {
    f = await setup();
    const routine = await justRan();
    await send(2);
    await updateRoutine(routineDeps(f), f.owner.id, f.org.id, routine.id, { cooldownMinutes: 0 });
    expect((await routineRow(f, routine.id)).cooldownMinutes).toBeNull();
    expect(await jobs((await runsOf(routine.id))[1]?.id ?? "")).toHaveLength(1);

    const free = await justRan({ cooldownMinutes: null, prompt: "Sem espera." });
    await send(9);
    expect(await jobs((await runsOf(free.id))[1]?.id ?? "")).toHaveLength(1);
  });

  test("only event routines take one, within a day; changing to a schedule drops it", async () => {
    f = await setup();
    await expect(prRoutine({ trigger: { type: "schedule", phrase: "todo dia às 8h" } })).rejects.toThrow(
      "events start",
    );
    await expect(prRoutine({ cooldownMinutes: MAX_ROUTINE_COOLDOWN_MINUTES + 1 })).rejects.toThrow("whole number");
    const routine = await prRoutine();
    await updateRoutine(routineDeps(f), f.owner.id, f.org.id, routine.id, {
      trigger: { type: "schedule", phrase: "todo dia às 8h" },
    });
    expect((await routineRow(f, routine.id)).cooldownMinutes).toBeNull();
  });

  test("a webhook's Test doesn't wait for it", async () => {
    f = await setup();
    const hooks = { publicUrl: "https://agentes.test", secret: SECRET };
    const deps = { ...routineDeps(f), hooks, keyWrappers: [f.keyWrapper], rateLimiter: createMemoryRateLimiter() };
    const routine = await createRoutine(deps, f.owner.id, f.org.id, {
      agentId: f.agent.id,
      prompt: "Confira o pedido.",
      target: { type: "channel", channelId: f.general.id },
      trigger: { type: "webhook" },
      cooldownMinutes: COOLDOWN,
    });
    await f.db.update(schema.routines).set({ lastRunAt: new Date() }).where(eq(schema.routines.id, routine.id));
    const ref = await managedWebhookRoutine(f.db, f.owner.id, f.org.id, routine.id);
    const { runId } = await sendRoutineHookTest(deps, ref);
    expect(await jobs(runId ?? "")).toHaveLength(1);
  });

  test("an agent sets it from the chat, and its receipt's Undo takes it back", async () => {
    f = await setup();
    const [trigger] = await f.db
      .insert(schema.messages)
      .values({
        orgId: f.org.id,
        channelId: f.general.id,
        authorType: "person",
        authorUserId: f.owner.id,
        body: "oi",
        // typed in TALOS's own app: only such a request may set a routine (ADR 0250)
        origin: "app",
      })
      .returning();
    const [run] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: trigger?.id ?? "",
        triggerMessageId: trigger?.id ?? "",
        trigger: "mention",
        hop: 0,
        status: "running",
      })
      .returning();
    const ctx = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run?.id ?? "",
      channelId: f.general.id,
      threadRootId: trigger?.id ?? "",
      triggerMessageId: trigger?.id ?? "",
    };
    const tools = await createScheduleToolSource({ pubsub: f.pubsub, context: f.context }).tools(ctx);
    const call = (name: string, input: Record<string, unknown>) => {
      const tool = tools.find((t) => t.name === name);
      if (!tool) throw new Error(`no ${name}`);
      return tool.execute(input, ctx);
    };
    const routine = await prRoutine({ cooldownMinutes: null });
    const out = await call("update_routine", { id: routine.id, cooldown_minutes: 45 });
    expect(out.content).toContain("at most one run every 45 min");
    const [receipt] = await f.db.select().from(schema.agentActions);
    expect(receipt).toMatchObject({ kind: "routine.updated", before: { cooldownMinutes: null } });
  });
});
