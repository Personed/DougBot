import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { type Brain, type BrainTurn, CONTEXT_UPDATE_HEAD, createJobHandlers, drainOutbox } from "../src";
import { cliAgent, post, statusOf } from "./cli-session-fixtures";
import { type Fixture, setup } from "./fixtures";

/**
 * Provider coverage (docs/adr/doug-0068-agent-as-cli-session.md §11): the binding, the context update and the work log
 * are the engine's, so a CLI session on Codex or an ACP CLI gets them as Claude Code does.
 */

let f: Fixture;
afterEach(() => f?.close());

for (const kind of ["codex", "opencode"] as const) {
  test(`${kind}: one bound session, its system text kept, the change in the turn, its turns logged`, async () => {
    f = await setup();
    await cliAgent(f, { brain: kind });
    const seen: (BrainTurn & { thisTurn?: string })[] = [];
    const brain: Brain = {
      kind,
      async *run(turn) {
        seen.push({ ...(turn as BrainTurn & { thisTurn?: string }) });
        yield { type: "usage", input: 40, output: 5, source: "plan" };
        yield { type: "done", text: "ok" };
      },
    };
    const exec = { version: "1.0.0", loggedIn: true };
    const handlers = createJobHandlers({
      ...f.jobDeps,
      brains: { [kind]: () => brain },
      machines: {
        status: async (id) =>
          statusOf(id, {
            protocol: 68,
            os: "linux",
            executors: { codex: exec, opencode: exec, detectedAt: new Date().toISOString() },
          }),
      },
    });
    const question = await post(f, "@dev oi");
    await drainOutbox(f.db, handlers);
    await post(f, "@dev de novo", question.id);
    await drainOutbox(f.db, handlers);
    await f.db
      .update(schema.agents)
      .set({ instructions: "Sempre em tópicos." })
      .where(eq(schema.agents.id, f.agent.id));
    await post(f, "@dev e agora", question.id);
    await drainOutbox(f.db, handlers);

    expect(seen).toHaveLength(3);
    expect(seen[2]?.session).toMatchObject({ id: seen[1]?.session?.id, resume: true });
    expect(seen[2]?.system).toBe(seen[1]?.system ?? "");
    expect(seen[2]?.thisTurn).toContain(CONTEXT_UPDATE_HEAD);
    expect(seen[2]?.cliSession).toBe(true);
    const bindings = await f.db.select().from(schema.agentCliSessions);
    expect(bindings.every((b) => b.brain === kind)).toBe(true);
    expect((await f.db.select().from(schema.agentWorkEvents)).some((e) => e.type === "turn_done")).toBe(true);
  });
}
