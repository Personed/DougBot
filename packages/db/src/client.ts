import { sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import type * as schema from "./schema";
import { openSqliteDatabase, sqliteFolder } from "./sqlite";

/**
 * Driver-shaped database handle. Storage is embedded SQLite, accessed through the compatibility
 * layer in this package. Code outside this package should depend on this type, never on a driver.
 */
export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;

/** A transaction handle, accepted wherever a `Database` is, for writes that must commit together. */
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
/** Either the database or an open transaction. */
export type Executor = Database | Transaction;

export interface DatabaseOptions {
  url: string;
  poolMax: number;
}

export interface DatabaseHandle {
  db: Database;
  /** No external database client: embedded SQLite shares this process. */
  client: null;
  /** No LISTEN client: this build uses the in-process pub/sub. */
  listenClient: null;
  /** Applies pending SQLite migrations after checking they match this build. */
  migrate: () => Promise<void>;
  /** Cheap connectivity check for health endpoints. */
  ping: () => Promise<void>;
  close: () => Promise<void>;
}

/** The advisory lock every process takes around its migrations (`DatabaseHandle.migrate`). */
export const MIGRATIONS_LOCK = 4_242_017;

/** The embedded SQLite database of a `sqlite:///file` URL. PostgreSQL servers and PGlite folders are not part of this build. */
export function createDatabase(options: DatabaseOptions): DatabaseHandle {
  const sqliteFile = sqliteFolder(options.url);
  if (!sqliteFile) {
    throw new Error("DATABASE_URL must be sqlite:///<absolute-file>; this build has no PostgreSQL client");
  }
  const handle = openSqliteDatabase(sqliteFile);
  return {
    db: handle.db as Database,
    client: null,
    listenClient: null,
    migrate: handle.migrate,
    ping: handle.ping,
    close: handle.close,
  };
}

/**
 * Creates monthly `messages` partitions for the current month and the next
 * `monthsAhead` (docs/adr/0009). Called on boot and daily by the workers.
 * Returns how many partitions were created.
 */
export async function ensureMessagePartitions(db: Database, monthsAhead = 2): Promise<number> {
  const result = await db.execute(sql`select agenteschat_ensure_message_partitions(${monthsAhead}::int) as created`);
  const rows = rowsOf<{ created: number }>(result);
  return Number(rows[0]?.created ?? 0);
}

/** Rows of a raw `db.execute` result, whatever shape the driver returns. */
export function rowsOf<T>(result: unknown): T[] {
  return (Array.isArray(result) ? result : (result as { rows: T[] }).rows) as T[];
}
