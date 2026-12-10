import { sql } from "drizzle-orm";
import { check, date, index, integer, pgTable, primaryKey, text, timestamp, uuid } from "../sqlite-core";

/**
 * DougBot's connector relay (docs/adr/doug-0072-connectors-via-dougbot.md). On the server that runs it
 * (`COMPOSIO_RELAY_SERVE`, dougbot.app): the self-hosted installations that reach Composio through it, the Composio
 * accounts and triggers each one made (so one installation never reads, runs or deletes another's), and what each
 * used per day, which DougBot pays. On every other server: what this installation got from the relay. None of these
 * is a tenant's, so no `org_id`. Created by the SQLite baseline (`packages/db/src/client.ts`), not by a numbered migration.
 */

/** An installation registered at the relay: an id and a secret, of which only the SHA-256 is kept. */
export const composioRelayInstallations = pgTable("composio_relay_installations", {
  id: uuid()
    .primaryKey()
    .$defaultFn(() => Bun.randomUUIDv7()),
  /** SHA-256 (hex) of the installation's secret. */
  secretHash: text().notNull().unique(),
  /** The secret the relay signs the events it forwards with, sealed with this server's key. */
  webhookSecret: text().notNull(),
  /** Where its forwarded events go: its `PUBLIC_URL`, as it last said. */
  publicUrl: text(),
  version: text(),
  /** The calendar month (UTC, `2026-11`) `monthCalls` counts, and its billed calls (tool runs and address reads). */
  month: text(),
  monthCalls: integer().notNull().default(0),
  /** Billed calls since it registered, and Composio accounts it made. */
  calls: integer().notNull().default(0),
  connections: integer().notNull().default(0),
  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  /** Last time it called the relay (moved at most once a minute). */
  lastSeenAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  /** Set by the relay's operator: its requests are refused (`blocked`) from then on and its events dropped. */
  blockedAt: timestamp({ withTimezone: true }),
});

/** A Composio connected account an installation made through the relay: the only one it may use. */
export const composioRelayAccounts = pgTable(
  "composio_relay_accounts",
  {
    connectedAccountId: text().primaryKey(),
    installationId: uuid()
      .notNull()
      .references(() => composioRelayInstallations.id, { onDelete: "cascade" }),
    toolkit: text().notNull(),
    /** The Composio user id it was linked for, namespaced by installation (`relayUserId`). */
    userId: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.installationId)],
);

/** A mail trigger an installation made through the relay. */
export const composioRelayTriggers = pgTable(
  "composio_relay_triggers",
  {
    triggerId: text().primaryKey(),
    installationId: uuid()
      .notNull()
      .references(() => composioRelayInstallations.id, { onDelete: "cascade" }),
    connectedAccountId: text().notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.installationId)],
);

/** What an installation asked of DougBot's Composio project, per UTC day and toolkit: DougBot's cost of it. */
export const composioRelayUsageDays = pgTable(
  "composio_relay_usage_days",
  {
    day: date({ mode: "string" }).notNull(),
    installationId: uuid()
      .notNull()
      .references(() => composioRelayInstallations.id, { onDelete: "cascade" }),
    toolkit: text().notNull(),
    executions: integer().notNull().default(0),
    failures: integer().notNull().default(0),
    /** Connected accounts made (Composio bills each past the free ones). */
    connections: integer().notNull().default(0),
    /** Composio events forwarded to it (trigger deliveries are billed). */
    events: integer().notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.installationId, t.toolkit] })],
);

/** This installation's identity at the connector relay it uses (`COMPOSIO_RELAY_URL`): one row, made on first use. */
export const instanceComposioRelay = pgTable(
  "instance_composio_relay",
  {
    id: integer().primaryKey().default(1),
    /** The relay these credentials are for: another one means registering again. */
    relayUrl: text().notNull(),
    instanceId: text().notNull(),
    /** Its secret and its webhook secret at the relay, sealed with the installation's key. */
    secret: text().notNull(),
    webhookSecret: text().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("instance_composio_relay_one_row", sql`${t.id} = 1`)],
);
