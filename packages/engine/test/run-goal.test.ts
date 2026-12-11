import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { asc, eq, schema } from "@talos/db";
import { textOf } from "@talos/providers";
import {
  absorbToolData,
  buildRunContext,
  type createFakeJudge,
  createGoalToolSource,
  drainOutbox,
  goalOf,
  goalReminder,
  isSetGoal,
  mergeToolEffects,
  postPersonMessage,
  type RunAuthority,
  SET_GOAL_TOOL,
  type ToolContext,
  type ToolSideEffects,
  type ToolSource,
} from "../src";
import { continuationVerdict, decideTurnEnd, type TurnEnd, withGoal } from "../src/continuation";
import { toolPolicy } from "../src/tools/run-policy";
import { type Fixture, setup } from "./fixtures";

/**
 * The goal of the work (docs/adr/doug-0042-goal-of-the-work.md): before work of more than two steps the agent writes
 * down the end and the checks that say it's reached; the run keeps them, the turn-end judge weighs the reply against
 * them, and a nudge back to the work carries them.
 */

setDefaultTimeout(30_000);

let f: Fixture | undefined;
afterEach(async () => {
  const current = f;
  f = undefined;
  await current?.close();
});

const GOAL = {
  goal: "Relatório de outubro enviado à Ana",
  done_when: ["O PDF está no Drive", "A Ana recebeu o e-mail"],
};
const KEPT = { goal: GOAL.goal, doneWhen: GOAL.done_when };

const tool = async () => {
  const [t] = await createGoalToolSource().tools({ runId: "run-1" } as ToolContext);
  if (!t) throw new Error("no tool");
  return t;
};

describe("the goal as the run keeps it", () => {
  test("one line each, no secret, checks without repeats and at most three; nothing without an end or a check", () => {
    expect(
      goalOf({
        goal: "  Enviar\no relatório  ",
        done_when: ["PDF no Drive", "pdf no drive", "", "E-mail enviado", "Total confere", "Quarto"],
      }),
    ).toEqual({ goal: "Enviar o relatório", doneWhen: ["PDF no Drive", "E-mail enviado", "Total confere"] });
    expect(
      goalOf({ goal: "Usar a chave sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789", done_when: ["ok"] })?.goal,
    ).not.toContain("abcdefghijklmnop");
    expect(goalOf({ goal: "", done_when: ["ok"] })).toBeNull();
    expect(goalOf({ goal: "x", done_when: [] })).toBeNull();
    expect(goalOf({ goal: "x" })).toBeNull();
    expect(goalOf("x")).toBeNull();
    // As the run kept it (a row read back).
    expect(goalOf(KEPT)).toEqual(KEPT);
  });

  test("the tool answers the goal on its data, or says what's missing", async () => {
    const t = await tool();
    const ok = await t.execute(GOAL, {} as ToolContext);
    expect(ok.isError).toBeUndefined();
    expect(ok.data).toEqual({ goal: KEPT });
    const bad = await t.execute({ goal: "x", done_when: [""] }, {} as ToolContext);
    expect(bad.isError).toBe(true);
    // Listed only in a run.
    expect(await createGoalToolSource().tools({} as ToolContext)).toEqual([]);
    expect(isSetGoal(SET_GOAL_TOOL)).toBe(true);
    expect(isSetGoal(`mcp__agentes__${SET_GOAL_TOOL}`)).toBe(true);
    expect(isSetGoal("set_goals")).toBe(false);
  });

  test("it rides the turn's effects, from the loop and from the bridge alike; a later call replaces it", () => {
    const t: ToolSideEffects = {};
    absorbToolData(t, { goal: KEPT });
    expect(t.goal).toEqual(KEPT);
    absorbToolData(t, { goal: { goal: "" } });
    expect(t.goal).toEqual(KEPT);
    const next = { goal: "Outro", doneWhen: ["feito"] };
    mergeToolEffects(t, { goal: next });
    expect(t.goal).toEqual(next);
  });

  test("allowed on every run, a routine's too: it changes nothing outside the run", () => {
    const routine = { kind: "routine", personId: null, brief: null } as RunAuthority;
    const person = { kind: "person", personId: "u1" } as RunAuthority;
    for (const authority of [routine, person])
      expect(toolPolicy(authority, { name: SET_GOAL_TOOL, scope: "" }).action).toBe("allow");
  });
});

describe("the judge and the nudges", () => {
  test("the judge reads the goal and its checks beside the reply", async () => {
    const calls: { state: Record<string, unknown> }[] = [];
    const judge = {
      name: "fake",
      ask: async (request: { state: Record<string, unknown> }) => {
        calls.push(request);
        return { verdict: { choice: "continue", probabilities: { continue: 1 } } };
      },
    } as unknown as Parameters<typeof continuationVerdict>[0];
    const base = {
      orgId: crypto.randomUUID(),
      agentId: crypto.randomUUID(),
      runId: crypto.randomUUID(),
      request: "manda o relatório de outubro pra Ana",
      reply: "Pronto, relatório feito.",
      means: [],
      tried: ["create_artifact(relatorio.pdf) → ok"],
      runKind: "conversation" as const,
    };
    expect(await continuationVerdict(judge, { ...base, goal: KEPT })).toBe("continue");
    expect(calls[0]?.state.goal).toEqual(GOAL);
    await continuationVerdict(judge, base);
    expect(calls[1]?.state).not.toHaveProperty("goal");
  });

  const turn = (over: Partial<TurnEnd> = {}): TurnEnd => ({
    state: { count: 0 },
    kind: "conversation",
    executed: 1,
    bound: null,
    quiet: false,
    decided: null,
    unanswered: false,
    unreached: "",
    judged: "Pronto, relatório feito.",
    mission: false,
    wakesLater: async () => false,
    verdict: async () => "continue",
    ...over,
  });

  test("a nudge back to the work carries the goal; done, a question or a secret don't", async () => {
    const promise = await decideTurnEnd(turn({ goal: KEPT }));
    expect(promise).toMatchObject({ outcome: "continue", rule: "promise" });
    expect(promise.nudge).toEndWith(goalReminder(KEPT));
    expect(goalReminder(KEPT)).toContain("- A Ana recebeu o e-mail");
    for (const verdict of ["untried", "unbacked"] as const) {
      const d = await decideTurnEnd(turn({ goal: KEPT, verdict: async () => verdict }));
      expect(d.rule).toBe(verdict);
      expect(d.nudge).toEndWith(goalReminder(KEPT));
    }
    // No goal: the nudge as it was.
    expect((await decideTurnEnd(turn())).nudge).not.toContain("Your goal here");
    expect(await decideTurnEnd(turn({ goal: KEPT, verdict: async () => "done" }))).toEqual({
      outcome: "done",
      rule: "judged",
      verdict: "done",
    });
    for (const verdict of ["ask", "secret"] as const) {
      const d = await decideTurnEnd(turn({ goal: KEPT, verdict: async () => verdict }));
      expect(d.nudge ?? "").not.toContain("Your goal here");
    }
    expect(withGoal({ outcome: "continue", rule: "tool_names", nudge: "x" }, KEPT).nudge).toBe("x");
  });
});

describe("in a run", () => {
  const runs = () => (f as Fixture).db.select().from(schema.agentRuns).orderBy(asc(schema.agentRuns.createdAt));

  test("# How you work names it only where it is listed", async () => {
    f = await setup();
    const fx = f;
    const message = await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
      body: "oi",
    });
    const [run] = await fx.db
      .insert(schema.agentRuns)
      .values({
        orgId: fx.org.id,
        agentId: fx.agent.id,
        channelId: fx.general.id,
        threadRootId: message.id,
        triggerMessageId: message.id,
        trigger: "mention",
        hop: 1,
        status: "running",
        startedAt: new Date(),
      })
      .returning();
    if (!run) throw new Error("no run");
    const [goalTool] = await createGoalToolSource().tools({ runId: run.id } as never);
    expect(goalTool?.description).toContain("before work of more than two steps");
    expect(goalTool?.description).toContain("Never for a quick answer");
    const withGoalOpt = await buildRunContext(fx.db, run, fx.agent, {
      maxMessages: 30,
      toolsAvailable: true,
      goal: true,
    });
    const withoutGoalOpt = await buildRunContext(fx.db, run, fx.agent, {
      maxMessages: 30,
      toolsAvailable: true,
      goal: false,
    });
    expect(withGoalOpt.system[0]?.text).toBe(withoutGoalOpt.system[0]?.text);
  });

  test("set before the work, kept on the run, read by the judge, and brought back when it ends short of it", async () => {
    const sent: string[] = [];
    const send: ToolSource = {
      name: "mail",
      tools: async () => [
        {
          name: "send_report",
          description: "Sends the report.",
          scope: "",
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
          async execute() {
            sent.push("ana");
            return { content: "sent to ana@example.com" };
          },
        },
      ],
    };
    let judged = 0;
    f = await setup({
      toolSources: [createGoalToolSource(), send],
      judge: (kind, id, state) => {
        if (kind !== "follow_through" || id !== "verdict") return undefined;
        judged++;
        expect(state.goal).toEqual(GOAL);
        // Its first answer leaves the e-mail out: back to the work; then done.
        return judged === 1 ? "continue" : "done";
      },
      reply: (_request, call) =>
        call === 1
          ? { chunks: [], toolUses: [{ id: "toolu_goal", name: SET_GOAL_TOOL, input: GOAL }] }
          : call === 2
            ? { chunks: ["O PDF está no Drive."] }
            : call === 3
              ? { chunks: [], toolUses: [{ id: "toolu_send", name: "send_report", input: {} }] }
              : { chunks: ["Relatório no Drive e enviado à Ana (ana@example.com)."] },
    });
    const fx = f;
    await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
      body: "@dev manda o relatório de outubro pra Ana",
    });
    await drainOutbox(fx.db, fx.handlers);

    const [run] = await runs();
    if (!run) throw new Error("no run");
    expect(run.status).toBe("done");
    expect((run.transcript as { goal?: unknown }).goal).toEqual(KEPT);
    expect(judged).toBe(2);
    expect(sent).toEqual(["ana"]);
    // The tool's description spoke of it, and the nudge after the first answer carried its checks.
    const setGoalDef = fx.provider.calls[0]?.request.tools?.find((t) => t.name === SET_GOAL_TOOL);
    expect(setGoalDef?.description).toContain("before work of more than two steps");
    const nudged = (fx.provider.calls[2]?.request.messages ?? []).map((m) => textOf(m.content)).join("\n");
    expect(nudged).toContain(goalReminder(KEPT));
    // Setting the goal is no work done: the reply's card counts the send only.
    const reply = (
      await fx.db
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.id, run.replyMessageId ?? ""))
    )[0];
    expect(reply?.meta.work).toMatchObject({ calls: [{ name: "send_report", n: 1 }] });
    expect(
      (fx.context.judge as ReturnType<typeof createFakeJudge>).calls.some((c) => c.kind === "follow_through"),
    ).toBe(true);
  });
});
