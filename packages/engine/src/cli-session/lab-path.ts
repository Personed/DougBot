import type { PubSub } from "@talos/adapters";
import { and, type Database, eq, isNotNull, isNull, schema, sql } from "@talos/db";
import { isLabPathMode, type LabPathMode, labModelOf } from "@talos/providers/plans";
import { type Agent, getAgent, requireAgentManager } from "../agents";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { brainOptions } from "../brain-settings";
import { caches } from "../cache";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { publishAgentsChanged } from "../events";
import { getMachine, inStandby, machineOnline, publishMachineAgentsChanged } from "../machines";
import { getMembership, requirePermission } from "../organizations";
import { isRightHand } from "../right-hand";
import { wakeAgentsBrainWaits } from "../usage-pause";

/**
 * The lab path for cheap models (docs/adr/doug-0109-cheap-models-lab-path.md): an agent whose API model is one measured
 * on it (`labModelOf`, DeepSeek V4.1 Flash) thinks as OpenCode's CLI on its computer, as a CLI session, the way the
 * lab runs it, instead of the API's tool loop. Stored, not guessed at each run: the agent's brain becomes `opencode`
 * with the free model OpenCode serves for it and `cli_session` on, and what it was is kept (`agents.lab_from`) to put it
 * back. Its API model and key stay on its row: they answer its runs when the computer can't think (`labFallsBack`).
 *
 * Switches, all off until someone turns them on, each beating the one before it: the server's `LAB_PATH_DEFAULT`, the
 * workspace's `organization_settings.lab_path`, and the agent's own (`PUT …/agents/{id}/lab-path`; an agent put back
 * on the API on purpose, `lab_optout`, is never moved by the workspace's).
 *
 * What the free models are sent may train them, so turning it on takes a stated acknowledgement (`acknowledge`), and
 * "off" means off: an agent the default moved (`labFrom.via` `workspace` or `apply`) comes back to the API when the mode
 * goes off, by the person's switch or the server's; one a person moved with its own switch stays until they put it
 * back. An agent whose API model stopped being a measured one comes back too: the lab path is that model run there.
 */

export { LAB_FALLBACK_CODES, labFallsBack } from "./lab-fallback";
export type { LabPathMode };

/** What a person is told, and must say they understood, before the free models think for an agent. */
export const LAB_DATA_USE =
  "OpenCode's free models are served without a key, and what an agent sends them may be used to train them: turn this on only for work that may leave your workspace that way, and send acknowledge: true to say so";

let serverDefault: LabPathMode = "off";

/** The server's `LAB_PATH_DEFAULT`, set once at boot: what a workspace that hasn't chosen follows. */
export function setLabPathServerDefault(mode: LabPathMode) {
  serverDefault = mode;
}

export const labPathServerDefault = () => serverDefault;

/** Where this workspace lets its cheap API models run as OpenCode: its own choice, else the server's default. */
export async function labPathModeOf(db: Pick<Database, "select">, orgId: string): Promise<LabPathMode> {
  const [row] = await db
    .select({ mode: schema.organizationSettings.labPath })
    .from(schema.organizationSettings)
    .where(eq(schema.organizationSettings.orgId, orgId));
  return isLabPathMode(row?.mode) ? row.mode : serverDefault;
}

/**
 * Why an agent isn't on the lab path, or can't be put there now: the workspace's mode is `off`; it is the team's right
 * hand (which thinks as ADR 0137 says); it is there already (`on_lab`); it thinks with a computer brain already
 * (`not_api`); its model isn't one measured on the lab path, or is "Automático" (`no_model`); a person put it back on
 * the API on purpose (`opted_out`); it has no computer, or its computer is offline; or its computer can't run OpenCode
 * (the runner is old, its tool is off, the CLI isn't there, or it lists models and not the free one: `model_missing`).
 */
export const LAB_REFUSALS = [
  "off",
  "right_hand",
  "on_lab",
  "not_api",
  "no_model",
  "opted_out",
  "no_computer",
  "computer_offline",
  "opencode_unavailable",
] as const;
export type LabRefusal = (typeof LAB_REFUSALS)[number];

export type LabPlan =
  | { ok: true /** The OpenCode model it will run. */; model: string; label: string }
  | { ok: false; reason: LabRefusal /** The computer's own reason, for `opencode_unavailable`. */; detail?: string };

/**
 * Whether the agent can run on the lab path now, and as which model: an agent on the API with a model measured there
 * (`labModelOf`), a computer that is online (or in standby, which wakes for a run) and runs OpenCode. `mode` off never.
 * `ignoreOptout`: a person's own switch, which lifts what an earlier "back to the API" said.
 */
export async function labPlan(
  db: Pick<Database, "select">,
  agent: Agent,
  mode: LabPathMode,
  options: { ignoreOptout?: boolean } = {},
): Promise<LabPlan> {
  if (mode === "off") return { ok: false, reason: "off" };
  if (isRightHand(agent)) return { ok: false, reason: "right_hand" };
  if (agent.labFrom) return { ok: false, reason: "on_lab" };
  if (agent.brain !== "model") return { ok: false, reason: "not_api" };
  const lab = labModelOf(agent.model);
  if (!lab) return { ok: false, reason: "no_model" };
  if (agent.labOptout && !options.ignoreOptout) return { ok: false, reason: "opted_out" };
  if (!agent.machineId) return { ok: false, reason: "no_computer" };
  const machine = await getMachine(db as Database, agent.orgId, agent.machineId);
  if (!machine) return { ok: false, reason: "no_computer" };
  if (!machineOnline(machine) && !inStandby(machine)) return { ok: false, reason: "computer_offline" };
  const opencode = brainOptions(machine).find((o) => o.kind === "opencode");
  if (!opencode?.available) {
    return { ok: false, reason: "opencode_unavailable", ...(opencode?.reason ? { detail: opencode.reason } : {}) };
  }
  // The computer lists what its OpenCode can run (`opencode models`, in the person's own setup): one that lists models
  // and not this free one can't run it, and an agent moved there would fail every run. A computer that listed none
  // shows the free tier's own list, which has it.
  if (!opencode.models.some((m) => m.value === lab.free)) {
    return { ok: false, reason: "opencode_unavailable", detail: "model_missing" };
  }
  return { ok: true, model: lab.free, label: lab.label };
}

export type LabVia = "agent" | "workspace" | "apply";
type Actor = { type: "person" | "system"; id: string | null };

const forget = (orgId: string, agentId: string) => caches.agents.delete(`${orgId}:${agentId}`);

/**
 * Moves the agent onto the lab path: one conditional update (still on the API, not already moved), so two runs
 * starting together move it once. Null when someone else got there first.
 */
async function convert(
  db: Database,
  agent: Agent,
  plan: Extract<LabPlan, { ok: true }>,
  via: LabVia,
  actor: Actor,
): Promise<Agent | null> {
  const { agents } = schema;
  const row = await db.transaction(async (tx) => {
    const [moved] = await tx
      .update(agents)
      .set({
        brain: "opencode",
        brainModel: plan.model,
        brainAccountId: null,
        brainAccountLentBy: null,
        brainAccountPinned: false,
        cliSession: true,
        labFrom: {
          brain: agent.brain,
          brainModel: agent.brainModel,
          brainAccountId: agent.brainAccountId,
          cliSession: agent.cliSession,
          via,
          at: new Date().toISOString(),
        },
        labOptout: false,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(agents.id, agent.id),
          eq(agents.orgId, agent.orgId),
          eq(agents.brain, "model"),
          isNull(agents.labFrom),
          isNull(agents.archivedAt),
        ),
      )
      .returning();
    if (!moved) return null;
    await recordAudit(tx, {
      orgId: agent.orgId,
      actor,
      action: "agent.lab_path_changed",
      target: { type: "agent", id: agent.id },
      // The agent's own switch is the one that took the acknowledgement of where its words go.
      details: {
        on: true,
        via,
        model: plan.model,
        from: agent.model,
        ...(via === "agent" ? { acknowledged: true } : {}),
      },
    });
    return moved;
  });
  if (row) forget(agent.orgId, agent.id);
  return row ?? null;
}

/**
 * Why an agent came off the lab path with nobody putting it back: the workspace's mode went off (the person's switch or
 * the server's), or its API model isn't one measured there any more. Absent: a person's own switch.
 */
type Release = "mode" | "model";

/**
 * Puts the agent back as it was before the lab path: its brain, model, account and CLI session switch. `optout`: a
 * person's choice, which the workspace's default then leaves alone; a release by the mode or the model is not one, so
 * the default moves the agent again when it applies again.
 */
async function restore(
  db: Database,
  agent: Agent,
  actor: Actor,
  options: { optout: boolean; why?: Release },
): Promise<Agent | null> {
  const from = agent.labFrom;
  if (!from) return null;
  const { agents } = schema;
  const row = await db.transaction(async (tx) => {
    const [back] = await tx
      .update(agents)
      .set({
        brain: from.brain,
        brainModel: from.brainModel,
        brainAccountId: from.brainAccountId,
        brainAccountLentBy: null,
        cliSession: from.cliSession,
        labFrom: null,
        labOptout: options.optout,
        updatedAt: new Date(),
      })
      .where(and(eq(agents.id, agent.id), eq(agents.orgId, agent.orgId), isNotNull(agents.labFrom)))
      .returning();
    if (!back) return null;
    await recordAudit(tx, {
      orgId: agent.orgId,
      actor,
      action: "agent.lab_path_changed",
      target: { type: "agent", id: agent.id },
      details: {
        on: false,
        optout: options.optout,
        from: agent.brainModel,
        ...(options.why ? { why: options.why } : {}),
      },
    });
    return back;
  });
  if (row) forget(agent.orgId, agent.id);
  return row ?? null;
}

const SYSTEM: Actor = { type: "system", id: null };

/** An agent the workspace's default moved, a person's own choice now: the mode going off no longer puts it back. */
async function adopt(db: Database, agent: Agent, actor: Actor): Promise<void> {
  const from = agent.labFrom;
  if (!from || from.via === "agent") return;
  const { agents } = schema;
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(agents)
      .set({ labFrom: { ...from, via: "agent" }, updatedAt: new Date() })
      .where(and(eq(agents.id, agent.id), eq(agents.orgId, agent.orgId), isNotNull(agents.labFrom)))
      .returning({ id: agents.id });
    if (!row) return;
    await recordAudit(tx, {
      orgId: agent.orgId,
      actor,
      action: "agent.lab_path_changed",
      target: { type: "agent", id: agent.id },
      details: { on: true, via: "agent", model: agent.brainModel, adopted: true, acknowledged: true },
    });
  });
  forget(agent.orgId, agent.id);
}

/**
 * Puts back the agents the workspace's default moved (`via` `workspace` or `apply`), now: the mode went off. One a
 * person moved with the agent's own switch stays. Returns the ids put back; their waits are woken so a run held for
 * OpenCode goes on with the API.
 */
export async function releaseDefaultMoves(
  deps: { db: Database; pubsub?: PubSub },
  orgId: string,
  actor: Actor,
): Promise<string[]> {
  const { agents } = schema;
  const moved = await deps.db
    .select()
    .from(agents)
    .where(and(eq(agents.orgId, orgId), isNotNull(agents.labFrom), sql`${agents.labFrom}->>'via' <> 'agent'`));
  const back: string[] = [];
  for (const agent of moved) {
    if (await restore(deps.db, agent, actor, { optout: false, why: "mode" })) back.push(agent.id);
  }
  if (back.length > 0) {
    await wakeAgentsBrainWaits(deps, orgId, back);
    await publishAgentsChanged(deps.pubsub, orgId);
    await publishMachineAgentsChanged(deps.pubsub, orgId);
  }
  return back;
}

/**
 * The agent as its next run sees it (`executeRun`): where the workspace lets cheap API models run as OpenCode, one that
 * can is moved there now, once, and the run thinks that way; one already there stays only while what put it there
 * holds (the mode, for what the default moved; its API model being a measured one). Nothing else changes, and nothing
 * here ever stops a run: any failure leaves the agent as it was. Costs no query for an agent that isn't on the API with
 * a measured model, nor for one a person moved with its own switch.
 */
export async function withLabPath(db: Database, agent: Agent | null, pubsub?: PubSub): Promise<Agent | null> {
  if (!agent) return agent;
  const on = agent.labFrom;
  if (on) {
    const stale = !labModelOf(agent.model);
    if (!stale && on.via === "agent") return agent;
    try {
      if (!stale && (await labPathModeOf(db, agent.orgId)) !== "off") return agent;
      const back = await restore(db, agent, SYSTEM, { optout: false, why: stale ? "model" : "mode" });
      if (!back) return (await getAgent(db, agent.orgId, agent.id)) ?? agent;
      await publishAgentsChanged(pubsub, agent.orgId);
      await publishMachineAgentsChanged(pubsub, agent.orgId);
      return back;
    } catch {
      return agent;
    }
  }
  if (agent.brain !== "model" || agent.labOptout || !agent.machineId) return agent;
  if (!labModelOf(agent.model)) return agent;
  try {
    const plan = await labPlan(db, agent, await labPathModeOf(db, agent.orgId));
    if (!plan.ok) return agent;
    const moved = await convert(db, agent, plan, "workspace", SYSTEM);
    if (moved) {
      await publishAgentsChanged(pubsub, agent.orgId);
      await publishMachineAgentsChanged(pubsub, agent.orgId);
      return moved;
    }
    return (await getAgent(db, agent.orgId, agent.id)) ?? agent;
  } catch {
    return agent;
  }
}

// ── The switches ──

export interface LabPathAgentView {
  /** It runs as OpenCode on its computer now. */
  on: boolean;
  /** A person put it back on the API: the workspace leaves it there. */
  optedOut: boolean;
  /** The OpenCode model it runs now, or would run. */
  model: string | null;
  /** Why it can't be put there now; absent when it is there or can be. */
  reason?: LabRefusal;
  detail?: string;
  /** What its workspace lets cheap API models do. */
  mode: LabPathMode;
}

async function agentView(db: Database, agent: Agent): Promise<LabPathAgentView> {
  const mode = await labPathModeOf(db, agent.orgId);
  const plan = agent.labFrom ? null : await labPlan(db, agent, "free", { ignoreOptout: true });
  return {
    on: Boolean(agent.labFrom),
    optedOut: agent.labOptout,
    model: agent.labFrom ? agent.brainModel : plan?.ok ? plan.model : null,
    ...(plan && !plan.ok ? { reason: plan.reason, ...(plan.detail ? { detail: plan.detail } : {}) } : {}),
    mode,
  };
}

async function managedAgent(db: Database, actorId: string, orgId: string, agentId: string): Promise<Agent> {
  await requireAgentManager(db, actorId, orgId, agentId);
  const agent = await getAgent(db, orgId, agentId);
  if (!agent) throw new NotFoundError("Agent not found");
  return agent;
}

/** The agent's lab-path switch as `GET …/agents/{id}/lab-path` shows it; who manages the agent reads it. */
export async function getLabPath(db: Database, actorId: string, orgId: string, agentId: string) {
  return agentView(db, await managedAgent(db, actorId, orgId, agentId));
}

/**
 * `PUT …/agents/{id}/lab-path` (who manages the agent), audited as `agent.lab_path_changed`. On, with `acknowledge`
 * (`LAB_DATA_USE`): moved now if it can be (a refusal says why, 409 `lab_path.unavailable`), whatever its workspace's
 * mode says; one the workspace's default moved becomes the person's own choice, which the mode going off leaves be.
 * Off: put back as it was and left alone by the workspace's default from then on.
 */
export async function setLabPath(
  deps: { db: Database; pubsub?: PubSub },
  actorId: string,
  orgId: string,
  agentId: string,
  change: { on: boolean; acknowledge?: boolean },
): Promise<LabPathAgentView> {
  const { db } = deps;
  const agent = await managedAgent(db, actorId, orgId, agentId);
  const actor: Actor = { type: "person", id: actorId };
  if (change.on) {
    if (change.acknowledge !== true) throw new ValidationError(LAB_DATA_USE, "lab_path.acknowledge");
    if (!agent.labFrom) {
      const plan = await labPlan(db, agent, "free", { ignoreOptout: true });
      if (!plan.ok) {
        throw new ConflictError(LAB_REFUSAL_WORDS[plan.reason], "lab_path.unavailable", {
          reason: plan.reason,
          ...(plan.detail ? { detail: plan.detail } : {}),
        });
      }
      const moved = await convert(db, agent, plan, "agent", actor);
      if (moved) await wakeAgentsBrainWaits(deps, orgId, [agentId]);
    } else if (agent.labFrom.via !== "agent") {
      await adopt(db, agent, actor);
    }
  } else if (agent.labFrom) {
    const back = await restore(db, agent, actor, { optout: true });
    if (back) await wakeAgentsBrainWaits(deps, orgId, [agentId]);
  } else if (!agent.labOptout) {
    await db
      .update(schema.agents)
      .set({ labOptout: true, updatedAt: new Date() })
      .where(and(eq(schema.agents.id, agentId), eq(schema.agents.orgId, orgId)));
    await recordAudit(db, {
      orgId,
      actor,
      action: "agent.lab_path_changed",
      target: { type: "agent", id: agentId },
      details: { on: false, optout: true },
    });
    forget(orgId, agentId);
  }
  await publishAgentsChanged(deps.pubsub, orgId);
  await publishMachineAgentsChanged(deps.pubsub, orgId);
  return agentView(db, (await getAgent(db, orgId, agentId)) ?? agent);
}

/** The words of a refusal, for the API's error. */
const LAB_REFUSAL_WORDS: Record<LabRefusal, string> = {
  off: "The lab path is off in this workspace",
  right_hand: "The team's right hand thinks with its own AI",
  on_lab: "It is on the lab path already",
  not_api: "Only an agent that thinks with an API model can move to the lab path",
  no_model: "Its model isn't one that runs on the lab path (DeepSeek V4.1 Flash is)",
  opted_out: "It was put back on the API on purpose",
  no_computer: "It needs a computer first",
  computer_offline: "Its computer is offline",
  opencode_unavailable: "OpenCode isn't available on its computer",
};

// ── The workspace's setting ──

export interface LabPathSettingView {
  /** The server's `LAB_PATH_DEFAULT`. */
  server: LabPathMode;
  /** This workspace's choice; null follows the server. */
  workspace: LabPathMode | null;
  /** What applies here now. */
  mode: LabPathMode;
}

async function settingView(db: Database, orgId: string): Promise<LabPathSettingView> {
  const [row] = await db
    .select({ mode: schema.organizationSettings.labPath })
    .from(schema.organizationSettings)
    .where(eq(schema.organizationSettings.orgId, orgId));
  const workspace = isLabPathMode(row?.mode) ? row.mode : null;
  return { server: serverDefault, workspace, mode: workspace ?? serverDefault };
}

/** Read by any member. */
export async function getLabPathSetting(db: Database, actorId: string, orgId: string) {
  const membership = await getMembership(db, actorId, orgId);
  if (!membership) throw new NotFoundError("Organization not found");
  return settingView(db, orgId);
}

/**
 * Set by who manages agents: `free` (with `acknowledge`, `LAB_DATA_USE`) lets its cheap API models run as OpenCode on
 * their computers (each moves at its next run, or now with `applyLabPath`), `off` keeps them on the API, `null` follows
 * the server. When the mode that applies ends up off, the agents the default moved go back to the API now; one a person
 * moved with its own switch stays until they put it back. Audited.
 */
export async function setLabPathSetting(
  deps: { db: Database; pubsub?: PubSub },
  actorId: string,
  orgId: string,
  workspace: LabPathMode | null,
  options: { acknowledge?: boolean } = {},
): Promise<LabPathSettingView> {
  const { db } = deps;
  await requirePermission(db, actorId, orgId, "manage_agents");
  if (workspace !== null && !isLabPathMode(workspace)) {
    throw new ValidationError("Choose off, free or none", "lab_path.invalid");
  }
  if (workspace === "free" && options.acknowledge !== true)
    throw new ValidationError(LAB_DATA_USE, "lab_path.acknowledge");
  await db.transaction(async (tx) => {
    await tx
      .insert(schema.organizationSettings)
      .values({ orgId, labPath: workspace })
      .onConflictDoUpdate({ target: schema.organizationSettings.orgId, set: { labPath: workspace } });
    await recordAudit(tx, {
      orgId,
      ...actingFor(actorId),
      action: "organization.lab_path_changed",
      target: { type: "organization", id: orgId },
      details: { workspace, ...(workspace === "free" ? { acknowledged: true } : {}) },
    });
  });
  const view = await settingView(db, orgId);
  if (view.mode === "off") await releaseDefaultMoves(deps, orgId, { type: "person", id: actorId });
  return view;
}

export interface LabPathApplied {
  /** The agents moved now. */
  moved: { agentId: string; name: string; model: string }[];
  /** The agents with a measured model that stayed on the API, and why. */
  skipped: { agentId: string; name: string; reason: LabRefusal; detail?: string }[];
}

/**
 * `POST …/lab-path/apply` (who manages agents): moves every agent of the workspace that can run on the lab path now,
 * instead of at its next run. Agents whose model isn't one measured there are not listed. Needs the workspace's mode.
 */
export async function applyLabPath(
  deps: { db: Database; pubsub?: PubSub },
  actorId: string,
  orgId: string,
): Promise<LabPathApplied> {
  const { db } = deps;
  await requirePermission(db, actorId, orgId, "manage_agents");
  const mode = await labPathModeOf(db, orgId);
  const out: LabPathApplied = { moved: [], skipped: [] };
  const rows = await db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, orgId), isNull(schema.agents.archivedAt), isNull(schema.agents.deletedAt)));
  for (const agent of rows) {
    if (agent.labFrom || !labModelOf(agent.model) || agent.brain !== "model") continue;
    const plan = await labPlan(db, agent, mode);
    if (!plan.ok) {
      out.skipped.push({
        agentId: agent.id,
        name: agent.name,
        reason: plan.reason,
        ...(plan.detail ? { detail: plan.detail } : {}),
      });
      continue;
    }
    const moved = await convert(db, agent, plan, "apply", { type: "person", id: actorId });
    if (moved) out.moved.push({ agentId: agent.id, name: agent.name, model: plan.model });
  }
  if (out.moved.length > 0) {
    await wakeAgentsBrainWaits(
      deps,
      orgId,
      out.moved.map((m) => m.agentId),
    );
    await publishAgentsChanged(deps.pubsub, orgId);
    await publishMachineAgentsChanged(deps.pubsub, orgId);
  }
  return out;
}
