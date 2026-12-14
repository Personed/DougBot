import type { PubSub } from "@talos/adapters";
import { and, type Database, type Executor, eq, schema } from "@talos/db";
import { type Agent, getAgentCached } from "./agents";
import { recordAudit } from "./audit";
import { actingFor } from "./audit-chain";
import { ValidationError } from "./errors";
import { publishAgentsChanged } from "./events";
import { requirePermission } from "./organizations";

/**
 * Busy-message delivery mode (docs/adr/doug-0091-steer-like-lab.md): what happens when a message arrives while an
 * agent is mid-turn. `steer` (the default) delivers it into the running turn; `queue` holds it in `after_message_ids`
 * so a fresh turn handles it once the current one finishes. Each workspace has a default (`organization_settings`),
 * and any agent may override it (`agents.busy_message_mode`, null inherits the workspace).
 */

const { agents, organizationSettings } = schema;

export const BUSY_MESSAGE_MODES = ["steer", "queue"] as const;
export type BusyMessageMode = (typeof BUSY_MESSAGE_MODES)[number];
export const DEFAULT_BUSY_MESSAGE_MODE: BusyMessageMode = "steer";

export const isBusyMessageMode = (value: unknown): value is BusyMessageMode => value === "steer" || value === "queue";

/** The workspace's default busy-message mode; workspaces with no settings row default to `steer`. */
export async function workspaceBusyMessageMode(db: Executor, orgId: string): Promise<BusyMessageMode> {
  const [row] = await db
    .select({ mode: organizationSettings.busyMessageMode })
    .from(organizationSettings)
    .where(eq(organizationSettings.orgId, orgId));
  return isBusyMessageMode(row?.mode) ? row.mode : DEFAULT_BUSY_MESSAGE_MODE;
}

/**
 * Effective busy-message mode for one agent: its own override if set, otherwise the workspace default.
 * Accepts either an agent id (loaded via `getAgentCached`) or an already-loaded agent row.
 */
export async function effectiveBusyMessageMode(
  db: Database,
  orgId: string,
  agent: string | Pick<Agent, "busyMessageMode"> | null | undefined,
): Promise<BusyMessageMode> {
  const row = typeof agent === "string" ? await getAgentCached(db, orgId, agent) : agent;
  if (row && isBusyMessageMode(row.busyMessageMode)) return row.busyMessageMode;
  return workspaceBusyMessageMode(db, orgId);
}

/**
 * Effective busy-message mode inside a transaction (`Executor`), without touching the outside-tx agent cache.
 */
export async function effectiveBusyMessageModeInTx(
  tx: Executor,
  orgId: string,
  agentId: string,
): Promise<BusyMessageMode> {
  const [row] = await tx
    .select({ mode: agents.busyMessageMode })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId)))
    .limit(1);
  if (row && isBusyMessageMode(row.mode)) return row.mode;
  return workspaceBusyMessageMode(tx, orgId);
}

/**
 * Sets the workspace's default busy-message mode. Owners and administrators only (`administrator`): the default
 * applies to every agent without its own override, including private ones.
 */
export async function setWorkspaceBusyMessageMode(
  db: Database,
  actorId: string,
  orgId: string,
  mode: BusyMessageMode,
  options: { pubsub?: PubSub } = {},
): Promise<{ mode: BusyMessageMode }> {
  await requirePermission(db, actorId, orgId, "administrator");
  if (!isBusyMessageMode(mode)) {
    throw new ValidationError(`busyMessageMode must be one of: ${BUSY_MESSAGE_MODES.join(", ")}`);
  }
  await db.transaction(async (tx) => {
    await tx
      .insert(organizationSettings)
      .values({ orgId, busyMessageMode: mode })
      .onConflictDoUpdate({
        target: organizationSettings.orgId,
        set: { busyMessageMode: mode, updatedAt: new Date() },
      });
    await recordAudit(tx, {
      orgId,
      ...actingFor(actorId),
      action: "organization.busy_message_mode",
      target: { type: "organization", id: orgId },
      details: { busyMessageMode: mode },
    });
  });
  await publishAgentsChanged(options.pubsub, orgId);
  return { mode };
}
