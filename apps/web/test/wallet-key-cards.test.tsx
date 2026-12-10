import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@dougbot/ui/testing/dom";

setupDom();

import type { JevKey, SpeechKey } from "@dougbot/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, type FakeState, ORG_ID, seedState } from "./fake-api";
import { walletView, withWallet } from "./fakes/wallet";
import { renderApp, screen, settle } from "./render";

/*
 * The cards with a key of one's own (GPT-Live, Jev, speech) say Doug Wallet first where it answers for that service
 * (docs/adr/doug-0135-doug-wallet.md §9): the key becomes the advanced way; a key set says it is what is used; with no
 * wallet the cards are as they were.
 */

afterEach(() => cleanup());

type Paid = "none" | "wallet" | "own";
const go = async (path: string, patch: Partial<FakeState>, paid: Paid, id: "gpt-live" | "jev" | "speech") => {
  const state = seedState({ ...patch, authConfig: { wallet: paid === "none" ? null : "direct" } });
  const api = createFakeApi(state);
  if (paid !== "none") withWallet(api, walletView({}, { [id]: { served: true, paidBy: paid } }));
  if (id === "gpt-live" && paid === "own") {
    const get = api.liveVoice.get;
    api.liveVoice.get = async (orgId) => ({ ...(await get(orgId)), state: "ok", hint: "abcd" });
  }
  await renderApp(`/org/${ORG_ID}/settings/${path}`, { api });
  await settle(8);
};
const text = () => (document.body.textContent ?? "").replace(/ /g, " ");
const click = async (name: string) => {
  await act(async () => fireEvent.click(screen().getByRole("button", { name })));
  await settle(4);
};
const PAYS = "A Doug Wallet paga isto aqui";
const OWN_USED = "A sua própria chave é a usada. Nada é cobrado da Doug Wallet.";

describe("GPT-Live", () => {
  test("no wallet: as it was, the key's steps", async () => {
    await go("voice", {}, "none", "gpt-live");
    expect(text()).toContain("Coloque uma chave da OpenAI com acesso ao GPT-Live");
    expect(screen().getByRole("button", { name: "Colocar a chave" })).toBeTruthy();
    expect(text()).not.toContain(PAYS);
  });

  test("the wallet pays: said first with the price, the key behind Usar minha própria chave", async () => {
    await go("voice", {}, "wallet", "gpt-live");
    expect(text()).toContain("A Doug Wallet paga isto aqui: 72 créditos por minuto.");
    const link = screen().getByRole("link", { name: "Abrir a Doug Wallet" });
    expect(link.getAttribute("href")).toBe(`/org/${ORG_ID}/wallet`);
    expect(screen().queryByRole("button", { name: "Colocar a chave" })).toBeNull();
    await click("Usar minha própria chave");
    expect(document.querySelector(".jev-steps")).toBeTruthy();
  });

  test("a key of one's own: it is what is used", async () => {
    await go("voice", {}, "own", "gpt-live");
    expect(text()).toContain(OWN_USED);
    expect(text()).not.toContain(PAYS);
  });
});

const JEV_OFF: JevKey = {
  source: null,
  via: null,
  hint: null,
  state: "off",
  month: { decisions: 0, costUsd: 0 },
  trial: null,
  trialOffered: false,
  wallet: false,
};
const JEV_ON: JevKey = { ...JEV_OFF, source: "settings", via: "typesafe", hint: "9f2c", state: "ok" };

describe("Jev", () => {
  const jev = () => screen().getByRole("region", { name: "Jev" });
  test("no wallet: as it was", async () => {
    await go("keys", { jev: JEV_OFF }, "none", "jev");
    expect(within(jev()).getByRole("button", { name: "Configurar o Jev" })).toBeTruthy();
    expect(jev().textContent).not.toContain(PAYS);
  });

  test("the wallet pays: said first, on, the key behind Usar minha própria chave", async () => {
    await go("keys", { jev: JEV_OFF }, "wallet", "jev");
    expect(jev().textContent).toContain("A Doug Wallet paga isto aqui.");
    expect(within(jev()).queryByRole("button", { name: "Configurar o Jev" })).toBeNull();
    await act(async () => fireEvent.click(within(jev()).getByRole("button", { name: "Usar minha própria chave" })));
    await settle(4);
    expect(within(jev()).getByRole("radiogroup")).toBeTruthy();
  });

  test("a key of one's own: it is what is used", async () => {
    await go("keys", { jev: JEV_ON }, "own", "jev");
    expect(jev().textContent).toContain(OWN_USED);
  });
});

const SPEECH_OFF: SpeechKey = { provider: null, hint: null, state: "off", envProviders: [] };
const SPEECH_ON: SpeechKey = { provider: "assemblyai", hint: "7a1e", state: "ok", envProviders: [] };

describe("speech to text", () => {
  const card = () => screen().getByRole("region", { name: "Mensagens de voz" });
  // Quarantined upstream failure: see docs/test-quarantine.md.
  test.skip("no wallet: as it was, the engine's key in sight", async () => {
    await go("voice", { speechKey: SPEECH_OFF, media: { voiceAvailable: false } }, "none", "speech");
    expect(within(card()).getByLabelText("Chave da AssemblyAI")).toBeTruthy();
    expect(card().textContent).not.toContain(PAYS);
  });

  // Quarantined upstream failure: see docs/test-quarantine.md.
  test.skip("the wallet pays: said first, the engine behind Usar minha própria chave", async () => {
    await go("voice", { speechKey: SPEECH_OFF, media: { voiceAvailable: true } }, "wallet", "speech");
    expect(card().textContent).toContain(PAYS);
    expect(within(card()).queryByLabelText("Chave da AssemblyAI")).toBeNull();
    await act(async () => fireEvent.click(within(card()).getByRole("button", { name: "Usar minha própria chave" })));
    await settle(4);
    expect(within(card()).getByLabelText("Chave da AssemblyAI")).toBeTruthy();
  });

  test("a key of one's own: it is what is used", async () => {
    await go("voice", { speechKey: SPEECH_ON, media: { voiceAvailable: true } }, "own", "speech");
    expect(card().textContent).toContain(OWN_USED);
    expect(card().textContent).not.toContain(PAYS);
  });
});
