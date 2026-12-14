import { foreignKey, index, integer, jsonb, pgTable, text, timestamp, uuid } from "../sqlite-core";
import { agents } from "./agents";
import { organizations } from "./tenancy";

/*
 * The AI system in view (docs/adr/doug-0152-auditable-ai-governance.md, part 2). Created by the SQLite baseline
 * (`packages/db/src/client.ts`), not by a numbered migration. Every row is evidence: a workspace reset keeps them.
 */

/** A deterministic risk tier, from the questionnaire's answers (`scoreImpactAssessment`). */
export type AiRiskTier = "low" | "medium" | "high";

/**
 * One impact assessment of one agent: the fixed questionnaire's answers, the tier they score to, how often it is
 * reviewed and who answered. Never updated: a new assessment is a new row, the latest one is the agent's.
 */
export const aiImpactAssessments = pgTable(
  "ai_impact_assessments",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    /** Question id → yes (true) or no (false), only the questionnaire's ids. */
    answers: jsonb().$type<Record<string, boolean>>().notNull(),
    riskTier: text().$type<AiRiskTier>().notNull(),
    reviewEveryDays: integer().notNull(),
    /** What the agent reached when it was assessed (`reachOf`): a reach past it asks again. */
    reach: jsonb().$type<{ hash: string; classes: string[]; connections: string[] }>().notNull(),
    assessedBy: text().notNull(),
    assessedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
    index().on(t.orgId, t.agentId, t.assessedAt),
  ],
);

export type AccessReviewStatus = "open" | "done" | "cancelled";

/** One access review of a workspace: every agent's grants, kept or cut by a person. */
export const accessReviews = pgTable(
  "access_reviews",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** `2026-Q4` for a quarterly one, else the month it opened (`2026-12`). */
    period: text().notNull(),
    status: text().$type<AccessReviewStatus>().notNull().default("open"),
    openedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    openedBy: text(),
    closedAt: timestamp({ withTimezone: true }),
    closedBy: text(),
  },
  (t) => [index().on(t.orgId, t.openedAt)],
);

/** One grant under review: an agent's scope (on a connection, or built in) and what a person decided. */
export const accessReviewItems = pgTable(
  "access_review_items",
  {
    id: uuid().primaryKey().defaultRandom(),
    reviewId: uuid()
      .notNull()
      .references(() => accessReviews.id, { onDelete: "cascade" }),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    agentId: uuid().notNull(),
    /** Null: a built-in scope. No foreign key: the grant may name a connector, a mailbox or a database. */
    connectionId: uuid(),
    scope: text().notNull(),
    decision: text().$type<"keep" | "cut">(),
    decidedBy: text(),
    decidedAt: timestamp({ withTimezone: true }),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
    index().on(t.reviewId),
    index().on(t.orgId, t.agentId),
  ],
);

export type AiIncidentSeverity = "low" | "medium" | "high" | "critical";
export type AiIncidentStatus = "open" | "mitigated" | "closed";

/** The workspace's AI incident register: what happened, why, what fixed it and what keeps it from happening again. */
export const aiIncidents = pgTable(
  "ai_incidents",
  {
    id: uuid().primaryKey().defaultRandom(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    title: text().notNull(),
    severity: text().$type<AiIncidentSeverity>().notNull(),
    status: text().$type<AiIncidentStatus>().notNull().default("open"),
    cause: text().notNull().default(""),
    fix: text().notNull().default(""),
    prevention: text().notNull().default(""),
    /** A boot step's own incident (`fileTwinLoopIncident`): one per workspace and key. Null: filed by a person. */
    systemKey: text(),
    /** Null: filed by the system. */
    openedBy: text(),
    openedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    closedBy: text(),
    closedAt: timestamp({ withTimezone: true }),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId, t.openedAt)],
);

/** What an incident touched: audit rows, or a bulk operation of the trail (part 1's `operation_id`). */
export const aiIncidentAuditLinks = pgTable(
  "ai_incident_audit_links",
  {
    id: uuid().primaryKey().defaultRandom(),
    incidentId: uuid()
      .notNull()
      .references(() => aiIncidents.id, { onDelete: "cascade" }),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    auditId: uuid(),
    operationId: uuid(),
  },
  (t) => [index().on(t.incidentId)],
);
