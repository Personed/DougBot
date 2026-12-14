import { describe, expect, test } from "bun:test";
import {
  createFakeZimMedia,
  createWalletRelayClient,
  createZimMedia,
  createZimMediaOver,
  WALLET_RELAY_AWAY_MS,
  WalletRelayError,
  type WalletRelayIdentity,
  WalletRelayIdentityError,
  walletRelayUrlForm,
  ZimMediaError,
} from "../src";

// Doug Wallet's adapters (docs/adr/doug-0135-doug-wallet.md): the wallet service in memory, the wallet over any
// transport, and the installation's client of TALOS's wallet relay.

const ORG = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";

describe("the fake wallet service's meter (§3)", () => {
  test("1 nano-USD is 1.15 millionths of a credit: only whole credits leave, the fraction is carried", async () => {
    const media = createFakeZimMedia({ credits: 100 });
    // 999,999,999 nano-USD × 1000 × 1.15 = 1149.99… credits: 1149 leave, the rest waits.
    const first = await media.chargeUsage(ORG, { idempotencyKey: "a", service: "jev", costNanoUsd: 999_999_999 });
    expect(first).toEqual({ credits: 100, unpaid: 1049, balance: 0, repeated: false });
    media.credit(ORG, 10_000);
    // A thousand calls of 1,000 nano-USD each sum to 1.15 credits: one leaves, never a credit each.
    let taken = 0;
    for (let i = 0; i < 1000; i++) {
      taken += (await media.chargeUsage(ORG, { idempotencyKey: `c${i}`, service: "jev", costNanoUsd: 1000 })).credits;
    }
    // The first charge left 0.99999885 of a credit; with 1.15 more, two whole credits leave.
    expect(taken).toBe(2);
    expect(media.balanceOf(ORG)).toBe(9998);
  });

  test("the same key charges once, the balance never goes below zero, and the ledger names the service", async () => {
    const media = createFakeZimMedia();
    media.credit(ORG, 5);
    const ask = { idempotencyKey: "k", service: "web-search", costNanoUsd: 10_000_000_000, calls: 3 };
    const first = await media.chargeUsage(ORG, ask);
    expect(first).toEqual({ credits: 5, unpaid: 11_495, balance: 0, repeated: false });
    expect((await media.chargeUsage(ORG, ask)).repeated).toBe(true);
    expect(media.balanceOf(ORG)).toBe(0);
    expect(media.ledgerOf(ORG)[0]).toMatchObject({ kind: "usage", service: "web-search", credits: -5 });
    expect(await media.usage(ORG)).toMatchObject({ services: [{ service: "web-search", credits: 11_500, calls: 3 }] });
  });

  test("a margin of its own", async () => {
    const media = createFakeZimMedia({ credits: 10_000, marginBps: 0, creditsPerUsd: 2000 });
    expect((await media.catalog()).usage).toEqual({ creditsPerUsd: 2000, marginBps: 0 });
    const r = await media.chargeUsage(ORG, { idempotencyKey: "x", service: "places", costNanoUsd: 1e9 });
    expect(r.credits).toBe(2000);
  });

  test("without the meter: 404 on a charge, no `usage` in the catalog, an empty month", async () => {
    const media = createFakeZimMedia({ credits: 10 }).without("usage");
    expect((await media.catalog()).usage).toBeUndefined();
    const refused = await media
      .chargeUsage(ORG, { idempotencyKey: "a", service: "jev", costNanoUsd: 1 })
      .catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(ZimMediaError);
    expect((refused as ZimMediaError).status).toBe(404);
    expect((await media.usage(ORG)).services).toEqual([]);
  });

  test("failNext fails the next answer, once", async () => {
    const media = createFakeZimMedia();
    media.failNext(503);
    await expect(media.balance(ORG)).rejects.toBeInstanceOf(ZimMediaError);
    expect((await media.balance(ORG)).balance).toBe(0);
    expect(media.calls).toEqual(["balance " + ORG, "balance " + ORG]);
  });
});

describe("the wallet over a transport (§7)", () => {
  test("its own HTTP face answers as the methods do", async () => {
    const media = createFakeZimMedia({ credits: 50 });
    const over = createZimMediaOver(media.transport(), { mode: "direct" });
    expect((await over.balance(ORG)).balance).toBe(50);
    const { generation } = await over.generate(ORG, {
      idempotencyKey: "g",
      actor: { type: "user", id: "u" },
      request: { model: "fake-image", prompt: "a cat" },
    });
    expect(generation.status).toBe("succeeded");
    expect((await over.file(ORG, generation.id)).contentType).toBe("image/png");
    expect((await over.balance(ORG)).balance).toBe(40);
  });

  test("usage reads as empty on a service without the meter", async () => {
    const media = createFakeZimMedia().without("usage");
    const over = createZimMediaOver(media.transport(), { mode: "direct" });
    const since = new Date("2026-12-01T00:00:00Z");
    expect(await over.usage(ORG, since)).toEqual({ since: since.toISOString(), credits: 0, services: [] });
  });

  test("on a relay server, charging is refused here without a request", async () => {
    const media = createFakeZimMedia({ credits: 50 });
    const over = createZimMediaOver(media.transport(), { mode: "relay", available: () => false });
    expect(over.mode).toBe("relay");
    expect(over.available?.()).toBe(false);
    for (const charge of [
      () => over.chargeCall(ORG, { idempotencyKey: "a", engine: "qwen-live", seconds: 60 }),
      () =>
        over.chargeAi(ORG, {
          idempotencyKey: "a",
          model: "deepseek-flash",
          inputTokens: 1,
          cachedInputTokens: 0,
          outputTokens: 1,
        }),
      () => over.chargeUsage(ORG, { idempotencyKey: "a", service: "jev", costNanoUsd: 1 }),
    ]) {
      const error = (await charge().catch((e: unknown) => e)) as ZimMediaError;
      expect([error.status, error.code]).toEqual([403, "relay_charges"]);
    }
    expect(media.calls).toEqual([]);
  });

  test("createZimMedia keeps its shape: signed, direct", async () => {
    const seen: string[] = [];
    const media = createZimMedia({
      url: "https://wallet.test/base",
      secret: "s".repeat(32),
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        seen.push(`${init?.method} ${String(input)} ${new Headers(init?.headers).get("authorization")?.slice(0, 18)}`);
        return Response.json({ balance: 7 });
      }) as typeof fetch,
    });
    expect(media.mode).toBe("direct");
    expect((await media.balance(ORG, true)).balance).toBe(7);
    expect(seen).toEqual([`GET https://wallet.test/base/v1/wallets/${ORG}/balance?ledger=1 ZimMidia client=ta`]);
  });
});

describe("the wallet relay's client (§7)", () => {
  function relayed(
    answer: (path: string, init: RequestInit) => Response | Promise<Response>,
    o: { register?: (n: number) => Response } = {},
  ) {
    let saved: WalletRelayIdentity | null = null;
    let at = 1_000_000;
    let unusable: string | null = null;
    const logged: string[] = [];
    const asked: { path: string; auth: string | null; org: string | null }[] = [];
    let registrations = 0;
    let down = false;
    const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
      if (down) throw new Error("ECONNREFUSED");
      const path = new URL(String(input)).pathname.replace("/v1/", "");
      const headers = new Headers(init.headers);
      if (path === "instances") {
        registrations++;
        if (o.register) return o.register(registrations);
        return Response.json(
          { id: `0b0b0b0b-0b0b-4b0b-8b0b-00000000000${registrations}`, secret: `s${registrations}` },
          { status: 201 },
        );
      }
      asked.push({ path, auth: headers.get("authorization"), org: headers.get("x-talos-org") });
      return answer(path, init);
    }) as typeof globalThis.fetch;
    const client = createWalletRelayClient({
      url: "https://relay.example/v1",
      publicUrl: "https://self.example",
      version: "1.0",
      fetch,
      now: () => at,
      log: { warn: (m) => logged.push(m), error: (m) => logged.push(m) },
      credentials: {
        get: async () => {
          if (unusable) throw new WalletRelayIdentityError(unusable);
          return saved;
        },
        // The first identity stored wins, as the row's insert does.
        save: async (c) => {
          saved ??= c;
          return saved;
        },
      },
    });
    return {
      client,
      asked,
      logged,
      registrations: () => registrations,
      saved: () => saved,
      store: (c: WalletRelayIdentity | null) => {
        saved = c;
      },
      unusable: (why: string | null) => {
        unusable = why;
      },
      later: (ms: number) => {
        at += ms;
      },
      down: (on: boolean) => {
        down = on;
      },
    };
  }

  test("registers on first use, once, and calls with its credentials and the workspace", async () => {
    const r = relayed(() => Response.json({ ok: true }));
    expect(r.registrations()).toBe(0);
    await Promise.all([
      r.client.request("jev/systemone", { method: "POST", org: ORG, body: "{}" }),
      r.client.request("services"),
    ]);
    expect(r.registrations()).toBe(1);
    expect(r.saved()?.secret).toBe("s1");
    expect(r.asked[0]).toMatchObject({ auth: "Bearer 0b0b0b0b-0b0b-4b0b-8b0b-000000000001.s1" });
    expect(r.asked.find((a) => a.path === "jev/systemone")?.org).toBe(ORG);
  });

  test("a 401 never registers over the stored identity: it is reported and the wallet reads unavailable", async () => {
    let refuse = true;
    const r = relayed(() =>
      refuse ? Response.json({ error: { code: "unauthorized" } }, { status: 401 }) : Response.json({}),
    );
    const mine = { instanceId: "0b0b0b0b-0b0b-4b0b-8b0b-0000000000aa", secret: "mine" };
    r.store(mine);
    const res = await r.client.request("services");
    expect(res.status).toBe(401);
    expect(r.registrations()).toBe(0);
    expect(r.saved()).toEqual(mine);
    expect(r.client.available()).toBe(false);
    expect(r.logged.some((l) => l.includes("identity"))).toBe(true);
    // Nothing dials for a minute; then the same identity is tried again (the operator may have attached it again).
    await expect(r.client.request("services")).rejects.toThrow("away");
    refuse = false;
    r.later(WALLET_RELAY_AWAY_MS);
    expect((await r.client.request("services")).status).toBe(200);
    expect(r.client.available()).toBe(true);
    expect(r.registrations()).toBe(0);
    expect(r.asked.every((a) => a.auth === `Bearer ${mine.instanceId}.mine`)).toBe(true);
  });

  test("a registration the relay refuses with retry-after isn't asked again before it", async () => {
    let refuse = true;
    const r = relayed(() => Response.json({ services: [] }), {
      register: (n) =>
        refuse
          ? Response.json({ error: { code: "rate_limited" } }, { status: 429, headers: { "retry-after": "1800" } })
          : Response.json({ id: `0b0b0b0b-0b0b-4b0b-8b0b-00000000000${n}`, secret: `s${n}` }, { status: 201 }),
    });
    await expect(r.client.request("services")).rejects.toThrow();
    refuse = false;
    // Past the minute a failed registration is kept, still within the relay's half hour: nothing asked.
    r.later(WALLET_RELAY_AWAY_MS + 1);
    await expect(r.client.request("services")).rejects.toThrow("away");
    expect(r.registrations()).toBe(1);
    r.later(1800_000);
    expect((await r.client.request("services")).status).toBe(200);
    expect(r.registrations()).toBe(2);
  });

  test("an address with earlier credits under another identity is said at registration and at each boot", async () => {
    const r = relayed(() => Response.json({ services: [], known: true }), {
      register: (n) =>
        Response.json({ id: `0b0b0b0b-0b0b-4b0b-8b0b-00000000000${n}`, secret: `s${n}`, known: true }, { status: 201 }),
    });
    await r.client.services();
    const told = r.logged.filter((l) => l.includes("another installation"));
    // Once a process: the registration said it, the services' answer doesn't say it again.
    expect(told).toHaveLength(1);
    // A later boot (a new client on the same stored identity) says it again while the relay does.
    const again = relayed(() => Response.json({ services: [], known: true }));
    again.store({ instanceId: "0b0b0b0b-0b0b-4b0b-8b0b-0000000000aa", secret: "mine" });
    await again.client.services();
    expect(again.logged.filter((l) => l.includes("another installation"))).toHaveLength(1);
    const quiet = relayed(() => Response.json({ services: [] }));
    quiet.store({ instanceId: "0b0b0b0b-0b0b-4b0b-8b0b-0000000000aa", secret: "mine" });
    await quiet.client.services();
    expect(quiet.logged.filter((l) => l.includes("another installation"))).toEqual([]);
  });

  test("a stored identity that can't be used is an error, never a new registration", async () => {
    const r = relayed(() => Response.json({}));
    r.store({ instanceId: "0b0b0b0b-0b0b-4b0b-8b0b-0000000000aa", secret: "mine" });
    r.unusable("is sealed with a key this server doesn't have");
    await expect(r.client.request("services")).rejects.toBeInstanceOf(WalletRelayIdentityError);
    expect(r.registrations()).toBe(0);
    expect(r.asked).toEqual([]);
    expect(r.client.available()).toBe(false);
    expect(r.logged.some((l) => l.includes("identity"))).toBe(true);
  });

  test("the relay's address compares in a normal form", () => {
    expect(walletRelayUrlForm("https://TALOS.app/api/wallet-relay/v1/")).toBe(
      walletRelayUrlForm("https://talos.app:443/api/wallet-relay/v1"),
    );
    expect(walletRelayUrlForm("https://talos.app/api/wallet-relay/v1")).not.toBe(
      walletRelayUrlForm("https://other.example/api/wallet-relay/v1"),
    );
  });

  test("available: false until the relay has answered, asked behind the scenes; false for a minute after it fails", async () => {
    let status = 200;
    const r = relayed(() => new Response("{}", { status, headers: { "content-type": "application/json" } }));
    // Never answered: not there. Asking starts a probe and waits for nothing.
    expect(r.client.available()).toBe(false);
    await Bun.sleep(0);
    await Bun.sleep(0);
    expect(r.asked.map((a) => a.path)).toEqual(["services"]);
    expect(r.client.available()).toBe(true);
    r.down(true);
    await expect(r.client.request("services")).rejects.toThrow("could not reach");
    expect(r.client.available()).toBe(false);
    r.down(false);
    // Remembered a minute: nothing dials, nothing waits.
    const dialled = r.asked.length;
    await expect(r.client.request("jev/systemone", { method: "POST" })).rejects.toThrow("away");
    expect(r.client.available()).toBe(false);
    expect(r.asked.length).toBe(dialled);
    r.later(WALLET_RELAY_AWAY_MS);
    // A service's own refusal in the relay's shape, even a 503, is a relay that answered.
    status = 503;
    await r.client.request("services");
    expect(r.client.available()).toBe(true);
    status = 402;
    await r.client.request("services");
    expect(r.client.available()).toBe(true);
  });

  test("registered: false on a server that never reached a relay, true once it has an identity, away or not", async () => {
    // TALOS's relay is off: the registration is refused (no such route), again and again.
    const off = relayed(() => Response.json({ ok: true }), {
      register: () => Response.json({ error: { code: "not_found", message: "Route not found" } }, { status: 404 }),
    });
    expect(off.client.registered()).toBe(false);
    await Bun.sleep(0);
    await Bun.sleep(0);
    expect(off.registrations()).toBe(1);
    expect(off.client.registered()).toBe(false);
    expect(off.client.available()).toBe(false);

    // A relay that answers: registered on the first call, and still so while the relay is away afterwards.
    const on = relayed(() => Response.json({ ok: true }));
    expect(on.client.registered()).toBe(false);
    await on.client.request("services");
    expect(on.client.registered()).toBe(true);
    on.down(true);
    await expect(on.client.request("services")).rejects.toThrow("could not reach");
    expect(on.client.available()).toBe(false);
    expect(on.client.registered()).toBe(true);

    // An identity stored in an earlier life is known from the first read, with the relay down.
    const before = relayed(() => Response.json({ ok: true }));
    before.store({ instanceId: "0b0b0b0b-0b0b-4b0b-8b0b-000000000009", secret: "kept" });
    before.down(true);
    expect(before.client.registered()).toBe(false);
    await Bun.sleep(0);
    await Bun.sleep(0);
    expect(before.client.registered()).toBe(true);
    expect(before.registrations()).toBe(0);

    // One this server can't use now is still an identity: the wallet's page stays, saying it is unavailable.
    const stuck = relayed(() => Response.json({ ok: true }));
    stuck.unusable("sealed with a key this server doesn't have");
    await expect(stuck.client.request("services")).rejects.toThrow();
    expect(stuck.client.registered()).toBe(true);
  });

  test("a proxy's 5xx in front of the relay is a relay away", async () => {
    const r = relayed(() => new Response("bad gateway", { status: 502 }));
    await r.client.request("services");
    expect(r.client.available()).toBe(false);
  });

  test("services are kept five minutes; null while the relay can't be reached", async () => {
    const r = relayed(() =>
      Response.json({ pricing: { creditsPerUsd: 1000, marginBps: 1500 }, services: [{ id: "jev" }] }),
    );
    expect((await r.client.services())?.services).toEqual([{ id: "jev" }]);
    await r.client.services();
    expect(r.asked.filter((a) => a.path === "services")).toHaveLength(1);

    const gone = relayed(() => Response.json({}));
    gone.down(true);
    expect(await gone.client.services()).toBeNull();
    // A failed read is kept a minute: the next ones don't dial.
    gone.down(false);
    expect(await gone.client.services()).toBeNull();
    expect(gone.asked).toEqual([]);
    gone.later(WALLET_RELAY_AWAY_MS);
    expect(await gone.client.services()).not.toBeNull();
  });

  test("a socket's address and headers; a refusal read back", async () => {
    const r = relayed(() =>
      Response.json({ error: { code: "no_credit", message: "No credits", params: { balance: 3 } } }, { status: 402 }),
    );
    const socket = await r.client.socket("voice/house", { org: ORG, query: { voice: "a" } });
    expect(socket.url).toBe("wss://relay.example/v1/voice/house?voice=a");
    expect(socket.headers["x-talos-org"]).toBe(ORG);
    const error = await WalletRelayError.from(await r.client.request("jev/systemone", { method: "POST", org: ORG }));
    expect([error.status, error.code, error.balance]).toEqual([402, "no_credit", 3]);
  });

  test("its transport throws the wallet's refusal as the direct client does", async () => {
    const r = relayed(() =>
      Response.json(
        { error: "Saldo insuficiente.", code: "insufficient_credits", needed: 10, balance: 2 },
        { status: 402 },
      ),
    );
    const media = createZimMediaOver(r.client.transport(), { mode: "relay" });
    const error = (await media.balance(ORG).catch((e: unknown) => e)) as ZimMediaError;
    expect([error.status, error.code, error.needed, error.balance]).toEqual([402, "insufficient_credits", 10, 2]);
    expect(r.asked.at(-1)?.path).toBe(`wallet/v1/wallets/${ORG}/balance`);
  });
});
