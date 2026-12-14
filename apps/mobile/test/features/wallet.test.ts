import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { creditsPlace, type WalletHistory, type WalletServiceView, type WalletView, walletRows } from "@talos/client";
import type { TFunction } from "i18next";
import {
  balanceSub,
  creditsHref,
  entryTopUp,
  entryWords,
  historyLines,
  packOptions,
  serviceRowWords,
  voiceWallet,
  WALLET_HREF,
  walletFacts,
  walletShows,
  walletState,
} from "../../src/features/wallet/logic";
import { addsCredits } from "../../src/lib/store-rules";
import { translator } from "./fixtures";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

const service = (over: Partial<WalletServiceView> & { id: WalletServiceView["id"] }): WalletServiceView => ({
  served: true,
  on: true,
  paidBy: "wallet",
  monthCredits: 0,
  monthCalls: 0,
  price: null,
  ...over,
});

const PACKS = [
  { id: "p30", brl: 30, credits: 3000 },
  { id: "p100", brl: 100, credits: 10500 },
  { id: "p250", brl: 250, credits: 27500, highlight: true },
];

const view = (over: Partial<WalletView> = {}): WalletView => ({
  mode: "relay",
  available: true,
  balance: 24380,
  packs: PACKS,
  canTopUp: true,
  editable: true,
  pricing: { creditsPerUsd: 1000, marginBps: 1500 },
  month: { since: "2026-12-01T00:00:00.000Z", credits: 3485, other: [] },
  services: [
    service({ id: "house-ai", monthCredits: 2400, monthCalls: 1, price: null }),
    service({ id: "jev", monthCredits: 345, monthCalls: 312 }),
    service({ id: "speech", paidBy: "own" }),
    service({ id: "house-voice", monthCredits: 100, monthCalls: 3, price: { unit: "minute", credits: 20 } }),
  ],
  ...over,
});

let pt: TFunction;
let en: TFunction;
beforeAll(async () => {
  pt = await translator("pt-BR");
  en = await translator("en");
});

describe("Doug Wallet's screen on the phone: its states", () => {
  test("loading, the view failed, the wallet didn't answer, no credits yet, credits", () => {
    expect(walletState(undefined, true)).toBe("loading");
    expect(walletState(undefined, false)).toBe("failed");
    expect(walletState(view({ available: false, balance: null }), false)).toBe("unavailable");
    expect(walletState(view({ balance: null }), false)).toBe("unavailable");
    expect(walletState(view({ balance: 0 }), false)).toBe("empty");
    expect(walletState(view(), false)).toBe("ready");
  });

  test("the top-up and the history only for who manages billing, the switches only for who configures", () => {
    expect(walletShows(view(), true)).toEqual({
      topUp: true,
      switches: true,
      history: true,
      readOnly: false,
      invites: true,
    });
    // A member who only reads: no top-up, no history, no switches, and the line that says who adds credits.
    expect(walletShows(view({ canTopUp: false, editable: false }), false)).toEqual({
      topUp: false,
      switches: false,
      history: false,
      readOnly: true,
      invites: true,
    });
    // The wallet away: nothing to buy and no history to read.
    const away = view({ available: false, balance: null });
    expect(walletShows(away, true).topUp).toBe(false);
    expect(walletShows(away, true).history).toBe(false);
    expect(walletShows(away, false).readOnly).toBe(false);
  });

  test("the iPhone app shows the balance alone: no way to add credits and no words about adding them", () => {
    // The owner's rule (2026-12-05): on the website, mobile Safari included, credits are added; never in the iPhone app.
    expect(addsCredits("ios")).toBe(false);
    expect(addsCredits("android")).toBe(true);
    expect(addsCredits("web")).toBe(true);
    // Who manages billing, with packs to buy: still nothing to add there. The switches and the history are no purchase.
    expect(walletShows(view(), true, false)).toEqual({
      topUp: false,
      switches: true,
      history: true,
      readOnly: false,
      invites: false,
    });
    // A member who only reads isn't told who adds credits, and an empty wallet doesn't invite anyone to add them.
    expect(walletShows(view({ canTopUp: false, editable: false }), false, false).readOnly).toBe(false);
    expect(walletShows(view({ balance: 0 }), true, false).invites).toBe(false);
    // No "buy credits" button anywhere: it has nowhere to lead.
    expect(creditsHref("wallet", false)).toBeNull();
    expect(creditsHref("media", false)).toBeNull();
    // The screens ask the one rule, and the checkout itself refuses whatever called it.
    const hooks = src("features/wallet/hooks.ts");
    expect(hooks).toContain("creditsHref(creditsPlace(useAuthConfig().data), addsCreditsHere())");
    expect(hooks.indexOf("if (!addsCreditsHere()) return;")).toBeGreaterThan(-1);
    expect(hooks.indexOf("if (!addsCreditsHere()) return;")).toBeLessThan(hooks.indexOf("await checkout("));
    expect(src("features/wallet/WalletScreen.tsx")).toContain("walletShows(view, billing, addable)");
    expect(src("features/media-gen/MediaScreen.tsx")).toContain("data.canTopUp && addsCreditsHere()");
    // The store builds, the iPhone app and the Google Play build alike (`storeOf`).
    expect(src("lib/store.ts")).toContain("addsCredits(STORE)");
    expect(src("lib/store.ts")).toContain('storeOf(Platform.OS, process.env.EXPO_PUBLIC_STORE === "play")');
    // A button that leads nowhere isn't drawn.
    for (const file of [
      "features/usage/HouseAiCard.tsx",
      "features/usage/FixedIpCard.tsx",
      "features/ai/NoAiCard.tsx",
    ]) {
      expect(src(file)).toMatch(/openCredits \?/);
    }
  });

  test("nothing else in the app opens the checkout: one hook, behind the rule", () => {
    const { readdirSync, statSync } = require("node:fs") as typeof import("node:fs");
    const root = join(import.meta.dir, "../../src");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const at = join(dir, name);
        if (statSync(at).isDirectory()) walk(at);
        else if (/\.tsx?$/.test(name)) files.push(at);
      }
    };
    walk(root);
    const users = files.filter((f) => /useMediaTopup\(|checkoutUrl/.test(readFileSync(f, "utf8")));
    expect(users.map((f) => f.slice(root.length + 1))).toEqual(["features/wallet/hooks.ts"]);
  });

  test("the balance's line: its worth in reais and the pace, only from a week of the month with spend", () => {
    const mid = new Date("2026-12-15T12:00:00Z");
    const line = balanceSub(pt, view(), "pt-BR", mid);
    expect(line).toContain("243,80");
    expect(line).toContain("no ritmo atual");
    // In the month's first days the pace says nothing.
    expect(balanceSub(pt, view(), "pt-BR", new Date("2026-12-03T00:00:00Z"))).not.toContain("ritmo");
    // No packs and nothing spent: no line at all.
    expect(balanceSub(pt, view({ packs: [], month: { ...view().month, credits: 0 } }), "pt-BR", mid)).toBeNull();
  });

  test("the facts: the month's credits, the last top-up, the price rule", () => {
    const none = walletFacts(pt, view(), null, "pt-BR");
    expect(none.map((f) => f.label)).toEqual(["Este mês", "Preço"]);
    expect(none[1]?.value).toBe("custo + 15%");
    const topped = walletFacts(
      pt,
      view(),
      { amountBrl: 250, approvedAt: "2026-12-02T10:00:00Z", createdAt: "2026-12-02T09:59:00Z" },
      "pt-BR",
    );
    expect(topped.map((f) => f.label)).toEqual(["Este mês", "Última recarga", "Preço"]);
    expect(topped[1]?.value).toContain("R$");
  });
});

describe("a service's row says who pays it", () => {
  const rowOf = (v: WalletView, id: string) => {
    const r = walletRows(v).find((x) => x.id === id);
    if (!r) throw new Error(id);
    return r;
  };

  test("paid by the wallet: what it is and its price, the month's count, its switch on", () => {
    const w = serviceRowWords(pt, rowOf(view(), "house-voice"), "pt-BR", { editable: true });
    expect(w.name).toBe("Voz da casa e ligações");
    expect(w.line).toBe("chamadas no app e por telefone · 20 créditos por minuto");
    expect(w.count).toBe("3 chamadas");
    expect(w.toggle).toEqual({ on: true, still: false, label: "Pagar Voz da casa e ligações com a carteira" });
  });

  test("a key of one's own: says so, and its switch is off and still", () => {
    const w = serviceRowWords(pt, rowOf(view(), "speech"), "pt-BR", { editable: true });
    expect(w.line).toBe("usando a sua chave própria");
    expect(w.count).toBe("chave própria");
    expect(w.toggle).toMatchObject({ on: false, still: true });
  });

  test("what the server includes, and a service switched off", () => {
    const v = view({
      services: [service({ id: "jev", paidBy: "platform" }), service({ id: "places", on: false, paidBy: "none" })],
    });
    expect(serviceRowWords(pt, rowOf(v, "jev"), "pt-BR", { editable: true }).count).toBe("incluído");
    const off = serviceRowWords(pt, rowOf(v, "places"), "pt-BR", { editable: true });
    expect(off.count).toBe("desligado");
    expect(off.toggle?.on).toBe(false);
  });

  test("no switch for who may not configure; a choice on its way holds the switch", () => {
    expect(serviceRowWords(pt, rowOf(view(), "jev"), "pt-BR", { editable: false }).toggle).toBeNull();
    const held = serviceRowWords(pt, rowOf(view(), "jev"), "pt-BR", {
      editable: true,
      pending: { service: "jev", on: false },
    });
    expect(held.toggle?.on).toBe(false);
  });

  test("spend under an id no service lists joins its home or one Outros row, with no switch", () => {
    const v = view({
      month: {
        ...view().month,
        other: [
          { service: "phone", credits: 50, calls: 2 },
          { service: "mystery", credits: 7, calls: 1 },
        ],
      },
    });
    expect(rowOf(v, "house-voice").credits).toBe(150);
    const other = serviceRowWords(en, rowOf(v, "other"), "en", { editable: true });
    expect(other.toggle).toBeNull();
    expect(other.name).not.toContain("wallet.services");
  });
});

describe("adding credits", () => {
  test("the packs show their price, their bonus and Mais escolhido", () => {
    const options = packOptions(pt, PACKS, "pt-BR");
    expect(options.map((o) => o.bonus)).toEqual([0, 5, 10]);
    expect(options[0]?.sub?.replace(/\s/g, " ")).toBe("R$ 30,00");
    expect(options[1]?.sub).toContain("+5% bônus");
    expect(options[2]?.sub).toContain("Mais escolhido");
    expect(options[2]?.highlight).toBe(true);
    expect(options[0]?.label).toBe("3.000 créditos");
  });

  test("one flow, shared with Mídia: the checkout in the in-app browser, never a native purchase", () => {
    const hooks = src("features/wallet/hooks.ts");
    expect(hooks).toContain("openLinkAsync(checkoutUrl)");
    expect(hooks).not.toMatch(/expo-iap|react-native-iap|StoreKit|in-app-purchase/i);
    expect(src("features/media-gen/MediaScreen.tsx")).toContain('from "../wallet/hooks"');
    expect(src("features/media-gen/hooks.ts")).not.toContain("useTopUp");
    // The wallet's screen opens the same flow and comes back to the wallet's page in the browser.
    const screen = src("features/wallet/WalletScreen.tsx");
    expect(screen).toContain("useTopUp(orgId");
    expect(screen).toContain("/wallet`");
  });
});

describe("the history", () => {
  const history: WalletHistory = {
    balance: 24380,
    ledger: [
      {
        id: 2,
        kind: "usage",
        service: "phone",
        credits: -40,
        balanceAfter: 24380,
        generationId: null,
        note: null,
        createdAt: "2026-12-04T10:00:00Z",
      },
      {
        id: 1,
        kind: "topup",
        service: null,
        credits: 27500,
        balanceAfter: 24420,
        generationId: null,
        note: null,
        createdAt: "2026-12-02T10:00:00Z",
      },
    ],
    topups: [
      {
        id: "t1",
        pack: "p100",
        amountBrl: 100,
        credits: 10500,
        status: "pending",
        createdAt: "2026-12-05T10:00:00Z",
        approvedAt: null,
      },
      {
        id: "t0",
        pack: "p250",
        amountBrl: 250,
        credits: 27500,
        status: "approved",
        createdAt: "2026-12-02T10:00:00Z",
        approvedAt: "2026-12-02T10:00:00Z",
      },
    ],
  };

  test("a waiting top-up first, then the ledger by its service's name, signed, with the balance after", () => {
    const lines = historyLines(pt, history, "pt-BR");
    expect(lines.map((l) => l.key)).toEqual(["topup-t1", "ledger-2", "ledger-1"]);
    expect(lines[0]).toMatchObject({ waiting: true, after: null, credits: "+10.500" });
    expect(lines[0]?.what).toContain("esperando o pagamento");
    expect(lines[1]).toMatchObject({ what: "Voz da casa e ligações", credits: "−40", after: "saldo 24.380" });
    expect(lines[2]?.what).toBe("Recarga");
  });
});

describe("Doug Wallet's way in", () => {
  test("Uso's card: the balance and the month's credits, or that the wallet didn't answer", () => {
    expect(entryWords(pt, view(), "pt-BR")).toEqual({ value: "24.380 créditos", sub: "Este mês 3.485" });
    expect(entryWords(pt, view({ available: false, balance: null }), "pt-BR")).toEqual({
      value: null,
      sub: "A carteira não respondeu agora. Tente de novo em instantes.",
    });
    expect(entryWords(pt, undefined, "pt-BR")).toEqual({ value: null, sub: null });
    // Running low or out (addendum 2026-12-06): said under the balance, "Recarregar" only where this phone adds credits.
    expect(entryWords(pt, view({ balance: 32 }), "pt-BR")).toEqual({
      value: "32 créditos",
      sub: "Os créditos estão acabando",
      alert: "low",
    });
    expect(entryWords(pt, view({ balance: 0 }), "pt-BR").sub).toBe("Os créditos acabaram");
    expect(entryTopUp(view({ balance: 32 }), addsCredits("android"))).toBe(true);
    expect(entryTopUp(view({ balance: 32 }), addsCredits("ios"))).toBe(false);
    expect(entryTopUp(view({ balance: 32, canTopUp: false }), true)).toBe(false);
    expect(entryTopUp(view(), true)).toBe(false);
    // A welcome credit by its word, a kind the apps don't know yet as a plain entry.
    const history: WalletHistory = {
      balance: 100,
      topups: [],
      ledger: [
        {
          id: 2,
          kind: "mystery" as never,
          service: null,
          credits: 1,
          balanceAfter: 101,
          generationId: null,
          note: null,
          createdAt: "2026-12-06T10:00:00Z",
        },
        {
          id: 1,
          kind: "welcome",
          service: null,
          credits: 100,
          balanceAfter: 100,
          generationId: null,
          note: null,
          createdAt: "2026-12-06T09:00:00Z",
        },
      ],
    };
    const said = historyLines(pt, history, "pt-BR").map((l) => l.what);
    expect(said).toContain("Crédito de boas-vindas");
    expect(said).toContain("Movimento");
    // On top of Uso, for every member.
    const usage = src("features/usage/UsageScreen.tsx");
    expect(usage.indexOf("<WalletEntry />")).toBeGreaterThan(-1);
    expect(usage.indexOf("<WalletEntry />")).toBeLessThan(usage.indexOf("<HouseAiCard />"));
    expect(usage.indexOf("<WalletEntry />")).toBeLessThan(usage.indexOf('icon="laptop"'));
  });

  test("every buy credits leads to the wallet where the server has one, to Mídia on a server from before it", () => {
    expect(creditsHref("wallet")).toBe(WALLET_HREF);
    expect(creditsHref("media")).toBe("/media");
    for (const file of [
      "features/usage/HouseAiCard.tsx",
      "features/usage/FixedIpCard.tsx",
      "features/ai/NoAiCard.tsx",
    ]) {
      const text = src(file);
      expect(text).toContain("useOpenCredits()");
      expect(text).not.toContain('router.push("/media")');
    }
    // The screen exists as a pushed route.
    expect(readFileSync(join(import.meta.dir, "../../app/(app)/wallet.tsx"), "utf8")).toContain("WalletScreen");
    expect(readFileSync(join(import.meta.dir, "../../app/(app)/_layout.tsx"), "utf8")).toContain('name="wallet"');
  });

  test("with no wallet none of it exists", () => {
    expect(creditsHref(creditsPlace({ wallet: null, zimMedia: false }))).toBeNull();
    // Mídia opened anyway (a link) says it isn't set up here, with nothing to try again.
    expect(src("features/media-gen/MediaScreen.tsx")).toContain("isGone(overview.error)");
    expect(src("features/wallet/WalletEntry.tsx")).toContain("if (!on) return null");
    expect(src("features/wallet/hooks.ts")).toContain("return on ? walletServiceOf(view, id) : null");
  });
});

describe("the voice's settings", () => {
  test("GPT-Live paid by the wallet says so with its price and the way there; a key of one's own says it is used", () => {
    expect(voiceWallet(service({ id: "gpt-live", paidBy: "wallet" }), false)).toBe("pays");
    expect(voiceWallet(service({ id: "gpt-live", paidBy: "own" }), false)).toBe("own");
    expect(voiceWallet(service({ id: "gpt-live", paidBy: "platform" }), false)).toBeNull();
    // The house voice is the engine, or no wallet here: the screen as before.
    expect(voiceWallet(service({ id: "gpt-live", paidBy: "wallet" }), true)).toBeNull();
    expect(voiceWallet(null, false)).toBeNull();
    const screen = src("features/settings/VoiceSettingsScreen.tsx");
    expect(screen).toContain('useWalletService("gpt-live")');
    expect(screen).toContain('t("wallet.card.paysPrice", { price: walletPrice })');
    expect(screen).toContain('t("wallet.card.ownKey")');
    expect(screen).toContain('t("wallet.card.ownKeyUsed")');
    expect(screen).toContain("router.push(WALLET_HREF");
  });
});
