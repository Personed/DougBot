import { and, type Database, eq, isNull, schema } from "@talos/db";
import { requireAgentManager } from "../agents";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { caches } from "../cache";
import type { CliAccess } from "../tools/run-policy";
import { cliSessionOn } from "./on";

export { cliSessionOn };

/**
 * The agent as a CLI session (docs/adr/doug-0068-agent-as-cli-session.md §1): one switch per agent, off by default.
 * On, its computer brain resumes one bound session per conversation, keeps its system prompt and gets what changed in
 * the turn, lists few direct tools and `tool_call`, and a cancel interrupts the turn instead of killing the CLI.
 */
export interface CliSessionSwitch {
  on: boolean;
  /** What its CLI may do on its own (§10): `workspace`, `ask` or `full`. */
  access: CliAccess;
}

async function read(db: Database, orgId: string, agentId: string): Promise<CliSessionSwitch> {
  const [row] = await db
    .select({ on: schema.agents.cliSession, access: schema.agents.cliAccess })
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.id, agentId)));
  return { on: row?.on === true, access: row?.access ?? "full" };
}

/** The switch as `GET …/cli-session` shows it; only who manages the agent reads it. */
export async function getCliSession(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
): Promise<CliSessionSwitch> {
  await requireAgentManager(db, actorId, orgId, agentId);
  return read(db, orgId, agentId);
}

/** Turns it on or off for one agent and sets its access (who manages it), audited as `agent.cli_session_changed`. */
export async function setCliSession(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
  change: { on?: boolean; access?: CliAccess },
): Promise<CliSessionSwitch> {
  await requireAgentManager(db, actorId, orgId, agentId);
  await db.transaction(async (tx) => {
    const [before] = await tx
      .select({ on: schema.agents.cliSession, access: schema.agents.cliAccess })
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.id, agentId), isNull(schema.agents.deletedAt)))
      .for("update");
    if (!before) return;
    const on = change.on ?? before.on;
    const access = change.access ?? before.access;
    if (on === before.on && access === before.access) return;
    await tx
      .update(schema.agents)
      .set({ cliSession: on, cliAccess: access, updatedAt: new Date() })
      .where(and(eq(schema.agents.orgId, orgId), eq(schema.agents.id, agentId)));
    await recordAudit(tx, {
      orgId,
      ...actingFor(actorId),
      action: "agent.cli_session_changed",
      target: { type: "agent", id: agentId },
      details: { on, access },
    });
  });
  caches.agents.delete(`${orgId}:${agentId}`);
  return read(db, orgId, agentId);
}
