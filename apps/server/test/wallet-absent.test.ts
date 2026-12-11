import { afterEach, expect, test } from "bun:test";
import { createWalletRelayClient, createZimMediaOver, type WalletRelayIdentity } from "@talos/adapters";
import { forgetMediaCatalog } from "@talos/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

// A new installation whose wallet relay answers nothing but "not found" has no wallet (docs/adr/doug-0135-doug-wallet.md
// §7): no card offers what only the wallet pays, and no page ends in a refusal of something the person never asked.

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  forgetMediaCatalog();
  await current?.close();
});

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("a relay never reached: no wallet, no fixed IP, Mídia off; all of it once the relay answers", async () => {
  let up = false;
  let clock = 0;
  let identity: WalletRelayIdentity | null = null;
  const relay = createWalletRelayClient({
    url: "https://relay.example/api/wallet-relay/v1",
    publicUrl: "https://self.example",
    version: "test",
    now: () => clock,
    credentials: {
      get: async () => identity,
      save: async (next) => {
        identity ??= next;
        return identity;
      },
    },
    fetch: (async (input: string | URL | Request) => {
      if (!up) return answer(404, { error: { code: "not_found", message: "Route not found" } });
      return String(input).endsWith("/instances")
        ? answer(200, { id: "inst_1", secret: "s".repeat(32) })
        : answer(200, { pricing: null, services: [] });
    }) as typeof fetch,
  });
  const zimMedia = createZimMediaOver(relay.transport(), {
    mode: "relay",
    available: () => relay.available(),
    known: () => relay.registered(),
  });
  t = await createTestServer({ zimMedia, walletRelay: relay, env: { ALLOW_SIGNUP: "true" } });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const base = `/api/app/organizations/${orgId}`;
  const read = async <T>(path: string) => (await (await owner(path)).json()) as T;
  const flags = () =>
    read<{ zimMedia: boolean; wallet: string | null; walletUnreached: boolean }>("/api/app/auth-config");

  // Within the minute the relay is left alone, and after it, when it is asked again and refuses.
  for (const at of [0, 61_000]) {
    clock = at;
    // No wallet to offer, and its own page can say why.
    expect(await flags()).toMatchObject({ zimMedia: false, wallet: null, walletUnreached: true });
    expect(await read<{ available: boolean }>(`${base}/fixed-ip`)).toMatchObject({ available: false });
    for (const path of ["/media", "/media/wallet"]) {
      const res = await owner(`${base}${path}`);
      expect(res.status).toBe(404);
      // Said as a relay out of reach, not as a server with no media (doug-0136's availability words).
      expect(((await res.json()) as { error: { code: string; params?: object } }).error).toMatchObject({
        code: "media.off",
        params: { reason: "unreached" },
      });
    }
  }

  up = true;
  clock = 180_000;
  for (let i = 0; i < 50 && (await flags()).wallet === null; i++) await Bun.sleep(10);
  expect(await flags()).toMatchObject({ wallet: "relay", walletUnreached: false });
  expect(await read<{ available: boolean }>(`${base}/fixed-ip`)).toMatchObject({ available: true });
});
