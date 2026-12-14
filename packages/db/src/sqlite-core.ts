/**
 * PostgreSQL-shaped schema builders backed by drizzle-orm's SQLite dialect.
 * The fork stores arrays and JSON in SQLite text columns; this shim keeps the
 * existing schema declarations intact while making Drizzle emit SQLite SQL.
 */
import { sql } from "drizzle-orm";
import type * as pgcore from "drizzle-orm/pg-core";
import {
  check as sqliteCheck,
  customType as sqliteCustomType,
  foreignKey as sqliteForeignKey,
  index as sqliteIndex,
  integer as sqliteInteger,
  numeric as sqliteNumeric,
  primaryKey as sqlitePrimaryKey,
  real as sqliteReal,
  sqliteTable,
  text as sqliteText,
  unique as sqliteUnique,
  uniqueIndex as sqliteUniqueIndex,
} from "drizzle-orm/sqlite-core";
import { canonicalJson } from "./sqlite-functions";

export type AnyPgColumn = pgcore.AnyPgColumn;

type Builder = any;

function toSnakeCase(input: string) {
  const words = input.replace(/['\u2019]/g, "").match(/[\da-z]+|[A-Z]+(?![a-z])|[A-Z][\da-z]+/g) ?? [];
  return words.map((word) => word.toLowerCase()).join("_");
}

function parseJsonText(value: unknown) {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

const jsonType = sqliteCustomType<{ data: unknown; driverData: string }>({
  dataType: () => "text",
  toDriver: (value) => JSON.stringify(canonicalJson(value)),
  fromDriver: (value) => canonicalJson(parseJsonText(value)),
});

function arrayType() {
  return sqliteCustomType<{ data: unknown[]; driverData: string }>({
    dataType: () => "text",
    toDriver: (value) => JSON.stringify(value ?? []),
    fromDriver: (value) => {
      const parsed = parseJsonText(value);
      if (Array.isArray(parsed)) return parsed;
      if (typeof parsed === "string" && parsed.startsWith("{") && parsed.endsWith("}")) {
        const inner = parsed.slice(1, -1);
        return inner ? inner.split(",").map((part) => part.replace(/^"|"$/g, "")) : [];
      }
      return [];
    },
  });
}

function markType(builder: any, type: unknown): any {
  builder.__sqlitePgType = type;
  return builder;
}

function patchBuilder(builder: any): any {
  const setName = builder.setName?.bind(builder);
  if (setName && !builder.__sqliteSnakeName) {
    Object.defineProperty(builder, "__sqliteSnakeName", { value: true });
    builder.setName = (name: string) => {
      if (builder.config?.name === "") builder.config.name = toSnakeCase(name);
      else setName(name);
    };
  }
  if (!builder.array) {
    builder.array = (_size?: number) => {
      const array = patchBuilder(arrayType()() as unknown as Builder);
      array.__sqlitePgType = { array: builder.__sqlitePgType ?? "text" };
      return array;
    };
  }
  if (!builder.defaultRandom) {
    builder.defaultRandom = () => builder.default(sql`(gen_random_uuid())`);
  }
  if (!builder.__sqliteDefaultNowPatched) {
    Object.defineProperty(builder, "__sqliteDefaultNowPatched", { value: true });
    // PGlite's clock follows JavaScript's Date in tests; SQLite's julianday('now') does not.
    builder.defaultNow = () => builder.default(sql`(pg_now())`);
  }
  const build = builder.build?.bind(builder);
  if (build && !builder.__sqliteBuildPatched) {
    Object.defineProperty(builder, "__sqliteBuildPatched", { value: true });
    builder.build = (table: unknown) => {
      const column = build(table);
      if (builder.__sqlitePgType) {
        column.__sqlitePgType = builder.__sqlitePgType;
        if (column?.config) column.config.__sqlitePgType = builder.__sqlitePgType;
      }
      if (column?.config?.mode === "timestamp_ms") {
        column.mapToDriverValue = (value: unknown) => {
          if (value instanceof Date) return value.getTime();
          if (typeof value === "number") return value;
          if (typeof value === "string") {
            if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
            const parsed = Date.parse(value);
            if (!Number.isNaN(parsed)) return parsed;
          }
          return Number(value) || 0;
        };
      }
      return column;
    };
  }
  return builder;
}

function firstConfig(args: unknown[]): any {
  return typeof args[0] === "string" ? args[0] : undefined;
}

function call<T>(fn: unknown, ...args: any[]): T {
  return (fn as any)(...args) as T;
}

function textImpl(...args: any[]): any {
  return markType(patchBuilder(call(sqliteText, ...args)), "text");
}

function uuidImpl(...args: any[]): any {
  return markType(
    patchBuilder(
      sqliteCustomType<{ data: string; driverData: string }>({
        dataType: () => "text",
        // PostgreSQL's uuid type canonicalizes upper-case input; SQLite otherwise stores the text as given.
        toDriver: (value) => value.toLowerCase(),
      })(firstConfig(args)) as unknown as Builder,
    ),
    "uuid",
  );
}

function booleanImpl(...args: any[]): any {
  return markType(patchBuilder(call(sqliteInteger, firstConfig(args), { mode: "boolean" })), "boolean");
}

function integerImpl(...args: any[]): any {
  return markType(patchBuilder(call(sqliteInteger, firstConfig(args))), "integer");
}

function smallintImpl(...args: any[]): any {
  return markType(patchBuilder(call(sqliteInteger, firstConfig(args))), "integer");
}

function bigintImpl(...args: any[]): any {
  const config = typeof args[1] === "object" ? args[1] : typeof args[0] === "object" ? args[0] : {};
  if (config?.mode === "bigint") {
    return patchBuilder(call(sqliteNumeric, firstConfig(args), { mode: "bigint" }));
  }
  return markType(patchBuilder(call(sqliteInteger, firstConfig(args))), "integer");
}

function realImpl(...args: any[]): any {
  return markType(patchBuilder(call(sqliteReal, firstConfig(args))), "float8");
}

function doublePrecisionImpl(...args: any[]): any {
  return markType(patchBuilder(call(sqliteReal, firstConfig(args))), "float8");
}

function timestampImpl(...args: any[]): any {
  return markType(patchBuilder(call(sqliteInteger, firstConfig(args), { mode: "timestamp_ms" })), "timestamptz");
}

function dateImpl(...args: any[]): any {
  const config = typeof args[1] === "object" ? args[1] : typeof args[0] === "object" ? args[0] : {};
  if (config?.mode === "string") return markType(patchBuilder(call(sqliteText, firstConfig(args))), "date");
  return markType(
    patchBuilder(
      sqliteCustomType<{ data: Date; driverData: string }>({
        dataType: () => "text",
        toDriver: (value) =>
          (value instanceof Date ? value : new Date(value as unknown as string)).toISOString().slice(0, 10),
        fromDriver: (value) => new Date(`${value}T00:00:00.000Z`),
      })(firstConfig(args)) as unknown as Builder,
    ),
    "date",
  );
}

function jsonbImpl(...args: any[]): any {
  return markType(patchBuilder(jsonType(firstConfig(args)) as unknown as Builder), "jsonb");
}

function vectorImpl(...args: any[]): any {
  const config = typeof args[0] === "object" ? args[0] : typeof args[1] === "object" ? args[1] : {};
  void config;
  return patchBuilder(
    sqliteCustomType<{ data: number[]; driverData: string }>({
      dataType: () => "text",
      toDriver: (value) => JSON.stringify(value),
      fromDriver: (value) => parseJsonText(value),
    })() as unknown as Builder,
  );
}

export const customType = sqliteCustomType as unknown as typeof pgcore.customType;

function pgEnumImpl(_name: string, values: [string, ...string[]]) {
  return Object.assign(
    (columnName?: string) => markType(patchBuilder(call(sqliteText, columnName, { enum: values })), "enum"),
    {
      enumValues: values,
    },
  );
}

function patchIndexBuilder(builder: any): any {
  if (!builder.concurrently) builder.concurrently = () => builder;
  return builder;
}

const inferredIndexNames = new Map<string, number>();

function inferIndexName(columns: any[]) {
  const first = columns.find((column) => column && typeof column === "object" && column.table);
  const tableName = first?.table?.[Symbol.for("drizzle:Name")] ?? "expression";
  const columnNames = columns.map((column) => column?.name ?? "expression");
  const base = `${tableName}_${columnNames.join("_")}_idx`;
  const seen = inferredIndexNames.get(base) ?? 0;
  inferredIndexNames.set(base, seen + 1);
  return seen ? `${base}_${seen + 1}` : base;
}

function wrapIndexFactory(factory: (name?: string) => any) {
  return (name?: string) => {
    let indexName = name;
    const make = () => factory(indexName ?? inferIndexName([]));
    const on = make();
    const originalOn = (on.on as any).bind(on);
    const build = (...columns: any[]) => {
      if (!indexName) indexName = inferIndexName(columns);
      return patchIndexBuilder((factory(indexName).on as any)(...columns));
    };
    on.on = (...columns: any[]) => build(...columns);
    on.using = (_method: string, ...columns: any[]) => build(...columns);
    void originalOn;
    return on;
  };
}

export const index = wrapIndexFactory(sqliteIndex as any) as unknown as typeof pgcore.index;
export const uniqueIndex = wrapIndexFactory(sqliteUniqueIndex as any) as unknown as typeof pgcore.uniqueIndex;

function uniqueImpl(name?: string): any {
  const on = sqliteUnique(name);
  const originalOn = (on.on as any).bind(on);
  on.on = (...columns: any[]) => {
    const builder = (originalOn as any)(...columns);
    builder.nullsNotDistinct = () => builder;
    return builder;
  };
  return on;
}

function pgTableImpl(name: string, columns: Record<string, unknown>, extraConfig?: (table: any) => unknown[]): any {
  const table = call(sqliteTable, name, columns, extraConfig);
  for (const column of Object.values((table as any)[Symbol.for("drizzle:Columns")] ?? {})) {
    if (column && typeof column === "object") {
      if (!(column as any).op) (column as any).op = () => column;
      if (!(column as any).desc) (column as any).desc = () => sql`${column} desc`;
      if (!(column as any).asc) (column as any).asc = () => sql`${column} asc`;
    }
  }
  return table;
}

export const text = textImpl as unknown as typeof pgcore.text;
export const uuid = uuidImpl as unknown as typeof pgcore.uuid;
export const boolean = booleanImpl as unknown as typeof pgcore.boolean;
export const integer = integerImpl as unknown as typeof pgcore.integer;
export const smallint = smallintImpl as unknown as typeof pgcore.smallint;
export const bigint = bigintImpl as unknown as typeof pgcore.bigint;
export const real = realImpl as unknown as typeof pgcore.real;
export const doublePrecision = doublePrecisionImpl as unknown as typeof pgcore.doublePrecision;
export const timestamp = timestampImpl as unknown as typeof pgcore.timestamp;
export const date = dateImpl as unknown as typeof pgcore.date;
export const jsonb = jsonbImpl as unknown as typeof pgcore.jsonb;
export const vector = vectorImpl as unknown as typeof pgcore.vector;
export const pgEnum = pgEnumImpl as unknown as typeof pgcore.pgEnum;
export const unique = uniqueImpl as unknown as typeof pgcore.unique;
export const pgTable = pgTableImpl as unknown as typeof pgcore.pgTable;
export const check = sqliteCheck as unknown as typeof pgcore.check;
export const foreignKey = sqliteForeignKey as unknown as typeof pgcore.foreignKey;
export const primaryKey = sqlitePrimaryKey as unknown as typeof pgcore.primaryKey;
