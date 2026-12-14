import { and, type Database, type Executor, eq, inArray, schema, sql } from "@talos/db";
import { forgetSpentModels } from "./model-quota";
import { enqueue } from "./outbox";
import { type AgentRun, outageParkedOf } from "./runs";

const { agentRuns } = schema;

type Parked = Record<string, unknown> & {
  outage?: { since: number; n: number; waitId: string; noteId?: string };
};

/**
 * The AI behind runs parked on a provider outage changed (an agent's model, brain or key, a person's own AI for the
 * right hand, a workspace key): they try again now, on the new one (docs/adr/doug-0122). What the old AI left on the
 * run goes: its pick of model, the stand-ins it used up, its place in a key's line and a quota it knew of.
 * `agentIds`: only those agents' runs; without, every parked run of the workspace (a key changed).
 */
export async function wakeParkedOnAiChange(db: Executor, orgId: string, agentIds?: string[]): Promise<string[]> {
  if (!agentIds) forgetSpentModels(orgId);
  if (agentIds && agentIds.length === 0) return [];
  return db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.orgId, orgId),
          eq(agentRuns.status, "waiting_input"),
          agentIds ? inArray(agentRuns.agentId, agentIds) : undefined,
          sql`${agentRuns.transcript} -> 'outage' is not null and ${agentRuns.transcript} -> 'waitingForBrain' is null`,
        ),
      )
      .limit(200)
      .for("update");
    for (const run of rows) {
      const t = { ...(run.transcript as Parked) };
      const outage = t.outage;
      if (!outage) continue;
      for (const key of [
        "autoModel",
        "failoverTried",
        "customFallbackTried",
        "activeFallbackSlotKey",
        "failedTries",
        "standInRefused",
        "keyStandInRefused",
        "houseStandInRefused",
        "house",
        "fallback",
        "planStandIn",
        "modelSwap",
        "lackedModel",
        "modelStandIn",
      ])
        delete t[key];
      t.outage = {
        since: Date.now(),
        n: Math.max(outage.n, 1),
        waitId: outage.waitId,
        ...(outage.noteId ? { noteId: outage.noteId } : {}),
      };
      await tx
        .update(agentRuns)
        .set({ transcript: t, waitingMachineId: null })
        .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, run.id)));
      await enqueue(tx, {
        orgId,
        kind: "agent_run.execute",
        payload: { runId: run.id, wait: outage.waitId },
        dedupeKey: `agent_run.execute:${run.id}:ai-changed:${Bun.randomUUIDv7()}`,
        maxAttempts: 4,
      });
    }
    return rows.map((r) => r.id);
  });
}

/**
 * A person wrote to a run parked on a provider outage or a spent quota: one try now, one per message, on whatever the
 * choice of model is by then (docs/adr/doug-0122, addendum 2026-12-04).
 */
export async function wakeParkedOnMessage(db: Database, run: AgentRun, messageId: string): Promise<boolean> {
  if (!outageParkedOf(run)) return false;
  const outage = (run.transcript as Parked | null)?.outage;
  if (!outage) return false;
  await enqueue(db, {
    orgId: run.orgId,
    kind: "agent_run.execute",
    payload: { runId: run.id, wait: outage.waitId },
    dedupeKey: `agent_run.execute:${run.id}:outage-msg:${messageId}`,
    maxAttempts: 4,
  });
  return true;
}
