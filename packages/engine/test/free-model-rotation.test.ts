import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  type Brain,
  type BrainEvent,
  type BrainTurn,
  clearPlanLimits,
  createJobHandlers,
  drainOutbox,
  listMessages,
  type MachineStatus,
  postPersonMessage,
} from "../src";
import {
  freeModelHeld,
  freeModelOf,
  nextFreeModel,
  noteSpentFreeModel,
  resetFreeModelRotation,
} from "../src/free-model-rotation";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/** OpenCode's free models stand in for each other at their limits (docs/adr/doug-0122, addendum 2026-12-10). */

let f: Fixture | undefined;
afterEach(async () => {
  resetFreeModelRotation();
  clearPlanLimits();
  const fx = f;
  f = undefined;
  await fx?.close();
});

const FREE = [
  { id: "opencode/flint-40b-free", label: "Flint 40B Free" },
  { id: "opencode/mimo-v2.6-flash-free", label: "MiMo V2.6 Flash Free" },
  { id: "opencode/iceman-free", label: "Iceman Free" },
];

test("the next free model after the spent one, round the list, skipping every one at its limit", () => {
  const now = Date.now();
  expect(nextFreeModel("m", null, "opencode/flint-40b-free", FREE, now)?.id).toBe("opencode/mimo-v2.6-flash-free");
  expect(nextFreeModel("m", null, "opencode/iceman-free", FREE, now)?.id).toBe("opencode/flint-40b-free");
  noteSpentFreeModel("m", null, "opencode/mimo-v2.6-flash-free", undefined, now);
  expect(nextFreeModel("m", null, "opencode/flint-40b-free", FREE, now)?.id).toBe("opencode/iceman-free");
  noteSpentFreeModel("m", null, "opencode/iceman-free", undefined, now);
  expect(nextFreeModel("m", null, "opencode/flint-40b-free", FREE, now)).toBeNull();
  // Another computer or account has its own limits.
  expect(nextFreeModel("m2", null, "opencode/flint-40b-free", FREE, now)?.id).toBe("opencode/mimo-v2.6-flash-free");
  expect(nextFreeModel("m", "acct", "opencode/flint-40b-free", FREE, now)?.id).toBe("opencode/mimo-v2.6-flash-free");
});

test("a spent free model holds until its reset, else half an hour, then comes back", () => {
  const now = Date.now();
  noteSpentFreeModel("m", null, "opencode/flint-40b-free", new Date(now + 5 * 60_000).toISOString(), now);
  expect(freeModelHeld("m", null, "opencode/flint-40b-free", now + 4 * 60_000)).toBe(true);
  expect(freeModelHeld("m", null, "opencode/flint-40b-free", now + 6 * 60_000)).toBe(false);
  noteSpentFreeModel("m", null, "opencode/iceman-free", undefined, now);
  expect(freeModelHeld("m", null, "opencode/iceman-free", now + 29 * 60_000)).toBe(true);
  expect(freeModelHeld("m", null, "opencode/iceman-free", now + 31 * 60_000)).toBe(false);
});

test("which turns run a free model: a free pick, or none chosen on the free tier", () => {
  expect(freeModelOf("opencode/flint-40b-free", null)).toBe("opencode/flint-40b-free");
  expect(freeModelOf("opencode/flint-40b-free", "acct")).toBe("opencode/flint-40b-free");
  expect(freeModelOf(undefined, null)).toBe("opencode/big-pickle");
  expect(freeModelOf("auto", null)).toBe("opencode/big-pickle");
  // A key's "Automático" or paid model is another rule's (`autoPlanModel`).
  expect(freeModelOf("auto", "acct")).toBeNull();
  expect(freeModelOf("opencode-go/glm-5.3", "acct")).toBeNull();
});

const status = (machineId: string): MachineStatus => ({
  id: machineId,
  orgId: "org",
  name: "PC",
  online: true,
  execAllowed: true,
  os: "linux",
  protocol: MACHINE_PROTOCOL_VERSION,
  pairedByUserId: null,
  executors: { opencode: { version: "2.0.0", models: FREE }, detectedAt: new Date().toISOString() },
});

async function freeAgent(fx: Fixture, spent: (model: string | undefined) => boolean, worked?: false) {
  const paired = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
    name: "PC",
    hostname: "pc",
    os: "linux",
    arch: "x64",
    version: "0.8.0",
    protocol: MACHINE_PROTOCOL_VERSION,
    workspace: "/home/w/agentes",
    exec: true,
  });
  await fx.db
    .update(schema.machines)
    .set({ executors: { opencode: { version: "2.0.0", models: FREE }, detectedAt: new Date().toISOString() } })
    .where(eq(schema.machines.id, paired.machineId));
  await fx.db
    .update(schema.agents)
    .set({ machineId: paired.machineId, brain: "opencode", brainModel: "opencode/flint-40b-free" })
    .where(eq(schema.agents.id, fx.agent.id));
  const seen: BrainTurn[] = [];
  const brain: Brain = {
    kind: "opencode",
    async *run(turn) {
      seen.push({ ...turn, system: "", messages: [] });
      const events: BrainEvent[] = spent(turn.model)
        ? [
            {
              type: "error",
              code: "plan_limit",
              message: "provider.free-limit: free usage limit reached",
              ...(worked === false ? { worked } : {}),
            },
          ]
        : [{ type: "done", text: "feito" }];
      yield* events;
    },
  };
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { opencode: () => brain },
    machines: { status: async (id) => status(id) },
    planLimitGraceMs: 50,
  });
  const ask = async (body: string) => {
    await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
      body: `@${fx.agent.handle} ${body}`,
    });
    await drainOutbox(fx.db, handlers);
  };
  return { seen, ask };
}

for (const worked of [undefined, false] as const)
  test(`a free model at its limit hands the turn to the next free one, the reply says so, and later runs start there (${worked === false ? "before any work" : "a cut turn"})`, async () => {
    f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
    const fx = f;
    const { seen, ask } = await freeAgent(fx, (model) => model === "opencode/flint-40b-free", worked);
    await ask("olha isso");
    expect(seen.map((t) => t.model)).toEqual(["opencode/flint-40b-free", "opencode/mimo-v2.6-flash-free"]);
    const replies = (await listMessages(fx.db, fx.owner.id, fx.org.id, fx.general.id, {})).filter(
      (m) => m.author.type === "agent" && m.body === "feito",
    );
    expect(replies[0]?.meta.modelStandIn).toEqual({
      plan: "OpenCode",
      from: "Flint 40B Free",
      to: "MiMo V2.6 Flash Free",
      free: true,
    });
    // While Flint is at its limit the next run goes straight to MiMo.
    await ask("e agora?");
    expect(seen.slice(2).map((t) => t.model)).toEqual(["opencode/mimo-v2.6-flash-free"]);
  });

test("every free model at its limit: each is tried once, then the run waits", async () => {
  f = await setup({ reply: () => ({ chunks: ["pela API"] }) });
  const fx = f;
  const { seen, ask } = await freeAgent(fx, () => true, false);
  await ask("olha isso");
  expect(seen.map((t) => t.model)).toEqual(FREE.map((m) => m.id));
  const [run] = await fx.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
});
