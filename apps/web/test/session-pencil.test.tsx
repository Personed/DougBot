import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ConversationSession, Message } from "@talos/client";
import { sessionFresh } from "@talos/client/lib/session-fresh";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { ATLAS_ID, createFakeApi, ORG_ID, seedDm, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/**
 * "Nova sessão" (docs/adr/doug-0056-conversation-sessions.md): in a person's conversation with an agent (a channel is
 * everyone's and has no sessions, 30 November 2026), the pencil waits while the session just started is
 * empty, and comes back the moment something is said in it, the person's message or an agent's, with no reload. The
 * sessions list here never updates its count after a start, as a list read once and kept for 30 s: the conversation's
 * own messages say it.
 */

afterEach(() => cleanup());

const session = (over: Partial<ConversationSession> = {}): ConversationSession => ({
  id: crypto.randomUUID(),
  startedAt: new Date().toISOString(),
  endedAt: null,
  current: true,
  title: null,
  messages: 0,
  spans: [],
  heldRunIds: [],
  continuesId: null,
  ...over,
});

async function open() {
  const state = seedState();
  const dmId = seedDm(state, { type: "agent", id: ATLAS_ID });
  const api = createFakeApi(state);
  let sessions: ConversationSession[] = [];
  let starts = 0;
  api.sessions = {
    list: async () => ({ sessions: structuredClone(sessions) }),
    start: async () => {
      starts++;
      // A beat later than the messages before it, as the server's clock.
      await new Promise((r) => setTimeout(r, 5));
      const made = session();
      sessions = [made, ...sessions.map((s) => ({ ...s, current: false }))];
      return { session: made };
    },
    messages: async () => ({ messages: [] }),
    reopen: async () => ({ session: null }),
  };
  const r = await renderApp(`/org/${ORG_ID}/dm/agent/${ATLAS_ID}`, { api });
  const socket = r.sockets.last();
  await act(async () => socket.open());
  await settle(8);
  return { state, socket, dmId, starts: () => starts };
}

const pencil = () => screen().getByRole("button", { name: "Nova sessão" }) as HTMLButtonElement;
const press = async () => {
  await act(async () => fireEvent.click(pencil()));
  await settle(6);
};
const send = async (text: string) => {
  const box = screen().getByRole("combobox", { name: "Mensagem para Atlas" });
  await act(async () => fireEvent.change(box, { target: { value: text } }));
  await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
  await settle(6);
};

describe("the new-session pencil", () => {
  test("press, send, the agent answers, press again: it works every time, with no reload (QA's pen3)", async () => {
    const { state, socket, dmId, starts } = await open();
    for (let round = 1; round <= 3; round++) {
      expect(pencil().disabled).toBe(false);
      await press();
      expect(starts()).toBe(round);
      // The new session is empty: another would be empty too.
      expect(pencil().disabled).toBe(true);
      await send(`mensagem ${round}`);
      // Mine counts at once.
      expect(pencil().disabled).toBe(false);
      // The agent's answer arrives live too.
      const reply: Message = {
        id: `reply-${round}`,
        channelId: dmId,
        threadId: null,
        author: { type: "agent", id: ATLAS_ID },
        body: "Feito.",
        mentionedAgentIds: [],
        agentRunId: `run-${round}`,
        createdAt: new Date().toISOString(),
      };
      state.messages.push(reply);
      await act(async () =>
        socket.push({
          type: "event",
          channelId: dmId,
          event: { type: "message.created", channelId: dmId, messageId: reply.id, message: reply },
        }),
      );
      await settle(4);
      expect(pencil().disabled).toBe(false);
    }
  });
});

describe("sessionFresh", () => {
  const at = (iso: string) => ({ createdAt: iso, agentRunId: null });
  test("the list's count, then any message since the start except a held run's", () => {
    const s = session({ startedAt: "2026-11-22T10:00:00.000Z", heldRunIds: ["held"] });
    expect(sessionFresh(null, [])).toBe(false);
    expect(sessionFresh({ ...s, messages: 2 }, [])).toBe(false);
    expect(sessionFresh(s, [at("2026-11-22T09:59:59.000Z")])).toBe(true);
    expect(sessionFresh(s, [at("2026-11-22T10:00:01.000Z")])).toBe(false);
    expect(sessionFresh(s, [{ createdAt: "2026-11-22T10:00:01.000Z", agentRunId: "held" }])).toBe(true);
  });
});
