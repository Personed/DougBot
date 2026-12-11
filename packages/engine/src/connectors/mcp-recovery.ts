import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";
import { MailError, OutboundAddressError } from "@talos/adapters";
import type { McpSession } from "./mcp";

/**
 * What a failed MCP session means and when it is tried again on a fresh one
 * (docs/adr/doug-0132-mcp-mid-turn-recovery.md). The rule for a tool call: once more when the call provably never ran;
 * when it may have, only if it only reads.
 */

/** `open`: opening the session, before anything asked of it left. `call`: after. */
export type McpPhase = "open" | "call";

export type McpFailureKind =
  /** The server refused the credentials. */
  | "auth"
  /** The server no longer has the session: it refused the request without running it. */
  | "session"
  /** The request never reached the server. */
  | "unreached"
  /** The connection died; the request may have arrived. */
  | "dropped"
  /** An HTTP 5xx. */
  | "server"
  | "timeout"
  /** The service in the middle (Composio) says it may work later. */
  | "busy"
  /** It will say the same again: a wrong address, a refused destination, a service this server lacks. */
  | "lasting"
  | "other";

export interface McpFailure {
  kind: McpFailureKind;
  phase: McpPhase;
  status?: number;
  /** The address didn't resolve. */
  unresolved?: boolean;
}

/** A server that took too long to list its tools. */
export class McpListTimeout extends Error {
  constructor(seconds: number) {
    super(`connector didn't list its tools in ${seconds} s`);
    this.name = "McpListTimeout";
  }
}

/** A streamable HTTP server's words for a session it doesn't have. */
const NO_SESSION =
  /session( id)? (was )?(not found|expired|terminated)|(no valid|invalid|unknown|missing|expired) (mcp[- ])?session|server not initialized/i;
const UNRESOLVED = /\b(ENOTFOUND|EAI_AGAIN)\b|^Couldn't find /;
const UNREACHED =
  /\b(ECONNREFUSED|ConnectionRefused|FailedToOpenSocket|EHOSTUNREACH|ENETUNREACH|EADDRNOTAVAIL|EPIPE)\b|^connect ETIMEDOUT|Unable to connect|before secure TLS connection was established|^Not connected$/;
const DROPPED =
  /\b(ECONNRESET|ECONNABORTED|ERR_STREAM_PREMATURE_CLOSE|ConnectionClosed)\b|socket hang up|socket connection was closed|other side closed|premature close|transport (is |was )?closed|connection (was )?(closed|reset|lost)|^(terminated|aborted)$/i;
const TIMED_OUT = /\bETIMEDOUT\b|timed out/i;
/** Node's words for a connection that was up and failed while its answer was awaited: the request had left. */
const FAILED_READING = /^read (EHOSTUNREACH|ENETUNREACH|ENETDOWN|EADDRNOTAVAIL)\b/;

const codeOf = (error: unknown) => {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === "string" ? code : "";
};

export function mcpFailure(error: unknown, phase: McpPhase): McpFailure {
  const of = (kind: McpFailureKind, more: Partial<McpFailure> = {}): McpFailure => ({ kind, phase, ...more });
  if (error instanceof UnauthorizedError) return of("auth", { status: 401 });
  if (error instanceof StreamableHTTPError) {
    const status = error.code ?? -1;
    if (status === 401 || status === 403) return of("auth", { status });
    // 404 once the session is open is the session gone; while opening it, nothing is at that address.
    if ((status === 404 && phase === "call") || ((status === 404 || status === 400) && NO_SESSION.test(error.message)))
      return of("session", { status });
    if (status >= 500) return of("server", { status });
    return of(status === 404 || status === 405 || status === 410 ? "lasting" : "other", { status });
  }
  if (error instanceof McpError) {
    if (error.code === ErrorCode.RequestTimeout) return of("timeout");
    if (error.code === ErrorCode.ConnectionClosed && /: Connection closed$/.test(error.message)) return of("dropped");
    return of("other");
  }
  if (error instanceof MailError) return of(error.retryable ? "busy" : "lasting");
  if (error instanceof OutboundAddressError) return of("lasting");
  if (error instanceof McpListTimeout) return of("timeout");
  if (!(error instanceof Error)) return of("other");
  if (error.name === "TimeoutError" || error.name === "AbortError") return of("timeout");
  // An answer arrived and couldn't be read. The error quotes it, so its words say nothing of the connection.
  if (error instanceof SyntaxError || error.name.endsWith("ZodError")) return of("other");
  if (FAILED_READING.test(error.message)) return of("dropped");
  const said = [codeOf(error), codeOf(error.cause), error.message];
  const any = (pattern: RegExp) => said.some((s) => pattern.test(s));
  if (any(UNRESOLVED)) return of("unreached", { unresolved: true });
  if (any(UNREACHED)) return of("unreached");
  if (any(DROPPED)) return of("dropped");
  if (any(TIMED_OUT)) return of("timeout");
  return of("other");
}

/** A listing only reads: tried once more after anything that may pass. A timeout isn't: it would double the wait. */
export const relists = ({ kind }: McpFailure) => ["session", "unreached", "dropped", "server", "busy"].includes(kind);

/**
 * A tool call, once more on a fresh session: when it never ran (the session didn't open, the server didn't have it, or
 * nothing reached it); when it may have run, only a call that only reads, and a 5xx only a gateway's (502, 503, 504).
 * Never after refused credentials, nor after a timeout.
 */
export function recalls(failure: McpFailure, readOnly: boolean) {
  const { kind, phase, status } = failure;
  if (kind === "session" || kind === "unreached") return true;
  if (phase === "open") return kind === "dropped" || kind === "server";
  if (!readOnly) return false;
  return kind === "dropped" || (kind === "server" && (status === 502 || status === 503 || status === 504));
}

/** The likely cause in our own words: nothing of the server's, so no secret it repeats. */
export function likelyCause({ kind, status, unresolved }: McpFailure): string | null {
  switch (kind) {
    case "auth":
      return status === 403
        ? "the server refused access with this connection's credentials (HTTP 403)"
        : "the server rejected this connection's credentials (HTTP 401), so it needs to be reconnected";
    case "session":
      return "the server's session expired or was lost";
    case "unreached":
      return unresolved
        ? "the server's address couldn't be found"
        : "the server couldn't be reached (it may be stopped or offline)";
    case "dropped":
      return "the connection to the server dropped";
    case "server":
      return `the server answered with an error (HTTP ${status})`;
    case "timeout":
      return "the server didn't answer in time";
    case "busy":
      return "the service behind this connection didn't answer";
    default:
      return status === 404 ? "there is no MCP server at its address (HTTP 404)" : null;
  }
}

const leads = new WeakMap<Error, string>();

/**
 * Our own words at the head of a diagnosed error's message, apart from what the server said: the Tool Gateway puts them
 * outside the block that marks outside text, so the model reads them as ours. Empty for any other error.
 */
export const diagnosisOf = (error: unknown) => (error instanceof Error ? (leads.get(error) ?? "") : "");

/** A failed call's error, opening with the likely cause. The error stays the one thrown (its class and code are read). */
export function diagnosed(
  error: unknown,
  call: { label: string; readOnly: boolean; failure: McpFailure; retried: boolean },
) {
  const cause = likelyCause(call.failure);
  if (!cause || !(error instanceof Error)) return error;
  const { kind, phase } = call.failure;
  const unsure = !call.readOnly && phase === "call" && ["dropped", "server", "timeout"].includes(kind);
  const lead = `${call.label}: ${cause}${call.retried ? ", also on a fresh session" : ""}.${
    unsure ? " The call may have reached the server: check whether it took effect before doing it again." : ""
  }`;
  try {
    error.message = `${lead} ${error.message}`;
    leads.set(error, lead);
  } catch {
    // An abort's message (a DOMException's) can't be written.
  }
  return error;
}

/** How long before the second try. */
export const RETRY_PAUSE_MS = 150;

/**
 * `use` on a session of its own, and once more on another when `again` says its failure may be tried, or `unsatisfied`
 * says its answer should be asked for again.
 */
export async function onFreshSession<T>(
  open: () => Promise<McpSession>,
  use: (session: McpSession) => Promise<T>,
  how: {
    again: (failure: McpFailure) => boolean;
    unsatisfied?: (result: T) => boolean;
    /** Nobody waits for the answer any more: no second try. */
    abandoned?: () => boolean;
    retrying?: (failure: McpFailure | null) => void;
    failed?: (failure: McpFailure, retried: boolean) => void;
  },
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    let phase: McpPhase = "open";
    const first = () => attempt === 1 && !how.abandoned?.();
    let failure: McpFailure | null = null;
    try {
      const session = await open();
      try {
        phase = "call";
        const result = await use(session);
        if (!(first() && how.unsatisfied?.(result))) return result;
      } finally {
        await session.close().catch(() => {});
      }
    } catch (error) {
      failure = mcpFailure(error, phase);
      if (!(first() && how.again(failure))) {
        how.failed?.(failure, attempt > 1);
        throw error;
      }
    }
    how.retrying?.(failure);
    await Bun.sleep(RETRY_PAUSE_MS);
  }
}

/** A server's words for a tool it no longer has, or for input its listed schema no longer takes. */
const TOOL_CHANGED =
  /unknown tool|no such tool|tool\b[^\n]{0,80}\b(not found|does not exist|doesn't exist|is not available)|input validation error|invalid arguments for tool|invalid (tool )?input schema/i;

/**
 * Whether a call's failure (what it threw, or an error result's words) says the connection's tools changed since they
 * were listed: its listing is read again on the next turn instead of served from the cache.
 */
export function toolsChanged(said: unknown): boolean {
  if (said instanceof McpError && said.code === ErrorCode.InvalidParams) return true;
  const words = said instanceof Error ? said.message : typeof said === "string" ? said : "";
  return TOOL_CHANGED.test(words.slice(0, 2000));
}
