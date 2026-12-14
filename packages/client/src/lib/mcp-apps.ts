import {
  boundedObject,
  cutBytes,
  MCP_APP_LIMITS,
  MCP_APP_PROTOCOL,
  type McpAppInfo,
  type McpAppToolResult,
} from "@talos/ui/mcp-apps";
import { BLOCK_VIEWPORT } from "./blocks";
import { isolatedPage } from "./isolated-page";
import { MCP_APP_SHIM } from "./mcp-app-shim";

/**
 * The host's side of an MCP App (SEP-1865, docs/adr/doug-0133-mcp-apps-inline-cards.md): the page it runs as, inside
 * the same sandbox with no network as a live block (`isolatedPage`), and what the app answers to what the page says
 * over `postMessage`. The page is a connected server's, not ours, so it gets the call's arguments and answer and
 * nothing more: it can't call a tool, read a resource or write anywhere. A message it wants sent and a link it wants
 * opened are only proposals the person acts on. Pure, so it can be tested without a browser.
 */

export const MCP_APP_MIN_HEIGHT = 24;
/** Until the page says how tall it is. */
export const MCP_APP_START_HEIGHT = 240;
export const MCP_APP_MAX_HEIGHT = 8000;
export const MCP_APP_MESSAGE_CHARS = 4000;
export const MCP_APP_URL_CHARS = 2048;
/** How long a page that asked to start has to say `initialized` before it gets the call's data anyway. */
export const MCP_APP_INITIALIZED_WAIT_MS = 1500;
/** How long a person's press inside the page speaks for what the page then does. */
export const MCP_APP_PRESS_MS = 5000;
/**
 * Growths by the very same step, one right after the other, past this are a page sized from its own frame (`100vh` and
 * a margin). Enough for a view that opens a part of itself over a few frames.
 */
const SAME_STEPS = 40;
/** Further apart than this, two growths aren't one run of them: a person adding rows one by one is never stopped. */
const STEP_GAP_MS = 500;
/** After our shim saw a page grow only because its frame did, how long the app's own next growth is put down to it. */
const FOLLOWS_MS = 200;

export interface McpAppHost {
  theme: "light" | "dark";
  locale: string;
  /** The frame's width, when known. */
  width?: number;
  timeZone?: string;
}

/** The app's whole document: the policy first, then our shim, then the server's page. */
export function mcpAppPage(html: string, theme: McpAppHost["theme"]): string {
  // The same color scheme as ours keeps a page with no background of its own see-through in its frame.
  return isolatedPage(html, `${BLOCK_VIEWPORT}<style>html{color-scheme:${theme}}</style>${MCP_APP_SHIM}`);
}

const ofShim = (raw: unknown) =>
  typeof raw === "object" && raw !== null ? (raw as { agentesMcpApp?: unknown; key?: unknown; up?: unknown }) : null;

/** Our shim said the page started. */
export const mcpAppStarted = (raw: unknown) => ofShim(raw)?.agentesMcpApp === "ready";

/**
 * The word our shim made up as the page started, known to it and to us alone: the page's own scripts run after it and
 * can't read it. Only the first one a page sends counts.
 */
export function mcpAppKey(raw: unknown): string | null {
  const m = ofShim(raw);
  return m?.agentesMcpApp === "ready" && typeof m.key === "string" && m.key !== "" ? m.key : null;
}

/** The person pressed inside the page (a real pointer, as our shim heard it): down, or let go. Null otherwise. */
export function mcpAppPress(raw: unknown, key: string | null): "down" | "up" | null {
  const m = ofShim(raw);
  if (!key || m?.agentesMcpApp !== "press" || m.key !== key) return null;
  return m.up === true ? "up" : "down";
}

export type McpAppEvent =
  | { type: "initialized" }
  | { type: "height"; height: number }
  /** Words the app proposes the person send: never sent by us. */
  | { type: "message"; text: string }
  /** An `http(s)` address the app asks to open: the person opens it. */
  | { type: "link"; url: string };

export interface McpAppReaction {
  /** JSON-RPC messages to post to the frame, in order. */
  send: Record<string, unknown>[];
  event?: McpAppEvent;
  /** The page asked to start: post `handOver()` after `MCP_APP_INITIALIZED_WAIT_MS` unless it said `initialized`. */
  awaitInitialized?: true;
}

const NOTHING: McpAppReaction = { send: [] };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const result = (id: string | number, value: Record<string, unknown>) => ({ jsonrpc: "2.0", id, result: value });
const failure = (id: string | number, code: number, message: string) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});
const notification = (method: string, params: Record<string, unknown>) => ({ jsonrpc: "2.0", method, params });

const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

/**
 * Marks that hide or reorder text on screen, which would make a proposal read as other than it is: every format
 * character (bidi controls, zero widths, the invisible "tag" letters that spell words only a model reads) and the
 * invisible letters and selectors beside them. The two joiners stay: emoji and several scripts are written with them.
 */
const UNREADABLE = /[\p{Cf}\u115f\u1160\u3164\uffa0\u{e0000}-\u{e0fff}]/gu;
const JOINERS = new Set(["\u200c", "\u200d"]);

/** Control characters go too, but for a new line and a tab. */
const readable = (text: string) =>
  text
    .replace(/\p{Cc}/gu, (c) => (c === "\n" || c === "\t" ? c : ""))
    .replace(UNREADABLE, (c) => (JOINERS.has(c) ? c : ""));

/** The words of a `ui/message`: its text blocks, plain, within the length a proposal may have. Empty: nothing to say. */
export function mcpAppMessageText(params: unknown): string {
  if (!isRecord(params) || (params.role !== undefined && params.role !== "user")) return "";
  const blocks = Array.isArray(params.content) ? params.content.slice(0, 50) : [params.content];
  const said = blocks
    .map((b) => (isRecord(b) && b.type === "text" && typeof b.text === "string" ? b.text.slice(0, 20_000) : ""))
    .filter(Boolean)
    .join("\n");
  return readable(said.replace(/\r\n?/g, "\n"))
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MCP_APP_MESSAGE_CHARS)
    .replace(/[\ud800-\udbff]$/, "")
    .trim();
}

/** An `http` or `https` address as the browser reads it, with no name or password in it; null for anything else. */
export function mcpAppLink(value: unknown): string | null {
  if (typeof value !== "string" || value.length > MCP_APP_URL_CHARS) return null;
  if (!/^https?:\/\//i.test(value.trim())) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password || !url.hostname) return null;
    return url.href.length > MCP_APP_URL_CHARS ? null : url.href;
  } catch {
    return null;
  }
}

/** The call's arguments and answer as the page is told them, within the limits whatever is stored. */
export function mcpAppData(app: Pick<McpAppInfo, "input" | "result">) {
  const input = boundedObject(app.input, MCP_APP_LIMITS.inputBytes) ?? {};
  const content = (Array.isArray(app.result?.content) ? app.result.content : [])
    .slice(0, 20)
    .flatMap((c) =>
      c && typeof c.text === "string"
        ? [{ type: "text" as const, text: cutBytes(c.text, MCP_APP_LIMITS.textBytes) }]
        : [],
    );
  const structured = boundedObject(app.result?.structuredContent, MCP_APP_LIMITS.structuredBytes);
  const answer: McpAppToolResult = {
    content,
    ...(structured ? { structuredContent: structured } : {}),
    ...(app.result?.isError ? { isError: true } : {}),
  };
  return { input, result: answer };
}

const dimensions = (width: number | undefined) => ({
  ...(width && width > 0 ? { width: Math.round(width) } : {}),
  maxHeight: MCP_APP_MAX_HEIGHT,
});

/**
 * One running page's conversation with us. A page loaded again gets a new bridge. `host` is read when the page asks, so
 * it hears the theme and width of that moment.
 */
export function createMcpAppBridge(app: McpAppInfo, host: () => McpAppHost, now: () => number = Date.now) {
  let told = false;
  /** The page asked to start and hasn't had the call's data yet. */
  let owed = false;
  /** The app reports its own height: our shim's measure is no longer heard. */
  let reportsOwnSize = false;
  /** The last height the page measured, and by how much it last grew, that many times in a row. */
  let measured = 0;
  let step = 0;
  let sameSteps = 0;
  let measuredAt = 0;
  /** When our shim last saw the page grow with its frame. */
  let followedAt = Number.NEGATIVE_INFINITY;

  function sized(params: unknown): McpAppReaction {
    if (!isRecord(params)) return NOTHING;
    const said = params.height;
    if (typeof said !== "number" || !Number.isFinite(said)) return NOTHING;
    // Growing only because we grew its frame (`100vh` and a margin): following it would never end.
    if (params.shim === true && params.follows === true) {
      followedAt = now();
      return NOTHING;
    }
    if (params.shim !== true) reportsOwnSize = true;
    else if (reportsOwnSize) return NOTHING;
    // A page not laid out (hidden, moving between windows) measures nothing: it keeps the height it had.
    if (said < 1) return NOTHING;
    const next = Math.min(MCP_APP_MAX_HEIGHT, Math.max(MCP_APP_MIN_HEIGHT, Math.ceil(said)));
    if (next === measured) return NOTHING;
    const grew = measured > 0 && next > measured ? next - measured : 0;
    const at = now();
    // The app's own report of that same growth.
    if (grew && params.shim !== true && at - followedAt < FOLLOWS_MS) {
      followedAt = Number.NEGATIVE_INFINITY;
      return NOTHING;
    }
    sameSteps = grew > 0 && grew === step && at - measuredAt < STEP_GAP_MS ? sameSteps + 1 : 0;
    step = grew;
    measured = next;
    measuredAt = at;
    // Growing with its own frame, it would never stop.
    if (sameSteps >= SAME_STEPS) return NOTHING;
    return { send: [], event: { type: "height", height: next } };
  }

  /**
   * The call's arguments and answer, in that order, once for each time the page asked to start: when it says
   * `initialized` (the specification's moment: its listeners are in place), or when the wait for that runs out.
   */
  function handOver(): Record<string, unknown>[] {
    if (!owed) return [];
    owed = false;
    const data = mcpAppData(app);
    return [
      notification("ui/notifications/tool-input", { arguments: data.input }),
      notification("ui/notifications/tool-result", { ...data.result }),
    ];
  }

  function initialize(id: string | number): McpAppReaction {
    const seen = host();
    told = true;
    owed = true;
    return {
      send: [
        result(id, {
          protocolVersion: MCP_APP_PROTOCOL,
          hostInfo: { name: "TALOS", version: "1" },
          hostCapabilities: { openLinks: {}, message: { text: {} } },
          hostContext: {
            theme: seen.theme,
            locale: seen.locale,
            ...(seen.timeZone ? { timeZone: seen.timeZone } : {}),
            displayMode: "inline",
            availableDisplayModes: ["inline"],
            platform: "web",
            containerDimensions: dimensions(seen.width),
          },
        }),
      ],
      awaitInitialized: true,
    };
  }

  function request(id: string | number, method: string, params: unknown): McpAppReaction {
    switch (method) {
      case "ui/initialize":
        return initialize(id);
      case "ping":
        return { send: [result(id, {})] };
      case "ui/request-display-mode":
        return { send: [result(id, { mode: "inline" })] };
      case "ui/message": {
        const text = mcpAppMessageText(params);
        if (!text) return { send: [failure(id, INVALID_PARAMS, "A message needs text")] };
        return { send: [result(id, {})], event: { type: "message", text } };
      }
      case "ui/open-link": {
        const url = mcpAppLink(isRecord(params) ? params.url : undefined);
        if (!url) return { send: [failure(id, INVALID_PARAMS, "Only http and https links open")] };
        return { send: [result(id, {})], event: { type: "link", url } };
      }
      // `tools/call`, `resources/read`, sampling, the model's context and the rest: nothing of the app's reaches the
      // server or the model, so no page gets around the Tool Gateway or an approval.
      default:
        return { send: [failure(id, METHOD_NOT_FOUND, "Method not found")] };
    }
  }

  return {
    handOver,
    /** What a message from the page asks for. Anything that isn't JSON-RPC is ignored. */
    receive(raw: unknown): McpAppReaction {
      if (!isRecord(raw) || raw.jsonrpc !== "2.0" || typeof raw.method !== "string") return NOTHING;
      const { id, method, params } = raw;
      if (typeof id === "string" || typeof id === "number") {
        if (typeof id === "string" && id.length > 200) return NOTHING;
        return request(id, method, params);
      }
      if (method === "ui/notifications/size-changed") return sized(params);
      if (method === "ui/notifications/initialized") return { send: handOver(), event: { type: "initialized" } };
      return NOTHING;
    },
    /** What to post when the theme or the frame's width changes; null before the page asked to start. */
    contextChanged(change: { theme?: McpAppHost["theme"]; width?: number }): Record<string, unknown> | null {
      if (!told) return null;
      return notification("ui/notifications/host-context-changed", {
        ...(change.theme ? { theme: change.theme } : {}),
        ...(change.width ? { containerDimensions: dimensions(change.width) } : {}),
      });
    },
  };
}
