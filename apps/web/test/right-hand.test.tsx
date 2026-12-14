import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { DESKTOP_QUERY } from "@/components/NavDrawer";
import {
  ADA_ID,
  createFakeApi,
  ENG_ID,
  type FakeState,
  fakeBrowserOf,
  GENERAL_ID,
  LODI_ID,
  meAsAdmin,
  ORG_ID,
  seedDm,
  seedState,
  withRightHand,
} from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** The team's right hand (ADR 0137) on the web: its pinned row, the members column, its profile, its DM, Settings. */

let media: { mockRestore: () => void } | null = null;
afterEach(() => {
  cleanup();
  media?.mockRestore();
  media = null;
  localStorage.clear();
});

const go = async (state: FakeState, path = `c/${GENERAL_ID}`) => {
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(8);
  return { ...r, state };
};
const nav = () => screen().getByRole("navigation", { name: "Navegação do workspace" });
const pinRow = () => nav().querySelector<HTMLElement>("a[data-right-hand]");
const click = async (el: Element, rounds = 6) => {
  await act(async () => fireEvent.click(el));
  await settle(rounds);
};

describe("the right hand's row in the sidebar", () => {
  test("the first row of Fixado, above the pinned agents, with its label as a tag; never under the people", async () => {
    const state = withRightHand(seedState());
    seedDm(state, { type: "agent", id: LODI_ID }, { ago: 2 });
    seedDm(state, { type: "agent", id: ADA_ID }, { ago: 5 });
    state.sidebarView = {
      agentSort: "arranged",
      showAllAgents: false,
      pins: { agents: [ADA_ID], channels: [], people: [] },
    };
    await go(state);
    const row = pinRow();
    expect(row).toBeTruthy();
    // Fixado's first row (docs/adr/doug-0055-redesign-vidro.md), above the pinned agents; never under Time's people.
    const fixed = nav().querySelector<HTMLElement>(".sidebar__fixed");
    expect(fixed?.querySelector("a.sidebar__item") === row).toBe(true);
    expect(nav().querySelector('[data-section="people"]')?.contains(row) ?? false).toBe(false);
    expect(row?.getAttribute("href")).toBe(`/org/${ORG_ID}/dm/agent/${LODI_ID}`);
    expect(row?.querySelector(".sidebar__item-label")?.textContent).toBe("Doug");
    expect(row?.querySelector(".sidebar__item-role")?.textContent).toBe("CEO · braço direito");
    expect(row?.querySelector(".sidebar__item-role")?.classList.contains("ac-tag")).toBe(true);
    const dms = [...nav().querySelectorAll<HTMLElement>("[data-agent-row]")].map((r) => r.dataset.agentRow);
    expect(dms[0]).toBe(ADA_ID);
    expect(dms).not.toContain(LODI_ID);
    // Time closed, the Doug stays in sight: Fixado isn't a part that closes.
    const team = nav().querySelector<HTMLElement>('[data-section="agents"]');
    await click(team?.querySelector(".sidebar__section-toggle") as HTMLElement);
    expect(team?.querySelector(".sidebar__section")?.getAttribute("data-open")).toBe("false");
    expect(fixed?.querySelector("a.sidebar__item") === pinRow()).toBe(true);
  });

  test("alone in Fixado, it offers no first agent to a member who can't create one", async () => {
    const state = withRightHand(seedState({ agents: [] }));
    const org = state.me?.organizations[0];
    if (org) org.role = "member";
    await go(state);
    // The Doug alone, in Fixado (docs/adr/doug-0055-redesign-vidro.md); nothing offers a first agent.
    const fixed = nav().querySelector<HTMLElement>(".sidebar__fixed");
    expect(fixed?.querySelector("a.sidebar__item") === pinRow()).toBe(true);
    expect(nav().textContent).not.toContain("Criar o primeiro agente");
  });

  test("Novo until it is first opened, then its label; its DM's unread count when it answered", async () => {
    const state = withRightHand(seedState());
    await go(state);
    expect(pinRow()?.textContent).toContain("Novo");
    await click(pinRow() as HTMLElement);
    expect(pinRow()?.textContent).not.toContain("Novo");
    expect(pinRow()?.textContent).toContain("CEO · braço direito");
    cleanup();
    localStorage.clear();
    // Its DM opened any other way (the onboarding, Mensagem on its card): gone all the same.
    const { router } = await go(withRightHand(seedState()));
    expect(pinRow()?.textContent).toContain("Novo");
    await act(async () => {
      await router.navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: ORG_ID, agentId: LODI_ID } });
    });
    await settle(8);
    expect(pinRow()?.textContent).not.toContain("Novo");
    cleanup();
    // Remembered in this browser.
    const again = withRightHand(seedState());
    seedDm(again, { type: "agent", id: LODI_ID }, { unread: 2 });
    await go(again);
    expect(pinRow()?.querySelector(".sidebar__item-meta")).toBeNull();
    expect(pinRow()?.textContent).toContain("2");
  });

  test("outside its audience, there is no row", async () => {
    await go(
      withRightHand(seedState(), { ownerUserId: "u-joao", audience: { mode: "people", userIds: [], roleIds: ["r"] } }),
    );
    expect(pinRow()).toBeNull();
  });
});

describe("the right hand elsewhere", () => {
  test("the members column doesn't list it: it is in no channel, an @mention reaches it", async () => {
    media = spyOn(window, "matchMedia").mockImplementation(
      (q: string) =>
        ({
          matches: q === DESKTOP_QUERY,
          media: q,
          addEventListener: () => {},
          removeEventListener: () => {},
        }) as unknown as MediaQueryList,
    );
    const r = await go(withRightHand(seedState()), `c/${ENG_ID}`);
    await act(async () => r.sockets.last().open());
    const column = screen().getByRole("complementary", { name: "Membros de #eng" });
    const agents = within(column).getByRole("region", { name: "Agentes" });
    const names = [...agents.querySelectorAll(".members-side__label")].map((n) => n.textContent);
    expect(names.length).toBeGreaterThan(0);
    expect(names).not.toContain("Doug");
    expect(column.textContent).not.toContain("chame com @doug");
  });

  test("its DM says what it is and that nothing changes without you", async () => {
    await go(withRightHand(seedState()), `dm/agent/${LODI_ID}`);
    const header = document.querySelector(".channel__header") as HTMLElement;
    // As the language writes it; the line's first letter goes up in CSS (no case change on translated text).
    const topic = header.querySelector(".channel__topic[data-right-hand]");
    expect(topic?.textContent).toBe("CEO · braço direito · age com as suas permissões");
    // Nothing about models: each person's DM with it thinks with their own AI, in the side panel's Como pensa.
    expect(header.querySelector(".channel__brain")).toBeNull();
    expect(header.textContent).not.toContain("Automático");
    expect(header.textContent).not.toContain("Computador");
    expect(screen().getByRole("textbox", { name: "Mensagem · nada muda sem você" })).toBeTruthy();
  });

  test("its greeting's paragraphs sit in a typed message's Markdown wrapper, so its first line is where any message's is", async () => {
    await go(withRightHand(seedState()), `dm/agent/${LODI_ID}`);
    const greeting = [...document.querySelectorAll(".ac-msg__text b")].find((b) =>
      b.textContent?.startsWith("Oi, eu sou o Doug"),
    );
    const wrapper = greeting?.closest("p")?.parentElement;
    expect(wrapper?.className).toBe("md md--message");
    expect(wrapper?.parentElement?.classList.contains("ac-msg__text")).toBe(true);
  });

  test("its greeting's name opens the profile card, as any message's; in its DM its small face, no name over its words", async () => {
    await go(withRightHand(seedState()), `dm/agent/${LODI_ID}`);
    const greeting = [...document.querySelectorAll(".ac-msg")].find((m) =>
      m.textContent?.includes("Oi, eu sou o Doug"),
    );
    // The redesign's mock (docs/adr/doug-0055-redesign-vidro.md): the face says who, the header names it.
    expect(greeting?.querySelector(".ac-msg__avatar")).not.toBeNull();
    expect(document.querySelector(".channel__messages")?.hasAttribute("data-dm-agent")).toBe(true);
    const name = greeting?.querySelector(".profile-trigger--name") as HTMLElement;
    expect(name.getAttribute("aria-label")).toBe("Perfil de Doug");
    await click(name);
    expect(document.querySelector(".profile-card")?.textContent).toContain("Doug");
  });

  test("with a team and no card left, its greeting still ends with the way to build the team", async () => {
    const state = withRightHand(seedState());
    seedDm(state, { type: "agent", id: LODI_ID }, { body: "oi, tudo bem?" });
    await go(state, `dm/agent/${LODI_ID}`);
    await click(screen().getByRole("button", { name: "Montar o time" }));
    expect(state.messages.some((m) => m.body === "Me ajuda a montar o time.")).toBe(true);
  });

  test("someone it greeted when they joined: its stored question with the areas to tap, and no other ask above it", async () => {
    const state = withRightHand(seedState());
    const channelId = seedDm(state, { type: "agent", id: LODI_ID }, { body: "You just joined Acme." });
    const greeting = state.messages.find((m) => m.channelId === channelId);
    if (greeting)
      greeting.meta = {
        bodyCode: "welcome_member",
        bodyParams: { org: "Acme" },
        replyChips: { choices: ["Marketing", "Vendas"], multiple: false, step: 1, of: 1 },
      };
    // They never picked how agents talk to them: without the greeting, its intro would ask that.
    const org = state.me?.organizations[0];
    if (org) org.agentStyle = null;
    await go(state, `dm/agent/${LODI_ID}`);
    // Worded in the reader's language, whatever the server stored.
    const text = document.querySelector(".channel__messages")?.textContent;
    expect(text).toContain("Você acabou de entrar na Acme. Do que você cuida por aqui?");
    expect(text).not.toContain("Como prefere que eu fale com você?");
    // Nor the way to build the team, which the same conversation without the greeting ends its intro with.
    expect(screen().queryByRole("button", { name: "Montar o time" })).toBeNull();
    // A tap is the person's own message. Answered, the top of its DM asks what it asks anyone.
    await click(screen().getByRole("button", { name: "Vendas" }));
    expect(state.messages.some((m) => m.author.type === "person" && m.body === "Vendas")).toBe(true);
    expect(document.querySelector(".channel__messages")?.textContent).toContain("Como prefere que eu fale com você?");
  });

  test("while the conversation loads, a member is asked nothing that would leave once its greeting shows", async () => {
    const state = withRightHand(seedState());
    meAsAdmin(state);
    const channelId = seedDm(state, { type: "agent", id: LODI_ID }, { body: "You just joined Acme." });
    const greeting = state.messages.find((m) => m.channelId === channelId);
    if (greeting) greeting.meta = { bodyCode: "welcome_member", bodyParams: { org: "Acme" } };
    const org = state.me?.organizations[0];
    if (org) org.agentStyle = null;
    const api = createFakeApi(state);
    const read = api.chat.messages;
    let arrive = () => {};
    const held = new Promise<void>((r) => {
      arrive = r;
    });
    api.chat.messages = async (...args) => {
      await held;
      return read(...args);
    };
    await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api });
    await settle(8);
    const text = () => document.querySelector(".channel__messages")?.textContent;
    expect(text()).toContain("Oi, eu sou o Doug");
    expect(text()).not.toContain("Como prefere que eu fale com você?");
    expect(screen().queryByRole("button", { name: "Montar o time" })).toBeNull();
    await act(async () => arrive());
    await settle(8);
    expect(text()).toContain("Você acabou de entrar na Acme.");
    expect(text()).not.toContain("Como prefere que eu fale com você?");
  });

  test("on the first visit it waves under its greeting, once: the visit marks its DM read, so the next has no wave", async () => {
    const state = withRightHand(seedState());
    state.dms.push({
      channelId: "dm-lodi",
      with: { type: "agent", id: LODI_ID, name: "Doug", handle: "doug" },
      everRead: false,
    });
    state.channelMembers["dm-lodi"] = [
      { type: "person", id: state.me?.user.id ?? "" },
      { type: "agent", id: LODI_ID },
    ];
    await go(state, `dm/agent/${LODI_ID}`);
    const sticker = document.querySelector('.ac-msg .ac-sticker[data-mood="wave"]');
    expect(sticker?.getAttribute("aria-hidden")).toBe("true");
    expect(sticker?.classList.contains("ac-msg-media")).toBe(true);
    expect(state.calls).toContainEqual({ method: "dms.markRead", args: [ORG_ID, "dm-lodi"] });
    cleanup();
    await go(state, `dm/agent/${LODI_ID}`);
    expect(document.querySelector(".ac-msg__text b")?.textContent).toStartWith("Oi, eu sou o Doug");
    expect(document.querySelector('.ac-sticker[data-mood="wave"]')).toBeNull();
  });

  test("Doug's page: its name, the lock line and its audit link", async () => {
    await go(withRightHand(seedState()), `agents/${LODI_ID}`);
    expect(screen().getByRole("heading", { name: "Doug" })).toBeTruthy();
    const body = document.querySelector(".page") as HTMLElement;
    expect(body.textContent).toContain("Na barra lateral ele aparece sempre como “CEO · braço direito”.");
    expect(body.textContent).toContain("O Doug não pode ser arquivado nem apagado.");
    expect(within(body).getByRole("link", { name: "Ver o que o Doug fez" }).getAttribute("href")).toBe(
      `/org/${ORG_ID}/settings/audit?agent=${LODI_ID}`,
    );
  });

  test("its Computador row opens the viewer's own place, and where it has none stays and says why", async () => {
    const page = async (desktop: { available: boolean; reason: string | null }) => {
      cleanup();
      const api = createFakeApi(withRightHand(seedState()));
      fakeBrowserOf.get(api)?.desktops.set(LODI_ID, desktop);
      await renderApp(`/org/${ORG_ID}/agents/${LODI_ID}`, { api });
      await settle(8);
      const row = [...document.querySelectorAll<HTMLElement>(".settings-row")].find((r) =>
        r.textContent?.startsWith("Computador"),
      );
      if (!row) throw new Error("no Computador row");
      return row;
    };
    const mine = await page({ available: true, reason: null });
    expect(mine.tagName).toBe("BUTTON");
    // One short line under its name in the flat list.
    expect(mine.querySelector(".settings-row__status")?.textContent).toBe("Seu espaço próprio");
    // No computer of the workspace's own, or one user for every agent: nothing to open, a short line in sight and the
    // reason behind its ⓘ.
    const none = await page({ available: false, reason: "no_home" });
    expect(none.tagName).toBe("DIV");
    expect(none.querySelector(".settings-row__status")?.textContent).toBe("Sem computador");
    expect(none.textContent).toContain("Ainda sem computador.");
    // Whoever may add one gets there from the row itself, not from a path in its words.
    expect(none.textContent).not.toContain("Configurações");
    const add = [...none.querySelectorAll("a")].find((a) => a.textContent === "Adicionar um computador");
    expect(add?.getAttribute("href")).toBe(`/org/${ORG_ID}/settings/devices`);
    const oneUser = await page({ available: false, reason: "not_system" });
    expect(oneUser.tagName).toBe("DIV");
    expect(oneUser.textContent).toContain("um só usuário");
    expect(oneUser.querySelector("a")).toBeNull();
    // Any other state (its computer offline) is its own view's to tell.
    expect((await page({ available: false, reason: "offline" })).tagName).toBe("BUTTON");
  });

  test("Mudar visual: the face and the choices in the dialog's body, Cancelar and Salvar in its footer", async () => {
    await go(withRightHand(seedState()), `agents/${LODI_ID}`);
    await click(screen().getByRole("button", { name: "Mudar o visual do Doug" }));
    const dialog = screen().getByRole("dialog", { name: "Mudar visual" });
    const body = dialog.querySelector(":scope > .ac-dialog__body") as HTMLElement;
    expect(body.querySelector(".rh-set__face")).not.toBeNull();
    expect(body.querySelector(".agp-look")).not.toBeNull();
    const foot = dialog.querySelector(":scope > .ac-dialog__foot") as HTMLElement;
    expect([...foot.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Cancelar", "Salvar"]);
  });

  test("renaming it there saves the name and its @", async () => {
    const { state } = await go(withRightHand(seedState()), `agents/${LODI_ID}`);
    const name = screen().getByRole("textbox", { name: "Nome e visual" });
    await act(async () => fireEvent.change(name, { target: { value: "Bento" } }));
    await act(async () => fireEvent.blur(name));
    await settle(4);
    expect(state.calls.find((c) => c.method === "agents.update")?.args.slice(1)).toEqual([
      LODI_ID,
      { name: "Bento", handle: "bento" },
    ]);
  });

  test("nobody has a Doug section in the settings", async () => {
    const state = withRightHand(seedState());
    const org = state.me?.organizations[0];
    if (org) org.role = "member";
    await go(state, "settings/account");
    const settingsNav = screen().getByRole("navigation", { name: "Seções das configurações" });
    expect(within(settingsNav).queryByRole("link", { name: "Doug" })).toBeNull();
  });
});
