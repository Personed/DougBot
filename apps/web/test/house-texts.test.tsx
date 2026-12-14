import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { HouseTexts } from "@talos/client";
import { ptBR } from "@talos/i18n";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/**
 * A server that made agents from the Doug team and doesn't have the house's texts now
 * (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md): their pages and their owner are told, instead of
 * reading "from the Doug team" as if nothing were missing.
 */

afterEach(() => cleanup());

const SENTENCE = ptBR.dougTeam.away.relayUnreachable;

const go = async (houseTexts: HouseTexts, query = "?tab=instructions", path = `/org/${ORG_ID}/agents/${ADA_ID}`) => {
  const state = seedState({ instance: { houseTexts } });
  const ada = state.agents.find((a) => a.id === ADA_ID);
  if (ada) Object.assign(ada, { houseInstructions: true, instructions: "" });
  await renderApp(`${path}${query}`, { api: createFakeApi(state) });
  await settle(8);
  return state;
};
const notice = () => screen().queryByRole("region", { name: ptBR.dougTeam.away.title });
const page = () => document.querySelector(".shell__pages") as HTMLElement;

/** Every place on screen that says why. */
const said = () => screen().queryAllByText(SENTENCE).length;
/** A page that says nothing of its own: the owner hears it on top. */
const elsewhere = (houseTexts: HouseTexts) => go(houseTexts, "", `/org/${ORG_ID}/c/${ENG_ID}`);

describe("the house's texts away", () => {
  test("the agent's instructions say why, once: the notice on top steps aside", async () => {
    await go({ state: "waiting", cause: "relay_unreachable" });
    expect(within(page()).getByText(SENTENCE)).toBeTruthy();
    expect(within(page()).queryByText(ptBR.agent.houseInstructions)).toBeNull();
    expect(notice()).toBeNull();
    expect(said()).toBe(1);
  });

  test("on a page that says nothing of it, the owner is told on top", async () => {
    await elsewhere({ state: "waiting", cause: "relay_unreachable" });
    expect(within(notice() as HTMLElement).getByText(SENTENCE)).toBeTruthy();
    expect(said()).toBe(1);
  });

  test("Tentar de novo asks the server to try now, from the page's line and from the notice", async () => {
    for (const open of [go, elsewhere]) {
      const state = await open({ state: "waiting", cause: "relay_unreachable" });
      const before = state.calls.filter((c) => c.method === "agents.dougTemplate").length;
      const where = notice() ?? page();
      await act(async () => fireEvent.click(within(where).getByRole("button", { name: ptBR.common.retry })));
      await settle(4);
      expect(state.calls.filter((c) => c.method === "agents.dougTemplate").length).toBe(before + 1);
      cleanup();
    }
  });

  test("refused, it says the server's log has the reason and offers no try", async () => {
    await elsewhere({ state: "refused", cause: "relay_refused" });
    expect(within(notice() as HTMLElement).getByText(ptBR.dougTeam.away.relayRefused)).toBeTruthy();
    expect(within(notice() as HTMLElement).queryByRole("button", { name: ptBR.common.retry })).toBeNull();
    cleanup();
    await go({ state: "refused", cause: "relay_refused" });
    expect(within(page()).getByText(ptBR.dougTeam.away.relayRefused)).toBeTruthy();
    expect(within(page()).queryByRole("button", { name: ptBR.common.retry })).toBeNull();
  });

  test("with the texts here, the page says whose its instructions are and nobody is told anything", async () => {
    await go({ state: "ready" });
    expect(within(page()).getByText(ptBR.agent.houseInstructions)).toBeTruthy();
    expect(within(page()).queryByText(SENTENCE)).toBeNull();
    expect(notice()).toBeNull();
  });
});
