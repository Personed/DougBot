import { randomBytes, timingSafeEqual } from "node:crypto";
import type { EventEmitter } from "node:events";
import { connect, createServer, type Socket } from "node:net";
import { dialUpstream, type EgressUpstream, upstreamFailures } from "@dougbot/adapters";
import { publicHostAddress, type ResolveHost, resolveHostDns } from "@dougbot/engine/net-guard";

/**
 * The only way out of the server's browser (docs/adr/doug-0062-doug-server-browser.md): an HTTP proxy on loopback
 * that its Chrome is started with. Every connection names its host; the proxy resolves it once, refuses a private,
 * loopback, link-local (cloud metadata) or reserved address (`publicHostAddress`), and connects to the address it
 * checked, never to the name again (DNS rebinding). Only the server's own Chrome may use it: each request carries the
 * proxy's random password, so another process on this machine can't borrow it to reach anything.
 */

/** Ports a page may reach: the web's own. */
export const PROXY_PORTS: ReadonlySet<number> = new Set([80, 443, 8080, 8443]);
/** The most a request's head may be before it is refused (a header block, never a body). */
const HEAD_MAX = 64 * 1024;
/** A connection that says nothing for this long is closed. */
const IDLE_MS = 60_000;

export interface BrowserProxy {
  /** `http://user:password@127.0.0.1:port`, for `agent-browser --proxy`. */
  url: string;
  /** The same proxy for one workspace's sessions: its pages may leave through its fixed IP (doug-0075). */
  urlFor(orgId: string): string;
  close(): Promise<void>;
}

export interface BrowserProxyOptions {
  resolve?: ResolveHost;
  /** Tests: where a checked address is connected to (default the address and port asked). */
  connectTo?: (address: string, port: number) => Socket;
  log?: { warn(message: string, data?: Record<string, unknown>): void };
  /**
   * The workspace's fixed IP (docs/adr/doug-0075-ip-fixo.md): a page on port 80 or 443 of a workspace's session
   * leaves through it when it has one, and this server's own way when it fails.
   */
  upstream?: (orgId: string) => Promise<EgressUpstream | null>;
  /** It failed several connections in a row: the server asks for another address. */
  failing?: (orgId: string) => void;
}

/** `host:port` of a CONNECT, or of an absolute `http://` request; null when it isn't one. */
export function targetOf(method: string, target: string): { host: string; port: number; path?: string } | null {
  if (method === "CONNECT") {
    const m = /^\[?([^\]\s]+?)\]?:(\d{1,5})$/.exec(target);
    if (!m?.[1] || !m[2]) return null;
    return { host: m[1].toLowerCase(), port: Number(m[2]) };
  }
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" || url.username || url.password) return null;
  return {
    host: url.hostname.replace(/^\[|\]$/g, "").toLowerCase(),
    port: url.port ? Number(url.port) : 80,
    path: `${url.pathname}${url.search}`,
  };
}

/** The head's lines, the request line first; null until the head is complete. */
function splitHead(buffer: Buffer): { lines: string[]; rest: Buffer } | null {
  const end = buffer.indexOf("\r\n\r\n");
  if (end < 0) return null;
  return { lines: buffer.subarray(0, end).toString("latin1").split("\r\n"), rest: buffer.subarray(end + 4) };
}

const header = (lines: string[], name: string) => {
  const lower = `${name.toLowerCase()}:`;
  const line = lines.find((l) => l.toLowerCase().startsWith(lower));
  return line ? line.slice(lower.length).trim() : null;
};

/** The headers a request goes on with: no proxy credentials, and one request per connection (each one checked). */
export function forwardedHead(lines: string[], path: string): string {
  const [requestLine = "", ...rest] = lines;
  const [method, , version = "HTTP/1.1"] = requestLine.split(" ");
  const kept = rest.filter((l) => !/^(proxy-authorization|proxy-connection|connection|keep-alive):/i.test(l));
  return [`${method} ${path || "/"} ${version}`, ...kept, "Connection: close", "", ""].join("\r\n");
}

export async function startBrowserProxy(options: BrowserProxyOptions = {}): Promise<BrowserProxy> {
  const resolve = options.resolve ?? resolveHostDns;
  const user = "dougbot";
  const password = randomBytes(24).toString("hex");
  const expected = Buffer.from(password);
  /** The workspace a session's credentials name (`o.<orgId>`), "" for the shared user, null when they are wrong. */
  const authorized = (value: string | null): string | null => {
    const basic = value ? /^basic\s+(\S+)$/i.exec(value)?.[1] : undefined;
    if (!basic) return null;
    const decoded = Buffer.from(basic, "base64").toString("utf8");
    const colon = decoded.indexOf(":");
    const name = decoded.slice(0, colon);
    const got = Buffer.from(decoded.slice(colon + 1));
    if (colon < 0 || got.length !== expected.length || !timingSafeEqual(got, expected)) return null;
    if (name === user) return "";
    return /^o\.[0-9a-f-]{36}$/i.test(name) ? name.slice(2) : null;
  };
  const failures = new Map<string, ReturnType<typeof upstreamFailures>>();
  const failuresOf = (orgId: string) => {
    let f = failures.get(orgId);
    if (!f) {
      f = upstreamFailures({ onFailing: () => options.failing?.(orgId) });
      failures.set(orgId, f);
    }
    return f;
  };
  /** A tunnel through the workspace's fixed IP, or null: none, not the web's ports, or it failed. */
  const throughFixedIp = async (orgId: string, to: { host: string; port: number }): Promise<Socket | null> => {
    if (!orgId || !options.upstream || (to.port !== 80 && to.port !== 443)) return null;
    const upstream = await options.upstream(orgId).catch(() => null);
    if (!upstream) return null;
    try {
      const tunnel = await dialUpstream(upstream, to, options.connectTo ? { connect: options.connectTo } : {});
      failuresOf(orgId).ok();
      return tunnel;
    } catch {
      failuresOf(orgId).failed();
      return null;
    }
  };
  const answer = (socket: Socket, status: string, extra: string[] = []) => {
    socket.end([`HTTP/1.1 ${status}`, ...extra, "Content-Length: 0", "Connection: close", "", ""].join("\r\n"));
  };

  const server = createServer((client) => {
    client.setTimeout(IDLE_MS, () => client.destroy());
    client.on("error", () => client.destroy());
    let buffer = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > HEAD_MAX) {
        client.off("data", onData);
        answer(client, "431 Request Header Fields Too Large");
        return;
      }
      const head = splitHead(buffer);
      if (!head) return;
      client.off("data", onData);
      client.pause();
      void handle(client, head.lines, head.rest);
    };
    client.on("data", onData);
  });

  async function handle(client: Socket, lines: string[], rest: Buffer) {
    const [method = "", target = ""] = (lines[0] ?? "").split(" ");
    // Chrome asks without credentials first and sends them once challenged.
    const orgId = authorized(header(lines, "proxy-authorization"));
    if (orgId === null) {
      answer(client, "407 Proxy Authentication Required", ['Proxy-Authenticate: Basic realm="dougbot"']);
      return;
    }
    const to = targetOf(method, target);
    if (!to) return answer(client, "400 Bad Request");
    if (!PROXY_PORTS.has(to.port)) return answer(client, "403 Forbidden");
    const checked = await publicHostAddress(to.host, resolve).catch(() => ({
      ok: false as const,
      reason: "unreachable",
    }));
    if (!checked.ok) {
      if (checked.reason === "blocked")
        options.log?.warn("server browser: refused a private address", { port: to.port });
      return answer(client, checked.reason === "blocked" ? "403 Forbidden" : "502 Bad Gateway");
    }
    // The workspace's fixed IP first (the name, so the proxy resolves it in Brazil), else the address checked here.
    const tunnel = await throughFixedIp(orgId, { host: to.host, port: to.port });
    const upstream =
      tunnel ??
      (options.connectTo
        ? options.connectTo(checked.address, to.port)
        : connect({ host: checked.address, port: to.port }));
    upstream.setTimeout(IDLE_MS, () => upstream.destroy());
    const closeBoth = () => {
      client.destroy();
      upstream.destroy();
    };
    upstream.on("error", () => {
      if (!client.destroyed && client.bytesWritten === 0) answer(client, "502 Bad Gateway");
      else closeBoth();
    });
    client.on("error", closeBoth);
    const begin = () => {
      if (method === "CONNECT") {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (rest.length > 0) upstream.write(rest);
      } else {
        upstream.write(forwardedHead(lines, to.path ?? "/"));
        if (rest.length > 0) upstream.write(rest);
      }
      client.pipe(upstream);
      upstream.pipe(client);
      upstream.resume();
      client.resume();
    };
    if (tunnel) begin();
    else upstream.once("connect", begin);
  }

  await new Promise<void>((ok, fail) => {
    // Bun's types leave the server's events out (as in the runner's `desktop-browser.ts`).
    (server as unknown as EventEmitter).once("error", fail);
    server.listen(0, "127.0.0.1", () => ok());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("the browser proxy has no port");
  return {
    url: `http://${user}:${password}@127.0.0.1:${address.port}`,
    urlFor: (orgId) => `http://o.${orgId}:${password}@127.0.0.1:${address.port}`,
    close: () => new Promise<void>((ok) => server.close(() => ok())),
  };
}
