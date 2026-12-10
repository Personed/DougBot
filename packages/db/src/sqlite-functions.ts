/** SQLite scalar and aggregate functions backing the PostgreSQL compatibility layer. */

import type { Database as SQLiteDatabase } from "bun:sqlite";
import { createHash } from "node:crypto";

function parseJson(value: unknown): unknown {
  if (value == null) return null;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function jsonText(value: unknown) {
  return typeof value === "string" ? value : JSON.stringify(value);
}

export function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (!value || typeof value !== "object") return value;
  // PostgreSQL jsonb object keys come back ordered by key length, then lexicographically.
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => [key, canonicalJson(item)]),
  );
}

function postgresJsonStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(postgresJsonStringify).join(", ")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => `${JSON.stringify(key)}: ${postgresJsonStringify(item)}`)
      .join(", ")}}`;
  }
  return JSON.stringify(value);
}

function canonicalJsonText(value: unknown) {
  if (value == null) return null;
  const parsed = parseJson(value);
  return parsed && typeof parsed === "object" ? postgresJsonStringify(canonicalJson(parsed)) : String(value);
}

function jsonOutput(value: unknown) {
  if (value == null) return null;
  // A JSON string keeps its JSON type through SQL: the text form is quoted, unlike ->>'s text result.
  if (typeof value === "object") return postgresJsonStringify(canonicalJson(value));
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean")
    return JSON.stringify(value);
  return value;
}

function jsonConcat(left: unknown, right: unknown) {
  const a = parseJson(left);
  const b = parseJson(right);
  if (Array.isArray(a) && Array.isArray(b)) return JSON.stringify([...a, ...b]);
  if (Array.isArray(a)) return JSON.stringify([...a, b]);
  if (Array.isArray(b)) return JSON.stringify([a, ...b]);
  if (typeof a === "object" && typeof b === "object" && a && b) return JSON.stringify({ ...a, ...b });
  return String(left) + String(right);
}

function parsePgArrayText(value: string): unknown[] {
  const inner = value.startsWith("{") && value.endsWith("}") ? value.slice(1, -1) : value;
  if (!inner.trim()) return [];
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < inner.length; i++) {
    const c = inner[i]!;
    if (quoted) {
      if (c === "\\" && i + 1 < inner.length) cur += inner[++i];
      else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

function arrayValue(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value == null) return [];
  if (typeof value === "string") {
    const parsed = parseJson(value);
    if (Array.isArray(parsed)) return parsed;
    if (value.startsWith("{") && value.endsWith("}")) return parsePgArrayText(value);
    return [value];
  }
  return [value];
}

function same(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left == null || right == null) return false;
  if (typeof left === "object" || typeof right === "object") return JSON.stringify(left) === JSON.stringify(right);
  return String(left) === String(right);
}

function contains(container: unknown, contained: unknown): boolean {
  const left = parseJson(container);
  const right = parseJson(contained);
  const leftArray = Array.isArray(left);
  const rightArray = Array.isArray(right);
  if (leftArray && rightArray)
    return arrayValue(contained).every((item) => arrayValue(container).some((have) => contains(have, item)));
  if (leftArray) return arrayValue(container).some((item) => same(item, right));
  if (
    left &&
    right &&
    typeof left === "object" &&
    typeof right === "object" &&
    !Array.isArray(left) &&
    !Array.isArray(right)
  ) {
    return Object.entries(right as Record<string, unknown>).every(
      ([key, value]) =>
        key in (left as Record<string, unknown>) && contains((left as Record<string, unknown>)[key], value),
    );
  }
  return same(left, right);
}

function pathParts(path: unknown): string[] {
  if (Array.isArray(path)) return path.map(String);
  if (typeof path !== "string") return [String(path)];
  const parsed = parseJson(path);
  if (Array.isArray(parsed)) return parsed.map(String);
  if (path.startsWith("{")) return parsePgArrayText(path).map(String);
  return path.split(".").filter(Boolean);
}

function jsonAt(value: unknown, keys: unknown[]) {
  let cur = parseJson(value);
  for (const key of keys) {
    if (cur == null) return null;
    cur = parseJson(cur);
    if (Array.isArray(cur)) {
      const index = Number(key);
      cur = cur[index < 0 ? cur.length + index : index];
    } else if (cur && typeof cur === "object") cur = (cur as Record<string, unknown>)[String(key)];
    else return null;
  }
  return cur;
}

function temporalMs(value: unknown): number | null {
  if (value == null) return null;
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string") {
    if (/^-?\d+(?:\.\d+)?$/.test(value)) return Number(value);
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      // JavaScript's Date drops everything past milliseconds; the stored value keeps PostgreSQL's
      // microsecond precision as a fractional millisecond (INTEGER affinity still stores it as REAL).
      const fraction = /\.\d{3}(\d+)(?:Z|[+-]\d\d:?\d\d)?$/.exec(value)?.[1];
      return fraction ? parsed + Number(fraction.padEnd(3, "0")) / 1000 : parsed;
    }
  }
  return Number(value) || 0;
}

function pad(value: number, size = 2) {
  return String(Math.trunc(Math.abs(value))).padStart(size, "0");
}

function formatTimestamp(ms: number, format: unknown) {
  const whole = Math.floor(ms);
  const fraction = ms - whole;
  const date = new Date(whole);
  const millisecond = date.getUTCMilliseconds();
  // A REAL at epoch-millisecond scale cannot carry single microseconds exactly. Quantize them so a
  // timestamp formatted and parsed again lands on the same stored value; hundred-microsecond input still differs.
  const microsecond = Math.min(999999, Math.round((millisecond * 1000 + fraction * 1_000) / 100) * 100);
  const replacements: Record<string, string> = {
    YYYY: pad(date.getUTCFullYear(), 4),
    MM: pad(date.getUTCMonth() + 1),
    DD: pad(date.getUTCDate()),
    HH24: pad(date.getUTCHours()),
    HH12: pad(date.getUTCHours() % 12 || 12),
    HH: pad(date.getUTCHours()),
    MI: pad(date.getUTCMinutes()),
    SS: pad(date.getUTCSeconds()),
    MS: pad(date.getUTCMilliseconds(), 3),
    US: pad(microsecond, 6),
    TZH: "+00",
    TZM: "00",
    AM: date.getUTCHours() < 12 ? "AM" : "PM",
    am: date.getUTCHours() < 12 ? "am" : "pm",
  };
  let out = String(format ?? "");
  // Quoted text in PostgreSQL formats is literal.
  const literals: string[] = [];
  out = out.replace(/"([^"]*)"/g, (_m, text) => {
    literals.push(text);
    return `\uE000${literals.length - 1}\uE000`;
  });
  for (const token of Object.keys(replacements).sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(token, "g"), replacements[token]!);
  }
  return out.replace(/\uE000(\d+)\uE000/g, (_m, i) => literals[Number(i)] ?? "");
}

function partsInZone(ms: number, zone: unknown) {
  const timeZone = String(zone || "UTC");
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(ms));
    const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    return {
      year: Number(map.year),
      month: Number(map.month),
      day: Number(map.day),
      hour: Number(map.hour),
      minute: Number(map.minute),
      second: Number(map.second),
    };
  } catch {
    const d = new Date(ms);
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      second: d.getUTCSeconds(),
    };
  }
}

function postgresRegex(pattern: unknown, flags: unknown) {
  let source = String(pattern ?? "").replace(/\\[mM]/g, "\\b");
  let wide = false;
  source = source.replace(/\\U([0-9a-fA-F]{8})/g, (_m, hex) => {
    wide = true;
    return `\\u{${Number.parseInt(hex, 16).toString(16)}}`;
  });
  const seen = new Set(String(flags ?? "").split(""));
  // PostgreSQL's newline-sensitive ARE option makes anchors see line boundaries; JavaScript's
  // multiline flag is its close equivalent for the patterns the app uses.
  if (/\(\?n\)/.test(source)) {
    source = source.replace(/\(\?n\)/g, "");
    seen.add("m");
  }
  if (wide) seen.add("u");
  return new RegExp(source, [...seen].join(""));
}

function hashText(value: unknown) {
  const text = String(value ?? "");
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash | 0;
}

function parseIntervalText(value: unknown) {
  const text = String(value ?? "0")
    .trim()
    .toLowerCase();
  const units: Record<string, number> = {
    millisecond: 1,
    milliseconds: 1,
    second: 1000,
    seconds: 1000,
    sec: 1000,
    secs: 1000,
    minute: 60_000,
    minutes: 60_000,
    min: 60_000,
    mins: 60_000,
    hour: 3_600_000,
    hours: 3_600_000,
    day: 86_400_000,
    days: 86_400_000,
    week: 604_800_000,
    weeks: 604_800_000,
    month: 2_592_000_000,
    months: 2_592_000_000,
    year: 31_536_000_000,
    years: 31_536_000_000,
  };
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return Number(text) * 1000;
  let total = 0;
  for (const match of text.matchAll(/(-?\d+(?:\.\d+)?)\s*([a-z]+)/g)) {
    total += Number(match[1]) * (units[match[2]!] ?? 0);
  }
  return total;
}

function setJsonPath(targetValue: unknown, pathValue: unknown, replacementValue: unknown, createMissing = true) {
  const target = parseJson(targetValue);
  const path = pathParts(pathValue);
  const replacement = parseJson(replacementValue);
  if (!path.length || target == null || typeof target !== "object") return jsonText(target);
  const root = JSON.parse(JSON.stringify(target));
  let cur: any = root;
  for (let i = 0; i < path.length - 1; i++) {
    const key = path[i]!;
    const nextKey = path[i + 1]!;
    if (cur[key] == null) {
      if (!createMissing) return jsonText(target);
      cur[key] = /^\d+$/.test(nextKey) ? [] : {};
    }
    cur = cur[key];
    if (cur == null || typeof cur !== "object") return jsonText(root);
  }
  cur[path[path.length - 1]!] = replacement;
  return JSON.stringify(root);
}

function stripNulls(value: unknown): unknown {
  const parsed = parseJson(value);
  if (Array.isArray(parsed)) return parsed.map(stripNulls);
  if (parsed && typeof parsed === "object") {
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>)
        .filter(([, value]) => value !== null)
        .map(([key, value]) => [key, stripNulls(value)]),
    );
  }
  return parsed;
}

const sessionSettings = new WeakMap<SQLiteDatabase, Map<string, unknown>>();

/** Clears transaction-local PostgreSQL settings when an outer transaction ends. */
export function clearSqliteLocalSettings(db: SQLiteDatabase) {
  sessionSettings.get(db)?.clear();
}

/** Register every compatibility function on one opened SQLite database. */
const statementClocks = new WeakMap<SQLiteDatabase, number>();
const monotonicClocks = new WeakMap<SQLiteDatabase, number>();

/** PostgreSQL's `now()` is stable for one statement/transaction; SQLite has no such clock, so execution scopes pin it. */
export function pinSqliteNow(db: SQLiteDatabase, at = Date.now()) {
  const previous = statementClocks.get(db);
  statementClocks.set(db, at);
  return () => {
    if (previous === undefined) statementClocks.delete(db);
    else statementClocks.set(db, previous);
  };
}

export function registerSqliteFunctions(db: SQLiteDatabase) {
  const volatileFunctions = new Set([
    "gen_random_uuid",
    "pg_now",
    "pg_now_monotonic",
    "pg_current_date",
    "pg_current_xact_id",
    "nextval",
    "txid_current",
    "pg_current_snapshot",
  ]);
  const jsonValue = (value: unknown) => (typeof value === "string" ? parseJson(value) : value);
  const settings = new Map<string, unknown>();
  sessionSettings.set(db, settings);

  const fn = (name: string, implementation: (...args: any[]) => unknown, options?: Record<string, unknown>) =>
    (db as any).function(
      name,
      { deterministic: !volatileFunctions.has(name), ...(options ?? {}) },
      implementation as never,
    );

  fn("agenteschat_ensure_message_partitions", () => 0, { varargs: true });

  fn("gen_random_uuid", () => crypto.randomUUID());
  fn("pg_now", () => statementClocks.get(db) ?? Date.now());
  fn("pg_now_monotonic", () => {
    // SQLite's own clock is millisecond-shaped; rows inserted in one millisecond still need
    // PostgreSQL timestamp ordering. Keep the sub-millisecond part monotonic on this connection.
    const at = Math.max(Date.now(), (monotonicClocks.get(db) ?? 0) + 0.001);
    monotonicClocks.set(db, at);
    return at;
  });
  fn("pg_current_date", () => new Date().toISOString().slice(0, 10));
  fn("pg_timestamp", (value) => temporalMs(value));
  fn("pg_interval_ms", parseIntervalText);
  fn(
    "pg_make_interval_named",
    (...args: any[]) => {
      let total = 0;
      for (let i = 0; i < args.length; i += 2) total += Number(args[i + 1] ?? 0) * parseIntervalText(`1 ${args[i]}`);
      return total;
    },
    { varargs: true },
  );
  fn(
    "make_interval",
    (...args: any[]) => {
      const [years = 0, months = 0, weeks = 0, days = 0, hours = 0, mins = 0, secs = 0] = args;
      return (
        Number(years) * 31_536_000_000 +
        Number(months) * 2_592_000_000 +
        Number(weeks) * 604_800_000 +
        Number(days) * 86_400_000 +
        Number(hours) * 3_600_000 +
        Number(mins) * 60_000 +
        Number(secs) * 1000
      );
    },
    { varargs: true },
  );
  fn("pg_extract", (field, value) => {
    const ms = temporalMs(value);
    if (ms === null) return null;
    const d = new Date(ms);
    switch (String(field).toLowerCase()) {
      case "epoch":
        return ms / 1000;
      case "hour":
        return d.getUTCHours();
      case "minute":
        return d.getUTCMinutes();
      case "second":
        return d.getUTCSeconds() + d.getUTCMilliseconds() / 1000;
      case "day":
        return d.getUTCDate();
      case "month":
        return d.getUTCMonth() + 1;
      case "year":
        return d.getUTCFullYear();
      case "dow":
        return d.getUTCDay();
      case "isodow":
        return d.getUTCDay() || 7;
      case "milliseconds":
        return d.getUTCMilliseconds();
      default:
        return null;
    }
  });
  fn("pg_at_time_zone", (value, zone) => {
    const ms = temporalMs(value);
    if (ms === null) return null;
    const p = partsInZone(ms, zone);
    const milliseconds = ((ms % 1000) + 1000) % 1000;
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0) + milliseconds;
  });
  fn("date_trunc", (unit, value) => {
    const ms = temporalMs(value);
    if (ms === null) return null;
    const d = new Date(ms);
    const part = String(unit).toLowerCase();
    const truncate = (multiplier: number) => Math.floor(ms / multiplier) * multiplier;
    if (part === "milliseconds" || part === "millisecond") return truncate(1);
    if (part === "seconds" || part === "second") return truncate(1000);
    if (part === "minutes" || part === "minute") return truncate(60_000);
    if (part === "hours" || part === "hour") return truncate(3_600_000);
    if (part === "days" || part === "day") return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    if (part === "weeks" || part === "week") {
      const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
      return day - ((new Date(day).getUTCDay() + 6) % 7) * 86_400_000;
    }
    if (part === "months" || part === "month") return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
    if (part === "years" || part === "year") return Date.UTC(d.getUTCFullYear(), 0, 1);
    return ms;
  });
  fn("date_bin", (step, value, origin) => {
    const width = Number(step) || parseIntervalText(step) || 1;
    const at = temporalMs(value);
    const base = temporalMs(origin);
    if (at === null || base === null) return null;
    return Math.floor((at - base) / width) * width + base;
  });
  fn("pg_uuid", (value) => {
    if (value == null) return null;
    const text = String(value).toLowerCase();
    if (/^[0-9a-f]{32}$/.test(text))
      return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`;
    return text;
  });
  fn("pg_date", (value) => {
    const ms = temporalMs(value);
    return ms === null ? null : new Date(ms).toISOString().slice(0, 10);
  });
  fn("to_char", (value, format) => {
    const ms = temporalMs(value);
    return ms === null ? null : formatTimestamp(ms, format);
  });

  fn("pg_array_build", (...args) => JSON.stringify(args), { varargs: true });
  fn("pg_array_json", (value) => JSON.stringify(arrayValue(value)));
  fn("pg_in_array", (value, array) => (arrayValue(array).some((item) => same(item, value)) ? 1 : 0));
  const sequences = new Map<string, number>();
  fn("nextval", (name) => {
    const key = String(name);
    const value = (sequences.get(key) ?? 0) + 1;
    sequences.set(key, value);
    return value;
  });
  const canaryValue = (value: unknown, path: string, keep: string[]): unknown => {
    if (keep.includes(path)) return value;
    if (typeof value === "string") {
      if (
        /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z)$/.test(
          value,
        )
      )
        return value;
      return path;
    }
    if (Array.isArray(value)) return value.map((item) => canaryValue(item, path, keep));
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([key, item]) => [
          key,
          canaryValue(item, `${path}.${key}`, keep),
        ]),
      );
    }
    return value;
  };
  fn("canary_json", (value, path, keep) =>
    JSON.stringify(canaryValue(parseJson(value), String(path), arrayValue(keep).map(String))),
  );
  fn("cardinality", (value) => arrayValue(value).length);
  fn("pg_array_overlap", (left, right) =>
    arrayValue(left).some((item) => arrayValue(right).some((other) => same(item, other))) ? 1 : 0,
  );
  fn("array_append", (array, value) => JSON.stringify([...arrayValue(array), value]));
  fn("array_prepend", (value, array) => JSON.stringify([value, ...arrayValue(array)]));
  fn("array_remove", (array, value) => JSON.stringify(arrayValue(array).filter((item) => !same(item, value))));
  fn("array_cat", (left, right) => JSON.stringify([...arrayValue(left), ...arrayValue(right)]));
  fn("cardinality", (array) => arrayValue(array).length);
  fn("array_length", (array) => arrayValue(array).length, { varargs: true });
  fn(
    "string_to_array",
    (value, delimiter) =>
      JSON.stringify(
        String(value ?? "")
          .split(String(delimiter ?? ""))
          .filter((part) => part !== ""),
      ),
    { varargs: true },
  );
  const vectorPair = (left: unknown, right: unknown) => {
    const a = arrayValue(left).map(Number);
    const b = arrayValue(right).map(Number);
    return a.length && a.length === b.length ? ([a, b] as const) : null;
  };
  fn("pg_vector_distance", (left, right) => {
    const pair = vectorPair(left, right);
    if (!pair) return null;
    const [a, b] = pair;
    return Math.sqrt(a.reduce((sum, value, i) => sum + (value - b[i]!) ** 2, 0));
  });
  fn("pg_vector_cosine_distance", (left, right) => {
    const pair = vectorPair(left, right);
    if (!pair) return null;
    const [a, b] = pair;
    let dot = 0;
    let aa = 0;
    let bb = 0;
    for (let i = 0; i < a.length; i++) {
      dot += a[i]! * b[i]!;
      aa += a[i]! * a[i]!;
      bb += b[i]! * b[i]!;
    }
    return aa && bb ? 1 - dot / Math.sqrt(aa * bb) : 1;
  });

  fn("pg_json_get", (value, key) => jsonOutput(jsonAt(value, [key])));
  fn("pg_boolean_json_text", (value) => {
    const parsed = parseJson(value);
    if (parsed === true || parsed === 1 || parsed === "true" || parsed === "t") return "true";
    if (parsed === false || parsed === 0 || parsed === "false" || parsed === "f") return "false";
    return null;
  });
  fn("pg_boolean", (value) => {
    const parsed = parseJson(value);
    if (parsed === true || parsed === 1 || parsed === "true" || parsed === "t") return 1;
    if (parsed === false || parsed === 0 || parsed === "false" || parsed === "f") return 0;
    return value == null ? null : 0;
  });
  fn("pg_json_text", (value, key) => {
    const got = jsonAt(value, [key]);
    return got == null ? null : typeof got === "object" ? postgresJsonStringify(canonicalJson(got)) : String(got);
  });
  fn("pg_json_path", (value, path) => jsonOutput(jsonAt(value, pathParts(path))));
  fn("pg_json_path_text", (value, path) => {
    const got = jsonAt(value, pathParts(path));
    return got == null ? null : typeof got === "object" ? postgresJsonStringify(canonicalJson(got)) : String(got);
  });
  fn("pg_json_or_array_contains", (left, right) => (contains(left, right) ? 1 : 0));
  // PostgreSQL's jsonb_each/jsonb_array_elements values are jsonb. SQLite's json_each unwraps scalars
  // and reports booleans as numbers; this rebuilds the jsonb text for comparisons and aggregation.
  fn("pg_jsonb_each_value", (type, value) => {
    if (type === "null") return "null";
    if (type === "true") return "true";
    if (type === "false") return "false";
    if (type === "integer" || type === "real") return String(value);
    if (type === "object" || type === "array") return postgresJsonStringify(canonicalJson(parseJson(value)));
    return JSON.stringify(value == null ? null : String(value));
  });
  fn("pg_json_key", (value, key) => {
    const parsed = parseJson(value);
    if (Array.isArray(parsed)) return parsed.some((item) => same(item, key)) ? 1 : 0;
    return parsed && typeof parsed === "object" && String(key) in parsed ? 1 : 0;
  });
  fn("jsonb_exists", (value, key) => {
    const parsed = parseJson(value);
    if (Array.isArray(parsed)) return parsed.some((item) => same(item, key)) ? 1 : 0;
    return parsed && typeof parsed === "object" && String(key) in parsed ? 1 : 0;
  });
  fn("pg_json_any_key", (value, keys) =>
    arrayValue(keys).some((key) => {
      const parsed = parseJson(value);
      if (Array.isArray(parsed)) return parsed.some((item) => same(item, key));
      return parsed && typeof parsed === "object" && String(key) in parsed;
    })
      ? 1
      : 0,
  );
  fn("pg_json_all_keys", (value, keys) =>
    arrayValue(keys).every((key) => {
      const parsed = parseJson(value);
      if (Array.isArray(parsed)) return parsed.some((item) => same(item, key));
      return parsed && typeof parsed === "object" && String(key) in parsed;
    })
      ? 1
      : 0,
  );
  fn("pg_json_remove", (value, key) => {
    const parsed = parseJson(value);
    if (Array.isArray(parsed)) {
      if (typeof key === "number" || /^-?\d+$/.test(String(key ?? ""))) {
        const out = [...parsed];
        const index = Number(key);
        out.splice(index < 0 ? out.length + index : index, 1);
        return JSON.stringify(out);
      }
      return JSON.stringify(parsed.filter((item) => !same(item, String(key ?? ""))));
    }
    if (parsed && typeof parsed === "object") {
      const out = { ...(parsed as Record<string, unknown>) };
      delete out[String(key ?? "")];
      return JSON.stringify(out);
    }
    if (value != null && key != null && typeof value === "number" && typeof key === "number") return value - key;
    return value == null ? null : JSON.stringify(parsed);
  });
  fn("pg_concat_or_json", (left, right) => (left == null || right == null ? null : jsonConcat(left, right)));
  fn(
    "pg_json_merge_many",
    (...args) => {
      let out: unknown = "{}";
      for (const value of args) {
        const parsed = parseJson(value);
        if (parsed && typeof parsed === "object") out = JSON.parse(jsonConcat(out, parsed) as string);
      }
      return JSON.stringify(parseJson(out) ?? {});
    },
    { varargs: true },
  );
  fn("jsonb_typeof", (value) => {
    if (value == null) return null;
    const parsed = parseJson(value);
    if (parsed === null) return "null";
    if (Array.isArray(parsed)) return "array";
    if (typeof parsed === "object") return "object";
    return typeof parsed === "number" ? "number" : typeof parsed === "boolean" ? "boolean" : "string";
  });
  fn("jsonb_exists_any", (value, keys) => {
    const object = parseJson(value);
    if (!object || typeof object !== "object" || Array.isArray(object)) return 0;
    return arrayValue(keys).some((key) => String(key) in object) ? 1 : 0;
  });
  fn("jsonb_path_exists", (value, path) => {
    let current = parseJson(value);
    for (const part of String(path ?? "")
      .replace(/^\$\.?/, "")
      .split(".")
      .filter(Boolean)) {
      if (current == null) return 0;
      current = parseJson(current);
      if (Array.isArray(current)) current = current[Number(part)];
      else if (typeof current === "object") current = (current as Record<string, unknown>)[part];
      else return 0;
    }
    return current === undefined ? 0 : 1;
  });
  const likeMatch = (pattern: unknown, value: unknown, escapeChar: unknown, insensitive: boolean) => {
    if (pattern == null || value == null) return null;
    const esc = String(escapeChar || "\\");
    const raw = Array.from(String(pattern));
    type LikePart = { lit: string } | { percent: true } | { one: true };
    const parts: LikePart[] = [];
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i]!;
      if (c === esc && i + 1 < raw.length) parts.push({ lit: raw[++i]! });
      else if (c === "%") {
        const previous = parts.at(-1);
        if (!previous || !("percent" in previous)) parts.push({ percent: true });
      } else if (c === "_") parts.push({ one: true });
      else parts.push({ lit: c });
    }
    const fold = (text: string) => (insensitive ? text.toLowerCase() : text);
    const chars = Array.from(fold(String(value)));
    for (const part of parts) if ("lit" in part) part.lit = fold(part.lit);
    // Greedy single-backtrack matching: user-controlled `%` can never become a nested regular
    // expression with exponential backtracking on SQLite's one connection.
    let at = 0;
    let part = 0;
    let star = -1;
    let starAt = 0;
    while (at < chars.length) {
      const token = parts[part];
      if (token && ("one" in token || ("lit" in token && token.lit === chars[at]))) {
        at++;
        part++;
      } else if (token && "percent" in token) {
        star = part++;
        starAt = at;
      } else if (star >= 0) {
        part = star + 1;
        at = ++starAt;
      } else return 0;
    }
    while (parts[part] && "percent" in parts[part]!) part++;
    return part === parts.length ? 1 : 0;
  };
  fn(
    "like",
    (...args) => {
      const [pattern, value, escapeChar = "\\"] = args;
      return likeMatch(pattern, value, escapeChar, false);
    },
    { varargs: true },
  );
  fn("pg_ilike", (value, pattern) => likeMatch(pattern, value, "\\", true));
  fn("array_to_string", (value, delimiter) => {
    if (value == null) return null;
    return arrayValue(value)
      .filter((item) => item != null)
      .map(String)
      .join(String(delimiter ?? ""));
  });
  fn("jsonb_array_length", (value) => (value == null ? null : arrayValue(value).length));
  fn(
    "jsonb_build_object",
    (...args) => {
      const out: Record<string, unknown> = {};
      for (let i = 0; i + 1 < args.length; i += 2) {
        const value = args[i + 1];
        // JSON-producing functions arrive as text through SQLite. Decode any valid JSON they return; plain
        // strings that are not valid JSON stay strings.
        out[String(args[i])] = jsonValue(value);
      }
      return JSON.stringify(out);
    },
    { varargs: true },
  );
  fn(
    "json_build_object",
    (...args) => {
      const out: Record<string, unknown> = {};
      for (let i = 0; i + 1 < args.length; i += 2) out[String(args[i])] = jsonValue(args[i + 1]);
      return JSON.stringify(out);
    },
    { varargs: true },
  );
  fn("to_jsonb", (value) => {
    if (value == null) return null;
    if (typeof value === "string") {
      const parsed = parseJson(value);
      return typeof parsed === "string" && parsed === value ? JSON.stringify(value) : JSON.stringify(parsed);
    }
    return JSON.stringify(value);
  });
  fn("to_json", (value) => {
    if (value == null) return null;
    if (typeof value === "string") {
      const parsed = parseJson(value);
      return typeof parsed === "string" && parsed === value ? JSON.stringify(value) : JSON.stringify(parsed);
    }
    return JSON.stringify(value);
  });
  fn(
    "jsonb_set",
    (target, path, replacement, createMissing = true) =>
      setJsonPath(target, path, replacement, createMissing !== 0 && createMissing !== false),
    { varargs: true },
  );
  fn("array_to_json", (value) => jsonText(parseJson(value)));
  fn("jsonb_path_query_array", (value, path) => {
    const rows = arrayValue(value);
    const text = String(path ?? "").replace(/\s+/g, "");
    let match = /^\$\[(\d+)to(\d+)\]$/.exec(text);
    if (match) return JSON.stringify(rows.slice(Number(match[1]), Number(match[2]) + 1));
    match = /^\$\[last(?:-(\d+))?tolast\]$/.exec(text);
    if (match) return JSON.stringify(rows.slice(Math.max(0, rows.length - Number(match[1] ?? 0) - 1)));
    return JSON.stringify(rows);
  });
  fn("jsonb_strip_nulls", (value) => JSON.stringify(stripNulls(value)));
  fn("to_tsvector", (...args) => String(args.at(-1) ?? "").toLowerCase(), { varargs: true });
  fn("plainto_tsquery", (...args) => String(args.at(-1) ?? "").toLowerCase(), { varargs: true });
  fn("websearch_to_tsquery", (...args) => String(args.at(-1) ?? "").toLowerCase(), { varargs: true });
  fn("to_tsquery", (...args) => String(args.at(-1) ?? "").toLowerCase(), { varargs: true });
  fn("pg_ts_match", (document, query) => {
    const docWords = new Set(
      String(document ?? "")
        .toLowerCase()
        .match(/[\p{L}\p{N}_]+/gu) ?? [],
    );
    const text = String(query ?? "").toLowerCase();
    const alternatives = text
      .split("|")
      .map((part) => part.match(/[\p{L}\p{N}_]+/gu) ?? [])
      .filter((words) => words.length > 0);
    if (alternatives.length === 0) return 1;
    const has = (word: string) => docWords.has(word);
    return (
      text.includes("|")
        ? alternatives.some((words) => words.every(has))
        : alternatives.every((words) => words.every(has))
    )
      ? 1
      : 0;
  });
  fn(
    "ts_rank_cd",
    (document, query) => {
      const doc = String(document ?? "").toLowerCase();
      const words =
        String(query ?? "")
          .toLowerCase()
          .match(/[\p{L}\p{N}_]+/gu) ?? [];
      if (!doc || words.length === 0) return 0;
      const hits = words.reduce((n, word) => n + doc.split(word).length - 1, 0);
      return hits / Math.max(1, doc.length / 100);
    },
    { varargs: true },
  );
  fn("to_tsquery", (...args) => String(args.at(-1) ?? "").toLowerCase(), { varargs: true });
  fn("pg_ts_matches", (document, query) =>
    String(document ?? "")
      .toLowerCase()
      .includes(String(query ?? "").toLowerCase())
      ? 1
      : 0,
  );

  const temporalNumber = (v: unknown) => {
    if (typeof v === "string" && v.toLowerCase() === "-infinity") return -Infinity;
    if (typeof v === "string" && v.toLowerCase() === "infinity") return Infinity;
    const ms = temporalMs(v);
    return ms ?? Number(v);
  };
  const extreme = (args: unknown[], pick: (...values: number[]) => number) => {
    const original = args.filter((value) => value != null);
    const values = original.map(temporalNumber);
    if (!values.length) return null;
    if (values.every((value) => Number.isFinite(value) || value === Infinity || value === -Infinity)) {
      const winner = pick(...values);
      return original[values.findIndex((value) => value === winner)] ?? null;
    }
    const text = original.map((value) => String(value));
    return (
      original[pick === Math.max ? text.indexOf([...text].sort().at(-1)!) : text.indexOf([...text].sort()[0]!)] ?? null
    );
  };
  fn("greatest", (...args) => extreme(args, Math.max), { varargs: true });
  fn("least", (...args) => extreme(args, Math.min), { varargs: true });
  fn("hashtext", hashText);
  fn("hashtextextended", hashText, { varargs: true });
  fn("pg_advisory_xact_lock", () => null, { varargs: true });
  fn("pg_try_advisory_xact_lock", () => 1, { varargs: true });
  fn("pg_advisory_lock", () => null, { varargs: true });
  fn("pg_try_advisory_lock", () => 1, { varargs: true });
  fn("pg_advisory_unlock", () => 1, { varargs: true });
  // xid8 is only the operator event commit order. Start past the ids already stored so a process
  // restart never reads committed rows as if they had come from a newer restored database.
  let xact = 1;
  try {
    const row = db.query("select max(cast(xact_id as integer)) as max_xact from operator_events").get() as {
      max_xact?: number;
    } | null;
    xact = Math.max(1, Number(row?.max_xact ?? 0) + 1);
  } catch {
    // Before migrations create operator_events.
  }
  const advanceXact = () => xact++;
  fn("pg_current_xact_id", () => String(advanceXact()));
  fn("txid_current", () => advanceXact());
  fn("pg_current_snapshot", () => xact);
  fn("pg_xid", (value) => Number(value));
  fn("pg_div", (left, right) => {
    if (left == null || right == null) return null;
    if (Number(right) === 0) throw new Error("division by zero");
    const out = Number(left) / Number(right);
    return Number.isInteger(Number(left)) && Number.isInteger(Number(right)) ? Math.trunc(out) : out;
  });
  fn("pg_snapshot_xmax", (value) => Number(value) || xact);
  fn("pg_snapshot_xmin", (value) => Number(value) || xact);
  fn("pg_regex_match", (value, pattern, flags) => {
    try {
      return postgresRegex(pattern, flags).test(String(value ?? "")) ? 1 : 0;
    } catch {
      return 0;
    }
  });
  fn("to_timestamp", (seconds) => (seconds == null ? null : Number(seconds) * 1000));
  fn("jsonb_build_array", (...args) => JSON.stringify(args.map(jsonValue)), { varargs: true });
  fn("json_build_array", (...args) => JSON.stringify(args.map(jsonValue)), { varargs: true });
  fn(
    "set_config",
    (name, value) => {
      settings.set(String(name ?? ""), value);
      return value;
    },
    { varargs: true },
  );
  fn(
    "current_setting",
    (name) => {
      const key = String(name ?? "");
      if (settings.has(key)) return settings.get(key) ?? null;
      return key === "statement_timeout" ? "0" : null;
    },
    { varargs: true },
  );
  fn(
    "btrim",
    (value, chars) => {
      const text = String(value ?? "");
      if (chars == null) return text.trim();
      const escaped = String(chars).replace(/[\\\]]/g, "\\$&");
      return text.replace(new RegExp(`^[${escaped}]+|[${escaped}]+$`, "g"), "");
    },
    { varargs: true },
  );
  fn("sha256", (value) => (value == null ? null : createHash("sha256").update(String(value)).digest()));
  fn(
    "digest",
    (value, algorithm) =>
      value == null
        ? null
        : createHash(String(algorithm ?? "sha256"))
            .update(String(value))
            .digest(),
    { varargs: true },
  );
  fn("encode", (value, encoding) => {
    if (value == null) return null;
    if (encoding === "hex") return Buffer.from(value instanceof Uint8Array ? value : String(value)).toString("hex");
    if (encoding === "base64")
      return Buffer.from(value instanceof Uint8Array ? value : String(value)).toString("base64");
    return String(value);
  });
  fn("convert_to", (value) => canonicalJsonText(value), { varargs: true });
  fn("md5", (value) => (value == null ? null : createHash("md5").update(String(value)).digest("hex")));

  fn("char_length", (value) => String(value ?? "").length);
  fn("octet_length", (value) => new TextEncoder().encode(String(value ?? "")).length);
  fn("to_hex", (value) => Math.trunc(Number(value ?? 0)).toString(16));
  fn("translate", (value, from, to) => {
    const text = String(value ?? "");
    const source = [...String(from ?? "")];
    const target = [...String(to ?? "")];
    const map = new Map(source.map((char, index) => [char, target[index] ?? ""]));
    return [...text].map((char) => map.get(char) ?? char).join("");
  });
  fn("split_part", (value, delimiter, index) => String(value ?? "").split(String(delimiter))[Number(index) - 1] ?? "");
  fn("chr", (code) => String.fromCodePoint(Number(code)));
  fn(
    "lpad",
    (value, count, fill) => {
      const text = String(value ?? "");
      const width = Number(count);
      const filler = String(fill ?? " ") || " ";
      return text.length >= width
        ? text.slice(0, width)
        : filler.repeat(Math.ceil((width - text.length) / filler.length)).slice(0, width - text.length) + text;
    },
    { varargs: true },
  );
  fn(
    "rpad",
    (value, count, fill) => {
      const text = String(value ?? "");
      const width = Number(count);
      const filler = String(fill ?? " ") || " ";
      return text.length >= width
        ? text.slice(0, width)
        : text + filler.repeat(Math.ceil((width - text.length) / filler.length)).slice(0, width - text.length);
    },
    { varargs: true },
  );
  fn("pg_uuid_bit_clock", (value) => {
    const hex = String(value ?? "")
      .replace(/-/g, "")
      .slice(0, 12);
    return /^[0-9a-f]+$/i.test(hex) ? Number.parseInt(hex, 16) : null;
  });
  fn("array_position", (array, value) => {
    const at = arrayValue(array).findIndex((item) => same(item, value));
    return at < 0 ? null : at + 1;
  });
  fn("strpos", (value, needle) => {
    const at = String(value ?? "").indexOf(String(needle ?? ""));
    return at < 0 ? 0 : at + 1;
  });
  fn("pg_json_remove_path", (value, path) => {
    const root = parseJson(value);
    const parts = arrayValue(path).map(String);
    if (!root || typeof root !== "object" || parts.length === 0) return jsonText(root);
    const remove = (node: unknown, depth: number): unknown => {
      const current = parseJson(node);
      if (Array.isArray(current)) {
        const copy = [...current];
        if (depth === parts.length - 1) copy.splice(Number(parts[depth]), 1);
        else copy[Number(parts[depth])] = remove(copy[Number(parts[depth])], depth + 1);
        return copy;
      }
      if (!current || typeof current !== "object") return current;
      const copy = { ...(current as Record<string, unknown>) };
      if (depth === parts.length - 1) delete copy[parts[depth]!];
      else copy[parts[depth]!] = remove(copy[parts[depth]!], depth + 1);
      return copy;
    };
    return JSON.stringify(remove(root, 0));
  });
  fn("string_to_array", (value, delimiter) => {
    if (value == null) return null;
    const text = String(value);
    const sep = String(delimiter ?? "");
    return JSON.stringify(sep ? text.split(sep) : [...text]);
  });
  fn(
    "regexp_split_to_array",
    (value, pattern, flags) => {
      if (value == null) return null;
      try {
        return JSON.stringify(String(value).split(postgresRegex(pattern, flags)));
      } catch {
        return JSON.stringify([String(value)]);
      }
    },
    { varargs: true },
  );
  fn("btrim", (value, chars) => {
    if (value == null) return null;
    const text = String(value);
    if (chars == null) return text.trim();
    const escaped = String(chars).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return text.replace(new RegExp(`^[${escaped}]+|[${escaped}]+$`, "g"), "");
  });
  fn("starts_with", (value, prefix) => (String(value ?? "").startsWith(String(prefix ?? "")) ? 1 : 0));
  fn("left", (value, count) => String(value ?? "").slice(0, Number(count)));
  fn("right", (value, count) => String(value ?? "").slice(-Number(count)));
  fn(
    "regexp_replace",
    (value, pattern, replacement, flags) => {
      try {
        return String(value ?? "").replace(
          postgresRegex(pattern, String(flags ?? "").includes("g") ? "g" : ""),
          String(replacement ?? "").replace(/\\([1-9])/g, "$$$1"),
        );
      } catch {
        return String(value ?? "");
      }
    },
    { varargs: true },
  );

  (db as any).aggregate("jsonb_object_agg", {
    start: () => ({}),
    step: (state: Record<string, unknown>, key: unknown, value: unknown) => {
      if (key != null) state[String(key)] = parseJson(value);
      return state;
    },
    result: (state: Record<string, unknown>) => JSON.stringify(state),
  } as never);

  (db as any).aggregate("pg_json_agg", {
    start: () => [],
    step: (state: unknown[], value: unknown) => {
      state.push(parseJson(value));
      return state;
    },
    result: (state: unknown[]) => JSON.stringify(state),
  } as never);

  (db as any).aggregate("pg_array_agg", {
    start: () => [],
    step: (state: unknown[], value: unknown) => {
      state.push(value);
      return state;
    },
    result: (state: unknown[]) => JSON.stringify(state),
  } as never);

  const orderedAggregate = (json: boolean) => ({
    start: () => [] as { value: unknown; order: unknown; index: number }[],
    step: (
      state: { value: unknown; order: unknown; index: number }[],
      value: unknown,
      order: unknown,
      descending: unknown,
      distinct: unknown,
    ) => {
      state.push({ value, order, index: state.length });
      (state as any).descending = descending;
      (state as any).distinct = distinct;
      return state;
    },
    result: (state: { value: unknown; order: unknown; index: number }[]) => {
      const descending = (state as any).descending;
      const distinct = (state as any).distinct;
      const rows = [...state].sort((a, b) => {
        const av = a.order;
        const bv = b.order;
        const cmp =
          av == null && bv == null
            ? a.index - b.index
            : av == null
              ? 1
              : bv == null
                ? -1
                : av === bv
                  ? a.index - b.index
                  : typeof av === "number" && typeof bv === "number"
                    ? av - bv
                    : String(av).localeCompare(String(bv));
        return descending ? -cmp : cmp;
      });
      const seen = new Set<string>();
      const values = [];
      for (const row of rows) {
        const value = json ? parseJson(row.value) : row.value;
        const key = JSON.stringify(value);
        if (distinct && seen.has(key)) continue;
        seen.add(key);
        values.push(value);
      }
      return JSON.stringify(values);
    },
  });
  (db as any).aggregate("pg_array_agg_ordered", orderedAggregate(false) as never);
  (db as any).aggregate("pg_json_agg_ordered", orderedAggregate(true) as never);

  (db as any).aggregate("pg_percentile_cont", {
    start: () => ({ p: 0, values: [] as number[] }),
    step: (state: { p: number; values: number[] }, p: unknown, value: unknown) => {
      state.p = Number(p);
      if (value == null) return state;
      const n = Number(value);
      if (Number.isFinite(n)) state.values.push(n);
      return state;
    },
    result: (state: { p: number; values: number[] }) => {
      const values = [...state.values].sort((a, b) => a - b);
      if (values.length === 0) return null;
      const at = (values.length - 1) * state.p;
      const low = Math.floor(at);
      const high = Math.ceil(at);
      return values[low]! + (values[high]! - values[low]!) * (at - low);
    },
  } as never);
}
