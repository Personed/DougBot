import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  type Brain,
  type BrainTurn,
  clearPlanLimits,
  createJobHandlers,
  drainOutbox,
  type MachineStatus,
  postPersonMessage,
  wakeAgentsBrainWaits,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

let f: Fixture;
afterEach(() => {
  clearPlanLimits();
  const fx: Fixture | undefined = f;
  f = undefined as unknown as Fixture;
  return fx?.close();
});

const RUNNER = {
  hostname: "box",
  os: "linux" as const,
  arch: "x64",
  version: "0.8.0",
  protocol: MACHINE_PROTOCOL_VERSION,
  workspace: "/home/agentes/agentes",
};
const statusOf = (machineId: string): MachineStatus => ({
  id: machineId,
  orgId: "org",
  name: "Box",
  online: true,
  execAllowed: true,
  os: "linux",
  protocol: MACHINE_PROTOCOL_VERSION,
  executors: { antigravity: { version: "1.5.9" }, detectedAt: new Date().toISOString() },
});

/**
 * ADR 0143, amended 2026-12-10: Antigravity's Gemini group and its Claude and GPT group are separate pools. A run cut
 * by Gemini's week goes on as soon as its agent is switched to a Claude model of the same account.
 */
test("Gemini's week cut a turn: switched to Claude on the same Antigravity account, the run goes on at once", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const fx = f;
  const deps = { db: fx.db, pubsub: fx.pubsub, publicUrl: "https://agentes.chat" };
  const { machineId } = await pairMachine(deps, fx.owner.id, fx.org.id, { name: "Box", ...RUNNER, exec: true });
  const monday = new Date(Date.now() + 4 * 86_400_000).toISOString();
  const a = crypto.randomUUID();
  await fx.db.insert(schema.machineAccounts).values({
    id: a,
    orgId: fx.org.id,
    machineId,
    kind: "antigravity",
    label: "Gemini",
    status: "active",
    createdBy: fx.owner.id,
    usage: { source: "probe", at: new Date().toISOString(), windows: [] } as never,
  });
  const full = {
    source: "probe",
    at: new Date().toISOString(),
    windows: [
      { kind: "seven_day", usedPercent: 100, resetsAt: monday },
      { kind: "other", label: "Claude and GPT models · 5h", usedPercent: 2 },
      { kind: "other", label: "Claude and GPT models · 7d", usedPercent: 1, resetsAt: monday },
    ],
  };
  await fx.db
    .update(schema.agents)
    .set({
      machineId,
      brain: "antigravity",
      brainAccountId: a,
      brainModel: "gemini-pro-orchestrator-neon",
      brainFallback: false,
    })
    .where(eq(schema.agents.id, fx.agent.id));
  const seen: BrainTurn[] = [];
  const brain: Brain = {
    kind: "antigravity",
    async *run(turn) {
      seen.push({ ...turn, system: "", messages: [] });
      if (seen.length === 1) {
        await fx.db
          .update(schema.machineAccounts)
          .set({ usage: full as never })
          .where(eq(schema.machineAccounts.id, a));
        yield { type: "tool_call", id: "t1", name: "Bash", input: { command: "ls" }, executed: { content: "ok" } };
        yield { type: "error", code: "plan_limit", message: "Weekly limit reached", worked: true };
        return;
      }
      yield { type: "done", text: "Pronto." };
    },
  };
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { antigravity: () => brain },
    machines: { status: async (id) => statusOf(id) },
    planLimitGraceMs: 50,
  });
  await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
    body: "@dev faz o deploy",
  });
  await drainOutbox(fx.db, handlers);
  let [run] = await fx.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  await fx.db
    .update(schema.agents)
    .set({ brainModel: "claude-opus-5-5-medium" })
    .where(eq(schema.agents.id, fx.agent.id));
  await wakeAgentsBrainWaits({ db: fx.db, pubsub: fx.pubsub }, fx.org.id, [fx.agent.id]);
  await drainOutbox(fx.db, handlers, { now: new Date(Date.now() + 3_600_000) });
  [run] = await fx.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("done");
  expect(seen.map((t) => t.model)).toEqual(["gemini-pro-orchestrator-neon", "claude-opus-5-5-medium"]);
});
