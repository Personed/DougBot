import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { cleanup, within } from "@testing-library/react";
import { COMPACT_QUERY } from "@/components/NavDrawer";
import { ADA_ID, createFakeApi, ORG_ID, seedDm, seedState, withChatPrefs } from "./fake-api";
import { renderApp, settle } from "./render";

let restore: (() => void) | null = null;
function onPhone() {
  const real = window.matchMedia.bind(window);
  window.matchMedia = ((query: string) =>
    query === COMPACT_QUERY || query === "(max-width: 640px)"
      ? ({
          matches: true,
          media: query,
          onchange: null,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => false,
        } as unknown as MediaQueryList)
      : real(query)) as typeof window.matchMedia;
  restore = () => {
    window.matchMedia = real;
  };
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  restore?.();
  restore = null;
});

test("an agent's conversation in a phone's browser says who it is with and has a way back", async () => {
  onPhone();
  const state = withChatPrefs(seedState(), {});
  seedDm(state, { type: "agent", id: ADA_ID });
  await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(state) });
  await settle(8);
  const header = document.querySelector(".lab-head") as HTMLElement;
  expect(within(header).getByRole("heading", { name: "Ada" })).toBeTruthy();
  expect(within(header).getByRole("button", { name: "Voltar" })).toBeTruthy();
});
