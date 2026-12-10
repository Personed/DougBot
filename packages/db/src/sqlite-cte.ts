/** Emulates PostgreSQL data-modifying CTEs on SQLite by materializing each CTE in order. */

import type { Database as SQLiteDatabase } from "bun:sqlite";
import { pinSqliteNow } from "./sqlite-functions";

interface CtePart {
  name: string;
  body: string;
}

interface ParsedWith {
  parts: CtePart[];
  main: string;
}

const space = (sql: string, at: number) => {
  while (/\s/.test(sql[at] ?? "")) at++;
  return at;
};

const wordAt = (sql: string, at: number, word: string) =>
  sql.slice(at, at + word.length).toLowerCase() === word && !/[a-z0-9_]/i.test(sql[at + word.length] ?? "");

function scanQuoted(sql: string, at: number) {
  const quote = sql[at]!;
  at++;
  while (at < sql.length) {
    if (sql[at] === quote) {
      if (quote === "'" && sql[at + 1] === "'") {
        at += 2;
        continue;
      }
      return at + 1;
    }
    at++;
  }
  return at;
}

function scanParen(sql: string, at: number) {
  let depth = 0;
  while (at < sql.length) {
    const c = sql[at]!;
    if (c === "'" || c === '"' || c === "`") {
      at = scanQuoted(sql, at);
      continue;
    }
    if (c === "(") depth++;
    if (c === ")") {
      depth--;
      if (depth === 0) return at;
    }
    at++;
  }
  return -1;
}

function countParams(sql: string) {
  let count = 0;
  let at = 0;
  while (at < sql.length) {
    const c = sql[at]!;
    if (c === "'" || c === '"' || c === "`") {
      at = scanQuoted(sql, at);
      continue;
    }
    if (c === "?") count++;
    at++;
  }
  return count;
}

function parseIdentifier(sql: string, at: number) {
  if (sql[at] === '"') {
    const end = sql.indexOf('"', at + 1);
    if (end < 0) return null;
    return { name: sql.slice(at + 1, end), end: end + 1 };
  }
  const match = /^[a-z_][a-z0-9_]*/i.exec(sql.slice(at));
  return match ? { name: match[0], end: at + match[0].length } : null;
}

/** Splits `WITH name AS (…), … <main>` into its CTE bodies and main statement. */
export function parseWith(sqlText: string): ParsedWith | null {
  let at = space(sqlText, 0);
  if (!wordAt(sqlText, at, "with")) return null;
  at = space(sqlText, at + 4);
  if (wordAt(sqlText, at, "recursive")) at = space(sqlText, at + 9);
  const parts: CtePart[] = [];
  for (;;) {
    at = space(sqlText, at);
    const id = parseIdentifier(sqlText, at);
    if (!id) return null;
    at = space(sqlText, id.end);
    if (sqlText[at] === "(") {
      const columnsEnd = scanParen(sqlText, at);
      if (columnsEnd < 0) return null;
      at = space(sqlText, columnsEnd + 1);
    }
    if (!wordAt(sqlText, at, "as")) return null;
    at = space(sqlText, at + 2);
    if (wordAt(sqlText, at, "not")) {
      at = space(sqlText, at + 3);
      if (!wordAt(sqlText, at, "materialized")) return null;
      at = space(sqlText, at + 12);
    } else if (wordAt(sqlText, at, "materialized")) at = space(sqlText, at + 12);
    if (sqlText[at] !== "(") return null;
    const end = scanParen(sqlText, at);
    if (end < 0) return null;
    parts.push({ name: id.name, body: sqlText.slice(at + 1, end) });
    at = space(sqlText, end + 1);
    if (sqlText[at] === ",") {
      at++;
      continue;
    }
    return { parts, main: sqlText.slice(at) };
  }
}

const firstWord = (sql: string) => /^[a-z]+/i.exec(sql.trim())?.[0]?.toLowerCase() ?? "";
const modifying = (sql: string) => ["insert", "update", "delete"].includes(firstWord(sql));

export const hasModifyingCte = (sqlText: string) => {
  const parsed = parseWith(sqlText);
  return parsed !== null && parsed.parts.some((part) => modifying(part.body));
};

function splitTopLevel(sql: string, delimiter = ",") {
  const out: string[] = [];
  let start = 0;
  let at = 0;
  let depth = 0;
  while (at < sql.length) {
    const c = sql[at]!;
    if (c === "'" || c === '"' || c === "`") {
      at = scanQuoted(sql, at);
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === delimiter && depth === 0) {
      out.push(sql.slice(start, at));
      start = at + 1;
    }
    at++;
  }
  out.push(sql.slice(start));
  return out;
}

function returningColumns(body: string) {
  let at = 0;
  let depth = 0;
  let found = -1;
  while (at < body.length) {
    const c = body[at]!;
    if (c === "'" || c === '"' || c === "`") {
      at = scanQuoted(body, at);
      continue;
    }
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0 && wordAt(body, at, "returning")) {
      found = at + 9;
      break;
    }
    at++;
  }
  if (found < 0) return [];
  return splitTopLevel(body.slice(found)).map((expression) => {
    const text = expression.trim();
    const alias = /\s+as\s+"?([a-z0-9_]+)"?\s*$/i.exec(text)?.[1];
    if (alias) return alias;
    const trailing = /[."]([a-z0-9_]+)"?\s*$/i.exec(text)?.[1];
    return trailing ?? text.replaceAll('"', "");
  });
}

function returningTargetTable(body: string) {
  const text = body.trim();
  const insert = /^insert\s+into\s+(?:"([^"]+)"|([a-z_]\w*))/i.exec(text);
  if (insert) return insert[1] ?? insert[2] ?? null;
  const update = /^update\s+(?:"([^"]+)"|([a-z_]\w*))/i.exec(text);
  if (update) return update[1] ?? update[2] ?? null;
  const remove = /^delete\s+from\s+(?:"([^"]+)"|([a-z_]\w*))/i.exec(text);
  return remove?.[1] ?? remove?.[2] ?? null;
}

function expandedReturningColumns(sqlite: SQLiteDatabase, body: string) {
  const columns = returningColumns(body);
  if (!columns.includes("*")) return columns;
  const table = returningTargetTable(body);
  if (!table) return columns.filter((column) => column !== "*");
  const rows = sqlite.prepare("select name from pragma_table_info(?)").all(table) as { name: string }[];
  const expanded: string[] = [];
  for (const column of columns) {
    if (column === "*") expanded.push(...rows.map((row) => row.name));
    else expanded.push(column);
  }
  return expanded;
}

function normalizeStored(value: unknown): unknown {
  if (value === undefined) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return JSON.stringify(value);
  if (value && typeof value === "object" && !(value instanceof Uint8Array) && !(value instanceof ArrayBuffer)) {
    return JSON.stringify(value);
  }
  return value;
}

/**
 * Runs a WITH statement whose CTEs include INSERT/UPDATE/DELETE. PostgreSQL evaluates them against one snapshot;
 * SQLite has no such statement, so each CTE is materialized in order as a temporary table and the main query reads
 * those tables. Temporaries are dropped before returning.
 */
export function executeModifyingCte(
  sqlite: SQLiteDatabase,
  prepareTranslated: (text: string) => ReturnType<SQLiteDatabase["prepare"]>,
  sqlText: string,
  params: unknown[],
  objectRows: boolean,
) {
  const parsed = parseWith(sqlText);
  if (!parsed || !parsed.parts.some((part) => modifying(part.body))) return null;
  const names = parsed.parts.map((part) => part.name);
  const drop = () => {
    for (const name of names) sqlite.exec(`drop table if exists temp."${name.replaceAll('"', '""')}"`);
  };
  drop();
  const unpinNow = pinSqliteNow(sqlite);
  try {
    let used = 0;
    for (const part of parsed.parts) {
      const count = countParams(part.body);
      const bound = params.slice(used, used + count);
      used += count;
      const quoted = `temp."${part.name.replaceAll('"', '""')}"`;
      if (!modifying(part.body)) {
        prepareTranslated(`create temp table "${part.name.replaceAll('"', '""')}" as ${part.body}`).run(
          ...(bound.map(normalizeStored) as never[]),
        );
        continue;
      }
      let rows: Record<string, unknown>[];
      try {
        rows = prepareTranslated(part.body).all(...(bound.map(normalizeStored) as never[])) as Record<
          string,
          unknown
        >[];
      } catch (error) {
        if (error instanceof Error) error.message = `${error.message} (CTE ${part.name})`;
        throw error;
      }
      let columns = rows[0] ? Object.keys(rows[0]) : expandedReturningColumns(sqlite, part.body);
      // PostgreSQL allows a CTE only for its side effect; without RETURNING it exposes no row shape.
      // Materialize a dummy shape so the main statement can still run after the side effect.
      if (columns.length === 0) columns = ["__dougbot_side_effect"];
      const tableSql = `create temp table "${part.name.replaceAll('"', '""')}" (${columns
        .map((column) => `"${column.replaceAll('"', '""')}"`)
        .join(", ")})`;
      sqlite.exec(tableSql);
      if (rows.length) {
        const insert = sqlite.prepare(
          `insert into ${quoted} (${columns.map((column) => `"${column.replaceAll('"', '""')}"`).join(", ")}) values (${columns
            .map(() => "?")
            .join(", ")})`,
        );
        for (const row of rows) insert.run(...(columns.map((column) => normalizeStored(row[column])) as never[]));
      }
    }
    const mainCount = countParams(parsed.main);
    const bound = params.slice(used, used + mainCount).map(normalizeStored) as never[];
    if (used + mainCount !== params.length) {
      throw new Error(`data-modifying CTE parameter count mismatch: ${used + mainCount} of ${params.length}`);
    }
    const statement = prepareTranslated(parsed.main);
    return objectRows ? statement.all(...bound) : statement.values(...bound);
  } finally {
    unpinNow();
    drop();
  }
}
