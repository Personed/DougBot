import { resolve } from "node:path";

import { migrationsFolder } from "./legacy-postgres";

export { DRIVE_FILES_SHARED, EGRESS_SHARE_NOTICE, EXTRA_COLUMNS, migrationsFolder } from "./legacy-postgres";

import type { Database } from "../src/client";
import { openSqliteDatabase } from "../src/sqlite";

/**
 * Fresh embedded SQLite database with every migration applied, for tests. The
 * file name keeps the historical import path (`@dougbot/db/testing`) stable;
 * no PostgreSQL or PGlite process is involved.
 */
export async function createTestDatabase(): Promise<{ db: Database; close: () => Promise<void>; pglite?: never }> {
  const handle = openSqliteDatabase(":memory:");
  await handle.migrate();
  const opened = trackOpen();
  let closing: Promise<void> | undefined;
  return {
    db: handle.db,
    close: () => (closing ??= handle.close().finally(() => closed(opened))),
  };
}

/** Open test databases, used by the memory guard to name tests that forget to close one. */
const openDatabases = new Map<symbol, string>();

export function openTestDatabases(): { count: number; where: string[] } {
  return { count: openDatabases.size, where: [...openDatabases.values()].slice(0, 5) };
}

function trackOpen(): symbol {
  const limit = Number(process.env.TEST_MAX_OPEN_DBS ?? 12);
  if (openDatabases.size >= limit) {
    const where = [...openDatabases.values()].slice(0, 5).join("\n  ");
    throw new Error(
      `${openDatabases.size} test databases are open in this process (limit ${limit}, TEST_MAX_OPEN_DBS): a test opens ` +
        `them without closing. Opened at:\n  ${where}`,
    );
  }
  const id = Symbol("test-database");
  const stack = (new Error().stack ?? "")
    .split("\n")
    .filter((line) => line.includes("/test/") && !line.includes("pglite.ts"));
  openDatabases.set(id, stack.slice(0, 3).join(" < ").trim() || "unknown");
  return id;
}

function closed(id: symbol) {
  openDatabases.delete(id);
}

/** Replays one PostgreSQL data migration through the SQLite compatibility layer (migration tests). */
export async function runMigration(db: Database, name: string): Promise<void> {
  const { readdirSync, readFileSync } = await import("node:fs");
  const file = readdirSync(migrationsFolder).find((entry) => entry.endsWith(`_${name}.sql`));
  if (!file) throw new Error(`unknown migration ${name}`);
  const text = readFileSync(resolve(migrationsFolder, file), "utf8");
  const { sql } = await import("../src/index");
  for (const statement of text.split("--> statement-breakpoint")) {
    if (statement.trim()) await db.execute(sql.raw(statement));
  }
}
