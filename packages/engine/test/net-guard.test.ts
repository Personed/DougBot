import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import type { request as httpsRequest } from "node:https";
import { OutboundAddressError } from "@talos/adapters";
import {
  allowPrivateOutbound,
  assertPublicHttpsUrl,
  isBlockedAddress,
  outboundFetch,
  privateServerAllowed,
  publicHttpsFetch,
} from "../src/net-guard";

/**
 * The SSRF guard must classify an address by what the socket connects to, not by
 * how it is spelled. IPv6 has several spellings of the same internal address
 * (hex IPv4-mapped, IPv4-compatible, fully expanded) that a prefix-string check
 * misses, which would let a typed-in URL reach loopback or the cloud metadata IP.
 */

test("blocks internal addresses in every IPv6 spelling", () => {
  const blocked = [
    // Controls that a prefix check already caught.
    "127.0.0.1",
    "10.0.0.1",
    "169.254.169.254",
    "::1",
    "::",
    "::ffff:127.0.0.1",
    "fd00:ec2::254",
    "fe80::1",
    "fc00::1",
    "ff02::1",
    // Spellings a prefix check missed (regression cases).
    "::ffff:7f00:1", // hex IPv4-mapped 127.0.0.1
    "::ffff:a9fe:a9fe", // hex IPv4-mapped 169.254.169.254 (metadata)
    "0:0:0:0:0:0:0:1", // fully expanded loopback
    "0:0:0:0:0:ffff:127.0.0.1", // expanded IPv4-mapped
    "::7f00:1", // IPv4-compatible 127.0.0.1
    "::a9fe:a9fe", // IPv4-compatible 169.254.169.254
    "[::ffff:a9fe:a9fe]", // bracketed literal
  ];
  for (const ip of blocked) expect(isBlockedAddress(ip)).toBe(true);
});

test("still allows public addresses", () => {
  expect(isBlockedAddress("93.184.216.34")).toBe(false);
  expect(isBlockedAddress("2606:4700:4700::1111")).toBe(false); // public IPv6 (Cloudflare DNS)
});

test("assertPublicHttpsUrl refuses a hex IPv4-mapped metadata literal", async () => {
  await expect(assertPublicHttpsUrl("https://[::ffff:a9fe:a9fe]/latest/meta-data/")).rejects.toThrow();
  await expect(assertPublicHttpsUrl("https://[0:0:0:0:0:0:0:1]/")).rejects.toThrow();
});

test("assertPublicHttpsUrl still accepts a public host", async () => {
  const url = await assertPublicHttpsUrl("https://example.com/mcp", async () => ["93.184.216.34"]);
  expect(url.hostname).toBe("example.com");
});

/**
 * `node:https`'s `request` as far as the guarded fetch uses it: what it was asked (its options and body), answered
 * with `reply` once the request ends. Nothing touches the network.
 */
type FakeReply = { status: number; headers?: Record<string, string>; body?: string };
function fakeHttps(answer: FakeReply | ((options: Record<string, unknown>) => FakeReply)) {
  const sent: { options: Record<string, unknown>; body: unknown }[] = [];
  const request = ((options: Record<string, unknown>, callback: (res: unknown) => void) => {
    const req = new EventEmitter() as EventEmitter & {
      end(body?: unknown): void;
      write(chunk: Uint8Array): boolean;
      destroy(error?: Error): void;
      destroyed: boolean;
    };
    const written: Uint8Array[] = [];
    req.destroyed = false;
    // A file is written in pieces, then `end()` with nothing: the body is what was written.
    req.write = (chunk) => {
      written.push(chunk);
      return true;
    };
    req.destroy = (error) => {
      if (error) req.emit("error", error);
      req.emit("close");
    };
    req.end = (body) => {
      sent.push({ options, body: body ?? (written.length ? Buffer.concat(written) : undefined) });
      const reply = typeof answer === "function" ? answer(options) : answer;
      const res = Object.assign(new EventEmitter(), {
        statusCode: reply.status,
        headers: reply.headers ?? {},
        pause: () => {},
        resume: () => {},
        destroy: () => {},
      });
      queueMicrotask(() => {
        callback(res);
        if (reply.body) res.emit("data", Buffer.from(reply.body));
        res.emit("end");
        req.emit("close");
      });
    };
    return req;
  }) as unknown as typeof httpsRequest;
  return { request, sent };
}

test("publicHttpsFetch sends a file (a workspace's own bucket upload) with its size, as it reads it", async () => {
  const https = fakeHttps({ status: 200 });
  const guarded = publicHttpsFetch({
    resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    request: https.request,
  });
  const file = new Blob([new Uint8Array(200_000).fill(7), "end"]);
  const res = await guarded("https://bucket.acme.example/orgs/a/file.png", { method: "PUT", body: file });
  expect(res.status).toBe(200);
  const [first] = https.sent;
  expect(first?.options).toMatchObject({ method: "PUT", headers: { "content-length": "200003" } });
  const body = first?.body as Uint8Array;
  expect(body.byteLength).toBe(200_003);
  expect(new TextDecoder().decode(body.subarray(200_000))).toBe("end");
});

const refusal = (work: Promise<unknown>) => work.then(() => null).catch((e: unknown) => e);

test("publicHttpsFetch (ADR 0144): an address on our own network is refused before any connection", async () => {
  const https = fakeHttps({ status: 200 });
  const resolved: Record<string, { address: string; family: number }[]> = {
    "vault.acme.example": [{ address: "10.0.0.5", family: 4 }],
    "split.acme.example": [
      { address: "93.184.216.34", family: 4 },
      { address: "::ffff:7f00:1", family: 6 },
    ],
  };
  const guarded = publicHttpsFetch({ resolve: async (host) => resolved[host] ?? [], request: https.request });
  for (const url of [
    "http://vault.acme.example/api",
    "https://user:pw@vault.acme.example/api",
    "https://localhost/api",
    "https://vault.corp.internal/api",
    "https://printer.local/api",
    "https://127.0.0.1/api",
    "https://169.254.169.254/latest/meta-data/",
    "https://[::ffff:a9fe:a9fe]/",
    // A name that resolves to a private address, or to one among public ones.
    "https://vault.acme.example/identity/connect/token",
    "https://split.acme.example/api",
  ]) {
    expect(await refusal(guarded(url))).toBeInstanceOf(OutboundAddressError);
  }
  expect(https.sent).toEqual([]);
  // A name that doesn't resolve fails as a network failure does, not as a refused address.
  expect(await refusal(guarded("https://nowhere.acme.example/"))).toBeInstanceOf(TypeError);
});

test("publicHttpsFetch connects to the address it checked (IPv4 first), never follows a redirect", async () => {
  const https = fakeHttps({ status: 200, headers: { "content-type": "application/json" }, body: '{"ok":true}' });
  const guarded = publicHttpsFetch({
    resolve: async () => [
      { address: "2606:4700:4700::1111", family: 6 },
      { address: "93.184.216.34", family: 4 },
    ],
    request: https.request,
  });
  const res = await guarded("https://vault.acme.example/identity/connect/token?x=1", {
    method: "POST",
    headers: { accept: "application/json" },
    body: "grant_type=client_credentials",
  });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("application/json");
  expect(await res.json()).toEqual({ ok: true });
  const [first] = https.sent;
  expect(first?.options).toMatchObject({
    hostname: "vault.acme.example",
    servername: "vault.acme.example",
    method: "POST",
    path: "/identity/connect/token?x=1",
    headers: { accept: "application/json", "content-length": "29" },
  });
  expect(new TextDecoder().decode(first?.body as Uint8Array)).toBe("grant_type=client_credentials");
  // The socket's lookup answers only the pinned address, whatever the name resolves to by then.
  const lookup = first?.options.lookup as (
    host: string,
    options: { all?: boolean },
    callback: (error: Error | null, address: unknown, family?: number) => void,
  ) => void;
  const pinned = await new Promise((resolve) => lookup("vault.acme.example", { all: true }, (_e, a) => resolve(a)));
  expect(pinned).toEqual([{ address: "93.184.216.34", family: 4 }]);

  const moved = publicHttpsFetch({
    resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    request: fakeHttps({ status: 302, headers: { location: "https://169.254.169.254/" } }).request,
  });
  expect(await refusal(moved("https://vault.acme.example/api/sync"))).toBeInstanceOf(TypeError);
});

test("MCP_PRIVATE_SERVERS lets only its exact origins through as internal servers", async () => {
  const before = process.env.MCP_PRIVATE_SERVERS;
  process.env.MCP_PRIVATE_SERVERS = "http://host.docker.internal:8977, http://bad entry";
  try {
    const { assertPublicHttpsUrl: check, privateServerAllowed: allowed } = await import("../src/net-guard");
    expect((await check("http://host.docker.internal:8977/cerebro/mcp")).pathname).toBe("/cerebro/mcp");
    expect(allowed(new URL("http://host.docker.internal:8978/mcp"))).toBe(false);
    expect(allowed(new URL("http://user:pw@host.docker.internal:8977/mcp"))).toBe(false);
    await expect(check("http://localhost:8977/mcp")).rejects.toThrow();
    await expect(check("https://10.0.0.1/mcp")).rejects.toThrow();
  } finally {
    if (before === undefined) delete process.env.MCP_PRIVATE_SERVERS;
    else process.env.MCP_PRIVATE_SERVERS = before;
  }
});

test("publicHttpsFetch hands a redirect back unfollowed when asked with redirect: manual", async () => {
  const https = fakeHttps({ status: 301, headers: { location: "https://169.254.169.254/" }, body: "<Error/>" });
  const guarded = publicHttpsFetch({
    resolve: async () => [{ address: "93.184.216.34", family: 4 }],
    request: https.request,
  });
  const res = await guarded("https://files.acme.example/bucket", { redirect: "manual" });
  expect(res.status).toBe(301);
  expect(res.headers.get("location")).toBe("https://169.254.169.254/");
  expect(await res.text()).toBe("<Error/>");
  expect(https.sent).toHaveLength(1);
});

test("outboundFetch checks the address at every request, with the caller's DNS", async () => {
  allowPrivateOutbound(false);
  const https = fakeHttps({ status: 200, body: "ok" });
  // The name was public when it was saved; by now it answers with an address on our own network.
  const addresses = [["93.184.216.34"], ["10.0.0.5"]];
  const guarded = outboundFetch({
    resolveHost: async () => addresses.shift() ?? ["10.0.0.5"],
    request: https.request,
  });
  expect(await (await guarded("https://mcp.acme.example/mcp")).text()).toBe("ok");
  expect(await refusal(guarded("https://mcp.acme.example/mcp"))).toBeInstanceOf(OutboundAddressError);
  expect(https.sent).toHaveLength(1);
});

test("outboundFetch with ownRedirects follows a 307 or 308 on the same origin only", async () => {
  allowPrivateOutbound(false);
  const replies: Record<string, FakeReply> = {
    "mcp.acme.example/mcp": { status: 308, headers: { location: "/mcp/" } },
    "mcp.acme.example/mcp/": { status: 200, body: "here" },
    "mcp.acme.example/away": { status: 307, headers: { location: "https://other.acme.example/mcp" } },
    "mcp.acme.example/found": { status: 302, headers: { location: "/mcp/" } },
  };
  const https = fakeHttps((options) => replies[`${options.hostname}${options.path}`] ?? { status: 404 });
  const guarded = outboundFetch({
    resolveHost: async () => ["93.184.216.34"],
    ownRedirects: true,
    request: https.request,
  });
  const init = { method: "POST", headers: { authorization: "Bearer tk_fake" }, body: '{"jsonrpc":"2.0"}' };
  const res = await guarded("https://mcp.acme.example/mcp", init);
  expect(await res.text()).toBe("here");
  // The second hop is the same request again: method, sign-in and body.
  expect(https.sent.map((s) => [s.options.method, s.options.path])).toEqual([
    ["POST", "/mcp"],
    ["POST", "/mcp/"],
  ]);
  expect(new TextDecoder().decode(https.sent[1]?.body as Uint8Array)).toBe('{"jsonrpc":"2.0"}');
  // Another origin, or a redirect that would change the method, comes back as it is.
  expect((await guarded("https://mcp.acme.example/away", init)).status).toBe(307);
  expect((await guarded("https://mcp.acme.example/found", init)).status).toBe(302);
  expect(https.sent.some((s) => s.options.hostname === "other.acme.example")).toBe(false);
});

test("outboundFetch is the plain fetch where the operator lets workspaces reach this server's network", () => {
  allowPrivateOutbound(false);
  try {
    allowPrivateOutbound();
    expect(outboundFetch()).toBe(fetch);
  } finally {
    allowPrivateOutbound(false);
  }
  expect(outboundFetch()).not.toBe(fetch);
});

test("MCP_PRIVATE_SERVERS: outboundFetch reaches the listed origin itself, never another internal one", async () => {
  allowPrivateOutbound(false);
  const before = process.env.MCP_PRIVATE_SERVERS;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (req) => {
      const path = new URL(req.url).pathname;
      if (path === "/mcp") return new Response(null, { status: 308, headers: { location: "/mcp/" } });
      if (path === "/away")
        return new Response(null, { status: 307, headers: { location: "https://other.acme.example/" } });
      return new Response(`here ${req.method} ${path}`);
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;
  process.env.MCP_PRIVATE_SERVERS = origin;
  try {
    const https = fakeHttps({ status: 200, body: "public" });
    const plain = outboundFetch({ resolveHost: async () => ["93.184.216.34"], request: https.request });
    const following = outboundFetch({ ownRedirects: true, request: https.request });
    expect(privateServerAllowed(new URL(`${origin}/mcp`))).toBe(true);
    // The listed origin: reached, its own 307/308 followed on it only when asked, never followed otherwise.
    expect(await (await following(`${origin}/mcp`, { method: "POST", body: "{}" })).text()).toBe("here POST /mcp/");
    expect(await refusal(plain(`${origin}/mcp`))).toBeInstanceOf(TypeError);
    expect((await following(`${origin}/away`)).status).toBe(307);
    // Any other internal address is still refused: another port, the same host by another name, credentials.
    const otherPort = `http://127.0.0.1:${(server.port ?? 0) + 1}/mcp`;
    expect(await refusal(plain(otherPort))).toBeInstanceOf(OutboundAddressError);
    expect(await refusal(following(`http://localhost:${server.port}/mcp`))).toBeInstanceOf(OutboundAddressError);
    expect(await refusal(plain(`http://user:pw@127.0.0.1:${server.port}/mcp`))).toBeInstanceOf(OutboundAddressError);
    expect(await refusal(plain("https://10.0.0.5/mcp"))).toBeInstanceOf(OutboundAddressError);
    // A public address keeps the pinned path.
    expect(await (await plain("https://mcp.acme.example/mcp")).text()).toBe("public");
    expect(https.sent).toHaveLength(1);
  } finally {
    server.stop(true);
    if (before === undefined) delete process.env.MCP_PRIVATE_SERVERS;
    else process.env.MCP_PRIVATE_SERVERS = before;
  }
});
