import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { Message } from "@talos/client";
import { fromWhatsApp } from "@talos/client/lib/via";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

afterEach(() => cleanup());

/** A person's message in #eng, `minutes` before now ("u-walter" is me). */
const said = (id: string, who: string, body: string, minutes: number, meta: Record<string, unknown> = {}) =>
  ({
    id,
    channelId: ENG_ID,
    threadId: null,
    author: { type: "person", id: who },
    body,
    mentionedAgentIds: [],
    agentRunId: null,
    meta,
    createdAt: new Date(NOW.getTime() - minutes * 60_000).toISOString(),
  }) as Message;

/** What the server writes on a member's message relayed from the workspace's number (`relayToMember`). */
const RELAYED = {
  readOutside: true,
  whatsapp: { accountId: "wa-1", chatId: "chat-1", relayed: { upTo: "", ids: [] } },
};

const row = (id: string) => {
  const el = document.querySelector<HTMLElement>(`article[data-message-id="${id}"]`);
  if (!el) throw new Error(`no row ${id}`);
  return el;
};

describe("a message sent from WhatsApp says so by its time", () => {
  test("the rule reads only what the server writes", () => {
    expect(fromWhatsApp(RELAYED)).toBe(true);
    expect(fromWhatsApp({ whatsappGroup: { turn: 1 } })).toBe(true);
    expect(fromWhatsApp({ whatsapp: { voice: true } })).toBe(false);
    expect(fromWhatsApp({ whatsapp: "yes" })).toBe(false);
    expect(fromWhatsApp({})).toBe(false);
    expect(fromWhatsApp(null)).toBe(false);
  });

  test("WhatsApp's mark before the time, its words naming who sent it; a message typed in the app has none", async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, {
      api: createFakeApi(
        seedState({
          messages: [
            said("j1", "u-joao", "Bom dia!", 10, RELAYED),
            said("w1", "u-walter", "desfazer", 8, RELAYED),
            said("w2", "u-walter", "escrito no app", 6),
          ],
        }),
      ),
    });
    await settle(10);
    for (const id of ["j1", "w1"]) {
      const marks = [...row(id).querySelectorAll<HTMLElement>(".ac-msg__via")];
      expect(marks.length).toBeGreaterThan(0);
      for (const mark of marks) expect(mark.querySelector("svg.wa-mark")).not.toBeNull();
      // Heard once: one copy speaks, the ones drawn beside the time are hidden from a screen reader.
      const heard = marks.filter((m) => m.getAttribute("aria-hidden") !== "true");
      expect(heard).toHaveLength(1);
      expect(heard[0]?.getAttribute("aria-label")).toMatch(/WhatsApp/);
      // Seen beside its time wherever the time is drawn: right before it at the bubble's end or under my row, right
      // after it on a run's "Você · 13:36".
      const seen = marks.filter((m) => m.getAttribute("aria-hidden") === "true" || m.closest(".ac-msg__stamp"));
      expect(seen.length).toBeGreaterThan(0);
      for (const mark of seen) {
        const time = mark.closest(".ac-msg__own-head") ? mark.previousElementSibling : mark.nextElementSibling;
        expect(time?.textContent ?? "").toMatch(/\d\d:\d\d/);
      }
    }
    expect(row("w2").querySelector(".ac-msg__via")).toBeNull();
    // The rollover: the mouse resting on the mark opens its words, as the time's details.
    const mark = row("j1").querySelector<HTMLElement>(".ac-msg__stamp .ac-msg__via");
    if (!mark) throw new Error("no mark in the bubble");
    await act(async () => {
      fireEvent.pointerEnter(mark, { pointerType: "mouse" });
      await Bun.sleep(300);
    });
    expect(document.querySelector(".ac-tip")?.textContent).toBe("Enviada por João pelo WhatsApp");
  });
});
