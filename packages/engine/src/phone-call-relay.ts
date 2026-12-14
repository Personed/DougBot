import { createHash, randomBytes } from "node:crypto";

/**
 * In-app audio relay for taking over a live Doug phone call (docs/adr/doug-0035-phone-calls.md).
 * The client opens a WebSocket to `/api/phone-calls/relay?ticket=<one-use-ticket>` and streams 16-bit PCM frames
 * while receiving the remote party's PCM frames and JSON control events; this server bridges to the calling service's
 * authenticated WebSocket so the service token never leaves the server.
 */
export const PHONE_RELAY_PATH = "/api/phone-calls/relay";

const TICKET_TTL_MS = 60_000;
const MAX_BUFFERED_OUTGOING = 64;

export interface PhoneRelayClient {
  text(data: string): void;
  binary(pcm: Uint8Array): void;
  close(code?: number, reason?: string): void;
}

export interface PhoneRelayUpstreamSocket {
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
}

export interface PhoneRelayUpstreamCallbacks {
  open(): void;
  text(data: string): void;
  binary(pcm: Uint8Array): void;
  close(code?: number, reason?: string): void;
}

export type PhoneRelaySocketFactory = (
  url: string,
  token: string,
  callbacks: PhoneRelayUpstreamCallbacks,
) => PhoneRelayUpstreamSocket;

interface PendingPhoneRelay {
  callId: string;
  orgId: string;
  userId: string;
  upstreamUrl: string;
  upstreamToken: string;
  sampleRate: number;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
}

const pendingPhoneRelays = new Map<string, PendingPhoneRelay>();

const hashTicket = (ticket: string) => createHash("sha256").update(ticket).digest("hex");

function unref<T>(timer: T): T {
  (timer as { unref?: () => void }).unref?.();
  return timer;
}

/**
 * Resolves a calling service's takeover WebSocket URL safely against `lineUrl`.
 * Accepts a relative path (`/call/...`) or an absolute `ws:`/`wss:` URL on the exact same host (`hostname` + `port`).
 */
export function resolvePhoneRelayWsUrl(lineUrl: string, rawWsUrl: string): string | null {
  const trimmed = rawWsUrl.trim();
  if (!trimmed) return null;
  let base: URL;
  try {
    base = new URL(lineUrl);
  } catch {
    return null;
  }
  const expectedProto = base.protocol === "http:" ? "ws:" : "wss:";
  let resolved: URL;
  try {
    resolved = trimmed.startsWith("/") ? new URL(trimmed, `${expectedProto}//${base.host}`) : new URL(trimmed);
  } catch {
    return null;
  }
  if (resolved.protocol !== "ws:" && resolved.protocol !== "wss:") return null;
  if (resolved.hostname.toLowerCase() !== base.hostname.toLowerCase()) return null;
  if (resolved.port !== base.port) return null;
  if (resolved.username || resolved.password) return null;
  return resolved.toString();
}

/** Issues a single-use 60-second ticket for connecting to `/api/phone-calls/relay`. */
export function issuePhoneRelayTicket(input: {
  callId: string;
  orgId: string;
  userId: string;
  upstreamUrl: string;
  upstreamToken: string;
  sampleRate: number;
}) {
  const ticket = randomBytes(24).toString("hex");
  const key = hashTicket(ticket);
  const timer = unref(
    setTimeout(() => {
      pendingPhoneRelays.delete(key);
    }, TICKET_TTL_MS),
  );
  pendingPhoneRelays.set(key, {
    ...input,
    expiresAt: Date.now() + TICKET_TTL_MS,
    timer,
  });
  return {
    ticket,
    path: PHONE_RELAY_PATH,
    sampleRate: input.sampleRate,
  };
}

/** Checks whether a takeover ticket is currently waiting for its WebSocket upgrade. */
export function phoneRelayWaiting(ticket: string): boolean {
  const entry = pendingPhoneRelays.get(hashTicket(ticket));
  return Boolean(entry && entry.expiresAt >= Date.now());
}

/** Bun WebSocket connector to the calling service's takeover endpoint with Bearer authorization. */
export const bunPhoneRelaySocket: PhoneRelaySocketFactory = (url, token, callbacks) => {
  const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } } as unknown as string[]);
  ws.binaryType = "arraybuffer";
  ws.onopen = () => callbacks.open();
  ws.onmessage = (e) => {
    if (typeof e.data === "string") {
      callbacks.text(e.data);
    } else if (e.data instanceof ArrayBuffer) {
      callbacks.binary(new Uint8Array(e.data));
    } else if (ArrayBuffer.isView(e.data)) {
      callbacks.binary(new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength));
    }
  };
  ws.onclose = (e) => callbacks.close(e.code, e.reason);
  ws.onerror = () => callbacks.close(1011, "upstream_error");
  return {
    send: (data) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(data);
    },
    close: (code, reason) => ws.close(code, reason),
  };
};

/**
 * The code the person's socket closes with when the calling service's closes: 1000 and the application range
 * (3000–4999) pass on; nothing said is 1000; anything else, the reserved codes a socket may not send (1005, 1006, 1015)
 * among them, becomes 1011, since closing with one of those throws and would leave the person's socket open.
 */
export function clientCloseCode(code: number | undefined) {
  if (!code || code === 1000) return 1000;
  if (code >= 3000 && code <= 4999) return code;
  return 1011;
}

/**
 * Consumes a takeover ticket and bridges the browser/app socket with the calling service's authenticated socket.
 * Returns null if the ticket is unknown or expired.
 */
export function openPhoneRelay(
  ticket: string,
  client: PhoneRelayClient,
  options?: { openSocket?: PhoneRelaySocketFactory; onClose?: () => void },
) {
  const key = hashTicket(ticket);
  const entry = pendingPhoneRelays.get(key);
  pendingPhoneRelays.delete(key);
  if (entry) clearTimeout(entry.timer);
  if (!entry || entry.expiresAt < Date.now()) return null;

  const openSocket = options?.openSocket ?? bunPhoneRelaySocket;
  let upstream: PhoneRelayUpstreamSocket | null = null;
  let upstreamOpen = false;
  let closed = false;
  const buffered: (string | Uint8Array)[] = [];

  const shutdown = (fromUpstream: boolean, code = 1000, reason = "ended") => {
    if (closed) return;
    closed = true;
    buffered.length = 0;
    try {
      if (!fromUpstream) upstream?.close(code, reason);
    } catch {}
    try {
      if (fromUpstream) client.close(code, reason);
    } catch {}
    options?.onClose?.();
  };

  try {
    upstream = openSocket(entry.upstreamUrl, entry.upstreamToken, {
      open: () => {
        if (closed) return;
        upstreamOpen = true;
        while (buffered.length > 0) {
          const next = buffered.shift();
          if (next !== undefined) upstream?.send(next);
        }
      },
      text: (data) => {
        if (!closed) client.text(data);
      },
      binary: (pcm) => {
        if (!closed) client.binary(pcm);
      },
      close: (code, reason) => shutdown(true, clientCloseCode(code), reason || "ended"),
    });
  } catch {
    shutdown(true, 1011, "unavailable");
    return null;
  }

  return {
    message(data: string | Uint8Array) {
      if (closed) return;
      if (!upstreamOpen) {
        if (buffered.length < MAX_BUFFERED_OUTGOING) buffered.push(data);
        return;
      }
      upstream?.send(data);
    },
    close() {
      shutdown(false, 1000, "client_closed");
    },
  };
}
