import { type BrainEffort, type BrainSpeed, isBrainSpeed, type PlanUsage, type PubSub } from "@talos/adapters";
import {
  type AccountRunOrigin,
  type AgentBrainChain,
  and,
  asc,
  type Database,
  eq,
  isNull,
  schema,
  sql,
} from "@talos/db";
import {
  type ContextLimit,
  isAutoModel,
  isContextLimit,
  isCustomModel,
  modelProvider,
  PROVIDERS,
} from "@talos/providers";
import { autoPlanModel, claudeCodeModel, modelLimitOf, ownLimitsModel, planOf } from "@talos/providers/plans";
import {
  accountRoleOf,
  policyViolation,
  type RoutineBrainSetting,
  readAccountPolicy,
  readAgentBrainChain,
  routineBrainOf,
  usedPercentOf,
} from "./account-policy";
import { updateAgent } from "./agents";
import { answersOthers, audienceOf, listsAgentTo, managesAgent } from "./audience";
import {
  type AiComputer,
  type BrainComputer,
  type BrainEffortSetting,
  type BrainMachineOptions,
  type BrainOption,
  brainOf,
  brainOptions,
  candidateMachines,
  defaultBrainModel,
  isBrainEffortSetting,
  listAiAccounts,
  setAgentBrain,
} from "./brain-settings";
import { effectiveFallbackMode, loadAgentFallbacks, resolveApiSlotTarget } from "./brains/fallback-chain";
import {
  accountFailureKey,
  apiFailureKey,
  brainEffortFor,
  brainModelFor,
  handsOver,
  limitKey,
  locksForRightHand,
  ownSignInProven,
  pickOwnSignInStandIn,
  planIsOwners,
  planLimitOf,
  primaryQueueAccount,
  providerFailureHeld,
  STAND_IN_MODELS,
  standInEffortOf,
} from "./brains/select";
import { BRAIN_NAMES, type BrainKind, type ComputerBrainKind } from "./brains/types";
import { loadEndpointModels } from "./endpoints";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishAgentsChanged } from "./events";
import type { ModelGateway } from "./gateway";
import {
  aiSourceBlockedReason,
  DEFAULT_GUARDRAILS,
  getGuardrailsConfig,
  guardrailPauseOf,
  isFreeApiModel,
  isFreeComputerBrain,
} from "./guardrails";
import { HOUSE_AI_CREDENTIAL, HOUSE_AI_LABEL, HOUSE_AI_MODEL, onHouseAi } from "./house-ai";
import type { MachineAccountView } from "./machine-accounts";
import type { MachineStatus } from "./machine-hub";
import { machineOnline, publishMachineAgentsChanged } from "./machines";
import { lackedModelsOf, modelSpent } from "./model-quota";
import { can, requirePermission } from "./organizations";
import { isRightHand, servingPlans, thinkingAgent } from "./right-hand";
import { routineThinkerResolved } from "./routine-brain";

export interface AiCockpitAgent {
  agentId: string;
  name: string;
  handle: string;
  role: string;
  rightHand: boolean;
  canEdit: boolean;
  canUsePlans: boolean;
  ownSignIn: boolean;
  onlyOwner: boolean;
  brain: BrainKind;
  model: string | null;
  effectiveModel: string | null;
  apiModel: string;
  credentialId: string | null;
  computer: BrainComputer | null;
  options: BrainOption[];
  account: string | null;
  accountPinned: boolean;
  effort: BrainEffortSetting | null;
  speed: BrainSpeed;
  contextTokens: ContextLimit | null;
  routineBrain: RoutineBrainSetting | null;
  handoffBrain: RoutineBrainSetting | null;
  brainChain: AgentBrainChain | null;
  routineCount: number;
  routineOverrideCount: number;
}

export interface AiCockpitView {
  accounts: (MachineAccountView & { machineId: string; computer: string })[];
  computers: AiComputer[];
  keys: { id: string; provider: string; label: string }[];
  lackedModels: string[];
  agents: AiCockpitAgent[];
  machines: BrainMachineOptions[];
}

export interface AiCockpitBatchInput {
  agentIds: unknown;
  patch: {
    chat?: {
      brain?: unknown;
      model?: unknown;
      apiModel?: unknown;
      credentialId?: unknown;
      account?: unknown;
      moveAccount?: unknown;
      effort?: unknown;
      speed?: unknown;
      onlyOwner?: unknown;
    };
    routineBrain?: unknown;
    handoffBrain?: unknown;
    brainChain?: unknown;
    contextTokens?: unknown;
    onlyOwner?: unknown;
  };
}

/**
 * `GET …/ai-cockpit` (`docs/adr/doug-0171-surgical-plan-control.md`): loads the viewer's accounts, slot roles,
 * guardrails, computers, keys, and the full Agent × Context matrix in one round-trip with no N+1 queries.
 */
export async function getAiCockpit(deps: { db: Database }, userId: string, orgId: string): Promise<AiCockpitView> {
  const membership = await requirePermission(deps.db, userId, orgId, "read");
  const isAdmin = can(membership, "manage_agents") || can(membership, "configure");
  const [aiAccounts, agentRows, machineRows, keyRows, routineStats, machines] = await Promise.all([
    listAiAccounts(deps, userId, orgId),
    deps.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, orgId), isNull(schema.agents.archivedAt)))
      .orderBy(asc(schema.agents.createdAt), asc(schema.agents.name)),
    deps.db
      .select()
      .from(schema.machines)
      .where(and(eq(schema.machines.orgId, orgId), isNull(schema.machines.deletedAt))),
    deps.db
      .select({
        id: schema.providerCredentials.id,
        provider: schema.providerCredentials.provider,
        label: schema.providerCredentials.label,
      })
      .from(schema.providerCredentials)
      .where(and(eq(schema.providerCredentials.orgId, orgId), isNull(schema.providerCredentials.revokedAt)))
      .orderBy(asc(schema.providerCredentials.createdAt)),
    deps.db
      .select({
        agentId: schema.routines.agentId,
        total: sql<number>`count(*)::int`,
        overrides: sql<number>`count(${schema.routines.brain})::int`,
      })
      .from(schema.routines)
      .where(and(eq(schema.routines.orgId, orgId), isNull(schema.routines.deletedAt)))
      .groupBy(schema.routines.agentId),
    candidateMachines(deps.db, userId, orgId, isAdmin, null),
  ]);

  const machineById = new Map(machineRows.map((m) => [m.id, m]));
  const accountMachineById = new Map(aiAccounts.accounts.map((a) => [a.id, a.machineId]));
  const statsByAgent = new Map(routineStats.map((r) => [r.agentId, r]));
  const visible = agentRows.filter((a) => listsAgentTo(a, userId, membership));
  const ordered = [...visible.filter(isRightHand), ...visible.filter((a) => !isRightHand(a))];

  const rightHandRow = ordered.find(isRightHand);
  if (rightHandRow?.brainAccountId && !accountMachineById.has(rightHandRow.brainAccountId)) {
    const [acc] = await deps.db
      .select({ id: schema.machineAccounts.id, machineId: schema.machineAccounts.machineId })
      .from(schema.machineAccounts)
      .where(and(eq(schema.machineAccounts.orgId, orgId), eq(schema.machineAccounts.id, rightHandRow.brainAccountId)));
    if (acc) accountMachineById.set(acc.id, acc.machineId);
  }

  const agents: AiCockpitAgent[] = ordered.map((a) => {
    const rightHand = isRightHand(a);
    const manages = managesAgent(a, userId, membership);
    const canEdit = rightHand ? manages : manages || a.ownerUserId === userId;
    const machineId =
      a.machineId ?? (rightHand && a.brainAccountId ? (accountMachineById.get(a.brainAccountId) ?? null) : null);
    const machine = machineId ? (machineById.get(machineId) ?? null) : null;
    const brain = brainOf(a.brain);
    const stats = statsByAgent.get(a.id);
    return {
      agentId: a.id,
      name: a.name,
      handle: a.handle,
      role: a.role,
      rightHand,
      canEdit,
      // Any manager of the workspace's right hand can assign their own plans to it (`scope: "workspace"`).
      canUsePlans: rightHand ? canEdit : a.ownerUserId === userId,
      ownSignIn: Boolean(machine?.pairedByUserId) && machine?.pairedByUserId === a.ownerUserId,
      onlyOwner: rightHand ? !a.planForOthers : !answersOthers(audienceOf(a), a.ownerUserId),
      brain,
      model: brain === "model" ? null : a.brainModel,
      effectiveModel: brain === "model" ? null : (a.brainModel ?? defaultBrainModel(brain)),
      apiModel: a.model,
      credentialId: a.credentialId,
      computer: machine ? { machineId: machine.id, name: machine.name, online: machineOnline(machine) } : null,
      options: brainOptions(machine),
      account: a.brainAccountId,
      accountPinned: a.brainAccountPinned,
      effort: isBrainEffortSetting(a.brainEffort) ? a.brainEffort : null,
      speed: isBrainSpeed(a.brainSpeed) ? a.brainSpeed : "standard",
      contextTokens: isContextLimit(a.contextTokens) ? a.contextTokens : null,
      routineBrain: routineBrainOf(a.routineBrain),
      handoffBrain: routineBrainOf(a.handoffBrain),
      brainChain: readAgentBrainChain(a.brainChain),
      routineCount: stats?.total ?? 0,
      routineOverrideCount: stats?.overrides ?? 0,
    };
  });

  return {
    accounts: aiAccounts.accounts,
    computers: aiAccounts.computers,
    keys: keyRows.map((k) => ({ id: k.id, provider: k.provider, label: isAdmin ? k.label : k.provider })),
    lackedModels: lackedModelsOf(orgId, keyRows),
    agents,
    machines,
  };
}

/**
 * `POST …/ai-cockpit/batch` (`docs/adr/doug-0171-surgical-plan-control.md`): applies chat, context AI, reserve chain,
 * and context-limit updates across a selected set of agents cleanly, skipping non-editable/unsuitable agents with reasons.
 */
export async function batchSetAiCockpit(
  deps: { db: Database; pubsub?: PubSub },
  userId: string,
  orgId: string,
  input: AiCockpitBatchInput,
): Promise<{ updatedIds: string[]; skipped: { agentId: string; reason: string }[] }> {
  if (!Array.isArray(input.agentIds) || input.agentIds.length === 0 || input.agentIds.length > 100) {
    throw new ValidationError("Select between 1 and 100 agents", "agent.invalid");
  }
  const agentIds = [...new Set(input.agentIds.filter((id): id is string => typeof id === "string" && id.length > 0))];
  if (agentIds.length === 0) throw new ValidationError("Select between 1 and 100 agents", "agent.invalid");
  await requirePermission(deps.db, userId, orgId, "read");

  const updatedIds: string[] = [];
  const skipped: { agentId: string; reason: string }[] = [];
  let publishAgents = false;
  let publishMachines = false;
  const { patch } = input;
  const chat = patch.chat;

  for (const agentId of agentIds) {
    try {
      let changedThis = false;
      const onlyOwner = chat?.onlyOwner !== undefined ? chat.onlyOwner : patch.onlyOwner;
      if (chat && (chat.apiModel !== undefined || chat.credentialId !== undefined)) {
        const res = await updateAgent(
          deps.db,
          userId,
          orgId,
          agentId,
          {
            ...(chat.apiModel !== undefined ? { model: chat.apiModel as string } : {}),
            ...(chat.credentialId !== undefined ? { credentialId: (chat.credentialId as string | null) ?? null } : {}),
          },
          {
            remember: false,
            onResult: (r) => {
              if (r.changed) changedThis = true;
            },
          },
        );
        void res;
      }
      const hasBrainPatch =
        chat?.brain !== undefined ||
        chat?.model !== undefined ||
        chat?.account !== undefined ||
        chat?.effort !== undefined ||
        chat?.speed !== undefined ||
        onlyOwner !== undefined ||
        patch.routineBrain !== undefined ||
        patch.handoffBrain !== undefined ||
        patch.brainChain !== undefined ||
        patch.contextTokens !== undefined;
      if (hasBrainPatch) {
        await setAgentBrain(
          { db: deps.db },
          userId,
          orgId,
          agentId,
          {
            scope: "workspace",
            ...(chat?.brain !== undefined ? { brain: chat.brain } : {}),
            ...(chat?.model !== undefined ? { model: chat.model } : {}),
            ...(chat?.account !== undefined ? { account: chat.account } : {}),
            ...(chat?.moveAccount !== undefined ? { moveAccount: chat.moveAccount } : {}),
            ...(chat?.effort !== undefined ? { effort: chat.effort as BrainEffort | "auto" | null } : {}),
            ...(chat?.speed !== undefined ? { speed: chat.speed } : {}),
            ...(onlyOwner !== undefined ? { onlyOwner } : {}),
            ...(patch.routineBrain !== undefined ? { routineBrain: patch.routineBrain } : {}),
            ...(patch.handoffBrain !== undefined ? { handoffBrain: patch.handoffBrain } : {}),
            ...(patch.brainChain !== undefined ? { brainChain: patch.brainChain } : {}),
            ...(patch.contextTokens !== undefined ? { contextTokens: patch.contextTokens } : {}),
          },
          {
            remember: false,
            onResult: (r) => {
              if (r.changed) changedThis = true;
              if (r.machineRelevant) publishMachines = true;
            },
          },
        );
      }
      if (changedThis) publishAgents = true;
      updatedIds.push(agentId);
    } catch (err) {
      if (
        err instanceof ForbiddenError ||
        err instanceof ConflictError ||
        err instanceof NotFoundError ||
        err instanceof ValidationError
      ) {
        skipped.push({ agentId, reason: err.code ?? err.message });
      } else {
        throw err;
      }
    }
  }

  if (publishMachines) await publishMachineAgentsChanged(deps.pubsub, orgId);
  if (publishAgents) await publishAgentsChanged(deps.pubsub, orgId);
  return { updatedIds, skipped };
}

// ── Stand-in Queue Simulator (dry-run, 0 tokens) ─────────────────────────────

export type SimulationContext = AccountRunOrigin;
export type SimulationOutcome = "ready" | "stand_in" | "waiting" | "blocked";
export type SimulationSource = "subscription" | "free_model" | "paid_api" | "house_ai" | "none";
export type SimulationStepStatus =
  | "selected"
  | "skipped_ceiling"
  | "skipped_limited"
  | "skipped_paused"
  | "skipped_offline"
  | "skipped_blocked_paid_api"
  | "skipped_policy"
  | "available_backup";

export interface SimulationChainStep {
  slotIndex: number;
  kind: "account" | "own_signin" | "api" | "house_ai";
  accountId: string | null;
  accountLabel: string;
  accountKind: BrainKind | "house_ai";
  machineName: string | null;
  provider: string | null;
  model: string | null;
  effort: string | null;
  usedPercent: number | null;
  ceilingPercent: number | null;
  status: SimulationStepStatus;
  reason?: string;
}

export interface SimulateAgentBrainResult {
  agentId: string;
  agentName: string;
  context: SimulationContext;
  outcome: SimulationOutcome;
  source: SimulationSource;
  accountId: string | null;
  accountLabel: string | null;
  accountKind: BrainKind | "house_ai" | null;
  machineName: string | null;
  provider: string | null;
  model: string | null;
  effort: string | null;
  chainSteps: SimulationChainStep[];
  reason: string;
}

export interface SimulateAgentBrainDeps {
  db: Database;
  machines?: { status(machineId: string): Promise<MachineStatus | null> } | null;
  gateway?: Pick<ModelGateway, "hasModelCredential"> | null;
  now?: Date;
}

export interface SimulateAgentBrainInput {
  orgId: string;
  userId: string;
  agentId: string;
  context?: SimulationContext;
}

const VALID_SIM_CONTEXTS = new Set<SimulationContext>(["chat", "routine", "handoff"]);

function providerLabelFor(kind: BrainKind | "house_ai", provider: string | null | undefined): string {
  if (kind === "house_ai") return "deepseek";
  if (provider) return provider;
  if (kind === "claude_code") return "anthropic";
  if (kind === "codex") return "openai";
  if (kind === "antigravity") return "gemini";
  if (kind === "grok") return "xai";
  return kind;
}

/**
 * Pure/DB-read-only dry-run stand-in queue simulator (0 tokens, 0 model/runner calls, 0 DB writes).
 * Evaluates Doug's personal vs workspace brain, `routineBrain`/`handoffBrain`, computer online status,
 * `brainChain` / custom fallback slots, account ceilings/limits/paused state, and `aiSources` guardrails.
 */
export async function simulateAgentBrain(
  deps: SimulateAgentBrainDeps,
  input: SimulateAgentBrainInput,
): Promise<SimulateAgentBrainResult> {
  const context: SimulationContext = input.context ?? "chat";
  if (!VALID_SIM_CONTEXTS.has(context)) {
    throw new ValidationError("Context must be chat, routine, or handoff", "simulation.invalid_context");
  }
  const { db } = deps;
  const now = deps.now ?? new Date();
  const nowMs = now.getTime();
  const membership = await requirePermission(db, input.userId, input.orgId, "read");

  const [agentRow] = await db
    .select()
    .from(schema.agents)
    .where(
      and(
        eq(schema.agents.orgId, input.orgId),
        eq(schema.agents.id, input.agentId),
        isNull(schema.agents.archivedAt),
        isNull(schema.agents.deletedAt),
      ),
    );
  if (!agentRow || !listsAgentTo(agentRow, input.userId, membership)) {
    throw new NotFoundError("Agent not found");
  }

  const guardrails = await getGuardrailsConfig(db, input.orgId).catch(() => DEFAULT_GUARDRAILS);
  const aiSources = guardrails.aiSources;

  // Check kill switch pause first: a paused workspace/agent/autonomy stops work before brain resolution.
  const pause = guardrailPauseOf(guardrails, { agentId: agentRow.id, personWaiting: context === "chat" });
  if (pause) {
    return {
      agentId: agentRow.id,
      agentName: agentRow.name,
      context,
      outcome: "blocked",
      source: "none",
      accountId: null,
      accountLabel: null,
      accountKind: null,
      machineName: null,
      provider: null,
      model: null,
      effort: null,
      chainSteps: [],
      reason: pause.scope === "autonomy" ? "guardrail_autonomy_paused" : "guardrail_paused",
    };
  }

  // Resolve Doug's personal brain vs workspace brain and context override (`routineBrain` / `handoffBrain`).
  const person = isRightHand(agentRow) ? (context === "chat" ? input.userId : null) : null;
  const thinker = await thinkingAgent(db, agentRow, person);
  const contextSetting =
    context === "routine"
      ? routineBrainOf(thinker.routineBrain)
      : context === "handoff"
        ? routineBrainOf(thinker.handoffBrain)
        : null;
  const effectiveAgent = contextSetting ? await routineThinkerResolved(db, thinker, contextSetting) : thinker;
  const contextOverridden = effectiveAgent !== thinker;

  const chain = readAgentBrainChain(effectiveAgent.brainChain);
  const fallbackMode = effectiveFallbackMode(effectiveAgent);
  const pinned = Boolean(effectiveAgent.brainAccountPinned || chain?.mode === "pinned" || fallbackMode === "pinned");
  const primaryKind = brainOf(effectiveAgent.brain);

  // Pre-load machines, credentials, org settings, and accounts for zero-N+1 read-only evaluation.
  const [machineRows, keyRows, [orgSettingsRow], allAccountRows] = await Promise.all([
    db
      .select()
      .from(schema.machines)
      .where(and(eq(schema.machines.orgId, input.orgId), isNull(schema.machines.deletedAt))),
    db
      .select({
        id: schema.providerCredentials.id,
        provider: schema.providerCredentials.provider,
        label: schema.providerCredentials.label,
        refusedAt: schema.providerCredentials.refusedAt,
      })
      .from(schema.providerCredentials)
      .where(and(eq(schema.providerCredentials.orgId, input.orgId), isNull(schema.providerCredentials.revokedAt))),
    db
      .select({ houseAi: schema.organizationSettings.houseAi })
      .from(schema.organizationSettings)
      .where(eq(schema.organizationSettings.orgId, input.orgId)),
    db
      .select()
      .from(schema.machineAccounts)
      .where(eq(schema.machineAccounts.orgId, input.orgId))
      .orderBy(
        sql`${schema.machineAccounts.useOrder} asc nulls last`,
        schema.machineAccounts.createdAt,
        schema.machineAccounts.id,
      ),
  ]);

  const machineById = new Map(machineRows.map((m) => [m.id, m]));
  const accountById = new Map(allAccountRows.map((a) => [a.id, a]));
  const usableKeys = keyRows.filter((k) => !k.refusedAt);
  const statusCache = new Map<string, MachineStatus | null>();

  const getMachineStatus = async (machineId: string): Promise<MachineStatus | null> => {
    if (statusCache.has(machineId)) return statusCache.get(machineId) ?? null;
    const live = deps.machines ? await deps.machines.status(machineId).catch(() => null) : null;
    statusCache.set(machineId, live);
    return live;
  };

  const machineHealth = async (machineId: string | null) => {
    if (!machineId) return { name: null, online: false, paused: false, systemMode: false, row: null, status: null };
    const row = machineById.get(machineId) ?? null;
    const status = await getMachineStatus(machineId);
    const name = status?.name ?? row?.name ?? null;
    const online = status ? status.online : row ? machineOnline(row, now) : false;
    const paused = Boolean(status?.paused);
    const systemMode = (status?.mode ?? status?.executors?.mode ?? row?.executors?.mode) === "system";
    return { name, online, paused, systemMode, row, status };
  };

  const hasApiCredential = async (model: string, credentialId: string | null): Promise<boolean> => {
    if (isCustomModel(model)) await loadEndpointModels(db, input.orgId).catch(() => {});
    if (deps.gateway) {
      if (isAutoModel(model)) {
        if (credentialId) {
          const cred = usableKeys.find((k) => k.id === credentialId);
          return Boolean(cred);
        }
        return usableKeys.length > 0;
      }
      return deps.gateway.hasModelCredential({ orgId: input.orgId, model, credentialId }).catch(() => false);
    }
    if (credentialId) {
      const cred = usableKeys.find((k) => k.id === credentialId);
      if (!cred) return false;
      const prov = isAutoModel(model) ? cred.provider : modelProvider(model);
      return !prov || cred.provider === prov || cred.provider === "openrouter";
    }
    if (isAutoModel(model)) return usableKeys.length > 0;
    const prov = modelProvider(model);
    return usableKeys.some((k) => k.provider === prov || (prov && k.provider === "openrouter"));
  };

  const apiKeyLabel = (model: string, credentialId: string | null): string => {
    if (credentialId) {
      const cred = usableKeys.find((k) => k.id === credentialId);
      if (cred) return cred.label;
    }
    const prov = isAutoModel(model) ? usableKeys[0]?.provider : modelProvider(model);
    const matched = prov ? usableKeys.find((k) => k.provider === prov) : usableKeys[0];
    if (matched) return matched.label;
    if (prov && Object.hasOwn(PROVIDERS, prov)) return PROVIDERS[prov as keyof typeof PROVIDERS].label;
    return "API";
  };

  interface EvalCandidate {
    kind: "account" | "own_signin" | "api" | "house_ai";
    accountId: string | null;
    accountLabel: string;
    accountKind: BrainKind | "house_ai";
    machineName: string | null;
    provider: string | null;
    model: string | null;
    effort: string | null;
    usedPercent: number | null;
    ceilingPercent: number | null;
    source: Exclude<SimulationSource, "none">;
    hardSkip?: { status: Exclude<SimulationStepStatus, "selected" | "available_backup">; reason: string };
    nearLimit?: boolean;
  }

  const candidates: EvalCandidate[] = [];
  const seenKeys = new Set<string>();

  const evaluateApiCandidate = async (opts: {
    model: string;
    credentialId: string | null;
    effort?: string | null;
    label?: string;
    house?: boolean;
  }): Promise<EvalCandidate> => {
    if (opts.house || onHouseAi({ credentialId: opts.credentialId })) {
      const houseReady = deps.gateway
        ? await deps.gateway
            .hasModelCredential({ orgId: input.orgId, model: HOUSE_AI_MODEL, credentialId: HOUSE_AI_CREDENTIAL })
            .catch(() => false)
        : Boolean(orgSettingsRow?.houseAi);
      const hardSkip: EvalCandidate["hardSkip"] = aiSources.blockPaidApis
        ? { status: "skipped_blocked_paid_api", reason: "paid_api_blocked" }
        : !houseReady
          ? { status: "skipped_offline", reason: "house_ai_unavailable" }
          : undefined;
      return {
        kind: "house_ai",
        accountId: null,
        accountLabel: opts.label ?? HOUSE_AI_LABEL,
        accountKind: "house_ai",
        machineName: null,
        provider: "deepseek",
        model: HOUSE_AI_MODEL,
        effort: null,
        usedPercent: null,
        ceilingPercent: null,
        source: "house_ai",
        ...(hardSkip ? { hardSkip } : {}),
      };
    }

    if (isCustomModel(opts.model)) await loadEndpointModels(db, input.orgId).catch(() => {});
    const free = isFreeApiModel(input.orgId, opts.model);
    const source: Exclude<SimulationSource, "none"> = free ? "free_model" : "paid_api";
    const blocked = aiSourceBlockedReason(aiSources, source);
    const failKey = apiFailureKey(input.orgId, opts.credentialId, opts.model);
    const held =
      !isAutoModel(opts.model) && (providerFailureHeld(failKey, nowMs) !== null || modelSpent(failKey, nowMs));
    const credOk = blocked ? false : await hasApiCredential(opts.model, opts.credentialId);
    const prov = isAutoModel(opts.model) ? (usableKeys[0]?.provider ?? null) : (modelProvider(opts.model) ?? null);
    let hardSkip: EvalCandidate["hardSkip"];
    if (blocked === "paid_api_blocked") hardSkip = { status: "skipped_blocked_paid_api", reason: "paid_api_blocked" };
    else if (blocked) hardSkip = { status: "skipped_policy", reason: blocked };
    else if (held) hardSkip = { status: "skipped_limited", reason: "provider_cooldown" };
    else if (!credOk) hardSkip = { status: "skipped_offline", reason: "no_api_key" };

    return {
      kind: "api",
      accountId: null,
      accountLabel: opts.label ?? apiKeyLabel(opts.model, opts.credentialId),
      accountKind: "model",
      machineName: null,
      provider: prov,
      model: opts.model,
      effort: opts.effort ?? null,
      usedPercent: null,
      ceilingPercent: null,
      source,
      ...(hardSkip ? { hardSkip } : {}),
    };
  };

  const evaluateAccountCandidate = async (opts: {
    accountRow: typeof schema.machineAccounts.$inferSelect;
    model?: string | null;
    effort?: string | null;
    isStandIn?: boolean;
  }): Promise<EvalCandidate> => {
    const acc = opts.accountRow;
    const accKind = brainOf(acc.kind);
    const mh = await machineHealth(acc.machineId);
    const usage = (acc.usage as PlanUsage | null | undefined) ?? null;
    const policy = readAccountPolicy(acc.policy);
    const rawModel =
      opts.model ??
      (opts.isStandIn
        ? (acc.standInModel ??
          (accKind === primaryKind ? brainModelFor(accKind, effectiveAgent, null) : STAND_IN_MODELS[accKind]))
        : brainModelFor(accKind, effectiveAgent, null)) ??
      defaultBrainModel(accKind);
    const runs =
      accKind === "claude_code" && rawModel && !isAutoModel(rawModel)
        ? claudeCodeModel(planOf(acc.provider), rawModel)
        : rawModel;
    const checkedModel = isAutoModel(runs) ? autoPlanModel(acc.provider, runs, usage) : runs;
    const used = usedPercentOf(usage, nowMs, accKind, checkedModel);
    const ceiling = policy?.maxWindowPercent ?? null;
    const free = isFreeComputerBrain(accKind, {
      account: { provider: acc.provider },
      model: checkedModel,
    });
    const source: Exclude<SimulationSource, "none"> = free ? "free_model" : "subscription";
    const sourceBlocked = aiSourceBlockedReason(aiSources, source);
    const standInEff = opts.isStandIn
      ? standInEffortOf({ ...acc, useOrder: acc.useOrder ?? 1 }).standInEffort
      : undefined;
    const effort = opts.effort ?? standInEff ?? brainEffortFor(effectiveAgent, accKind) ?? null;

    let hardSkip: EvalCandidate["hardSkip"];
    let nearLimit = false;

    if (sourceBlocked) {
      hardSkip = { status: "skipped_policy", reason: sourceBlocked };
    } else if (acc.status !== "active") {
      hardSkip = { status: "skipped_offline", reason: "not_logged_in" };
    } else if (!mh.row || !mh.online) {
      hardSkip = { status: "skipped_offline", reason: "machine_offline" };
    } else if (mh.paused) {
      hardSkip = { status: "skipped_paused", reason: "machine_paused" };
    } else {
      const violation = policyViolation(
        { accountRole: acc.accountRole, policy },
        { origin: context, agentId: effectiveAgent.id, model: checkedModel },
        used,
      );
      if (violation === "paused") {
        hardSkip = { status: "skipped_paused", reason: "account_paused" };
      } else if (violation === "ceiling") {
        hardSkip = { status: "skipped_ceiling", reason: "ceiling_reached" };
      } else if (violation) {
        hardSkip = { status: "skipped_policy", reason: `${violation}_restricted` };
      } else if (
        planLimitOf(acc.machineId, accKind, acc.id, usage, nowMs, checkedModel) ||
        providerFailureHeld(accountFailureKey(acc.machineId, accKind, acc.id), nowMs) ||
        (() => {
          const own = ownLimitsModel(acc.provider, checkedModel);
          return own ? modelLimitOf(usage?.models, own.id, nowMs) : null;
        })()
      ) {
        hardSkip = { status: "skipped_limited", reason: "plan_limit" };
      } else if (
        !isRightHand(effectiveAgent) &&
        !(await planIsOwners(db, effectiveAgent, acc.machineId, { id: acc.id }))
      ) {
        hardSkip = { status: "skipped_policy", reason: "plan_not_owner" };
      } else if (isRightHand(effectiveAgent) && acc.serves !== "everyone" && acc.createdBy !== person) {
        hardSkip = { status: "skipped_policy", reason: "plan_not_shared" };
      } else if (isRightHand(effectiveAgent) && !locksForRightHand(acc.machineId, accKind, nowMs)) {
        hardSkip = { status: "skipped_policy", reason: "tools_not_locked" };
      } else if (handsOver(limitKey(acc.machineId, accKind, acc.id), usage, nowMs, accKind, checkedModel)) {
        nearLimit = true;
      }
    }

    return {
      kind: "account",
      accountId: acc.id,
      accountLabel: acc.label,
      accountKind: accKind,
      machineName: mh.name,
      provider: providerLabelFor(accKind, acc.provider),
      model: checkedModel ?? null,
      effort,
      usedPercent: used,
      ceilingPercent: ceiling,
      source,
      ...(hardSkip ? { hardSkip } : {}),
      ...(nearLimit ? { nearLimit } : {}),
    };
  };

  const evaluateOwnSignInCandidate = async (
    kind: ComputerBrainKind,
    machineId: string | null,
  ): Promise<EvalCandidate> => {
    const mh = await machineHealth(machineId);
    const usage = (mh.row?.executors?.ownUsage?.[kind] as PlanUsage | undefined) ?? null;
    const rawModel = brainModelFor(kind, effectiveAgent, null) ?? defaultBrainModel(kind);
    const labFree = Boolean(effectiveAgent.labFrom) && kind === "opencode";
    const free = isFreeComputerBrain(kind, { account: null, model: rawModel, labFree });
    const source: Exclude<SimulationSource, "none"> = free ? "free_model" : "subscription";
    const sourceBlocked = aiSourceBlockedReason(aiSources, source);
    const used = usedPercentOf(usage, nowMs, kind, rawModel);
    const effort = brainEffortFor(effectiveAgent, kind) ?? null;

    let hardSkip: EvalCandidate["hardSkip"];
    let nearLimit = false;
    if (sourceBlocked) {
      hardSkip = { status: "skipped_policy", reason: sourceBlocked };
    } else if (!machineId || !mh.row) {
      hardSkip = { status: "skipped_offline", reason: "no_computer" };
    } else if (!mh.online) {
      hardSkip = { status: "skipped_offline", reason: "machine_offline" };
    } else if (mh.paused) {
      hardSkip = { status: "skipped_paused", reason: "machine_paused" };
    } else if (!free && mh.row.pairedByUserId === null) {
      hardSkip = { status: "skipped_offline", reason: "not_logged_in" };
    } else if (!free && !(await planIsOwners(db, effectiveAgent, machineId, undefined))) {
      hardSkip = { status: "skipped_policy", reason: "plan_not_owner" };
    } else if (
      planLimitOf(machineId, kind, undefined, usage, nowMs, rawModel) ||
      providerFailureHeld(accountFailureKey(machineId, kind, undefined), nowMs)
    ) {
      hardSkip = { status: "skipped_limited", reason: "plan_limit" };
    } else if (handsOver(limitKey(machineId, kind, undefined), usage, nowMs, kind, rawModel)) {
      nearLimit = true;
    }

    return {
      kind: "own_signin",
      accountId: null,
      accountLabel: free ? `${BRAIN_NAMES[kind]} (Free)` : BRAIN_NAMES[kind],
      accountKind: kind,
      machineName: mh.name,
      provider: providerLabelFor(kind, null),
      model: rawModel ?? null,
      effort,
      usedPercent: used,
      ceilingPercent: null,
      source,
      ...(hardSkip ? { hardSkip } : {}),
      ...(nearLimit ? { nearLimit } : {}),
    };
  };

  const pushCandidate = (key: string, cand: EvalCandidate) => {
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    candidates.push(cand);
  };

  // Build ordered candidate list.
  if (primaryKind === "model") {
    pushCandidate(
      `api:${effectiveAgent.credentialId ?? "default"}:${effectiveAgent.model}`,
      await evaluateApiCandidate({
        model: effectiveAgent.model,
        credentialId: effectiveAgent.credentialId,
        effort: brainEffortFor(effectiveAgent, "model") ?? null,
      }),
    );

    if (fallbackMode === "custom") {
      const slots = await loadAgentFallbacks(db, input.orgId, effectiveAgent.id);
      for (const slot of slots) {
        if (slot.kind === "api") {
          const resolved = await resolveApiSlotTarget(db, input.orgId, slot).catch(() => null);
          const model = resolved?.model ?? slot.model ?? "auto";
          const credId = resolved?.credentialId ?? slot.credentialId ?? null;
          pushCandidate(
            `api:${credId ?? "default"}:${model}`,
            await evaluateApiCandidate({ model, credentialId: credId, effort: slot.effort ?? null }),
          );
        } else if (slot.machineAccountId) {
          const acc = accountById.get(slot.machineAccountId);
          if (acc) {
            pushCandidate(
              `acc:${acc.id}`,
              await evaluateAccountCandidate({
                accountRow: acc,
                model: slot.model,
                effort: slot.effort,
                isStandIn: true,
              }),
            );
          }
        } else if (slot.machineId) {
          pushCandidate(
            `own:${slot.machineId}:${slot.kind}`,
            await evaluateOwnSignInCandidate(slot.kind, slot.machineId),
          );
        }
      }
    }
  } else {
    const targetMachineId = effectiveAgent.machineId ?? null;
    let primaryAccountRow: typeof schema.machineAccounts.$inferSelect | undefined;

    if (
      !contextOverridden &&
      targetMachineId &&
      !pinned &&
      chain?.mode === "queue" &&
      chain.followPrimary &&
      effectiveAgent.ownerUserId
    ) {
      const primary = await primaryQueueAccount(db, input.orgId, effectiveAgent.ownerUserId, targetMachineId).catch(
        () => undefined,
      );
      if (primary) primaryAccountRow = accountById.get(primary.account.id);
    }

    if (!primaryAccountRow && effectiveAgent.brainAccountId) {
      primaryAccountRow = accountById.get(effectiveAgent.brainAccountId);
    }

    // Check own-sign-in stand-in when no explicit account is set and computer hasn't proven its own sign-in.
    if (!primaryAccountRow && targetMachineId) {
      const m = machineById.get(targetMachineId);
      if (m && m.executors?.mode !== "system" && !ownSignInProven(m.executors, primaryKind)) {
        const owner = effectiveAgent.ownerUserId ?? null;
        const ownStandInRows = allAccountRows
          .filter(
            (r) =>
              r.machineId === targetMachineId &&
              r.kind === primaryKind &&
              r.status === "active" &&
              (r.serves === "everyone" || (owner !== null && r.createdBy === owner)),
          )
          .map((r) => ({ ...r, rank: r.useOrder }));
        const picked = pickOwnSignInStandIn(ownStandInRows, owner);
        if (picked) primaryAccountRow = accountById.get(picked.id);
      }
    }

    if (primaryAccountRow) {
      const isSwitchedPrimary = primaryAccountRow.id !== effectiveAgent.brainAccountId;
      pushCandidate(
        `acc:${primaryAccountRow.id}`,
        await evaluateAccountCandidate({
          accountRow: primaryAccountRow,
          isStandIn: isSwitchedPrimary && brainOf(primaryAccountRow.kind) !== primaryKind,
        }),
      );
    } else {
      pushCandidate(
        `own:${targetMachineId ?? "none"}:${primaryKind}`,
        await evaluateOwnSignInCandidate(primaryKind, targetMachineId),
      );
    }

    // Add ordered reserve / fallback slots.
    if (fallbackMode === "custom") {
      const slots = await loadAgentFallbacks(db, input.orgId, effectiveAgent.id);
      for (const slot of slots) {
        if (slot.kind === "api") {
          const resolved = await resolveApiSlotTarget(db, input.orgId, slot).catch(() => null);
          const model = resolved?.model ?? slot.model ?? "auto";
          const credId = resolved?.credentialId ?? slot.credentialId ?? null;
          pushCandidate(
            `api:${credId ?? "default"}:${model}`,
            await evaluateApiCandidate({ model, credentialId: credId, effort: slot.effort ?? null }),
          );
        } else if (slot.machineAccountId) {
          const acc = accountById.get(slot.machineAccountId);
          if (acc) {
            pushCandidate(
              `acc:${acc.id}`,
              await evaluateAccountCandidate({
                accountRow: acc,
                model: slot.model,
                effort: slot.effort,
                isStandIn: true,
              }),
            );
          }
        } else if (slot.machineId) {
          pushCandidate(
            `own:${slot.machineId}:${slot.kind}`,
            await evaluateOwnSignInCandidate(slot.kind, slot.machineId),
          );
        }
      }
    } else if (!pinned) {
      const ownerId = primaryAccountRow?.createdBy ?? effectiveAgent.ownerUserId ?? null;
      if (chain?.mode === "custom" && chain.steps?.length) {
        for (const step of chain.steps) {
          const acc = accountById.get(step.accountId);
          if (!acc) continue;
          pushCandidate(
            `acc:${acc.id}`,
            await evaluateAccountCandidate({
              accountRow: acc,
              model: step.model ?? null,
              effort: step.effort ?? null,
              isStandIn: true,
            }),
          );
        }
      } else if (targetMachineId && ownerId) {
        const mh = await machineHealth(targetMachineId);
        const queueRows = allAccountRows.filter(
          (r) =>
            r.machineId === targetMachineId &&
            r.createdBy === ownerId &&
            accountRoleOf(r.accountRole) === "queue" &&
            r.useOrder !== null &&
            (!mh.systemMode || r.shared),
        );
        for (const acc of queueRows) {
          pushCandidate(
            `acc:${acc.id}`,
            await evaluateAccountCandidate({
              accountRow: acc,
              isStandIn: true,
            }),
          );
        }
      }

      // For the right hand, also include other serving plans across computers.
      if (isRightHand(effectiveAgent) && !(chain?.mode === "custom" && chain.end === "stop")) {
        const plans = await servingPlans(db, input.orgId, person, {
          exclude: primaryAccountRow?.id ?? effectiveAgent.brainAccountId,
          queueOnly: true,
        }).catch(() => []);
        for (const p of plans) {
          const acc = accountById.get(p.id);
          if (!acc) continue;
          pushCandidate(
            `acc:${acc.id}`,
            await evaluateAccountCandidate({
              accountRow: acc,
              isStandIn: true,
            }),
          );
        }
      }

      // End-of-chain API fallback (`brainChain.end === "api"`).
      if (chain?.end === "api" && chain.apiFallback?.model) {
        const fb = chain.apiFallback;
        pushCandidate(
          `api:${fb.credentialId ?? effectiveAgent.credentialId ?? "default"}:${fb.model}`,
          await evaluateApiCandidate({
            model: fb.model,
            credentialId: fb.credentialId ?? effectiveAgent.credentialId ?? null,
          }),
        );
      } else if (isRightHand(effectiveAgent) && chain?.end !== "stop") {
        // Right hand workspace API key + house AI stand-ins.
        const hasOrgApi =
          usableKeys.length > 0 ||
          Boolean(effectiveAgent.credentialId) ||
          (await hasApiCredential(effectiveAgent.model, effectiveAgent.credentialId));
        if (hasOrgApi) {
          pushCandidate(
            `api:${effectiveAgent.credentialId ?? "default"}:${effectiveAgent.model}`,
            await evaluateApiCandidate({
              model: effectiveAgent.model,
              credentialId: effectiveAgent.credentialId,
            }),
          );
        }
        const houseConfigured =
          Boolean(orgSettingsRow?.houseAi) ||
          (deps.gateway
            ? await deps.gateway
                .hasModelCredential({ orgId: input.orgId, model: HOUSE_AI_MODEL, credentialId: HOUSE_AI_CREDENTIAL })
                .catch(() => false)
            : false);
        if (houseConfigured) {
          pushCandidate(
            "house_ai",
            await evaluateApiCandidate({
              model: HOUSE_AI_MODEL,
              credentialId: HOUSE_AI_CREDENTIAL,
              house: true,
            }),
          );
        }
      }
    }
  }

  // Two-pass winner selection: prefer first healthy candidate under the 90% handover mark,
  // else first non-hard-skipped candidate (e.g. primary at 92% when no backup is under 90%).
  let winnerIdx = candidates.findIndex((c) => !c.hardSkip && !c.nearLimit);
  if (winnerIdx === -1) {
    winnerIdx = candidates.findIndex((c) => !c.hardSkip);
  }

  const chainSteps: SimulationChainStep[] = candidates.map((c, idx) => {
    let status: SimulationStepStatus;
    let reason: string | undefined;
    if (c.hardSkip) {
      status = c.hardSkip.status;
      reason = c.hardSkip.reason;
    } else if (idx === winnerIdx) {
      status = "selected";
      reason = idx === 0 ? "primary_ready" : "stand_in_ready";
    } else if (c.nearLimit) {
      status = "skipped_ceiling";
      reason = "near_limit_handover";
    } else {
      status = "available_backup";
    }
    return {
      slotIndex: idx + 1,
      kind: c.kind,
      accountId: c.accountId,
      accountLabel: c.accountLabel,
      accountKind: c.accountKind,
      machineName: c.machineName,
      provider: c.provider,
      model: c.model,
      effort: c.effort,
      usedPercent: c.usedPercent,
      ceilingPercent: c.ceilingPercent,
      status,
      ...(reason ? { reason } : {}),
    };
  });

  const chosen = winnerIdx !== -1 ? candidates[winnerIdx] : undefined;
  if (chosen) {
    const isPrimary = winnerIdx === 0;
    const outcome: SimulationOutcome = isPrimary ? "ready" : "stand_in";
    const reason = isPrimary
      ? chosen.source === "free_model"
        ? "primary_free_model"
        : chosen.source === "paid_api"
          ? "primary_paid_api"
          : "primary_ready"
      : chosen.kind === "house_ai"
        ? "stand_in_house_ai"
        : chosen.kind === "api"
          ? "stand_in_api"
          : "stand_in_account";
    return {
      agentId: agentRow.id,
      agentName: agentRow.name,
      context,
      outcome,
      source: chosen.source,
      accountId: chosen.accountId,
      accountLabel: chosen.accountLabel,
      accountKind: chosen.accountKind,
      machineName: chosen.machineName,
      provider: chosen.provider,
      model: chosen.model,
      effort: chosen.effort,
      chainSteps,
      reason,
    };
  }

  // No candidate could run: determine whether the agent is blocked by policy/config or waiting for reset/online.
  const paidBlocked = chainSteps.some((s) => s.status === "skipped_blocked_paid_api");
  const sourceBlocked = chainSteps.find(
    (s) => s.reason === "subscriptions_disabled" || s.reason === "free_models_disabled",
  );
  const firstStep = chainSteps[0];
  let outcome: SimulationOutcome = "blocked";
  let reason = firstStep?.reason ?? "no_ai_available";

  if (paidBlocked) {
    outcome = "blocked";
    reason = "paid_api_blocked";
  } else if (sourceBlocked) {
    outcome = "blocked";
    reason = sourceBlocked.reason ?? "ai_source_blocked";
  } else if (
    firstStep &&
    (firstStep.status === "skipped_limited" ||
      firstStep.status === "skipped_ceiling" ||
      firstStep.reason === "machine_offline" ||
      firstStep.reason === "machine_paused")
  ) {
    outcome = "waiting";
  }

  return {
    agentId: agentRow.id,
    agentName: agentRow.name,
    context,
    outcome,
    source: "none",
    accountId: null,
    accountLabel: null,
    accountKind: null,
    machineName: null,
    provider: null,
    model: null,
    effort: null,
    chainSteps,
    reason,
  };
}
