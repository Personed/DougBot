import { afterEach, expect, test } from "bun:test";
import type { ApiClient } from "@talos/client";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = async (el: Element, rounds = 5) => {
  await act(async () => fireEvent.click(el));
  await settle(rounds);
};

async function openCheckout(api: ApiClient) {
  await renderApp(`/org/${ORG_ID}/settings/billing`, { api });
  await settle(7);
  await click(screen().getByRole("button", { name: "Abrir plano e cobrança" }));
  await click(screen().getByRole("button", { name: /Mensal/ }));
}

function approvedPix(api: ApiClient) {
  api.orgs.pixOrder = async (orderId) => ({
    order: {
      orderId,
      orgId: ORG_ID,
      planType: "monthly",
      amountCents: 1050,
      currency: "BRL",
      status: "approved",
      qrCodeText: "000201pix-copy-paste",
      qrCodeBase64: "cGl4LWltYWdl",
      createdAt: new Date().toISOString(),
    },
    subscription: {
      planType: "monthly",
      status: "active",
      startsAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 30 * 24 * 3600_000).toISOString(),
    },
  });
}

test("first-party Pix billing opens the checkout, creates the chosen order and waits for activation", async () => {
  const state = seedState({ authConfig: { billingProvider: "mercadopago" } });
  const api = createFakeApi(state);
  await renderApp(`/org/${ORG_ID}/settings/billing`, { api });
  await settle(7);

  await click(screen().getByRole("button", { name: "Abrir plano e cobrança" }));
  expect(screen().getByRole("dialog", { name: "Escolha seu plano" })).toBeTruthy();
  expect(screen().getByRole("button", { name: /Anual/ }).textContent).toContain("R$");

  await click(screen().getByRole("button", { name: /Mensal/ }));
  expect(state.calls.find((c) => c.method === "orgs.pixCheckout")?.args).toEqual([ORG_ID, "monthly"]);
  expect(screen().getByRole("dialog", { name: "Pagar com Pix" })).toBeTruthy();
  expect(screen().getByAltText("QR code do pagamento Pix").getAttribute("src")).toBe(
    "data:image/png;base64,cGl4LWltYWdl",
  );
  expect(screen().getByText("000201pix-copy-paste")).toBeTruthy();
  const copied: string[] = [];
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async (text: string) => copied.push(text) },
  });
  await click(screen().getByRole("button", { name: "Copiar código Pix" }));
  expect(copied).toEqual(["000201pix-copy-paste"]);
  expect(screen().getByText("Aguardando confirmação do Pix…")).toBeTruthy();
});

test("the checkout confirms activation as soon as polling sees the approved subscription", async () => {
  const state = seedState({ authConfig: { billingProvider: "mercadopago" } });
  const api = createFakeApi(state);
  approvedPix(api);
  await openCheckout(api);
  expect(state.calls.find((c) => c.method === "orgs.pixCheckout")?.args).toEqual([ORG_ID, "monthly"]);
  await settle(5);
  expect(screen().getByRole("dialog", { name: "Plano ativo" })).toBeTruthy();
  expect(screen().getByText("Pagamento aprovado")).toBeTruthy();
});
