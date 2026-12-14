import { inlineRefs, type JsonSchema } from "./json-schema";

/**
 * Tool input schemas as coding CLIs accept them (Claude Code, Codex: ADR 0032
 * bridge). Some MCP clients reject or mishandle `$ref` and a top-level
 * `oneOf`/`anyOf`/`allOf`, and every tool's schema must be an object. This
 * keeps the meaning as close as it can:
 *
 * - an internal `$ref` (`#`, `#/$defs/…`, any pointer into the schema) is
 *   inlined (cycles and unknown refs become `{}`: anything, `inlineRefs`),
 *   then `$defs`/`definitions`, `$schema` and `$id` are dropped;
 * - a top-level `allOf` is merged (properties and `required` united);
 * - a top-level `oneOf`/`anyOf` becomes one object: the union of the
 *   variants' properties, required only what every variant requires, the
 *   variants' descriptions kept in the description;
 * - the root always has `type: "object"` and `properties`.
 *
 * The Tool Gateway still validates the call against the tool's real schema.
 */
export function toBrainSchema(schema: JsonSchema): JsonSchema {
  const root = flattenTop(inlineRefs(isObject(schema) ? schema : {}).schema);
  const { $defs: _d, definitions: _defs, $schema: _s, $id: _i, ...rest } = root;
  const out: JsonSchema = { ...rest, type: "object" };
  if (!isObject(out.properties)) out.properties = {};
  return out;
}

function flattenTop(schema: JsonSchema): JsonSchema {
  let root = { ...schema };
  if (Array.isArray(root.allOf)) {
    const parts = root.allOf.filter(isObject).map((p) => flattenTop(p as JsonSchema));
    delete root.allOf;
    for (const part of parts) root = mergeAll(root, part);
    // One part's `additionalProperties: false` would forbid the other parts' keys.
    if (parts.length > 1) delete root.additionalProperties;
  }
  for (const key of ["oneOf", "anyOf"] as const) {
    const variants = root[key];
    if (!Array.isArray(variants)) continue;
    delete root[key];
    const objects = variants.filter(isObject).map((v) => flattenTop(v as JsonSchema));
    if (objects.length === 0) continue;
    const properties: Record<string, unknown> = { ...(isObject(root.properties) ? root.properties : {}) };
    for (const v of objects) {
      for (const [name, prop] of Object.entries(isObject(v.properties) ? v.properties : {})) {
        properties[name] ??= prop;
      }
    }
    const requiredOf = (v: JsonSchema) => new Set(Array.isArray(v.required) ? v.required.map(String) : []);
    const sets = objects.map(requiredOf);
    const common = [...(sets[0] ?? [])].filter((name) => sets.every((s) => s.has(name)));
    const required = [...new Set([...(Array.isArray(root.required) ? root.required.map(String) : []), ...common])];
    const notes = objects
      .map((v, i) => (typeof v.description === "string" && v.description ? `(${i + 1}) ${v.description}` : ""))
      .filter(Boolean);
    root = {
      ...root,
      properties,
      ...(required.length ? { required } : {}),
      ...(notes.length
        ? {
            description: [typeof root.description === "string" ? root.description : "", `One of: ${notes.join(" ")}`]
              .filter(Boolean)
              .join(" "),
          }
        : {}),
    };
    // The variants may not all forbid extra keys the same way: the merged object can't promise it.
    delete root.additionalProperties;
  }
  return root;
}

function mergeAll(a: JsonSchema, b: JsonSchema): JsonSchema {
  const properties = {
    ...(isObject(a.properties) ? a.properties : {}),
    ...(isObject(b.properties) ? b.properties : {}),
  };
  const required = [
    ...new Set([
      ...(Array.isArray(a.required) ? a.required.map(String) : []),
      ...(Array.isArray(b.required) ? b.required.map(String) : []),
    ]),
  ];
  const { properties: _p, required: _r, ...restB } = b;
  return { ...a, ...restB, properties, ...(required.length ? { required } : {}) };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
