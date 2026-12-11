import { randomBytes, timingSafeEqual } from "node:crypto";
import type { EventEmitter } from "node:events";
import { createServer, type Socket } from "node:net";
import { dialUpstream, type EgressUpstream, isEgressTarget, STREAM_CLOSE, upstreamFailures } from "@talos/adapters";
import type { EgressRelay } from "./egress-share";
import { serverLending } from "./machines";
import { publicHostAddress, type ResolveHost, resolveHostDns } from "./net-guard";

const READY = "HTTP/1.1 200 Connection Established\r\n\r\n";
/** The proxy's user for a tunnel through the workspace's fixed IP instead of a lent computer. */
const FIXED = "fixed.";
const answer = (status: string) => `HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`;
const failed = (code: number | undefined) =>
  answer(
    code === STREAM_CLOSE.notFound
      ? "504 Gateway Timeout"
      : code === STREAM_CLOSE.refused || code === STREAM_CLOSE.forbidden
        ? "403 Forbidden"
        : "502 Bad Gateway",
  );

/**
 * ADR 0237 on a self-hosted server: the server's own reads of web pages for an organization's agents (`web_fetch`,
 * the DuckDuckGo page) go out through a computer that lends that organization its internet. Bun's `fetch` reaches a
 * lent connection through a CONNECT proxy on 127.0.0.1, port chosen at start, that only this process holds the key to
 * (`Proxy-Authorization: Basic <orgId>:<token>`, a fresh token each start); each tunnel is a leg of the relay
 * (`EgressRelay.connect`).
 */
export function createEgressFetch(
  relay: Pick<EgressRelay, "connect" | "lending">,
  fixed: {
    /** The workspace's fixed IP's proxy now (docs/adr/doug-0075-ip-fixo.md), or null. */
    upstream?: (orgId: string) => Promise<EgressUpstream | null>;
    /** It failed several connections in a row: ask for another address. */
    failing?: (orgId: string) => void;
    resolveHost?: ResolveHost | undefined;
    /** Tests: where the fixed IP's proxy is reached. */
    connect?: (host: string, port: number) => Socket;
  } = {},
) {
  const token = Buffer.from(randomBytes(24).toString("base64url"));
  let listening: Promise<number> | null = null;
  const failures = new Map<string, ReturnType<typeof upstreamFailures>>();
  const failuresOf = (orgId: string) => {
    let f = failures.get(orgId);
    if (!f) {
      f = upstreamFailures({ onFailing: () => fixed.failing?.(orgId) });
      failures.set(orgId, f);
    }
    return f;
  };

  /**
   * A tunnel through the workspace's fixed IP (`fixed.<orgId>` as the proxy's user): to a public address only, checked
   * here before the proxy resolves the name itself.
   */
  async function throughFixedIp(client: Socket, orgId: string, target: { host: string; port: number }, early: Buffer) {
    const upstream = await fixed.upstream?.(orgId).catch(() => null);
    if (!upstream) return void client.end(answer("502 Bad Gateway"));
    const checked = await publicHostAddress(target.host, fixed.resolveHost ?? resolveHostDns).catch(() => null);
    if (!checked?.ok) return void client.end(answer("403 Forbidden"));
    let tunnel: Socket;
    try {
      tunnel = await dialUpstream(upstream, target, fixed.connect ? { connect: fixed.connect } : {});
    } catch {
      failuresOf(orgId).failed();
      return void client.end(answer("502 Bad Gateway"));
    }
    failuresOf(orgId).ok();
    if (client.destroyed) return void tunnel.destroy();
    client.write(READY);
    if (early.length > 0) tunnel.write(early);
    tunnel.on("error", () => client.destroy());
    client.on("error", () => tunnel.destroy());
    client.on("close", () => tunnel.destroy());
    tunnel.pipe(client);
    client.pipe(tunnel);
    tunnel.resume();
    client.resume();
  }

  const orgOf = (head: string): string | null => {
    const basic = /\r\nproxy-authorization:[ \t]*basic[ \t]+(\S+)/i.exec(head)?.[1];
    if (!basic) return null;
    const [orgId = "", key = ""] = Buffer.from(basic, "base64").toString("utf8").split(":");
    const given = Buffer.from(key);
    return orgId && given.length === token.length && timingSafeEqual(given, token) ? orgId : null;
  };

  const serve = (client: Socket) => {
    let buf = Buffer.alloc(0);
    client.on("error", () => undefined);
    const timer = setTimeout(() => client.destroy(), 30_000);
    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const end = buf.indexOf("\r\n\r\n");
      if (end < 0) {
        if (buf.length > 8192) client.destroy();
        return;
      }
      client.off("data", onData);
      client.pause();
      const head = buf.toString("latin1", 0, end + 2);
      const m = /^CONNECT ([^\s:]+):(\d{1,5}) HTTP\/1\.[01]\r\n/.exec(head);
      const user = orgOf(head);
      if (!user) return void client.end(answer("407 Proxy Authentication Required"));
      const target = m ? { host: m[1] as string, port: Number(m[2]) } : null;
      if (!target || !isEgressTarget(target)) return void client.end(answer("403 Forbidden"));
      const early = buf.subarray(end + 4);
      if (user.startsWith(FIXED)) {
        clearTimeout(timer);
        return void throughFixedIp(client, user.slice(FIXED.length), target, early);
      }
      const orgId = user;
      let ready = false;
      const leg = relay.connect(orgId, target, {
        send(data) {
          if (typeof data !== "string") return void client.write(data);
          if (ready || !data.includes('"stream.ready"')) return;
          ready = true;
          clearTimeout(timer);
          client.write(READY);
          if (early.length > 0) leg.data(new Uint8Array(early));
          client.resume();
        },
        close(code) {
          clearTimeout(timer);
          if (ready) client.destroy();
          else client.end(failed(code));
        },
        buffered: () => client.writableLength,
      });
      client.on("data", (bytes: Buffer) => leg.data(new Uint8Array(bytes)));
      client.on("close", () => leg.closed());
    };
    client.on("data", onData);
  };

  const start = () => {
    listening ??= new Promise<number>((resolve, reject) => {
      const server = createServer(serve);
      (server as unknown as EventEmitter).once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port));
      // The proxy never keeps a process up on its own.
      server.unref();
    }).catch((error: unknown) => {
      listening = null;
      throw error;
    });
    return listening;
  };

  const api = {
    /**
     * A `fetch` whose connections go out through the computer that lends `orgId` its internet, or null when none
     * does now (or this server lends none): the caller then goes its usual way.
     */
    async lentFetch(orgId: string): Promise<typeof fetch | null> {
      if (!serverLending() || !(await relay.lending(orgId).catch(() => false))) return null;
      const port = await start();
      const proxy = `http://${encodeURIComponent(orgId)}:${token.toString()}@127.0.0.1:${port}`;
      return ((url: string | URL | Request, init?: RequestInit) => fetch(url, { ...init, proxy })) as typeof fetch;
    },
    /** A `fetch` through the workspace's fixed IP (docs/adr/doug-0075-ip-fixo.md), or null while it has none. */
    async fixedFetch(orgId: string): Promise<typeof fetch | null> {
      if (!(await fixed.upstream?.(orgId).catch(() => null))) return null;
      const port = await start();
      const proxy = `http://${encodeURIComponent(`${FIXED}${orgId}`)}:${token.toString()}@127.0.0.1:${port}`;
      return ((url: string | URL | Request, init?: RequestInit) => fetch(url, { ...init, proxy })) as typeof fetch;
    },
    /**
     * The workspace's way out for the server's own reads (docs/adr/doug-0075-ip-fixo.md): a lending computer first
     * (ADR 0237), its fixed IP when none lends or the lent connection fails, null when it has neither (the caller then
     * goes out this server's own way, and after both failed too).
     */
    async wayOut(orgId: string): Promise<typeof fetch | null> {
      const [lent, fixedIp] = await Promise.all([api.lentFetch(orgId), api.fixedFetch(orgId)]);
      if (!lent) return fixedIp;
      if (!fixedIp) return lent;
      return ((url: string | URL | Request, init?: RequestInit) =>
        lent(url, init).catch(() => fixedIp(url, init))) as typeof fetch;
    },
  };
  return api;
}

export type EgressFetch = ReturnType<typeof createEgressFetch>;
