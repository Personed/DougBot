import { sql } from "drizzle-orm";
import { boolean, check, integer, jsonb, pgTable, text, timestamp, uuid } from "../sqlite-core";
import type { MachineLoadRecord } from "./machines";

/**
 * The usage report's state for the whole installation (ADR 0060 §5): one row, made at the server's
 * first start. Not a tenant's, so no `org_id`.
 */
export const instanceTelemetry = pgTable(
  "instance_telemetry",
  {
    id: integer().primaryKey().default(1),
    /** Random, made once: the only id the report carries. */
    instanceId: uuid().notNull().defaultRandom(),
    /** The installation owner's switch in Settings; `TELEMETRY=off` wins over it. */
    enabled: boolean().notNull().default(true),
    /** When the server last started (the report's uptime). */
    startedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** How busy the server's host got over the last day, as its last sample left it. */
    hostLoad: jsonb().$type<MachineLoadRecord>(),
    /** The last day's samples behind `hostLoad` (epoch ms), so a restarted server keeps its day. */
    hostSamples: jsonb().$type<{ at: number; load: number; memory: number }[]>(),
    /** When the next report is due; kept so a restart neither delays it nor sends it twice in a day. */
    nextReportAt: timestamp({ withTimezone: true }),
    /**
     * Who has the installation's own settings (this switch, the Jev key, ADR 0073): its first account, pinned so
     * the next oldest never inherits them. No foreign key: a deleted owner's id keeps matching nobody.
     */
    ownerUserId: text(),
  },
  (t) => [check("instance_telemetry_one_row", sql`${t.id} = 1`)],
);

/**
 * The newest DougBot server, as this installation last heard it from DougBot's site (docs/adr/doug-0071-outdated-server-notice.md):
 * one row, written by the daily check and read by `GET /me` for owners and administrators. Not a tenant's, so no
 * `org_id`.
 */
export const instanceServerUpdate = pgTable(
  "instance_server_update",
  {
    id: integer().primaryKey().default(1),
    /** When the check last ran, whether it answered or not. */
    checkedAt: timestamp({ withTimezone: true }),
    /** The commit this server ran at that check: a server updated since checks again at once. */
    checkedFor: text(),
    /** The newest server's commit; null until a check answered. */
    latestCommit: text(),
    latestVersion: text(),
    /** When the newest server was built. */
    latestDate: timestamp({ withTimezone: true }),
    /** What it brings, newest first (its changes' first lines). */
    notes: jsonb().$type<string[]>(),
    /** Where the update is explained, and the one command that updates a docker-compose install. */
    guideUrl: text(),
    command: text(),
  },
  (t) => [check("instance_server_update_one_row", sql`${t.id} = 1`)],
);
