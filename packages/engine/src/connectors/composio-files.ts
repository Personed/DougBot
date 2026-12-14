import { DRIVE_FILE_INPUT } from "../drive-file";

/**
 * Files into Composio actions. Composio marks an input that takes a file (`file_uploadable`) and wants the file stored
 * there first, named by a key. Agents know Drive files by their ids, so the input they see is an id (`fileInputs`), and
 * the call puts the stored file in its place (`fillFileInputs`).
 */

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** A schema with every file input as a Drive file's id; the mark stays, so the call knows where the files go. */
export function fileInputs<T>(schema: T): T {
  if (Array.isArray(schema)) return schema.map(fileInputs) as T;
  if (!isRecord(schema)) return schema;
  if (schema.file_uploadable === true) {
    const said = typeof schema.description === "string" ? `${schema.description} ` : "";
    return { type: "string", file_uploadable: true, description: `${said}${DRIVE_FILE_INPUT}` } as T;
  }
  return Object.fromEntries(Object.entries(schema).map(([k, v]) => [k, fileInputs(v)])) as T;
}

/** The input with each Drive file's id where the schema takes a file replaced by what `store` answers for it. */
export async function fillFileInputs(
  schema: unknown,
  value: unknown,
  store: (id: string) => Promise<unknown>,
): Promise<unknown> {
  if (!isRecord(schema)) return value;
  if (schema.file_uploadable === true) return typeof value === "string" && value ? store(value) : value;
  let out = value;
  for (const ways of [schema.anyOf, schema.oneOf]) {
    if (!Array.isArray(ways)) continue;
    for (const way of ways) {
      const filled = await fillFileInputs(way, out, store);
      if (filled !== out) {
        out = filled;
        break;
      }
    }
  }
  if (Array.isArray(out) && isRecord(schema.items)) {
    const items: unknown[] = [];
    for (const item of out) items.push(await fillFileInputs(schema.items, item, store));
    if (items.some((item, i) => item !== (out as unknown[])[i])) out = items;
  } else if (isRecord(out) && isRecord(schema.properties)) {
    const filled: Json = { ...out };
    for (const [key, sub] of Object.entries(schema.properties)) {
      if (key in filled) filled[key] = await fillFileInputs(sub, filled[key], store);
    }
    if (Object.keys(filled).some((k) => filled[k] !== (out as Json)[k])) out = filled;
  }
  return out;
}
