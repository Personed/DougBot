import type { ArtifactDeps } from "../artifacts";
import { driveFileFor } from "../drive-file";
import type { ToolContext } from "../tools/types";

/** How a Drive file is named where a server's tool takes an address. */
const DRIVE_REF = /^drive:([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
/** How long a server may fetch a file it was sent: a scheduled post may be read later than the call. */
export const SENT_FILE_SECONDS = 24 * 3600;
/** Said of every tool of a server by address that takes one. */
export const DRIVE_LINK_NOTE =
  " A Drive file goes in as `drive:<its artifact id>` where a file's URL is asked for; it becomes a link the service can open for a day.";

const ADDRESS = /url|uri\b|link/i;
const FILE =
  /media|image|imagem|video|vídeo|audio|áudio|file|arquivo|photo|foto|anexo|attachment|thumbnail|picture|logo|avatar/i;

/** Whether a tool asks somewhere for the address of a file. */
export function takesFileUrl(schema: unknown, depth = 0): boolean {
  if (depth > 8 || typeof schema !== "object" || schema === null) return false;
  if (Array.isArray(schema)) return schema.some((s) => takesFileUrl(s, depth + 1));
  const node = schema as Record<string, unknown>;
  const props = node.properties;
  if (typeof props === "object" && props !== null) {
    for (const [name, sub] of Object.entries(props as Record<string, unknown>)) {
      const said =
        typeof (sub as { description?: unknown } | null)?.description === "string"
          ? (sub as { description: string }).description
          : "";
      const words = `${name} ${said}`;
      if (ADDRESS.test(words) && FILE.test(words)) return true;
    }
  }
  return Object.values(node).some((v) => takesFileUrl(v, depth + 1));
}

/** Every `drive:<id>` of a call as a link the server can open; refused when the agent may not read the file. */
export async function withFileLinks(
  deps: {
    artifacts?: ArtifactDeps;
    media?: (orgId: string, artifactId: string, seconds?: number) => Promise<string | null>;
  },
  ctx: ToolContext,
  input: Record<string, unknown>,
): Promise<{ input: Record<string, unknown> } | { refused: string }> {
  class Refused extends Error {}
  const links = new Map<string, string>();
  const link = async (id: string) => {
    const made = links.get(id);
    if (made) return made;
    if (!deps.artifacts || !deps.media) throw new Refused("Files can't be sent by link from this server.");
    await driveFileFor(deps.artifacts, ctx, id).catch((error: unknown) => {
      throw new Refused(`Can't send file ${id}: ${error instanceof Error ? error.message : String(error)}`);
    });
    const url = await deps.media(ctx.orgId, id, SENT_FILE_SECONDS);
    if (!url) throw new Refused("This server has no public address, so a service can't fetch a file from it.");
    links.set(id, url);
    return url;
  };
  const walk = async (value: unknown, depth: number): Promise<unknown> => {
    if (depth > 12) return value;
    if (typeof value === "string") {
      const id = value.trim().match(DRIVE_REF)?.[1];
      if (id) return link(id);
      // Some servers take an object written as JSON text (Metricool's `info`).
      if (value.includes('"drive:') && /^\s*[[{]/.test(value)) {
        let read: unknown;
        try {
          read = JSON.parse(value);
        } catch {
          return value;
        }
        return JSON.stringify(await walk(read, depth + 1));
      }
      return value;
    }
    if (Array.isArray(value)) return Promise.all(value.map((v) => walk(v, depth + 1)));
    if (typeof value !== "object" || value === null) return value;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = await walk(item, depth + 1);
    return out;
  };
  try {
    return { input: (await walk(input, 0)) as Record<string, unknown> };
  } catch (error) {
    if (error instanceof Refused) return { refused: error.message };
    throw error;
  }
}

const OFFSET_ASKED = /±HH:MM|[+-]HH:MM|timezone offset/i;
const NO_OFFSET = /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2}(?::\d{2})?)?$/;

/** A time without the UTC offset its field asks for, with the one of the call's own `timezone`. */
export function withOffsets(schema: unknown, input: Record<string, unknown>): Record<string, unknown> {
  const zone = input.timezone;
  const props = (schema as { properties?: Record<string, { description?: unknown }> } | null)?.properties;
  if (typeof zone !== "string" || !props) return input;
  const out = { ...input };
  for (const [key, value] of Object.entries(input)) {
    const said = props[key]?.description;
    if (typeof value !== "string" || typeof said !== "string" || !OFFSET_ASKED.test(said)) continue;
    const at = value.match(NO_OFFSET);
    if (!at) continue;
    const time = at[2] ?? (/^(to|end|until)/i.test(key) ? "T23:59:59" : "T00:00:00");
    const local = `${at[1]}${time.length === 6 ? `${time}:00` : time}`;
    const offset = offsetOf(zone, local);
    if (offset) out[key] = `${local}${offset}`;
  }
  return out;
}

function offsetOf(zone: string, local: string): string | null {
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" })
      .formatToParts(new Date(`${local}Z`))
      .find((p) => p.type === "timeZoneName")?.value;
    return part === "GMT" ? "+00:00" : (part?.match(/[+-]\d{2}:\d{2}/)?.[0] ?? null);
  } catch {
    return null;
  }
}
