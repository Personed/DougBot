import type { Database } from "@talos/db";
import { ForbiddenError } from "../errors";
import { canAccessGovernance } from "../guardrails";
import { can, type Membership, requirePermission } from "../organizations";

/**
 * Who reads and who changes the AI management system's records (docs/adr/doug-0152-auditable-ai-governance.md,
 * part 2). Reading is the governance hub's (`canAccessGovernance`); opening reviews, filing incidents and changing the
 * cadence are owners' and administrators'. What touches one agent also goes through the agent-rights helpers of
 * `audience.ts` at its call site.
 */
export async function requireGovernanceReader(db: Database, userId: string, orgId: string): Promise<Membership> {
  const membership = await requirePermission(db, userId, orgId, "read");
  if (!canAccessGovernance(membership)) {
    throw new ForbiddenError("Only administrators see the workspace's governance", "guardrails.forbidden");
  }
  return membership;
}

/** Owners and administrators: they change the register, the reviews and the cadence. */
export async function requireGovernanceAdmin(db: Database, userId: string, orgId: string): Promise<Membership> {
  const membership = await requirePermission(db, userId, orgId, "read");
  if (!can(membership, "administrator")) {
    throw new ForbiddenError("Only owners and administrators change the AI governance records", "aiGov.forbidden");
  }
  return membership;
}
