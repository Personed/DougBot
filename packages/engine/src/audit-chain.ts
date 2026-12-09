import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import type { KeyWrapper } from "@dougbot/adapters";
import { and, asc, type Database, desc, type Executor, eq, gt, isNotNull, isNull, lte, schema, sql } from "@dougbot/db";
import { type AuditEntry, recordAudit } from "./audit";
import { openSecret, sealSecret } from "./crypto";

/**
 * The audit trail nobody can change unseen (docs/adr/doug-0152-auditable-ai-governance.md, part 1).
 *
 * - Every row of a workspace is chained: `seq` from 1, `prev_hash` and `hash` (hex SHA-256 over `auditCanonicalJson` of the
 *   row's fields and `prev_hash`), written by `recordAudit` under a per-workspace advisory lock.
 * - A trigger (made by `EXTRA_COLUMNS`) refuses `UPDATE` and `DELETE` of `audit_log`, except inside a transaction that
 *   called `allowAuditPurge`, and the one `UPDATE` that chains a row written before the chain (`chainBackfill`).
 * - The head is signed daily with the server's own Ed25519 key (`audit_checkpoints`, `signCheckpoints`).
 *
 * Who really acted: work nobody did by hand (a job, a worker's tick, a sync, a routine) runs inside `runAutomatically`,
 * an AsyncLocalStorage context set by the outbox's `runJob` and the workers' `every`. Inside it a row may not name a
 * person as its actor: `actingFor(userId)` gives the automatic actor with the person as `onBehalfOfUserId`, and
 * `recordAudit` refuses (tests) or corrects and logs (production) a `person` actor written there. The context's
 * `cause` is stamped on every row that doesn't name its own.
 *
 * Bulk operations: `withAuditOperation` keeps its operation in the same kind of context, so every row written inside
 * its callback (with any executor) carries its `operation_id`, and one `audit.operation` row says what it was.
 */

export type AuditCause = schema.AuditCause;
type AuditRowRecord = typeof schema.auditLog.$inferSelect;

/** The chain's lock class: `pg_advisory_xact_lock(AUDIT_CHAIN_LOCK, hashtext(org_id))`. */
export const AUDIT_CHAIN_LOCK = 4_242_152;
/** The `prev_hash` of a workspace's first row. */
export const GENESIS_HASH = "0".repeat(64);

// ── Who acted ──────────────────────────────────────────────────────────────

export interface AutomaticWork {
  /** What set it off, stamped on rows that don't say. */
  cause: AuditCause;
  /** Who rows written inside it name when they act for a person; default the system. */
  actor?: { type: "system" | "routine" | "agent"; id: string | null };
  /**
   * The person this work acts for, when it is known up front: a sync a person's click set off is on their behalf, never
   * on the behalf of whoever the code passes along as its user (the group's creator). Default: the user the row names.
   */
  onBehalfOfUserId?: string | null;
}

const automatic = new AsyncLocalStorage<AutomaticWork>();

/** The signed-in person whose own HTTP request this code serves (`asPersonRequest`, set by the app's session check). */
const ownRequests = new AsyncLocalStorage<{ userId: string }>();

/**
 * Runs `fn` as work nobody did by hand: the outbox's jobs, the workers' ticks, syncs, routines. Started inside a
 * person's request (a job run inline), it is no longer that request: `byHand` won't treat it as theirs.
 */
export function runAutomatically<T>(work: AutomaticWork, fn: () => T): T {
  return automatic.run(work, () => ownRequests.exit(fn));
}

/** Runs `fn` as the signed-in person's own request: the app's HTTP session middleware (`requireSession`). */
export function asPersonRequest<T>(userId: string, fn: () => T): T {
  return ownRequests.run({ userId }, fn);
}

/**
 * Runs `fn` as `personId`'s own action even where an automatic context is still in scope (a stop a person pressed
 * reaches the run a job is executing, and its row is theirs), but only inside that person's own HTTP request
 * (`asPersonRequest`). Anywhere else (a job holding a person's id, such as the account deletion's cancellations) it
 * runs as it is, so `actingFor` inside it gives the automatic actor on their behalf
 * (docs/adr/doug-0152-auditable-ai-governance.md §3).
 */
export function byHand<T>(personId: string, fn: () => T): T {
  return ownRequests.getStore()?.userId === personId ? automatic.exit(fn) : fn();
}

/**
 * Runs an agent's run inside the automatic work around it with the run's real actor (doug-0152 §3): a routine's
 * background run acts as that routine, any other run as its agent, either one on behalf of the person `actingFor`
 * names, the run itself as the cause. Outside automatic work (a run executed inline, as tests do) it runs as it is.
 */
export async function asRunWork<T>(db: Executor, runId: string, fn: () => Promise<T>): Promise<T> {
  const work = automatic.getStore();
  if (!work) return fn();
  const [run] = await db
    .select({ agentId: schema.agentRuns.agentId, routineId: schema.routineRuns.routineId })
    .from(schema.agentRuns)
    .leftJoin(schema.routineRuns, eq(schema.routineRuns.agentRunId, schema.agentRuns.id))
    .where(eq(schema.agentRuns.id, runId))
    .limit(1);
  if (!run) return fn();
  const actor = run.routineId
    ? ({ type: "routine", id: run.routineId } as const)
    : ({ type: "agent", id: run.agentId } as const);
  return runAutomatically({ ...work, cause: { type: "run", id: runId }, actor }, fn);
}

/** The automatic work this code runs in, if any. */
export function automaticWork(): AutomaticWork | undefined {
  return automatic.getStore();
}

/**
 * The actor of a row written for `userId`: the person when they did it by hand; inside automatic work, its actor
 * (the system, a routine or an agent) with the person as `onBehalfOfUserId`.
 */
export function actingFor(userId: string | null | undefined): Pick<AuditEntry, "actor" | "onBehalfOfUserId"> {
  const work = automatic.getStore();
  if (!work) return userId ? { actor: { type: "person", id: userId } } : { actor: { type: "system", id: null } };
  return {
    actor: work.actor ?? { type: "system", id: null },
    onBehalfOfUserId: work.onBehalfOfUserId !== undefined ? work.onBehalfOfUserId : (userId ?? null),
  };
}

const underTest = () => process.env.NODE_ENV === "test";

/**
 * The entry as it may be written now. A `person` actor inside automatic work is a mistake in the caller (it should
 * use `actingFor`): tests fail on it; production writes the automatic actor with the person on whose behalf and logs.
 */
export function attributed(entry: AuditEntry): AuditEntry {
  const work = automatic.getStore();
  const cause = entry.cause ?? work?.cause ?? null;
  if (!work || entry.actor.type !== "person") return cause === entry.cause ? entry : { ...entry, cause };
  const message = `audit: "${entry.action}" names a person as its actor inside automatic work (${work.cause.type}); use actingFor() (docs/adr/doug-0152-auditable-ai-governance.md)`;
  // Said in both, since a job's failure is often only counted: the line is what names the call site.
  console.error(message);
  if (underTest()) throw new Error(message);
  return {
    ...entry,
    actor: work.actor ?? { type: "system", id: null },
    onBehalfOfUserId: entry.onBehalfOfUserId ?? work.onBehalfOfUserId ?? entry.actor.id,
    cause,
  };
}

// ── Bulk operations ───────────────────────────────────────────────────────

interface OperationScope {
  id: string;
  count: number;
}

const operations = new AsyncLocalStorage<OperationScope>();

/** The operation rows written now belong to, if any. */
export function currentAuditOperation(): string | null {
  return operations.getStore()?.id ?? null;
}

/** Counts a row written inside the current operation. */
export function countInOperation() {
  const scope = operations.getStore();
  if (scope) scope.count++;
}

/**
 * Runs `fn` as one operation: every audit row written inside it carries the operation's id, and one `audit.operation`
 * row (in `tx`, after `fn`) says what it was and how many rows it wrote. The reader folds them into that line. Nothing
 * is written for an operation that wrote no row.
 */
export async function withAuditOperation<T>(
  tx: Executor,
  op: {
    orgId: string;
    /** A word of the reader's list (`audit.operation.<kind>`), e.g. `duplicate_cleanup`. */
    kind: string;
    /** What it did, in English, for readers without the kind's words. */
    summary: string;
    actor?: AuditEntry["actor"];
    onBehalfOfUserId?: string | null;
  },
  fn: () => Promise<T>,
): Promise<T> {
  const scope: OperationScope = { id: Bun.randomUUIDv7(), count: 0 };
  const result = await operations.run(scope, fn);
  if (scope.count > 0) {
    const who = op.actor ? { actor: op.actor, onBehalfOfUserId: op.onBehalfOfUserId ?? null } : actingFor(null);
    await operations.run(scope, () =>
      recordAudit(tx, {
        orgId: op.orgId,
        ...who,
        action: "audit.operation",
        target: { type: "audit_operation", id: scope.id },
        details: { kind: op.kind, summary: op.summary, count: scope.count },
      }),
    );
  }
  return result;
}

// ── Hashing ───────────────────────────────────────────────────────────────

/** JSON with object keys sorted at every level and `undefined` left out: the same value always gives the same text. */
export function auditCanonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value))
    return `[${value.map((v) => (v === undefined ? "null" : auditCanonicalJson(v))).join(",")}]`;
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined && typeof v !== "function")
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${auditCanonicalJson(v)}`).join(",")}}`;
  }
  if (typeof value === "number" && !Number.isFinite(value)) return "null";
  return JSON.stringify(value);
}

/** What a row's hash covers. */
export interface ChainedFields {
  id: string;
  orgId: string;
  seq: number;
  actorType: string;
  actorId: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  details: Record<string, unknown>;
  runId: string | null;
  channelId: string | null;
  onBehalfOfUserId: string | null;
  outcome: string | null;
  operationId: string | null;
  cause: AuditCause | null;
  createdAt: Date;
}

/**
 * A `uuid` column's value as Postgres gives it back: lower-case. `z.uuid()` takes capitals from a route's path, and a
 * row hashed with them would never verify (docs/adr/doug-0152-auditable-ai-governance.md).
 */
export const uuidCase = (id: string) => id.toLowerCase();

/** Hex SHA-256 of the row's fields and the hash before it. */
export function auditRowHash(row: ChainedFields, prevHash: string): string {
  const text = auditCanonicalJson({
    // The `uuid` columns come back lower-case whatever case they were written in: hashed as stored (ADR doug-0152).
    id: uuidCase(row.id),
    orgId: uuidCase(row.orgId),
    seq: row.seq,
    actorType: row.actorType,
    actorId: row.actorId ?? null,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId ?? null,
    details: row.details ?? {},
    runId: row.runId ? uuidCase(row.runId) : null,
    channelId: row.channelId ? uuidCase(row.channelId) : null,
    onBehalfOfUserId: row.onBehalfOfUserId ?? null,
    outcome: row.outcome ?? null,
    operationId: row.operationId ? uuidCase(row.operationId) : null,
    cause: row.cause ?? null,
    // Milliseconds: what both drivers read back from a timestamp.
    createdAt: row.createdAt.toISOString(),
    prevHash,
  });
  return createHash("sha256").update(text).digest("hex");
}

/** Takes the workspace's chain lock for the rest of the transaction. */
export async function lockAuditChain(tx: Executor, orgId: string) {
  // One key per workspace whatever case its id came in (`uuidCase`).
  await tx.execute(sql`select pg_advisory_xact_lock(${AUDIT_CHAIN_LOCK}::int, hashtext(${uuidCase(orgId)}))`);
}

/**
 * Takes several workspaces' chain locks at once, always in the same order (their ids, lower case), so two
 * transactions that audit the same workspaces never wait on each other crosswise
 * (docs/adr/doug-0152-auditable-ai-governance.md). A transaction that writes audit rows for more than one workspace
 * calls this before its first one. Inside a transaction, audit rows go through that transaction, never the pool: a
 * second connection would wait for the lock this one holds until it ends, and it never ends.
 */
export async function lockAuditChains(tx: Executor, orgIds: string[]) {
  for (const orgId of [...new Set(orgIds.map(uuidCase))].sort()) await lockAuditChain(tx, orgId);
}

/** The workspace's last chained row, read under its lock. */
export async function auditChainHead(tx: Executor, orgId: string): Promise<{ seq: number; hash: string } | null> {
  const [head] = await tx
    .select({ seq: schema.auditLog.seq, hash: schema.auditLog.hash })
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.orgId, orgId), isNotNull(schema.auditLog.seq)))
    .orderBy(desc(schema.auditLog.seq))
    .limit(1);
  return head?.seq && head.hash ? { seq: Number(head.seq), hash: head.hash } : null;
}

/** Whether `db` is a transaction already (Drizzle's transactions can roll back; databases can't). */
export const isTransaction = (db: Executor) => typeof (db as { rollback?: unknown }).rollback === "function";

// ── Purges ────────────────────────────────────────────────────────────────

/** Why audit rows may be removed: a workspace's deletion, its reset, retention, or a test's fixture. */
export type AuditPurgeReason = "workspace_deleted" | "workspace_reset" | "retention" | "test";

/**
 * Lets this transaction delete (or, for tests, change) audit rows: `SET LOCAL dougbot.audit_purge`, read by the
 * append-only trigger. The only door through it; ends with the transaction.
 */
export async function allowAuditPurge(tx: Executor, reason: AuditPurgeReason) {
  if (!isTransaction(tx)) throw new Error("allowAuditPurge needs a transaction");
  await tx.execute(sql`select set_config('dougbot.audit_purge', ${reason}, true)`);
}

// ── Chaining what came before ─────────────────────────────────────────────

const BACKFILL_BATCH = 1000;

/**
 * Chains a workspace's rows written without a place in the chain (before it existed, or by a process of an older
 * version), in id order on top of its head. The first time a workspace's chain starts it writes `audit.chain_started`
 * with how many earlier rows it took in. Returns how many rows it chained.
 */
export async function chainBackfill(db: Database, orgId: string): Promise<number> {
  orgId = uuidCase(orgId);
  let total = 0;
  let started = false;
  for (;;) {
    const done = await db.transaction(async (tx) => {
      await lockAuditChain(tx, orgId);
      const head = await auditChainHead(tx, orgId);
      if (!head && total === 0) started = true;
      const rows = await tx
        .select()
        .from(schema.auditLog)
        .where(and(eq(schema.auditLog.orgId, orgId), isNull(schema.auditLog.seq)))
        .orderBy(asc(schema.auditLog.id))
        .limit(BACKFILL_BATCH);
      if (!rows.length) return 0;
      let seq = head?.seq ?? 0;
      let prev = head?.hash ?? GENESIS_HASH;
      const chained = rows.map((r) => {
        seq++;
        const hash = auditRowHash(fieldsOf({ ...r, seq }), prev);
        const row = { id: r.id, seq, prev, hash };
        prev = hash;
        return row;
      });
      await tx.execute(sql`update audit_log a set seq = v.seq, prev_hash = v.prev, hash = v.hash
        from jsonb_to_recordset(${JSON.stringify(chained)}::jsonb) as v(id uuid, seq bigint, prev text, hash text)
        where a.id = v.id and a.seq is null`);
      return rows.length;
    });
    total += done;
    if (done < BACKFILL_BATCH) break;
  }
  if (started && total > 0) {
    await recordAudit(db, {
      orgId,
      actor: { type: "system", id: null },
      action: "audit.chain_started",
      target: { type: "organization", id: orgId },
      details: { earlierRows: total },
    });
  }
  return total;
}

/** Every workspace with rows not yet chained, chained (at boot and on the checkpoint tick). */
export async function chainEveryBackfill(db: Database): Promise<number> {
  const orgs = await db
    .selectDistinct({ orgId: schema.auditLog.orgId })
    .from(schema.auditLog)
    .where(isNull(schema.auditLog.seq));
  let total = 0;
  for (const { orgId } of orgs) total += await chainBackfill(db, orgId);
  return total;
}

function fieldsOf(r: AuditRowRecord & { seq: number }): ChainedFields {
  return {
    id: r.id,
    orgId: r.orgId,
    seq: r.seq,
    actorType: r.actorType,
    actorId: r.actorId,
    action: r.action,
    targetType: r.targetType,
    targetId: r.targetId,
    details: r.details,
    runId: r.runId,
    channelId: r.channelId,
    onBehalfOfUserId: r.onBehalfOfUserId,
    outcome: r.outcome,
    operationId: r.operationId,
    cause: r.cause,
    createdAt: r.createdAt,
  };
}

// ── Checkpoints ───────────────────────────────────────────────────────────

const SIGNING_SECRET = "audit_signing";
const SIGNING_AAD = `instance-secret|${SIGNING_SECRET}`;
/** A workspace's head is signed again once its last checkpoint is this old and the chain grew. */
export const CHECKPOINT_EVERY_MS = 24 * 3600_000;

export interface AuditSigningKey {
  keyId: string;
  /** PEM (SPKI): what anyone checks a checkpoint with. */
  publicKey: string;
  sign(message: string): string;
}

const keyIdOf = (publicKey: ReturnType<typeof createPublicKey>) =>
  createHash("sha256")
    .update(publicKey.export({ type: "spki", format: "der" }))
    .digest("hex")
    .slice(0, 16);

function signingKeyOf(privatePem: string): AuditSigningKey {
  const privateKey = createPrivateKey(privatePem);
  const publicKey = createPublicKey(privateKey);
  return {
    keyId: keyIdOf(publicKey),
    publicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
    sign: (message) => sign(null, Buffer.from(message), privateKey).toString("base64"),
  };
}

/**
 * The server's own Ed25519 key for checkpoints, made once and sealed in `instance_secrets` (`audit_signing`). Two
 * processes making it at once keep the first one stored.
 */
export async function auditSigningKey(
  db: Database,
  keys: { keyWrapper: KeyWrapper; keyWrappers: KeyWrapper[] },
): Promise<AuditSigningKey> {
  const read = async () => {
    const [row] = await db.select().from(schema.instanceSecrets).where(eq(schema.instanceSecrets.name, SIGNING_SECRET));
    return row ? signingKeyOf(await openSecret(keys.keyWrappers, row, SIGNING_AAD)) : null;
  };
  const kept = await read();
  if (kept) return kept;
  const { privateKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const made = signingKeyOf(pem);
  await db
    .insert(schema.instanceSecrets)
    .values({
      name: SIGNING_SECRET,
      ...(await sealSecret(keys.keyWrapper, pem, SIGNING_AAD)),
      keyHint: made.keyId.slice(-4),
    })
    .onConflictDoNothing();
  return (await read()) ?? made;
}

/** The text a checkpoint signs. */
export const checkpointMessage = (c: { orgId: string; seq: number; hash: string; signedAt: Date }) =>
  `dougbot-audit-checkpoint\n${c.orgId}\n${c.seq}\n${c.hash}\n${c.signedAt.toISOString()}`;

export function checkpointSignatureOk(
  publicKeyPem: string,
  c: { orgId: string; seq: number; hash: string; signedAt: Date; signature: string },
): boolean {
  try {
    return verify(null, Buffer.from(checkpointMessage(c)), publicKeyPem, Buffer.from(c.signature, "base64"));
  } catch {
    return false;
  }
}

export interface AuditCheckpoint {
  orgId: string;
  seq: number;
  hash: string;
  signedAt: string;
  signature: string;
  keyId: string;
  publicKey: string;
}

/**
 * Where a checkpoint goes besides the database (ADR doug-0152, optional): something the server can't rewrite later.
 * `AUDIT_CHECKPOINT_SINK_URL` gives `createWebhookCheckpointSink`; off by default.
 */
export interface AuditCheckpointSink {
  send(checkpoint: AuditCheckpoint): Promise<void>;
}

/** POSTs each checkpoint as JSON to an address (an object-locked bucket's gateway, a mailer, a notary). */
export function createWebhookCheckpointSink(url: string, fetcher: typeof fetch = fetch): AuditCheckpointSink {
  return {
    async send(checkpoint) {
      const res = await fetcher(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(checkpoint),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`audit checkpoint sink answered ${res.status}`);
    },
  };
}

/**
 * Signs the head of every workspace whose chain grew since its last checkpoint and whose last checkpoint is older than
 * `CHECKPOINT_EVERY_MS` (or has none): the workers' `auditCheckpoints` tick. Chains stragglers first. Returns how many
 * it signed.
 */
export async function signCheckpoints(
  db: Database,
  deps: {
    keys: { keyWrapper: KeyWrapper; keyWrappers: KeyWrapper[] };
    sink?: AuditCheckpointSink | null;
    now?: () => Date;
    log?: (line: string, data: Record<string, unknown>) => void;
  },
): Promise<number> {
  await chainEveryBackfill(db);
  const now = deps.now?.() ?? new Date();
  const due = await db.execute<{ org_id: string; seq: string | number; hash: string }>(sql`
    select h.org_id, h.seq, h.hash from (
      select org_id, seq, hash,
        row_number() over (partition by org_id order by seq desc) as rn
      from audit_log where seq is not null
    ) h
    left join (
      select org_id, max(seq) as seq, max(signed_at) as signed_at from audit_checkpoints group by org_id
    ) c on c.org_id = h.org_id
    where h.rn = 1 and (c.seq is null or (c.seq < h.seq and c.signed_at <= ${new Date(now.getTime() - CHECKPOINT_EVERY_MS)}))`);
  const rows = (Array.isArray(due) ? due : (due as { rows: typeof due }).rows) as unknown as {
    org_id: string;
    seq: string | number;
    hash: string;
  }[];
  if (!rows.length) return 0;
  const key = await auditSigningKey(db, deps.keys);
  for (const r of rows) {
    const checkpoint = { orgId: r.org_id, seq: Number(r.seq), hash: r.hash, signedAt: now };
    const signature = key.sign(checkpointMessage(checkpoint));
    await db.insert(schema.auditCheckpoints).values({ ...checkpoint, signature, keyId: key.keyId });
    await deps.sink
      ?.send({ ...checkpoint, signedAt: now.toISOString(), signature, keyId: key.keyId, publicKey: key.publicKey })
      .catch((error) => deps.log?.("audit checkpoint not sent to the sink", { orgId: r.org_id, error }));
  }
  return rows.length;
}

// ── Verifying ─────────────────────────────────────────────────────────────

export type ChainBreakWhy = "missing" | "prev_hash" | "hash";

export interface AuditIntegrity {
  ok: boolean;
  /** Rows checked. */
  checked: number;
  /** Where the walk began: 1 for the whole chain, later for a recent stretch (`recent`). */
  fromSeq: number;
  headSeq: number;
  headHash: string | null;
  firstBreak?: { seq: number; why: ChainBreakWhy };
  /** Each checkpoint in range: whether its signature holds and the chain still has its hash at its place. */
  checkpoints: { seq: number; ok: boolean; signedAt: string }[];
  /** Rows not chained yet (written by an older process; the next tick chains them). */
  unchained: number;
  /** The key checkpoints are checked with (PEM), when this server has one. */
  publicKey: string | null;
}

const VERIFY_BATCH = 2000;

/**
 * How many of the latest rows a check walks unless the whole chain is asked for (docs/adr/doug-0152-auditable-ai-governance.md):
 * a click never walks a long trail synchronously; the daily checkpoints cover what lies before.
 */
export const AUDIT_INTEGRITY_RECENT = 5000;

/**
 * Walks the workspace's chain (or `fromSeq`…`toSeq` of it): each place present, each row's `prev_hash` the hash
 * before it, each hash recomputed. A row deleted leaves a gap (`missing`); one changed fails its hash; the tail cut off
 * fails the checkpoints that signed it. Checkpoints are checked with this server's key (`publicKey` when given).
 */
export async function verifyAuditChain(
  db: Database,
  orgId: string,
  range: { fromSeq?: number; toSeq?: number; recent?: number } = {},
  options: { publicKey?: string | null } = {},
): Promise<AuditIntegrity> {
  const { auditLog } = schema;
  orgId = uuidCase(orgId);
  const head = await auditChainHead(db, orgId);
  const headSeq = head?.seq ?? 0;
  // `recent`: only the last so many rows up to the end of the range (when no start is given).
  const end = Math.min(range.toSeq ?? headSeq, headSeq);
  const fromSeq = Math.max(1, range.fromSeq ?? (range.recent ? end - range.recent + 1 : 1));
  const toSeq = Math.min(range.toSeq ?? headSeq, headSeq);
  let prev = GENESIS_HASH;
  if (fromSeq > 1) {
    const [before] = await db
      .select({ hash: auditLog.hash })
      .from(auditLog)
      .where(and(eq(auditLog.orgId, orgId), eq(auditLog.seq, fromSeq - 1)));
    prev = before?.hash ?? "";
  }
  const hashAt = new Map<number, string>();
  let expected = fromSeq;
  let checked = 0;
  let firstBreak: AuditIntegrity["firstBreak"];
  while (expected <= toSeq && !firstBreak) {
    const rows = await db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.orgId, orgId), gt(auditLog.seq, expected - 1), lte(auditLog.seq, toSeq)))
      .orderBy(asc(auditLog.seq))
      .limit(VERIFY_BATCH);
    if (!rows.length) {
      firstBreak = { seq: expected, why: "missing" };
      break;
    }
    for (const r of rows) {
      const seq = Number(r.seq);
      if (seq !== expected) {
        firstBreak = { seq: expected, why: "missing" };
        break;
      }
      if (r.prevHash !== prev) {
        firstBreak = { seq, why: "prev_hash" };
        break;
      }
      const hash = auditRowHash(fieldsOf({ ...r, seq }), prev);
      if (hash !== r.hash) {
        firstBreak = { seq, why: "hash" };
        break;
      }
      hashAt.set(seq, hash);
      prev = hash;
      expected++;
      checked++;
    }
  }
  const signed = await db
    .select()
    .from(schema.auditCheckpoints)
    .where(eq(schema.auditCheckpoints.orgId, orgId))
    .orderBy(asc(schema.auditCheckpoints.seq));
  const checkpoints = signed
    .filter((c) => c.seq >= fromSeq && (range.toSeq === undefined || c.seq <= range.toSeq))
    .map((c) => {
      const signatureOk = options.publicKey
        ? checkpointSignatureOk(options.publicKey, { ...c, seq: Number(c.seq) })
        : false;
      const at = hashAt.get(Number(c.seq));
      return { seq: Number(c.seq), ok: signatureOk && at === c.hash, signedAt: c.signedAt.toISOString() };
    });
  const [unchained] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(auditLog)
    .where(and(eq(auditLog.orgId, orgId), isNull(auditLog.seq)));
  return {
    ok: !firstBreak && checkpoints.every((c) => c.ok),
    checked,
    fromSeq,
    headSeq,
    headHash: head?.hash ?? null,
    ...(firstBreak ? { firstBreak } : {}),
    checkpoints,
    unchained: unchained?.n ?? 0,
    publicKey: options.publicKey ?? null,
  };
}

// ── Corrections ───────────────────────────────────────────────────────────

/** Which rows an annotation covers: ids between `fromId` and `toId` (both kept), narrowed by `filter`. */
export interface AnnotatedRows {
  fromId: string;
  toId: string;
  filter?: {
    actions?: string[];
    actorTypes?: string[];
    /** `details.reason` starts with it. */
    reasonPrefix?: string;
  };
}

export interface AuditAnnotation {
  id: string;
  at: string;
  note: string;
  /** Its once-per-workspace key, when it has one: the apps say a known correction in the reader's words. */
  key: string | null;
  rows: AnnotatedRows;
  actor: { type: string; id: string | null };
}

/**
 * Appends a correction: one `audit.annotated` row whose note the reader shows on every row it covers. History is never
 * rewritten. `key`, when given, makes it once per workspace (a boot step run again writes nothing).
 */
export async function annotateAudit(
  db: Database,
  input: { orgId: string; actor: AuditEntry["actor"]; note: string; rows: AnnotatedRows; key?: string },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (input.key) {
      await lockAuditChain(tx, input.orgId);
      const [had] = await tx
        .select({ id: schema.auditLog.id })
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.orgId, input.orgId),
            eq(schema.auditLog.action, "audit.annotated"),
            sql`${schema.auditLog.details}->>'key' = ${input.key}`,
          ),
        )
        .limit(1);
      if (had) return false;
    }
    await recordAudit(tx, {
      orgId: input.orgId,
      actor: input.actor,
      action: "audit.annotated",
      target: { type: "audit_rows", id: null },
      details: { note: input.note, rows: input.rows, ...(input.key ? { key: input.key } : {}) },
    });
    return true;
  });
}

/** Whether an annotation covers a row. */
export function annotationCovers(
  a: Pick<AuditAnnotation, "rows">,
  row: { id: string; action: string; actorType: string; details: Record<string, unknown> },
): boolean {
  if (row.id < a.rows.fromId || row.id > a.rows.toId) return false;
  const f = a.rows.filter;
  if (f?.actions?.length && !f.actions.includes(row.action)) return false;
  if (f?.actorTypes?.length && !f.actorTypes.includes(row.actorType)) return false;
  if (f?.reasonPrefix) {
    const reason = row.details.reason;
    if (typeof reason !== "string" || !reason.startsWith(f.reasonPrefix)) return false;
  }
  return true;
}

/** The workspace's annotations, oldest first (few: one per correction). */
export async function auditAnnotations(db: Executor, orgId: string): Promise<AuditAnnotation[]> {
  const rows = await db
    .select()
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.orgId, orgId), eq(schema.auditLog.action, "audit.annotated")))
    .orderBy(asc(schema.auditLog.id));
  return rows.flatMap((r) => {
    const rowsCovered = r.details.rows as AnnotatedRows | undefined;
    if (!rowsCovered?.fromId || !rowsCovered.toId || typeof r.details.note !== "string") return [];
    return [
      {
        id: r.id,
        at: r.createdAt.toISOString(),
        note: r.details.note,
        key: typeof r.details.key === "string" ? r.details.key : null,
        rows: rowsCovered,
        actor: { type: r.actorType, id: r.actorId },
      },
    ];
  });
}

// ── The 2026-11-17 twin loop ──────────────────────────────────────────────

/** The correction written over the twin sync's rows of 2026-11-12…17 (docs/adr/doug-0152-auditable-ai-governance.md). */
export const TWIN_LOOP_NOTE =
  "Correction (2026-12-08): these rows were written by the automatic sync between copies of one agent across workspaces " +
  "(ADR doug-0013), not by the person named. From 2026-11-12 to 2026-11-17 it looped, carrying one custom connection " +
  "back and forth and renaming each copy; on 2026-11-17 a cleanup removed the duplicate copies. The person named only " +
  "owned the agents involved.";

const TWIN_LOOP_FROM = new Date("2026-11-12T00:00:00.000Z");
const TWIN_LOOP_TO = new Date("2026-11-17T05:00:00.000Z");
const CLEANUP_FROM = new Date("2026-11-17T00:00:00.000Z");
const CLEANUP_TO = new Date("2026-11-18T00:00:00.000Z");
const LOOP_ACTIONS = ["connector.carried", "connector.carried_out", "agent.access_changed"];
const CLEANUP_PREFIX = "duplicate copy from the carry loop";
/** The twin loop annotations' key; the cleanup's is this with `:cleanup`. */
export const TWIN_LOOP_KEY = "twin-loop-2026-11-17";

async function twinLoopSpans(db: Executor, orgId: string) {
  const { auditLog } = schema;
  const span = async (where: ReturnType<typeof and>) => {
    const [r] = await db
      .select({
        fromId: sql<string | null>`min(${auditLog.id}::text)`,
        toId: sql<string | null>`max(${auditLog.id}::text)`,
        count: sql<number>`count(*)::int`,
      })
      .from(auditLog)
      .where(where);
    return r?.fromId && r.toId ? { fromId: r.fromId, toId: r.toId, count: r.count } : null;
  };
  const loop = await span(
    and(
      eq(auditLog.orgId, orgId),
      sql`${auditLog.action} in ('connector.carried', 'connector.carried_out', 'agent.access_changed')`,
      eq(auditLog.actorType, "person"),
      sql`${auditLog.createdAt} >= ${TWIN_LOOP_FROM.toISOString()}::timestamptz`,
      sql`${auditLog.createdAt} < ${TWIN_LOOP_TO.toISOString()}::timestamptz`,
    ),
  );
  const cleanup = await span(
    and(
      eq(auditLog.orgId, orgId),
      eq(auditLog.action, "connector.disconnected"),
      sql`${auditLog.details}->>'reason' like ${`${CLEANUP_PREFIX}%`}`,
      sql`${auditLog.createdAt} >= ${CLEANUP_FROM.toISOString()}::timestamptz`,
      sql`${auditLog.createdAt} < ${CLEANUP_TO.toISOString()}::timestamptz`,
    ),
  );
  return { loop, cleanup };
}

/**
 * The one-off boot step: in each workspace holding rows of the 2026-11-17 twin loop, one annotation over them (and one
 * over the cleanup's disconnections). Keyed, so it writes once per workspace. Returns the workspaces annotated.
 */
export async function annotateTwinLoop(db: Database): Promise<number> {
  const orgs = await db
    .selectDistinct({ orgId: schema.auditLog.orgId })
    .from(schema.auditLog)
    .where(
      and(
        sql`${schema.auditLog.action} in ('connector.carried', 'connector.carried_out', 'agent.access_changed', 'connector.disconnected')`,
        sql`${schema.auditLog.createdAt} >= ${TWIN_LOOP_FROM.toISOString()}::timestamptz`,
        sql`${schema.auditLog.createdAt} < ${CLEANUP_TO.toISOString()}::timestamptz`,
      ),
    );
  let annotated = 0;
  for (const { orgId } of orgs) {
    const { loop, cleanup } = await twinLoopSpans(db, orgId);
    const system = { type: "system" as const, id: null };
    let wrote = false;
    if (loop)
      wrote =
        (await annotateAudit(db, {
          orgId,
          actor: system,
          note: TWIN_LOOP_NOTE,
          key: TWIN_LOOP_KEY,
          rows: { fromId: loop.fromId, toId: loop.toId, filter: { actions: LOOP_ACTIONS, actorTypes: ["person"] } },
        })) || wrote;
    if (cleanup)
      wrote =
        (await annotateAudit(db, {
          orgId,
          actor: system,
          note: TWIN_LOOP_NOTE,
          key: `${TWIN_LOOP_KEY}:cleanup`,
          rows: {
            fromId: cleanup.fromId,
            toId: cleanup.toId,
            filter: { actions: ["connector.disconnected"], reasonPrefix: CLEANUP_PREFIX },
          },
        })) || wrote;
    if (wrote) annotated++;
  }
  return annotated;
}

export interface TwinLoopIncident {
  title: string;
  severity: "high";
  occurredFrom: string;
  occurredTo: string;
  cause: string;
  fix: string;
  prevention: string;
  /** The audit rows it touched in this workspace, as spans an incident links to. */
  rows: (AnnotatedRows & { count: number })[];
}

/**
 * The 2026-11-17 twin loop as an incident of this workspace, for part 2's register to file as its first; null where
 * the workspace holds none of its rows.
 */
export async function twinLoopIncident(db: Executor, orgId: string): Promise<TwinLoopIncident | null> {
  const { loop, cleanup } = await twinLoopSpans(db, orgId);
  if (!loop && !cleanup) return null;
  return {
    title: "Agent copy sync looped a connection between workspaces",
    severity: "high",
    occurredFrom: TWIN_LOOP_FROM.toISOString(),
    occurredTo: CLEANUP_TO.toISOString(),
    cause:
      "The sync between copies of one agent (ADR doug-0013) carried a custom connection into each workspace that lacked " +
      "one by its name, and the copy it made was renamed with a suffix, so the next pass found it missing again and " +
      "carried it back. The sync's rows named the agents' owner as the actor.",
    fix:
      "Connections are no longer brought by the sync (ADR doug-0013, addendum 2026-11-19); a cleanup removed the " +
      "duplicate copies on 2026-11-17 and the trail was annotated (docs/adr/doug-0152-auditable-ai-governance.md).",
    prevention:
      "Automatic work writes its audit rows as the system on behalf of the person, enforced in code; bulk changes are one " +
      "operation; the trail is append-only and hash-chained, so a repeat shows at once.",
    rows: [
      ...(loop ? [{ ...loop, filter: { actions: LOOP_ACTIONS, actorTypes: ["person"] } }] : []),
      ...(cleanup
        ? [{ ...cleanup, filter: { actions: ["connector.disconnected"], reasonPrefix: CLEANUP_PREFIX } }]
        : []),
    ],
  };
}
