import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ConversationSession } from "@talos/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

afterEach(() => cleanup());

const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60_000).toISOString();

// docs/adr/doug-0056-conversation-sessions.md, addendum 2026-11-22: Ada's run r-1 was still working when the pencil
// was pressed (61.5 minutes ago) and answered after it. Its replies are the session before's: here one quiet line says
// so, and "Ver" opens that session at the reply.
test("a run of the session before that answered after the pencil: one line here, its reply in that session", async () => {
  const state = seedState();
  const api = createFakeApi(state);
  const current: ConversationSession = {
    id: "s-2",
    startedAt: minutesAgo(61.5),
    endedAt: null,
    current: true,
    title: null,
    messages: 0,
    spans: [],
    heldRunIds: ["r-1"],
    continuesId: null,
    startedBy: { id: state.me?.user.id ?? "", name: "Walter" },
    summary: null,
  };
  const first: ConversationSession = {
    ...current,
    id: null,
    startedAt: minutesAgo(62),
    endedAt: minutesAgo(61.5),
    current: false,
    title: "o login está devolvendo 401",
    messages: 3,
    heldRunIds: [],
    startedBy: null,
  };
  const earlier = state.messages.filter((m) => m.channelId === ENG_ID);
  api.sessions = {
    list: async () => ({ sessions: [current, first] }),
    start: async () => ({ session: current }),
    messages: async (_org, _channel, id) => ({ messages: id === "first" ? earlier : [] }),
    reopen: async () => ({ session: current }),
  };
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  const lines = [...document.querySelectorAll(".vd-sessionline--late")];
  expect(lines).toHaveLength(1);
  expect(lines[0]?.textContent).toContain("Ada respondeu na sessão anterior");
  // The reply itself isn't this session's.
  expect(document.querySelector('[data-message-id="m-2"]')).toBeNull();
  const open = lines[0]?.querySelector("button");
  if (!open) throw new Error("no Ver");
  await act(async () => {
    fireEvent.click(open);
  });
  await settle(6);
  const focused = document.querySelector(".vd-sessionview__msg[data-focus]");
  expect(focused?.textContent).toContain("o refresh compara");
});
