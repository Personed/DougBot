import { isAccountKind, T3_CODE_LIMITS, type T3CodeAccountRef } from "@talos/adapters/machine-protocol";
import { and, type Database, type Executor, eq, schema, sql } from "@talos/db";

const { machineAccounts } = schema;

export interface AuthorizedT3AccountsInput {
  orgId: string;
  machineId: string;
  /** Person behind the current turn (`personBehindCall`), or null for unattended/background runs. */
  requesterUserId: string | null;
  /** Fallback owner for personal agents when an unattended run acts for the owner's agent. */
  agentOwnerUserId?: string | null;
}

/**
 * Returns the active TALOS AI accounts on `machineId` authorized for this requester (`ADR 0059 §3` privacy):
 * workspace-shared (`serves !== "owner"`) accounts plus `owner`-scoped accounts belonging to the effective user,
 * ordered by configured `useOrder` first then oldest creation timestamp.
 */
export async function authorizedT3Accounts(
  db: Database | Executor,
  input: AuthorizedT3AccountsInput,
): Promise<T3CodeAccountRef[]> {
  const effectiveUserId = input.requesterUserId ?? input.agentOwnerUserId ?? null;
  const rows = await db
    .select({
      id: machineAccounts.id,
      kind: machineAccounts.kind,
      label: machineAccounts.label,
      provider: machineAccounts.provider,
      serves: machineAccounts.serves,
      createdBy: machineAccounts.createdBy,
      authMethod: machineAccounts.authMethod,
    })
    .from(machineAccounts)
    .where(
      and(
        eq(machineAccounts.orgId, input.orgId),
        eq(machineAccounts.machineId, input.machineId),
        eq(machineAccounts.status, "active"),
      ),
    )
    .orderBy(sql`${machineAccounts.useOrder} asc nulls last`, machineAccounts.createdAt, machineAccounts.id);

  const out: T3CodeAccountRef[] = [];
  for (const row of rows) {
    if (!isAccountKind(row.kind)) continue;
    if (row.serves === "owner" && (!effectiveUserId || row.createdBy !== effectiveUserId)) continue;
    out.push({
      kind: row.kind,
      id: row.id,
      label: row.label.slice(0, T3_CODE_LIMITS.label),
      ...(row.provider ? { provider: row.provider } : {}),
      ...(row.authMethod ? { mode: row.authMethod } : {}),
    });
    if (out.length >= T3_CODE_LIMITS.accounts) break;
  }
  return out;
}
