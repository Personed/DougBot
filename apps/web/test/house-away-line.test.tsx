import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { Message } from "@talos/client";
import { cleanup } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

afterEach(() => cleanup());

/**
 * A reply made while the server didn't have the house's texts (doug-0136, addendum 2026-12-05): the server's own line
 * under it, what CI's geometry check lays out at 1280 and 320. An agent that said nothing of it was believed to have
 * worked the house's way.
 */
const message = (id: string, over: Partial<Message>): Message =>
  ({
    id,
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "1. Gancho: close na crosta do pão saindo do forno, com o som da casca quebrando.",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date(Date.now() - 60_000).toISOString(),
    ...over,
  }) as Message;

test("the server's line says a reply was made without the house material; nothing on other messages", async () => {
  const state = seedState();
  state.messages = state.messages.filter((m) => m.channelId !== ENG_ID);
  state.messages.push(
    message("away", { meta: { houseAway: true } }),
    message("clean", { meta: {} }),
    message("person", { author: { type: "person", id: "u-walter" }, meta: { houseAway: true } }),
  );
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(8);
  const line = (id: string) => document.querySelector(`[data-message-id="${id}"] .house-away-line`);
  expect(line("away")?.textContent).toBe(
    "Resposta sem o material da casa, que este servidor não consegue abrir agora.",
  );
  expect(line("clean")).toBeNull();
  expect(line("person")).toBeNull();
});
