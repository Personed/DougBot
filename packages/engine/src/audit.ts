import { type Executor, schema } from "@talos/db";
import {
  attributed,
  auditChainHead,
  auditRowHash,
  countInOperation,
  currentAuditOperation,
  GENESIS_HASH,
  isTransaction,
  lockAuditChain,
  lockAuditChains,
  uuidCase,
} from "./audit-chain";

export interface AuditEntry {
  orgId: string;
  /**
   * Who acted. `person` only for what a person did by hand: work a job, a sync, a worker or a routine did for them is
   * `system`, `routine` or the `agent`, with `onBehalfOfUserId` (`actingFor`, docs/adr/doug-0152-auditable-ai-governance.md).
   */
  actor: { type: "person" | "agent" | "system" | "routine"; id: string | null };
  /** e.g. `storage.activated`, `artifact.version_created`. */
  action: string;
  target: { type: string; id: string | null };
  /** Never secrets: hints at most. */
  details?: Record<string, unknown>;
  /** An agent's: the run, its conversation and the person behind it (agent-audit.ts). */
  runId?: string | null;
  channelId?: string | null;
  onBehalfOfUserId?: string | null;
  outcome?: schema.AuditOutcome | null;
  /** What set it off; inside automatic work, that work's cause when not given (`runAutomatically`). */
  cause?: schema.AuditCause | null;
}

/**
 * Appends to the org's audit log (in the caller's transaction when given one, else in one of its own), chained: under
 * the workspace's advisory lock it reads the head and writes the next place with its hash (`audit-chain.ts`). The lock
 * is held until the caller's transaction ends, so write audit rows late in a long transaction.
 */
export async function recordAudit(db: Executor, input: AuditEntry) {
  // The `uuid` columns as Postgres stores them, so the hash covers what is read back (`uuidCase`, ADR doug-0152).
  const entry = attributed({
    ...input,
    orgId: uuidCase(input.orgId),
    runId: input.runId ? uuidCase(input.runId) : input.runId,
    channelId: input.channelId ? uuidCase(input.channelId) : input.channelId,
  });
  // Through JSON once: what the hash covers is what `jsonb` gives back (no `undefined`, dates as strings).
  const details = JSON.parse(JSON.stringify(entry.details ?? {})) as Record<string, unknown>;
  const operationId = currentAuditOperation();
  const write = async (tx: Executor) => {
    await lockAuditChain(tx, entry.orgId);
    const head = await auditChainHead(tx, entry.orgId);
    const prevHash = head?.hash ?? GENESIS_HASH;
    const row = {
      id: Bun.randomUUIDv7(),
      orgId: entry.orgId,
      seq: (head?.seq ?? 0) + 1,
      actorType: entry.actor.type,
      actorId: entry.actor.id,
      action: entry.action,
      targetType: entry.target.type,
      targetId: entry.target.id,
      details,
      runId: entry.runId || null,
      channelId: entry.channelId || null,
      onBehalfOfUserId: entry.onBehalfOfUserId ?? null,
      outcome: entry.outcome ?? null,
      operationId,
      cause: entry.cause ?? null,
      createdAt: new Date(),
    };
    await tx.insert(schema.auditLog).values({ ...row, prevHash, hash: auditRowHash(row, prevHash) });
  };
  if (isTransaction(db)) await write(db);
  else await db.transaction(write);
  if (operationId) countInOperation();
}

/**
 * A change to one of the installation's own secrets (`instance_secrets`): every workspace works with it, so each
 * workspace's log says who changed it.
 */
export async function auditEveryOrg(
  tx: Executor,
  secret: string,
  actor: AuditEntry["actor"],
  action: string,
  details: Record<string, unknown>,
) {
  const orgs = await tx.select({ id: schema.organizations.id }).from(schema.organizations);
  // Every workspace's lock, taken in a fixed order before the first row (doug-0152): never crosswise with another.
  await lockAuditChains(
    tx,
    orgs.map((o) => o.id),
  );
  for (const org of orgs) {
    await recordAudit(tx, { orgId: org.id, actor, action, target: { type: "instance_secret", id: secret }, details });
  }
}
