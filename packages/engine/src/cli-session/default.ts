import { type Database, type Executor, eq, schema } from "@talos/db";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { NotFoundError } from "../errors";
import { getMembership, requirePermission } from "../organizations";

/**
 * New agents as CLI sessions (docs/adr/doug-0068-agent-as-cli-session.md, addendum 2026-11-27). Off on every server
 * until its operator sets `CLI_SESSION_DEFAULT=on` (`setCliSessionDefault` at boot); then an agent made from that
 * moment runs as one unless its workspace turned it off (`organization_settings.cli_session_default` false). Existing
 * agents never change: the per-agent switch stays theirs.
 */
let serverDefault = false;

export function setCliSessionDefault(on: boolean) {
  serverDefault = on;
}

export const cliSessionServerDefault = () => serverDefault;

/** Whether an agent made now in this workspace starts as a CLI session. */
export async function newAgentCliSession(db: Executor, orgId: string): Promise<boolean> {
  if (!serverDefault) return false;
  const [row] = await db
    .select({ on: schema.organizationSettings.cliSessionDefault })
    .from(schema.organizationSettings)
    .where(eq(schema.organizationSettings.orgId, orgId));
  return row?.on !== false;
}

/** The workspace's setting as its page shows it: the server's default and whether this workspace follows it. */
export interface CliSessionDefaultView {
  /** The server lets new agents start as CLI sessions (`CLI_SESSION_DEFAULT=on`). */
  server: boolean;
  /** This workspace's choice: null follows the server, false keeps new agents off. */
  workspace: boolean | null;
  /** What a new agent here gets now. */
  newAgents: boolean;
}

async function readDefault(db: Executor, orgId: string): Promise<CliSessionDefaultView> {
  const [row] = await db
    .select({ on: schema.organizationSettings.cliSessionDefault })
    .from(schema.organizationSettings)
    .where(eq(schema.organizationSettings.orgId, orgId));
  const workspace = row?.on ?? null;
  return { server: serverDefault, workspace, newAgents: serverDefault && workspace !== false };
}

/** Read by any member. */
export async function getCliSessionDefault(db: Database, actorId: string, orgId: string) {
  const membership = await getMembership(db, actorId, orgId);
  if (!membership) throw new NotFoundError("Organization not found");
  return readDefault(db, orgId);
}

/** Set by who manages agents: `false` keeps new agents off here, `null` follows the server. Audited. */
export async function setCliSessionDefaultFor(
  db: Database,
  actorId: string,
  orgId: string,
  workspace: boolean | null,
): Promise<CliSessionDefaultView> {
  await requirePermission(db, actorId, orgId, "manage_agents");
  await db.transaction(async (tx) => {
    await tx
      .insert(schema.organizationSettings)
      .values({ orgId, cliSessionDefault: workspace })
      .onConflictDoUpdate({ target: schema.organizationSettings.orgId, set: { cliSessionDefault: workspace } });
    await recordAudit(tx, {
      orgId,
      ...actingFor(actorId),
      action: "organization.cli_session_default_changed",
      target: { type: "organization", id: orgId },
      details: { workspace },
    });
  });
  return readDefault(db, orgId);
}
