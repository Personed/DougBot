import { boolean, index, integer, pgTable, text, timestamp, uuid } from "../sqlite-core";
import { agents } from "./agents";
import { channels } from "./chat";
import { organizations } from "./tenancy";

export type TeamIncidentKind = "failed" | "stalled" | "could_not_start" | "routine_failed";
export type TeamIncidentStatus = "reported" | "retried" | "escalated" | "muted" | "resolved";

/**
 * Automatic team incident reports and recovery tracking (docs/adr/doug-0133-team-incidents.md).
 * Created by the SQLite baseline (`packages/db/src/client.ts`), outside the numbered migrations.
 */
export const teamIncidents = pgTable(
  "team_incidents",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    targetAgentId: uuid()
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    channelId: uuid()
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    threadRootId: uuid(),
    runId: uuid(),
    routineId: uuid(),
    routineRunId: uuid(),
    kind: text().$type<TeamIncidentKind>().notNull(),
    errorCode: text(),
    detail: text().notNull(),
    nonRetryable: boolean().notNull().default(false),
    status: text().$type<TeamIncidentStatus>().notNull().default("reported"),
    wokeRightHand: boolean().notNull().default(false),
    retryCount: integer().notNull().default(0),
    retriedRunId: uuid(),
    incidentChannelId: uuid(),
    incidentThreadId: uuid(),
    accountableUserId: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("team_incidents_org_thread_idx").on(t.orgId, t.channelId, t.threadRootId, t.createdAt),
    index("team_incidents_org_created_idx").on(t.orgId, t.createdAt),
    index("team_incidents_org_run_idx").on(t.orgId, t.runId),
  ],
);

export type TeamIncidentRow = typeof teamIncidents.$inferSelect;
export type NewTeamIncidentRow = typeof teamIncidents.$inferInsert;
