import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { ptBR } from "@talos/i18n";
import { cleanup } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { walletView, withWallet } from "./fakes/wallet";
import { renderApp, settle } from "./render";

/**
 * Voice messages with an empty wallet (a self-hosted test of 5 December 2026) said "not available here yet" beside "Doug
 * Wallet pays this". They say credits are missing and offer to add them, to who may; what CI's geometry check lays out.
 */
afterEach(() => cleanup());

async function voiceSettings(needsCredits: boolean, canTopUp = true) {
  const state = seedState({
    authConfig: { wallet: "relay" },
    media: { voiceAvailable: false, voiceNeedsCredits: needsCredits },
    speechKey: { provider: null, hint: null, state: "off", envProviders: [] },
  });
  const api = createFakeApi(state);
  withWallet(api, walletView({ mode: "relay", balance: 0, canTopUp }, { speech: { served: true, paidBy: "wallet" } }));
  await renderApp(`/org/${ORG_ID}/settings/voice`, { api });
  await settle(12);
  const card = document.querySelector(`[aria-label="${ptBR.voice.settings.title}"]`);
  return {
    words: card?.textContent ?? "",
    add: [...(card?.querySelectorAll("a") ?? [])].filter((a) => a.textContent === ptBR.wallet.add),
    links: [...(card?.querySelectorAll("a") ?? [])].map((a) => a.getAttribute("href")),
  };
}

describe("voice messages with no credits left", () => {
  test("says credits are missing and offers to add them, once", async () => {
    const { words, add, links } = await voiceSettings(true);
    expect(words).toContain(ptBR.voice.settings.noCredits);
    expect(words).not.toContain(ptBR.voice.settings.noEngine);
    expect(add.map((a) => a.getAttribute("href"))).toEqual([`/org/${ORG_ID}/wallet`]);
    expect(links).toHaveLength(1);
  });

  test("who may not add credits reads the reason and is offered no purchase", async () => {
    const { words, add } = await voiceSettings(true, false);
    expect(words).toContain(ptBR.voice.settings.noCredits);
    expect(add).toEqual([]);
  });

  test("a server with no engine at all still says that", async () => {
    const { words, add } = await voiceSettings(false);
    expect(words).toContain(ptBR.voice.settings.noEngine);
    expect(add).toEqual([]);
  });
});
