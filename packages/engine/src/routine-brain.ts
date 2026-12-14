import type { PubSub } from "@talos/adapters";
import { type AccountRunOrigin, and, type Database, type Executor, eq, isNull, schema } from "@talos/db";
import { AUTO_MODEL, isAutoModel, parseCustomModel } from "@talos/providers";
import {
  routineBrainOf as parseRoutineBrain,
  type RoutineBrainSetting as StoredRoutineBrainSetting,
} from "./account-policy";
import { type Agent, getAgent } from "./agents";
import { managesRoutinesOf, ownsOrManagesAgent } from "./audience";
import { recordAudit } from "./audit";
import { actingFor } from "./audit-chain";
import {
  type AgentBrainSummary,
  type AgentBrainView,
  AUTO_BRAINS,
  agentBrainSummaries,
  type BrainEffortSetting,
  brainOf,
  brainOptions,
  defaultBrainModel,
  getAgentBrain,
  isBrainEffortSetting,
  isBrainKind,
  normalizeBrainModel,
} from "./brain-settings";
import { BRAIN_KINDS, BRAIN_NAMES, type BrainKind, isComputerBrain } from "./brains/types";
import { modelInfoFor, usableCredentialRow } from "./credentials";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishListChanged } from "./events";
import type { ModelGateway } from "./gateway";
import { listMachineAccounts } from "./machine-accounts";
import { getMachine, type MachineRow, machineOnline } from "./machines";
import { type Membership, requirePermission } from "./organizations";
import { isRightHand } from "./right-hand";

/**
 * The AI a routine's runs think with when it isn't its agent's own (docs/adr/doug-0085-routine-brain.md). The agent
 * stays who runs the routine (its instructions, permissions, memory, skills, budget and room); only what thinks for
 * this routine's background turns changes. Stored in `routines.brain`, outside `routines.target` (which
 * `syncWidgetRoutine` rewrites whole).
 */
export const ROUTINE_BRAIN_KINDS = BRAIN_KINDS;
export type RoutineBrainKind = BrainKind;

export type RoutineBrainSetting = {
  brain: RoutineBrainKind;
  /** The model brain: the API model (as `agents.model`). A plan: its model (as `agents.brain_model`; null: its default). */
  model: string | null;
  /** A plan's account on the agent's computer; null: the computer's own sign-in. */
  account: string | null;
  /** How hard it thinks (`auto`, `low`, `medium`, `high`, `xhigh`, `max`); null: the default. */
  effort: BrainEffortSetting | null;
  /** Optional API credential (`provider_credentials.id`) when `brain === "model"`. */
  credentialId?: string | null;
};

/** Reads a stored `routines.brain` (or brief `brain`) safely; anything malformed reads as none (the agent's own AI). */
export function routineBrainOf(value: unknown): RoutineBrainSetting | null {
  return parseRoutineBrain(value) as RoutineBrainSetting | null;
}

const _typeCheck: (v: StoredRoutineBrainSetting | null) => RoutineBrainSetting | null = (v) =>
  v as RoutineBrainSetting | null;
void _typeCheck;

export type RoutineThinkerFields = {
  orgId: string;
  brain: string;
  model: string;
  credentialId: string | null;
  brainModel?: string | null;
  brainAccountId?: string | null;
  brainEffort?: string | null;
  machineId?: string | null;
  ownerUserId?: string | null;
  builtin?: string | null;
  planForOthers?: boolean;
};

/** The agent as it thinks on this routine: itself, with the routine's AI in place of its own when one is set. */
export function routineThinker<T extends RoutineThinkerFields>(agent: T, setting: RoutineBrainSetting | null): T {
  if (!setting) return agent;
  if (setting.brain === "model") {
    const model = setting.model ?? agent.model;
    const pinned = setting.credentialId ?? parseCustomModel(model)?.credentialId ?? null;
    return {
      ...agent,
      brain: "model",
      model,
      credentialId: pinned,
      brainEffort: setting.effort,
    };
  }
  return {
    ...agent,
    brain: setting.brain,
    brainModel: setting.model,
    brainAccountId: setting.account,
    brainEffort: setting.effort,
  };
}

/**
 * `routineThinker` with the plan's computer and owner resolved when the routine belongs to the workspace's Right Hand
 * (whose `agents` row has no `machineId` of its own). Zero extra queries for ordinary agents or API models.
 */
export async function routineThinkerResolved<T extends RoutineThinkerFields>(
  db: Executor,
  agent: T,
  setting: RoutineBrainSetting | null,
): Promise<T> {
  if (!setting) return agent;
  const next = routineThinker(agent, setting);
  if (setting.brain === "model" || !isRightHand(next)) return next;
  const [plan] = setting.account
    ? await db
        .select({
          machineId: schema.machineAccounts.machineId,
          ownerId: schema.machineAccounts.createdBy,
          serves: schema.machineAccounts.serves,
        })
        .from(schema.machineAccounts)
        .where(and(eq(schema.machineAccounts.orgId, next.orgId), eq(schema.machineAccounts.id, setting.account)))
    : [];
  return {
    ...next,
    machineId: plan?.machineId ?? null,
    ownerUserId: plan?.ownerId ?? null,
    planForOthers: plan?.serves === "everyone",
  };
}

/**
 * Classifies where a run started (`chat`, `routine`, or `handoff`) so per-account `allowedOrigins` guardrails can
 * filter mechanically without touching LLMs (docs/adr/doug-0171-surgical-plan-control.md).
 */
export async function runOriginOf(
  db: Executor,
  run: { orgId: string; id: string; background?: boolean },
): Promise<AccountRunOrigin> {
  const [consult] = await db
    .select({ id: schema.agentConsultations.id })
    .from(schema.agentConsultations)
    .where(and(eq(schema.agentConsultations.orgId, run.orgId), eq(schema.agentConsultations.targetRunId, run.id)))
    .limit(1);
  if (consult) return "handoff";
  if (run.background !== false) {
    const { runAuthorityById } = await import("./authority");
    const authority = await runAuthorityById(db, run.orgId, run.id).catch(() => null);
    if (authority?.kind === "routine") return "routine";
  }
  return "chat";
}

/**
 * Resolves the effective thinker for a run:
 * - Bot-to-bot consultations (`agent_consultations.target_run_id`) apply `agent.handoffBrain` when configured;
 * - Routine runs apply per-routine `authority.brief.brain`, else legacy `authority.brief.model`, else agent-level
 *   `agent.routineBrain` (docs/adr/doug-0085-routine-brain.md, docs/adr/doug-0171-surgical-plan-control.md).
 */
export async function withRoutineBrain<
  T extends { orgId: string; brain: string; model: string; credentialId: string | null } & {
    routineBrain?: unknown;
    handoffBrain?: unknown;
  },
>(db: Executor, agent: T, run: { orgId: string; id: string; background?: boolean }): Promise<T> {
  const handoff = routineBrainOf(agent.handoffBrain);
  if (handoff) {
    const [consult] = await db
      .select({ id: schema.agentConsultations.id })
      .from(schema.agentConsultations)
      .where(and(eq(schema.agentConsultations.orgId, run.orgId), eq(schema.agentConsultations.targetRunId, run.id)))
      .limit(1);
    if (consult) {
      return routineThinkerResolved(db, agent as T & RoutineThinkerFields, handoff);
    }
  }
  if (run.background === false) return agent;
  const { runAuthorityById } = await import("./authority");
  const authority = await runAuthorityById(db, run.orgId, run.id).catch(() => null);
  if (authority?.kind !== "routine") return agent;
  if (authority.brief?.brain) {
    return routineThinkerResolved(db, agent as T & RoutineThinkerFields, authority.brief.brain);
  }
  if (authority.brief?.model) {
    const pinned = parseCustomModel(authority.brief.model)?.credentialId ?? null;
    return { ...agent, brain: "model", model: authority.brief.model, credentialId: pinned };
  }
  const agentRoutine = routineBrainOf(agent.routineBrain);
  if (agentRoutine) {
    return routineThinkerResolved(db, agent as T & RoutineThinkerFields, agentRoutine);
  }
  return agent;
}

/** What a routine with no AI of its own starts from when one is picked: its agent's current AI. */
function fromAgent(agent: Agent): RoutineBrainSetting {
  const brain = brainOf(agent.brain);
  if (brain === "model") {
    return {
      brain: "model",
      model: agent.model,
      account: null,
      effort: isBrainEffortSetting(agent.brainEffort) ? agent.brainEffort : null,
      ...(agent.credentialId ? { credentialId: agent.credentialId } : {}),
    };
  }
  return {
    brain,
    model: agent.brainModel,
    account: agent.brainAccountId,
    effort: isBrainEffortSetting(agent.brainEffort) ? agent.brainEffort : null,
  };
}

/** The routine's AI as the app's picker reads it: the agent's brain view with the routine's choice in its place. */
export interface RoutineBrainView extends AgentBrainView {
  /** True when the routine runs with an AI of its own; false when it uses its agent's. */
  own: boolean;
  /** The API model the picker marks (the routine's when its AI is `model`, else the agent's). */
  apiModel: string;
  /** True when the caller owns or manages the agent (`ownsOrManagesAgent`) and may switch plans and accounts freely. */
  fullAccess: boolean;
  /** Summary line of what thinks for this routine (`agentThinks`). */
  line: AgentBrainSummary | null;
}

export interface RoutineBrainDeps {
  db: Database;
  pubsub?: PubSub;
  gateway?: Pick<ModelGateway, "hasModelCredential">;
}

type RoutineRow = typeof schema.routines.$inferSelect;

async function managedRoutine(db: Database, userId: string, orgId: string, routineId: string) {
  const membership = await requirePermission(db, userId, orgId, "read");
  const [row] = await db
    .select()
    .from(schema.routines)
    .where(and(eq(schema.routines.orgId, orgId), eq(schema.routines.id, routineId), isNull(schema.routines.deletedAt)));
  if (!row) throw new NotFoundError("Routine not found");
  const agent = await getAgent(db, orgId, row.agentId);
  if (!agent || agent.archivedAt) throw new ConflictError("The routine's agent is archived", "routine.agent_archived");
  const canEditRoutine = row.createdByUserId === userId || managesRoutinesOf(agent, userId, membership);
  if (!canEditRoutine) {
    throw new ForbiddenError(
      "Only who created the routine, the agent's owner or an admin can change it",
      "routine.editor_only",
    );
  }
  const fullAccess = ownsOrManagesAgent(agent, userId, membership);
  return { row, agent, membership, fullAccess };
}

async function resolveAgentMachine(
  db: Database,
  orgId: string,
  agent: Agent,
  accountOverride?: string | null,
): Promise<MachineRow | null> {
  let machineId = agent.machineId;
  if (isRightHand(agent)) {
    const accId = accountOverride !== undefined ? accountOverride : agent.brainAccountId;
    if (accId) {
      const [acc] = await db
        .select({ machineId: schema.machineAccounts.machineId })
        .from(schema.machineAccounts)
        .where(and(eq(schema.machineAccounts.orgId, orgId), eq(schema.machineAccounts.id, accId)));
      machineId = acc?.machineId ?? null;
    } else {
      machineId = null;
    }
  }
  if (!machineId) return null;
  const machine = await getMachine(db, orgId, machineId);
  return machine && !machine.deletedAt ? machine : null;
}

/**
 * Restricted base view for a routine editor who does not own/manage the agent (`!fullAccess`): lists the workspace's
 * live API keys (id + provider only) and, if the agent already uses a computer plan, only that exact plan and account
 * so `model`/`effort` can be tuned without switching to another person's plan or account.
 */
async function restrictedBaseView(db: Database, userId: string, orgId: string, agent: Agent): Promise<AgentBrainView> {
  const agentBrain = brainOf(agent.brain);
  const [machine, keys] = await Promise.all([
    resolveAgentMachine(db, orgId, agent),
    db
      .select({ id: schema.providerCredentials.id, provider: schema.providerCredentials.provider })
      .from(schema.providerCredentials)
      .where(and(eq(schema.providerCredentials.orgId, orgId), isNull(schema.providerCredentials.revokedAt))),
  ]);
  const rawOptions = brainOptions(machine);
  const options = rawOptions.map((opt) =>
    opt.kind === "model" || opt.kind === agentBrain
      ? opt
      : { ...opt, available: false, reason: "no_computer" as const },
  );
  const allAccounts =
    machine && agentBrain !== "model" && agent.brainAccountId
      ? await listMachineAccounts({ db }, orgId, machine.id, userId)
      : [];
  const accounts = allAccounts.filter((a) => a.id === agent.brainAccountId);
  const computer = machine ? { machineId: machine.id, name: machine.name, online: machineOnline(machine) } : null;
  return {
    agentId: agent.id,
    brain: agentBrain,
    model: agentBrain === "model" ? null : agent.brainModel,
    effectiveModel: agentBrain === "model" ? null : (agent.brainModel ?? defaultBrainModel(agentBrain)),
    fallback: false,
    extraUsage: false,
    computer,
    options,
    machines: computer ? [{ ...computer, options }] : [],
    canEdit: true,
    account: agentBrain === "model" ? null : agent.brainAccountId,
    accountPinned: agent.brainAccountPinned,
    fallbackMode: agent.brainAccountPinned ? "pinned" : "inherit",
    fallbacks: [],
    effort: isBrainEffortSetting(agent.brainEffort) ? agent.brainEffort : null,
    speed: "standard",
    autoCompact: agent.autoCompact !== false,
    contextTokens: null,
    accounts,
    canManageAccounts: false,
    accountsSupported: Boolean(machine),
    onlyOwner: true,
    canUsePlans: false,
    canUseOthersPlans: false,
    ownSignIn:
      agentBrain !== "model" &&
      agent.brainAccountId === null &&
      Boolean(machine?.pairedByUserId) &&
      machine?.pairedByUserId === agent.ownerUserId,
    ownUsage: machine?.executors?.ownUsage ?? {},
    autonomy: "always",
    keys,
    ...(isRightHand(agent) ? { scope: "workspace" as const } : {}),
  };
}

async function brainView(
  db: Database,
  userId: string,
  row: Pick<RoutineRow, "orgId" | "brain">,
  agent: Agent,
  fullAccess: boolean,
): Promise<RoutineBrainView> {
  const setting = routineBrainOf(row.brain);
  const base = fullAccess
    ? await getAgentBrain({ db }, userId, row.orgId, agent.id)
    : await restrictedBaseView(db, userId, row.orgId, agent);
  const thinker = await routineThinkerResolved(db, agent, setting);
  const brain = brainOf(thinker.brain);
  const lines = await agentBrainSummaries(db, userId, row.orgId, [thinker]).catch(() => new Map());
  return {
    ...base,
    brain,
    model: brain === "model" ? null : thinker.brainModel,
    effectiveModel: brain === "model" ? null : (thinker.brainModel ?? defaultBrainModel(brain)),
    account: brain === "model" ? null : thinker.brainAccountId,
    effort: isBrainEffortSetting(thinker.brainEffort) ? thinker.brainEffort : null,
    own: setting !== null,
    apiModel: thinker.model,
    fullAccess,
    line: lines.get(agent.id) ?? null,
  };
}

/** `GET …/routines/{routineId}/brain`: what thinks on this routine, with options scoped to the caller's rights. */
export async function getRoutineBrain(
  deps: Pick<RoutineBrainDeps, "db">,
  userId: string,
  orgId: string,
  routineId: string,
): Promise<RoutineBrainView> {
  const { row, agent, fullAccess } = await managedRoutine(deps.db, userId, orgId, routineId);
  return brainView(deps.db, userId, row, agent, fullAccess);
}

export interface RoutineBrainInput {
  /** The picker's choice for a plan or the switch to the model brain (`AgentBrainInput`'s fields that apply here). */
  brain?: { brain?: unknown; model?: unknown; account?: unknown; effort?: unknown } | null;
  /** The API model, when the `model` brain is chosen. */
  model?: unknown;
  /** Optional API credential id (`provider_credentials.id`) when `brain === "model"`. */
  credentialId?: unknown;
}

async function assertOrgApiModelAvailable(
  deps: Pick<RoutineBrainDeps, "db" | "gateway">,
  orgId: string,
  model: string,
  credentialId: string | null,
  requireOrgAvailable: boolean,
): Promise<void> {
  if (model.length === 0 || model.length > 200) {
    throw new ValidationError("Choose a model of the catalog", "brain.invalid_model");
  }
  const info = isAutoModel(model) ? null : await modelInfoFor(deps.db, model, orgId);
  if (!isAutoModel(model) && !info) {
    throw new ValidationError("Choose a model of the catalog", "brain.invalid_model");
  }
  if (credentialId !== null) {
    const cred = await usableCredentialRow(deps.db, orgId, credentialId);
    if (!cred) throw new ValidationError("credentialId does not belong to this organization", "brain.invalid_key");
    const pinned = parseCustomModel(model)?.credentialId;
    if (pinned && pinned !== cred.id) {
      throw new ValidationError("An endpoint's model runs only on its own endpoint", "brain.invalid_key");
    }
    if (info && cred.provider !== "openrouter" && info.provider !== cred.provider) {
      throw new ValidationError(
        `The model ${model} is from ${info.provider}, but this key is from ${cred.provider}`,
        "brain.invalid_key",
      );
    }
  }
  if (!requireOrgAvailable) return;
  if (parseCustomModel(model)) return; // `modelInfoFor` already verified the custom endpoint belongs to `orgId`.
  const keys = await deps.db
    .select({ id: schema.providerCredentials.id, provider: schema.providerCredentials.provider })
    .from(schema.providerCredentials)
    .where(and(eq(schema.providerCredentials.orgId, orgId), isNull(schema.providerCredentials.revokedAt)));
  if (isAutoModel(model)) {
    if (keys.length > 0) return;
    if (deps.gateway) {
      const { modelReady } = await import("./ai-status");
      const ok = await modelReady(
        { db: deps.db, gateway: deps.gateway },
        { orgId, model: AUTO_MODEL, credentialId, brain: "model", brainAccountId: null, machineId: null },
      ).catch(() => false);
      if (ok) return;
    }
    throw new ForbiddenError("No API model is configured in this workspace yet", "brain.model_unavailable");
  }
  const provider = info?.provider;
  const hasOrgKey = keys.some((k) => k.provider === provider || k.provider === "openrouter");
  if (hasOrgKey) return;
  if (deps.gateway && (await deps.gateway.hasModelCredential({ orgId, model, credentialId }).catch(() => false))) {
    return;
  }
  throw new ForbiddenError("That API model has no key in this workspace", "brain.model_unavailable");
}

/**
 * Validates and resolves a `RoutineBrainInput` into a `RoutineBrainSetting` for `agent`, enforcing the two-tier
 * permission rules (`ownsOrManagesAgent` vs `managesRoutinesOf`). Used by `setRoutineBrain`, `createRoutine`,
 * `updateRoutine` and schedule tools.
 */
export async function resolveRoutineBrainInput(
  deps: Pick<RoutineBrainDeps, "db" | "gateway">,
  userId: string,
  orgId: string,
  agent: Agent,
  membership: Membership,
  currentSetting: RoutineBrainSetting | null,
  input: RoutineBrainInput,
): Promise<RoutineBrainSetting> {
  const fullAccess = ownsOrManagesAgent(agent, userId, membership);
  const current = currentSetting ?? fromAgent(agent);
  const asked = input.brain ?? {};
  const kind = asked.brain === undefined ? (input.model !== undefined ? "model" : current.brain) : asked.brain;
  if (!isBrainKind(kind)) {
    throw new ValidationError("Choose a valid AI kind", "brain.invalid");
  }
  if (kind === "model") {
    const rawModel = input.model ?? asked.model ?? (current.brain === "model" ? current.model : agent.model);
    if (typeof rawModel !== "string" || !rawModel) {
      throw new ValidationError("Choose a model of the catalog", "brain.invalid_model");
    }
    const rawCred =
      input.credentialId !== undefined
        ? input.credentialId
        : current.brain === "model" && rawModel === current.model
          ? (current.credentialId ?? null)
          : null;
    if (rawCred !== null && typeof rawCred !== "string") {
      throw new ValidationError("credentialId must be a string or null", "brain.invalid_key");
    }
    await assertOrgApiModelAvailable(deps, orgId, rawModel, rawCred, !fullAccess);
    const effort = asked.effort !== undefined ? asked.effort : current.brain === "model" ? current.effort : null;
    if (effort !== null && !isBrainEffortSetting(effort)) {
      throw new ValidationError("Choose auto, low, medium, high, xhigh or max", "brain.invalid_effort");
    }
    return {
      brain: "model",
      model: rawModel,
      account: null,
      effort: effort as BrainEffortSetting | null,
      ...(rawCred ? { credentialId: rawCred } : {}),
    };
  }

  // Computer / plan brain:
  if (!fullAccess) {
    const agentBrain = brainOf(agent.brain);
    if (kind !== agentBrain) {
      throw new ForbiddenError("Only an admin or the agent's owner can switch plans", "brain.not_allowed");
    }
    const requestedAccount = asked.account === undefined ? agent.brainAccountId : asked.account;
    if ((requestedAccount ?? null) !== (agent.brainAccountId ?? null)) {
      throw new ForbiddenError("Only an admin or the agent's owner can switch plan accounts", "brain.not_allowed");
    }
    const model = asked.model !== undefined ? normalizeBrainModel(kind, asked.model, current.model) : current.model;
    const effort = asked.effort !== undefined ? asked.effort : current.effort;
    if (effort !== null && !isBrainEffortSetting(effort)) {
      throw new ValidationError("Choose auto, low, medium, high, xhigh or max", "brain.invalid_effort");
    }
    return {
      brain: kind,
      model,
      account: agent.brainAccountId,
      effort: effort as BrainEffortSetting | null,
    };
  }

  // Full access (`ownsOrManagesAgent`):
  const base = await getAgentBrain({ db: deps.db }, userId, orgId, agent.id);
  const changed = kind !== current.brain;
  let account = asked.account !== undefined ? asked.account : changed ? null : current.account;

  // On the Right Hand, a plan runs on the account's own computer (never on a computer's bare sign-in).
  if (isRightHand(agent)) {
    if (typeof account !== "string" || !account) {
      throw new ValidationError(
        "The team's right hand thinks with a plan signed in as an account",
        "brain.right_hand_account",
      );
    }
    const machine = await resolveAgentMachine(deps.db, orgId, agent, account);
    const option = brainOptions(machine).find((o) => o.kind === kind);
    if (!machine || !option?.available) {
      throw new ConflictError(
        machine ? `${BRAIN_NAMES[kind]} isn't available on ${machine.name}` : "The plan's computer is gone",
        machine ? "brain.unavailable" : "brain.no_computer",
        { brain: kind },
      );
    }
    const listed = (await listMachineAccounts({ db: deps.db }, orgId, machine.id, userId)).find(
      (a) =>
        a.id === account &&
        a.kind === kind &&
        ((a.ownerId !== null && a.serves === "everyone") || a.ownerId === userId || a.id === agent.brainAccountId),
    );
    if (!listed) {
      throw new ValidationError("Choose one of the workspace's accounts of that kind", "account.invalid");
    }
  } else {
    const option = base.options.find((o) => o.kind === kind);
    if (!option?.available) {
      throw new ConflictError(
        base.computer
          ? `${BRAIN_NAMES[kind]} isn't available on ${base.computer.name}`
          : "The agent needs a connected computer first",
        base.computer ? "brain.unavailable" : "brain.no_computer",
        { brain: kind },
      );
    }
    if (kind === "antigravity" && account === null) {
      const gemini =
        base.accounts.find((a) => a.kind === "antigravity" && a.status === "active") ??
        base.accounts.find((a) => a.kind === "antigravity");
      if (!gemini) {
        throw new ValidationError("Connect a Gemini account for the agent first", "account.invalid");
      }
      account = gemini.id;
    }
    if (account !== null) {
      const listed = base.accounts.find((a) => a.id === account);
      if (typeof account !== "string" || !listed || listed.kind !== kind) {
        throw new ValidationError("Choose one of the agent's accounts of that kind", "account.invalid");
      }
    } else if (!base.ownSignIn) {
      throw new ValidationError("Choose an account for this plan", "account.invalid");
    }
  }

  const carried = isAutoModel(current.model) || (changed && AUTO_BRAINS.has(kind)) ? AUTO_MODEL : null;
  const model =
    asked.model !== undefined
      ? normalizeBrainModel(kind, asked.model, changed ? null : current.model)
      : changed
        ? carried
        : current.model;
  const effort = asked.effort !== undefined ? asked.effort : changed ? null : current.effort;
  if (effort !== null && !isBrainEffortSetting(effort)) {
    throw new ValidationError("Choose auto, low, medium, high, xhigh or max", "brain.invalid_effort");
  }
  return {
    brain: kind,
    model,
    account: account as string | null,
    effort: effort as BrainEffortSetting | null,
  };
}

/**
 * Revalidates a stored `routines.brain` when a routine's `agentId` changes (or when a routine is duplicated by someone
 * else). Computer/plan brains belong to the previous agent's computer and accounts, so they reset to `null` unless they
 * match the new agent's own brain and account. An API model override stays if valid in the workspace (and allowed for
 * the actor), else resets to `null`.
 */
export async function revalidateRoutineBrainForAgent(
  deps: Pick<RoutineBrainDeps, "db" | "gateway">,
  actorId: string,
  orgId: string,
  newAgent: Agent,
  membership: Membership,
  storedBrain: unknown,
): Promise<RoutineBrainSetting | null> {
  const setting = routineBrainOf(storedBrain);
  if (!setting) return null;
  const fullAccess = ownsOrManagesAgent(newAgent, actorId, membership);
  if (isComputerBrain(setting.brain)) {
    // Computer plans and accounts were chosen from the previous agent's machine/owner; clear unless identical to the
    // target agent's already-configured brain + account.
    if (setting.brain === brainOf(newAgent.brain) && (setting.account ?? null) === (newAgent.brainAccountId ?? null)) {
      return setting;
    }
    return null;
  }
  const model = setting.model ?? newAgent.model;
  try {
    await assertOrgApiModelAvailable(deps, orgId, model, setting.credentialId ?? null, !fullAccess);
    return { ...setting, model };
  } catch {
    return null;
  }
}

/**
 * `PUT …/routines/{routineId}/brain`: sets the AI this routine's runs think with, leaving the agent's own AI untouched.
 * Audited as `routine.brain_changed`.
 */
export async function setRoutineBrain(
  deps: RoutineBrainDeps,
  userId: string,
  orgId: string,
  routineId: string,
  input: RoutineBrainInput,
): Promise<RoutineBrainView> {
  const { row, agent, membership, fullAccess } = await managedRoutine(deps.db, userId, orgId, routineId);
  const from = routineBrainOf(row.brain);
  const next = await resolveRoutineBrainInput(deps, userId, orgId, agent, membership, from, input);
  const [saved] = await deps.db
    .update(schema.routines)
    .set({ brain: next, updatedAt: new Date() })
    .where(eq(schema.routines.id, row.id))
    .returning();
  await recordAudit(deps.db, {
    orgId,
    ...actingFor(userId),
    action: "routine.brain_changed",
    target: { type: "routine", id: row.id },
    details: { agentId: agent.id, from, to: next },
  });
  await publishListChanged(deps.pubsub, orgId, "routines");
  return brainView(deps.db, userId, saved ?? { ...row, brain: next }, agent, fullAccess);
}

/** `DELETE …/routines/{routineId}/brain`: the routine thinks with its agent's own AI again. Audited. */
export async function clearRoutineBrain(
  deps: Pick<RoutineBrainDeps, "db" | "pubsub">,
  userId: string,
  orgId: string,
  routineId: string,
): Promise<RoutineBrainView> {
  const { row, agent, fullAccess } = await managedRoutine(deps.db, userId, orgId, routineId);
  if (row.brain !== null) {
    const from = routineBrainOf(row.brain);
    await deps.db
      .update(schema.routines)
      .set({ brain: null, updatedAt: new Date() })
      .where(eq(schema.routines.id, row.id));
    await recordAudit(deps.db, {
      orgId,
      ...actingFor(userId),
      action: "routine.brain_changed",
      target: { type: "routine", id: row.id },
      details: { agentId: agent.id, from, to: null },
    });
    await publishListChanged(deps.pubsub, orgId, "routines");
  }
  return brainView(deps.db, userId, { ...row, brain: null }, agent, fullAccess);
}
