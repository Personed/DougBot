import { inlineRefs, type JsonSchema, nestsTooDeep, SCHEMA_LIMITS } from "../tools/json-schema";
import { toBrainSchema } from "../tools/schema-compat";

/**
 * A server's tool schemas are its own words (docs/adr/doug-0132-mcp-mid-turn-recovery.md): each one is read by itself,
 * so a broken one costs its tool and no other. A schema providers take is returned as it came; a mistake in one place
 * becomes "anything" there; one that can't describe a tool's arguments at all is refused (`UnusableSchema`).
 */
export class UnusableSchema extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "UnusableSchema";
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);
const ONE_SCHEMA = new Set(["additionalProperties", "not", "contains", "propertyNames", "if", "then", "else"]);
const SCHEMA_LIST = new Set(["allOf", "anyOf", "oneOf", "prefixItems"]);
const SCHEMA_MAP = new Set(["properties", "patternProperties", "dependentSchemas", "$defs", "definitions"]);

const isSchema = (v: unknown) => isObject(v) || typeof v === "boolean";

/** `schema` with what a provider would refuse the whole request for made harmless; the same object when nothing is. */
function repaired(schema: unknown): unknown {
  if (typeof schema === "boolean") return schema;
  if (!isObject(schema)) return {};
  let changed = false;
  const out: [string, unknown][] = [];
  for (const [key, value] of Object.entries(schema)) {
    let next = value;
    if (key === "type") {
      const types = Array.isArray(value) ? value : [value];
      if (types.length === 0 || !types.every((t) => typeof t === "string" && TYPES.has(t))) next = undefined;
    } else if (key === "required") {
      if (!Array.isArray(value)) next = undefined;
      else if (!value.every((v) => typeof v === "string")) next = value.filter((v) => typeof v === "string");
    } else if (key === "$ref") {
      if (typeof value !== "string") next = undefined;
    } else if (SCHEMA_MAP.has(key)) {
      if (!isObject(value)) next = undefined;
      else next = repairedEntries(value);
    } else if (SCHEMA_LIST.has(key)) {
      next = Array.isArray(value) && value.length > 0 ? repairedList(value) : undefined;
    } else if (key === "items") {
      next = Array.isArray(value) ? repairedList(value) : isSchema(value) ? repaired(value) : undefined;
    } else if (ONE_SCHEMA.has(key)) {
      next = isSchema(value) ? repaired(value) : undefined;
    }
    if (next !== value) changed = true;
    if (next !== undefined) out.push([key, next]);
  }
  return changed ? Object.fromEntries(out) : schema;
}

function repairedList(list: unknown[]) {
  const next = list.map(repaired);
  return next.some((v, i) => v !== list[i]) ? next : list;
}

function repairedEntries(map: Record<string, unknown>) {
  let changed = false;
  const next = Object.entries(map).map(([name, value]): [string, unknown] => {
    const fixed = repaired(value);
    if (fixed !== value) changed = true;
    return [name, fixed];
  });
  return changed ? Object.fromEntries(next) : map;
}

function read(schema: unknown): JsonSchema {
  if (schema === undefined || schema === null) return { type: "object" };
  if (!isObject(schema)) throw new UnusableSchema("its input schema isn't an object");
  if (nestsTooDeep(schema)) throw new UnusableSchema("its input schema is nested too deeply");
  // No provider takes a request with one this long: it would cost the whole turn.
  if (JSON.stringify(schema).length > SCHEMA_LIMITS.chars) throw new UnusableSchema("its input schema is too large");
  const { type, properties } = schema;
  if (type !== undefined && !(Array.isArray(type) ? type : [type]).includes("object")) {
    throw new UnusableSchema("its input schema doesn't describe an object");
  }
  if (properties !== undefined && !isObject(properties)) {
    throw new UnusableSchema("its input schema's properties aren't an object");
  }
  const fixed = repaired(schema) as JsonSchema;
  const root = fixed.type === "object" ? fixed : { ...fixed, type: "object" };
  // A ref or a union at the root, or a ref that goes in circles or nowhere: rewritten without them.
  const rewrite = ["$ref", "allOf", "anyOf", "oneOf"].some((k) => root[k] !== undefined) || inlineRefs(root).lossy;
  return rewrite ? toBrainSchema(root) : root;
}

const readings = new WeakMap<object, JsonSchema | UnusableSchema>();

/** The input schema a connected server's tool is offered with. Throws `UnusableSchema` when it can't be. */
export function toolInputSchema(schema: unknown): JsonSchema {
  if (!isObject(schema)) return read(schema);
  let known = readings.get(schema);
  if (!known) {
    try {
      known = read(schema);
    } catch (error) {
      known = error instanceof UnusableSchema ? error : new UnusableSchema("its input schema couldn't be read");
    }
    readings.set(schema, known);
  }
  if (known instanceof UnusableSchema) throw known;
  return known;
}

/** The listed tools that can be offered, as listed; each other one is told to `skipped` with why. */
export function usableTools<T extends { name: string; inputSchema?: unknown }>(
  listed: T[],
  skipped: (tool: string, reason: string) => void,
): T[] {
  return listed.filter((tool) => {
    try {
      if (!tool.name) throw new UnusableSchema("it has no name");
      toolInputSchema(tool.inputSchema);
      return true;
    } catch (error) {
      skipped(tool.name.slice(0, 80), error instanceof Error ? error.message : "its input schema couldn't be read");
      return false;
    }
  });
}
