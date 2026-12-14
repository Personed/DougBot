import { afterEach, describe, expect, test } from "bun:test";
import { createFakeZimMedia, type FakeZimMedia, type WalletRelayClient } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  createDougWallet,
  createJevJudge,
  createJevKey,
  createJevRouterStrategy,
  createLocalKeyWrapper,
  createOrganization,
  createWalletCharges,
  type JevKey,
  type JevUsage,
  jevCostOf,
  jevMonth,
  type OrgLimits,
  platformCapJudge,
  platformCapReached,
  type RoutingInput,
  setOrgLimits,
  WALLET_SERVICES,
  type WalletServiceId,
  withJudgeFallback,
} from "../src";
import { type Fixture, SECRET, setup } from "./fixtures";

// Jev paid by each workspace's Doug Wallet (docs/adr/doug-0135-doug-wallet.md §8.4): the installation's own key or week
// first, else the workspace's wallet, through TALOS's wallet relay on a self-hosted server; on a direct server the
// wallet pays a workspace's Jev past its platform cap.

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const clock = { now: 1_800_000_000_000 };
const tick = (ms: number) => {
  clock.now += ms;
};
const USAGE = { input_tokens: 1000, output_tokens: 4 };
const ANSWER = { model: "jev-1.14", answers: { stop: { noul: 0.9 } }, usage: USAGE };
const question = { stop: { type: "noul" as const, instructions: "Stop?", criteria: { true: "yes", false: "no" } } };

/** A fake TypeSafe: every call answered `status`, its urls kept. */
function typesafe(status = 200) {
  const urls: string[] = [];
  const fetch = (async (url: string) => {
    urls.push(String(url));
    return Response.json(status < 300 ? ANSWER : { detail: {} }, { status });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, urls };
}

/** TALOS's wallet relay as an installation sees it: Jev served, each answer chosen by the test. */
function fakeRelay(answer: (org: string) => Response | Promise<Response>) {
  const asked: { path: string; org: string | undefined; body: unknown }[] = [];
  const relay: WalletRelayClient = {
    url: "https://relay.test/api/wallet-relay/v1",
    async request(path, init = {}) {
      asked.push({ path, org: init.org, body: init.body ? JSON.parse(String(init.body)) : null });
      return answer(init.org ?? "");
    },
    socket: async () => ({ url: "", headers: {} }),
    services: async () => ({ pricing: { creditsPerUsd: 1000, marginBps: 1500 }, services: [{ id: "jev" }] }),
    transport: () => {
      throw new Error("not used");
    },
    available: () => true,
    registered: () => true,
  };
  return { relay, asked };
}

const noneServed = Object.fromEntries(WALLET_SERVICES.map((id) => [id, () => false])) as Record<
  WalletServiceId,
  () => boolean
>;

function jevKeyOf(o: {
  envKey?: string;
  fetch?: typeof globalThis.fetch;
  wallet?: ReturnType<typeof createDougWallet>;
  relayUrl?: string;
  platformCap?: (orgId: string) => Promise<boolean>;
}): JevKey {
  const keyWrapper = createLocalKeyWrapper(SECRET);
  return createJevKey({
    db: f.db,
    keyWrapper,
    keyWrappers: [keyWrapper],
    envKey: o.envKey,
    fetch: o.fetch,
    relayUrl: o.relayUrl,
    wallet: o.wallet,
    platformCap: o.platformCap,
    now: () => clock.now,
  });
}

/** A self-hosted server's wallet: through the relay, `media` holding each workspace's credits. */
function relayWallet(media: FakeZimMedia, relay: WalletRelayClient) {
  return createDougWallet({ mode: "relay", db: f.db, media, relay, served: {}, now: () => clock.now });
}

async function secondOrg() {
  const made = await createOrganization(f.db, f.owner.id, { name: "Other" });
  return made.organization.id;
}

/** The usage rows Jev left, oldest first. */
const jevRows = () =>
  f.db
    .select({
      orgId: schema.usageRecords.orgId,
      billedTo: schema.usageRecords.billedTo,
      cost: schema.usageRecords.costNanoUsd,
    })
    .from(schema.usageRecords)
    .where(eq(schema.usageRecords.provider, "typesafe"))
    .orderBy(schema.usageRecords.createdAt);

const ask = (judge: { ask: ReturnType<typeof createJevJudge>["ask"] }, orgId: string, calibrated?: boolean) =>
  judge.ask({ orgId, kind: "stop_request", state: { message: "para" }, questions: question, calibrated });

describe("forOrg: the installation's own first", () => {
  test("a key of its own answers every workspace as before, and the wallet is never asked", async () => {
    f = await setup();
    const ts = typesafe();
    const media = createFakeZimMedia({ credits: 100 });
    const { relay, asked } = fakeRelay(() => Response.json(ANSWER));
    const key = jevKeyOf({ envKey: "ts-key", fetch: ts.fetch, wallet: relayWallet(media, relay) });
    const way = await key.forOrg(f.org.id).way();
    expect(way?.billedTo).toBe("platform");
    expect(key.forOrg(f.org.id).usable()).toBe(true);
    const judge = createJevJudge({ key, gateway: f.gateway, fetch: ts.fetch });
    expect((await ask(judge, f.org.id)).stop?.noul).toBe(0.9);
    expect(ts.urls).toHaveLength(1);
    expect(asked).toEqual([]);
    expect(await jevRows()).toMatchObject([{ orgId: f.org.id, billedTo: "platform" }]);
    expect(await key.paysPastCap(f.org.id)).toBe(false);
    expect((await key.view()).wallet).toBe(false);
  });

  test("a running courtesy week wins over the wallet", async () => {
    f = await setup();
    const ts = typesafe();
    const media = createFakeZimMedia({ credits: 100 });
    const { relay, asked } = fakeRelay(() => Response.json(ANSWER));
    const key = jevKeyOf({
      fetch: ts.fetch,
      relayUrl: "https://talos.test",
      wallet: relayWallet(media, relay),
    });
    await key.ready();
    await key.saveTrial(
      { token: "trial.secret", email: "o@example.com", endsAt: new Date(clock.now + 86_400_000).toISOString() },
      f.owner.id,
    );
    expect((await key.forOrg(f.org.id).way())?.billedTo).toBe("platform");
    expect(key.own()).toBe(false);
    const judge = createJevJudge({ key, gateway: f.gateway, fetch: ts.fetch });
    await ask(judge, f.org.id);
    expect(ts.urls).toEqual(["https://talos.test/api/jev-relay/v1/systemone"]);
    expect(asked).toEqual([]);
  });
});

describe("forOrg: the wallet, per workspace", () => {
  test("each workspace pays its own calls through the relay; one with an empty wallet gets none", async () => {
    f = await setup();
    const other = await secondOrg();
    const media = createFakeZimMedia({ credits: 0 });
    media.credit(f.org.id, 50);
    const { relay, asked } = fakeRelay(() => Response.json(ANSWER));
    const key = jevKeyOf({ wallet: relayWallet(media, relay) });
    expect((await key.view()).wallet).toBe(true);

    // The predicates read memory and never wait: unknown at first, then each workspace's own answer.
    expect(key.forOrg(f.org.id).usable()).toBe(false);
    expect(key.forOrg(other).usable()).toBe(false);
    await key.forOrg(f.org.id).way();
    await key.forOrg(other).way();
    expect(key.forOrg(f.org.id).usable()).toBe(true);
    expect(key.forOrg(other).usable()).toBe(false);
    expect(key.usable()).toBe(false);

    const judge = withJudgeFallback(
      createJevJudge({ key, gateway: f.gateway }),
      { name: "llm", ask: async () => ({ stop: { noul: 0.1 } }) },
      (orgId) => (orgId === undefined ? key.usable() : key.forOrg(orgId).usable()),
    );
    expect(judge.nameFor?.(f.org.id)).toBe("jev");
    expect(judge.nameFor?.(other)).toBe("llm");
    expect((await ask(judge, f.org.id)).stop?.noul).toBe(0.9);
    expect((await ask(judge, other)).stop?.noul).toBe(0.1);
    expect(asked).toEqual([
      {
        path: "jev/systemone",
        org: f.org.id,
        body: { state: { message: "para" }, model: "jev-latest", questions: question },
      },
    ]);
    // Recorded with Jev's own cost, paid by the wallet: never the platform's, never the key's month.
    expect(await jevRows()).toEqual([{ orgId: f.org.id, billedTo: "wallet", cost: jevCostOf(USAGE) }]);
    expect(await platformCapReached(f.db, f.org.id)).toBe(false);
    expect(await jevMonth(f.db)).toEqual({ decisions: 0, costNanoUsd: 0 });
  });

  test("a 402 skips that workspace for a minute, never the others; a top-up answers again after it", async () => {
    f = await setup();
    const other = await secondOrg();
    const media = createFakeZimMedia({ credits: 10 });
    let broke = true;
    const { relay, asked } = fakeRelay((org) =>
      org === f.org.id && broke
        ? Response.json({ error: { code: "no_credit" } }, { status: 402 })
        : Response.json(ANSWER),
    );
    const key = jevKeyOf({ wallet: relayWallet(media, relay) });
    const judge = createJevJudge({ key, gateway: f.gateway });
    await expect(ask(judge, f.org.id)).rejects.toThrow("answered 402");
    // Skipped without asking the relay; the other workspace goes on.
    await expect(ask(judge, f.org.id)).rejects.toThrow("Jev has no key now");
    expect(key.forOrg(f.org.id).usable()).toBe(false);
    expect((await ask(judge, other)).stop?.noul).toBe(0.9);
    expect(asked.map((a) => a.org)).toEqual([f.org.id, other]);

    broke = false;
    tick(59_000);
    await expect(ask(judge, f.org.id)).rejects.toThrow("Jev has no key now");
    tick(2000);
    expect((await ask(judge, f.org.id)).stop?.noul).toBe(0.9);
    expect(asked.map((a) => a.org)).toEqual([f.org.id, other, f.org.id]);
  });

  test("the relay's outages skip it a minute after three in a row, like a key's", async () => {
    f = await setup();
    const media = createFakeZimMedia({ credits: 10 });
    const { relay, asked } = fakeRelay(() => Response.json({ error: { code: "jev_unavailable" } }, { status: 503 }));
    const key = jevKeyOf({ wallet: relayWallet(media, relay) });
    const judge = createJevJudge({ key, gateway: f.gateway });
    for (let i = 0; i < 3; i++) await expect(ask(judge, f.org.id)).rejects.toThrow("answered 503");
    await expect(ask(judge, f.org.id)).rejects.toThrow("Jev has no key now");
    expect(asked).toHaveLength(3);
    tick(61_000);
    await expect(ask(judge, f.org.id)).rejects.toThrow("answered 503");
    expect(await jevRows()).toEqual([]);
  });

  test("the router and a vision predicate ask about one workspace", async () => {
    f = await setup();
    const other = await secondOrg();
    const media = createFakeZimMedia({ credits: 0 });
    media.credit(f.org.id, 5);
    const { relay, asked } = fakeRelay(() =>
      Response.json({ model: "jev-1.14", answers: { needs_agent: { noul: 0.9 } }, usage: USAGE }),
    );
    const key = jevKeyOf({ wallet: relayWallet(media, relay) });
    const usage: JevUsage[] = [];
    const strategy = createJevRouterStrategy({ key, recordUsage: async (u) => void usage.push(u) });
    await key.forOrg(f.org.id).way();
    await key.forOrg(other).way();
    expect(strategy.on?.(f.org.id)).toBe(true);
    expect(strategy.on?.(other)).toBe(false);
    const vision = (orgId: string) => key.forOrg(orgId).usable();
    expect(vision(f.org.id)).toBe(true);
    expect(vision(other)).toBe(false);
    const input: RoutingInput = {
      orgId: f.org.id,
      channel: { id: f.general.id, name: "general", topic: "" },
      thread: [],
      message: { id: "m1", author: "Ana", body: "alguém sabe o status?" },
      candidates: [{ agentId: f.agent.id, handle: "dev", name: "Dev", role: "", about: "" }],
    };
    const decided = await strategy.decide(input);
    expect(decided.strategy).toBe("jev");
    expect(asked.map((a) => [a.path, a.org])).toEqual([["jev/systemone", f.org.id]]);
    expect(usage).toEqual([
      {
        orgId: f.org.id,
        model: "jev-1.14",
        inputTokens: 1000,
        outputTokens: 4,
        costNanoUsd: jevCostOf(USAGE),
        billedTo: "wallet",
      },
    ]);
    await expect(strategy.decide({ ...input, orgId: other })).rejects.toThrow("Jev has no key now");
  });
});

describe("a direct server past a workspace's platform cap", () => {
  const NONE: OrgLimits = {
    members: null,
    membersMax: null,
    payerUserId: null,
    storageBytes: null,
    uploadBytesPerDay: null,
    platformUsdPerMonth: null,
    connectorUsdPerMonth: null,
  };
  const spend = (usd: number) =>
    f.db.insert(schema.usageRecords).values({
      orgId: f.org.id,
      kind: "router",
      provider: "typesafe",
      model: "jev-latest",
      requestedModel: "jev-latest",
      inputTokens: 1,
      outputTokens: 1,
      costNanoUsd: Math.round(usd * 1e9),
      billedTo: "platform",
    });

  async function direct(credits: number) {
    const media = createFakeZimMedia({ credits });
    const charges = createWalletCharges({ db: f.db, media, now: () => clock.now });
    const ts = typesafe();
    const holder: { key: JevKey | null } = { key: null };
    const wallet = createDougWallet({
      mode: "direct",
      db: f.db,
      media,
      charges,
      served: { ...noneServed, jev: () => holder.key?.own() ?? false },
      now: () => clock.now,
    });
    const key = jevKeyOf({
      envKey: "house-key",
      fetch: ts.fetch,
      wallet,
      platformCap: (orgId) => platformCapReached(f.db, orgId),
    });
    holder.key = key;
    const llm = { name: "llm", ask: async () => ({ stop: { noul: 0.1 } }) };
    const judge = withJudgeFallback(
      platformCapJudge(f.db, createJevJudge({ key, gateway: f.gateway, fetch: ts.fetch }), (orgId) =>
        key.paysPastCap(orgId),
      ),
      llm,
    );
    return { media, ts, key, judge };
  }
  const charged = () => f.db.select().from(schema.walletCharges);

  test("paid by the wallet when it is ready: the house key answers and the call is charged", async () => {
    f = await setup();
    const { ts, judge } = await direct(100);
    expect((await ask(judge, f.org.id)).stop?.noul).toBe(0.9);
    expect(await charged()).toEqual([]);
    await setOrgLimits(f.db, f.org.id, { ...NONE, platformUsdPerMonth: 3 });
    await spend(3);
    expect((await ask(judge, f.org.id)).stop?.noul).toBe(0.9);
    expect(ts.urls).toHaveLength(2);
    expect(await charged()).toMatchObject([{ wallet: f.org.id, service: "jev", costNanoUsd: jevCostOf(USAGE) }]);
    const rows = await jevRows();
    expect(rows.map((r) => r.billedTo)).toEqual(["platform", "platform", "wallet"]);
    // The wallet's calls never move the cap, nor the key's month.
    expect(await jevMonth(f.db)).toMatchObject({ decisions: 2 });
  });

  test("today's fallback when the wallet can't pay", async () => {
    f = await setup();
    const { ts, judge } = await direct(0);
    await setOrgLimits(f.db, f.org.id, { ...NONE, platformUsdPerMonth: 3 });
    await spend(3);
    expect((await ask(judge, f.org.id)).stop?.noul).toBe(0.1);
    await expect(ask(judge, f.org.id, true)).rejects.toThrow("platform_cap");
    expect(ts.urls).toEqual([]);
    expect(await charged()).toEqual([]);
  });
});
