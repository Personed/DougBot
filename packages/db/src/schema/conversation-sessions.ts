import { index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "../sqlite-core";
import { users } from "./auth";
import { organizations } from "./tenancy";

/** A stretch of an earlier session a reopened one carries on: its messages are in the new one's context again. */
export interface SessionSpan {
  from: string;
  until: string;
  /** Runs held from the session before: their messages inside the stretch are not this one's. */
  skip?: string[];
  /** Runs the stretch's session closed with still at work: their messages after `until` are its own too. */
  late?: string[];
}

/**
 * A conversation's sessions (docs/adr/doug-0056-conversation-sessions.md): "Nova sessão" (the pencil) puts a boundary
 * in a conversation, and an agent's run there reads only what came after it, plus what a reopened session carries
 * (`spans`); its memory, skills and the workspace's context stay. A session runs from its `started_at` to the next
 * one's. `held_run_ids`: the runs at work when it started, which keep going in the session before. Created by
 * the SQLite baseline (`packages/db/src/client.ts`).
 */
export const conversationSessions = pgTable(
  "conversation_sessions",
  {
    id: uuid().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    channelId: uuid().notNull(),
    startedBy: text().references(() => users.id, { onDelete: "set null" }),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** The session this one reopened, if any. */
    continuesId: uuid(),
    spans: jsonb().$type<SessionSpan[]>().notNull().default([]),
    heldRunIds: jsonb().$type<string[]>().notNull().default([]),
  },
  (t) => [index().on(t.orgId, t.channelId, t.startedAt)],
);

/**
 * A tab's name a person chose (docs/adr/doug-0056-conversation-sessions.md, addendum 2026-12-11): a tab is a chain of
 * sessions named by its root (`tab`: the root session's id, or `first` for the conversation's first session), so the
 * name holds while the person goes back and forth. Without one, a tab is named by the first thing said in it. Created
 * by `EXTRA_COLUMNS` (`packages/db/src/client.ts`).
 */
export const conversationSessionNames = pgTable(
  "conversation_session_names",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    channelId: uuid().notNull(),
    tab: text().notNull(),
    title: text().notNull(),
    namedBy: text().references(() => users.id, { onDelete: "set null" }),
    namedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.channelId, t.tab] }), index().on(t.orgId, t.channelId)],
);

/** What a closed session's compaction found (docs/adr/doug-0056-conversation-sessions.md, addendum 2026-11-21). */
export interface SessionDigest {
  decisions: string[];
  openItems: string[];
  facts: string[];
  files: string[];
  /** Who asked what: a person's name and their ask, in a few words. */
  asks: { who: string; what: string }[];
}

/** One piece of knowledge a compaction distilled, kept until it is saved to memory (a retry saves it again). */
export interface SessionDistilled {
  kind: "decision" | "fact" | "preference" | "open_question";
  subject: string;
  content: string;
  confidence: number;
  /** Ids of the messages that support it. */
  sourceIds: string[];
}

/**
 * A closed session compacted into knowledge (docs/adr/doug-0056-conversation-sessions.md, addendum 2026-11-21): one
 * row per boundary that closed a session (`closed_by`, unique: the job that writes it is idempotent), written with the
 * boundary and filled by the `session.compact` job. `session_id` null: the conversation's first session. `status`:
 * `pending` (the job is on it or retries), `done`, `empty` (nothing to compact), `failed` (the job gave up; the session
 * stayed closed anyway). Created by the SQLite baseline.
 */
export const sessionSummaries = pgTable(
  "session_summaries",
  {
    id: uuid().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    channelId: uuid().notNull(),
    sessionId: uuid(),
    closedBy: uuid().notNull(),
    /** The session's own stretch: from its start (null: the conversation's beginning) to the boundary. */
    fromAt: timestamp({ withTimezone: true }),
    untilAt: timestamp({ withTimezone: true }).notNull(),
    status: text().$type<"pending" | "done" | "empty" | "failed">().notNull().default("pending"),
    title: text(),
    summary: text(),
    digest: jsonb().$type<SessionDigest>(),
    /** What it distilled for memory, read again by a retry. */
    distilled: jsonb().$type<SessionDistilled[]>(),
    /** The memory item that holds the summary (kind `thread_summary`, scope `session`). */
    itemId: uuid(),
    /** How many distilled items it saved to memory. */
    items: integer().notNull().default(0),
    lastError: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex().on(t.closedBy), index().on(t.orgId, t.channelId, t.untilAt)],
);
