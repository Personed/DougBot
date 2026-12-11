import { index, pgTable, text, timestamp, uuid } from "../sqlite-core";
import { organizations } from "./tenancy";

/**
 * An AI account at its plan's limit with agents stopped on it (ADR doug-0003, addendum 2026-11-27): one row per
 * episode, from the first refusal (or a reading at the limit) until its reset passes, a turn on it goes through or a
 * newer reading has room (`ended_at`). What the alert on its owner's screen and the one notice per episode read.
 * Created by the SQLite baseline (`packages/db/src/client.ts`), not by a numbered migration.
 */
export const aiLimitAlerts = pgTable(
  "ai_limit_alerts",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** The `machine_accounts` row (no foreign key: its key is `(org_id, id)`; a removed account ends it on read). */
    accountId: uuid().notNull(),
    machineId: uuid().notNull(),
    kind: text().notNull(),
    /** Agents whose runs waited on it with nothing to stand in, besides the ones it is set on. */
    agentIds: uuid().array().notNull().default([]),
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** The last refusal or reading at the limit. */
    seenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** When it resets; null: the plan didn't say. */
    until: timestamp({ withTimezone: true }),
    /** When its people heard it (inbox and push), at most once per episode. */
    notifiedAt: timestamp({ withTimezone: true }),
    endedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.orgId, t.accountId)],
);
