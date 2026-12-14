import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "../sqlite-core";
import { agents } from "./agents";
import { organizations } from "./tenancy";

/**
 * What a CLI session was told (docs/adr/doug-0068-agent-as-cli-session.md §3): the system text it started with, sent
 * again unchanged on every turn so its cached prefix stays warm, and each `# ` section of the context as the session
 * knows it now (a hash per heading): a section whose hash differs is sent in the next turn.
 */
export interface CliSessionDelivered {
  system: string;
  sections: Record<string, string>;
}

/**
 * One conversation's long-lived CLI session for one agent (docs/adr/doug-0068-agent-as-cli-session.md §2): the
 * computer brain resumes it instead of rebuilding the conversation. `conversation`: the thread's root, or the channel
 * of a flat conversation. `state`: `live` (a process may hold it on the computer), `unloaded` (idle past
 * `CLI_UNLOAD_IDLE_MS`: the next turn resumes it from disk), `closed` (never resumed again: the computer or account
 * changed, or a person started a new session). `turns` and `reviewed_turns` pace the background review (§6). Created
 * by the SQLite baseline (`packages/db/src/client.ts`).
 */
export const agentCliSessions = pgTable(
  "agent_cli_sessions",
  {
    id: uuid().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    conversation: uuid().notNull(),
    brain: text().notNull(),
    sessionId: text().notNull(),
    replacedFrom: text(),
    machineId: uuid().notNull(),
    accountId: uuid(),
    state: text().$type<"live" | "unloaded" | "closed">().notNull().default("live"),
    delivered: jsonb().$type<CliSessionDelivered | null>(),
    turns: integer().notNull().default(0),
    reviewedTurns: integer().notNull().default(0),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lastTurnAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    unloadedAt: timestamp({ withTimezone: true }),
  },
  (t) => [uniqueIndex().on(t.orgId, t.agentId, t.conversation, t.brain), index().on(t.state, t.lastTurnAt)],
);

/**
 * A CLI session's work, as it happened (docs/adr/doug-0068-agent-as-cli-session.md §9): one row per event of a run's
 * turns (turn started, tool called, steered message read, plan, done, failed, interrupted), numbered per run, never
 * changed. `projectRun` folds them into the run's state; the run's own row and steps are the views the apps read.
 * Created by the SQLite baseline (`packages/db/src/client.ts`).
 */
export const agentWorkEvents = pgTable(
  "agent_work_events",
  {
    id: uuid().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    runId: uuid().notNull(),
    seq: integer().notNull(),
    type: text().notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex().on(t.runId, t.seq), index().on(t.orgId, t.agentId, t.createdAt)],
);

/**
 * Per-session context budget, compaction brake state, pinned model and standing key for computer brains
 * (docs/adr/doug-0093-stable-cli-session.md). Keyed by `brainSessionId` so it works across all computer-brain
 * sessions (both `cli_session`-bound and default), parallel runs (doug-0038) and stand-in accounts without colliding
 * with `agent_cli_sessions`'s per-conversation unique binding. Created by the SQLite baseline (`packages/db/src/client.ts`).
 */
export const brainSessions = pgTable(
  "brain_sessions",
  {
    id: text().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    channelId: uuid().notNull(),
    threadRootId: uuid(),
    provider: text().notNull(),
    machineId: uuid(),
    accountId: uuid(),
    pinnedModel: text(),
    standingKey: text(),
    /** Last single-call context occupancy in tokens; NULL means unknown (never coerced to 0). */
    lastUsedTokens: integer(),
    /** Provider-reported context window in tokens; NULL means unknown (no fixed window assumed). */
    contextWindow: integer(),
    compactionPending: boolean().notNull().default(false),
    /** Optional focus instructions from a manual `/compact` command, cleared after compaction runs. */
    compactionInstructions: text(),
    compactionStoppedReason: text().$type<"ineffective" | "failed" | null>(),
    ineffectiveCompactions: integer().notNull().default(0),
    failedCompactions: integer().notNull().default(0),
    lastCompactedTokens: integer(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId, t.agentId, t.channelId, t.threadRootId)],
);
