import { type JsonSchema, validateJson } from "./json-schema";

/** What a model wraps a call's arguments in by mistake. */
const WRAPPERS = ["arguments", "args", "input", "params", "parameters"];
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const plain = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, "");
const typesOf = (schema: JsonSchema): string[] =>
  (Array.isArray(schema.type) ? schema.type : [schema.type]).filter((t): t is string => typeof t === "string");
const propsOf = (schema: JsonSchema) =>
  (isRecord(schema.properties) ? schema.properties : {}) as Record<string, JsonSchema>;

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

/** What every item of a list of texts must look like, when its schema says (an email or a pattern); null otherwise. */
function shapeOf(items: JsonSchema): ((part: string) => boolean) | null {
  if (items.format === "email") return (part) => EMAIL.test(part);
  if (typeof items.pattern === "string") {
    try {
      const re = new RegExp(items.pattern, "u");
      return (part) => re.test(part);
    } catch {
      return null;
    }
  }
  return null;
}

/** A value of the wrong type that says the same thing in the right one; as it came otherwise. */
function cast(schema: JsonSchema, value: unknown): unknown {
  const types = typesOf(schema);
  if (types.includes("string") && typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string" && !types.includes("string")) {
    const text = value.trim();
    if ((types.includes("number") || types.includes("integer")) && /^-?\d{1,15}(\.\d+)?$/.test(text))
      return Number(text);
    if (types.includes("boolean") && /^(true|false)$/i.test(text)) return text.toLowerCase() === "true";
    if (types.includes("array") || types.includes("object")) {
      const read = /^[[{]/.test(text) ? parsed(text) : undefined;
      if (Array.isArray(read) ? types.includes("array") : isRecord(read) && types.includes("object")) return read;
    }
    const items = isRecord(schema.items) ? schema.items : null;
    if (types.includes("array") && items && typesOf(items).includes("string") && text && !/^[[{]/.test(text)) {
      // One text where a list of texts goes is a list of one: "Rua A, 123" is one address. It is read as several
      // only when the items say what each looks like (an email, a pattern) and every part, and not the whole, fits.
      const parts = text
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      const fits = shapeOf(items);
      return fits && parts.length > 1 && !fits(text) && parts.every(fits) ? parts : [value];
    }
  }
  return value;
}

function fix(schema: JsonSchema, value: unknown, depth: number): unknown {
  if (depth > 6) return value;
  const given = cast(schema, value);
  if (Array.isArray(given)) {
    return isRecord(schema.items) ? given.map((item) => fix(schema.items as JsonSchema, item, depth + 1)) : given;
  }
  if (!isRecord(given)) return given;
  const props = propsOf(schema);
  const known = Object.keys(props);
  if (known.length === 0) return given;
  const required = (Array.isArray(schema.required) ? schema.required.map(String) : []).filter((k) => !(k in given));
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(given)) {
    let name = key;
    if (!(key in props) && schema.additionalProperties !== true) {
      const same = known.filter((k) => !(k in given) && plain(k) === plain(key));
      // "id" or "workspace" for the only missing "file_id" or "workspace_gid".
      const suffix = required.filter((k) =>
        plain(key) === "id" ? plain(k).endsWith("id") : [`${plain(key)}id`, `${plain(key)}gid`].includes(plain(k)),
      );
      const only = same.length === 1 ? same[0] : suffix.length === 1 ? suffix[0] : undefined;
      if (only && !(only in out)) name = only;
    }
    const sub = props[name];
    out[name] = isRecord(sub) ? fix(sub, item, depth + 1) : item;
  }
  return out;
}

/**
 * A call that says the right thing in slightly the wrong shape (`file_id` for `fileId`, a number for an id written as
 * text, the arguments wrapped once more), put right. Null when that doesn't make it valid: nothing is guessed, dropped
 * or added, and the agent reads what is wrong. Runs before any approval, so a person sees what will really run.
 */
export function repairInput(schema: JsonSchema, input: Record<string, unknown>): Record<string, unknown> | null {
  let given = input;
  const [key, ...more] = Object.keys(input);
  const inner = key === undefined ? undefined : input[key];
  if (key && more.length === 0 && WRAPPERS.includes(key) && !(key in propsOf(schema))) {
    const read = typeof inner === "string" ? parsed(inner) : inner;
    if (isRecord(read)) given = read;
  }
  const fixed = fix(schema, given, 0);
  return isRecord(fixed) && validateJson(schema, fixed).length === 0 ? fixed : null;
}
