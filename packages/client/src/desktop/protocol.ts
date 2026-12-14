import type { Seat } from "../lib/seat";
import { type SocketBase, socketUrl } from "../realtime/socket-url";

/** What the screen shows. */
export type DesktopViewState =
  /** The socket opens, or the screen starts: opening it starts a screen that isn't running. */
  | "connecting"
  | "live"
  /** Someone else is in control: their screen stays theirs until they hand it back. */
  | "hidden"
  /** The computer is offline, or its socket is on another server (retrying). */
  | "offline"
  /** As many viewers as the screen takes, or too many opens in a minute (retrying). */
  | "busy"
  /** The computer shows as many screens as its memory allows (`desktop_busy`): "Tentar de novo". */
  | "noRoom"
  /** Its owner paused the computer: control waits for the resume (retrying). */
  | "paused"
  /** The agent or its workspace is held and its screen isn't running: nothing starts it until the hold ends. */
  | "held"
  | "forbidden"
  /** The agentes app on the computer is too old for screens. */
  | "outdated"
  /** Its switch is off on the computer, it can't run screens, or the agent may not use one. */
  | "unavailable"
  /** The computer ended the stream for good: only "Tentar de novo" opens it again. */
  | "ended";

/** How the panel opens the screen again after a close: at once, after a wait (`desktopRetryMs`), or not by itself. */
export type DesktopRetry = "now" | "later" | "never";

/** A person's stream of the desktop: watching it, or in control of it. */
export type DesktopMode = "watch" | "control";

/** Close codes of the viewer sockets; mirrors `STREAM_CLOSE` in packages/adapters/src/machine-protocol.ts. */
export const DESKTOP_CLOSE = {
  normal: 1000,
  forbidden: 4403,
  notFound: 4404,
  hidden: 4409,
  controlEnded: 4410,
  tooMany: 4429,
  refused: 4502,
  unreachable: 4503,
} as const;

/**
 * What a viewer socket's close means for the panel; `reason` is the server's (4502: the computer's error code).
 * `preview`: a browser card's view (ADR 0058 §7), which never waits on the screen by itself: only a dropped socket
 * opens it again, anything else puts the card back on its browser's frames.
 */
export function desktopCloseState(
  code: number,
  reason = "",
  o: { preview?: boolean } = {},
): { state: DesktopViewState; retry: DesktopRetry } {
  const next = closeState(code, reason);
  if (!o.preview) return next;
  // The screen isn't running, and a card never starts it.
  if (code === DESKTOP_CLOSE.refused && reason === "desktop_off") return { state: "ended", retry: "never" };
  return next.state === "connecting" ? next : { ...next, retry: "never" };
}

function closeState(code: number, reason: string): { state: DesktopViewState; retry: DesktopRetry } {
  switch (code) {
    // Control isn't this person's (any more): open again, now as a watcher.
    case DESKTOP_CLOSE.controlEnded:
      return { state: "connecting", retry: "now" };
    case DESKTOP_CLOSE.hidden:
      return { state: "hidden", retry: "later" };
    case DESKTOP_CLOSE.forbidden:
      return { state: "forbidden", retry: "never" };
    case DESKTOP_CLOSE.notFound:
      return { state: "unavailable", retry: "never" };
    case DESKTOP_CLOSE.tooMany:
      return { state: "busy", retry: "later" };
    case DESKTOP_CLOSE.unreachable:
      return { state: "offline", retry: "later" };
    case DESKTOP_CLOSE.normal:
      return { state: "ended", retry: "never" };
    case DESKTOP_CLOSE.refused:
      // An older computer refuses a screen that isn't running: the server starts it, the next try opens it.
      if (reason === "desktop_off") return { state: "connecting", retry: "later" };
      if (reason === "desktop_busy") return { state: "noRoom", retry: "never" };
      if (reason === "machine_paused") return { state: "paused", retry: "later" };
      if (reason === "held") return { state: "held", retry: "later" };
      if (reason === "runner_outdated") return { state: "outdated", retry: "never" };
      if (reason === "not_allowed" || reason === "desktop_unavailable") return { state: "unavailable", retry: "never" };
      return { state: "connecting", retry: "later" };
    // 1001 the server restarts, 1006 the network dropped, 1013 too slow, 4408 the computer was late…
    default:
      return { state: "connecting", retry: "later" };
  }
}

/** Waits between tries to open the screen again: 1 s, then up to 10 s. */
const RETRY_MS = [1000, 2000, 5000, 10_000];
export const desktopRetryMs = (attempt: number) => RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)] ?? 10_000;

/**
 * A person's socket to the agent's desktop (raw RFB). `switches`: it takes its mode changing in place (ADR 0058 §17),
 * with `{"type":"mode"}` text frames around each new RFB session (`DesktopLink` in the web app). `preview`: a browser
 * card's view (ADR 0058 §7), which only watches and never changes mode.
 */
export function desktopSocketUrl(
  base: SocketBase,
  v: { orgId: string; agentId: string; mode: DesktopMode; switches?: boolean; preview?: boolean; seat?: Seat },
) {
  // In this order, one key at a time: an optional key may not be undefined in the address's parameters.
  const params: Record<string, string | number> = { orgId: v.orgId, agentId: v.agentId };
  if (v.seat) params.seat = v.seat;
  if (v.preview) params.preview = 1;
  else if (v.switches) params.switch = 1;
  params.mode = v.preview ? "watch" : v.mode;
  return socketUrl(base, "/api/desktop", params);
}

/** The mode a desktop socket's text frame names (`{"type":"mode","mode"}`, ADR 0058 §17); null for any other. */
export function desktopModeFrame(text: string): DesktopMode | null {
  try {
    const frame = JSON.parse(text) as { type?: unknown; mode?: unknown };
    return frame.type === "mode" && (frame.mode === "watch" || frame.mode === "control") ? frame.mode : null;
  } catch {
    return null;
  }
}

/**
 * Xvnc's MaxCutText (its default): a larger clipboard from a viewer is dropped without a word. It counts what noVNC
 * sends: UTF-8 with every line break as CRLF, and a NUL at the end. The agent's browser takes the same at most: a
 * paste goes in 10,000-character frames, and the server takes 60 frames a second.
 */
export const PASTE_MAX_BYTES = 262_144;

/** What a text takes on the desktop's clipboard, in the bytes `PASTE_MAX_BYTES` counts. */
export const pasteBytes = (text: string) =>
  new TextEncoder().encode(text.replace(/\r\n|\r|\n/g, "\r\n")).byteLength + 1;
