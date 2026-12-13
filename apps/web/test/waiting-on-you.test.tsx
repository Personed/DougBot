import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { AppNotification } from "@talos/client";
import { cleanup, within } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { notification } from "./fakes/notifications";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** A question at its worst: no place to break, and long enough to wrap several lines wherever it shows. */
const LONG =
  "Publico em https://loja.example.com/checkout/cupons/2026/novembro/campanha-de-fim-de-ano-com-um-endereco-que-nao-quebra ou espero a revisão de quem cuida do checkout, sabendo que o serviço de cupons novo caiu duas vezes hoje?";

/** Two things waiting on me in #eng whose cards aren't on the loaded timeline, and a mention that waits on nobody. */
function inbox(): AppNotification[] {
  return [
    notification({
      id: "n-old",
      kind: "agent_question",
      waiting: true,
      actors: [{ type: "agent", id: ADA_ID }],
      source: { channelId: ENG_ID, messageId: "m-older-than-loaded", questionId: "q-old" },
      latest: { text: LONG },
      createdAt: ago(300),
      updatedAt: ago(300),
    }),
    notification({
      id: "n-new",
      kind: "secret_request",
      waiting: true,
      actors: [{ type: "agent", id: ATLAS_ID }],
      source: { channelId: ENG_ID, threadId: "m-1", messageId: "m-in-a-thread" },
      latest: { title: "Senha do painel", text: "Para entrar no painel de vendas." },
      createdAt: ago(20),
      updatedAt: ago(20),
    }),
    notification({
      id: "n-mention",
      kind: "mention",
      actors: [{ type: "user", id: "u-joao" }],
      source: { channelId: ENG_ID, messageId: "m-1" },
      latest: { text: "@walter viu isso?" },
      updatedAt: ago(5),
    }),
  ];
}

const nav = () => document.getElementById("app-nav") as HTMLElement;

/** The seed with no approval and no proposal left to decide: only the inbox says what waits. */
const noApprovals = (notifications: AppNotification[]) => {
  const state = seedState({ notifications });
  for (const a of state.approvals) a.status = "approved";
  for (const p of state.proposals) p.status = "accepted";
  return state;
};

describe("Esperando você", () => {
  // Decisões, one of the five places (docs/adr/doug-0055-redesign-vidro.md), is "Esperando você" with its chips.
  const decisions = () => within(nav()).getByRole("link", { name: /^Decisões/ });

  test("the sidebar's Decisões counts what waits, and opens the list", async () => {
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(noApprovals(inbox())) });
    await settle(8);
    const row = decisions();
    expect(row.getAttribute("href")).toBe(`/org/${ORG_ID}/waiting`);
    const count = row.querySelector(".places__count") as HTMLElement;
    expect(count.textContent).toBe("2");
    expect(count.getAttribute("aria-label")).toBe("2 coisas esperando você");
    // A count of things, not the red of a mention.
    expect(count.classList.contains("places__count--mention")).toBe(false);
  });

  test("one place for all that waits, with links to approvals and proposals", async () => {
    // The seed's two approvals and two proposals, and the inbox's question and secret: each counted once.
    await renderApp(`/org/${ORG_ID}/approvals`, { api: createFakeApi(seedState({ notifications: inbox() })) });
    await settle(10);
    const row = decisions();
    expect(row.querySelector(".places__count")?.textContent).toBe("6");
    // On Pedidos de autorização, a tab of its page, Decisões is the place marked.
    expect(row.getAttribute("aria-current")).toBe("page");
    expect(
      within(screen().getByRole("navigation", { name: "Decisões" }))
        .getAllByRole("link")
        .map((link) => link.textContent?.replace(/\s*\d+$/, "")),
    ).toEqual(["Decisões", "Pedidos de autorização", "Propostas de melhoria"]);
  });

  test("nothing waiting: Decisões has no count, and the page says so in one sentence", async () => {
    await renderApp(`/org/${ORG_ID}/waiting`, { api: createFakeApi(noApprovals([])) });
    await settle(8);
    expect(decisions().querySelector(".places__count")).toBeNull();
    expect(screen().getByRole("heading", { level: 1, name: "Decisões" })).toBeTruthy();
    expect(document.querySelector(".nt")?.textContent).toContain("Ninguém está esperando você.");
  });

  test("the page: only what waits, each as its own row with the question whole, the chips in place of the inbox's filters and nothing to mark read", async () => {
    await renderApp(`/org/${ORG_ID}/waiting`, { api: createFakeApi(seedState({ notifications: inbox() })) });
    await settle(8);
    const title = screen().getByRole("heading", { level: 1, name: "Decisões" });
    // How many wait is on Tudo, the first chip on the title's row (docs/adr/doug-0055-redesign-vidro.md §9): the
    // same count as the sidebar's Decisões (`useDecisionsCount`), the seed's approvals included.
    const chips = within(title.parentElement as HTMLElement).getByRole("group", { name: "Mostrar" });
    const tudo = within(chips).getByRole("button", { name: /^Tudo · \d+$/ });
    expect(tudo.getAttribute("aria-pressed")).toBe("true");
    const sidebar = document.querySelector('.places a[href$="/waiting"] .places__count')?.textContent?.trim();
    expect(tudo.textContent).toBe(`Tudo · ${sidebar}`);
    expect(document.title).toBe("Decisões");
    expect(screen().queryByRole("radiogroup", { name: "Filtrar notificações" })).toBeNull();
    expect(screen().queryByRole("button", { name: "Marcar tudo como lido" })).toBeNull();
    const list = screen().getByRole("region", { name: "Esperando você" });
    // The title already says it: no second heading over the rows.
    expect(list.querySelector(".ac-grouphead")).toBeNull();
    expect(list.querySelectorAll("[data-n]")).toHaveLength(2);
    expect(list.textContent).toContain(LONG);
    expect(list.textContent).toContain("Senha do painel");
    expect(document.querySelector(".nt")?.textContent).not.toContain("viu isso?");
  });

  test("in the conversation: a quiet line under the last message counts what waits on me there out of the loaded messages, and 'ver' goes to the oldest", async () => {
    const state = seedState({ notifications: inbox() });
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    // Under the last message, not in a bar over the composer (docs/adr/doug-0055-redesign-vidro.md).
    expect(document.querySelector(".channel__composer .ac-typing")?.getAttribute("data-ask")).toBeNull();
    const line = document.querySelector(".vd-inl--ask") as HTMLElement;
    // The count alone: one line can't hold a question whole, and "ver" shows it.
    expect(line.querySelector(".vd-inl__text")?.textContent).toBe("2 esperando você aqui");
    expect(within(line).getByRole("button", { name: "Ver" })).toBeTruthy();
    expect(state.calls.some((c) => c.method === "notifications.waiting")).toBe(true);
  });

  test("nothing waits on me here: the line stays out", async () => {
    const elsewhere = inbox().map((n) => ({ ...n, source: { ...n.source, channelId: "another-conversation" } }));
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState({ notifications: elsewhere })) });
    await settle(8);
    expect(document.querySelector(".channel__composer .ac-typing")?.getAttribute("data-ask")).toBeNull();
    expect(document.querySelector(".vd-inl--ask")).toBeNull();
  });
});
