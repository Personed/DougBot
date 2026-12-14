import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { DM_SIDE_NARROW_QUERY } from "@/hooks/useMembersColumn";
import { narrowForDock } from "./dock-window";
import {
  ADA_ID,
  createFakeApi,
  type FakeState,
  GENERAL_ID,
  LODI_ID,
  ORG_ID,
  seedDm,
  seedState,
  withRightHand,
} from "./fake-api";
import { headerSearchBox, renderApp, screen, settle } from "./render";

/** A DM's header: who it is with as one button to their profile, and the channel's search held to the DM. */

const undo: (() => void)[] = [];
afterEach(() => {
  cleanup();
  localStorage.clear();
  for (const restore of undo.splice(0)) restore();
});
/**
 * A window too narrow for a DM's sidebar column: an agent's page floats beside the conversation in a panel of its own.
 * Wider (jsdom's window here), the sidebar's Ajustes tab holds it (agent-sidebar.test.tsx).
 */
const narrowDm = () => undo.push(narrowForDock([DM_SIDE_NARROW_QUERY]));
const pane = () => screen().queryByRole("complementary", { name: "Detalhes" });

const go = async (state: FakeState, path: string) => {
  await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(8);
  return document.querySelector(".channel__header") as HTMLElement;
};
const click = async (el: Element, rounds = 6) => {
  await act(async () => fireEvent.click(el));
  await settle(rounds);
};

describe("who the DM is with, one button", () => {
  test("an agent's opens its page in the sidebar's Ajustes; no Ver perfil beside it; the name stays the heading", async () => {
    const header = await go(seedState(), `dm/agent/${ADA_ID}`);
    expect(within(header).getByRole("heading", { level: 1, name: "Ada" })).toBeTruthy();
    expect(within(header).queryByRole("button", { name: "Ver perfil" })).toBeNull();
    await click(within(header).getByRole("button", { name: "Perfil de Ada" }));
    expect(screen().queryByRole("complementary", { name: "Perfil da Ada" })).toBeNull();
    expect(
      within(pane() as HTMLElement)
        .getByRole("radio", { name: "Ajustes" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  test("on a window too narrow for the sidebar's column, it opens its page in a panel of its own", async () => {
    narrowDm();
    const header = await go(seedState(), `dm/agent/${ADA_ID}`);
    await click(within(header).getByRole("button", { name: "Perfil de Ada" }));
    expect(screen().getByRole("complementary", { name: "Perfil da Ada" })).toBeTruthy();
  });

  test("an agent's line keeps one line; the button over it shows the whole of it in its tip", async () => {
    const state = seedState();
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.role = "Engenheira de plataforma, infraestrutura, deploys e observabilidade de tudo";
    const header = await go(state, `dm/agent/${ADA_ID}`);
    // With the side panel beside it the line keeps the role alone (the panel names its person): closed, it says both.
    const toggle = header.querySelector(".dm-side-toggle");
    if (toggle?.getAttribute("aria-pressed") === "true") await click(toggle as HTMLElement);
    const line = header.querySelector(".dm-who .channel__topic") as HTMLElement;
    expect(line.classList.contains("channel__topic--line")).toBe(true);
    expect(within(header).getByRole("button", { name: "Perfil de Ada" }).getAttribute("title")).toBe(line.textContent);
    expect(line.textContent).toContain("observabilidade de tudo · de");
  });

  test("a person's opens their profile card, as their name in a message does", async () => {
    const header = await go(seedState(), "dm/person/u-joao");
    await click(within(header).getByRole("button", { name: "Perfil de João" }));
    const card = screen().getByRole("dialog", { name: "Perfil" });
    expect(card.textContent).toContain("João");
  });
});

describe("the header's glyphs, one group after who it is with", () => {
  test("an agent's: the face and the name, then the search and the side panel's toggle, in an action line", async () => {
    const header = await go(seedState(), `dm/agent/${ADA_ID}`);
    const line = header.querySelector(":scope > .ac-actline.channel__line") as HTMLElement;
    expect(header.querySelectorAll(":scope > :not(.nav-toggle, .channel__line)")).toHaveLength(0);
    expect(line.firstElementChild?.matches(".dm-who")).toBe(true);
    const acts = line.querySelector(":scope > .channel__acts") as HTMLElement;
    expect(line.lastElementChild).toBe(acts);
    expect(within(acts).getByRole("button", { name: "Buscar" })).toBeTruthy();
    expect(within(acts).getByRole("button", { name: "Detalhes" }).classList.contains("dm-side-toggle")).toBe(true);
  });

  test("a person's: the face, the name and the email, then the search", async () => {
    const header = await go(seedState(), "dm/person/u-joao");
    const acts = header.querySelector(":scope > .channel__line > .channel__acts") as HTMLElement;
    expect(within(acts).getByRole("button", { name: "Buscar" })).toBeTruthy();
    expect(header.querySelector(".dm-who .channel__topic")?.textContent).toBe("joao@acme.com.br");
  });
});

describe("the DM's search is the channel's, held to the DM", () => {
  const seeded = () => {
    const state = seedState();
    const dm = seedDm(state, { type: "agent", id: ADA_ID }, { body: "zebra na DM" });
    state.messages.push({
      id: "m-general",
      channelId: GENERAL_ID,
      threadId: null,
      author: { type: "agent", id: ADA_ID },
      body: "uma zebra no general",
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date().toISOString(),
    });
    return { state, dm };
  };

  test("the field with no chip to remove and no who or where; Enter finds only the DM's messages", async () => {
    const { state, dm } = seeded();
    const header = await go(state, `dm/agent/${ADA_ID}`);
    expect(within(header).queryByRole("link", { name: "Buscar nesta conversa" })).toBeNull();
    const box = headerSearchBox(header);
    expect(header.querySelector(".ac-token")).toBeNull();
    expect(box.getAttribute("placeholder")).toBe("Buscar nesta conversa");
    await act(async () => fireEvent.focus(box));
    const menu = screen().getByRole("listbox", { name: "Opções de busca" });
    expect(within(menu).queryByRole("option", { name: /De uma pessoa ou agente/ })).toBeNull();
    expect(within(menu).queryByRole("option", { name: /Enviada em um grupo ou DM/ })).toBeNull();
    expect(within(menu).getByRole("option", { name: /Com link, arquivo, imagem ou cartão/ })).toBeTruthy();
    await click(within(menu).getByRole("option", { name: /Mais filtros/ }), 1);
    expect(screen().getByRole("option", { name: /Antes de uma data/ })).toBeTruthy();
    expect(screen().queryByRole("option", { name: /Escrita por pessoas ou por agentes/ })).toBeNull();

    await act(async () => fireEvent.change(box, { target: { value: "zebra" } }));
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    await act(() => new Promise((r) => setTimeout(r, 300)));
    await settle(4);
    const panel = screen().getByRole("complementary", { name: "Resultados da busca" });
    expect(panel.textContent).toContain("zebra na DM");
    expect(panel.textContent).not.toContain("uma zebra no general");
    // Ir para lands on the message in the DM, the results closing over it.
    await click(within(panel).getByRole("button", { name: "Ir para a mensagem de Ada" }));
    expect(screen().queryByRole("complementary", { name: "Resultados da busca" })).toBeNull();
    const row = document.querySelector(`article[data-message-id="m-${dm}"]`);
    expect(row?.classList.contains("ac-msg--focus")).toBe(true);
  });

  test("a DM opened for the first time, after the DM list loaded, holds its search to it too", async () => {
    const { state } = seeded();
    const { router } = await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
    await settle(8);
    await act(() =>
      router.navigate({ to: "/org/$orgId/dm/person/$userId", params: { orgId: ORG_ID, userId: "u-joao" } }),
    );
    await settle(8);
    const header = document.querySelector(".channel__header") as HTMLElement;
    const box = headerSearchBox(header);
    await act(async () => fireEvent.change(box, { target: { value: "zebra" } }));
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    await act(() => new Promise((r) => setTimeout(r, 300)));
    await settle(4);
    const panel = screen().getByRole("complementary", { name: "Resultados da busca" });
    expect(panel.textContent).not.toContain("uma zebra no general");
  });
});

describe("where Doug's name comes from", () => {
  const story = "O Doug é o CEO do time: organiza o time e acompanha tudo com você.";
  const cardOf = async (state: FakeState) => {
    seedDm(state, { type: "agent", id: LODI_ID });
    await go(state, `dm/agent/${LODI_ID}`);
    await click(document.querySelector("article .profile-trigger--name") as HTMLElement);
    return screen().getByRole("dialog", { name: "Perfil" });
  };

  test("its profile card and its page tell it while it keeps its name", async () => {
    const card = await cardOf(withRightHand(seedState(), { name: "Talos", handle: "talos" }));
    expect(card.textContent).toContain(story);
    cleanup();
    const header = await go(withRightHand(seedState(), { name: "Talos", handle: "talos" }), `dm/agent/${LODI_ID}`);
    await click(within(header).getByRole("button", { name: "Perfil de Talos" }));
    expect(document.body.textContent).toContain(story);
  });

  test("renamed, it has another story: none is told", async () => {
    const card = await cardOf(withRightHand(seedState(), { name: "Tuca", handle: "tuca" }));
    expect(card.textContent).toContain("Tuca");
    expect(card.textContent).not.toContain(story);
  });
});

describe("the profile in the panel closes", () => {
  const PANEL = { name: "Perfil da Ada" };
  const openAda = async (state = seedState()) => {
    narrowDm();
    const header = await go(state, `dm/agent/${ADA_ID}`);
    const trigger = within(header).getByRole("button", { name: "Perfil de Ada" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    trigger.focus();
    await click(trigger);
    return { trigger, panel: screen().getByRole("complementary", PANEL) };
  };

  test("by Esc inside it: it had the focus, the trigger gets it back", async () => {
    const { trigger, panel } = await openAda();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(panel);
    await act(async () => fireEvent.keyDown(panel, { key: "Escape" }));
    await settle(2);
    expect(screen().queryByRole("complementary", PANEL)).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  test("by its trigger again, and by its × at the top", async () => {
    const { trigger } = await openAda();
    await click(trigger);
    expect(screen().queryByRole("complementary", PANEL)).toBeNull();
    await click(trigger);
    const panel = screen().getByRole("complementary", PANEL);
    const close = within(panel).getByRole("button", { name: "Fechar" });
    expect(close.classList.contains("thread-panel__close")).toBe(true);
    expect(within(panel).getAllByRole("button", { name: "Fechar" })).toHaveLength(1);
    await click(close);
    expect(screen().queryByRole("complementary", PANEL)).toBeNull();
  });

  test("an agent's public card closes too, by its ×, and by a click on its scrim", async () => {
    // The scrim is a narrower window's (`openAda`'s): on a wide one the card stands beside the conversation.
    {
      const state = seedState();
      if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
      const ada = state.agents.find((a) => a.id === ADA_ID);
      if (ada) ada.seesDetails = false;
      const { trigger, panel } = await openAda(state);
      await click(within(panel).getByRole("button", { name: "Fechar" }));
      expect(screen().queryByRole("complementary", PANEL)).toBeNull();
      await click(trigger);
      await click(screen().getByRole("complementary", PANEL).previousElementSibling as HTMLElement);
      expect(screen().queryByRole("complementary", PANEL)).toBeNull();
    }
  });

  test("on a wide window it is the sidebar's own tab: no scrim, nothing behind it out of reach, its × closes it", async () => {
    const header = await go(seedState(), `dm/agent/${ADA_ID}`);
    const trigger = within(header).getByRole("button", { name: "Perfil de Ada" });
    await click(trigger);
    const side = pane() as HTMLElement;
    expect(side.parentElement?.classList.contains("channel__body")).toBe(true);
    expect(side.querySelector(".vd-runpane__settings")).toBeTruthy();
    expect(document.querySelector(".thread-panel__scrim")).toBeNull();
    expect(document.querySelector("[inert]")).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await click(within(side).getByRole("button", { name: "Esconder detalhes" }));
    expect(pane()).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  test("Doug's, for an admin (its settings, no tabs): its × and Esc close it", async () => {
    narrowDm();
    const state = withRightHand(seedState());
    seedDm(state, { type: "agent", id: LODI_ID });
    const header = await go(state, `dm/agent/${LODI_ID}`);
    const trigger = within(header).getByRole("button", { name: "Perfil de Doug" });
    await click(trigger);
    const panel = () => screen().queryByRole("complementary", { name: /Doug/ });
    await click(within(panel() as HTMLElement).getByRole("button", { name: "Fechar" }));
    expect(panel()).toBeNull();
    await click(trigger);
    await act(async () => fireEvent.keyDown(panel() as HTMLElement, { key: "Escape" }));
    await settle(2);
    expect(panel()).toBeNull();
  });
});

describe("the profile in the panel is part of the address", () => {
  const PANEL = { name: "Perfil da Ada" };
  const panel = () => screen().queryByRole("complementary", PANEL);
  const searchOf = (router: { state: { location: { search: unknown } } }) =>
    router.state.location.search as Record<string, unknown>;
  const tab = (name: RegExp) =>
    within(screen().getByRole("tablist", { name: "Seções da Ada" })).getByRole("tab", { name });

  test("opening adds it, a tab picked inside replaces it, and Back and Forward close and reopen it", async () => {
    narrowDm();
    const { router } = await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api: createFakeApi(seedState()) });
    await settle(8);
    const header = document.querySelector(".channel__header") as HTMLElement;
    await click(within(header).getByRole("button", { name: "Perfil de Ada" }));
    expect(searchOf(router)).toMatchObject({ agent: ADA_ID });
    const entries = router.history.length;
    // It opens lean (docs/adr/doug-0017-agents-lean.md); Ajustes, then a tab, replace it in place.
    await click(within(panel() as HTMLElement).getByRole("button", { name: "Ajustes" }));
    expect(searchOf(router)).toMatchObject({ agent: ADA_ID, agentTab: "settings" });
    // Radix's tabs move on the press.
    await act(async () => fireEvent.mouseDown(tab(/^Memória/), { button: 0 }));
    await settle(4);
    expect(searchOf(router)).toMatchObject({ agent: ADA_ID, agentTab: "memory" });
    expect(router.history.length).toBe(entries);
    await act(async () => router.history.back());
    await settle(6);
    expect(panel()).toBeNull();
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/dm/agent/${ADA_ID}`);
    await act(async () => router.history.forward());
    await settle(6);
    expect(panel()).toBeTruthy();
    expect(tab(/^Memória/).getAttribute("aria-selected")).toBe("true");
  });

  test("a reload, or Back from another page, opens it at its tab", async () => {
    narrowDm();
    const { router } = await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}?agent=${ADA_ID}&agentTab=memory`, {
      api: createFakeApi(seedState()),
    });
    await settle(8);
    expect(panel()).toBeTruthy();
    expect(tab(/^Memória/).getAttribute("aria-selected")).toBe("true");
    await act(async () => router.navigate({ to: "/org/$orgId/notifications", params: { orgId: ORG_ID } }));
    await settle(6);
    expect(panel()).toBeNull();
    await act(async () => router.history.back());
    await settle(8);
    expect(panel()).toBeTruthy();
  });

  test("on a wide window the address opens the sidebar's Ajustes at that tab", async () => {
    await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}?agent=${ADA_ID}&agentTab=memory`, {
      api: createFakeApi(seedState()),
    });
    await settle(8);
    expect(panel()).toBeNull();
    const side = pane() as HTMLElement;
    expect(within(side).getByRole("radio", { name: "Ajustes" }).getAttribute("aria-checked")).toBe("true");
    expect(tab(/^Memória/).getAttribute("aria-selected")).toBe("true");
  });
});

describe("agent-only calls and sessions stay off human-only conversations, while person-to-person calls stay", () => {
  const openMoreMenu = async (header: HTMLElement) => {
    const button = within(header).getByRole("button", { name: "Mais" });
    button.focus();
    await act(async () => {
      fireEvent.keyDown(button, { key: "Enter" });
      fireEvent.keyUp(button, { key: "Enter" });
    });
    await settle(2);
    return screen().getByRole("menu");
  };

  test("a person DM keeps the person-to-person voice call button, but hides Nova sessão, Sessões anteriores and Doug phone calls", async () => {
    const state = withRightHand(seedState());
    const header = await go(state, "dm/person/u-joao");
    // Regular person-to-person audio call stays in the composer.
    expect(screen().getByRole("button", { name: "Começar chamada de voz" })).toBeTruthy();
    // No "Nova sessão" pencil in a person DM.
    expect(within(header).queryByRole("button", { name: "Nova sessão" })).toBeNull();
    // "···" menu has no earlier sessions and no Doug phone calls ("Me ligue" / "Ligar para alguém").
    const menu = await openMoreMenu(header);
    expect(within(menu).queryByRole("menuitem", { name: "Sessões anteriores" })).toBeNull();
    expect(within(menu).queryByRole("menuitem", { name: "Me ligue" })).toBeNull();
    expect(within(menu).queryByRole("menuitem", { name: "Ligar para alguém" })).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: "Buscar nesta conversa" })).toBeTruthy();
  });

  test("a reachable agent DM shows Nova sessão, agent call, Sessões anteriores and Doug phone calls", async () => {
    const state = withRightHand(seedState());
    const header = await go(state, `dm/agent/${ADA_ID}`);
    expect(screen().getByRole("button", { name: "Ligar para Ada" })).toBeTruthy();
    expect(within(header).getByRole("button", { name: "Nova sessão" })).toBeTruthy();
    const menu = await openMoreMenu(header);
    expect(within(menu).getByRole("menuitem", { name: "Sessões anteriores" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Me ligue" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Ligar para alguém" })).toBeTruthy();
  });

  test("an unreachable agent DM hides agent call, Nova sessão, Sessões anteriores and Doug phone calls", async () => {
    const state = withRightHand(seedState());
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) {
      ada.audience = { mode: "owner", userIds: [], roleIds: [] };
      ada.ownerUserId = "u-joao";
    }
    const header = await go(state, `dm/agent/${ADA_ID}`);
    expect(screen().queryByRole("button", { name: "Ligar para Ada" })).toBeNull();
    expect(within(header).queryByRole("button", { name: "Nova sessão" })).toBeNull();
    const menu = await openMoreMenu(header);
    expect(within(menu).queryByRole("menuitem", { name: "Sessões anteriores" })).toBeNull();
    expect(within(menu).queryByRole("menuitem", { name: "Me ligue" })).toBeNull();
    expect(within(menu).queryByRole("menuitem", { name: "Ligar para alguém" })).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: "Buscar nesta conversa" })).toBeTruthy();
  });

  test("an agentless channel keeps person-to-person voice call and hides Nova sessão and Doug phone calls", async () => {
    const state = withRightHand(seedState());
    state.channelMembers[GENERAL_ID] = (state.channelMembers[GENERAL_ID] ?? []).filter((m) => m.type !== "agent");
    const header = await go(state, `c/${GENERAL_ID}`);
    expect(screen().getByRole("button", { name: "Começar chamada de voz" })).toBeTruthy();
    expect(within(header).queryByRole("button", { name: "Nova sessão" })).toBeNull();
    const menu = await openMoreMenu(header);
    expect(within(menu).queryByRole("menuitem", { name: "Sessões anteriores" })).toBeNull();
    expect(within(menu).queryByRole("menuitem", { name: "Me ligue" })).toBeNull();
    expect(within(menu).queryByRole("menuitem", { name: "Ligar para alguém" })).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: "Buscar nesta conversa" })).toBeTruthy();
  });
});
