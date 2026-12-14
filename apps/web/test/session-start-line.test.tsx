import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ConversationSession } from "@talos/client";
import { cleanup } from "@testing-library/react";
import { createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

afterEach(() => cleanup());

/** The fake's clock: its seeded messages are dated from `NOW`. */
const minutesAgo = (n: number) => new Date(NOW.getTime() - n * 60_000).toISOString();

/** #eng with its seeded messages (62, 61 and 60 minutes ago) and a current session started at `startedAt`. */
async function open(startedAt: string, spans: ConversationSession["spans"] = []) {
  const state = seedState();
  const api = createFakeApi(state);
  const current: ConversationSession = {
    id: "s-2",
    startedAt,
    endedAt: null,
    current: true,
    title: null,
    messages: 3,
    spans,
    heldRunIds: [],
    continuesId: null,
    startedBy: { id: state.me?.user.id ?? "", name: "Walter" },
    summary: null,
  };
  api.sessions = {
    list: async () => ({ sessions: [current] }),
    start: async () => ({ session: current }),
    messages: async () => ({ messages: [] }),
    reopen: async () => ({ session: current }),
  };
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
}

const line = () => document.querySelector(".vd-sessionline");

// docs/adr/doug-0056-conversation-sessions.md: "Você começou uma nova sessão" separates a session from messages shown
// above it in the same view; as the first thing on the screen it separates nothing (earlier sessions are behind
// "Sessões anteriores"), so it isn't drawn there.
describe("the session's start line", () => {
  test("not drawn as the first thing in the timeline", async () => {
    await open(minutesAgo(120));
    expect(document.body.textContent).toContain("o refresh compara");
    expect(line()).toBeNull();
  });

  test("drawn between the messages above it and the session's first one", async () => {
    // A session that continued an earlier one's stretch: its messages from before it started show above the line.
    await open(minutesAgo(61.5), [{ from: minutesAgo(63), until: minutesAgo(61.5) }]);
    const drawn = line();
    expect(drawn?.textContent).toContain("Você começou uma nova sessão");
    const rows = [...document.querySelectorAll("[data-message-id], .vd-sessionline")];
    const at = rows.findIndex((r) => r.classList.contains("vd-sessionline"));
    expect(at).toBeGreaterThan(0);
    expect(rows[at - 1]?.textContent).toContain("login está devolvendo 401");
    expect(rows[at + 1]?.textContent).toContain("o refresh compara");
  });
});
