import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { WalletView } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { history, service, topup, walletView, withWallet } from "./fakes/wallet";
import { renderApp, screen, settle } from "./render";

/*
 * Doug Wallet's page (docs/adr/doug-0135-doug-wallet.md §9), in the hierarchy the owner approved: the balance card, the
 * month by service, the packs and the history, each state and each `paidBy`.
 */

const opened: string[] = [];
let realOpen: typeof window.open;
beforeEach(() => {
  opened.length = 0;
  realOpen = window.open;
  window.open = ((url?: string) => {
    opened.push(String(url));
    return { location: { href: "" }, close: () => undefined } as unknown as Window;
  }) as typeof window.open;
  setSystemTime(new Date("2026-12-15T12:00:00.000Z"));
});
afterEach(() => {
  cleanup();
  window.open = realOpen;
  setSystemTime();
});

const withWalletServer = () => seedState({ authConfig: { wallet: "direct" } });
async function open(view = walletView(), state = withWalletServer(), path = `/org/${ORG_ID}/wallet`) {
  const api = createFakeApi(state);
  const fake = withWallet(api, view);
  const r = await renderApp(path, { api });
  await settle(8);
  return { ...r, fake };
}
/** Words as read: the currency's no-break space as a plain one. */
const plain = (s: string | null | undefined) => (s ?? "").replace(/\u00a0/g, " ");
const text = () => plain(document.body.textContent);
const rowOf = (name: string) => {
  const row = [...document.querySelectorAll<HTMLElement>(".wallet-row")].find(
    (r) => r.querySelector(".wallet-row__name")?.textContent === name,
  );
  if (!row) throw new Error(`no row ${name}`);
  return row;
};

describe("the balance card", () => {
  test("the balance as the largest number, its worth in reais, its pace, the facts and one action", async () => {
    await open();
    const hero = document.querySelector(".wallet-hero") as HTMLElement;
    expect(screen().getByRole("heading", { level: 1, name: "Doug Wallet" })).toBeTruthy();
    expect(text()).toContain("Acme");
    expect(hero.querySelector(".wallet-hero__number")?.textContent).toBe("24.380");
    expect(hero.querySelector(".wallet-hero__unit")?.textContent).toBe("créditos");
    // 1 credit is R$ 0,01 at the first pack's price; 3.485 in 14 days lasts about 98 days (3 months).
    expect(plain(hero.textContent)).toContain("≈ R$ 243,80 · dura cerca de 3 meses no ritmo atual");
    expect(plain(hero.textContent)).toContain("Este mês 3.485");
    expect(plain(hero.textContent)).toContain("Última recarga R$ 250,00 · 2 dez");
    expect(plain(hero.textContent)).toContain("Preço custo + 15%");
    expect(
      within(hero)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Adicionar créditos"]);
  });

  test("the pace only once a week of the month went by and something was spent", async () => {
    setSystemTime(new Date("2026-12-05T12:00:00.000Z"));
    await open();
    expect(text()).toContain("≈ R$ 243,80");
    expect(text()).not.toContain("ritmo atual");
    cleanup();
    setSystemTime(new Date("2026-12-20T12:00:00.000Z"));
    await open(walletView({ month: { since: "2026-12-01T00:00:00.000Z", credits: 0, other: [] } }));
    expect(text()).not.toContain("ritmo atual");
  });

  test("no credits yet: says in two lines what credits turn on, the packs right below", async () => {
    await open(walletView({ balance: 0, month: { since: "2026-12-01T00:00:00.000Z", credits: 0, other: [] } }));
    expect(document.querySelector(".wallet-hero__number")?.textContent).toBe("0");
    expect(text()).toContain("Adicione créditos para ligar o que vem com o TALOS.");
    expect(text()).toContain(
      "Imagens e vídeos, voz nas chamadas, transcrição, Jev, IA reserva e IP fixo brasileiro, sem colar nenhuma chave.",
    );
    expect(document.querySelectorAll(".wallet-pack").length).toBe(4);
  });

  /** What talos.app's relay served a self-hosted server in a test of 5 December 2026: no calls, no search. */
  const RELAYED = {
    "house-voice": { served: false },
    "gpt-live": { served: false },
    "house-ai": { served: false },
    speech: { served: true, paidBy: "wallet" },
    tts: { served: true, paidBy: "wallet" },
  } as const;
  const EMPTY: Partial<WalletView> = {
    balance: 0,
    mode: "relay",
    month: { since: "2026-12-01T00:00:00.000Z", credits: 0, other: [] },
  };

  test("with a relay serving no calls and no search, neither is promised nor listed", async () => {
    await open(walletView(EMPTY, RELAYED));
    expect(document.querySelector(".wallet-hero__sub")?.textContent).toBe(
      "Adicione créditos para ligar o que vem com o TALOS.Imagens e vídeos, transcrição, voz no WhatsApp, Jev e IP fixo brasileiro, sem colar nenhuma chave.",
    );
    expect(text()).not.toContain("chamadas no app");
    expect(text()).not.toContain("Voz nas chamadas");
    expect(text().toLowerCase()).not.toContain("busca na web");
    const rows = [...document.querySelectorAll(".wallet-row__name")].map((r) => r.textContent);
    expect(rows).toContain("Transcrição");
    expect(rows).not.toContain("Voz da casa e ligações");
    expect(rows).not.toContain("Busca na web");
  });

  test("the settings' way in names only what is served", async () => {
    const state = withWalletServer();
    await open(walletView(EMPTY, RELAYED), state, `/org/${ORG_ID}/settings/usage`);
    expect(text()).toContain(
      "Paga o que não é o cérebro dos agentes: imagens e vídeos, transcrição, voz no WhatsApp, Jev e IP fixo brasileiro.",
    );
    expect(text()).not.toContain("Paga a voz");
  });

  test("the wallet didn't answer: says so with a retry, no packs", async () => {
    const { fake } = await open(walletView({ available: false, balance: null, canTopUp: false }));
    expect(text()).toContain("A carteira não respondeu agora. Tente de novo em instantes.");
    expect(document.querySelector(".wallet-pack")).toBeNull();
    fake.view = walletView();
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Tentar de novo" })));
    await settle(6);
    expect(document.querySelector(".wallet-hero__number")?.textContent).toBe("24.380");
  });
});

describe("what the wallet paid this month", () => {
  test("one bar and the rows sum to the month's total, phone calls with the house voice", async () => {
    await open();
    expect(text()).toContain("O que a carteira pagou em dezembro");
    expect(text()).toContain("desde 1 dez");
    const credits = [...document.querySelectorAll(".wallet-row__credits")].map((c) =>
      Number((c.textContent ?? "").replace(/\./g, "")),
    );
    expect(credits.reduce((a, b) => a + b, 0)).toBe(3485);
    const segments = [...document.querySelectorAll<HTMLElement>(".ac-meter__seg")];
    expect(segments.length).toBe(5);
    const voice = rowOf("Voz da casa e ligações");
    expect(voice.querySelector(".wallet-row__credits")?.textContent).toBe("100");
    expect(voice.querySelector(".wallet-row__count")?.textContent).toBe("3 chamadas");
    expect(voice.querySelector(".wallet-row__line")?.textContent).toBe(
      "chamadas no app e por telefone · 20 créditos por minuto",
    );
    // The most spent first; a service nobody offers here is left out.
    const names = [...document.querySelectorAll(".wallet-row__name")].map((n) => n.textContent);
    expect(names.slice(0, 4)).toEqual(["IA reserva", "IP fixo brasileiro", "Jev", "Imagens e vídeos"]);
    expect(names).not.toContain("Lugares");
    expect(rowOf("IP fixo brasileiro").querySelector(".wallet-row__count")?.textContent).toBe("mensal");
    expect(rowOf("Jev").querySelector(".wallet-row__count")?.textContent).toBe("312 chamadas");
  });

  test("an id the services don't list and nobody hosts gets a row of its own", async () => {
    await open(
      walletView({
        month: { since: "2026-12-01T00:00:00.000Z", credits: 3405, other: [{ service: "fax", credits: 20, calls: 1 }] },
      }),
    );
    expect(rowOf("Outros").querySelector(".wallet-row__credits")?.textContent).toBe("20");
  });

  test("each paidBy: own key still and off, included says so, off says so", async () => {
    await open(
      walletView(
        {},
        { places: { served: true, paidBy: "platform" }, navigator: { served: true, on: false, paidBy: "none" } },
      ),
    );
    const own = rowOf("Transcrição");
    expect(own.querySelector(".wallet-row__count")?.textContent).toBe("chave própria");
    expect(own.querySelector(".wallet-row__line")?.textContent).toBe("usando a sua chave própria");
    const ownSwitch = within(own).getByRole("switch");
    expect(ownSwitch.getAttribute("aria-checked")).toBe("false");
    expect(ownSwitch.hasAttribute("disabled")).toBe(true);
    expect(rowOf("Lugares").querySelector(".wallet-row__count")?.textContent).toBe("incluído");
    expect(rowOf("Navegador").querySelector(".wallet-row__count")?.textContent).toBe("desligado");
  });

  test("a month with nothing spent: no bar, the rows at zero", async () => {
    await open(
      walletView(
        { month: { since: "2026-12-01T00:00:00.000Z", credits: 0, other: [] } },
        {
          "house-ai": { monthCredits: 0, monthCalls: 0 },
          "fixed-ip": { monthCredits: 0, monthCalls: 0 },
          jev: { monthCredits: 0, monthCalls: 0 },
          media: { monthCredits: 0, monthCalls: 0 },
        },
      ),
    );
    expect(document.querySelector(".ac-meter")).toBeNull();
    expect(text()).toContain("Nada gasto este mês ainda.");
    for (const c of document.querySelectorAll(".wallet-row__credits")) expect(c.textContent).toBe("0");
  });

  test("the switch calls the API for who may configure", async () => {
    const { fake } = await open();
    const toggle = within(rowOf("Jev")).getByRole("switch", { name: "Pagar Jev com a carteira" });
    await act(async () => fireEvent.click(toggle));
    await settle(6);
    expect(fake.switched).toEqual([{ service: "jev", on: false }]);
    expect(rowOf("Jev").querySelector(".wallet-row__count")?.textContent).toBe("desligado");
  });
});

describe("the packs and the top-up", () => {
  test("credits, price, bonus against the base price and the highlighted one", async () => {
    await open();
    const packs = [...document.querySelectorAll<HTMLElement>(".wallet-pack")];
    expect(packs.map((p) => plain(p.getAttribute("aria-label")))).toEqual([
      "3.000 créditos por R$ 30,00",
      "10.500 créditos por R$ 100,00, 5% de bônus",
      "27.500 créditos por R$ 250,00, 10% de bônus · Mais escolhido",
      "57.500 créditos por R$ 500,00, 15% de bônus",
    ]);
    expect(packs.map((p) => p.querySelector(".wallet-pack__bonus")?.textContent ?? "")).toEqual([
      "",
      "+5% bônus",
      "+10% bônus",
      "+15% bônus",
    ]);
    expect(packs[2]?.querySelector(".wallet-pack__tag")?.textContent).toBe("Mais escolhido");
    expect(text()).toContain("Pix ou cartão · Mercado Pago");
    expect(text()).toContain("Crédito na hora em que o pagamento é confirmado.");
  });

  test("Adicionar créditos brings the packs; a pack goes to the checkout, back to this page", async () => {
    const { fake } = await open();
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Adicionar créditos" })));
    expect(document.activeElement?.classList.contains("wallet-pack--top")).toBe(true);
    await act(async () => fireEvent.click(document.activeElement as HTMLElement));
    await settle(4);
    expect(opened).toEqual(["about:blank"]);
    expect(fake.bought).toEqual([{ pack: "p250", returnTo: `/org/${ORG_ID}/wallet` }]);
  });

  test("back from Mercado Pago: the state said once and the balance followed", async () => {
    const { router } = await open(walletView(), withWalletServer(), `/org/${ORG_ID}/wallet?topup=tp_0123456789abcdef`);
    await settle(8);
    expect(text()).toContain("Pagamento aprovado: +27.500 créditos.");
    expect(router.state.location.search).toEqual({});
    expect(document.querySelector(".wallet-hero__number")?.textContent).toBe("51.880");
  });

  test("a rejected payment says nothing was charged", async () => {
    const api = createFakeApi(withWalletServer());
    const fake = withWallet(api);
    fake.topupStatus = "rejected";
    await renderApp(`/org/${ORG_ID}/wallet?topup=tp_0123456789abcdef`, { api });
    await settle(8);
    expect(text()).toContain("O pagamento não foi aprovado. Nada foi cobrado.");
  });
});

describe("the history and who sees what", () => {
  test("newest first, readable, for who manages billing", async () => {
    await open();
    const rows = [...document.querySelectorAll<HTMLElement>(".wallet-ledger__row")];
    expect(rows.map((r) => r.querySelector(".wallet-ledger__what > span")?.textContent)).toEqual([
      "Jev",
      "Voz da casa e ligações",
      "Recarga",
    ]);
    expect(rows[0]?.querySelector(".wallet-ledger__credits")?.textContent).toBe("−345");
    expect(rows[2]?.querySelector(".wallet-ledger__credits")?.textContent).toBe("+27.500");
    expect(rows[0]?.querySelector(".wallet-ledger__after")?.textContent).toBe("saldo 24.380");
    expect(text()).toContain("Os cérebros dos agentes (Claude, ChatGPT, Gemini…) se conectam à parte.");
  });

  test("a member who can neither top up nor configure reads everything, no button, no switch, no history", async () => {
    const state = withWalletServer();
    const org = state.me?.organizations[0];
    if (org) Object.assign(org, { role: "member", permissions: ["read", "post"] });
    const { fake } = await open(walletView({ canTopUp: false, editable: false }), state);
    expect(document.querySelector(".wallet-hero__number")?.textContent).toBe("24.380");
    expect(document.querySelectorAll(".wallet-row").length).toBeGreaterThan(0);
    expect(document.querySelector("[role=switch]")).toBeNull();
    expect(document.querySelector(".wallet-pack")).toBeNull();
    expect(screen().queryByRole("button", { name: "Adicionar créditos" })).toBeNull();
    expect(text()).toContain("Quem cuida da cobrança aqui adiciona os créditos.");
    expect(document.querySelector(".wallet-history")).toBeNull();
    expect(fake.historyAsked).toBe(0);
  });

  test("no wallet on this server: the page doesn't exist", async () => {
    const api = createFakeApi(seedState({ authConfig: { wallet: null } }));
    withWallet(api);
    await renderApp(`/org/${ORG_ID}/wallet`, { api });
    await settle(6);
    expect(document.querySelector(".wallet-page")).toBeNull();
  });
});

test("the fixtures are what the mockup shows", () => {
  expect(service("jev").served).toBe(false);
  expect(history().topups[0]).toEqual(topup());
});
