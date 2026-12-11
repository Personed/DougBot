/**
 * Minimal JSON Schema validation for tool inputs: the model's arguments are
 * untrusted (with eager input streaming the provider no longer validates
 * them), so the Tool Gateway checks them before anything runs. Supports the
 * subset tool schemas use: type, properties, required, additionalProperties
 * (false), enum, items, min/maxLength, minimum/maximum, min/maxItems.
 * Unknown keywords are ignored, `$ref` among them: what it names is anything.
 */
export type JsonSchema = Record<string, unknown>;

/**
 * Bounds for walking a schema someone else wrote (docs/adr/doug-0132-mcp-mid-turn-recovery.md): how deep a value is
 * checked or a `$ref` expanded, how deep a tool's schema may nest at all, how many objects expanding its refs may make
 * (a few refs that name each other grow without end) and how long what they copy may be as text (many refs to one
 * long definition do too), and how long a connected tool's schema may be at all.
 */
export const SCHEMA_LIMITS = {
  walkDepth: 64,
  nesting: 128,
  expanded: 20_000,
  expandedChars: 1_000_000,
  chars: 1_000_000,
  scanned: 500_000,
} as const;

export function validateJson(schema: JsonSchema, value: unknown, path = "input", depth = 0): string[] {
  const errors: string[] = [];
  if (depth > SCHEMA_LIMITS.walkDepth || !isObject(schema)) return errors;
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];
  if (types.length > 0 && !types.some((t) => matchesType(String(t), value))) {
    return [`${path}: expected ${types.join(" or ")}`];
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) {
    errors.push(`${path}: must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(", ")}`);
  }
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength)
      errors.push(`${path}: too short (at least ${schema.minLength} characters)`);
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength)
      errors.push(`${path}: too long (at most ${schema.maxLength} characters)`);
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(`${path}: below ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(`${path}: above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) errors.push(`${path}: too few items`);
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems) errors.push(`${path}: too many items`);
    if (schema.items && typeof schema.items === "object") {
      value.forEach((item, i) => {
        errors.push(...validateJson(schema.items as JsonSchema, item, `${path}[${i}]`, depth + 1));
      });
    }
  }
  if (isObject(value)) {
    const properties = (isObject(schema.properties) ? schema.properties : {}) as Record<string, JsonSchema>;
    for (const key of Array.isArray(schema.required) ? schema.required : []) {
      if (!(String(key) in value)) errors.push(`${path}.${String(key)}: required`);
    }
    for (const [key, v] of Object.entries(value)) {
      // Its own only: a key like `constructor` names nothing of the schema's.
      const sub = Object.hasOwn(properties, key) ? properties[key] : undefined;
      if (sub) errors.push(...validateJson(sub, v, `${path}.${key}`, depth + 1));
      // Beside a `$ref` (not followed here) the keys it names aren't extra ones.
      else if (schema.additionalProperties === false && schema.$ref === undefined)
        errors.push(`${path}.${key}: not allowed`);
      else if (isObject(schema.additionalProperties))
        errors.push(...validateJson(schema.additionalProperties as JsonSchema, v, `${path}.${key}`, depth + 1));
    }
  }
  return errors;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function matchesType(type: string, value: unknown): boolean {
  switch (type) {
    case "object":
      return isObject(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    default:
      return true;
  }
}

/** JSON with object keys sorted at every level: equal values always serialize the same (approval hashes). */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .filter((k) => value[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Keywords whose value is a map from names to schemas: its keys are names, whatever they spell. */
const SCHEMA_MAPS = new Set(["properties", "patternProperties", "dependentSchemas"]);
/** Keywords whose value is data, not a schema: a `$ref` in there is a string like any other. */
const DATA_KEYWORDS = new Set(["enum", "const", "default", "examples", "example", "required"]);
const REF_KEYWORDS = ["$ref", "$dynamicRef", "$recursiveRef"] as const;

/** What a `$ref` names inside `root` (`#`, or a JSON pointer from it); undefined for anything else. */
function refTarget(root: JsonSchema, ref: string): JsonSchema | undefined {
  if (ref === "#") return root;
  if (!ref.startsWith("#/")) return undefined;
  const walk = (first: string | null) => {
    let at: unknown = root;
    for (const [i, raw] of ref.slice(2).split("/").entries()) {
      let name: string;
      try {
        name = decodeURIComponent(raw);
      } catch {
        return undefined;
      }
      name = i === 0 && first ? first : name.replace(/~1/g, "/").replace(/~0/g, "~");
      if (Array.isArray(at)) at = /^\d+$/.test(name) ? at[Number(name)] : undefined;
      else if (isObject(at) && Object.hasOwn(at, name)) at = at[name];
      else return undefined;
    }
    return isObject(at) ? at : undefined;
  };
  // `$defs` and `definitions` are one namespace to the servers that mix them up.
  const head = ref.slice(2).split("/")[0];
  return walk(null) ?? (head === "$defs" ? walk("definitions") : head === "definitions" ? walk("$defs") : undefined);
}

export interface InlinedSchema {
  schema: JsonSchema;
  /** Something a `$ref` meant is gone: it names itself (directly or around), nothing here, or too much to expand. */
  lossy: boolean;
}

/**
 * `schema` with every internal `$ref` expanded where it stands and `$defs`/`definitions` dropped. A ref back to a
 * schema already being expanded (`#` included), one that names nothing here, or one past the limits becomes its
 * siblings alone (`{}`: anything). Never recurses without end, and never makes more than `SCHEMA_LIMITS.expanded`
 * objects, nor copies more than `SCHEMA_LIMITS.expandedChars` of text, from refs: past either, refs are followed fewer
 * hops, at last none.
 */
export function inlineRefs(schema: JsonSchema): InlinedSchema {
  for (const hops of [SCHEMA_LIMITS.walkDepth, 1]) {
    const { overflowed, ...done } = expand(schema, hops);
    if (!overflowed) return done;
  }
  return { schema: expand(schema, 0).schema, lossy: true };
}

function expand(root: JsonSchema, maxHops: number): InlinedSchema & { overflowed: boolean } {
  let lossy = false;
  let overflowed = false;
  let made = 0;
  let copied = 0;
  /** Each ref's target as long as it is written, measured once. */
  const lengths = new Map<object, number>();
  const copies = (target: object) => {
    const known = lengths.get(target) ?? JSON.stringify(target).length;
    lengths.set(target, known);
    copied += known;
    if (copied > SCHEMA_LIMITS.expandedChars) overflowed = true;
    return !overflowed;
  };
  /** The schemas being expanded right now: a ref to one of them is a cycle. */
  const open = new Set<object>();
  const walk = (value: unknown, depth: number, hops: number): unknown => {
    if (Array.isArray(value)) {
      if (depth > SCHEMA_LIMITS.walkDepth) {
        lossy = true;
        return [];
      }
      return value.map((v) => walk(v, depth + 1, hops));
    }
    if (!isObject(value)) return value;
    // Only what refs made counts against the budget: the schema itself is as big as it came.
    if (hops > 0) made++;
    if (made > SCHEMA_LIMITS.expanded) overflowed = true;
    if (overflowed || depth > SCHEMA_LIMITS.walkDepth || open.has(value)) {
      lossy = true;
      return {};
    }
    open.add(value);
    const siblings: Record<string, unknown> = {};
    let ref: unknown;
    for (const [key, v] of Object.entries(value)) {
      if (key === "$defs" || key === "definitions") continue;
      if ((REF_KEYWORDS as readonly string[]).includes(key)) {
        ref ??= v;
        continue;
      }
      if (DATA_KEYWORDS.has(key)) siblings[key] = v;
      else if (SCHEMA_MAPS.has(key) && isObject(v)) {
        siblings[key] = Object.fromEntries(Object.entries(v).map(([name, s]) => [name, walk(s, depth + 2, hops)]));
      } else siblings[key] = walk(v, depth + 1, hops);
    }
    let out = siblings;
    if (ref !== undefined) {
      const target = typeof ref === "string" ? refTarget(root, ref) : undefined;
      if (!target || open.has(target) || hops >= maxHops || !copies(target)) lossy = true;
      else out = { ...(walk(target, depth + 1, hops + 1) as JsonSchema), ...siblings };
    }
    open.delete(value);
    return out;
  };
  const schema = walk(root, 0, 0) as JsonSchema;
  return { schema, lossy, overflowed };
}

/** Whether a value nests deeper than `SCHEMA_LIMITS.nesting` (or holds more than can be looked through). No recursion. */
export function nestsTooDeep(value: unknown): boolean {
  const stack: [unknown, number][] = [[value, 0]];
  let seen = 0;
  for (let next = stack.pop(); next; next = stack.pop()) {
    const [at, depth] = next;
    if (typeof at !== "object" || at === null) continue;
    if (depth > SCHEMA_LIMITS.nesting || ++seen > SCHEMA_LIMITS.scanned) return true;
    for (const v of Object.values(at)) stack.push([v, depth + 1]);
  }
  return false;
}
