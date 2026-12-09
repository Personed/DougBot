import { index, pgTable, text, timestamp, uuid } from "../sqlite-core";
import { users } from "./auth";
import { organizations } from "./tenancy";

/**
 * `/reportabug`'s invitations (docs/adr/doug-0064-report-a-bug.md, addendum "by invitation"): a link the operator hands
 * one person, spent the first time a signed-in person opens it, which makes them a member of the bug reports'
 * workspace for good. Only the token's hash is kept. Created by the SQLite baseline (`packages/db/src/client.ts`), not by a
 * numbered migration.
 */
export const bugReportInvites = pgTable(
  "bug_report_invites",
  {
    id: uuid().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** SHA-256 of the link's token, hex. */
    tokenHash: text().notNull().unique(),
    /** Whom the operator meant it for, in their own words. */
    label: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    usedAt: timestamp({ withTimezone: true }),
    usedByUserId: text().references(() => users.id, { onDelete: "set null" }),
    revokedAt: timestamp({ withTimezone: true }),
    /** When the person who used it last opened `/reportabug` (at most every five minutes). */
    lastSeenAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.orgId)],
);
