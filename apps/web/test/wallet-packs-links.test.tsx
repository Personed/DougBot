import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { FixedIp, MediaApi } from "@talos/client";
import { ApiError } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createI18n } from "@/i18n";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { walletView, withWallet } from "./fakes/wallet";
import { renderApp, screen, settle } from "./render";

/*
 * One way to add credits and every "buy credits" leading to Doug Wallet (docs/adr/doug-0135-doug-wallet.md §9): the
 * Mídia page's dialog is the same pack picker; the cards' links open the wallet where the server has one.
 */

let realOpen: typeof window.open;
beforeEach(() => {
  realOpen = window.open;
  window.open = (() => ({ location: { href: "" }, close: () => undefined })) as unknown as typeof window.open;
});
afterEach(() => {
  cleanup();
  window.open = realOpen;
});

const plain = (s: string | null | undefined) => (s ?? "").replace(/ /g, " ");

describe("the Mídia page's top-up", () => {
  test("the same packs with their bonus; a pack goes to the checkout and back to the Mídia page", async () => {
    const api = createFakeApi(seedState({ authConfig: { wallet: "direct", zimMedia: true } }));
    const fake = withWallet(api);
    const view = walletView();
    api.media = {
      ...(api.media as MediaApi),
      overview: async () => ({
        balance: 24_380,
        models: [
          {
            id: "img",
            kind: "image",
            label: "Imagem",
            description: "Rápida, para rascunhos.",
            qualities: ["standard"],
            defaultQuality: "standard",
            aspects: ["1:1"],
            prices: { standard: 15 },
          },
        ],
        packs: view.packs,
        canTopUp: true,
      }),
      generations: async () => [],
    };
    await renderApp(`/org/${ORG_ID}/media`, { api });
    await settle(8);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Recarregar" })));
    await settle(4);
    const dialog = screen().getByRole("dialog");
    const packs = [...dialog.querySelectorAll<HTMLElement>(".wallet-pack")];
    expect(packs.map((p) => p.querySelector(".wallet-pack__bonus")?.textContent ?? "")).toEqual([
      "",
      "+5% bônus",
      "+10% bônus",
      "+15% bônus",
    ]);
    expect(document.activeElement).toBe(packs[2] as HTMLElement);
    expect(plain(dialog.textContent)).toContain("Crédito na hora em que o pagamento é confirmado.");
    await act(async () => fireEvent.click(packs[1] as HTMLElement));
    await settle(4);
    // No `returnTo`: the checkout comes back to the Mídia page, where the person was.
    expect(fake.bought).toEqual([{ pack: "p100" }]);
    expect(screen().queryByRole("dialog")).toBeNull();
  });
});

describe("every buy credits leads to the wallet", () => {
  const fixedIp: FixedIp = {
    available: true,
    on: true,
    status: "no_credit",
    monthlyCredits: 500,
    renewsAt: null,
    country: null,
    editable: true,
  };
  const usage = async (authConfig: { wallet?: "direct" | null; zimMedia?: boolean }) => {
    const api = createFakeApi(seedState({ authConfig }));
    withWallet(api);
    api.fixedIp = { get: async () => fixedIp, set: async () => fixedIp };
    await renderApp(`/org/${ORG_ID}/settings/usage`, { api });
    await settle(8);
  };

  test("with a wallet: the fixed IP's link opens it, and IA e plano starts with its card", async () => {
    await usage({ wallet: "direct", zimMedia: true });
    expect(screen().getByRole("link", { name: "Comprar créditos" }).getAttribute("href")).toBe(`/org/${ORG_ID}/wallet`);
    const entry = screen().getByRole("region", { name: /^Doug Wallet/ });
    expect(plain(entry.textContent)).toContain("24.380 créditos");
    expect(within(entry).getByRole("button", { name: "Abrir a Doug Wallet" })).toBeTruthy();
  });

  test("with none: nothing offers to buy credits and there is no wallet card", async () => {
    await usage({ wallet: null, zimMedia: false });
    expect(screen().getByText("IP fixo brasileiro")).toBeTruthy();
    expect(screen().queryByRole("link", { name: "Comprar créditos" })).toBeNull();
    expect(screen().queryByRole("region", { name: /^Doug Wallet/ })).toBeNull();
  });

  test("a server from before the wallet: the link stays the Mídia page's", async () => {
    await usage({ zimMedia: true });
    expect(screen().getByRole("link", { name: "Comprar créditos" }).getAttribute("href")).toBe(`/org/${ORG_ID}/media`);
  });
});

test("the wallet's refusals read as words, each with what to do", () => {
  const i18n = createI18n("pt-BR");
  const say = (code: string) => errorText(i18n.t, new ApiError(402, code, "x"), "pt-BR");
  expect(say("wallet.off")).toBe(
    "A Doug Wallet não está disponível aqui. As chaves próprias, onde houver, continuam valendo.",
  );
  expect(say("media.no_credits")).toBe("Faltam créditos para isso. Adicione créditos na Doug Wallet e tente de novo.");
  expect(say("media.refused")).toBe("O serviço recusou o pedido. Confira o que foi pedido e tente de novo.");
  expect(say("media.unavailable")).toBe("O serviço de créditos não respondeu agora. Tente de novo em instantes.");
  expect(say("wallet.unavailable")).toBe("A Doug Wallet não respondeu agora. Tente de novo em instantes.");
});
