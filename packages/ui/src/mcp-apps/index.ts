/**
 * MCP Apps (SEP-1865, docs/adr/doug-0133-mcp-apps-inline-cards.md): what the server keeps of a connected app's
 * interactive view and what the apps hand it. Shared by the engine (which captures the view) and the client's bridge
 * (which runs it), so both read the same names and the same limits. Pure: no DOM, no server.
 */

/** The capability a client advertises, under `capabilities.extensions`. */
export const MCP_UI_EXTENSION = "io.modelcontextprotocol/ui";
/** The only MIME type shown as an app. */
export const MCP_APP_MIME = "text/html;profile=mcp-app";
/** The protocol version the apps' bridge speaks. */
export const MCP_APP_PROTOCOL = "2026-01-26";

export const MCP_APP_LIMITS = {
  uriChars: 2048,
  /** The app's own HTML (UTF-8 bytes). */
  htmlBytes: 512 * 1024,
  /** The call's arguments, as JSON bytes. */
  inputBytes: 64 * 1024,
  /** The result's text, bytes. */
  textBytes: 64 * 1024,
  /** The result's `structuredContent`, as JSON bytes. */
  structuredBytes: 256 * 1024,
  jsonDepth: 32,
  jsonNodes: 20_000,
};

/** A connected app's result as its view receives it (`ui/notifications/tool-result`). */
export interface McpAppToolResult {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

/** What is kept beside a view's HTML: which call it shows, and what that call was given and answered. Never a header. */
export interface McpAppInfo {
  /** The server's `ui://` resource. */
  uri: string;
  /** The connection's name, as people read it. */
  server: string;
  /** The server's own tool name. */
  tool: string;
  /** What the card calls the tool. */
  title: string;
  /** The service's id, for its mark (a catalog connector or a one-click preset). */
  service?: string;
  /** A server connected by address: its own icon (`/api/app/connector-icons/…`). */
  icon?: string;
  input: Record<string, unknown>;
  result: McpAppToolResult;
  /** Part of the call or of its answer was too large to keep. */
  truncated?: boolean;
}

const URI_BAD = /[\s\p{Cc}<>"'`\\]/u;

/** A `ui://` address of a bounded length with something after the scheme; null for anything else. */
export function uiResourceUri(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MCP_APP_LIMITS.uriChars) return null;
  if (!value.startsWith("ui://") || value.length <= 5 || URI_BAD.test(value)) return null;
  try {
    return new URL(value).protocol === "ui:" ? value : null;
  } catch {
    return null;
  }
}

/** `text/html;profile=mcp-app`, however it is spaced or cased; other parameters are allowed. */
export function isMcpAppMime(value: unknown): boolean {
  if (typeof value !== "string" || value.length > 200) return false;
  const [type, ...params] = value
    .toLowerCase()
    .split(";")
    .map((part) => part.trim());
  return type === "text/html" && params.some((p) => p.replace(/\s|"/g, "") === "profile=mcp-app");
}

const encoder = new TextEncoder();
export const utf8Bytes = (text: string) => encoder.encode(text).byteLength;

/** `text` cut at `maxBytes` of UTF-8, never in the middle of a character. */
export function cutBytes(text: string, maxBytes: number): string {
  // Four bytes a character at most: a short text needs no encoding.
  if (text.length * 4 <= maxBytes) return text;
  const bytes = encoder.encode(text.length > maxBytes ? text.slice(0, maxBytes) : text);
  if (bytes.byteLength <= maxBytes) return text.length > maxBytes ? text.slice(0, maxBytes) : text;
  let end = maxBytes;
  while (end > 0 && ((bytes[end] as number) & 0xc0) === 0x80) end--;
  return new TextDecoder().decode(bytes.subarray(0, end));
}

class TooBig extends Error {}

/**
 * A plain JSON copy of `value`, or undefined when it can't be one within the limits: a cycle, nested too deep, too many
 * values or too long. Walked before anything is serialized, so a huge or circular answer costs no more than its limit.
 * `text`: applied to every string and key on the way (a secret a server echoes is masked there).
 */
export function boundedJson(value: unknown, maxBytes: number, text: (s: string) => string = (s) => s): unknown {
  let nodes = 0;
  let chars = 0;
  const path = new Set<object>();
  const said = (s: string) => {
    chars += s.length;
    if (chars > maxBytes) throw new TooBig();
    return text(s);
  };
  const walk = (v: unknown, depth: number): unknown => {
    if (++nodes > MCP_APP_LIMITS.jsonNodes || depth > MCP_APP_LIMITS.jsonDepth) throw new TooBig();
    if (v === null || typeof v === "boolean") return v;
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (typeof v === "string") return said(v);
    if (typeof v !== "object") return undefined;
    if (path.has(v)) throw new TooBig();
    path.add(v);
    let out: unknown;
    if (Array.isArray(v)) {
      if (v.length > MCP_APP_LIMITS.jsonNodes) throw new TooBig();
      out = v.map((item) => walk(item, depth + 1) ?? null);
    } else {
      out = Object.fromEntries(
        Object.keys(v).flatMap((key) => {
          const item = walk((v as Record<string, unknown>)[key], depth + 1);
          return item === undefined ? [] : [[said(key), item] as [string, unknown]];
        }),
      );
    }
    path.delete(v);
    return out;
  };
  try {
    const copy = walk(value, 0);
    if (copy === undefined) return undefined;
    return utf8Bytes(JSON.stringify(copy)) > maxBytes ? undefined : copy;
  } catch {
    // Too big, or an object that throws when read.
    return undefined;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** `boundedJson` for a JSON object: undefined for anything else or past the limits. */
export function boundedObject(value: unknown, maxBytes: number, text?: (s: string) => string) {
  if (!isRecord(value)) return undefined;
  const copy = boundedJson(value, maxBytes, text);
  return isRecord(copy) ? copy : undefined;
}
