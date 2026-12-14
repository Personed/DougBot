import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  activeRunsIn,
  type Brain,
  createJobHandlers,
  drainOutbox,
  keepRunPlan,
  type MachineStatus,
  postPersonMessage,
  runPlanFromStep,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * A run's plan (docs/adr/doug-0055-redesign-vidro.md): what a computer brain says it will do comes as a `plan` event,
 * is kept as the run's `context` step, told live as `agent.plan` and read back on a reload (`activeRunsIn`). A run on
 * the API has none.
 */

let f: Fixture;
afterEach(() => f?.close());

const post = (body: string) =>
  postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });

const onComputer = async (brain: Brain) => {
  f = await setup({ contextTools: true });
  const deps = { db: f.db, pubsub: f.pubsub, publicUrl: "https://agentes.chat" };
  const paired = await pairMachine(deps, f.owner.id, f.org.id, {
    name: "MacBook",
    hostname: "mac",
    os: "darwin",
    arch: "arm64",
    version: "0.8.0",
    protocol: MACHINE_PROTOCOL_VERSION,
    workspace: "/Users/w/agentes",
    exec: true,
  });
  await f.db
    .update(schema.agents)
    .set({ machineId: paired.machineId, brain: "claude_code" })
    .where(eq(schema.agents.id, f.agent.id));
  return createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: {
      status: async (id): Promise<MachineStatus> => ({
        id,
        orgId: f.org.id,
        name: "MacBook",
        online: true,
        execAllowed: true,
        os: "darwin",
        protocol: 8,
        executors: { claude: { version: "2.1.300", loggedIn: true }, detectedAt: new Date().toISOString() },
      }),
    },
  });
};

const PLAN = (now: number) =>
  [
    "Ler os posts da semana",
    "Ver o que os clientes aprovaram",
    "Montando a planilha",
    "Te mostrar antes de enviar",
  ].map((text, i) => ({
    text,
    status: i < now ? ("completed" as const) : i === now ? ("in_progress" as const) : ("pending" as const),
  }));

test("a computer brain's plan: told live whole on each change, kept, and the latest read back on a reload", async () => {
  let reloaded: Awaited<ReturnType<typeof activeRunsIn>> = [];
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      yield { type: "plan", items: PLAN(0) };
      yield { type: "tool_call", id: "r1", name: "Read", input: { file_path: "a.md" }, executed: { content: "ok" } };
      yield { type: "plan", items: PLAN(2) };
      // The writes go after the event: a page opened now reads the latest.
      await new Promise((r) => setTimeout(r, 50));
      reloaded = await activeRunsIn(f.db, f.org.id, f.general.id);
      yield { type: "text_delta", text: "Pronto." };
      yield { type: "done", text: "Pronto." };
    },
  };
  const handlers = await onComputer(brain);
  const events = f.listen(f.general.id);
  await post("@dev monta o relatório da semana?");
  await drainOutbox(f.db, handlers);

  const plans = events.filter((e) => e.type === "agent.plan");
  expect(plans).toHaveLength(2);
  expect(plans[1]).toMatchObject({
    agentId: f.agent.id,
    threadId: null,
    plan: [
      { text: "Ler os posts da semana", state: "done" },
      { text: "Ver o que os clientes aprovaram", state: "done" },
      { text: "Montando a planilha", state: "now" },
      { text: "Te mostrar antes de enviar", state: "next" },
    ],
  });
  expect(reloaded).toHaveLength(1);
  expect(reloaded[0]?.plan?.map((s) => s.state)).toEqual(["done", "done", "now", "next"]);
  const steps = (await f.db.select().from(schema.agentRunSteps)).filter(
    (s) => s.kind === "context" && (s.data as Record<string, unknown>).plan,
  );
  expect(steps).toHaveLength(2);
});

test("a run that said no plan shows none (as every run on the API); a background run keeps its plan, told to no one", async () => {
  let reloaded: Awaited<ReturnType<typeof activeRunsIn>> = [];
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      reloaded = await activeRunsIn(f.db, f.org.id, f.general.id);
      yield { type: "done", text: "Pronto." };
    },
  };
  const handlers = await onComputer(brain);
  await post("@dev oi");
  await drainOutbox(f.db, handlers);
  // No plan event, no plan: nothing invented.
  expect(reloaded).toHaveLength(1);
  expect(reloaded[0]?.plan).toBeUndefined();

  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  const events = f.listen(f.general.id);
  await keepRunPlan({ db: f.db, pubsub: f.pubsub }, { ...run, background: true }, null, PLAN(1));
  await new Promise((r) => setTimeout(r, 10));
  expect(events.filter((e) => e.type === "agent.plan")).toEqual([]);
  await keepRunPlan({ db: f.db, pubsub: f.pubsub }, run, null, PLAN(1));
  await new Promise((r) => setTimeout(r, 10));
  expect(events.filter((e) => e.type === "agent.plan")).toHaveLength(1);
});

test("a stored plan is read back only when well formed", () => {
  expect(
    runPlanFromStep({
      plan: [
        { text: "Ler", state: "done" },
        { text: "Montar", state: "now" },
      ],
    }),
  ).toEqual([
    { text: "Ler", state: "done" },
    { text: "Montar", state: "now" },
  ]);
  expect(runPlanFromStep({ plan: [{ text: "Ler", state: "finished" }, null, { text: 3, state: "next" }] })).toBeNull();
  expect(runPlanFromStep({ plan: "Ler" })).toBeNull();
  expect(runPlanFromStep(null)).toBeNull();
});
