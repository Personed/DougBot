import { boolean, index, integer, jsonb, pgTable, text, timestamp, uuid } from "../sqlite-core";
import { appGrants } from "./apps";
import { users } from "./auth";
import { connectorConnections } from "./connectors";
import { organizations } from "./tenancy";
import { routines } from "./work";

/**
 * MCP events (docs/adr/doug-0159-mcp-events.md). Both tables are made by the SQLite baseline
 * (`packages/db/src/client.ts`), not by a numbered migration.
 */

/** Which notifications of a connected MCP server start a routine, matched as `filter` says. */
export interface McpEventFilter {
  /** Each a path into the notification's `params` ("uri", "data.level") and the value it must equal. */
  equals?: Record<string, string | number | boolean | null>;
  /** Each a path and a piece of text its value must hold (case-insensitive). */
  contains?: Record<string, string>;
}

/**
 * A routine listening to a connected MCP server (an `mcp.event` routine): the notifications of `method` (`*`, a
 * family like `notifications/*`, or one exact method), optionally about one `resource_uri` (subscribed with
 * `resources/subscribe` on connect), filtered by `filter`. A server that keeps no stream open is polled instead:
 * `poll_tool`, a tool of the connection that only reads, every `poll_interval_seconds`, its answer compared with
 * `poll_cursor`. One server's stream is held by one replica at a time (`lease_owner` until `lease_until`).
 */
export const mcpEventSubscriptions = pgTable(
  "mcp_event_subscriptions",
  {
    id: uuid()
      .primaryKey()
      .$defaultFn(() => Bun.randomUUIDv7()),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    connectionId: uuid()
      .notNull()
      .references(() => connectorConnections.id, { onDelete: "cascade" }),
    routineId: uuid()
      .notNull()
      .references(() => routines.id, { onDelete: "cascade" }),
    method: text().notNull().default("*"),
    resourceUri: text(),
    filter: jsonb().$type<McpEventFilter>(),
    pollTool: text(),
    pollIntervalSeconds: integer(),
    pollCursor: text(),
    /** When the poll runs next (a subscription with a `poll_tool`). */
    pollDueAt: timestamp({ withTimezone: true }),
    active: boolean().notNull().default(true),
    /** The last SSE event id the stream read, sent back as `Last-Event-ID` on a reconnect. */
    lastEventId: text(),
    leaseOwner: text(),
    leaseUntil: timestamp({ withTimezone: true }),
    lastConnectedAt: timestamp({ withTimezone: true }),
    lastEventAt: timestamp({ withTimezone: true }),
    /** Our own words for why the stream or the poll failed last; cleared when it works again. */
    lastError: text(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.orgId, t.routineId), index().on(t.connectionId, t.active)],
);

/**
 * A stateful session of an AI app on this server's `/mcp` (ADR 0119 + doug-0159): opened by `initialize` from a
 * client that takes event streams, it holds the resources the app subscribed to and the last event id it read on its
 * `GET /mcp` stream. Only the grant and person that opened it can use it; it ends at `expires_at` (moved on each use)
 * or on `DELETE /mcp`.
 */
export const mcpSessions = pgTable(
  "mcp_sessions",
  {
    id: text().primaryKey(),
    orgId: uuid()
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    grantId: uuid()
      .notNull()
      .references(() => appGrants.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    scopes: jsonb().$type<string[]>().notNull().default([]),
    subscribedUris: jsonb().$type<string[]>().notNull().default([]),
    lastEventId: text(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index().on(t.grantId), index().on(t.expiresAt)],
);
