import { afterEach, describe, expect, test } from "bun:test";
import {
  createFakeZimMedia,
  createMemoryRateLimiter,
  createWalletRelayClient,
  type WalletRelayClient,
  WalletRelayIdentityError,
  type ZimMedia,
} from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  authenticateWalletRelay,
  createDougWallet,
  createLocalKeyWrapper,
  createWalletCharges,
  forgetUnusedWalletRelayRegistrations,
  isWalletService,
  noteCraftUnlock,
  platformSpendThisMonth,
  reattachWalletRelay,
  registerWalletRelay,
  relayPassthrough,
  relayWalletKey,
  setWalletRelayBlocked,
  setWalletService,
  usedEarlierAt,
  WALLET_RELAY_LIMITS,
  WALLET_RELAY_UNUSED_MS,
  WALLET_RELAY_UNUSED_QUIET_MS,
  WALLET_SERVICES,
  type WalletServiceId,
  walletHistory,
  walletRelayCredentials,
  walletRelayInstallationFacts,
  walletRelayRequestAllowed,
  walletView,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

// Doug Wallet's engine (docs/adr/doug-0135-doug-wallet.md): the relay's identity and namespacing, the passthrough's
// allowlist, charges that never get lost, the one question every feature asks, and the wallet's page.

let f: Fixture | null = null;
afterEach(async () => {
  await f?.close();
  f = null;
});

const INSTALLATION = "0190a0a0-0000-7000-8000-000000000001";
const OTHER = "0190a0a0-0000-7000-8000-000000000002";
const ORG = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";

const noneServed = Object.fromEntries(WALLET_SERVICES.map((id) => [id, () => false])) as Record<
  WalletServiceId,
  () => boolean
>;

describe("services", () => {
  test("the ADR's fourteen, in its order", () => {
    expect(WALLET_SERVICES).toEqual([
      "media",
      "fixed-ip",
      "house-voice",
      "gpt-live",
      "jev",
      "house-ai",
      "navigator",
      "speech",
      "tts",
      "web-search",
      "web-scrape",
      "places",
      "gemini-live",
      "phone-call",
    ]);
    expect(isWalletService("jev")).toBe(true);
    expect(isWalletService("claude")).toBe(false);
  });
});

describe("the relay's namespacing (§5)", () => {
  test("a key per installation and workspace, never a uuid, never another's", () => {
    const key = relayWalletKey(INSTALLATION, ORG);
    expect(key).toMatch(/^r_[A-Za-z0-9_-]{22}_[A-Za-z0-9_-]{22}$/);
    expect(key).not.toBe(relayWalletKey(OTHER, ORG));
    expect(key).not.toBe(relayWalletKey(INSTALLATION, OTHER));
    expect(relayWalletKey(INSTALLATION, ORG.toUpperCase())).toBe(key);
    expect(() => relayWalletKey(INSTALLATION, "not-a-uuid")).toThrow();
    expect(() => relayWalletKey("r_x", ORG)).toThrow();
  });

  test("the passthrough forwards the allowlist with the wallet's key, and refuses the rest", () => {
    const key = relayWalletKey(INSTALLATION, ORG);
    const allowed: [string, string, string][] = [
      ["GET", "/v1/catalog", "/v1/catalog"],
      ["GET", "/v1/catalog?v=2", "/v1/catalog?v=2"],
      ["GET", "/v1/catalog?v=2&x=1", "/v1/catalog"],
      ["POST", "/v1/quote", "/v1/quote"],
      ["GET", `/v1/wallets/${ORG}/balance?ledger=1`, `/v1/wallets/${key}/balance?ledger=1`],
      ["GET", `/v1/wallets/${ORG}/usage?since=x`, `/v1/wallets/${key}/usage?since=x`],
      ["POST", `/v1/wallets/${ORG}/refs`, `/v1/wallets/${key}/refs`],
      ["POST", `/v1/wallets/${ORG}/generations`, `/v1/wallets/${key}/generations`],
      ["GET", `/v1/wallets/${ORG}/generations?limit=5`, `/v1/wallets/${key}/generations?limit=5`],
      ["GET", `/v1/wallets/${ORG}/generations/abc`, `/v1/wallets/${key}/generations/abc`],
      ["GET", `/v1/wallets/${ORG}/generations/abc/file`, `/v1/wallets/${key}/generations/abc/file`],
      ["POST", `/v1/wallets/${ORG}/topups`, `/v1/wallets/${key}/topups`],
      ["GET", `/v1/wallets/${ORG}/topups`, `/v1/wallets/${key}/topups`],
      ["GET", `/v1/wallets/${ORG}/topups/tp_1`, `/v1/wallets/${key}/topups/tp_1`],
      ["GET", `/v1/wallets/${ORG}/proxy`, `/v1/wallets/${key}/proxy`],
      ["PUT", `/v1/wallets/${ORG}/proxy`, `/v1/wallets/${key}/proxy`],
      ["DELETE", `/v1/wallets/${ORG}/proxy`, `/v1/wallets/${key}/proxy`],
      ["POST", `/v1/wallets/${ORG}/proxy/replace`, `/v1/wallets/${key}/proxy/replace`],
    ];
    for (const [method, path, forwarded] of allowed) {
      const pass = relayPassthrough(method, path, INSTALLATION);
      expect(pass.ok ? pass.path : `${pass.code}`).toBe(forwarded);
    }
    const refs = relayPassthrough("POST", `/v1/wallets/${ORG}/refs`, INSTALLATION);
    expect(refs.ok && refs.needsCredit).toBe(true);
    const topup = relayPassthrough("POST", `/v1/wallets/${ORG}/topups`, INSTALLATION);
    expect(topup.ok && topup.topup).toBe(true);

    const refused: [string, string, string][] = [
      ["POST", `/v1/wallets/${ORG}/calls`, "relay_charges"],
      ["POST", `/v1/wallets/${ORG}/ai`, "relay_charges"],
      ["POST", `/v1/wallets/${ORG}/usage`, "relay_charges"],
      ["GET", "/v1/wallets/not-a-uuid/balance", "invalid_org"],
      // Another wallet's key, or one of the relay's own workspaces under a key: never a uuid, so refused.
      ["GET", `/v1/wallets/${relayWalletKey(OTHER, ORG)}/balance`, "invalid_org"],
      ["DELETE", `/v1/wallets/${ORG}/generations/abc`, "not_found"],
      ["GET", "/v1/admin/wallets", "not_found"],
      ["GET", `/v1/wallets/${ORG}/../${OTHER}/balance`, "not_found"],
      ["GET", `/v1/wallets/${ORG}%2F..%2F${OTHER}/balance`, "not_found"],
    ];
    for (const [method, path, code] of refused) {
      const pass = relayPassthrough(method, path, INSTALLATION);
      expect(pass.ok ? "forwarded" : pass.code).toBe(code);
    }
  });
});

describe("the relay's identity (§5)", () => {
  test("register, authenticate, keep a moved address, block", async () => {
    f = await setup();
    const made = await registerWalletRelay(f.db, { publicUrl: "https://self.example/x", version: "1.2" });
    const [row] = await f.db.select().from(schema.walletRelayInstallations);
    expect(row?.publicUrl).toBe("https://self.example");
    expect(row?.secretHash).not.toBe(made.secret);
    expect(await authenticateWalletRelay(f.db, `Bearer ${made.id}.wrong`)).toBe("unauthorized");
    expect(await authenticateWalletRelay(f.db, `Bearer ${OTHER}.${made.secret}`)).toBe("unauthorized");
    expect(await authenticateWalletRelay(f.db, "")).toBe("unauthorized");
    const later = new Date(Date.now() + 120_000);
    const who = await authenticateWalletRelay(f.db, `Bearer ${made.id}.${made.secret}`, "https://moved.example", later);
    expect(typeof who === "object" && who.publicUrl).toBe("https://moved.example");
    expect(await setWalletRelayBlocked(f.db, made.id, true)).toBe(true);
    expect(await authenticateWalletRelay(f.db, `Bearer ${made.id}.${made.secret}`)).toBe("blocked");
  });

  test("an installation's request limit", async () => {
    const limiter = createMemoryRateLimiter();
    for (let i = 0; i < WALLET_RELAY_LIMITS.perMinute.limit; i++) {
      expect((await walletRelayRequestAllowed(limiter, INSTALLATION)).allowed).toBe(true);
    }
    expect((await walletRelayRequestAllowed(limiter, INSTALLATION)).allowed).toBe(false);
    expect((await walletRelayRequestAllowed(limiter, OTHER)).allowed).toBe(true);
  });

  test("the installation's credentials, sealed; an identity it can't use is an error, never none", async () => {
    f = await setup();
    const key = createLocalKeyWrapper("wallet-test-".padEnd(48, "x"));
    const creds = walletRelayCredentials(f.db, () => [key], "https://relay.example/v1");
    expect(await creds.get()).toBeNull();
    expect(await creds.save({ instanceId: INSTALLATION, secret: "the-secret" })).toEqual({
      instanceId: INSTALLATION,
      secret: "the-secret",
    });
    const [row] = await f.db.select().from(schema.instanceWalletRelay);
    expect(row?.secret).not.toContain("the-secret");
    expect(await creds.get()).toEqual({ instanceId: INSTALLATION, secret: "the-secret" });
    // The same relay spelled differently keeps the identity.
    for (const spelled of [
      "https://relay.example/v1/",
      "https://RELAY.example:443/v1",
      " https://relay.example/v1// ",
    ]) {
      expect(await walletRelayCredentials(f.db, () => [key], spelled).get()).toEqual({
        instanceId: INSTALLATION,
        secret: "the-secret",
      });
    }
    // Another relay, or another key wrapper: an error, so nothing registers over it.
    await expect(walletRelayCredentials(f.db, () => [key], "https://other.example/v1").get()).rejects.toBeInstanceOf(
      WalletRelayIdentityError,
    );
    const otherKey = createLocalKeyWrapper("another-key-".padEnd(48, "y"));
    await expect(
      walletRelayCredentials(f.db, () => [otherKey], "https://relay.example/v1").get(),
    ).rejects.toBeInstanceOf(WalletRelayIdentityError);
    // A second save never replaces the first: it returns what is stored.
    expect(await creds.save({ instanceId: OTHER, secret: "late" })).toEqual({
      instanceId: INSTALLATION,
      secret: "the-secret",
    });
    // Only the owner's attach replaces it.
    await creds.attach({ instanceId: OTHER, secret: "given" });
    expect(await creds.get()).toEqual({ instanceId: OTHER, secret: "given" });
  });

  test("two replicas registering at once end with one identity", async () => {
    f = await setup();
    const db = f.db;
    const key = createLocalKeyWrapper("wallet-test-".padEnd(48, "x"));
    let n = 0;
    const replica = () => {
      const seen: string[] = [];
      const fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/instances")) {
          n++;
          await Bun.sleep(5);
          return Response.json(
            { id: `0190a0a0-0000-7000-8000-00000000010${n}`, secret: `secret-${n}` },
            { status: 201 },
          );
        }
        seen.push(new Headers(init.headers).get("authorization") ?? "");
        return Response.json({ pricing: null, services: [] });
      }) as typeof globalThis.fetch;
      return {
        seen,
        client: createWalletRelayClient({
          url: "https://relay.example/v1",
          credentials: walletRelayCredentials(db, () => [key], "https://relay.example/v1"),
          publicUrl: "https://self.example",
          version: "test",
          fetch,
        }),
      };
    };
    const [a, b] = [replica(), replica()];
    await Promise.all([a.client.request("services"), b.client.request("services")]);
    expect(n).toBe(2);
    const rows = await db.select().from(schema.instanceWalletRelay);
    expect(rows).toHaveLength(1);
    // Both replicas call with the identity stored.
    expect(new Set([...a.seen, ...b.seen]).size).toBe(1);
    expect(a.seen[0]).toContain(rows[0]?.instanceId ?? "missing");
  });

  test("the operator attaches an installation to its identity again: a new secret, the old one stops", async () => {
    f = await setup();
    const made = await registerWalletRelay(f.db, { publicUrl: "https://self.example", version: "1" });
    const again = await reattachWalletRelay(f.db, made.id, "https://self.example/");
    if (!again.ok) throw new Error(again.why);
    expect(again.id).toBe(made.id);
    expect(again.facts).toMatchObject({ publicUrl: "https://self.example", usedAt: null, walletsCharged: 0 });
    expect(await authenticateWalletRelay(f.db, `Bearer ${made.id}.${made.secret}`)).toBe("unauthorized");
    expect(await authenticateWalletRelay(f.db, `Bearer ${made.id}.${again.secret}`)).toMatchObject({ id: made.id });
    expect(await reattachWalletRelay(f.db, OTHER, "https://self.example")).toEqual({ ok: false, why: "unknown" });
  });

  test("the id alone is never enough: a wrong address re-attaches nothing", async () => {
    f = await setup();
    const made = await registerWalletRelay(f.db, { publicUrl: "https://self.example", version: "1" });
    await authenticateWalletRelay(f.db, `Bearer ${made.id}.${made.secret}`, null, new Date(), true);
    const charges = createWalletCharges({ db: f.db, media: createFakeZimMedia({ credits: 10 }) });
    await charges.charge({ wallet: relayWalletKey(made.id, ORG), service: "jev", costNanoUsd: 1, key: "a" });
    await charges.charge({ wallet: relayWalletKey(made.id, OTHER), service: "jev", costNanoUsd: 1, key: "b" });
    for (const address of ["https://evil.example", "http://self.example", "self.example", ""]) {
      const refused = await reattachWalletRelay(f.db, made.id, address);
      expect(refused).toMatchObject({ ok: false, why: "address" });
      // What the operator checks against comes back even when refused.
      expect(refused.ok === false && refused.why === "address" && refused.facts.walletsCharged).toBe(2);
    }
    // The old secret still works: nothing changed.
    expect(await authenticateWalletRelay(f.db, `Bearer ${made.id}.${made.secret}`)).toMatchObject({ id: made.id });
  });

  test("a registration no workspace used is forgotten once old and quiet; a used one stays", async () => {
    f = await setup();
    const unused = await registerWalletRelay(f.db, { publicUrl: "https://a.example", version: "1" });
    const used = await registerWalletRelay(f.db, { publicUrl: "https://b.example", version: "1" });
    // A call that names no workspace (`GET services`) never makes a registration used (addendum 2026-12-05).
    await authenticateWalletRelay(f.db, `Bearer ${unused.id}.${unused.secret}`);
    await authenticateWalletRelay(f.db, `Bearer ${used.id}.${used.secret}`, null, new Date(), true);
    const rows = await f.db.select().from(schema.walletRelayInstallations);
    expect(rows.find((r) => r.id === unused.id)?.usedAt).toBeNull();
    expect(rows.find((r) => r.id === used.id)?.usedAt).not.toBeNull();
    expect(await forgetUnusedWalletRelayRegistrations(f.db)).toBe(0);
    // A day old but still calling: kept.
    const tomorrow = new Date(Date.now() + WALLET_RELAY_UNUSED_MS + 60_000);
    expect(await forgetUnusedWalletRelayRegistrations(f.db, tomorrow)).toBe(0);
    const quiet = new Date(Date.now() + WALLET_RELAY_UNUSED_QUIET_MS + 60_000);
    expect(await forgetUnusedWalletRelayRegistrations(f.db, quiet)).toBe(1);
    const left = await f.db.select().from(schema.walletRelayInstallations);
    expect(left.map((r) => r.id)).toEqual([used.id]);
    expect(await authenticateWalletRelay(f.db, `Bearer ${unused.id}.${unused.secret}`)).toBe("unauthorized");
  });

  test("a craft unlock is counted on the installation, for the operator", async () => {
    f = await setup();
    const made = await registerWalletRelay(f.db, { publicUrl: "https://self.example", version: "1" });
    await noteCraftUnlock(f.db, made.id);
    await noteCraftUnlock(f.db, made.id);
    const facts = await walletRelayInstallationFacts(f.db, made.id);
    expect(facts?.craftUnlocks).toBe(2);
    expect(facts?.craftUnlockedAt).toBeInstanceOf(Date);
  });

  test("known is never told: whether an address had a used installation is the operator's alone", async () => {
    f = await setup();
    const first = await registerWalletRelay(f.db, { publicUrl: "https://self.example", version: "1" });
    expect(first.known).toBe(false);
    expect(first.usedBefore).toBeUndefined();
    await authenticateWalletRelay(f.db, `Bearer ${first.id}.${first.secret}`, null, new Date(), true);
    const second = await registerWalletRelay(f.db, { publicUrl: "https://self.example/", version: "1" });
    // The caller is never told (addendum 2026-12-05); the relay's log is.
    expect(second.known).toBe(false);
    expect(second.usedBefore).toBe(true);
    expect(await usedEarlierAt(f.db, "https://self.example", second.id)).toBe(true);
    // The older one, attached again by the operator, is never the newer one's.
    await authenticateWalletRelay(f.db, `Bearer ${second.id}.${second.secret}`, null, new Date(), true);
    expect(await usedEarlierAt(f.db, "https://self.example", first.id)).toBe(false);
    // A local or made-up http address says nothing.
    const local = await registerWalletRelay(f.db, { publicUrl: "http://localhost:3000", version: "1" });
    await authenticateWalletRelay(f.db, `Bearer ${local.id}.${local.secret}`, null, new Date(), true);
    expect(
      (await registerWalletRelay(f.db, { publicUrl: "http://localhost:3000", version: "1" })).usedBefore,
    ).toBeUndefined();
  });
});

describe("charges (§6)", () => {
  test("a key charges once; a batch sums per wallet and service into one charge", async () => {
    f = await setup();
    const media = createFakeZimMedia({ credits: 10_000 });
    const charges = createWalletCharges({ db: f.db, media });
    await charges.charge({ wallet: ORG, service: "jev", costNanoUsd: 400_000_000, key: "call-1" });
    await charges.charge({ wallet: ORG, service: "jev", costNanoUsd: 400_000_000, key: "call-1" });
    await charges.charge({ wallet: ORG, service: "jev", costNanoUsd: 600_000_000, key: "call-2", calls: 2 });
    await charges.charge({ wallet: ORG, service: "web-search", costNanoUsd: 100_000_000, key: "call-3" });
    await charges.charge({ wallet: OTHER, service: "jev", costNanoUsd: 100_000_000, key: "call-4" });
    expect(await charges.settle()).toEqual({ batches: 3, credits: 1150 + 115 + 115 });
    expect(media.calls.filter((c) => c.startsWith("usage "))).toHaveLength(3);
    expect(await media.usage(ORG)).toMatchObject({
      services: expect.arrayContaining([{ service: "jev", credits: 1150, calls: 3 }]),
    });
    const rows = await f.db.select().from(schema.walletCharges);
    expect(rows.every((r) => r.sentAt && r.batchId)).toBe(true);
    // Nothing left: the next tick sends nothing.
    expect(await charges.settle()).toEqual({ batches: 0, credits: 0 });
  });

  test("a failed batch goes again with the same key; a wallet service without the meter keeps the rows", async () => {
    f = await setup();
    const warnings: string[] = [];
    const media = createFakeZimMedia({ credits: 1000 });
    const charges = createWalletCharges({ db: f.db, media, log: { warn: (m) => warnings.push(m) } });
    await charges.charge({ wallet: ORG, service: "jev", costNanoUsd: 1e9, key: "a" });
    media.failNext(502);
    expect(await charges.settle()).toEqual({ batches: 0, credits: 0 });
    const [held] = await f.db.select().from(schema.walletCharges);
    expect(held?.batchId).toBeTruthy();
    expect(held?.sentAt).toBeNull();
    // A new call meanwhile gets a batch of its own; the first goes with its own key.
    await charges.charge({ wallet: ORG, service: "jev", costNanoUsd: 1e9, key: "b" });
    expect((await charges.settle()).batches).toBe(2);
    const [again] = await f.db.select().from(schema.walletCharges).where(eq(schema.walletCharges.key, "a"));
    expect(again?.batchId).toBe(held?.batchId ?? "");

    const old = createFakeZimMedia({ credits: 1000 }).without("usage");
    const waits = createWalletCharges({ db: f.db, media: old, log: { warn: (m) => warnings.push(m) } });
    await waits.charge({ wallet: OTHER, service: "jev", costNanoUsd: 1e9, key: "c" });
    await waits.settle();
    await waits.settle();
    const [kept] = await f.db.select().from(schema.walletCharges).where(eq(schema.walletCharges.key, "c"));
    expect(kept?.sentAt).toBeNull();
    // Said once per process, not per try.
    expect(warnings.filter((w) => w.includes("no usage meter"))).toHaveLength(1);
  });

  test("a batch refused for good is parked: never sent again, never owed; a 429 goes again", async () => {
    f = await setup();
    const warnings: string[] = [];
    const media = createFakeZimMedia({ credits: 3 });
    const charges = createWalletCharges({ db: f.db, media, log: { warn: (m) => warnings.push(m) } });
    await charges.charge({ wallet: ORG, service: "jev", costNanoUsd: 2_000_000, key: "dead" });
    expect(await charges.canPay(ORG, 1)).toBe(false);
    media.failNext(400, "invalid_request");
    expect(await charges.settle()).toEqual({ batches: 0, credits: 0 });
    const [parked] = await f.db.select().from(schema.walletCharges).where(eq(schema.walletCharges.key, "dead"));
    expect(parked?.failedAt).toBeTruthy();
    expect(parked?.sentAt).toBeNull();
    expect(warnings.some((w) => w.includes("parked"))).toBe(true);
    // Out of what the wallet owes, and out of the next ticks.
    expect(await charges.canPay(ORG, 1)).toBe(true);
    const sent = () => media.calls.filter((c) => c.startsWith("usage ")).length;
    const before = sent();
    expect(await charges.settle()).toEqual({ batches: 0, credits: 0 });
    expect(sent()).toBe(before);

    // A 429 keeps its rows to go again with the same key.
    await charges.charge({ wallet: ORG, service: "jev", costNanoUsd: 1e9, key: "busy" });
    media.failNext(429);
    expect((await charges.settle()).batches).toBe(0);
    const [held] = await f.db.select().from(schema.walletCharges).where(eq(schema.walletCharges.key, "busy"));
    expect(held?.failedAt).toBeNull();
    expect((await charges.settle()).batches).toBe(1);
  });

  test("canPay takes the unsent off the balance; a wallet that never answered can't pay", async () => {
    f = await setup();
    const media = createFakeZimMedia({ credits: 3 });
    const charges = createWalletCharges({ db: f.db, media });
    expect(await charges.canPay(ORG, 3)).toBe(true);
    expect(await charges.creditsFor(1e9)).toBeCloseTo(1150);
    // 2,000,000 nano-USD is 2.3 credits.
    await charges.charge({ wallet: ORG, service: "jev", costNanoUsd: 2_000_000, key: "a" });
    expect(await charges.canPay(ORG, 1)).toBe(false);
    expect(await charges.canPay(ORG, 0.5)).toBe(true);
    const down = createFakeZimMedia();
    down.failNext(502);
    // It used to read as able to pay; a balance nobody could read is never credit (§5): the relay refuses as an outage.
    expect(await createWalletCharges({ db: f.db, media: down }).canPay(OTHER, 100)).toBe(false);
  });

  test("a wallet service that stops answering: the last balance within ten minutes stands in, then nothing", async () => {
    f = await setup();
    const media = createFakeZimMedia({ credits: 50 });
    const clock = { at: Date.now() };
    const charges = createWalletCharges({ db: f.db, media, now: () => clock.at });
    expect(await charges.available(ORG)).toBe(50);
    const balance = media.balance;
    media.balance = async () => {
      throw new Error("down");
    };
    clock.at += 5 * 60_000;
    expect(await charges.available(ORG)).toBe(50);
    clock.at += 6 * 60_000;
    expect(await charges.available(ORG)).toBeNull();
    expect(await charges.hold({ id: crypto.randomUUID(), wallet: ORG, credits: 1, ttlMs: 60_000 })).toBe("unknown");
    // A wallet it never read is never served.
    expect(await charges.available(OTHER)).toBeNull();
    media.balance = balance;
  });

  test("holds and open voice sessions count against the wallet until they end; expired holds don't", async () => {
    f = await setup();
    const media = createFakeZimMedia({ credits: 100 });
    const clock = { at: Date.now() };
    const charges = createWalletCharges({ db: f.db, media, now: () => clock.at });
    const a = crypto.randomUUID();
    expect(await charges.hold({ id: a, wallet: ORG, credits: 60, ttlMs: 60_000 })).toBe("held");
    expect(await charges.available(ORG)).toBe(40);
    expect(await charges.hold({ id: crypto.randomUUID(), wallet: ORG, credits: 41, ttlMs: 60_000 })).toBe("short");
    await f.db.insert(schema.walletRelaySessions).values({
      installationId: INSTALLATION,
      wallet: ORG,
      key: crypto.randomUUID(),
      service: "house-voice",
      maxSeconds: 60,
      heldCredits: 20,
    });
    expect(await charges.available(ORG)).toBe(20);
    await charges.setHold(a, 10);
    expect(await charges.available(ORG)).toBe(70);
    await charges.release(a);
    expect(await charges.available(ORG)).toBe(80);
    expect(await charges.hold({ id: crypto.randomUUID(), wallet: ORG, credits: 30, ttlMs: 1000 })).toBe("held");
    clock.at += 2000;
    expect(await charges.available(ORG)).toBe(80);
  });

  test("a burst of calls on a small wallet: refused once the holds reach the balance", async () => {
    f = await setup();
    const media = createFakeZimMedia({ credits: 100 });
    const charges = createWalletCharges({ db: f.db, media });
    const results = await Promise.all(
      Array.from({ length: 25 }, () =>
        charges.hold({ id: crypto.randomUUID(), wallet: ORG, credits: 10, ttlMs: 60_000 }),
      ),
    );
    expect(results.filter((r) => r === "held")).toHaveLength(10);
    expect(results.filter((r) => r === "short")).toHaveLength(15);
    expect(await charges.available(ORG)).toBe(0);
  });
});

describe("two processes on one database (§6)", () => {
  test("a charge taken on one counts on the other until it reads a balance after it", async () => {
    // Was (the second review's proof): B read 100, A sent a 90-credit batch, and B went on believing 100 for 15 s
    // and held 90 again.
    f = await setup();
    const media = createFakeZimMedia({ credits: 100 });
    const clock = { at: Date.now() };
    const a = createWalletCharges({ db: f.db, media, now: () => clock.at });
    const b = createWalletCharges({ db: f.db, media, now: () => clock.at });
    expect(await b.available(ORG)).toBe(100);
    await a.charge({ wallet: ORG, service: "navigator", costNanoUsd: 78_260_870, key: "k1" });
    await a.settle();
    expect(media.balanceOf(ORG)).toBe(10);
    // A noted the balance its charge answered, which holds it: counted once.
    expect(await a.available(ORG)).toBe(10);
    // B's balance is from before it: the batch sent after it still counts.
    expect(await b.available(ORG)).toBe(10);
    expect(await b.hold({ id: crypto.randomUUID(), wallet: ORG, credits: 90, ttlMs: 60_000 })).toBe("short");
    // Read again past the clock margin, the balance holds the batch, and it isn't counted twice.
    clock.at += 20_000;
    expect(await b.available(ORG)).toBe(10);
  });

  test("a reserve AI charge, a voice session and a passthrough write taken on one count on the other", async () => {
    f = await setup();
    const media = createFakeZimMedia({ credits: 1000 });
    const clock = { at: Date.now() };
    const b = createWalletCharges({ db: f.db, media, now: () => clock.at });
    expect(await b.available(ORG)).toBe(1000);
    // What another process took at the wallet service after B read, each by its own row (stamped by its clock).
    const taken = new Date(clock.at + 1000);
    await media.chargeAi(ORG, {
      idempotencyKey: "ai-1",
      model: "deepseek-flash",
      inputTokens: 1_000_000,
      cachedInputTokens: 0,
      outputTokens: 0,
    });
    await f.db.insert(schema.walletRelayAiCharges).values({
      id: crypto.randomUUID(),
      wallet: ORG,
      model: "deepseek-flash",
      inputTokens: 1_000_000,
      credits: 400,
      chargedAt: taken,
    });
    await f.db.insert(schema.walletRelaySessions).values({
      installationId: INSTALLATION,
      wallet: ORG,
      key: crypto.randomUUID(),
      service: "house-voice",
      maxSeconds: 60,
      credits: 100,
      chargedAt: taken,
    });
    await f.db.insert(schema.walletRelayHolds).values({
      id: crypto.randomUUID(),
      wallet: ORG,
      credits: 200,
      takenAt: taken,
      expiresAt: new Date(clock.at + 600_000),
    });
    expect(await b.available(ORG)).toBe(300);
    // A charge stamped a moment before B's read (another clock) still counts; one well before it doesn't.
    const c = createWalletCharges({ db: f.db, media, now: () => clock.at + 3000 });
    expect(await c.available(ORG)).toBeLessThanOrEqual(media.balanceOf(ORG) - 700);
    clock.at += 20_000;
    expect(await b.available(ORG)).toBe(media.balanceOf(ORG));
  });
});

describe("DougWallet.ready (§7)", () => {
  test("a direct server: unserved, off, empty, unavailable, ready", async () => {
    f = await setup();
    const media = createFakeZimMedia();
    const charges = createWalletCharges({ db: f.db, media });
    let jev = false;
    const wallet = createDougWallet({
      mode: "direct",
      db: f.db,
      media,
      charges,
      served: { ...noneServed, jev: () => jev },
    });
    const orgId = f.org.id;
    expect(await wallet.ready(orgId, "jev")).toBe("unserved");
    jev = true;
    expect(await wallet.ready(orgId, "jev")).toBe("empty");
    media.credit(orgId, 10);
    wallet.forget(orgId);
    expect(await wallet.ready(orgId, "jev")).toBe("ready");
    await setWalletService({ db: f.db, wallet }, f.owner.id, orgId, "jev", false);
    expect(await wallet.ready(orgId, "jev")).toBe("off");
    await setWalletService({ db: f.db, wallet }, f.owner.id, orgId, "jev", true);
    wallet.forget(orgId);
    media.failNext(502);
    expect(await wallet.ready(orgId, "jev")).toBe("unavailable");
    expect(wallet.relay).toBeNull();
    expect(wallet.charges).toBe(charges);
  });

  test("a relay server: served when the relay lists it, unavailable while it doesn't answer", async () => {
    f = await setup();
    const media = createFakeZimMedia({ credits: 5 });
    let up = true;
    const relay = {
      available: () => up,
      services: async () => ({ pricing: { creditsPerUsd: 1000, marginBps: 2000 }, services: [{ id: "jev" }] }),
    } as unknown as WalletRelayClient;
    const relayed: ZimMedia = { ...media, mode: "relay" };
    const wallet = createDougWallet({ mode: "relay", db: f.db, media: relayed, relay, served: {} });
    expect(wallet.charges).toBeNull();
    expect(await wallet.served("jev")).toBe(true);
    expect(await wallet.ready(f.org.id, "web-search")).toBe("unserved");
    expect(await wallet.ready(f.org.id, "jev")).toBe("ready");
    expect(await wallet.pricing()).toEqual({ creditsPerUsd: 1000, marginBps: 2000 });
    expect(await wallet.creditsFor(1e9)).toBeCloseTo(1200);
    up = false;
    expect(await wallet.ready(f.org.id, "jev")).toBe("unavailable");
  });
});

describe("the wallet's page (§9)", () => {
  test("any member reads it; who pays each service and its month", async () => {
    f = await setup();
    const media = createFakeZimMedia({ credits: 2000 });
    const charges = createWalletCharges({ db: f.db, media });
    const wallet = createDougWallet({
      mode: "direct",
      db: f.db,
      media,
      charges,
      served: { ...noneServed, media: () => true, "house-voice": () => true, jev: () => true, "fixed-ip": () => true },
    });
    await media.chargeUsage(f.org.id, { idempotencyKey: "x", service: "jev", costNanoUsd: 1e9, calls: 312 });
    // Phone calls on the house voice come under an id the services don't list: the view keeps them apart.
    await media.chargeUsage(f.org.id, { idempotencyKey: "y", service: "phone", costNanoUsd: 1e8 });
    const member = await addMember(f.db, f.org.id, "member");
    const deps = { db: f.db, wallet, own: { jev: async () => false, speech: async () => true } };
    const view = await walletView(deps, member.id, f.org.id);
    expect(view).toMatchObject({ mode: "direct", available: true, canTopUp: false, editable: false });
    expect(view.month.credits).toBe(1150 + 115);
    expect(view.month.other).toEqual([{ service: "phone", credits: 115, calls: 1 }]);
    const byId = Object.fromEntries(view.services.map((s) => [s.id, s]));
    expect(byId.jev).toMatchObject({ served: true, on: true, paidBy: "wallet", monthCredits: 1150, monthCalls: 312 });
    expect(byId.media).toMatchObject({ monthCredits: 0, monthCalls: 0 });
    expect(byId["house-voice"]?.price).toEqual({ unit: "minute", credits: 20 });
    expect(byId["fixed-ip"]?.price).toEqual({ unit: "month", credits: 500 });
    expect(byId.speech).toMatchObject({ served: false, paidBy: "own" });
    expect(byId.places).toMatchObject({ served: false, paidBy: "none", price: null });
    const owner = await walletView(deps, f.owner.id, f.org.id);
    expect([owner.canTopUp, owner.editable]).toEqual([true, true]);
  });

  test("switching needs configure and is audited; the history needs manage_billing", async () => {
    f = await setup();
    const media = createFakeZimMedia();
    media.credit(f.org.id, 10);
    const wallet = createDougWallet({ mode: "direct", db: f.db, media, served: { ...noneServed, jev: () => true } });
    const deps = { db: f.db, wallet };
    const member = await addMember(f.db, f.org.id, "member");
    await expect(setWalletService(deps, member.id, f.org.id, "jev", false)).rejects.toThrow();
    await expect(setWalletService(deps, f.owner.id, f.org.id, "claude", false)).rejects.toThrow("Not a Doug Wallet");
    const off = await setWalletService(deps, f.owner.id, f.org.id, "jev", false);
    expect(off.services.find((s) => s.id === "jev")).toMatchObject({ on: false, paidBy: "none" });
    await setWalletService(deps, f.owner.id, f.org.id, "jev", false);
    const [settings] = await f.db
      .select({ off: schema.organizationSettings.walletOff })
      .from(schema.organizationSettings)
      .where(eq(schema.organizationSettings.orgId, f.org.id));
    expect(settings?.off).toEqual(["jev"]);
    const audits = await f.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "wallet.service_changed"));
    expect(audits[0]).toMatchObject({
      targetType: "wallet_service",
      targetId: "jev",
      details: { service: "jev", on: false },
    });

    await expect(walletHistory(deps, member.id, f.org.id)).rejects.toThrow();
    const history = await walletHistory(deps, f.owner.id, f.org.id);
    expect(history.balance).toBe(10);
    expect(history.ledger[0]).toMatchObject({ kind: "adjust", credits: 10, service: null });
  });
});

describe("usage billed to the wallet (§7)", () => {
  test("recordExternalUsage with `wallet` never counts against the platform cap", async () => {
    f = await setup();
    await f.gateway.recordExternalUsage({
      orgId: f.org.id,
      kind: "agent",
      provider: "brave",
      model: "search",
      inputTokens: 0,
      outputTokens: 0,
      costNanoUsd: 5e9,
      billedTo: "wallet",
    });
    expect(await platformSpendThisMonth(f.db, f.org.id)).toBe(0);
    await f.gateway.recordExternalUsage({
      orgId: f.org.id,
      kind: "agent",
      provider: "brave",
      model: "search",
      inputTokens: 0,
      outputTokens: 0,
      costNanoUsd: 2e9,
    });
    expect(await platformSpendThisMonth(f.db, f.org.id)).toBe(2);
    const rows = await f.db.select({ billedTo: schema.usageRecords.billedTo }).from(schema.usageRecords);
    expect(rows.map((r) => r.billedTo).sort()).toEqual(["platform", "wallet"]);
  });
});

describe("a relay that can't be reached (§7)", () => {
  test("is never dialled in a request's way: ready() reads unavailable at once, asked behind it once a minute", async () => {
    let dials = 0;
    let at = 1_000_000;
    const fetch = (async () => {
      dials++;
      // A firewall that drops: the request ends only at the client's deadline (30 s to register; 200 ms here).
      await Bun.sleep(200);
      throw new Error("unreachable");
    }) as unknown as typeof globalThis.fetch;
    const client = createWalletRelayClient({
      url: "https://relay.example/api/wallet-relay/v1",
      credentials: {
        get: async () => null,
        save: async (c) => c,
      },
      publicUrl: "https://self.example",
      version: "test",
      fetch,
      now: () => at,
    });
    const wallet = createDougWallet({
      mode: "relay",
      db: {} as never,
      media: createFakeZimMedia({ credits: 100 }),
      relay: client,
      served: {},
    });
    const ask = async () => {
      const started = Date.now();
      expect(await wallet.ready("0193eeee-0000-4000-8000-00000000a1a1", "web-search")).toBe("unavailable");
      return Date.now() - started;
    };
    // A relay that never answered isn't there; the first question starts one probe behind it.
    const waits = [await ask(), await ask(), await ask()];
    expect(waits.every((ms) => ms < 100)).toBe(true);
    await Bun.sleep(260);
    expect(dials).toBe(1);
    // Its failure is kept a minute: more questions dial nothing.
    await ask();
    await ask();
    await Bun.sleep(10);
    expect(dials).toBe(1);
    expect(await client.services()).toBeNull();
    expect(dials).toBe(1);
    // A minute later, one question asks again, behind the scenes.
    at += 60_000;
    expect(await ask()).toBeLessThan(100);
    await Bun.sleep(260);
    expect(dials).toBe(2);
  });
});
