/// <reference path="./sql-modules.d.ts" />
/** Embedded SQLite database: one file, one serialized connection, async transactions. */

import { Database as SQLiteDatabase } from "bun:sqlite";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { sql } from "drizzle-orm";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { SQLiteSelectQueryBuilderBase } from "drizzle-orm/sqlite-core/query-builders/select";
import { drizzle as drizzleSqliteProxy } from "drizzle-orm/sqlite-proxy";
import sqliteBaselineFile from "../migrations-sqlite/0000_sqlite_baseline.sql" with { type: "file" };
import sqliteTenantOwnershipFile from "../migrations-sqlite/0001_whatsapp_tenant_ownership.sql" with { type: "file" };
import sqliteSharedWhatsAppOwnershipFile from "../migrations-sqlite/0002_shared_whatsapp_tenant_ownership.sql" with {
  type: "file",
};
import sqliteDedicatedAgentComputersFile from "../migrations-sqlite/0003_dedicated_agent_computers.sql" with {
  type: "file",
};
import sqliteBlockStateRequestsFile from "../migrations-sqlite/0004_block_state_requests.sql" with { type: "file" };
import sqliteDashboardBlockSourceFile from "../migrations-sqlite/0005_dashboard_block_source.sql" with { type: "file" };
import sqliteDiagramFlowProposalsFile from "../migrations-sqlite/0006_diagram_flow_proposals.sql" with { type: "file" };
import sqliteStoryboardPreviewsFile from "../migrations-sqlite/0007_storyboard_previews.sql" with { type: "file" };
import * as schema from "./schema";
import { executeModifyingCte } from "./sqlite-cte";
import { SQLITE_COMPAT_STATEMENTS } from "./sqlite-extra";
import { clearSqliteLocalSettings, pinSqliteNow, registerSqliteFunctions } from "./sqlite-functions";
import { sqliteParameterRepeat, sqliteParamRotation, translatePostgresSql } from "./sqlite-sql";
import { tracingLogger } from "./trace";

/** The file of a `sqlite:///…` database URL; null for any other URL. */
export function sqliteFolder(url: string): string | null {
  const match = /^sqlite:\/\/\/(.+)$/.exec(url);
  if (!match) return null;
  const file = match[1]!;
  // Windows absolute paths carry their drive letter; a leading slash would make `C:/...` invalid there.
  return /^[A-Za-z]:\//.test(file) ? file : `/${file}`;
}

/** PostgreSQL 0155's procedural connector-account backfill, as set operations for SQLite. */
function runConnectorAccountsBackfill(sqlite: SQLiteDatabase) {
  type Row = {
    id: string;
    org_id: string;
    connector: string;
    label: string;
    tool_prefix: string | null;
    created_at: unknown;
  };
  const rows = sqlite
    .prepare(
      `select id, org_id, connector, label, tool_prefix, created_at from "connector_connections"
       where revoked_at is null order by created_at, id`,
    )
    .all() as Row[];
  const rank = (row: Row) =>
    [row.connector.startsWith("custom:") ? 1 : 0, String(row.created_at ?? ""), row.id] as const;
  const before = (a: Row, b: Row) => {
    const ar = rank(a);
    const br = rank(b);
    return ar[0] < br[0] || (ar[0] === br[0] && (ar[1] < br[1] || (ar[1] === br[1] && ar[2] < br[2])));
  };
  const existsPrefix = sqlite.prepare(
    `select 1 from "connector_connections" where org_id = ? and revoked_at is null and tool_prefix = ? limit 1`,
  );
  const setPrefix = sqlite.prepare(`update "connector_connections" set tool_prefix = ? where id = ?`);
  const scopes = sqlite.prepare(
    `select scope from "agent_scopes" where connection_id = ? and substr(scope, 1, 5) in ('tool:', 'deny:')`,
  );
  const setScope = sqlite.prepare(`update "agent_scopes" set scope = ? where connection_id = ? and scope = ?`);
  for (const row of rows) {
    if (!row.tool_prefix) continue;
    const duplicate = rows.some(
      (other) => other.org_id === row.org_id && other.tool_prefix === row.tool_prefix && before(other, row),
    );
    if (!duplicate) continue;
    let n = 2;
    while (existsPrefix.get(row.org_id, `${row.tool_prefix}_${n}`)) n += 1;
    const old = row.tool_prefix;
    const fresh = `${old}_${n}`;
    setPrefix.run(fresh, row.id);
    row.tool_prefix = fresh;
    for (const grant of scopes.all(row.id) as { scope: string }[]) {
      if (grant.scope.slice(5, 5 + old.length + 1) !== `${old}_`) continue;
      setScope.run(
        `${grant.scope.slice(0, 5)}${`${fresh}${grant.scope.slice(5 + old.length)}`.slice(0, 64)}`,
        row.id,
        grant.scope,
      );
    }
  }
  const existsLabel = sqlite.prepare(
    `select 1 from "connector_connections" where org_id = ? and revoked_at is null and lower(label) = lower(?) limit 1`,
  );
  const setLabel = sqlite.prepare(`update "connector_connections" set label = ? where id = ?`);
  const labelled = sqlite
    .prepare(
      `select id, org_id, connector, label, tool_prefix, created_at from "connector_connections" where revoked_at is null order by created_at, id`,
    )
    .all() as Row[];
  for (const row of labelled) {
    const duplicate = labelled.some(
      (other) =>
        other.org_id === row.org_id && other.label.toLowerCase() === row.label.toLowerCase() && before(other, row),
    );
    if (!duplicate) continue;
    let n = 2;
    while (existsLabel.get(row.org_id, `${row.label} ${n}`)) n += 1;
    row.label = `${row.label} ${n}`;
    setLabel.run(row.label, row.id);
  }
}

/** The database URL of an absolute file path. */
export const sqliteUrl = (file: string) => {
  const normalized = file.replace(/\\/g, "/");
  return `sqlite:///${normalized.startsWith("/") ? normalized.slice(1) : normalized}`;
};

// PostgreSQL locking reads are no-ops on the serialized embedded connection.
if (!(SQLiteSelectQueryBuilderBase.prototype as any).for) {
  (SQLiteSelectQueryBuilderBase.prototype as any).for = function forUpdate() {
    return this;
  };
}

function installSelectDistinctOn(target: any) {
  if (target.selectDistinctOn) return;
  target.selectDistinctOn = function selectDistinctOn(on: unknown[], fields?: unknown) {
    const builder = fields === undefined ? this.select() : this.select(fields);
    const from = builder.from.bind(builder);
    builder.from = (table: unknown) => {
      const query = from(table);
      query.config.distinct = { on };
      return query;
    };
    return builder;
  };
}

export const sqliteMigrationsFolder = resolve(import.meta.dir, "../migrations-sqlite");

class Mutex {
  private tail: Promise<void> = Promise.resolve();

  runExclusive<T>(run: () => Promise<T> | T): Promise<T> {
    const result = this.tail.then(run);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

function canonicalJsonParam(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJsonParam);
  if (
    !value ||
    typeof value !== "object" ||
    value instanceof Date ||
    value instanceof Uint8Array ||
    value instanceof ArrayBuffer
  )
    return value;
  // PostgreSQL jsonb stores object keys ordered by key length, then lexicographically.
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => [key, canonicalJsonParam(item)]),
  );
}

function normalizeParam(value: unknown): unknown {
  if (value === undefined) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return JSON.stringify(canonicalJsonParam(value));
  if (value && typeof value === "object" && !(value instanceof Uint8Array) && !(value instanceof ArrayBuffer)) {
    return JSON.stringify(canonicalJsonParam(value));
  }
  return value;
}

export interface SqliteDatabaseHandle {
  db: any;
  sqlite: SQLiteDatabase;
  migrate: () => Promise<void>;
  ping: () => Promise<void>;
  close: () => Promise<void>;
}

// PostgreSQL's pg_timezone_names includes the IANA database's compatibility aliases. ICU accepts them but
// supportedValuesOf omits most, and a slim container may not ship the zoneinfo files they are read from.
const POSTGRES_TIME_ZONE_ALIASES = [
  "CET",
  "CST6CDT",
  "Cuba",
  "EET",
  "Egypt",
  "Eire",
  "EST",
  "EST5EDT",
  "GB",
  "GB-Eire",
  "GMT",
  "GMT+0",
  "GMT-0",
  "GMT0",
  "Greenwich",
  "Hongkong",
  "HST",
  "Iceland",
  "Iran",
  "Israel",
  "Jamaica",
  "Japan",
  "Kwajalein",
  "Libya",
  "MET",
  "Mexico/BajaNorte",
  "Mexico/BajaSur",
  "MST",
  "MST7MDT",
  "Navajo",
  "NZ",
  "NZ-CHAT",
  "Poland",
  "Portugal",
  "PRC",
  "PST8PDT",
  "ROC",
  "ROK",
  "Singapore",
  "Turkey",
  "UCT",
  "Universal",
  "US/Alaska",
  "US/Aleutian",
  "US/Arizona",
  "US/Central",
  "US/East-Indiana",
  "US/Eastern",
  "US/Hawaii",
  "US/Indiana-Starke",
  "US/Michigan",
  "US/Mountain",
  "US/Pacific",
  "US/Samoa",
  "W-SU",
  "Zulu",
];

let systemZoneNames: string[] | null = null;
function timeZoneNames() {
  if (systemZoneNames) return systemZoneNames;
  const names = new Set(typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []);
  for (const zone of POSTGRES_TIME_ZONE_ALIASES) names.add(zone);
  const walk = (root: string, prefix = "") => {
    let entries: string[] = [];
    try {
      entries = readdirSync(root);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (["posix", "right"].includes(entry)) continue;
      const path = `${root}/${entry}`;
      const name = prefix ? `${prefix}/${entry}` : entry;
      try {
        const stat = lstatSync(path);
        if (stat.isDirectory()) walk(path, name);
        else if ((stat.isFile() || stat.isSymbolicLink()) && /^[A-Z]/.test(name)) {
          try {
            new Intl.DateTimeFormat("en", { timeZone: name });
            names.add(name);
          } catch {}
        }
      } catch {}
    }
  };
  walk("/usr/share/zoneinfo");
  systemZoneNames = [...names];
  return systemZoneNames;
}

type PgCatalogType = { typname: string; typcategory: string; typelem: number };

const PG_TYPES: (PgCatalogType & { oid: number })[] = [
  { oid: 10, typname: "text", typcategory: "S", typelem: 0 },
  { oid: 11, typname: "jsonb", typcategory: "U", typelem: 0 },
  { oid: 12, typname: "_text", typcategory: "A", typelem: 10 },
  { oid: 13, typname: "uuid", typcategory: "U", typelem: 0 },
  { oid: 14, typname: "_uuid", typcategory: "A", typelem: 13 },
  { oid: 15, typname: "integer", typcategory: "N", typelem: 0 },
  { oid: 16, typname: "boolean", typcategory: "B", typelem: 0 },
  { oid: 17, typname: "float8", typcategory: "N", typelem: 0 },
  { oid: 18, typname: "enum", typcategory: "U", typelem: 0 },
  { oid: 19, typname: "date", typcategory: "D", typelem: 0 },
  { oid: 20, typname: "timestamptz", typcategory: "T", typelem: 0 },
];

const schemaColumnTypes = new Map<string, PgCatalogType>();
for (const table of Object.values(schema)) {
  if (!table || typeof table !== "object" || !(table as never)[Symbol.for("drizzle:IsDrizzleTable")]) continue;
  const tableName = (table as never)[Symbol.for("drizzle:Name")] as string;
  const columns = (table as never)[Symbol.for("drizzle:Columns")] as Record<string, any>;
  for (const column of Object.values(columns ?? {})) {
    const marked = column?.config?.__sqlitePgType;
    let type: PgCatalogType | undefined;
    if (marked && typeof marked === "object" && "array" in marked) {
      type =
        marked.array === "uuid"
          ? { typname: "_uuid", typcategory: "A", typelem: 13 }
          : { typname: "_text", typcategory: "A", typelem: 10 };
    } else if (marked === "jsonb") type = { typname: "jsonb", typcategory: "U", typelem: 0 };
    else if (marked === "uuid") type = { typname: "uuid", typcategory: "U", typelem: 0 };
    else if (marked === "boolean") type = { typname: "boolean", typcategory: "B", typelem: 0 };
    else if (marked === "integer") type = { typname: "integer", typcategory: "N", typelem: 0 };
    else if (marked === "float8") type = { typname: "float8", typcategory: "N", typelem: 0 };
    else if (marked === "enum") type = { typname: "enum", typcategory: "U", typelem: 0 };
    else if (marked === "date") type = { typname: "date", typcategory: "D", typelem: 0 };
    else if (marked === "timestamptz") type = { typname: "timestamptz", typcategory: "T", typelem: 0 };
    else if (marked === "text" || column?.columnType === "SQLiteText")
      type = { typname: "text", typcategory: "S", typelem: 0 };
    if (type) schemaColumnTypes.set(`${tableName}.${column.name}`, type);
  }
}

/**
 * Legacy database locations of pre-rebrand installs. `/app/data/dougbot.db` is the sibling case; the
 * `/var/lib/dougbot` forms cover hosts that mounted or kept the old data directory beside the new `/app/data`.
 */
export function legacyDatabaseCandidates(file: string): string[] {
  const dir = dirname(file);
  return [
    join(dir, "dougbot.db"),
    "/var/lib/dougbot",
    "/var/lib/dougbot/dougbot.db",
    "/var/lib/dougbot/talos.db",
    "/var/lib/dougbot/data/dougbot.db",
    "/var/lib/dougbot/data/talos.db",
  ];
}

const regularFile = (path: string) => {
  try {
    return lstatSync(path).isFile();
  } catch {
    return false;
  }
};

function copyLegacyDatabase(legacy: string, file: string) {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(file + suffix, { force: true });
  // Write beside the target and rename only after success: a crash mid-copy must not leave a partial
  // nonempty talos.db that later boots mistake for the migrated database.
  const temporary = `${file}.legacy-copy`;
  for (const suffix of ["", "-wal", "-shm"]) rmSync(temporary + suffix, { force: true });
  // VACUUM INTO is SQLite's consistent online copy: it includes committed WAL contents without copying
  // live -wal/-shm bytes. Physical copying below is the fallback for a read-only mount SQLite can't open.
  try {
    const source = new SQLiteDatabase(legacy, { readonly: true });
    try {
      source.run(`VACUUM INTO '${temporary.replaceAll("'", "''")}'`);
    } finally {
      source.close();
    }
    renameSync(temporary, file);
    return;
  } catch {
    for (const suffix of ["", "-wal", "-shm"]) rmSync(temporary + suffix, { force: true });
    // Continue with the offline file copy. Upgrade mounts stop the old service first, so these bytes are stable.
  }

  const written: string[] = [];
  const place = (from: string, suffix: string) => {
    copyFileSync(from, temporary + suffix);
    written.push(temporary + suffix);
  };
  try {
    // The shared-memory file is transient SQLite state; the database and WAL are the durable bytes.
    for (const suffix of ["", "-wal"]) {
      const from = legacy + suffix;
      if (regularFile(from)) place(from, suffix);
    }
    // Rename the WAL before the main database. If the process dies between them the next boot finds no
    // nonempty target database, removes the incomplete pair and retries the migration.
    if (existsSync(temporary + "-wal")) renameSync(temporary + "-wal", file + "-wal");
    renameSync(temporary, file);
  } catch (error) {
    for (const partial of written) rmSync(partial, { force: true });
    rmSync(file + "-wal", { force: true });
    throw error;
  }
}

/** Messaging and uploaded-file state beside a legacy database. Sandboxes and temporary files are regenerable; these are not. */
// The gateway adopts whatsapp.db itself before opening it; copying that live target here would race its boot.
const LEGACY_STATE_ENTRIES = ["files", "whatsapp_sessions", "whatsapp-sessions"];

function copyMissingTree(from: string, to: string) {
  if (!existsSync(from)) return;
  // Follow a legacy symlink as the install's own storage did while it was in use.
  const source = statSync(from);
  if (source.isDirectory()) {
    if (!existsSync(to)) mkdirSync(to, { recursive: true, mode: source.mode });
    if (!lstatSync(to).isDirectory()) return;
    for (const entry of readdirSync(from)) copyMissingTree(join(from, entry), join(to, entry));
    return;
  }
  // Existing content always wins. A new file is copied beside its name and renamed only when complete,
  // so a crash can't leave a partial file that the retry would mistake for already migrated content.
  if (existsSync(to) || !source.isFile()) return;
  mkdirSync(dirname(to), { recursive: true });
  const temporary = `${to}.legacy-copy`;
  rmSync(temporary, { force: true });
  copyFileSync(from, temporary);
  chmodSync(temporary, source.mode & 0o7777);
  renameSync(temporary, to);
}

function copyLegacyStateEntries(legacy: string, file: string) {
  const fromDir = dirname(legacy);
  const toDir = dirname(file);
  for (const entry of LEGACY_STATE_ENTRIES) copyMissingTree(join(fromDir, entry), join(toDir, entry));
}

/**
 * Adopts an install's pre-rebrand database before SQLite can create an empty one. A sibling file is moved
 * atomically, as before; a file in another legacy mount is copied and left in place, so a failed upgrade can't
 * destroy the only copy. The target is never overwritten.
 */
export function adoptLegacyDatabase(file: string, candidates = legacyDatabaseCandidates(file)) {
  if (file === ":memory:" || basename(file) !== "talos.db") return;
  // A zero-length target is only a leftover of a failed first open, never data. Let a legacy file replace it.
  if (existsSync(file) && lstatSync(file).size !== 0) return;
  mkdirSync(dirname(file), { recursive: true });
  if (existsSync(file)) rmSync(file, { force: true });
  const legacy = candidates.find((candidate) => regularFile(candidate));
  if (!legacy) return;
  console.warn(`[talos] legacy database detected at ${legacy}; migrating it to ${file}`);
  if (dirname(legacy) === dirname(file)) {
    for (const suffix of ["-wal", "-shm"]) {
      if (existsSync(legacy + suffix)) renameSync(legacy + suffix, file + suffix);
    }
    renameSync(legacy, file);
  } else {
    // State first: it is merged without overwriting, so a crash during it is retried with the database.
    copyLegacyStateEntries(legacy, file);
    copyLegacyDatabase(legacy, file);
  }
  console.warn(`[talos] legacy database migration completed successfully: ${legacy} -> ${file}`);
}

/**
 * Opens the embedded database. All statements share one SQLite connection. A transaction holds
 * the connection's mutex from BEGIN to COMMIT; statements outside it wait, while statements in
 * its async context bypass the mutex. This preserves async/await transaction composition over
 * bun:sqlite's otherwise synchronous transaction primitive.
 */
export function openSqliteDatabase(file: string): SqliteDatabaseHandle {
  if (file !== ":memory:") {
    mkdirSync(dirname(file), { recursive: true });
    adoptLegacyDatabase(file);
  }
  const sqlite = new SQLiteDatabase(file, { create: true, readwrite: true });
  sqlite.exec("pragma journal_mode = wal");
  sqlite.exec("pragma foreign_keys = on");
  sqlite.exec("pragma busy_timeout = 5000");
  sqlite.exec("pragma synchronous = normal");
  registerSqliteFunctions(sqlite);
  sqlite.exec("create table if not exists pg_timezone_names (name text primary key)");
  sqlite.exec(
    "create view if not exists pg_tables as select 'public' as schemaname, name as tablename from sqlite_master where type = 'table'",
  );
  const preparedCatalog = sqlite
    .query("select type from sqlite_master where name = 'pg_prepared_statements'")
    .get() as { type?: string } | null;
  if (preparedCatalog?.type === "view") sqlite.exec("drop view pg_prepared_statements");
  if (preparedCatalog?.type === "table") sqlite.exec("drop table pg_prepared_statements");
  sqlite.exec(`create table pg_prepared_statements (
    name text primary key, statement text not null, prepare_time integer not null,
    parameter_types text not null, result_types text not null, from_sql integer not null,
    generic_plans integer not null, custom_plans integer not null
  )`);
  sqlite.exec(`create table if not exists information_schema_tables (
    table_schema text not null, table_name text not null, table_type text not null
  )`);
  sqlite.exec(`create table if not exists information_schema_columns (
    table_schema text not null, table_name text not null, column_name text not null,
    ordinal_position integer not null, data_type text not null, is_nullable text not null
  )`);
  sqlite.exec("create table if not exists pg_namespace (oid integer primary key, nspname text not null)");
  sqlite.exec("insert or ignore into pg_namespace (oid, nspname) values (1, 'public')");
  sqlite.exec(
    "create table if not exists pg_type (oid integer primary key, typname text not null, typcategory text not null, typelem integer not null)",
  );
  sqlite.exec(
    "create table if not exists pg_class (oid integer primary key, relname text not null, relnamespace integer not null, relkind text not null, relispartition integer not null)",
  );
  sqlite.exec(
    "create table if not exists pg_attribute (attrelid integer not null, attname text not null, attnum integer not null, atttypid integer not null, attisdropped integer not null, attgenerated text not null)",
  );
  sqlite.exec(
    "create table if not exists pg_constraint (oid integer primary key, contype text not null, conrelid integer not null, confrelid integer not null, conkey text not null, confkey text not null)",
  );
  const zoneInsert = sqlite.prepare("insert or ignore into pg_timezone_names (name) values (?)");
  for (const zone of timeZoneNames()) zoneInsert.run(zone);

  const internalCatalog = (name: string) =>
    name.startsWith("sqlite_") ||
    name.startsWith("pg_") ||
    name.startsWith("information_schema_") ||
    name === "__drizzle_migrations";
  const refreshInformationSchema = () => {
    sqlite.exec("delete from information_schema_tables");
    sqlite.exec("delete from information_schema_columns");
    const tables = sqlite
      .query("select name, type from sqlite_master where type in ('table', 'view') order by name")
      .all() as { name: string; type: string }[];
    const insertTable = sqlite.prepare("insert into information_schema_tables values ('public', ?, ?)");
    const insertColumn = sqlite.prepare("insert into information_schema_columns values ('public', ?, ?, ?, ?, ?)");
    for (const table of tables) {
      if (internalCatalog(table.name)) continue;
      insertTable.run(table.name, table.type === "view" ? "VIEW" : "BASE TABLE");
      const columns = sqlite.query("select * from pragma_table_info(?)").all(table.name) as {
        cid: number;
        name: string;
        type: string;
        notnull: number;
      }[];
      for (const column of columns)
        insertColumn.run(
          table.name,
          column.name,
          column.cid + 1,
          column.type.toLowerCase(),
          column.notnull ? "NO" : "YES",
        );
    }
    sqlite.exec("delete from pg_type");
    const insertType = sqlite.prepare("insert into pg_type values (?, ?, ?, ?)");
    for (const type of PG_TYPES) insertType.run(type.oid, type.typname, type.typcategory, type.typelem);
    sqlite.exec("delete from pg_class");
    sqlite.exec("delete from pg_attribute");
    sqlite.exec("delete from pg_constraint");
    const insertClass = sqlite.prepare("insert into pg_class values (?, ?, 1, 'r', 0)");
    const insertAttribute = sqlite.prepare("insert into pg_attribute values (?, ?, ?, ?, 0, '')");
    const insertConstraint = sqlite.prepare("insert into pg_constraint values (?, 'f', ?, ?, ?, ?)");
    const tableOids = new Map<string, number>();
    let oid = 1000;
    for (const table of tables.filter((row) => row.type === "table" && !internalCatalog(row.name))) {
      tableOids.set(table.name, oid);
      insertClass.run(oid, table.name);
      oid += 1;
    }
    let constraintOid = 5000;
    for (const [tableName, tableOid] of tableOids) {
      const columns = sqlite.query("select * from pragma_table_info(?)").all(tableName) as {
        cid: number;
        name: string;
      }[];
      for (const column of columns) {
        const type = schemaColumnTypes.get(`${tableName}.${column.name}`) ?? {
          typname: "integer",
          typcategory: "N",
          typelem: 0,
        };
        const typeOid = PG_TYPES.find((row) => row.typname === type.typname)?.oid ?? 15;
        insertAttribute.run(tableOid, column.name, column.cid + 1, typeOid);
      }
      const keys = sqlite.query("select * from pragma_foreign_key_list(?)").all(tableName) as {
        id: number;
        seq: number;
        table: string;
        from: string;
        to: string;
      }[];
      const grouped = new Map<number, typeof keys>();
      for (const key of keys) {
        const rows = grouped.get(key.id) ?? [];
        rows.push(key);
        grouped.set(key.id, rows);
      }
      for (const rows of grouped.values()) {
        const targetOid = tableOids.get(rows[0]?.table ?? "");
        if (!targetOid) continue;
        const ordered = rows.sort((a, b) => a.seq - b.seq);
        insertConstraint.run(
          constraintOid++,
          tableOid,
          targetOid,
          JSON.stringify(ordered.map((row) => (columns.find((column) => column.name === row.from)?.cid ?? 0) + 1)),
          JSON.stringify(ordered.map((row) => row.seq + 1)),
        );
      }
    }
  };

  const mutex = new Mutex();
  const transactionContext = new AsyncLocalStorage<{ transaction: true }>();
  const statements = new Map<string, ReturnType<SQLiteDatabase["prepare"]>>();
  const translations = new Map<string, string>();
  const originals = new Map<string, string>();
  const translateCached = (text: string) => {
    const hit = translations.get(text);
    if (hit !== undefined) return hit;
    const translated = translatePostgresSql(text);
    if (translations.size > 500) {
      const oldest = translations.keys().next().value as string;
      const oldestTranslated = translations.get(oldest);
      translations.delete(oldest);
      if (oldestTranslated) originals.delete(oldestTranslated);
    }
    translations.set(text, translated);
    originals.set(translated, text);
    return translated;
  };
  const recordPrepared = sqlite.prepare(
    "insert or ignore into pg_prepared_statements values (?, ?, ?, '', '', 1, 0, 1)",
  );
  let preparedCount = 0;

  const prepareTranslated = (translated: string) => {
    let statement = statements.get(translated);
    if (!statement) {
      if (statements.size > 500) statements.clear();
      statement = sqlite.prepare(translated);
      statements.set(translated, statement);
      preparedCount += 1;
      recordPrepared.run(`sqlite:${preparedCount}`, originals.get(translated) ?? translated, Date.now());
    }
    return statement;
  };

  const executeDirect = async (text: string, params: unknown[], method: string, objectRows = false) => {
    try {
      return await executePrepared(text, params, method, objectRows);
    } catch (error) {
      if (error instanceof Error) {
        // PostgreSQL-compatible triggers written for the SQLite build carry their SQLSTATE
        // as a `22000: message` prefix because SQLite's RAISE cannot set one. bun:sqlite's
        // code property is read-only, so the coded form is a wrapper around the driver error.
        const sqlstate = /^([0-9A-Z]{5}):\s*/.exec(error.message);
        if (sqlstate) {
          const thrown = new Error(error.message.slice(sqlstate[0].length));
          thrown.name = error.name;
          (thrown as Error & { code?: string }).code = sqlstate[1]!;
          (thrown as Error & { cause?: unknown }).cause = error;
          (thrown as Error & { sqliteSql?: string }).sqliteSql = translateCached(text);
          throw thrown;
        }
        (error as Error & { sqliteSql?: string }).sqliteSql = translateCached(text);
      }
      // Drizzle's PostgreSQL driver reports the statement and every value beside the driver's
      // cause; error reporting depends on that shape to scrub the values. SQLite's driver throws
      // the cause alone, so wrap it the same way here.
      let placeholder = 0;
      const queryText = text.replace(/\?/g, () => `$${++placeholder}`);
      const values = params
        .map((value) => {
          if (value == null) return "null";
          if (value instanceof Date) return value.toISOString();
          if (typeof value === "object") return JSON.stringify(value);
          return String(value);
        })
        .join(",");
      const failed = new Error(`Failed query: ${queryText}\nparams: ${values}`);
      failed.name = "Error";
      (failed as Error & { cause?: unknown }).cause = error;
      (failed as Error & { sqliteSql?: string }).sqliteSql = translateCached(text);
      throw failed;
    }
  };

  const executePrepared = async (text: string, params: unknown[], method: string, objectRows = false) => {
    // PostgreSQL drivers open and close transactions outside Drizzle's query logger; SQLite's
    // transaction control is SQL here, but it is not a round trip the query budgets count.
    if (!/^\s*(?:begin|commit|rollback|savepoint|release)\b/i.test(text))
      tracingLogger.logQuery(text as never, params as never);
    const addColumn =
      /^\s*alter\s+table\s+(?:"([^"]+)"|([a-z_]\w*))\s+add\s+column\s+if\s+not\s+exists\s+(?:"([^"]+)"|([a-z_]\w*))/i.exec(
        text,
      );
    if (addColumn) {
      const table = addColumn[1] ?? addColumn[2];
      const column = addColumn[3] ?? addColumn[4];
      const exists = sqlite.prepare("select 1 from pragma_table_info(?) where name = ?").get(table ?? "", column ?? "");
      if (exists) return method === "get" ? (objectRows ? {} : []) : [];
    }
    const addNowColumn =
      /^\s*alter\s+table\s+((?:"[^"]+")|\w+)\s+add\s+column\s+(?:if\s+not\s+exists\s+)?((?:"[^"]+")|\w+)\s+([\s\S]+?)\s+default\s+now\(\)\s*(?:not\s+null)?\s*;?\s*$/i.exec(
        text,
      );
    if (addNowColumn) {
      // SQLite refuses a non-constant default on ADD COLUMN. Replaying the migration adds the column
      // nullable and gives the rows there the timestamp the PostgreSQL default gave them.
      const [, table, column, type] = addNowColumn;
      await executeDirect(`alter table ${table} add column ${column} ${type}`, [], "run");
      await executeDirect(`update ${table} set ${column} = pg_now() where ${column} is null`, [], "run");
      return method === "get" ? (objectRows ? {} : []) : [];
    }
    if (
      /\binsert\s+into\s+"notifications"/i.test(text) &&
      text.includes("proposal_waiting") &&
      /unnest\s*\(\s*array_agg/i.test(text)
    ) {
      // Migration 0233 uses PostgreSQL's aggregate-scope rules: array_agg belongs to the outer
      // GROUP BY even inside nested unnest subqueries. SQLite has no equivalent, so replay the
      // backfill relationally here.
      const rows = sqlite
        .query(
          `select p.org_id as orgId, coalesce(p.proposed_by_agent_id, p.agent_id) as actorId,
             p.base_hash as baseHash, a.instructions
           from context_proposals p
           join agents a on a.id = p.agent_id and a.archived_at is null and a.deleted_at is null
           where p.status = 'pending' and p.target = 'agent_instructions'
           order by p.org_id, p.created_at, p.id`,
        )
        .all() as { orgId: string; actorId: string | null; baseHash: string; instructions: string | null }[];
      const grouped = new Map<string, { count: number; actors: string[] }>();
      for (const row of rows) {
        const digest = createHash("sha256")
          .update(row.instructions ?? "", "utf8")
          .digest("hex");
        if (row.baseHash !== digest) continue;
        const group = grouped.get(row.orgId) ?? { count: 0, actors: [] };
        group.count += 1;
        if (row.actorId && !group.actors.includes(row.actorId) && group.actors.length < 10)
          group.actors.push(row.actorId);
        grouped.set(row.orgId, group);
      }
      const members = sqlite
        .query("select org_id as orgId, user_id as userId, role from organization_members")
        .all() as {
        orgId: string;
        userId: string;
        role: string;
      }[];
      const memberRoles = sqlite
        .query("select org_id as orgId, user_id as userId, role_id as roleId from organization_member_roles")
        .all() as { orgId: string; userId: string; roleId: string }[];
      const roles = sqlite.query("select org_id as orgId, id, kind, permissions from org_roles").all() as {
        orgId: string;
        id: string;
        kind: string;
        permissions: unknown;
      }[];
      const arrayValue = (value: unknown) => {
        if (Array.isArray(value)) return value;
        if (typeof value !== "string") return [];
        try {
          const parsed = JSON.parse(value);
          return Array.isArray(parsed) ? parsed : [];
        } catch {
          return [];
        }
      };
      const insert = sqlite.prepare(
        `insert into notifications (id, org_id, user_id, kind, waiting, group_key, actors, count)
         values (?, ?, ?, 'proposal_waiting', 1, 'proposals-waiting', ?, ?)`,
      );
      for (const [orgId, group] of grouped) {
        const actors = JSON.stringify(group.actors.map((id) => ({ type: "agent", id })));
        for (const member of members.filter((m) => m.orgId === orgId)) {
          const roleIds = new Set(
            memberRoles.filter((r) => r.orgId === orgId && r.userId === member.userId).map((r) => r.roleId),
          );
          const allowed =
            member.role === "owner" ||
            roles.some(
              (role) =>
                role.orgId === orgId &&
                (role.kind === "everyone" || roleIds.has(role.id)) &&
                arrayValue(role.permissions).some((permission) =>
                  ["review_memory", "administrator"].includes(String(permission)),
                ),
            );
          if (allowed) insert.run(crypto.randomUUID(), orgId, member.userId, actors, group.count);
        }
      }
      return method === "get" ? (objectRows ? {} : []) : [];
    }
    if (/\bdo\s+\$\$/i.test(text) && /table_name\s*=\s*'issue_assignees'/i.test(text)) {
      // ADR 0188's boot migration is an idempotent PL/pgSQL block because the fork's journal could
      // not take the original migration. Replay its body when the table is absent; SQLite's baseline
      // normally already has it.
      const exists = sqlite
        .query("select 1 from sqlite_master where type = 'table' and name = 'issue_assignees'")
        .get();
      if (!exists) {
        await executeDirect(
          `CREATE TABLE "issue_assignees" (
            "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
            "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE cascade,
            "issue_id" uuid NOT NULL REFERENCES "issues"("id") ON DELETE cascade,
            "assignee_type" text NOT NULL,
            "assignee_id" text NOT NULL,
            "position" integer DEFAULT 0 NOT NULL,
            "queue_position" double precision,
            "created_at" timestamp with time zone DEFAULT now() NOT NULL,
            CONSTRAINT "issue_assignees_issueId_assigneeType_assigneeId_unique" UNIQUE("issue_id","assignee_type","assignee_id")
          )`,
          [],
          "run",
        );
        await executeDirect(
          `CREATE INDEX "issue_assignees_org_id_assignee_type_assignee_id_index"
            ON "issue_assignees" USING btree ("org_id","assignee_type","assignee_id")`,
          [],
          "run",
        );
        await executeDirect(
          `INSERT INTO "issue_assignees" ("org_id", "issue_id", "assignee_type", "assignee_id", "position", "queue_position")
          SELECT i."org_id", i."id", i."assignee_type", i."assignee_id", 0, i."queue_position"
          FROM "issues" i
          WHERE i."assignee_id" IS NOT NULL
            AND ((i."assignee_type" = 'agent' AND EXISTS (SELECT 1 FROM "agents" a
                WHERE a."id"::text = i."assignee_id" AND a."org_id" = i."org_id" AND a."archived_at" IS NULL))
              OR (i."assignee_type" = 'person' AND EXISTS (SELECT 1 FROM "organization_members" m
                WHERE m."user_id" = i."assignee_id" AND m."org_id" = i."org_id")))`,
          [],
          "run",
        );
      }
      return method === "get" ? (objectRows ? {} : []) : [];
    }
    // SQLite cannot alter a column's default or nullability, nor run PostgreSQL's anonymous DO blocks.
    // Those replayable legacy migrations only backfill objects the SQLite baseline already has.
    if (/\bdo\s+\$\$/i.test(text) && /foreach\s+candidate\s+in\s+array/i.test(text)) {
      // Legacy migration 0132 names imported agents by hand in PL/pgSQL. SQLite has no anonymous
      // blocks, so replay its deterministic string rules here; a fresh SQLite baseline has no rows
      // this migration ever wrote, while an upgraded database does.
      const accentFrom = "ÀÁÂÃÄÅàáâãäåÇçÈÉÊËèéêëÌÍÎÏìíîïÑñÒÓÔÕÖòóôõöÙÚÛÜùúûüÝýÿ";
      const accentTo = "AAAAAAaaaaaaCcEEEEeeeeIIIIiiiiNnOOOOOoooooUUUUuuuuYyy";
      const unaccent = (value: string) => [...value].map((ch) => accentTo[accentFrom.indexOf(ch)] ?? ch).join("");
      const handleShape = /^agent-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f-]*$/;
      const imported = sqlite
        .query(
          `select g.id, g.org_id as orgId, g.name, g.role, g.instructions from agents g
           where exists (select 1 from import_items i where i.org_id = g.org_id and i.kind = 'agent' and i.target_id = g.id)
           order by g.org_id, g.created_at, g.id`,
        )
        .all() as { id: string; orgId: string; name: string; role: string | null; instructions: string | null }[];
      const update = sqlite.prepare("update agents set handle = ? where id = ?");
      const conflict = sqlite.prepare(
        `select (exists (select 1 from agents where org_id = ? and handle = ? and id <> ?)
          or exists (select 1 from organization_members where org_id = ? and handle = ?)) as taken`,
      );
      for (const agent of imported) {
        const [current] = sqlite.query("select handle from agents where id = ?").all(agent.id) as { handle: string }[];
        if (!current || !handleShape.test(current.handle)) continue;
        const first =
          agent.name.trim().toLowerCase() === "new agent" || /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i.test(agent.name)
            ? ""
            : agent.name;
        const instructions = /^[^.!?\n]*/.exec(agent.instructions ?? "")?.[0] ?? "";
        let base = "";
        for (const candidate of [first, agent.role ?? "", instructions, "New agent"]) {
          base = unaccent(candidate)
            .toLowerCase()
            .replace(/[^a-z0-9]/g, "")
            .slice(0, 32);
          if (base !== "") break;
        }
        if (base.length < 2) base = base.padEnd(2, "0");
        let wanted = base;
        for (let n = 2; ; n += 1) {
          const taken = conflict.get(agent.orgId, wanted, agent.id, agent.orgId, wanted) as { taken: number };
          if (!taken?.taken) break;
          wanted = `${base.slice(0, 31 - String(n).length).replace(/[-_]+$/, "")}-${n}`;
        }
        update.run(wanted, agent.id);
      }
      return method === "get" ? (objectRows ? {} : []) : [];
    }
    if (/^\s*create\s+sequence\s/i.test(text)) {
      return method === "get" ? (objectRows ? {} : []) : [];
    }
    if (/^\s*create\s+function\s+"?canary_json"?/i.test(text)) {
      return method === "get" ? (objectRows ? {} : []) : [];
    }
    if (/^\s*drop\s+function\s+"?connector_connections_fill_tool_prefix"?/i.test(text)) {
      sqlite.exec('drop trigger if exists "connector_connections_fill_tool_prefix"');
      return method === "get" ? (objectRows ? {} : []) : [];
    }
    if (/^\s*create\s+trigger\s+"?connector_connections_fill_tool_prefix"?/i.test(text)) {
      sqlite.exec(`create trigger if not exists "connector_connections_fill_tool_prefix" after insert on "connector_connections"
        when new."tool_prefix" is null
        begin
          update "connector_connections"
          set "tool_prefix" = (
            with recursive base(b) as (
              select case when new."connector" like 'custom:%'
                then coalesce(nullif(substr(trim(regexp_replace(lower(new."label"), '[^a-z0-9]+', '_', 'g'), '_'), 1, 24), ''), 'mcp')
                else new."connector" end
            ), candidates(n, b, p) as (
              select 1, b, b from base
              union all select n + 1, b, b || '_' || (n + 1) from candidates where n < 100
            )
            select p from candidates
            where not exists (
              select 1 from "connector_connections" o
              where o."org_id" = new."org_id" and o."revoked_at" is null and o."tool_prefix" = p and o."id" <> new."id"
            )
            limit 1
          )
          where "id" = new."id";
        end`);
      return method === "get" ? (objectRows ? {} : []) : [];
    }
    if (/\bdo\s+\$\$/i.test(text) && /connector_connections[\s\S]*tool_prefix/i.test(text)) {
      runConnectorAccountsBackfill(sqlite);
      return method === "get" ? (objectRows ? {} : []) : [];
    }
    if (
      /^(?:\s|--[^\n]*\n)*alter\s+table\s+[^\s]+\s+alter\s+column\s+/i.test(text) ||
      /\bdo\s+\$\$/i.test(text) ||
      /^\s*alter\s+type\s+/i.test(text) ||
      /^\s*alter\s+table\s+[^\s]+\s+(?:add|drop)\s+constraint\s+/i.test(text) ||
      /^\s*create\s+or\s+replace\s+(?:function|trigger)\s+/i.test(text)
    ) {
      return method === "get" ? (objectRows ? {} : []) : [];
    }
    const explain = /^\s*explain\s+(?:\([^)]*\)\s*)?([\s\S]+)$/i.exec(text);
    const translated = translateCached(explain?.[1] ?? text);
    if (
      /\binformation_schema_(?:columns|tables)\b|\bpg_(?:class|namespace|attribute|type|constraint)\b/.test(translated)
    )
      refreshInformationSchema();
    const normalized = params.map(normalizeParam);
    const moved = sqliteParamRotation(translated);
    const rotated = moved > 0 ? [...normalized.slice(-moved), ...normalized.slice(0, -moved)] : normalized;
    const repeat = sqliteParameterRepeat(translated);
    const ordered = repeat > 1 ? Array.from({ length: repeat }, () => rotated).flat() : rotated;
    if (explain) {
      const rows = sqlite.prepare(`explain query plan ${translated}`).all(...(ordered as never[])) as {
        detail: string;
      }[];
      if (method === "run") return [];
      if (method === "get") return objectRows ? { "QUERY PLAN": rows[0]?.detail ?? "" } : [rows[0]?.detail ?? ""];
      if (objectRows) return rows.map((row) => ({ "QUERY PLAN": row.detail }));
      return rows.map((row) => [row.detail]);
    }
    const cteRows = executeModifyingCte(sqlite, prepareTranslated, translated, ordered, objectRows);
    if (cteRows) {
      // SQLite executes a data-modifying CTE in pieces, but PostgreSQL catalogs the statement as a whole.
      // Its catalog row is per distinct statement: keyed by content, not by execution.
      const key = createHash("sha256").update(text).digest("hex");
      recordPrepared.run(`sqlite:cte:${key}`, text, Date.now());
      if (method === "run") return [];
      if (method === "get") return objectRows ? (cteRows[0] ?? {}) : (cteRows[0] ?? []);
      return cteRows;
    }
    const statement = prepareTranslated(translated);
    const bound = ordered as never[];
    if (method === "run") {
      statement.run(...bound);
      return [];
    }
    if (objectRows) {
      const rows = statement.all(...bound) as Record<string, unknown>[];
      // PostgreSQL decodes jsonb/array values by column type. SQLite gives the stored text; raw
      // statements carry no type metadata, so object rows decode values that already look like JSON.
      for (const row of rows)
        for (const [key, value] of Object.entries(row)) {
          if (typeof value !== "string" || !["{", "["].includes(value.trim()[0] ?? "")) continue;
          try {
            row[key] = canonicalJsonParam(JSON.parse(value));
          } catch {}
        }
      return rows;
    }
    const rows = statement.values(...bound) as unknown[][];
    if (method === "get") return rows[0] ?? [];
    return rows;
  };

  const executeScheduled = (text: string, params: unknown[], method: string, objectRows = false) => {
    if (transactionContext.getStore()) return executeDirect(text, params, method, objectRows);
    return mutex.runExclusive(async () => {
      const unpinNow = pinSqliteNow(sqlite);
      try {
        return await executeDirect(text, params, method, objectRows);
      } finally {
        unpinNow();
      }
    });
  };

  const db = (drizzleSqliteProxy as any)(
    async (text: string, params: unknown[], method: "all" | "run" | "get" | "values") => {
      const rows = await executeScheduled(text, params, method);
      return { rows };
    },
    undefined,
    { schema, casing: "snake_case", logger: { logQuery() {} } },
  );

  // Emit pg-core's DISTINCT ON spelling for the compatibility method above. The SQLite
  // translator turns that spelling into a row_number() rewrite before preparing the statement.
  const dialect = db.dialect as any;
  const buildSelectQuery = dialect.buildSelectQuery.bind(dialect);
  dialect.buildSelectQuery = (config: any) => {
    const built = buildSelectQuery(config);
    const on = config.distinct && typeof config.distinct === "object" ? config.distinct.on : null;
    if (Array.isArray(on) && on.length > 0) {
      for (let i = 0; i < built.queryChunks.length; i++) {
        const chunk = built.queryChunks[i] as any;
        if (chunk?.constructor?.name === "SQL" && built.queryChunks[i - 1]?.value?.[0] === "select") {
          built.queryChunks[i] = chunk.append(sql` on (${sql.join(on as never[], sql`, `)})`);
          break;
        }
      }
    }
    return built;
  };

  installSelectDistinctOn(db);
  (db as any).__talosSqlite = true;
  Object.defineProperty(db, "__talosSqliteExplain", {
    value: (text: string, params: unknown[]) => {
      const translated = translateCached(text);
      const normalized = params.map(normalizeParam);
      const moved = sqliteParamRotation(translated);
      const rotated = moved > 0 ? [...normalized.slice(-moved), ...normalized.slice(0, -moved)] : normalized;
      const repeat = sqliteParameterRepeat(translated);
      const ordered = repeat > 1 ? Array.from({ length: repeat }, () => rotated).flat() : rotated;
      return sqlite.prepare(`explain query plan ${translated}`).all(...(ordered as never[])) as {
        detail: string;
      }[];
    },
  });

  // sqlite-proxy implements async transactions, but it has no connection-wide exclusion. Wrap it:
  // the transaction itself holds the mutex and nested transactions use savepoints unchanged.
  const session = db.session as any;
  const transaction = session.transaction.bind(session);
  const prepareTransaction = (tx: any) => {
    // pg-core transactions expose `execute`; sqlite-proxy transactions expose only run/all/get/values.
    // Raw statements share the root implementation, which the async context keeps on this same connection.
    tx.execute ??= db.execute;
    installSelectDistinctOn(tx);
    if (!tx.__talosNestedExecute && typeof tx.transaction === "function") {
      const nested = tx.transaction.bind(tx);
      tx.transaction = async (runNested: (nestedTx: unknown) => Promise<unknown>, nestedConfig?: unknown) =>
        nested((nestedTx: any) => runNested(prepareTransaction(nestedTx)), nestedConfig);
      Object.defineProperty(tx, "__talosNestedExecute", { value: true });
    }
    return tx;
  };
  session.transaction = async (run: (tx: unknown) => Promise<unknown>, config?: unknown) => {
    const withExecute = async (tx: any) => run(prepareTransaction(tx));
    if (transactionContext.getStore()) return transaction(withExecute, config);
    return mutex.runExclusive(async () => {
      const unpinNow = pinSqliteNow(sqlite);
      try {
        return await transactionContext.run({ transaction: true }, () => transaction(withExecute, config));
      } finally {
        unpinNow();
        clearSqliteLocalSettings(sqlite);
      }
    });
  };

  db.execute = (query: unknown) => {
    const built = db.dialect.sqlToQuery(typeof query === "string" ? sql.raw(query) : (query as any).getSQL());
    return executeScheduled(built.sql, built.params, "all", true);
  };

  return {
    db,
    sqlite,
    migrate: async () => {
      let migrations: ReturnType<typeof readMigrationFiles>;
      try {
        migrations = readMigrationFiles({ migrationsFolder: sqliteMigrationsFolder });
      } catch {
        const sqliteBaselineSql = readFileSync(sqliteBaselineFile, "utf8");
        const sqliteTenantOwnershipSql = readFileSync(sqliteTenantOwnershipFile, "utf8");
        const sqliteSharedWhatsAppOwnershipSql = readFileSync(sqliteSharedWhatsAppOwnershipFile, "utf8");
        const sqliteDedicatedAgentComputersSql = readFileSync(sqliteDedicatedAgentComputersFile, "utf8");
        const sqliteBlockStateRequestsSql = readFileSync(sqliteBlockStateRequestsFile, "utf8");
        const sqliteDashboardBlockSourceSql = readFileSync(sqliteDashboardBlockSourceFile, "utf8");
        const sqliteDiagramFlowProposalsSql = readFileSync(sqliteDiagramFlowProposalsFile, "utf8");
        const sqliteStoryboardPreviewsSql = readFileSync(sqliteStoryboardPreviewsFile, "utf8");
        migrations = [
          {
            sql: sqliteBaselineSql.split("--> statement-breakpoint"),
            bps: true,
            folderMillis: 1796845126344,
            hash: createHash("sha256").update(sqliteBaselineSql).digest("hex"),
          },
          {
            sql: sqliteTenantOwnershipSql.split("--> statement-breakpoint"),
            bps: true,
            folderMillis: 1797203455559,
            hash: createHash("sha256").update(sqliteTenantOwnershipSql).digest("hex"),
          },
          {
            sql: sqliteSharedWhatsAppOwnershipSql.split("--> statement-breakpoint"),
            bps: true,
            folderMillis: 1797227634285,
            hash: createHash("sha256").update(sqliteSharedWhatsAppOwnershipSql).digest("hex"),
          },
          {
            sql: sqliteDedicatedAgentComputersSql.split("--> statement-breakpoint"),
            bps: true,
            folderMillis: 1797278459150,
            hash: createHash("sha256").update(sqliteDedicatedAgentComputersSql).digest("hex"),
          },
          {
            sql: sqliteBlockStateRequestsSql.split("--> statement-breakpoint"),
            bps: true,
            folderMillis: 1797327976045,
            hash: createHash("sha256").update(sqliteBlockStateRequestsSql).digest("hex"),
          },
          {
            sql: sqliteDashboardBlockSourceSql.split("--> statement-breakpoint"),
            bps: true,
            folderMillis: 1797330782973,
            hash: createHash("sha256").update(sqliteDashboardBlockSourceSql).digest("hex"),
          },
          {
            sql: sqliteDiagramFlowProposalsSql.split("--> statement-breakpoint"),
            bps: true,
            folderMillis: 1797332699252,
            hash: createHash("sha256").update(sqliteDiagramFlowProposalsSql).digest("hex"),
          },
          {
            sql: sqliteStoryboardPreviewsSql.split("--> statement-breakpoint"),
            bps: true,
            folderMillis: 1797381994816,
            hash: createHash("sha256").update(sqliteStoryboardPreviewsSql).digest("hex"),
          },
        ];
      }
      await db.dialect.migrate(migrations, db.session, { migrationsFolder: sqliteMigrationsFolder });
      for (const statement of SQLITE_COMPAT_STATEMENTS) await db.execute(sql.raw(statement));
      // The repair replay is hundreds of one-off DDL statements. Don't let them fill this connection's
      // statement and translation caches ahead of the application's hot queries.
      statements.clear();
      translations.clear();
      originals.clear();
    },
    ping: async () => {
      sqlite.query("select 1").get();
    },
    close: async () => {
      sqlite.close();
    },
  };
}
