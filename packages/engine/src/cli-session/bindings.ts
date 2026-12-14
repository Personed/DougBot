import { and, desc, type Executor, eq, lt, ne, rowsOf, schema, sql } from "@talos/db";
import { queueReviewIfDue } from "./review";

export type AgentCliSession = typeof schema.agentCliSessions.$inferSelect;

/**
 * A conversation bound to its CLI session (docs/adr/doug-0068-agent-as-cli-session.md §2). The computer brain resumes
 * the bound session whatever its age, size or the prompt it started with (§3 sends what changed in the turn); it
 * starts a new one only when the old one can't be resumed: on another computer or account, older than the
 * conversation's last "Nova sessão" (docs/adr/doug-0056-conversation-sessions.md §3), or in use by another run
 * (docs/adr/doug-0038-parallel-work.md).
 */

/** After this long without a turn the binding reads `unloaded`: the runner closed its process, the disk keeps it. */
export const CLI_UNLOAD_IDLE_MS = 15 * 60_000;

const { agentCliSessions, agentRuns, conversationSessions } = schema;

export interface BindingKey {
  orgId: string;
  agentId: string;
  /** The thread's root, or the channel of a flat conversation. */
  conversation: string;
  brain: string;
}

export interface BindingWhere {
  machineId: string;
  accountId: string | null;
  /** The run that asks: its own row never counts as another run using the session. */
  runId: string;
  channelId: string;
  /** When the run was made: a "Nova sessão" after it doesn't close its session. */
  runCreatedAt: Date;
  /**
   * A thread opened on a message the agent answered in the channel: the channel's session, only when a run of that
   * thread's root used it (the conversation goes on in the thread, as `sessionFor` reads it).
   */
  threadRootId?: string;
}

/** The bound session a run may resume now, or null (a new one starts). */
export async function boundSession(
  db: Executor,
  key: BindingKey,
  where: BindingWhere,
): Promise<AgentCliSession | null> {
  const [row] = await db
    .select()
    .from(agentCliSessions)
    .where(
      and(
        eq(agentCliSessions.orgId, key.orgId),
        eq(agentCliSessions.agentId, key.agentId),
        eq(agentCliSessions.conversation, key.conversation),
        eq(agentCliSessions.brain, key.brain),
      ),
    );
  if (!row || row.state === "closed") return null;
  if (row.machineId !== where.machineId || (row.accountId ?? null) !== where.accountId) return null;
  const [blocked] = rowsOf<{ boundary: boolean; busy: boolean }>(
    await db.execute(sql`select
      exists (select 1 from ${conversationSessions} cs
        where cs.org_id = ${key.orgId}::uuid and cs.channel_id = ${where.channelId}::uuid
          and cs.started_at <= ${where.runCreatedAt.toISOString()}::timestamptz
          and cs.started_at > ${row.createdAt.toISOString()}::timestamptz) as boundary,
      exists (select 1 from ${agentRuns} r
        where r.org_id = ${key.orgId}::uuid and r.agent_id = ${key.agentId}::uuid
          and r.brain_session_id = ${row.sessionId} and r.id <> ${where.runId}::uuid
          and (r.work_id is not null or r.status in ('queued', 'running', 'waiting_input', 'waiting_approval'))) as busy`),
  );
  // In use by another run, a waiting one included (a run parked on a card resumes its own session later): this run
  // starts a session of its own at once, never waiting behind it, and two turns never write one session
  // (docs/adr/doug-0152-task-scoped-cards.md).
  if (blocked?.boundary || blocked?.busy) return null;
  if (where.threadRootId) {
    const [used] = rowsOf<{ used: boolean }>(
      await db.execute(sql`select exists (select 1 from ${agentRuns} r
        where r.org_id = ${key.orgId}::uuid and r.agent_id = ${key.agentId}::uuid
          and r.brain_session_id = ${row.sessionId} and r.thread_root_id = ${where.threadRootId}::uuid) as used`),
    );
    if (!used?.used) return null;
  }
  return row;
}

/**
 * Binds the conversation to `sessionId` on its computer and account (made, or moved to a new session: what the old
 * one was told and its turns start over). Returns the binding.
 */
export async function bindSession(
  db: Executor,
  key: BindingKey,
  at: { sessionId: string; machineId: string; accountId: string | null },
  now = new Date(),
): Promise<AgentCliSession> {
  // Track the previous sessionId replaced on this (orgId, agentId, conversation), including across brain switches
  // (docs/adr/doug-0092-history-recall-and-session-handoff.md).
  const [prev] = await db
    .select({ sessionId: agentCliSessions.sessionId })
    .from(agentCliSessions)
    .where(
      and(
        eq(agentCliSessions.orgId, key.orgId),
        eq(agentCliSessions.agentId, key.agentId),
        eq(agentCliSessions.conversation, key.conversation),
        ne(agentCliSessions.sessionId, at.sessionId),
      ),
    )
    .orderBy(desc(agentCliSessions.lastTurnAt))
    .limit(1);
  const previousSessionId = prev?.sessionId ?? null;

  const [row] = await db
    .insert(agentCliSessions)
    .values({
      id: Bun.randomUUIDv7(),
      ...key,
      sessionId: at.sessionId,
      replacedFrom: previousSessionId,
      machineId: at.machineId,
      accountId: at.accountId,
      state: "live",
      createdAt: now,
      lastTurnAt: now,
    })
    .onConflictDoUpdate({
      target: [agentCliSessions.orgId, agentCliSessions.agentId, agentCliSessions.conversation, agentCliSessions.brain],
      set: {
        machineId: at.machineId,
        accountId: at.accountId,
        state: "live",
        unloadedAt: null,
        lastTurnAt: now,
        // A new session forgets what the old one was told and counted, and records which session it replaced.
        replacedFrom: sql`case when ${agentCliSessions.sessionId} = ${at.sessionId} then ${agentCliSessions.replacedFrom} else ${agentCliSessions.sessionId} end`,
        delivered: sql`case when ${agentCliSessions.sessionId} = ${at.sessionId} then ${agentCliSessions.delivered} end`,
        turns: sql`case when ${agentCliSessions.sessionId} = ${at.sessionId} then ${agentCliSessions.turns} else 0 end`,
        reviewedTurns: sql`case when ${agentCliSessions.sessionId} = ${at.sessionId} then ${agentCliSessions.reviewedTurns} else 0 end`,
        createdAt: sql`case when ${agentCliSessions.sessionId} = ${at.sessionId} then ${agentCliSessions.createdAt} else ${now.toISOString()}::timestamptz end`,
        sessionId: at.sessionId,
      },
    })
    .returning();
  if (!row) throw new Error("agent_cli_sessions upsert returned nothing");
  return row;
}

/** The binding of a session the computer runs now (by its id), or null. */
export async function bindingOfSession(
  db: Executor,
  orgId: string,
  agentId: string,
  sessionId: string,
): Promise<AgentCliSession | null> {
  const [row] = await db
    .select()
    .from(agentCliSessions)
    .where(
      and(
        eq(agentCliSessions.orgId, orgId),
        eq(agentCliSessions.agentId, agentId),
        eq(agentCliSessions.sessionId, sessionId),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Replaces an existing bound session in place (e.g. after `session_not_found`, a missing folder, or a mid-run move),
 * recording `replacedFrom` and resetting `delivered` and turn counters so the replacement session receives its full
 * initial context and handoff (docs/adr/doug-0092-history-recall-and-session-handoff.md).
 */
export async function replaceBoundSession(
  db: Executor,
  orgId: string,
  agentId: string,
  oldSessionId: string,
  newSessionId: string,
  at?: { machineId?: string; accountId?: string | null },
  now = new Date(),
): Promise<AgentCliSession | null> {
  if (oldSessionId === newSessionId) return bindingOfSession(db, orgId, agentId, oldSessionId);
  const [row] = await db
    .update(agentCliSessions)
    .set({
      sessionId: newSessionId,
      replacedFrom: oldSessionId,
      ...(at?.machineId !== undefined ? { machineId: at.machineId } : {}),
      ...(at?.accountId !== undefined ? { accountId: at.accountId } : {}),
      state: "live",
      unloadedAt: null,
      delivered: null,
      turns: 0,
      reviewedTurns: 0,
      createdAt: now,
      lastTurnAt: now,
    })
    .where(
      and(
        eq(agentCliSessions.orgId, orgId),
        eq(agentCliSessions.agentId, agentId),
        eq(agentCliSessions.sessionId, oldSessionId),
      ),
    )
    .returning();
  return row ?? null;
}

/** A turn of the session ended (any way): one more turn, live again. */
export async function countTurn(db: Executor, bindingId: string, orgId: string, now = new Date()) {
  const [row] = await db
    .update(agentCliSessions)
    .set({ turns: sql`${agentCliSessions.turns} + 1`, lastTurnAt: now, state: "live", unloadedAt: null })
    .where(and(eq(agentCliSessions.id, bindingId), eq(agentCliSessions.orgId, orgId)))
    .returning();
  return row ?? null;
}

/**
 * Marks bindings idle past `idleMs` as `unloaded` (the workers' `cliSessions` tick): the runner closed their processes
 * on its own idle time, and their next turn resumes from disk. Returns the rows it marked.
 */
export async function unloadIdleSessions(db: Executor, now = new Date(), idleMs = CLI_UNLOAD_IDLE_MS) {
  const rows = await db
    .update(agentCliSessions)
    .set({ state: "unloaded", unloadedAt: now })
    .where(and(eq(agentCliSessions.state, "live"), lt(agentCliSessions.lastTurnAt, new Date(now.getTime() - idleMs))))
    .returning();
  // Gone idle: a review of what it did, when it did enough (§6).
  for (const row of rows) await queueReviewIfDue(db, row, true);
  return rows;
}
