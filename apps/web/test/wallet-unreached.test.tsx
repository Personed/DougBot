import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { ptBR } from "@talos/i18n";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/**
 * `/wallet` on a server that never reached TALOS's wallet relay answered "page not found" (a self-hosted test of 5
 * December 2026). It says what is true, asks again, and nothing else offers credits meanwhile.
 */
afterEach(() => cleanup());

const text = () => document.querySelector(".wallet-page")?.textContent ?? "";

describe("the wallet's page while the server hasn't reached the wallet", () => {
  test("says so, with a way to ask again, and goes once the server reaches it", async () => {
    const state = seedState({ authConfig: { wallet: null, walletUnreached: true } });
    const api = createFakeApi(state);
    await renderApp(`/org/${ORG_ID}/wallet`, { api });
    await settle(8);
    expect(text()).toContain(ptBR.wallet.unreached.title);
    expect(text()).toContain(ptBR.wallet.unreached.text);
    // The rail offers no credits there: the selling is decided as before.
    expect(document.querySelector(`a[href$="/wallet"]`)).toBeNull();
    state.authConfig = { wallet: "relay", walletUnreached: false };
    await act(async () => fireEvent.click(screen().getByRole("button", { name: ptBR.common.retry })));
    await settle(8);
    expect(text()).not.toContain(ptBR.wallet.unreached.title);
    expect(document.querySelector(".wallet-page")).not.toBeNull();
  });

  test("a server with no wallet at all still has no such page", async () => {
    await renderApp(`/org/${ORG_ID}/wallet`, { api: createFakeApi(seedState({ authConfig: { wallet: null } })) });
    await settle(8);
    expect(text()).not.toContain(ptBR.wallet.unreached.title);
    expect(document.querySelector(".wallet-page")).toBeNull();
  });
});
