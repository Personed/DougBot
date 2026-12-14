import { afterEach, describe, expect, test } from "bun:test";
import type { Socket } from "node:net";
import {
  createFakeZimMediaProxy,
  createZimMedia,
  dialUpstream,
  type EgressUpstream,
  createFakeUpstreamProxy as fakeUpstream,
  parseEgressUpstream,
  parseRunnerFrame,
  upstreamFailures,
  ZimMediaError,
} from "../src/index";

const read = (s: Socket) => new Promise<string>((resolve) => s.once("data", (d: Buffer) => resolve(d.toString())));

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const o of open.splice(0)) await o.close();
});

describe("dialUpstream", () => {
  for (const protocol of ["http", "socks5"] as const) {
    test(`${protocol}: a tunnel with the password, the name resolved by the proxy`, async () => {
      const up = fakeUpstream(protocol);
      open.push(up);
      const socket = await dialUpstream(await up.upstream(), { host: "example.com.br", port: 443 });
      socket.resume();
      const answer = read(socket);
      socket.write("hello");
      expect(await answer).toBe("example.com.br:443 got hello");
      expect(up.seen).toEqual([{ host: "example.com.br", port: 443 }]);
      socket.destroy();
    });

    test(`${protocol}: wrong credentials fail without naming them`, async () => {
      const up = fakeUpstream(protocol);
      open.push(up);
      const bad = { ...(await up.upstream()), password: "wrong-pass" };
      const error = await dialUpstream(bad, { host: "example.com", port: 443 }).catch((e: Error) => e);
      expect(error).toBeInstanceOf(Error);
      expect(String((error as Error).message)).not.toContain("wrong-pass");
      expect(up.seen).toEqual([]);
    });
  }

  test("a proxy nobody answers on fails", async () => {
    const error = await dialUpstream(
      { protocol: "http", host: "127.0.0.1", port: 1, username: "u", password: "p" },
      { host: "example.com", port: 443 },
    ).catch((e: Error) => e);
    expect(error).toBeInstanceOf(Error);
  });
});

describe("upstreamFailures", () => {
  test("three in a row ask once, then rest; a success starts the count again", () => {
    let t = 0;
    let asked = 0;
    const f = upstreamFailures({ onFailing: () => asked++, now: () => t, quietMs: 1000 });
    f.failed();
    f.failed();
    f.ok();
    f.failed();
    f.failed();
    expect(asked).toBe(0);
    f.failed();
    expect(asked).toBe(1);
    for (let i = 0; i < 6; i++) f.failed();
    expect(asked).toBe(1);
    t = 2000;
    for (let i = 0; i < 3; i++) f.failed();
    expect(asked).toBe(2);
  });
});

describe("the protocol", () => {
  test("parseEgressUpstream keeps only a well formed proxy", () => {
    const good = { protocol: "socks5", host: "br.proxy.test", port: 1080, username: "u", password: "p" };
    expect(parseEgressUpstream({ ...good, extra: 1 })).toEqual(good as EgressUpstream);
    expect(parseEgressUpstream({ ...good, protocol: "ftp" })).toBeNull();
    expect(parseEgressUpstream({ ...good, port: 70000 })).toBeNull();
    expect(parseEgressUpstream({ ...good, password: "a\r\nb" })).toBeNull();
    expect(parseEgressUpstream(null)).toBeNull();
  });

  test("the runner's failure frame", () => {
    expect(parseRunnerFrame(JSON.stringify({ type: "egress.upstream_failed" }))).toEqual({
      type: "egress.upstream_failed",
    });
  });
});

describe("Zim Mídia's fixed IP", () => {
  test("each call is signed and goes to the workspace's wallet", async () => {
    const calls: { method: string; path: string; auth: string | null; body: string }[] = [];
    const fetcher = (async (url: URL, init: RequestInit) => {
      calls.push({
        method: String(init.method),
        path: url.pathname,
        auth: new Headers(init.headers).get("authorization"),
        body: typeof init.body === "string" ? init.body : "",
      });
      return Response.json({ status: "on", monthlyCredits: 500 });
    }) as unknown as typeof fetch;
    const media = createZimMedia({ url: "https://midia.test/api", secret: "k", fetch: fetcher });
    const org = "11111111-1111-1111-1111-111111111111";
    await media.proxy?.get(org);
    await media.proxy?.on(org);
    await media.proxy?.off(org);
    await media.proxy?.replace(org, "unreachable");
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      `GET /api/v1/wallets/${org}/proxy`,
      `PUT /api/v1/wallets/${org}/proxy`,
      `DELETE /api/v1/wallets/${org}/proxy`,
      `POST /api/v1/wallets/${org}/proxy/replace`,
    ]);
    expect(calls.every((c) => c.auth?.startsWith("ZimMidia client=talos,"))).toBe(true);
    expect(JSON.parse(calls[3]?.body ?? "")).toEqual({ reason: "unreachable" });
  });

  test("402 and 409 come back as the service's errors", async () => {
    const fetcher = (async () =>
      Response.json({ error: "Sem créditos", code: "no_credit" }, { status: 402 })) as unknown as typeof fetch;
    const media = createZimMedia({ url: "https://midia.test", secret: "k", fetch: fetcher });
    const error = await media.proxy?.on("o").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ZimMediaError);
    expect((error as ZimMediaError).status).toBe(402);
    expect((error as ZimMediaError).code).toBe("no_credit");
  });

  test("the fake: charges the first month, refuses without credits or addresses, swaps for free", async () => {
    const fake = createFakeZimMediaProxy({ credits: 600 });
    expect((await fake.get("a")).status).toBe("off");
    const on = await fake.on("a");
    expect(on.status).toBe("on");
    expect(on.proxy?.country).toBe("BR");
    expect(fake.credits.get("a")).toBe(100);
    expect((await fake.on("a")).proxy).toEqual(on.proxy);
    expect(fake.credits.get("a")).toBe(100);
    const swapped = await fake.replace("a", "unreachable");
    expect(swapped.proxy?.host).not.toBe(on.proxy?.host);
    expect(fake.credits.get("a")).toBe(100);
    fake.credits.set("b", 10);
    expect(((await fake.on("b").catch((e) => e)) as ZimMediaError).status).toBe(402);
    fake.credits.set("c", 1000);
    fake.credits.set("d", 1000);
    await fake.on("c");
    expect(((await fake.on("d").catch((e) => e)) as ZimMediaError).status).toBe(409);
    expect((await fake.off("a")).status).toBe("off");
    expect(fake.calls).toContain("replace:unreachable a");
  });
});
