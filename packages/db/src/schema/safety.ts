import { index, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "../sqlite-core";
import { users } from "./auth";
import { organizations } from "./tenancy";

/**
 * A report of a message, person's or agent's (docs/adr/doug-0120-report-and-block.md): who reported which message and
 * why. One report per person and message. No foreign key to the partitioned `messages`. Created by the SQLite baseline
 * (`packages/db/src/client.ts`), not by a numbered migration.
 */
export const contentReports = pgTable(
  "content_reports",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    channelId: uuid().notNull(),
    messageId: uuid().notNull(),
    /** Who wrote the message (`person` or `agent`) and their id, as it was when reported. */
    authorType: text().notNull(),
    authorId: text(),
    reporterUserId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** A word of the engine's list (`REPORT_REASONS`). */
    reason: text().notNull(),
    note: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex().on(t.orgId, t.reporterUserId, t.messageId), index().on(t.orgId, t.createdAt)],
);

/**
 * A person blocked by another in one workspace (docs/adr/doug-0120-report-and-block.md): no DM either way, and no
 * notification from them to the blocker. Created by the SQLite baseline.
 */
export const userBlocks = pgTable(
  "user_blocks",
  {
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    blockerUserId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blockedUserId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.blockerUserId, t.blockedUserId] }), index().on(t.orgId, t.blockedUserId)],
);
