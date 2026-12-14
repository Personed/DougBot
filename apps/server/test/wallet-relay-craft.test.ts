import { afterEach, describe, expect, test } from "bun:test";
import { WalletRelayError } from "@talos/adapters";
import { schema } from "@talos/db";
import { setWalletRelayBlocked, walletRelayInstallationFacts } from "@talos/engine";
import {
  WALLET_RELAY_CRAFT_LIMIT,
  WALLET_RELAY_CRAFT_TOTAL,
  WALLET_RELAY_CRAFT_TTL_MS,
} from "../src/routes/wallet-relay/craft";
import { createWalletRelayPair, type WalletRelayPair } from "./wallet-relay-harness";

// The house craft's unlock at TALOS's wallet relay (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md): a
// registered installation that isn't cut off gets the key that opens the sealed texts its image carries, for one of its
// workspaces, held per installation and for all of them, counted for the operator, never stored on the way.

let pair: WalletRelayPair | null = null;
afterEach(async () => {
  await pair?.close();
  pair = null;
});

const KEY = "c".repeat(64);
const ORG = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";

describe("POST craft/unlock", () => {
  test("needs the installation's credentials", async () => {
    pair = await createWalletRelayPair({ env: { DOUG_CRAFT_RELAY_KEY: KEY } });
    const res = await pair.relay.app.request("/craft/unlock", { method: "POST" });
    expect(res.status).toBe(401);
    expect(await res.text()).not.toContain(KEY);
    const [row] = await pair.relay.db.select().from(schema.walletRelayInstallations);
    const wrong = await pair.relay.app.request("/craft/unlock", {
      method: "POST",
      headers: { authorization: `Bearer ${row?.id}.nope` },
    });
    expect(wrong.status).toBe(401);
  });

  test("a relay without the key says so", async () => {
    pair = await createWalletRelayPair();
    const res = await pair.installation.client.request("craft/unlock", { method: "POST", org: ORG });
    expect(res.status).toBe(404);
    expect((await WalletRelayError.from(res)).code).toBe("craft_unavailable");
  });

  test("a registered installation gets the key, kept nowhere on the way", async () => {
    pair = await createWalletRelayPair({ env: { DOUG_CRAFT_RELAY_KEY: KEY } });
    const res = await pair.installation.client.request("craft/unlock", { method: "POST", org: ORG });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ key: KEY, ttlMs: WALLET_RELAY_CRAFT_TTL_MS });
  });

  test("a blocked installation is refused", async () => {
    pair = await createWalletRelayPair({ env: { DOUG_CRAFT_RELAY_KEY: KEY } });
    const [row] = await pair.relay.db.select().from(schema.walletRelayInstallations);
    await setWalletRelayBlocked(pair.relay.db, row?.id ?? "", true);
    const res = await pair.installation.client.request("craft/unlock", { method: "POST", org: ORG });
    expect(res.status).toBe(403);
    const body = await res.text();
    expect(body).not.toContain(KEY);
    expect((await WalletRelayError.from(new Response(body, { status: 403 }))).code).toBe("blocked");
  });

  test("an installation asking in a loop is held", async () => {
    pair = await createWalletRelayPair({ env: { DOUG_CRAFT_RELAY_KEY: KEY } });
    let last = 0;
    for (let i = 0; i <= WALLET_RELAY_CRAFT_LIMIT.limit; i++)
      last = (await pair.installation.client.request("craft/unlock", { method: "POST", org: ORG })).status;
    expect(last).toBe(429);
  });

  test("R4: an anonymous registration with no workspace gets nothing", async () => {
    // Was: `POST instances` then `POST craft/unlock` with the bearer handed the key to anyone, in two requests.
    pair = await createWalletRelayPair({ env: { DOUG_CRAFT_RELAY_KEY: KEY } });
    const reg = await pair.relay.app.request("/instances", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(reg.status).toBe(201);
    const { id, secret } = (await reg.json()) as { id: string; secret: string };
    const res = await pair.relay.app.request("/craft/unlock", {
      method: "POST",
      headers: { authorization: `Bearer ${id}.${secret}` },
    });
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain(KEY);
    // And it stays unused: a call with no workspace never keeps a registration.
    const facts = await walletRelayInstallationFacts(pair.relay.db, id);
    expect(facts?.usedAt).toBeNull();
    expect(facts?.craftUnlocks).toBe(0);
  });

  test("each unlock is counted on the installation for the operator", async () => {
    pair = await createWalletRelayPair({ env: { DOUG_CRAFT_RELAY_KEY: KEY } });
    for (let i = 0; i < 2; i++)
      expect((await pair.installation.client.request("craft/unlock", { method: "POST", org: ORG })).status).toBe(200);
    const [row] = await pair.relay.db.select().from(schema.walletRelayInstallations);
    const facts = await walletRelayInstallationFacts(pair.relay.db, row?.id ?? "");
    expect(facts?.craftUnlocks).toBe(2);
    expect(facts?.craftUnlockedAt).toBeInstanceOf(Date);
    expect(facts?.usedAt).toBeInstanceOf(Date);
  });

  test("past the hourly ceiling for every installation together, nobody gets the key", async () => {
    pair = await createWalletRelayPair({ env: { DOUG_CRAFT_RELAY_KEY: KEY } });
    for (let i = 0; i < WALLET_RELAY_CRAFT_TOTAL.limit; i++)
      await pair.relay.rateLimiter.consume("wallet-relay:craft", WALLET_RELAY_CRAFT_TOTAL);
    const res = await pair.installation.client.request("craft/unlock", { method: "POST", org: ORG });
    expect(res.status).toBe(429);
    expect(await res.text()).not.toContain(KEY);
  });
});
