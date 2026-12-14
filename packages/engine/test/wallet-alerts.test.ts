import { afterEach, describe, expect, test } from "bun:test";
import { createFakeZimMedia, type WalletRelayClient, type ZimMedia } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  createDougWallet,
  createWalletAlerts,
  createWalletCharges,
  noteWalletLevel,
  WALLET_LOW_CREDITS,
  walletLevel,
} from "../src";
import { renderPush } from "../src/push-messages";
import { addMember, type Fixture, setup } from "./fixtures";

// The Doug Wallet's low and empty notices (docs/adr/doug-0135-doug-wallet.md, addendum 2026-12-06): once per crossing,
// to who may top it up, re-armed by a top-up over the line.

let f: Fixture | null = null;
afterEach(async () => {
  await f?.close();
  f = null;
});

async function walletNotices(fx: Fixture) {
  const rows = await fx.db
    .select()
    .from(schema.notifications)
    .where(and(eq(schema.notifications.orgId, fx.org.id), eq(schema.notifications.kind, "wallet_credits")));
  return rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.groupKey.localeCompare(b.groupKey));
}

describe("walletLevel", () => {
  test("empty below a credit, low under the line, else ok", () => {
    expect(walletLevel(0)).toBe("empty");
    expect(walletLevel(0.5)).toBe("empty");
    expect(walletLevel(-3)).toBe("empty");
    expect(walletLevel(1)).toBe("low");
    expect(walletLevel(WALLET_LOW_CREDITS - 1)).toBe("low");
    expect(walletLevel(WALLET_LOW_CREDITS)).toBe("ok");
    expect(walletLevel(100)).toBe("ok");
  });
});

describe("noteWalletLevel", () => {
  test("low, then empty, once each, to who manages billing; a top-up re-arms both and closes them", async () => {
    f = await setup();
    const fx = f;
    const admin = await addMember(fx.db, fx.org.id, "admin", "bia");
    const member = await addMember(fx.db, fx.org.id, "member", "caio");
    let at = Date.parse("2026-12-06T12:00:00Z");
    const deps = {
      db: fx.db,
      now: () => {
        at += 1000;
        return new Date(at);
      },
    };
    const orgId = fx.org.id;

    expect(await noteWalletLevel(deps, orgId, 120)).toBeNull();
    expect(await walletNotices(fx)).toEqual([]);

    expect(await noteWalletLevel(deps, orgId, 32)).toBe("low");
    expect(await noteWalletLevel(deps, orgId, 20)).toBeNull();
    let rows = await walletNotices(fx);
    expect(new Set(rows.map((r) => r.userId))).toEqual(new Set([fx.owner.id, admin.id]));
    expect(rows.some((r) => r.userId === member.id)).toBe(false);
    expect(rows.every((r) => r.waiting && r.doneAt === null)).toBe(true);
    expect(rows[0]?.latest).toEqual({ statusTo: "low", credits: 32 });

    expect(await noteWalletLevel(deps, orgId, 0)).toBe("empty");
    expect(await noteWalletLevel(deps, orgId, 0)).toBeNull();
    // Back over a credit but still under the line: nothing new.
    expect(await noteWalletLevel(deps, orgId, 10)).toBeNull();
    rows = await walletNotices(fx);
    const low = rows.filter((r) => (r.latest as { statusTo?: string }).statusTo === "low");
    const empty = rows.filter((r) => (r.latest as { statusTo?: string }).statusTo === "empty");
    expect(low).toHaveLength(2);
    expect(empty).toHaveLength(2);
    // "Ran out" stands for "running low".
    expect(low.every((r) => r.doneAt !== null)).toBe(true);
    expect(empty.every((r) => r.doneAt === null)).toBe(true);

    // A top-up over the line: both re-armed, the open notice done.
    expect(await noteWalletLevel(deps, orgId, 1000)).toBe("rearmed");
    expect(await noteWalletLevel(deps, orgId, 1000)).toBeNull();
    expect((await walletNotices(fx)).every((r) => r.doneAt !== null)).toBe(true);

    // And told again on the next crossing.
    expect(await noteWalletLevel(deps, orgId, 0)).toBe("empty");
    expect((await walletNotices(fx)).filter((r) => r.doneAt === null)).toHaveLength(2);
  });

  test("straight to empty tells only that, and low is not told after it", async () => {
    f = await setup();
    const deps = { db: f.db };
    expect(await noteWalletLevel(deps, f.org.id, 0)).toBe("empty");
    expect(await noteWalletLevel(deps, f.org.id, 5)).toBeNull();
    const rows = await walletNotices(f);
    expect(rows.map((r) => (r.latest as { statusTo?: string }).statusTo)).toEqual(["empty"]);
  });

  test("two processes at once tell it once", async () => {
    f = await setup();
    const deps = { db: f.db };
    const told = await Promise.all([noteWalletLevel(deps, f.org.id, 3), noteWalletLevel(deps, f.org.id, 3)]);
    expect(told.filter((x) => x === "low")).toHaveLength(1);
    expect(await walletNotices(f)).toHaveLength(1);
  });
});

describe("DougWallet.ready tells the alerts", () => {
  test("a direct server: what its charges can still spend, once per level", async () => {
    f = await setup();
    const fx = f;
    const media = createFakeZimMedia();
    const charges = createWalletCharges({ db: fx.db, media });
    const alerts = createWalletAlerts({ db: fx.db });
    const wallet = createDougWallet({
      mode: "direct",
      db: fx.db,
      media,
      charges,
      served: { jev: () => true },
      observe: alerts.observe,
    });
    const orgId = fx.org.id;
    media.credit(orgId, 40);
    expect(await wallet.ready(orgId, "jev")).toBe("ready");
    expect(await wallet.ready(orgId, "jev")).toBe("ready");
    await alerts.settled();
    expect((await walletNotices(fx)).map((r) => (r.latest as { statusTo?: string }).statusTo)).toEqual(["low"]);

    media.credit(orgId, 500);
    wallet.forget(orgId);
    charges.forgetBalance(orgId);
    expect(await wallet.ready(orgId, "jev")).toBe("ready");
    await alerts.settled();
    expect((await walletNotices(fx)).every((r) => r.doneAt !== null)).toBe(true);
  });

  test("a relay installation: the balance through the relay, empty told", async () => {
    f = await setup();
    const fx = f;
    const media = createFakeZimMedia({ credits: 0 });
    const relay = {
      available: () => true,
      services: async () => ({ pricing: { creditsPerUsd: 1000, marginBps: 1500 }, services: [{ id: "jev" }] }),
    } as unknown as WalletRelayClient;
    const relayed: ZimMedia = { ...media, mode: "relay" };
    const alerts = createWalletAlerts({ db: fx.db });
    const wallet = createDougWallet({
      mode: "relay",
      db: fx.db,
      media: relayed,
      relay,
      served: {},
      observe: alerts.observe,
    });
    expect(await wallet.ready(fx.org.id, "jev")).toBe("empty");
    await alerts.settled();
    expect((await walletNotices(fx)).map((r) => (r.latest as { statusTo?: string }).statusTo)).toEqual(["empty"]);
  });

  test("a failing alert never stands in a service's way", async () => {
    f = await setup();
    const media = createFakeZimMedia();
    media.credit(f.org.id, 10);
    const wallet = createDougWallet({
      mode: "relay",
      db: f.db,
      media: { ...media, mode: "relay" },
      relay: {
        available: () => true,
        services: async () => ({ pricing: { creditsPerUsd: 1000, marginBps: 1500 }, services: [{ id: "jev" }] }),
      } as unknown as WalletRelayClient,
      served: {},
      observe: () => {
        throw new Error("boom");
      },
    });
    expect(await wallet.ready(f.org.id, "jev")).toBe("ready");
  });
});

test("the push says it in the person's language, with what is left", () => {
  expect(renderPush("pt-BR", { kind: "wallet_credits", waiting: true, status: "low", credits: 32 })).toEqual({
    title: "Seus créditos da Doug Wallet estão acabando (restam 32)",
    body: "Ligações, imagens e o resto seguem enquanto houver saldo. A recarga fica na página Carteira.",
  });
  expect(renderPush("en", { kind: "wallet_credits", waiting: true, status: "empty" }).title).toBe(
    "Your Doug Wallet credits ran out",
  );
});
