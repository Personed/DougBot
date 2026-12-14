import { boolean, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "../sqlite-core";
import { agents } from "./agents";
import { users } from "./auth";
import { artifacts } from "./storage";
import { organizations } from "./tenancy";

/**
 * Installable Mini-Apps (docs/adr/doug-0133-mini-apps.md, adapted from OpenMausBot, Apache-2.0):
 * agent-made HTML blocks and pages kept per workspace with version snapshots, removable starters, and
 * isolated per-user app state. Created by the SQLite baseline (`packages/db/src/client.ts`), outside the
 * numbered migrations.
 */

export interface LocalAppManifestRow {
  description?: string;
  uses?: string[];
}

export const localApps = pgTable(
  "local_apps",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    id: text("id").notNull(),
    name: text("name").notNull(),
    icon: text("icon"),
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "set null" }),
    channelId: uuid("channel_id"),
    threadId: uuid("thread_id"),
    artifactId: uuid("artifact_id").references(() => artifacts.id, { onDelete: "set null" }),
    ownerUserId: text("owner_user_id").references(() => users.id, { onDelete: "set null" }),
    sample: boolean("sample").notNull().default(false),
    pinnedRev: integer("pinned_rev"),
    manifest: jsonb("manifest").$type<LocalAppManifestRow>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.id] }),
    index("local_apps_org_updated_idx").on(t.orgId, t.updatedAt),
    index("local_apps_org_artifact_idx").on(t.orgId, t.artifactId),
  ],
);

export const localAppVersions = pgTable(
  "local_app_versions",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    appId: text("app_id").notNull(),
    rev: integer("rev").notNull(),
    html: text("html").notNull(),
    sourceVersion: integer("source_version"),
    uses: jsonb("uses").$type<string[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.appId, t.rev] }),
    foreignKey({
      columns: [t.orgId, t.appId],
      foreignColumns: [localApps.orgId, localApps.id],
    }).onDelete("cascade"),
  ],
);

export const localAppRemovedStarters = pgTable(
  "local_app_removed_starters",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    starterId: text("starter_id").notNull(),
    removedAt: timestamp("removed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.starterId] })],
);

export const localAppStates = pgTable(
  "local_app_states",
  {
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    appId: text("app_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    value: jsonb("value").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.appId, t.userId, t.key] }),
    foreignKey({
      columns: [t.orgId, t.appId],
      foreignColumns: [localApps.orgId, localApps.id],
    }).onDelete("cascade"),
  ],
);
