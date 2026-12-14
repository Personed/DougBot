import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { FixedIp } from "@talos/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

// Configurações › Uso: the fixed Brazilian IP's card (docs/adr/doug-0075-ip-fixo.md).

afterEach(() => cleanup());

const off: FixedIp = {
  available: true,
  on: false,
  status: "off",
  monthlyCredits: 500,
  renewsAt: null,
  country: null,
  editable: true,
};

function apiWith(view: FixedIp, next: (on: boolean) => FixedIp) {
  // The fixed IP is rented from the wallet: a server that offers it has one.
  const api = createFakeApi(seedState({ authConfig: { wallet: "direct", zimMedia: true } }));
  const asked: boolean[] = [];
  let current = view;
  api.fixedIp = {
    get: async () => current,
    set: async (_org, on) => {
      asked.push(on);
      current = next(on);
      return current;
    },
  };
  return { api, asked };
}

test("the owner turns it on: the price in credits, then active", async () => {
  const { api, asked } = apiWith(off, (on) => ({ ...off, on, status: on ? "on" : "off", country: on ? "BR" : null }));
  await renderApp(`/org/${ORG_ID}/settings/usage`, { api });
  await settle(6);
  expect(screen().getByText("IP fixo brasileiro")).toBeTruthy();
  expect(document.body.textContent).toContain("R$ 5/mês, pago com créditos.");
  const toggle = screen().getByRole("switch", { name: "Usar IP fixo brasileiro" });
  await act(async () => fireEvent.click(toggle));
  await settle(6);
  expect(asked).toEqual([true]);
  expect(document.body.textContent).toContain("Ativo.");
});

test("without credits: says so, links to buy credits and offers to try again", async () => {
  const { api, asked } = apiWith({ ...off, on: true, status: "no_credit" }, (on) => ({
    ...off,
    on,
    status: "on",
    renewsAt: null,
  }));
  await renderApp(`/org/${ORG_ID}/settings/usage`, { api });
  await settle(6);
  expect(document.body.textContent).toContain("Sem créditos para este mês.");
  expect(screen().getByRole("link", { name: "Comprar créditos" })).toBeTruthy();
  await act(async () => fireEvent.click(screen().getByRole("button", { name: "Tentar de novo" })));
  await settle(6);
  expect(asked).toEqual([true]);
});

test("a server without it shows nothing", async () => {
  await renderApp(`/org/${ORG_ID}/settings/usage`, { api: createFakeApi(seedState()) });
  await settle(6);
  expect(document.body.textContent).not.toContain("IP fixo brasileiro");
});
