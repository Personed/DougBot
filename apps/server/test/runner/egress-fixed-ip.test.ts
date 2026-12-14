import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createFakeUpstreamProxy } from "@talos/adapters";
import { type EgressUpstream, STREAM_CLOSE } from "@talos/adapters/machine-protocol";
import { setEgressProxy, startEgressProxy, startEgressRelay } from "../../runner/egress-relay";
import { type HandlerContext, handleRequest } from "../../runner/handlers";
import type { DataListener, DataSocket } from "../../runner/streams";

// docs/adr/doug-0075-ip-fixo.md: the runner chains its loopback proxy (and the workspace computer's relay socket) to
// the workspace's fixed IP when nobody lends, and falls back to its own way when it fails.

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  setEgressProxy(null);
  for (const fn of cleanup.splice(0)) await fn();
});

async function until(done: () => boolean, what: string) {
  for (let i = 0; i < 400; i++) {
    if (done()) return;
    await Bun.sleep(5);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const home = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "egress-fixed-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

/** A public site reached the computer's own way (dialed at its resolved address). */
async function site() {
  const server: Server = createServer((c) => c.on("data", () => c.write("direct!")));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  cleanup.push(() => server.close());
  return (server.address() as { port: number }).port;
}

async function ask(port: number, target: string, then: string) {
  const client: Socket = connect(port, "127.0.0.1");
  cleanup.push(() => client.destroy());
  let got = "";
  client.on("data", (d: Buffer) => {
    got += d.toString("latin1");
  });
  client.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
  await until(() => got.includes("\r\n\r\n"), "the proxy's answer");
  const head = got;
  client.write(then);
  await until(() => got.length > head.length, "the far side's answer");
  return got.slice(head.length);
}

function fakeData() {
  let listener: DataListener | null = null;
  const socket: DataSocket = {
    send: (data) => {
      if (typeof data !== "string") listener?.bytes(new TextEncoder().encode("lent!"));
    },
    close: () => listener?.closed(),
    bufferedAmount: 0,
    listen: (on) => {
      listener = on;
    },
  };
  return socket;
}

const PUBLIC = "93.184.216.34";

async function setupProxy(o: { lent: boolean; upstream: EgressUpstream | null; resolveTo?: string }) {
  const sitePort = await site();
  let failed = 0;
  let upstream = o.upstream;
  const proxy = await startEgressProxy({
    home: home(),
    lent: () => o.lent,
    resolve: async () => [o.resolveTo ?? PUBLIC],
    // The direct way dials the address it checked; the fixed IP's proxy is on loopback.
    connect: (host, port) => (host === PUBLIC ? connect(sitePort, "127.0.0.1") : connect(port, host)),
    dial: async () => {
      if (!o.lent) throw { closeCode: STREAM_CLOSE.unreachable };
      return fakeData();
    },
    upstream: () => upstream,
    upstreamFailed: () => failed++,
  });
  cleanup.push(() => proxy.close());
  return {
    port: proxy.port,
    failed: () => failed,
    set(next: EgressUpstream | null) {
      upstream = next;
    },
  };
}

test("the order of ways out: a lent connection, then the fixed IP, then the computer's own", async () => {
  const up = createFakeUpstreamProxy("socks5");
  cleanup.push(up.close);
  const lent = await setupProxy({ lent: true, upstream: await up.upstream() });
  expect(await ask(lent.port, "shop.example:443", "hi")).toBe("lent!");
  expect(up.seen).toEqual([]);

  const fixed = await setupProxy({ lent: false, upstream: await up.upstream() });
  expect(await ask(fixed.port, "shop.example:443", "hi")).toBe("shop.example:443 got hi");
  expect(up.seen).toEqual([{ host: "shop.example", port: 443 }]);

  const own = await setupProxy({ lent: false, upstream: null });
  expect(await ask(own.port, "shop.example:443", "hi")).toBe("direct!");
});

test("http CONNECT upstream with its password; a failing proxy falls back and, three in a row, is reported", async () => {
  const up = createFakeUpstreamProxy("http");
  cleanup.push(up.close);
  const p = await setupProxy({ lent: false, upstream: await up.upstream() });
  expect(await ask(p.port, "loja.com.br:80", "GET")).toBe("loja.com.br:80 got GET");

  up.refuse();
  for (let i = 0; i < 3; i++) expect(await ask(p.port, "loja.com.br:443", "x")).toBe("direct!");
  expect(p.failed()).toBe(1);

  // Wrong credentials are a failure like any other, and the own way still answers.
  up.refuse(false);
  p.set({ ...(await up.upstream()), password: "nope" });
  expect(await ask(p.port, "loja.com.br:443", "x")).toBe("direct!");
});

test("never a private address, nor another port, through the fixed IP", async () => {
  const up = createFakeUpstreamProxy("socks5");
  cleanup.push(up.close);
  const lan = await setupProxy({ lent: false, upstream: await up.upstream(), resolveTo: "10.0.0.7" });
  const client: Socket = connect(lan.port, "127.0.0.1");
  cleanup.push(() => client.destroy());
  let got = "";
  client.on("data", (d: Buffer) => {
    got += d.toString();
  });
  client.write("CONNECT router.lan.example:443 HTTP/1.1\r\n\r\n");
  await until(() => got.length > 0, "the refusal");
  expect(got).toStartWith("HTTP/1.1 403");
  const other = await setupProxy({ lent: false, upstream: await up.upstream() });
  expect(await ask(other.port, "shop.example:22", "x")).toBe("direct!");
  expect(up.seen).toEqual([]);
});

test("the workspace computer's relay socket: the fixed IP when nothing is lent", async () => {
  const up = createFakeUpstreamProxy("socks5");
  cleanup.push(up.close);
  const fixedIp = await up.upstream();
  const dir = home();
  const relayOn = (name: string, upstream: EgressUpstream | null) => {
    const relay = startEgressRelay({
      path: path.join(dir, name),
      dial: async () => {
        throw { closeCode: STREAM_CLOSE.unreachable };
      },
      upstream: () => upstream,
      resolve: async () => [PUBLIC],
    });
    cleanup.push(() => relay.close());
    return path.join(dir, name);
  };
  const socks = async (sock: string) => {
    await Bun.sleep(20);
    const c: Socket = connect(sock);
    cleanup.push(() => c.destroy());
    const chunks: Buffer[] = [];
    c.on("data", (d: Buffer) => chunks.push(d));
    c.write(Buffer.from([5, 1, 0]));
    const host = Buffer.from("shop.example");
    c.write(Buffer.concat([Buffer.from([5, 1, 0, 3, host.length]), host, Buffer.from([1, 187])]));
    await until(() => Buffer.concat(chunks).length >= 12, "the SOCKS reply");
    return Buffer.concat(chunks);
  };
  // Nothing lent and no fixed IP: "network unreachable", the guard goes its own way.
  expect((await socks(relayOn("none.sock", null)))[3]).toBe(3);
  // With the fixed IP: carried (reply 0) through it.
  expect((await socks(relayOn("fixed.sock", fixedIp)))[3]).toBe(0);
  expect(up.seen).toEqual([{ host: "shop.example", port: 443 }]);
});

test("the fixed IP's credentials reach the runner only as the `egress.upstream` op, answered without them", async () => {
  const seen: (EgressUpstream | null)[] = [];
  const ctx = {
    egressUpstream: async (u: EgressUpstream | null) => {
      seen.push(u);
      return u !== null;
    },
  } as unknown as HandlerContext;
  const upstream = { protocol: "http", host: "br.proxy.test", port: 8000, username: "u", password: "p" } as const;
  const scope = { signal: new AbortController().signal, output: () => {} };
  const reply = await handleRequest(ctx, { op: "egress.upstream", upstream }, scope);
  expect(reply).toEqual({ on: true });
  expect(await handleRequest(ctx, { op: "egress.upstream", upstream: null }, scope)).toEqual({ on: false });
  expect(seen).toEqual([upstream, null]);
});
