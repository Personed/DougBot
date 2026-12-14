import { type Database, eq, schema } from "@talos/db";
import { ForbiddenError } from "../errors";
import { getMembership, pinnedOwner } from "../organizations";
import type { ConnectorConnection } from "./connections";

/**
 * Infrastructure MCP servers (the hosting provider's control plane) are not ordinary workspace connectors: they can
 * affect the deployment every tenant shares. Only the installation's pinned owner (its first account, the closest
 * thing TALOS has to a platform admin) or the configured bootstrap address (`TALOS_ADMIN_EMAIL`) may use them, and
 * only inside an organization where that person is still a member. Workspace owners and administrator roles alone are
 * deliberately not enough.
 */
export async function isInfraAdmin(db: Database, actorId: string, orgId: string, adminEmail?: string) {
  const membership = await getMembership(db, actorId, orgId);
  if (!membership) return false;
  if (adminEmail?.trim()) {
    const [user] = await db
      .select({ email: schema.users.email })
      .from(schema.users)
      .where(eq(schema.users.id, actorId));
    if (user?.email.trim().toLowerCase() === adminEmail.trim().toLowerCase()) return true;
  }
  return (await pinnedOwner(db)) === actorId;
}

export async function requireInfraAdmin(db: Database, actorId: string, orgId: string, adminEmail?: string) {
  if (await isInfraAdmin(db, actorId, orgId, adminEmail)) return;
  throw new ForbiddenError("Only an admin can connect the hosting provider's control plane");
}

/** The hosting provider's control-plane MCP. Exact hosts only: a lookalike subdomain never inherits the guard. */
export function isInfraServerUrl(serverUrl: string) {
  try {
    const host = new URL(serverUrl).hostname.toLowerCase().replace(/\.$/, "");
    return host === "mcp.vertracloud.app";
  } catch {
    return false;
  }
}

export function isInfraConnection(connection: Pick<ConnectorConnection, "connector" | "serverUrl">) {
  return connection.connector === "vertra" || isInfraServerUrl(connection.serverUrl);
}
