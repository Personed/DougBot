import { afterEach, expect, test } from "bun:test";
import { createFakeZimMedia, createZimMediaOver, type FakeZimMedia, type ZimMedia } from "@talos/adapters";
import { forgetMediaCatalog, WALLET_SERVICES } from "@talos/engine";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

// Doug Wallet's routes in the app (docs/adr/doug-0135-doug-wallet.md §9): the page any member reads, the switches of
// who may configure, the history of who manages billing, the top-up's way back, and the flags the apps read.

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  forgetMediaCatalog();
  await current?.close();
});

async function start(zim: ZimMedia | null, env: Record<string, string> = {}, extra = {}) {
  t = await createTestServer({ zimMedia: zim, env: { ALLOW_SIGNUP: "true", ...env }, ...extra });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  return { owner, base: `/api/app/organizations/${orgId}`, orgId };
}

const authConfig = async (owner: ReturnType<typeof browser>) =>
  (await (await owner("/api/app/auth-config")).json()) as { zimMedia: boolean; wallet: string | null };

test("without a wallet: no flag, and the routes answer wallet.off", async () => {
  const { owner, base } = await start(null);
  expect(await authConfig(owner)).toMatchObject({ zimMedia: false, wallet: null });
  for (const path of ["/wallet", "/wallet/history"]) {
    const res = await owner(`${base}${path}`);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("wallet.off");
  }
});

test("the page, the switch and the history, each with its permission", async () => {
  const media: FakeZimMedia = createFakeZimMedia();
  const { owner, base, orgId } = await start(media);
  media.credit(orgId, 300);
  expect(await authConfig(owner)).toMatchObject({ zimMedia: true, wallet: "direct" });

  const view = (await (await owner(`${base}/wallet`)).json()) as {
    mode: string;
    balance: number;
    canTopUp: boolean;
    editable: boolean;
    services: { id: string; served: boolean; on: boolean; paidBy: string }[];
  };
  expect(view).toMatchObject({ mode: "direct", balance: 300, canTopUp: true, editable: true });
  // Every service the wallet knows, in its order: a new one shows here with no count to update.
  expect(view.services.map((s) => s.id)).toEqual([...WALLET_SERVICES]);
  expect(view.services.find((s) => s.id === "media")).toMatchObject({ served: true, on: true, paidBy: "wallet" });

  const member = await joinByInvitation(t, owner, orgId, "member@example.com");
  expect((await member(`${base}/wallet`)).status).toBe(200);
  expect((await member(`${base}/wallet/services/media`, { method: "PUT", json: { on: false } })).status).toBe(403);
  expect((await member(`${base}/wallet/history`)).status).toBe(403);

  const bad = await owner(`${base}/wallet/services/claude`, { method: "PUT", json: { on: false } });
  expect(bad.status).toBe(400);
  expect(((await bad.json()) as { error: { code: string } }).error.code).toBe("wallet.unknown_service");
  const off = await owner(`${base}/wallet/services/media`, { method: "PUT", json: { on: false } });
  expect(off.status).toBe(200);
  const switched = (await off.json()) as typeof view;
  expect(switched.services.find((s) => s.id === "media")).toMatchObject({ on: false, paidBy: "none" });

  const history = (await (await owner(`${base}/wallet/history`)).json()) as {
    balance: number;
    ledger: { kind: string; credits: number }[];
  };
  expect(history.balance).toBe(300);
  expect(history.ledger[0]).toMatchObject({ kind: "adjust", credits: 300 });

  media.failNext(502);
  const down = await owner(`${base}/wallet/history`);
  expect(down.status).toBe(502);
  // In English and by code: the apps word it (`errors.wallet.unavailable`).
  expect(await down.json()).toMatchObject({
    error: { code: "wallet.unavailable", message: "The wallet isn't answering. Try again shortly." },
  });
});

test("a top-up comes back to the page it was asked from, when it is this workspace's", async () => {
  const media = createFakeZimMedia();
  const { owner, base, orgId } = await start(media);
  const buy = async (returnTo?: string) =>
    (
      (await (
        await owner(`${base}/media/topups`, { json: { pack: "pack_10", ...(returnTo ? { returnTo } : {}) } })
      ).json()) as {
        checkoutUrl: string;
      }
    ).checkoutUrl;
  const back = (url: string) => decodeURIComponent(new URL(url).searchParams.get("back") ?? "");
  expect(back(await buy(`/org/${orgId}/wallet`))).toEndWith(`/org/${orgId}/wallet`);
  expect(back(await buy())).toEndWith(`/org/${orgId}/media`);
  expect(back(await buy("https://evil.example/x"))).toEndWith(`/org/${orgId}/media`);
  expect(back(await buy("/org/0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b/wallet"))).toEndWith(`/org/${orgId}/media`);
});

test("on a relay server the Mídia flag follows whether the relay answers", async () => {
  const fake = createFakeZimMedia();
  let up = false;
  const relayed = createZimMediaOver(fake.transport(), { mode: "relay", available: () => up });
  const { owner } = await start(relayed);
  expect(await authConfig(owner)).toMatchObject({ zimMedia: false, wallet: "relay" });
  up = true;
  expect(await authConfig(owner)).toMatchObject({ zimMedia: true, wallet: "relay" });
});

test("a server that never reached its relay has no wallet to show; one that did keeps it while the relay is away", async () => {
  const fake = createFakeZimMedia();
  let known = false;
  const relayed = createZimMediaOver(fake.transport(), { mode: "relay", available: () => false, known: () => known });
  const { owner } = await start(relayed);
  // A new installation while TALOS's relay is off: no wallet anywhere in the apps, no Mídia.
  expect(await authConfig(owner)).toMatchObject({ zimMedia: false, wallet: null });
  // It registered once: the wallet's page is there, and says so itself when the relay doesn't answer.
  known = true;
  expect(await authConfig(owner)).toMatchObject({ zimMedia: false, wallet: "relay" });
});

test("the wallet relay is mounted only with WALLET_RELAY_SERVE on a direct server", async () => {
  const media = createFakeZimMedia();
  const wallet = { ZIM_MEDIA_URL: "https://wallet.test", ZIM_MEDIA_SECRET: "s".repeat(32) };
  await start(media, wallet, { walletRelayTransport: media.transport() });
  const register = () =>
    t.app.request("/api/wallet-relay/v1/instances", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ publicUrl: "https://self.example", version: "1" }),
    });
  expect((await register()).status).toBe(404);
  await t.close();
  t = undefined as unknown as TestServer;

  await start(media, { ...wallet, WALLET_RELAY_SERVE: "true" }, { walletRelayTransport: media.transport() });
  const res = await register();
  expect(res.status).toBe(201);
  const { id, secret } = (await res.json()) as { id: string; secret: string };
  const services = await t.app.request("/api/wallet-relay/v1/services", {
    headers: { authorization: `Bearer ${id}.${secret}` },
  });
  expect(((await services.json()) as { services: { id: string }[] }).services.map((s) => s.id)).toEqual([
    "media",
    "fixed-ip",
  ]);
});
