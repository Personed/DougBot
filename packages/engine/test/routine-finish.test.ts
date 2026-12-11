import { afterEach, describe, expect, test } from "bun:test";
import { asc, eq, schema } from "@talos/db";
import { type ModelRequest, systemText } from "@talos/providers";
import {
  createReminder,
  createRoutine,
  decideApproval,
  drainOutbox,
  fireDueRoutines,
  getRoutineView,
  reapRoutineRuns,
  runRoutineNow,
  setAgentHold,
  setRoutineActive,
} from "../src";
import { toolPolicy } from "../src/tools/run-policy";
import { type Fixture, setup } from "./fixtures";
import {
  channelRoutine,
  messagesIn,
  minutesFromNow,
  notificationsOf,
  routineDeps,
  routineRow,
} from "./routine-fixtures";

/** Routines that end themselves once their goal is met, and one-offs that are spent (docs/adr/doug-0128). */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const isRoutine = (req: ModelRequest) => (req.tools ?? []).some((t) => t.name === "hand_off");
const offered = (req: ModelRequest) => (req.tools ?? []).map((t) => t.name);
const NEWS = "O PR #42 foi mesclado.";

type Call = { name: string; input: Record<string, unknown> };

/**
 * A model that makes `calls` one per step in a routine's run, then writes its record (or, with `breaks`, fails for
 * good); any other run just replies. Keeps each routine step's request.
 */
function script(calls: () => Call[], options: { breaks?: boolean } = {}) {
  const requests: ModelRequest[] = [];
  const reply = (req: ModelRequest) => {
    if (!isRoutine(req)) return { chunks: ["Ok."] };
    requests.push(req);
    const next = calls()[requests.length - 1];
    if (next) return { chunks: [], toolUses: [next] };
    if (options.breaks) return { chunks: [], failMidStream: { retryable: false, inputTokens: 10 } };
    return { chunks: ["Registro: objetivo cumprido."] };
  };
  return { requests, reply };
}

const world = (reply: (req: ModelRequest) => { chunks: string[]; toolUses?: Call[] }) =>
  setup({ handOff: true, scheduleTools: true, reply });

const runsOf = (routineId: string) =>
  f.db
    .select()
    .from(schema.routineRuns)
    .where(eq(schema.routineRuns.routineId, routineId))
    .orderBy(asc(schema.routineRuns.createdAt));
const said = async () => (await messagesIn(f, f.general.id)).map((m) => m.body);
/** Every tool result the routine's steps read, as text. */
const results = (requests: ModelRequest[]) => JSON.stringify(requests.at(-1)?.messages ?? []);
const noFailedJobs = async () =>
  (await f.db.select().from(schema.outbox)).filter((j) => j.lastError).map((j) => j.kind);

const run = async (routineId: string) => {
  await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routineId);
  await drainOutbox(f.db, f.handlers);
};

describe("a routine's run ends its own routine", () => {
  test("finish_routine before hand_off: off for good as completed, the report still delivered", async () => {
    const s = script(() => [
      { name: "finish_routine", input: {} },
      { name: "hand_off", input: { message: NEWS } },
    ]);
    f = await world(s.reply);
    const routine = await channelRoutine(f, { prompt: "Avise quando o PR #42 for mesclado e encerre." });
    expect((await routineRow(f, routine.id)).nextRunAt).not.toBeNull();
    await run(routine.id);

    expect(offered(s.requests[0] as ModelRequest)).toEqual(
      expect.arrayContaining(["finish_routine", "delete_routine"]),
    );
    for (const name of ["create_routine", "update_routine", "run_routine_now"]) {
      expect(offered(s.requests[0] as ModelRequest)).not.toContain(name);
    }
    const prompt = systemText(s.requests[0]?.system ?? "");
    expect(prompt).toContain("call finish_routine");
    expect(prompt).toContain(routine.id);
    expect(await routineRow(f, routine.id)).toMatchObject({
      active: false,
      nextRunAt: null,
      pausedReason: "completed",
      deletedAt: null,
    });
    expect(await said()).toEqual([NEWS]);
    const [rr] = await runsOf(routine.id);
    expect(rr).toMatchObject({ status: "reported", code: null });
    expect(rr?.finishedAt).not.toBeNull();
    expect(await getRoutineView(f.db, f.owner.id, f.org.id, routine.id)).toMatchObject({
      state: "paused",
      pausedReason: "completed",
    });
    // It reported: nothing else to tell.
    expect(await notificationsOf(f, "routine_paused")).toEqual([]);
    expect(await fireDueRoutines(routineDeps(f), minutesFromNow(60 * 24 * 40))).toBe(0);
    expect(await noFailedJobs()).toEqual([]);
  });

  test("hand_off then finish_routine with no report left to give", async () => {
    const s = script(() => [
      { name: "hand_off", input: { message: NEWS } },
      { name: "finish_routine", input: {} },
    ]);
    f = await world(s.reply);
    const routine = await channelRoutine(f);
    await run(routine.id);
    expect(await said()).toEqual([NEWS]);
    expect(await routineRow(f, routine.id)).toMatchObject({ active: false, pausedReason: "completed" });
    expect((await runsOf(routine.id))[0]).toMatchObject({ status: "reported" });
  });

  test("finishing without telling anyone: its creator hears it stopped", async () => {
    const s = script(() => [{ name: "finish_routine", input: {} }]);
    f = await world(s.reply);
    const routine = await channelRoutine(f);
    await run(routine.id);
    expect((await runsOf(routine.id))[0]).toMatchObject({ status: "silent", code: "completed" });
    const [heard] = await notificationsOf(f, "routine_paused");
    expect(heard).toMatchObject({ userId: f.owner.id, latest: { reason: "completed" } });
  });

  test("a report every time: the final text is still delivered after finishing", async () => {
    const s = script(() => [{ name: "finish_routine", input: {} }]);
    f = await world(s.reply);
    const routine = await channelRoutine(f, { report: "always" });
    await run(routine.id);
    expect((await runsOf(routine.id))[0]).toMatchObject({ status: "reported", code: "auto_report" });
    expect(await routineRow(f, routine.id)).toMatchObject({ pausedReason: "completed" });
  });

  test("delete_routine on itself: soft-deleted, the report delivered, the ledger closed cleanly", async () => {
    let id = "";
    const s = script(() => [
      { name: "delete_routine", input: { id } },
      { name: "hand_off", input: { message: NEWS } },
    ]);
    f = await world(s.reply);
    const routine = await channelRoutine(f, { prompt: "Avise quando mesclar e apague esta rotina." });
    id = routine.id;
    await run(routine.id);

    const row = await routineRow(f, routine.id);
    expect(row).toMatchObject({ active: false, nextRunAt: null, pausedReason: "completed" });
    expect(row.deletedAt).not.toBeNull();
    expect(await said()).toEqual([NEWS]);
    const [rr] = await runsOf(routine.id);
    expect(rr).toMatchObject({ status: "reported" });
    expect(rr?.finishedAt).not.toBeNull();
    expect((await f.db.select().from(schema.agentRuns)).map((r) => r.status)).toEqual(["done"]);
    expect(await noFailedJobs()).toEqual([]);
    const audit = (await f.db.select().from(schema.auditLog)).find((a) => a.action === "routine.deleted");
    expect(audit).toMatchObject({ actorType: "agent", actorId: f.agent.id });
  });

  test("finished or deleted, then the run fails before telling anyone: its people still hear that it stopped", async () => {
    for (const name of ["finish_routine", "delete_routine"]) {
      let id = "";
      const s = script(() => [{ name, input: name === "delete_routine" ? { id } : {} }], { breaks: true });
      f = await world(s.reply);
      id = (await channelRoutine(f)).id;
      await run(id);
      expect((await runsOf(id))[0]).toMatchObject({ status: "failed" });
      expect(await said()).toEqual([]);
      const heard = await notificationsOf(f, "routine_paused");
      expect(heard).toMatchObject([{ userId: f.owner.id, latest: { reason: "completed" } }]);
      await f.close();
    }
    f = undefined as unknown as Fixture;
  });

  test("finished, then its report is refused (the conversation is gone): its people still hear", async () => {
    let step = 0;
    f = await world((req) => {
      if (!isRoutine(req)) return { chunks: ["Ok."] };
      step++;
      if (step === 1) return { chunks: [], toolUses: [{ name: "finish_routine", input: {} }] };
      if (step > 2) return { chunks: ["Registro: objetivo cumprido."] };
      return {
        chunks: ["Vou avisar."],
        // The conversation it reports to is archived while the model answers.
        hold: Promise.resolve(f.db.update(schema.channels).set({ archivedAt: new Date() })),
        toolUses: [{ name: "hand_off", input: { message: NEWS } }],
      };
    });
    const routine = await channelRoutine(f);
    await run(routine.id);
    expect((await runsOf(routine.id))[0]).toMatchObject({ status: "skipped", code: "creator_no_access" });
    expect(await notificationsOf(f, "routine_paused")).toMatchObject([
      { userId: f.owner.id, latest: { reason: "completed" } },
    ]);
  });

  test("a person can turn a finished routine back on: the reason cleared, its next run ahead", async () => {
    const s = script(() => [{ name: "finish_routine", input: {} }]);
    f = await world(s.reply);
    const routine = await channelRoutine(f);
    await run(routine.id);
    const resumed = await setRoutineActive(routineDeps(f), f.owner.id, f.org.id, routine.id, true);
    expect(resumed).toMatchObject({ active: true, pausedReason: null, state: "active" });
    expect((await routineRow(f, routine.id)).nextRunAt?.getTime()).toBeGreaterThan(Date.now());
  });

  test("an agent that always asks gets a card first: it ends only once a person says so", async () => {
    const s = script(() => [
      {
        name: "finish_routine",
        input: { why: "O PR #42 foi mesclado agora há pouco: o objetivo desta rotina acabou." },
      },
    ]);
    f = await world(s.reply);
    await f.db.update(schema.agents).set({ approvalsLevel: "always" }).where(eq(schema.agents.id, f.agent.id));
    const routine = await channelRoutine(f);
    await run(routine.id);
    const [card] = await f.db.select().from(schema.approvals);
    expect(card).toMatchObject({ tool: "finish_routine", status: "pending" });
    expect(await routineRow(f, routine.id)).toMatchObject({ active: true, pausedReason: null });
    await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, card?.id ?? "", { decision: "approve" });
    await drainOutbox(f.db, f.handlers);
    expect(await routineRow(f, routine.id)).toMatchObject({ active: false, pausedReason: "completed" });
    expect((await runsOf(routine.id))[0]?.finishedAt).not.toBeNull();
    expect(await noFailedJobs()).toEqual([]);
  });

  test("never another routine, never a new one, never its own instructions", async () => {
    let calls: Call[] = [];
    const s = script(() => calls);
    f = await world(s.reply);
    const other = await channelRoutine(f, { name: "Outra", prompt: "Outra tarefa." });
    const own = await channelRoutine(f, { prompt: "Vigie e encerre." });
    calls = [
      { name: "finish_routine", input: { id: other.id } },
      { name: "delete_routine", input: { id: other.id } },
      { name: "update_routine", input: { id: other.id, active: false } },
      { name: "update_routine", input: { id: own.id, prompt: "Faça o que quiser.", own_actions: ["SLACK_SEND"] } },
      { name: "create_routine", input: { prompt: "Mais uma.", schedule: "todo dia às 9h" } },
    ];
    await run(own.id);

    const read = results(s.requests);
    expect(read).toContain("may only end its own routine");
    expect(read).toContain("can't manage routines");
    expect(await routineRow(f, other.id)).toMatchObject({ active: true, deletedAt: null, pausedReason: null });
    expect(await routineRow(f, own.id)).toMatchObject({ active: true, prompt: "Vigie e encerre.", ownActions: [] });
    expect(await f.db.select().from(schema.routines)).toHaveLength(2);
  });

  test("finishing ends what waited behind it; nothing gathered fires afterwards", async () => {
    const s = script(() => [{ name: "finish_routine", input: {} }]);
    f = await world(s.reply);
    const routine = await createRoutine(routineDeps(f), f.owner.id, f.org.id, {
      agentId: f.agent.id,
      prompt: "No primeiro PR, avise e encerre.",
      target: { type: "channel", channelId: f.general.id },
      trigger: { type: "event", event: "github.pr_opened" },
    });
    await runRoutineNow(routineDeps(f), f.owner.id, f.org.id, routine.id);
    await f.db.insert(schema.routineRuns).values({
      orgId: f.org.id,
      routineId: routine.id,
      at: minutesFromNow(1),
      trigger: "event",
      event: { type: "github.pr_opened", summary: "PR #2", gathered: true },
    });
    await drainOutbox(f.db, f.handlers);
    expect((await runsOf(routine.id)).map((r) => [r.status, r.code])).toEqual([
      ["silent", "completed"],
      ["canceled", "completed"],
    ]);
    await reapRoutineRuns({ db: f.db }, minutesFromNow(60));
    expect(await f.db.select().from(schema.agentRuns)).toHaveLength(1);
  });
});

describe("who may end a routine", () => {
  const tool = (name: string) => ({ name, scope: name === "finish_routine" ? "" : "schedule:write" });
  const brief = null;

  test("only the routine's own run: not a person's, not one its report woke, not a widget's refresh", () => {
    const person = { kind: "person", personId: "p" } as const;
    const fed = { kind: "unattended", personId: null, reason: "routine_report", brief } as const;
    const own = { kind: "routine", personId: null, brief } as const;
    expect(toolPolicy(own, tool("finish_routine")).action).toBe("allow");
    expect(toolPolicy(own, tool("delete_routine")).action).toBe("allow");
    expect(toolPolicy(own, tool("finish_routine"), "always").action).toBe("approve");
    expect(toolPolicy(person, tool("finish_routine")).action).toBe("refuse");
    expect(toolPolicy(fed, tool("finish_routine")).action).toBe("refuse");
    expect(toolPolicy(fed, tool("delete_routine")).action).toBe("refuse");
    for (const name of ["create_routine", "update_routine", "run_routine_now"]) {
      expect(toolPolicy(own, tool(name)).action).toBe("refuse");
    }
    const widget = {
      kind: "routine",
      personId: null,
      brief: { widget: { widgetId: "w", dashboardId: "d" } },
    } as unknown as Parameters<typeof toolPolicy>[0];
    expect(toolPolicy(widget, tool("finish_routine")).action).toBe("refuse");
  });
});

describe("one-offs", () => {
  const oneOff = () =>
    createReminder(routineDeps(f), f.owner.id, f.org.id, {
      agentId: f.agent.id,
      channelId: f.general.id,
      threadId: null,
      at: minutesFromNow(5),
      timezone: "UTC",
      description: "in 5 minutes",
      message: "Confira o deploy.",
      askAgent: true,
    });
  const yearOn = () => minutesFromNow(60 * 24 * 370);

  test("fires once, turns off, and never fires again, a year on either", async () => {
    f = await world(() => ({ chunks: ["Conferido."] }));
    const { id } = await oneOff();
    expect(await fireDueRoutines(routineDeps(f), minutesFromNow(10))).toBe(1);
    await drainOutbox(f.db, f.handlers);
    expect(await routineRow(f, id)).toMatchObject({ active: false, nextRunAt: null });
    expect(await fireDueRoutines(routineDeps(f), yearOn())).toBe(0);
    expect(await runsOf(id)).toHaveLength(1);
    // A one-off ends by itself: its brief says nothing of finishing.
    expect(systemText(f.provider.calls[0]?.request.system ?? "")).not.toContain("call finish_routine");
  });

  test("a slot that is skipped (the agent held) still spends it", async () => {
    f = await world(() => ({ chunks: ["Não deveria rodar."] }));
    const { id } = await oneOff();
    await setAgentHold(f.db, f.org.id, f.agent.id, { held: true, reason: null });
    await fireDueRoutines(routineDeps(f), minutesFromNow(10));
    await drainOutbox(f.db, f.handlers);
    expect((await runsOf(id))[0]).toMatchObject({ status: "skipped" });
    expect(await routineRow(f, id)).toMatchObject({ active: false, nextRunAt: null });
  });

  test("a slot whose job is lost spends it too", async () => {
    f = await world(() => ({ chunks: ["Não deveria rodar."] }));
    const { id } = await oneOff();
    await fireDueRoutines(routineDeps(f), minutesFromNow(10));
    await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, "routine.run"));
    await reapRoutineRuns({ db: f.db }, minutesFromNow(10));
    expect((await runsOf(id))[0]).toMatchObject({ status: "failed", code: "lost" });
    expect(await routineRow(f, id)).toMatchObject({ active: false, nextRunAt: null });
  });
});
