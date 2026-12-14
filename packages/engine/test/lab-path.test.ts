import { afterEach, expect, test } from "bun:test";
import { OPENCODE_PROTOCOL } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  applyLabPath,
  type Brain,
  type BrainEvent,
  type BrainTurn,
  type ComputerBrainLink,
  computerBrainUnavailable,
  createCredential,
  createJobHandlers,
  drainOutbox,
  getLabPath,
  getLabPathSetting,
  LAB_REFUSALS,
  labFallsBack,
  labPathModeOf,
  labPlan,
  OpencodeBrain,
  setAgentBrain,
  setLabPath,
  setLabPathServerDefault,
  setLabPathSetting,
  updateAgent,
  withLabPath,
} from "../src";
import { agentAiState } from "../src/ai-status";
import type { BrainTurnRequest } from "../src/brains/codex";
import { post, statusOf } from "./cli-session-fixtures";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * The lab path (docs/adr/doug-0109-cheap-models-lab-path.md): an agent on a cheap API model (DeepSeek V4.1 Flash) runs as
 * OpenCode's CLI session on its computer, on OpenCode's free models, and its API model answers when the computer can't.
 */

let f: Fixture | undefined;
afterEach(async () => {
  setLabPathServerDefault("off");
  await f?.close();
  f = undefined;
});

const NOW = () => new Date().toISOString();
const OPENCODE = { version: "1.19.5" };

/**
 * A DeepSeek key, a computer online with OpenCode, and `@dev` on DeepSeek V4.1 Flash on that computer: the API agent
 * the lab path is for. `reply`: what the API model answers when it ends up answering.
 */
async function world(options: { reply?: string } = {}) {
  const fx = await setup({ reply: () => ({ chunks: [options.reply ?? "resposta da API"] }) });
  f = fx;
  const { machineId } = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
    name: "Box",
    protocol: OPENCODE_PROTOCOL,
    exec: true,
  });
  await fx.db
    .update(schema.machines)
    .set({ online: true, lastSeenAt: new Date(), executors: { opencode: OPENCODE, detectedAt: NOW() } })
    .where(eq(schema.machines.id, machineId));
  const key = await createCredential(fx.db, fx.keyWrapper, fx.owner.id, fx.org.id, {
    provider: "deepseek",
    label: "ds",
    apiKey: "sk-deepseek-test-1234567890",
  });
  await updateAgent(fx.db, fx.owner.id, fx.org.id, fx.agent.id, { model: "deepseek-flash", credentialId: key.id });
  await fx.db.update(schema.agents).set({ machineId }).where(eq(schema.agents.id, fx.agent.id));
  const agent = async () => {
    const [row] = await fx.db.select().from(schema.agents).where(eq(schema.agents.id, fx.agent.id));
    if (!row) throw new Error("no agent");
    return row;
  };
  return { fx, machineId, key, agent };
}

/** Its computer as the hub says it is now: online, with OpenCode (or without it). */
const hub = (opencode = true, over: Parameters<typeof statusOf>[1] = {}) => ({
  status: async (id: string) =>
    statusOf(id, {
      protocol: OPENCODE_PROTOCOL,
      os: "linux",
      executors: opencode ? { opencode: OPENCODE, detectedAt: NOW() } : { detectedAt: NOW() },
      ...over,
    }),
});

/** An OpenCode that keeps what each turn received and answers "feito". */
function scriptedOpencode() {
  const seen: BrainTurn[] = [];
  const brain: Brain = {
    kind: "opencode",
    async *run(turn) {
      seen.push({ ...turn });
      yield { type: "usage", input: 40, output: 5, source: "plan", model: turn.model ?? "" };
      yield { type: "done", text: "feito" };
    },
  };
  return { brain, seen };
}

const runsOf = (fx: Fixture) => fx.db.select().from(schema.agentRuns);
const auditActions = async (fx: Fixture) =>
  (await fx.db.select().from(schema.auditLog)).filter((a) => a.action.includes("lab_path"));

/** `setLabPathSetting`'s and `setLabPath`'s dependencies, for a fixture. */
const depsOf = (fx: Fixture) => ({ db: fx.db, pubsub: fx.pubsub });
/** The workspace's mode, with the acknowledgement turning it on takes. */
const workspaceMode = (fx: Fixture, mode: "off" | "free" | null) =>
  setLabPathSetting(depsOf(fx), fx.owner.id, fx.org.id, mode, { acknowledge: true });
/** An agent's own switch, with the acknowledgement turning it on takes. */
const agentSwitch = (fx: Fixture, agentId: string, on: boolean) =>
  setLabPath(depsOf(fx), fx.owner.id, fx.org.id, agentId, { on, acknowledge: true });

test("the server's default and the workspace's own choice: the workspace wins, null follows the server", async () => {
  const { fx } = await world();
  expect(await labPathModeOf(fx.db, fx.org.id)).toBe("off");
  setLabPathServerDefault("free");
  expect(await labPathModeOf(fx.db, fx.org.id)).toBe("free");
  expect(await getLabPathSetting(fx.db, fx.owner.id, fx.org.id)).toEqual({
    server: "free",
    workspace: null,
    mode: "free",
  });
  expect(await workspaceMode(fx, "off")).toEqual({
    server: "free",
    workspace: "off",
    mode: "off",
  });
  expect(await labPathModeOf(fx.db, fx.org.id)).toBe("off");
  expect((await workspaceMode(fx, null)).mode).toBe("free");
  // Anyone who isn't a member of the workspace reads nothing; who doesn't manage agents sets nothing.
  const bia = await addMember(fx.db, fx.org.id, "member", "bia");
  await expect(setLabPathSetting(depsOf(fx), bia.id, fx.org.id, "free", { acknowledge: true })).rejects.toMatchObject({
    name: "ForbiddenError",
  });
  await expect(workspaceMode(fx, "any" as never)).rejects.toMatchObject({
    code: "lab_path.invalid",
  });
  expect((await auditActions(fx)).map((a) => a.action)).toEqual([
    "organization.lab_path_changed",
    "organization.lab_path_changed",
  ]);
});

test("turning it on says where the words go: without the acknowledgement nothing is set and nothing moves", async () => {
  const { fx, agent } = await world();
  const deps = depsOf(fx);
  const refused = { name: "ValidationError", code: "lab_path.acknowledge" };
  await expect(setLabPathSetting(deps, fx.owner.id, fx.org.id, "free")).rejects.toMatchObject(refused);
  await expect(setLabPathSetting(deps, fx.owner.id, fx.org.id, "free", { acknowledge: false })).rejects.toMatchObject(
    refused,
  );
  await expect(setLabPath(deps, fx.owner.id, fx.org.id, fx.agent.id, { on: true })).rejects.toMatchObject(refused);
  await expect(
    setLabPath(deps, fx.owner.id, fx.org.id, fx.agent.id, { on: true, acknowledge: false }),
  ).rejects.toMatchObject(refused);
  expect((await getLabPathSetting(fx.db, fx.owner.id, fx.org.id)).workspace).toBeNull();
  expect(await agent()).toMatchObject({ brain: "model", labFrom: null });
  expect(await auditActions(fx)).toEqual([]);
  // Off, and following the server, are never gated: turning it off is always allowed.
  await setLabPathSetting(deps, fx.owner.id, fx.org.id, "off");
  await setLabPathSetting(deps, fx.owner.id, fx.org.id, null);
  await setLabPath(deps, fx.owner.id, fx.org.id, fx.agent.id, { on: false });
  // The acknowledgement is in the audit of what it turned on.
  await workspaceMode(fx, "free");
  await agentSwitch(fx, fx.agent.id, true);
  const turnedOn = (await auditActions(fx)).filter(
    (a) => (a.details as { on?: boolean; workspace?: string }).on === true,
  );
  expect(turnedOn.map((a) => (a.details as { acknowledged?: boolean }).acknowledged)).toEqual([true]);
  const workspaceRow = (await auditActions(fx)).find(
    (a) => a.action === "organization.lab_path_changed" && (a.details as { workspace?: string }).workspace === "free",
  );
  expect(workspaceRow?.details).toMatchObject({ workspace: "free", acknowledged: true });
});

test("who can be on the lab path: an API agent on a measured model with a computer that runs OpenCode, nobody else", async () => {
  const { fx, machineId, agent } = await world();
  const plan = (mode: "off" | "free" = "free") => agent().then((a) => labPlan(fx.db, a, mode, { ignoreOptout: false }));
  expect(await plan()).toEqual({ ok: true, model: "opencode/deepseek-v4.1-flash-free", label: "DeepSeek V4.1 Flash" });
  expect(await plan("off")).toMatchObject({ ok: false, reason: "off" });

  // A model nobody measured there, and "Automático".
  await fx.db.update(schema.agents).set({ model: "claude-sonnet-5-5" }).where(eq(schema.agents.id, fx.agent.id));
  expect(await plan()).toMatchObject({ ok: false, reason: "no_model" });
  await fx.db.update(schema.agents).set({ model: "auto" }).where(eq(schema.agents.id, fx.agent.id));
  expect(await plan()).toMatchObject({ ok: false, reason: "no_model" });
  await fx.db.update(schema.agents).set({ model: "deepseek-flash" }).where(eq(schema.agents.id, fx.agent.id));

  // A computer brain already, a person's "back to the API".
  await fx.db.update(schema.agents).set({ brain: "claude_code" }).where(eq(schema.agents.id, fx.agent.id));
  expect(await plan()).toMatchObject({ ok: false, reason: "not_api" });
  await fx.db.update(schema.agents).set({ brain: "model", labOptout: true }).where(eq(schema.agents.id, fx.agent.id));
  expect(await plan()).toMatchObject({ ok: false, reason: "opted_out" });
  expect(await labPlan(fx.db, await agent(), "free", { ignoreOptout: true })).toMatchObject({ ok: true });
  await fx.db.update(schema.agents).set({ labOptout: false }).where(eq(schema.agents.id, fx.agent.id));

  // Its computer: none, offline, without OpenCode, a runner too old, its tool off.
  const machine = (set: Partial<typeof schema.machines.$inferInsert>) =>
    fx.db.update(schema.machines).set(set).where(eq(schema.machines.id, machineId));
  await machine({ online: false });
  expect(await plan()).toMatchObject({ ok: false, reason: "computer_offline" });
  await machine({ online: true, executors: { detectedAt: NOW() } });
  expect(await plan()).toMatchObject({ ok: false, reason: "opencode_unavailable", detail: "not_installed" });
  await machine({ executors: { opencode: OPENCODE, detectedAt: NOW() }, protocol: OPENCODE_PROTOCOL - 1 });
  expect(await plan()).toMatchObject({ ok: false, reason: "opencode_unavailable", detail: "runner_old" });
  await machine({ protocol: OPENCODE_PROTOCOL, access: { folders: [], tools: { opencode: false } } as never });
  expect(await plan()).toMatchObject({ ok: false, reason: "opencode_unavailable", detail: "tool_off" });
  await machine({ access: null });
  // Its OpenCode lists the models it can run (`opencode models`, in the person's own setup): a list with the free one
  // is the free tier served; a list without it (only the person's own provider) is a computer that can't run it.
  const lists = (models: { id: string; free?: boolean }[]) =>
    machine({ executors: { opencode: { ...OPENCODE, models }, detectedAt: NOW() } });
  await lists([{ id: "refuseless/glm-5.3-flash-abliterated" }, { id: "refuseless/minimax-m3.1-flash" }]);
  expect(await plan()).toMatchObject({ ok: false, reason: "opencode_unavailable", detail: "model_missing" });
  await lists([
    { id: "opencode/big-pickle", free: true },
    { id: "opencode/deepseek-v4.1-flash-free", free: true },
  ]);
  expect(await plan()).toMatchObject({ ok: true, model: "opencode/deepseek-v4.1-flash-free" });
  await lists([]);
  expect(await plan()).toMatchObject({ ok: true });
  await fx.db.update(schema.agents).set({ machineId: null }).where(eq(schema.agents.id, fx.agent.id));
  expect(await plan()).toMatchObject({ ok: false, reason: "no_computer" });
  // The refusals the API words are the ones the plan gives.
  expect(LAB_REFUSALS).toContain("opencode_unavailable");
});

test("the agent's own switch: on moves it to OpenCode as a CLI session with the free model, off puts it back as it was", async () => {
  const { fx, agent } = await world();
  const deps = { db: fx.db, pubsub: fx.pubsub };
  const before = await agent();
  expect(await getLabPath(fx.db, fx.owner.id, fx.org.id, fx.agent.id)).toEqual({
    on: false,
    optedOut: false,
    model: "opencode/deepseek-v4.1-flash-free",
    mode: "off",
  });

  // The agent's own switch moves it whatever the workspace's mode says.
  const on = await setLabPath(deps, fx.owner.id, fx.org.id, fx.agent.id, { on: true, acknowledge: true });
  expect(on).toMatchObject({ on: true, optedOut: false, model: "opencode/deepseek-v4.1-flash-free" });
  expect(await agent()).toMatchObject({
    brain: "opencode",
    brainModel: "opencode/deepseek-v4.1-flash-free",
    brainAccountId: null,
    cliSession: true,
    labOptout: false,
    // Its API model and key stay: they answer when the computer can't.
    model: "deepseek-flash",
    credentialId: before.credentialId,
    labFrom: { brain: "model", brainModel: null, brainAccountId: null, cliSession: false, via: "agent" },
  });
  // Again: nothing more to do.
  await setLabPath(deps, fx.owner.id, fx.org.id, fx.agent.id, { on: true, acknowledge: true });

  const off = await setLabPath(deps, fx.owner.id, fx.org.id, fx.agent.id, { on: false });
  expect(off).toMatchObject({ on: false, optedOut: true });
  expect(await agent()).toMatchObject({
    brain: "model",
    brainModel: null,
    cliSession: false,
    labFrom: null,
    labOptout: true,
    model: "deepseek-flash",
  });
  // Its audit: who, and what.
  const rows = await auditActions(fx);
  expect(rows.map((a) => [a.action, (a.details as { on: boolean }).on, a.actorId])).toEqual([
    ["agent.lab_path_changed", true, fx.owner.id],
    ["agent.lab_path_changed", false, fx.owner.id],
  ]);

  // Turned on after "back to the API": the person's own switch lifts it.
  expect(await setLabPath(deps, fx.owner.id, fx.org.id, fx.agent.id, { on: true, acknowledge: true })).toMatchObject({
    on: true,
    optedOut: false,
  });
});

test("the switch refuses what can't run there, says why, and is for who manages the agent", async () => {
  const { fx } = await world();
  const deps = { db: fx.db, pubsub: fx.pubsub };
  const bia = await addMember(fx.db, fx.org.id, "member", "bia");
  await expect(setLabPath(deps, bia.id, fx.org.id, fx.agent.id, { on: true })).rejects.toMatchObject({
    name: "ForbiddenError",
  });
  await expect(getLabPath(fx.db, bia.id, fx.org.id, fx.agent.id)).rejects.toMatchObject({ name: "ForbiddenError" });

  await fx.db.update(schema.machines).set({ executors: { detectedAt: NOW() } });
  const refused = await setLabPath(deps, fx.owner.id, fx.org.id, fx.agent.id, { on: true, acknowledge: true }).catch(
    (e) => e,
  );
  expect(refused).toMatchObject({
    name: "ConflictError",
    code: "lab_path.unavailable",
    params: { reason: "opencode_unavailable", detail: "not_installed" },
  });
  expect(await getLabPath(fx.db, fx.owner.id, fx.org.id, fx.agent.id)).toMatchObject({
    on: false,
    model: null,
    reason: "opencode_unavailable",
  });
  await fx.db.update(schema.agents).set({ model: "claude-sonnet-5-5" }).where(eq(schema.agents.id, fx.agent.id));
  await expect(
    setLabPath(deps, fx.owner.id, fx.org.id, fx.agent.id, { on: true, acknowledge: true }),
  ).rejects.toMatchObject({
    params: { reason: "no_model" },
  });
});

test("the workspace's default moves an agent at its next run, once, and leaves alone one put back on the API", async () => {
  const { fx, agent } = await world();
  // Off: nothing moves, and no query is made for an agent that isn't there to move.
  expect((await withLabPath(fx.db, await agent()))?.brain).toBe("model");
  await workspaceMode(fx, "free");
  const moved = await withLabPath(fx.db, await agent(), fx.pubsub);
  expect(moved).toMatchObject({ brain: "opencode", cliSession: true, labFrom: { via: "workspace" } });
  const last = (await auditActions(fx)).at(-1);
  expect(last).toMatchObject({ actorType: "system", actorId: null, details: { on: true, via: "workspace" } });
  // Moved already: the same row, nothing more written.
  expect((await withLabPath(fx.db, moved))?.labFrom).toEqual(moved?.labFrom);
  expect(await auditActions(fx)).toHaveLength(2);

  // Put back on the API on purpose: the workspace's default never moves it again.
  await setLabPath({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.agent.id, { on: false });
  expect((await withLabPath(fx.db, await agent()))?.brain).toBe("model");
  expect(await agent()).toMatchObject({ labFrom: null, labOptout: true });
});

test("an existing agent kept on the API on purpose, before anything moved it, is never moved by the workspace", async () => {
  const w = await world();
  const { fx, agent } = w;
  const ana = await second(w, "Ana");
  // Ana is told to stay on the API (the same switch, off): nothing moved her, and nothing will.
  expect(await agentSwitch(fx, ana.id, false)).toMatchObject({ on: false, optedOut: true });
  expect(await ana.read()).toMatchObject({ brain: "model", labFrom: null, labOptout: true, cliSession: false });
  const [off] = (await auditActions(fx)).slice(-1);
  expect(off).toMatchObject({
    action: "agent.lab_path_changed",
    targetId: ana.id,
    details: { on: false, optout: true },
  });
  // Again: nothing more to write.
  await agentSwitch(fx, ana.id, false);
  expect(await auditActions(fx)).toHaveLength(1);

  await workspaceMode(fx, "free");
  const applied = await applyLabPath(depsOf(fx), fx.owner.id, fx.org.id);
  expect(applied.moved.map((m) => m.name)).toEqual(["Dev"]);
  expect(applied.skipped).toEqual([{ agentId: ana.id, name: "Ana", reason: "opted_out" }]);
  expect((await withLabPath(fx.db, await ana.read()))?.brain).toBe("model");
  expect(await agent()).toMatchObject({ brain: "opencode" });
  // Her own switch lifts it, and only it.
  expect(await agentSwitch(fx, ana.id, true)).toMatchObject({ on: true, optedOut: false });
  expect(await ana.read()).toMatchObject({ brain: "opencode", labFrom: { via: "agent" }, labOptout: false });
});

/** A second API agent on the same computer and key as the fixture's, on DeepSeek V4.1 Flash. */
async function second(w: Awaited<ReturnType<typeof world>>, name: string) {
  const [row] = await w.fx.db
    .insert(schema.agents)
    .values({
      orgId: w.fx.org.id,
      name,
      handle: name.toLowerCase(),
      model: "deepseek-flash",
      credentialId: w.key.id,
      machineId: w.machineId,
    })
    .returning();
  if (!row) throw new Error("no agent");
  const read = async () => {
    const [now] = await w.fx.db.select().from(schema.agents).where(eq(schema.agents.id, row.id));
    if (!now) throw new Error("no agent");
    return now;
  };
  return { id: row.id, read };
}

test("off means off: the mode going off puts back what the default moved, now, and keeps what a person moved", async () => {
  const w = await world();
  const { fx, agent } = w;
  const ana = await second(w, "Ana");
  // Ana is a person's own choice; Dev is the workspace's, moved by apply.
  await agentSwitch(fx, ana.id, true);
  await workspaceMode(fx, "free");
  const applied = await applyLabPath(depsOf(fx), fx.owner.id, fx.org.id);
  expect(applied.moved.map((m) => m.name)).toEqual(["Dev"]);
  expect(await agent()).toMatchObject({ brain: "opencode", labFrom: { via: "apply" } });
  expect(await ana.read()).toMatchObject({ brain: "opencode", labFrom: { via: "agent" } });

  expect(await workspaceMode(fx, "off")).toMatchObject({ workspace: "off", mode: "off" });
  // Dev is back as it was and is not marked as put back by a person: the default moves it again when it applies again.
  expect(await agent()).toMatchObject({
    brain: "model",
    brainModel: null,
    cliSession: false,
    labFrom: null,
    labOptout: false,
    model: "deepseek-flash",
  });
  expect(await ana.read()).toMatchObject({ brain: "opencode", cliSession: true, labFrom: { via: "agent" } });
  const released = (await auditActions(fx)).filter((a) => (a.details as { why?: string }).why === "mode");
  expect(released).toHaveLength(1);
  expect(released[0]).toMatchObject({
    action: "agent.lab_path_changed",
    actorId: fx.owner.id,
    targetId: fx.agent.id,
    details: { on: false, optout: false, why: "mode" },
  });
  // Turned on again, the next run of the default's agent moves it once more; Ana never left.
  await workspaceMode(fx, "free");
  expect((await withLabPath(fx.db, await agent(), fx.pubsub))?.labFrom).toMatchObject({ via: "workspace" });
  // Following the server while the server's mode is off is off too.
  await workspaceMode(fx, null);
  expect(await agent()).toMatchObject({ brain: "model", labFrom: null });
  expect(await ana.read()).toMatchObject({ brain: "opencode" });
});

test("an agent the default moved, then turned on by a person, is theirs: the workspace going off leaves it", async () => {
  const { fx, agent } = await world();
  await workspaceMode(fx, "free");
  await withLabPath(fx.db, await agent(), fx.pubsub);
  expect(await agent()).toMatchObject({ labFrom: { via: "workspace" } });
  // Not on again: it is on already; what changes is whose choice it is.
  expect(await agentSwitch(fx, fx.agent.id, true)).toMatchObject({ on: true, optedOut: false });
  expect(await agent()).toMatchObject({ brain: "opencode", labFrom: { via: "agent" } });
  const adopted = (await auditActions(fx)).filter((a) => (a.details as { adopted?: boolean }).adopted);
  expect(adopted).toHaveLength(1);
  expect(adopted[0]).toMatchObject({ actorId: fx.owner.id, details: { on: true, via: "agent", acknowledged: true } });
  // Again: nothing more to write.
  await agentSwitch(fx, fx.agent.id, true);
  expect((await auditActions(fx)).filter((a) => (a.details as { adopted?: boolean }).adopted)).toHaveLength(1);

  await workspaceMode(fx, "off");
  expect(await agent()).toMatchObject({ brain: "opencode", labFrom: { via: "agent" } });
  // Nor does the next run take it back: only its own switch does.
  expect((await withLabPath(fx.db, await agent()))?.brain).toBe("opencode");
  await agentSwitch(fx, fx.agent.id, false);
  expect(await agent()).toMatchObject({ brain: "model", labFrom: null, labOptout: true });
});

test("the server's default turned off puts back what it moved, at the agent's next run, and only that", async () => {
  const w = await world();
  const { fx, agent } = w;
  const ana = await second(w, "Ana");
  setLabPathServerDefault("free");
  await withLabPath(fx.db, await agent(), fx.pubsub);
  await agentSwitch(fx, ana.id, true);
  expect(await agent()).toMatchObject({ brain: "opencode", labFrom: { via: "workspace" } });

  // Still on: a run changes nothing.
  expect((await withLabPath(fx.db, await agent()))?.brain).toBe("opencode");
  setLabPathServerDefault("off");
  const back = await withLabPath(fx.db, await agent(), fx.pubsub);
  expect(back).toMatchObject({ brain: "model", labFrom: null, labOptout: false, cliSession: false });
  expect(await agent()).toMatchObject({ brain: "model", labFrom: null });
  const row = (await auditActions(fx)).at(-1);
  expect(row).toMatchObject({ actorType: "system", actorId: null, details: { on: false, optout: false, why: "mode" } });
  // Ana's own switch is her person's choice: the server's default going off leaves her where she is.
  expect((await withLabPath(fx.db, await ana.read()))?.brain).toBe("opencode");
});

test("an agent whose API model isn't a measured one any more comes off the lab path at its next run", async () => {
  const { fx, agent } = await world();
  await agentSwitch(fx, fx.agent.id, true);
  // Still DeepSeek V4.1 Flash under another name: it stays.
  await fx.db
    .update(schema.agents)
    .set({ model: "opendesign:deepseek-v4.1-flash" })
    .where(eq(schema.agents.id, fx.agent.id));
  expect((await withLabPath(fx.db, await agent()))?.brain).toBe("opencode");
  // Another model: the lab path was that model run there.
  await fx.db.update(schema.agents).set({ model: "claude-sonnet-5-5" }).where(eq(schema.agents.id, fx.agent.id));
  const back = await withLabPath(fx.db, await agent(), fx.pubsub);
  expect(back).toMatchObject({ brain: "model", labFrom: null, labOptout: false, model: "claude-sonnet-5-5" });
  expect((await auditActions(fx)).at(-1)).toMatchObject({
    actorType: "system",
    details: { on: false, optout: false, why: "model" },
  });
});

test("a model nobody measured, no computer or no OpenCode there: the run's agent is returned as it was", async () => {
  const { fx, agent } = await world();
  await workspaceMode(fx, "free");
  await fx.db.update(schema.machines).set({ executors: { detectedAt: NOW() } });
  expect((await withLabPath(fx.db, await agent()))?.brain).toBe("model");
  await fx.db.update(schema.agents).set({ model: "claude-sonnet-5-5" }).where(eq(schema.agents.id, fx.agent.id));
  expect((await withLabPath(fx.db, await agent()))?.brain).toBe("model");
  expect(await withLabPath(fx.db, null)).toBeNull();
  expect(await auditActions(fx)).toHaveLength(1);
});

test("apply moves every agent that can be moved now and says why the others weren't", async () => {
  const { fx, machineId, key } = await world();
  const deps = { db: fx.db, pubsub: fx.pubsub };
  await fx.db.insert(schema.agents).values({
    orgId: fx.org.id,
    name: "Ana",
    handle: "ana",
    model: "opendesign:deepseek-v4.1-flash",
    credentialId: key.id,
    machineId,
  });
  const bia = await fx.db
    .insert(schema.agents)
    .values({ orgId: fx.org.id, name: "Bia", handle: "bia", model: "deepseek-flash", credentialId: key.id })
    .returning({ id: schema.agents.id });
  const caio = await fx.db
    .insert(schema.agents)
    .values({ orgId: fx.org.id, name: "Caio", handle: "caio", model: "claude-sonnet-5-5", machineId })
    .returning({ id: schema.agents.id });
  // The workspace's mode off: nobody moves, and every agent on a measured model says so.
  const off = await applyLabPath(deps, fx.owner.id, fx.org.id);
  expect(off.moved).toEqual([]);
  expect(off.skipped.map((s) => [s.name, s.reason]).sort()).toEqual([
    ["Ana", "off"],
    ["Bia", "off"],
    ["Dev", "off"],
  ]);
  await workspaceMode(fx, "free");
  const out = await applyLabPath(deps, fx.owner.id, fx.org.id);
  expect(out.moved.map((m) => m.name).sort()).toEqual(["Ana", "Dev"]);
  expect(out.moved.every((m) => m.model === "opencode/deepseek-v4.1-flash-free")).toBe(true);
  // Bia has a measured model and no computer; Caio's model isn't one: only the first is named.
  expect(out.skipped).toEqual([{ agentId: bia[0]?.id ?? "", name: "Bia", reason: "no_computer" }]);
  expect(caio[0]?.id).toBeDefined();
  const bianca = await addMember(fx.db, fx.org.id, "member", "bianca");
  await expect(applyLabPath(deps, bianca.id, fx.org.id)).rejects.toMatchObject({ name: "ForbiddenError" });
});

test("an agent on the lab path keeps its place when a person changes its AI by hand: back as it was, left alone", async () => {
  const { fx, agent } = await world();
  const deps = { db: fx.db, pubsub: fx.pubsub };
  await setLabPath(deps, fx.owner.id, fx.org.id, fx.agent.id, { on: true, acknowledge: true });
  // Only its effort or speed: still on it.
  await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { effort: "high" });
  expect(await agent()).toMatchObject({ brain: "opencode", labFrom: expect.anything(), labOptout: false });
  // Another model, another brain, or the API: the person's choice stands.
  await setAgentBrain(deps, fx.owner.id, fx.org.id, fx.agent.id, { brain: "model" });
  expect(await agent()).toMatchObject({ brain: "model", labFrom: null, labOptout: true, cliSession: false });
});

test("when OpenCode can't think on a computer, the API model answers; the other rules of falling back", () => {
  const lab = { labFrom: {} as never };
  const state = { worked: false, again: false, computerGone: false };
  const may = (code: string, over: Partial<typeof state> = {}, extra = {}) =>
    labFallsBack(lab, { code, ...extra }, { ...state, ...over });
  for (const code of [
    "plan_limit",
    "not_logged_in",
    "opencode_missing",
    "tool_off",
    "runner_outdated",
    "no_computer",
  ]) {
    expect(may(code)).toBe(true);
  }
  // A computer that is only offline is waited for, until it is gone past the outage grace.
  expect(may("machine_offline")).toBe(false);
  expect(may("machine_offline", { computerGone: true })).toBe(true);
  expect(may("machine_paused")).toBe(false);
  expect(may("busy")).toBe(false);
  // A provider's failure before any work: the API is another provider.
  expect(may("opencode_failed", {}, { cause: "provider_unavailable" })).toBe(true);
  expect(may("opencode_failed", {}, { cause: "other" })).toBe(false);
  expect(may("opencode_failed")).toBe(false);
  // Never after the turn worked, twice, for a queued wait, or for an agent that isn't on the lab path.
  expect(may("plan_limit", { worked: true })).toBe(false);
  expect(may("plan_limit", { again: true })).toBe(false);
  expect(may("plan_limit", {}, { queued: true })).toBe(false);
  expect(labFallsBack({ labFrom: null }, { code: "plan_limit" }, state)).toBe(false);
});

test("a computer whose owner is someone else still thinks for an agent on the lab path: the free tier alone, no sign-in of the computer", () => {
  const status = statusOf("m1", {
    protocol: OPENCODE_PROTOCOL,
    os: "linux",
    pairedByUserId: "someone",
    executors: { opencode: OPENCODE, detectedAt: NOW() },
  });
  const model = "opencode/deepseek-v4.1-flash-free";
  const unavailable = (labFree: boolean, owners = false, st = status) =>
    computerBrainUnavailable("opencode", "m1", st, Date.now(), undefined, owners, undefined, model, labFree);
  // Without the lab path, a computer someone connected thinks for that person's agents only.
  expect(unavailable(false)).toMatchObject({ code: "plan_not_owner" });
  expect(unavailable(false, true)).toBeNull();
  // On it, whoever connected it: the free models, which no sign-in of the computer reaches.
  expect(unavailable(true)).toBeNull();
  // The rest still holds: no CLI, a runner too old, a computer offline.
  expect(unavailable(true, false, { ...status, executors: { detectedAt: NOW() } })).toMatchObject({
    code: "opencode_missing",
  });
  expect(unavailable(true, false, { ...status, protocol: OPENCODE_PROTOCOL - 1 })).toMatchObject({
    code: "runner_outdated",
  });
  expect(unavailable(true, false, { ...status, online: false })).toMatchObject({ code: "machine_offline" });
});

test("the OpenCode brain sends the free tier for a lab-path turn, on a computer anyone connected, and only OpenCode's own models", async () => {
  const sent: BrainTurnRequest[] = [];
  const link: ComputerBrainLink = {
    async status() {
      return {
        online: true,
        execAllowed: true,
        protocol: OPENCODE_PROTOCOL,
        executors: { opencode: OPENCODE },
        pairedByUserId: "someone",
      };
    },
    async turn(_machineId, request, { onEvent }) {
      sent.push(request);
      onEvent({ type: "done", text: "ok", session: { id: "s" } });
    },
    async steer() {
      return { status: "unsupported" };
    },
  };
  const turn = (over: Partial<BrainTurn>): BrainTurn => ({
    runId: "0193aaaa-0000-7000-8000-000000000001",
    orgId: "org",
    agentId: "agent",
    channelId: "channel",
    threadRootId: null,
    system: "You are Dev.",
    messages: [{ role: "user", content: "oi" }],
    tools: [],
    trigger: "oi",
    session: { id: "0193aaaa-0000-7000-8000-00000000f0de", resume: false, machineId: "m1", cwd: "" },
    ...over,
  });
  const run = async (over: Partial<BrainTurn>) => {
    const events: BrainEvent[] = [];
    const brain = new OpencodeBrain({ link, mcp: async () => ({ token: "t" }) });
    for await (const e of brain.run(turn(over), {
      signal: new AbortController().signal,
      executeTool: async () => ({ content: "" }),
    }))
      events.push(e);
    return events;
  };
  await run({ model: "opencode/deepseek-v4.1-flash-free" });
  await run({ model: "opencode/deepseek-v4.1-flash-free", freeTierOnly: true });
  expect(sent[0]?.freeTier).toBeUndefined();
  expect(sent[1]?.freeTier).toBe(true);
  // Never another provider's model on it: no key the computer holds thinks for anyone's agent.
  const paid = await run({ model: "anthropic/claude-x", freeTierOnly: true });
  expect(paid[0]).toMatchObject({ type: "error", code: "not_logged_in" });
  expect(sent).toHaveLength(2);
});

test("a run of a lab-path agent thinks as an OpenCode CLI session on the free model, with the lab's own bridge rules", async () => {
  const { fx, machineId, agent } = await world();
  // Its computer's owner is another person: the free tier thinks for the agent anyway.
  const other = await addMember(fx.db, fx.org.id, "member", "other");
  await fx.db.update(schema.machines).set({ pairedByUserId: other.id }).where(eq(schema.machines.id, machineId));
  await fx.db.update(schema.agents).set({ ownerUserId: fx.owner.id }).where(eq(schema.agents.id, fx.agent.id));
  await workspaceMode(fx, "free");
  const { brain, seen } = scriptedOpencode();
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { opencode: () => brain },
    machines: hub(true, { pairedByUserId: other.id }),
  });
  await post(fx, "@dev oi");
  await drainOutbox(fx.db, handlers);

  expect(seen).toHaveLength(1);
  expect(seen[0]).toMatchObject({
    model: "opencode/deepseek-v4.1-flash-free",
    cliSession: true,
    freeTierOnly: true,
    session: { machineId, resume: false },
  });
  expect(await agent()).toMatchObject({ brain: "opencode", cliSession: true });
  const [run] = await runsOf(fx);
  expect(run).toMatchObject({ status: "done", brain: "opencode" });
  // A CLI session's binding, as the lab's: its next message resumes it.
  const bindings = await fx.db.select().from(schema.agentCliSessions);
  expect(bindings.map((b) => b.brain)).toEqual(["opencode"]);
  await post(fx, "@dev de novo");
  await drainOutbox(fx.db, handlers);
  expect(seen).toHaveLength(2);
  expect(seen[1]?.session).toMatchObject({ id: seen[0]?.session?.id, resume: true });
  // Nothing went to the API.
  expect(fx.provider.calls).toHaveLength(0);
});

test("when its computer can't run OpenCode the run is answered by the API model, quietly, and the next one tries OpenCode again", async () => {
  const { fx, agent } = await world({ reply: "respondi pela API" });
  await setLabPath({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.agent.id, {
    on: true,
    acknowledge: true,
  });
  const { brain, seen } = scriptedOpencode();
  // The hub says its CLI is gone, though the row of the computer still lists it.
  let opencode = false;
  const handlers = createJobHandlers({
    ...fx.jobDeps,
    brains: { opencode: () => brain },
    machines: { status: (id) => hub(opencode).status(id) },
  });
  await post(fx, "@dev oi");
  await drainOutbox(fx.db, handlers);

  expect(seen).toHaveLength(0);
  expect(fx.provider.calls).toHaveLength(1);
  expect(fx.provider.calls[0]).toMatchObject({ request: { model: "deepseek-flash" } });
  const [run] = await runsOf(fx);
  expect(run).toMatchObject({ status: "done", brain: "model" });
  const steps = await fx.db
    .select()
    .from(schema.agentRunSteps)
    .where(and(eq(schema.agentRunSteps.runId, run?.id ?? ""), eq(schema.agentRunSteps.kind, "context")));
  expect(steps.some((s) => (s.data as { brainFallback?: { labPath?: boolean } }).brainFallback?.labPath)).toBe(true);
  const said = (await fx.db.select().from(schema.messages)).filter((m) => m.authorAgentId === fx.agent.id);
  expect(said.map((m) => m.body)).toContain("respondi pela API");
  // The agent itself is still on the lab path: only that run went another way.
  expect(await agent()).toMatchObject({ brain: "opencode", labFrom: expect.anything() });

  // The computer has OpenCode again: its next message thinks there.
  opencode = true;
  await post(fx, "@dev e agora");
  await drainOutbox(fx.db, handlers);
  expect(seen).toHaveLength(1);
  expect(fx.provider.calls).toHaveLength(1);
});

test("when OpenCode there doesn't offer the free model (it was retired), the API model answers that run before any work", async () => {
  const { fx, agent } = await world({ reply: "respondi pela API" });
  await agentSwitch(fx, fx.agent.id, true);
  let turns = 0;
  const retired: Brain = {
    kind: "opencode",
    async *run() {
      turns++;
      // The runner's own words when `session/set_config_option` refuses the model.
      yield {
        type: "error",
        code: "opencode_failed",
        message: "OpenCode here doesn't offer opencode/deepseek-v4.1-flash-free: Unknown model",
        retryable: false,
      };
    },
  };
  const handlers = createJobHandlers({ ...fx.jobDeps, brains: { opencode: () => retired }, machines: hub(true) });
  await post(fx, "@dev oi");
  await drainOutbox(fx.db, handlers);

  expect(turns).toBe(1);
  expect(fx.provider.calls).toHaveLength(1);
  expect(fx.provider.calls[0]).toMatchObject({ request: { model: "deepseek-flash" } });
  expect((await runsOf(fx))[0]).toMatchObject({ status: "done", brain: "model" });
  expect(await agent()).toMatchObject({ brain: "opencode", labFrom: expect.anything() });
});

test("a plain OpenCode failure that isn't about a provider or its model is the agent's failure, not a reason to bill the API", async () => {
  const { fx } = await world({ reply: "respondi pela API" });
  await agentSwitch(fx, fx.agent.id, true);
  const broken: Brain = {
    kind: "opencode",
    async *run() {
      yield { type: "error", code: "opencode_failed", message: "OpenCode exploded in a way nobody classified" };
    },
  };
  const handlers = createJobHandlers({ ...fx.jobDeps, brains: { opencode: () => broken }, machines: hub(true) });
  await post(fx, "@dev oi");
  await drainOutbox(fx.db, handlers);
  expect(fx.provider.calls).toHaveLength(0);
  expect((await runsOf(fx))[0]?.status).not.toBe("done");
});

test("the agent is ready while its API model has a key and has no AI when it doesn't: the lab path never hides a missing one", async () => {
  const { fx, machineId } = await world();
  await setLabPath({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.agent.id, {
    on: true,
    acknowledge: true,
  });
  const deps = { db: fx.db, gateway: fx.gateway, machines: hub(false) };
  const [row] = await fx.db.select().from(schema.agents).where(eq(schema.agents.id, fx.agent.id));
  expect(machineId).toBeDefined();
  expect(await agentAiState(deps, row as never)).toEqual({ state: "ready" });
  await fx.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  expect(await agentAiState(deps, row as never)).toMatchObject({ state: "no_ai", reason: "cli_missing" });
  // With OpenCode there, it is ready whatever the API key says.
  expect(await agentAiState({ ...deps, machines: hub(true) }, row as never)).toEqual({ state: "ready" });
});
