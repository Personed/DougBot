import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { Message } from "@talos/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, NOW, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const LONG_TITLE =
  "Como montar um time de agentes que trabalha de verdade: do primeiro prompt ao fluxo completo com aprovações, rotinas e relatórios semanais";

const message = (id: string, body: string, minute = 0): Message => ({
  id,
  channelId: ENG_ID,
  threadId: null,
  author: { type: "agent", id: ADA_ID },
  body,
  mentionedAgentIds: [],
  agentRunId: `r-${id}`,
  meta: {},
  createdAt: new Date(NOW.getTime() + minute * 60_000).toISOString(),
});

describe("a YouTube link's card (doug-0150)", () => {
  test("the picture, title and channel from our server; the player only after a click; a hidden video has none", async () => {
    const state = seedState();
    state.messages.push(
      message("m-yt", "Assiste esse: https://youtu.be/dQw4w9WgXcQ?t=90 e depois https://youtu.be/aaaaaaaaaaa"),
      message("m-code", "Em código fica texto: `https://youtu.be/bbbbbbbbbbb`", 1),
    );
    const api = createFakeApi(state);
    const asked: string[] = [];
    api.youtube = {
      video: async (_orgId, id) => {
        asked.push(id);
        if (id === "aaaaaaaaaaa") throw Object.assign(new Error("gone"), { status: 404 });
        return { title: LONG_TITLE, channel: "Canal com um nome bem comprido para ver a quebra de linha" };
      },
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);

    const cards = [...document.querySelectorAll<HTMLElement>(".yt-card")];
    expect(cards).toHaveLength(1);
    expect(asked.sort()).toEqual(["aaaaaaaaaaa", "dQw4w9WgXcQ"]);
    const card = cards[0] as HTMLElement;
    expect(card.querySelector(".yt-card__title")?.textContent).toBe(LONG_TITLE);
    expect(card.querySelector(".yt-card__title")?.getAttribute("href")).toBe(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=90s",
    );
    expect(card.querySelector(".yt-card__from")?.textContent).toBe("1:30");
    expect(card.querySelector("img")?.getAttribute("src")).toBe(
      `/api/app/organizations/${ORG_ID}/youtube/dQw4w9WgXcQ/picture`,
    );
    // Nothing of YouTube's loads before the click.
    expect(card.querySelector("iframe")).toBeNull();

    const play = screen().getByRole("button", { name: `Assistir ${LONG_TITLE}` });
    await act(async () => fireEvent.click(play));
    const player = card.querySelector("iframe");
    expect(player?.getAttribute("src")).toBe(
      "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&rel=0&playsinline=1&start=90",
    );
    expect(card.querySelector("img")).toBeNull();
  });
});
