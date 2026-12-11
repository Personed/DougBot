import { afterEach, beforeEach, expect, test } from "bun:test";
import { noPlatformCredentials } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import { parseOpenRouterModels, setOpenRouterModels } from "@talos/providers";
import fixture from "../../providers/test/fixtures/openrouter-models.json";
import { createCredential, createModelGateway, MissingCredentialError } from "../src";
import {
  forgetHouseBalances,
  HOUSE_AI_MODEL,
  type HouseAi,
  houseAiState,
  houseAiView,
  houseThinker,
  setHouseAi,
  settleHouseAiCharges,
  walletRelayModelAccess,
} from "../src/house-ai";
import { type Fixture, setup } from "./fixtures";

/*
 * docs/adr/doug-0135-doug-wallet.md §8.5: on a server that reaches Doug Wallet through TALOS's relay, the reserve AI
 * and the navigator are model calls sent to the relay in their provider's own shape, with the installation's
 * credentials as the key; this server never charges. The reserve AI keeps its switch, its monthly limit and its place
 * (doug-0047), its month's credits are what the price list says for the tokens; the navigator comes last, after the
 * server's key and the workspace's.
 */

let f: Fixture | undefined;
afterEach(async () => {
  setOpenRouterModels({}, 0);
  await f?.close();
  f = undefined;
});
beforeEach(() => forgetHouseBalances());

const RELAY = "https://relay.example/api/wallet-relay/v1";

/** A server on the relay: the wallet passes through it (balance, price list), and charging is refused. */
function relayHouse(o: { balance?: number; served?: boolean; walletOn?: boolean } = {}) {
  const state = { balance: o.balance ?? 500, served: o.served ?? true, walletOn: o.walletOn ?? true, charged: 0 };
  const access = walletRelayModelAccess({
    url: RELAY,
    socket: async () => ({ url: "wss://x", headers: { authorization: "Bearer inst-id.inst-secret" } }),
  });
  const house: HouseAi = {
    relay: {
      served: async () => state.served,
      baseURL: (orgId) => access.baseURL("house", orgId),
      key: access.key,
    },
    walletOn: async () => state.walletOn,
    media: {
      balance: async () => ({ balance: state.balance }),
      // Never called on a relay server.
      chargeAi: async () => {
        state.charged++;
        throw new Error("relay_charges");
      },
      catalog: async () => ({
        models: [],
        packs: [],
        ai: { [HOUSE_AI_MODEL]: { creditsPerMillionTokens: { input: 400, cachedInput: 100, output: 800 } } },
      }),
    },
  };
  return { house, state };
}

const ask = (fx: Fixture) => {
  fx.provider.calls.length = 0;
  return fx.gateway.stream({
    orgId: fx.org.id,
    agentId: fx.agent.id,
    agent: houseThinker(fx.agent),
    system: "s",
    messages: [{ role: "user", content: "oi" }],
    maxTokens: 300,
    onDelta() {},
  });
};

test("the reserve AI answers through the relay only while it is ready there, and never charges", async () => {
  const { house, state } = relayHouse();
  f = await setup({
    house,
    reply: () => ({ chunks: ["oi"], usage: { inputTokens: 1_000_000, outputTokens: 1250, cacheReadTokens: 0 } }),
  });
  const fx = f;
  const orgId = fx.org.id;
  expect(await houseAiState(fx.db, house, orgId)).toBe("off");
  await setHouseAi(fx.db, house, fx.owner.id, orgId, { on: true, monthlyCredits: 800 });
  expect(await houseAiState(fx.db, house, orgId)).toBe("ready");

  const result = await ask(fx);
  await fx.gateway.settledHouseCharges();
  const call = fx.provider.calls.at(-1);
  expect(call?.apiKey).toBe("inst-id.inst-secret");
  expect(call?.endpoint).toEqual({ style: "anthropic", baseURL: `${RELAY}/ai/house/${orgId}` });
  expect(call?.request.model).toBe(HOUSE_AI_MODEL);
  const [usage] = await fx.db
    .select()
    .from(schema.usageRecords)
    .where(eq(schema.usageRecords.id, result.usageRecordId));
  expect(usage).toMatchObject({ billedTo: "house", provider: "deepseek", credentialId: null });

  // The price list's credits for the tokens: 1M input at 400 + 1,250 output at 800 a million = 401 credits.
  const [use] = await fx.db.select().from(schema.houseAiUses);
  expect(use).toMatchObject({ id: result.usageRecordId, credits: 401, inputTokens: 1_000_000, outputTokens: 1250 });
  expect(use?.chargedAt).not.toBeNull();
  expect(state.charged).toBe(0);
  // Nothing to send later either.
  expect(await settleHouseAiCharges(fx.db, house, new Date(Date.now() + 3600_000))).toBe(0);
  expect(state.charged).toBe(0);

  // A second call of the same size: the fraction carried (802 for the month's tokens, 401 of them already).
  await ask(fx);
  await fx.gateway.settledHouseCharges();
  const view = await houseAiView(fx.db, house, fx.owner.id, orgId);
  expect(view).toMatchObject({ available: true, spentThisMonth: 802, state: "limit" });
  await expect(ask(fx)).rejects.toThrow("Add an API key");

  // Under the limit again, but the wallet is empty: nothing goes.
  await setHouseAi(fx.db, house, fx.owner.id, orgId, { monthlyCredits: null });
  state.balance = 0;
  forgetHouseBalances();
  expect(await houseAiState(fx.db, house, orgId)).toBe("empty");
  // Doug Wallet's own switch stops it, and a relay that stopped serving it is no reserve AI.
  state.balance = 500;
  forgetHouseBalances();
  state.walletOn = false;
  expect(await houseAiState(fx.db, house, orgId)).toBe("off");
  state.walletOn = true;
  state.served = false;
  expect(await houseAiState(fx.db, house, orgId)).toBe("unconfigured");
  expect((await houseAiView(fx.db, house, fx.owner.id, orgId)).available).toBe(false);
  expect(await fx.gateway.hasModelCredential(houseThinker(fx.agent))).toBe(false);
});

test("a row whose price list couldn't be read is priced later, still without charging", async () => {
  const { house, state } = relayHouse();
  const catalog = house.media.catalog;
  house.media.catalog = async () => {
    throw new Error("relay down");
  };
  f = await setup({
    house,
    reply: () => ({ chunks: ["oi"], usage: { inputTokens: 2_000_000, outputTokens: 0 } }),
  });
  await setHouseAi(f.db, house, f.owner.id, f.org.id, { on: true });
  await ask(f);
  await f.gateway.settledHouseCharges();
  const [unpriced] = await f.db.select().from(schema.houseAiUses);
  expect(unpriced).toMatchObject({ credits: 0, chargedAt: null });
  house.media.catalog = catalog;
  expect(await settleHouseAiCharges(f.db, house)).toBe(1);
  const [priced] = await f.db.select().from(schema.houseAiUses);
  expect(priced?.credits).toBe(800);
  expect(state.charged).toBe(0);
});

/** A gateway like the fixture's, with the navigator's ways set. */
const navigatorGateway = (fx: Fixture, navigatorKey: string | null, walletReady: { value: boolean }) =>
  createModelGateway({
    db: fx.db,
    keyWrappers: [fx.keyWrapper],
    platformCredentials: noPlatformCredentials,
    providers: { openrouter: fx.provider, anthropic: fx.provider },
    navigatorKey,
    navigatorRelay: {
      ready: async () => walletReady.value,
      baseURL: (orgId) => `${RELAY}/ai/navigator/${orgId}`,
      key: async () => "inst-id.inst-secret",
    },
  });

const keyCheck = (async () =>
  new Response(JSON.stringify({ data: { is_management_key: false } }))) as unknown as typeof fetch;

test("the navigator's key: the server's, the workspace's, the wallet through the relay, none", async () => {
  f = await setup({
    reply: () => ({ chunks: ["{}"], usage: { inputTokens: 40, outputTokens: 6 }, costNanoUsd: 1234 }),
  });
  const fx = f;
  setOpenRouterModels(parseOpenRouterModels(fixture));
  const wallet = { value: false };
  const call = (gateway: ReturnType<typeof navigatorGateway>) => {
    fx.provider.calls.length = 0;
    return gateway.stream({
      orgId: fx.org.id,
      agentId: fx.agent.id,
      system: "nav",
      messages: [{ role: "user", content: "page" }],
      maxTokens: 100,
      navigator: { model: "qwen/qwen3.7-flash" },
      onDelta: () => {},
    });
  };

  // None: no key and an empty (or switched off) wallet.
  const relayed = navigatorGateway(fx, null, wallet);
  expect(await relayed.navigatorSource(fx.org.id)).toBeNull();
  expect(await relayed.navigatorReady(fx.org.id)).toBe(false);
  expect(await call(relayed).catch((e: unknown) => e)).toBeInstanceOf(MissingCredentialError);

  // The wallet: the relay, with the installation's credentials, billed to the wallet.
  wallet.value = true;
  expect(await relayed.navigatorSource(fx.org.id)).toBe("wallet");
  expect(await relayed.navigatorReady(fx.org.id)).toBe(true);
  const paid = await call(relayed);
  expect(fx.provider.calls[0]).toMatchObject({
    apiKey: "inst-id.inst-secret",
    endpoint: { style: "openai", baseURL: `${RELAY}/ai/navigator/${fx.org.id}` },
  });
  const [record] = await fx.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.id, paid.usageRecordId));
  expect(record).toMatchObject({ billedTo: "wallet", provider: "openrouter", credentialId: null });

  // The workspace's own OpenRouter key wins over the wallet.
  await createCredential(
    fx.db,
    fx.keyWrapper,
    fx.owner.id,
    fx.org.id,
    { provider: "openrouter", label: "OpenRouter", apiKey: "or-test-key-5678" },
    { fetch: keyCheck },
  );
  expect(await relayed.navigatorSource(fx.org.id)).toBe("workspace");
  const own = await call(relayed);
  expect(fx.provider.calls[0]?.apiKey).toBe("or-test-key-5678");
  expect(fx.provider.calls[0]?.endpoint).toBeUndefined();
  const [ownRecord] = await fx.db
    .select()
    .from(schema.usageRecords)
    .where(eq(schema.usageRecords.id, own.usageRecordId));
  expect(ownRecord?.billedTo).toBe("org");

  // The server's own key wins over both.
  const served = navigatorGateway(fx, "sk-or-navigator", wallet);
  expect(await served.navigatorSource(fx.org.id)).toBe("server");
  await call(served);
  expect(fx.provider.calls[0]?.apiKey).toBe("sk-or-navigator");
});

test("on a direct server the wallet pays the server's navigator key, after the workspace's own key", async () => {
  const breaks = { value: false };
  f = await setup({
    reply: () =>
      breaks.value
        ? { chunks: ["{"], failMidStream: { inputTokens: 4000, retryable: false } }
        : { chunks: ["{}"], usage: { inputTokens: 40, outputTokens: 6 }, costNanoUsd: 1234 },
  });
  const fx = f;
  setOpenRouterModels(parseOpenRouterModels(fixture));
  const ready = { value: false };
  const charged: { orgId: string; costNanoUsd: number; key: string }[] = [];
  const gateway = createModelGateway({
    db: fx.db,
    keyWrappers: [fx.keyWrapper],
    platformCredentials: noPlatformCredentials,
    providers: { openrouter: fx.provider, anthropic: fx.provider },
    navigatorKey: "sk-or-house",
    navigatorWallet: {
      ready: async () => ready.value,
      charge: async (input) => {
        charged.push(input);
      },
    },
  });
  const call = () => {
    fx.provider.calls.length = 0;
    return gateway.stream({
      orgId: fx.org.id,
      agentId: fx.agent.id,
      system: "nav",
      messages: [{ role: "user", content: "page" }],
      maxTokens: 100,
      navigator: { model: "qwen/qwen3.7-flash" },
      onDelta: () => {},
    });
  };

  // An empty wallet and no key of the workspace's: no navigator, the server's key isn't free for it.
  expect(await gateway.navigatorSource(fx.org.id)).toBeNull();
  expect(await call().catch((e: unknown) => e)).toBeInstanceOf(MissingCredentialError);
  expect(charged).toEqual([]);

  // A ready wallet: the server's key, billed to the wallet and charged what OpenRouter reported, keyed by the row.
  ready.value = true;
  expect(await gateway.navigatorSource(fx.org.id)).toBe("wallet");
  const paid = await call();
  expect(fx.provider.calls[0]?.apiKey).toBe("sk-or-house");
  const [record] = await fx.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.id, paid.usageRecordId));
  expect(record?.billedTo).toBe("wallet");
  expect(charged).toEqual([{ orgId: fx.org.id, costNanoUsd: Number(record?.costNanoUsd), key: paid.usageRecordId }]);
  expect(charged[0]?.costNanoUsd).toBeGreaterThan(0);

  // A call that fails part-way is charged once, what its partial row says.
  charged.length = 0;
  breaks.value = true;
  expect(await call().catch((e: unknown) => e)).toBeInstanceOf(Error);
  breaks.value = false;
  const partials = await fx.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.partial, true));
  expect(partials).toHaveLength(1);
  expect(partials[0]?.billedTo).toBe("wallet");
  expect(charged).toEqual([
    { orgId: fx.org.id, costNanoUsd: Number(partials[0]?.costNanoUsd), key: String(partials[0]?.id) },
  ]);

  // The workspace's own OpenRouter key goes first, and the wallet is charged nothing.
  await createCredential(
    fx.db,
    fx.keyWrapper,
    fx.owner.id,
    fx.org.id,
    { provider: "openrouter", label: "OpenRouter", apiKey: "or-test-key-5678" },
    { fetch: keyCheck },
  );
  expect(await gateway.navigatorSource(fx.org.id)).toBe("workspace");
  charged.length = 0;
  await call();
  expect(fx.provider.calls[0]?.apiKey).toBe("or-test-key-5678");
  expect(charged).toEqual([]);
});

test("Mercury on the server's Inception key: no thinking, paid by a ready wallet, none without one", async () => {
  f = await setup({
    reply: () => ({ chunks: ['{"done":"ok"}'], usage: { inputTokens: 1000, outputTokens: 30 } }),
  });
  const fx = f;
  const ready = { value: false };
  const charged: { orgId: string; costNanoUsd: number; key: string }[] = [];
  const gateway = createModelGateway({
    db: fx.db,
    keyWrappers: [fx.keyWrapper],
    platformCredentials: noPlatformCredentials,
    providers: { inception: fx.provider, openrouter: fx.provider, anthropic: fx.provider },
    navigatorInceptionKey: "ik-house",
    navigatorWallet: {
      ready: async () => ready.value,
      charge: async (input) => {
        charged.push(input);
      },
    },
  });
  const call = () => {
    fx.provider.calls.length = 0;
    return gateway.stream({
      orgId: fx.org.id,
      agentId: fx.agent.id,
      system: "nav",
      messages: [{ role: "user", content: "page" }],
      maxTokens: 2000,
      navigator: { model: "mercury-3" },
      onDelta: () => {},
    });
  };

  expect(await call().catch((e: unknown) => e)).toBeInstanceOf(MissingCredentialError);
  expect(await gateway.navigatorReady(fx.org.id)).toBe(false);

  ready.value = true;
  expect(await gateway.navigatorSource(fx.org.id)).toBe("wallet");
  const paid = await call();
  expect(fx.provider.calls[0]).toMatchObject({ apiKey: "ik-house", request: { model: "mercury-3", effort: "none" } });
  const [record] = await fx.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.id, paid.usageRecordId));
  // Inception's list prices: 1,000 tokens in at 200 and 30 out at 700 nano-USD each.
  expect(record).toMatchObject({ billedTo: "wallet", provider: "inception", model: "mercury-3" });
  expect(Number(record?.costNanoUsd)).toBe(1000 * 200 + 30 * 700);
  expect(charged).toEqual([{ orgId: fx.org.id, costNanoUsd: 1000 * 200 + 30 * 700, key: paid.usageRecordId }]);
});
