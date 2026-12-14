import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { cleanup } from "@testing-library/react";
import { ADA_ID, createFakeApi, ORG_ID, seedDm, seedState, withChatPrefs } from "./fake-api";
import { renderApp, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

/*
 * A server from before it read them out still sends an agent's stray answer line
 * (docs/adr/doug-0054-rich-answers.md): the conversation never shows it, in simple mode or with every option.
 */
describe("an agent's stray answer line", () => {
  for (const [mode, prefs] of [
    ["simple mode", {}],
    ["every option", { advanced: true }],
  ] as const) {
    test(`never shows in the conversation (${mode})`, async () => {
      const state = withChatPrefs(seedState(), prefs);
      const channel = seedDm(
        state,
        { type: "agent", id: ADA_ID },
        {
          body: "Objetivo: atrair compradores.\n\n::block[01a2429e-2db1-7442-9689-0e0fce13ae73]\n\nResponda: aprovo 1",
        },
      );
      await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(state) });
      await settle(10);
      const row = document.querySelector<HTMLElement>(`[data-message-id="m-${channel}"]`) ?? document.body;
      expect(row.textContent).toContain("Responda: aprovo 1");
      expect(document.querySelector("main")?.textContent).not.toContain("::block");
    });
  }
});
