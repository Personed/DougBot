import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent } from "@testing-library/react";
import { ADA_ID, createFakeApi, ORG_ID, seedDm, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

// A thread in a DM says who it is with: the DM's channel has an internal name ("dm-…"), never shown to a person.

afterEach(() => cleanup());

async function openThread(partner: { type: "person" | "agent"; id: string }) {
  const state = seedState();
  const channelId = seedDm(state, partner, { body: "Pode olhar isso?" });
  const api = createFakeApi(state);
  await renderApp(`/org/${ORG_ID}/threads/m-${channelId}`, { api });
  await settle(8);
  return { channelId, name: state.dms[0]?.with.name ?? "" };
}

const placeholders = () => [...document.querySelectorAll("textarea")].map((t) => t.placeholder);
const shownText = () =>
  [
    document.body.textContent ?? "",
    ...placeholders(),
    ...[...document.querySelectorAll("[aria-label], [title]")].flatMap((e) => [
      e.getAttribute("aria-label") ?? "",
      e.getAttribute("title") ?? "",
    ]),
  ].join("\n");

test("a thread in an agent's DM: the field says who it writes to, and the channel's name shows nowhere", async () => {
  const { channelId, name } = await openThread({ type: "agent", id: ADA_ID });
  expect(placeholders()).toContain(`Fale com a ${name}`);
  expect(shownText()).not.toContain(channelId);

  const more = screen().getByRole("button", { name: "Mais ações da thread" });
  more.focus();
  await act(async () => {
    fireEvent.keyDown(more, { key: "Enter" });
    fireEvent.keyUp(more, { key: "Enter" });
  });
  await settle(2);
  expect(screen().getByRole("menuitem", { name: "Ver na conversa" })).toBeTruthy();
  expect(shownText()).not.toContain(channelId);
});

test("a thread in a person's DM says the person's name", async () => {
  const { channelId, name } = await openThread({ type: "person", id: "u-joao" });
  expect(name).not.toBe("");
  expect(placeholders()).toContain(`Fale com ${name}`);
  expect(shownText()).not.toContain(channelId);
});

test("a task's conversation never names its channel in the field", async () => {
  const state = seedState();
  state.messages.push({
    id: "m-task-root",
    channelId: "task-7f3a9c0b1d2e4f5a6b7c",
    threadId: null,
    author: { type: "person", id: "u-walter" },
    body: "Tarefa",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: new Date().toISOString(),
    meta: { taskConversation: true },
  });
  state.channelMembers["task-7f3a9c0b1d2e4f5a6b7c"] = [{ type: "person", id: "u-walter" }];
  await renderApp(`/org/${ORG_ID}/threads/m-task-root`, { api: createFakeApi(state) });
  await settle(8);
  expect(placeholders().length).toBeGreaterThan(0);
  expect(placeholders().join("\n")).not.toContain("task-7f3a9c0b1d2e4f5a6b7c");
});
