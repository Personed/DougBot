import type { PlanUsage } from "@talos/adapters";
import { and, type Executor, eq, schema, sql } from "@talos/db";
import { AUTO_MODEL } from "@talos/providers";
import { policyViolation, usedPercentOf } from "../account-policy";
import type { Agent } from "../agents";
import type { MachineStatus } from "../machine-hub";
import { isRightHand } from "../right-hand";
import type { TurnFailureCause } from "../turn-failure";
import {
  accountFailureKey,
  computerBrainUnavailable,
  handsOver,
  limitKey,
  planIsOwners,
  providerFailureHeld,
  STAND_IN_MODELS,
} from "./select";
import { type BrainKind, isComputerBrain } from "./types";

/**
 * An API agent whose key is refused thinks with a plan signed in on its own computer
 * (docs/adr/doug-0113-api-agent-plan-stand-in.md).
 */
export type ApiPlanStandIn = { kind: BrainKind; accountId: string; model: string };

/** The refusals that trying the key again soon doesn't fix. */
const KEY_REFUSED: ReadonlySet<TurnFailureCause> = new Set(["billing", "authentication"]);
const PENDING_MS = 60 * 60_000;

/** Between the refusal and the run's next claim, before its new transcript keeps the choice. */
const pending = new Map<string, { choice: ApiPlanStandIn; until: number }>();

export function noteApiPlanStandIn(runId: string, choice: ApiPlanStandIn, now = Date.now()) {
  for (const [id, p] of pending) if (p.until <= now) pending.delete(id);
  pending.set(runId, { choice, until: now + PENDING_MS });
}

export const pendingApiPlanStandIn = (runId: string): ApiPlanStandIn | undefined => {
  const p = pending.get(runId);
  return p && p.until > Date.now() ? p.choice : undefined;
};

/** The agent as it thinks on that plan: only what thinks changes. */
export function onApiPlanStandIn(agent: Agent, choice: ApiPlanStandIn): Agent {
  return {
    ...agent,
    brain: choice.kind,
    brainModel: choice.model,
    brainEffort: null,
    brainAccountId: choice.accountId,
    brainAccountLentBy: null,
  };
}

/** The first account on the agent's own computer that may think for it and can now; none changes nothing. */
export async function apiPlanStandIn(
  deps: { db: Executor; machines?: { status(machineId: string): Promise<MachineStatus | null> } },
  agent: Agent,
  cause: TurnFailureCause,
  now = Date.now(),
): Promise<ApiPlanStandIn | null> {
  const { machineId } = agent;
  if (!KEY_REFUSED.has(cause) || !machineId || !deps.machines) return null;
  if (agent.brain !== "model" || agent.brainAccountPinned || isRightHand(agent)) return null;
  const { machineAccounts, machines } = schema;
  const [status, [machine], rows] = await Promise.all([
    deps.machines.status(machineId).catch(() => null),
    deps.db
      .select({ mode: sql<string | null>`${machines.executors}->>'mode'` })
      .from(machines)
      .where(and(eq(machines.orgId, agent.orgId), eq(machines.id, machineId))),
    deps.db
      .select()
      .from(machineAccounts)
      .where(
        and(
          eq(machineAccounts.orgId, agent.orgId),
          eq(machineAccounts.machineId, machineId),
          eq(machineAccounts.status, "active"),
          eq(machineAccounts.accountRole, "queue"),
        ),
      )
      .orderBy(sql`${machineAccounts.useOrder} asc nulls last`, machineAccounts.createdAt, machineAccounts.id),
  ]);
  if (!machine || machine.mode === "system") return null;
  for (const row of rows) {
    const kind = row.kind as BrainKind;
    if (!isComputerBrain(kind)) continue;
    const usage = row.usage as PlanUsage | null;
    if (handsOver(limitKey(machineId, kind, row.id), usage, now)) continue;
    if (providerFailureHeld(accountFailureKey(machineId, kind, row.id), now)) continue;
    const account = {
      id: row.id,
      label: row.label,
      status: "active" as const,
      ...(row.provider ? { provider: row.provider } : {}),
    };
    if (!(await planIsOwners(deps.db, agent, machineId, account))) continue;
    const model = row.standInModel ?? STAND_IN_MODELS[kind] ?? AUTO_MODEL;
    if (policyViolation(row, { agentId: agent.id, model }, usedPercentOf(usage, now, kind, model)) !== null) continue;
    if (computerBrainUnavailable(kind, machineId, status, now, account, true, usage, model)) continue;
    return { kind, accountId: row.id, model };
  }
  return null;
}
