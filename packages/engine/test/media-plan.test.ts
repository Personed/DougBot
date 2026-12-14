import { afterAll, beforeAll, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION, type MachineRequest, PLAN_IMAGE_PROTOCOL } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  createMediaGenerationToolSource,
  GENERATE_IMAGE_TOOL,
  GENERATE_VIDEO_TOOL,
  type MachineCaller,
  type MachineStatus,
  type ToolContext,
  updateAgent,
} from "../src";
import { planImageSeats } from "../src/media-plan";
import { type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

// Pictures drawn on a person's own ChatGPT or Gemini plan (docs/adr/doug-0159-images-from-a-plan.md): the agent's
// choice, the seat picked, the picture in the Drive and no credits spent.

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

let f: Fixture;
let machineId: string;
let account: string;
beforeAll(async () => {
  f = await setup();
  ({ machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
    name: "Box",
    protocol: MACHINE_PROTOCOL_VERSION,
  }));
  account = crypto.randomUUID();
  await f.db.insert(schema.machineAccounts).values({
    id: account,
    orgId: f.org.id,
    machineId,
    kind: "codex",
    label: "ChatGPT 1",
    status: "active",
    shared: true,
    createdBy: f.owner.id,
  });
  await f.db.update(schema.agents).set({ ownerUserId: f.owner.id }).where(eq(schema.agents.id, f.agent.id));
});
afterAll(async () => {
  await f.close();
});

function machines(protocol = MACHINE_PROTOCOL_VERSION) {
  const calls: MachineRequest[] = [];
  const status = (id: string): MachineStatus => ({
    id,
    orgId: f.org.id,
    name: "Box",
    online: true,
    execAllowed: true,
    os: "linux",
    protocol,
    executors: { codex: { version: "0.172.0" }, detectedAt: new Date().toISOString() },
  });
  const caller: MachineCaller = {
    status: async (id) => status(id),
    call: (async (_id: string, request: MachineRequest) => {
      calls.push(request);
      return {
        json: {},
        model: "codex",
        usage: { input: 500, output: 40, cacheRead: 0, cacheWrite: 0 },
        durationMs: 10,
        image: { base64: PNG.toString("base64"), contentType: "image/png" },
      };
    }) as MachineCaller["call"],
  };
  return { caller, calls };
}

const ctx = (): ToolContext =>
  ({
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: crypto.randomUUID(),
    channelId: f.general.id,
    threadRootId: "root",
    triggerMessageId: "root",
    toolUseId: `tool-${crypto.randomUUID()}`,
  }) as ToolContext;

test("an agent on the wallet keeps the wallet's tools; one on a plan gets generate_image without any wallet", async () => {
  const { caller } = machines();
  const deps = { db: f.db, zimMedia: null, artifacts: f.artifactDeps, machines: caller };
  expect(await createMediaGenerationToolSource(deps).tools(ctx())).toEqual([]);
  await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { mediaImageVia: "codex" });
  const names = (await createMediaGenerationToolSource(deps).tools(ctx())).map((t) => t.name);
  expect(names).toEqual([GENERATE_IMAGE_TOOL]);
  expect(names).not.toContain(GENERATE_VIDEO_TOOL);
  await expect(
    updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { mediaImageVia: "midjourney" as never }),
  ).rejects.toThrow("mediaImageVia");
});

test("the owner's ChatGPT account draws it: a route with `image`, the picture in the Drive, 0 credits", async () => {
  await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { mediaImageVia: "codex" });
  const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
  if (!agent) throw new Error("no agent");
  expect(await planImageSeats(f.db, agent, "codex")).toEqual([{ machineId, account }]);
  expect(await planImageSeats(f.db, agent, "antigravity")).toEqual([]);
  const { caller, calls } = machines();
  const deps = { db: f.db, zimMedia: null, artifacts: f.artifactDeps, machines: caller };
  const [tool] = await createMediaGenerationToolSource(deps).tools(ctx());
  if (!tool) throw new Error("no tool");
  const c = ctx();
  const out = await tool.execute({ prompt: "a green cube on white", aspect: "1:1" }, c);
  expect(out.isError).toBeFalsy();
  expect(out.content).toContain("no credits spent");
  const call = calls[0] as Extract<MachineRequest, { op: "brain.route" }>;
  expect(call).toMatchObject({ op: "brain.route", kind: "codex", account, image: { aspect: "1:1" } });
  const artifactId = (out.data as { artifact: { id: string } }).artifact.id;
  const [row] = await f.db
    .select()
    .from(schema.mediaGenerations)
    .where(and(eq(schema.mediaGenerations.orgId, f.org.id), eq(schema.mediaGenerations.artifactId, artifactId)));
  expect(row).toMatchObject({ model: "codex", credits: 0, status: "succeeded", runId: c.runId });
});

test("a computer too old to draw is passed over, and the agent is told why", async () => {
  await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { mediaImageVia: "codex" });
  const { caller, calls } = machines(PLAN_IMAGE_PROTOCOL - 1);
  const deps = { db: f.db, zimMedia: null, artifacts: f.artifactDeps, machines: caller };
  const [tool] = await createMediaGenerationToolSource(deps).tools(ctx());
  if (!tool) throw new Error("no tool");
  const out = await tool.execute({ prompt: "a cube" }, ctx());
  expect(out.isError).toBe(true);
  expect(out.content).toContain("needs a runner update");
  expect(calls).toHaveLength(0);
});

test("a Gemini choice with no Gemini account says where to connect one", async () => {
  await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { mediaImageVia: "antigravity" });
  const { caller } = machines();
  const deps = { db: f.db, zimMedia: null, artifacts: f.artifactDeps, machines: caller };
  const [tool] = await createMediaGenerationToolSource(deps).tools(ctx());
  if (!tool) throw new Error("no tool");
  const out = await tool.execute({ prompt: "a cube" }, ctx());
  expect(out.isError).toBe(true);
  expect(out.content).toContain("Contas de IA");
});
