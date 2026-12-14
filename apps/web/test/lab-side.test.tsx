import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { Agent, Channel, Member } from "@talos/client";
import { TIP_HOLD_MS } from "@talos/ui";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { COMPACT_QUERY } from "@/components/NavDrawer";
import { loadSidebarState } from "@/components/shell-events";
import { STORAGE_KEYS } from "@/lib/storage";
import { createFakeApi, LODI_ID, ORG_ID, seedState, withChatPrefs, withRightHand } from "./fake-api";
import { renderApp, screen, settle } from "./render";
import { laySide, placeMiddle, pointerEvent, SIDE } from "./side-layout";

/*
 * The conversations sidebar (docs/adr/doug-0045-simple-mode.md, addendum 2026-12-08, "the conversations, cleaner"):
 * one line for the workspace with a quiet "+", the search a glyph at the tabs' end, the tabs as words, the Doug in a
 * line as the rows, what was pinned a strip of faces under it, and a row with nothing but its face, name, time, one
 * line and its count.
 */

/** A narrow window of the desktop app: the only place the sidebar is a drawer (a phone's browser has its own list). */
let restore: (() => void) | null = null;
function onNarrowDesktop() {
  const real = window.matchMedia.bind(window);
  window.matchMedia = ((query: string) =>
    query === COMPACT_QUERY
      ? ({
          matches: true,
          media: query,
          onchange: null,
          addEventListener: () => {},
          removeEventListener: () => {},
          addListener: () => {},
          removeListener: () => {},
          dispatchEvent: () => false,
        } as unknown as MediaQueryList)
      : real(query)) as typeof window.matchMedia;
  const win = window as { __agentesDesktop?: unknown };
  const before = win.__agentesDesktop;
  win.__agentesDesktop = { platform: "mac", renderer: "gpu" };
  restore = () => {
    window.matchMedia = real;
    if (before === undefined) delete win.__agentesDesktop;
    else win.__agentesDesktop = before;
  };
}

/** What a test put on the window, taken off after it. */
let undo: (() => void)[] = [];

afterEach(() => {
  cleanup();
  localStorage.clear();
  loadSidebarState();
  restore?.();
  restore = null;
  for (const run of undo.reverse()) run();
  undo = [];
});

type State = ReturnType<typeof seedState>;
const id = (n: number) => `00000000-0000-4000-8000-${(0xb00 + n).toString(16).padStart(12, "0")}`;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const HOUR = 60;
const DAY = 24 * HOUR;

const SONY = id(1);
const ROSA = id(2);
const JUNIN = id(3);
const HUMANIZADOR = id(4);
const KIARA = id(5);
const MARK = id(6);
const CHESS = id(7);
const ORBITA = id(101);
const AURORA = id(103);

interface Talk {
  ago: number;
  body: string;
  unread?: number;
}

/**
 * A workspace as its owner's: a team named in capitals, people, groups, five conversations pinned and two categories.
 * `worst` is the same with everything long (the workspace's name, a person's, an agent's, four categories) and counts
 * past the cap, `pins` how much is pinned.
 */
function scene({ worst = false, pins = "five" }: { worst?: boolean; pins?: "five" | "none" | "many" } = {}): State {
  const state = withChatPrefs(withRightHand(seedState()), {});
  const org = state.me?.organizations[0];
  if (org) org.name = worst ? "Acme Produções Audiovisuais e Marketing Digital do Brasil Ltda" : "Acme";
  const base = state.agents[0] as Agent;
  const doug = state.agents.find((a) => a.id === LODI_ID) as Agent;
  const agent = (n: number, name: string, role: string): Agent => ({
    ...base,
    id: id(n),
    name,
    handle: name.toLowerCase().replace(/\W+/g, "-"),
    role,
  });
  const extra =
    pins === "many" ? Array.from({ length: 8 }, (_, i) => agent(20 + i, `Analista ${i + 1}`, "Análise")) : [];
  state.agents = [
    doug,
    agent(1, "SONY", "Líder do QG de Tráfego"),
    agent(2, "ROSA", "Diretora de Criação"),
    agent(3, "JUNIN", "VIBECODER"),
    agent(4, "Humanizador", "Última camada de texto"),
    agent(5, "KIARA", "Atendimento"),
    agent(6, worst ? "MARK ANTÔNIO DE OLIVEIRA FILHO" : "MARK", "Social media"),
    agent(7, "CHESS", "Estratégia"),
    ...extra,
  ];
  const me = state.members[0] as Member;
  const person = (n: number, name: string): Member => ({
    ...(state.members[1] as Member),
    userId: `u-${n}`,
    name,
    email: `p${n}@example.com`,
    handle: `p${n}`,
    image: null,
  });
  state.members = [
    me,
    person(1, "Bia Castro"),
    person(2, worst ? "Bruno Teixeira de Albuquerque Cavalcanti" : "Bruno Teixeira"),
    person(3, "Ana Ribeiro"),
  ];
  state.online = new Set([me.userId, "u-2"]);
  const group = (n: number, name: string, last: Talk & { by: string }, more: Partial<Channel> = {}): Channel => ({
    id: id(100 + n),
    name: name.toLowerCase().replace(/\W+/g, "-"),
    displayName: name,
    topic: "",
    visibility: "public",
    isMember: true,
    createdAt: ago(300 * DAY),
    unreadCount: last.unread ?? 0,
    lastMessage: {
      id: `lm-${n}`,
      authorType: "agent",
      authorId: null,
      authorName: last.by,
      preview: last.body,
      createdAt: ago(last.ago),
    },
    ...more,
  });
  state.channels = [
    // A group that calls me (a mention): its count in the accent.
    group(
      1,
      "ORBITA",
      { ago: 5, by: "Sony", body: "resumo da semana no Drive.", unread: worst ? 1430 : 43 },
      { mentionCount: 1 },
    ),
    group(2, "Geral", { ago: 10 * DAY, by: "Você", body: "bom dia, time" }),
    // One that doesn't: a quiet count.
    group(3, "Padaria Aurora", {
      ago: 12 * DAY,
      by: "Rosa",
      body: "aprovado o KV de dezembro.",
      unread: worst || pins === "many" ? 7 : 0,
    }),
    group(4, "Financeiro", { ago: 20 * DAY, by: "Kiara", body: "notas de novembro no Drive." }),
  ];
  state.channelMembers = Object.fromEntries(state.channels.map((c) => [c.id, [{ type: "person", id: me.userId }]]));
  state.messages = [];
  state.dms = [];
  const talk = (partner: { type: "person" | "agent"; id: string }, name: string, t: Talk) => {
    const channelId = `dm-${partner.id}`;
    state.dms.push({ channelId, with: { ...partner, name, handle: null }, unread: t.unread ?? 0 });
    state.channelMembers[channelId] = [{ type: "person", id: me.userId }, partner];
    state.messages.push({
      id: `m-${channelId}`,
      channelId,
      threadId: null,
      author: partner,
      body: t.body,
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: ago(t.ago),
    });
  };
  talk({ type: "agent", id: LODI_ID }, "Doug", { ago: 1, body: "Pronto, deixei o resumo do dia no Drive.", unread: 1 });
  talk({ type: "agent", id: SONY }, "SONY", {
    ago: HOUR,
    body: "Pauta de quinta fechada, três vídeos na fila.",
    unread: pins === "five" && !worst ? 0 : 3,
  });
  talk({ type: "agent", id: ROSA }, "ROSA", { ago: DAY, body: "Entendi o tom da campanha, mando a proposta hoje." });
  talk({ type: "agent", id: JUNIN }, "JUNIN", { ago: 6 * DAY, body: "Subi a correção do formulário, pode testar." });
  // Humanizador never spoke: its line is its role.
  talk({ type: "person", id: "u-1" }, "Bia Castro", {
    ago: 25 * DAY,
    body: "Oi, tudo certo por aí?",
    unread: worst ? 128 : 0,
  });
  talk({ type: "agent", id: KIARA }, "KIARA", { ago: 3 * DAY, body: "Respondi os três clientes de hoje." });
  talk({ type: "agent", id: MARK }, "MARK", {
    ago: 4 * DAY,
    body: "Roteiro do carrossel pronto para revisar.",
    unread: 2,
  });
  talk({ type: "agent", id: CHESS }, "CHESS", { ago: 8 * DAY, body: "Plano de dezembro revisado." });
  talk({ type: "person", id: "u-2" }, "Bruno Teixeira", {
    ago: 11 * DAY,
    body: "Você: te mando o orçamento amanhã cedo.",
  });
  talk({ type: "person", id: "u-3" }, "Ana Ribeiro", { ago: 17 * DAY, body: "Combinado, obrigada!" });
  const clients = { id: "f1", name: "Clientes", items: [`a:${KIARA}`, `c:${AURORA}`, `a:${SONY}`] };
  state.sidebarView = {
    agentSort: "recent",
    showAllAgents: false,
    pins:
      pins === "none"
        ? { agents: [], channels: [], people: [] }
        : pins === "many"
          ? {
              agents: [SONY, ROSA, JUNIN, HUMANIZADOR, ...extra.map((a) => a.id)],
              channels: [ORBITA, AURORA],
              people: ["u-1"],
            }
          : { agents: [SONY, ROSA, JUNIN, HUMANIZADOR], channels: [], people: ["u-1"] },
    hiddenAgents: [],
    folders: worst
      ? [
          clients,
          { id: "f2", name: "MARKETING PADARIA AURORA", items: [] },
          { id: "f3", name: "Financeiro e jurídico", items: [] },
          { id: "f4", name: "Pessoal", items: [] },
        ]
      : [clients, { id: "f2", name: "Vazia", items: [] }],
  };
  return state;
}

const go = async (state: State, path = `dm/agent/${KIARA}`) => {
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(10);
  return { ...r, state };
};
const click = (el: Element) => act(async () => fireEvent.click(el));
const side = () => screen().getByRole("navigation", { name: "Navegação do workspace" });
const all = (selector: string) => [...side().querySelectorAll<HTMLElement>(selector)];
/** The names the list shows, in order, with the hairline that closes the pinned as "—". */
const listed = () =>
  all(".lab-side__list--all > li").map((li) =>
    li.classList.contains("lab-side__sep") ? "—" : (li.querySelector(".lab-side__row-name")?.textContent ?? ""),
  );
const pinned = () => all(".lab-side__pin").map((a) => a.getAttribute("aria-label"));
const row = (name: string) => {
  const found = all(".lab-side__row").find((a) => a.querySelector(".lab-side__row-name")?.textContent === name);
  if (!found) throw new Error(`no row named ${name}`);
  return found;
};
const face = (label: string) => {
  const found = all(".lab-side__pin").find((a) => a.getAttribute("aria-label") === label);
  if (!found) throw new Error(`no pinned face named ${label}`);
  return found;
};
const pressMenu = async (button: Element) => {
  await act(async () => {
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.keyUp(button, { key: "Enter" });
  });
  await settle(3);
};
const items = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .map((i) => i.textContent);
const tab = (name: string | RegExp) => within(side()).getByRole("tab", { name });
const type = (value: string) =>
  act(async () => fireEvent.change(within(side()).getByRole("searchbox", { name: "Buscar" }), { target: { value } }));

describe("the workspace's line", () => {
  test("the switcher, one quiet + and the toggle; the + starts everything new, a category too", async () => {
    await go(scene());
    const top = side().querySelector(".lab-side__top") as HTMLElement;
    expect([...top.children].map((c) => c.getAttribute("aria-label"))).toEqual([
      "Menu do workspace Acme",
      "Novo",
      "Minimizar barra lateral",
    ]);
    // No list menu of its own any more: what it held is here and on the open category's tab.
    expect(within(side()).queryByRole("button", { name: "Opções da lista" })).toBeNull();
    await pressMenu(within(top).getByRole("button", { name: "Novo" }));
    expect(items(screen().getByRole("menu", { name: "Novo" }))).toEqual([
      "Nova mensagem",
      "Novo grupo",
      "Criar agente",
      "Nova categoria",
    ]);
  });
});

describe("the search, a glyph at the tabs' end", () => {
  test("it opens the field in the tabs' place and looks through every conversation, whatever tab was open", async () => {
    await go(scene());
    expect(within(side()).queryByRole("searchbox")).toBeNull();
    await click(tab("Clientes"));
    await settle(2);
    expect(listed()).toEqual(["Sony", "—", "Kiara", "Padaria Aurora"]);
    const glyph = within(side()).getByRole("button", { name: "Buscar" });
    expect(glyph.parentElement?.classList.contains("lab-side__tabs")).toBe(true);
    expect(glyph.parentElement?.lastElementChild).toBe(glyph);
    await click(glyph);
    await settle(2);
    const field = within(side()).getByRole("searchbox", { name: "Buscar" });
    expect(document.activeElement).toBe(field);
    expect(within(side()).queryByRole("tablist")).toBeNull();
    // The same button in the same place, now the way out.
    expect(glyph.getAttribute("aria-label")).toBe("Fechar");
    // Every conversation again, not the category's three; no strip and no Doug apart while a name is looked for.
    await type("ra");
    await settle(2);
    expect(listed()).toEqual(["Kiara", "Geral", "Bruno Teixeira", "Padaria Aurora"]);
    expect(side().querySelector(".lab-side__pins")).toBeNull();
    expect(side().querySelector(".lab-side__doug")).toBeNull();
  });

  test("Esc closes it, clears what was typed, gives the tab back and the focus to the glyph", async () => {
    await go(scene());
    await click(tab("Clientes"));
    await click(within(side()).getByRole("button", { name: "Buscar" }));
    await settle(2);
    await type("ra");
    await settle(2);
    await act(async () =>
      fireEvent.keyDown(within(side()).getByRole("searchbox", { name: "Buscar" }), { key: "Escape" }),
    );
    await settle(2);
    expect(within(side()).queryByRole("searchbox")).toBeNull();
    expect(tab("Clientes").getAttribute("aria-selected")).toBe("true");
    expect(listed()).toEqual(["Sony", "—", "Kiara", "Padaria Aurora"]);
    const glyph = within(side()).getByRole("button", { name: "Buscar" });
    expect(document.activeElement).toBe(glyph);
    // Opened again it is empty: nothing narrows the list out of sight.
    await click(glyph);
    await settle(2);
    expect((within(side()).getByRole("searchbox", { name: "Buscar" }) as HTMLInputElement).value).toBe("");
  });

  test("a name nobody has says so, and × brings the whole list back", async () => {
    await go(scene());
    await click(within(side()).getByRole("button", { name: "Buscar" }));
    await settle(2);
    await type("zzz");
    await settle(2);
    expect(listed()).toEqual([]);
    expect(side().querySelector(".lab-side__empty")?.textContent).toBe("Nenhuma conversa com esse nome.");
    await click(within(side()).getByRole("button", { name: "Fechar" }));
    await settle(2);
    expect(side().querySelector(".lab-side__empty")).toBeNull();
    expect(tab("Todas").getAttribute("aria-selected")).toBe("true");
    expect(pinned()).toHaveLength(5);
    expect(listed().length).toBeGreaterThan(5);
  });
});

describe("the tabs, words alone", () => {
  test("no line under them, the unread count a plain number, a category beside them", async () => {
    await go(scene());
    const tabs = within(side()).getByRole("tablist", { name: "Mostrar" });
    expect([...tabs.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual([
      "Todas",
      // The Doug, Mark and ORBITA.
      "Não lidas3",
      "Clientes",
      "Vazia",
    ]);
    expect(tabs.querySelector(".lab-side__tab-indicator")).toBeNull();
    const count = tab(/Não lidas/).querySelector(".lab-side__tab-count");
    expect(count?.textContent).toBe("3");
    expect(count?.classList.contains("ac-count")).toBe(false);
  });

  test("an open category has its own … at the tabs' end: Editar and Excluir, which goes back to Todas", async () => {
    const { state } = await go(scene());
    const options = () => within(side()).queryByRole("button", { name: "Opções de Clientes" });
    expect(options()).toBeNull();
    await click(tab("Clientes"));
    await settle(2);
    const more = options() as HTMLElement;
    expect(more.parentElement?.classList.contains("lab-side__tabs")).toBe(true);
    expect(more.nextElementSibling?.getAttribute("aria-label")).toBe("Buscar");
    await pressMenu(more);
    const menu = screen().getByRole("menu");
    expect(items(menu)).toEqual(["Editar categoria", "Excluir categoria"]);
    await click(within(menu).getByRole("menuitem", { name: "Excluir categoria" }));
    await settle(4);
    expect(state.sidebarView?.folders?.map((f) => f.name)).toEqual(["Vazia"]);
    expect(within(side()).queryByRole("tab", { name: "Clientes" })).toBeNull();
    expect(tab("Todas").getAttribute("aria-selected")).toBe("true");
    expect(options()).toBeNull();
  });

  test("a right click on a category's tab opens the same menu", async () => {
    await go(scene());
    await act(async () => fireEvent.contextMenu(tab("Clientes"), { clientX: 180, clientY: 90 }));
    await settle(3);
    const menu = screen().getByRole("menu");
    await click(within(menu).getByRole("menuitem", { name: "Editar categoria" }));
    await settle(3);
    expect(screen().getByRole("dialog", { name: "Editar categoria" })).toBeTruthy();
  });

  test("an empty category says so and keeps the button that fills it", async () => {
    await go(scene());
    await click(tab("Vazia"));
    await settle(2);
    expect(listed()).toEqual([]);
    expect(side().querySelector(".lab-side__empty")).toBeTruthy();
    await click(within(side()).getByRole("button", { name: "Editar categoria" }));
    await settle(3);
    expect(screen().getByRole("dialog", { name: "Editar categoria" })).toBeTruthy();
  });
});

describe("the Doug, a line as the rows under it", () => {
  test("its name, when and what it last said, and how much waits", async () => {
    await go(scene());
    const doug = side().querySelector(".lab-side__scroll > .lab-side__doug") as HTMLElement;
    expect(doug.getAttribute("href")).toEndWith(`/dm/agent/${LODI_ID}`);
    expect(doug.getAttribute("data-unread")).toBe("true");
    expect(doug.querySelector(".lab-side__doug-name")?.textContent).toBe("Doug");
    expect(doug.querySelector("time.lab-side__row-time")?.getAttribute("datetime")).toBeTruthy();
    expect(doug.querySelector(".lab-side__row-line")?.textContent).toBe("Pronto, deixei o resumo do dia no Drive.");
    expect(doug.querySelector(".lab-side__row-bottom > .lab-side__count")?.textContent).toBe("1");
  });

  test("with nothing said yet its line is its role", async () => {
    const state = scene();
    state.dms = state.dms.filter((d) => d.with.id !== LODI_ID);
    const doug = state.agents.find((a) => a.id === LODI_ID);
    if (doug) doug.role = "Braço direito";
    await go(state);
    const line = side().querySelector(".lab-side__doug .lab-side__row-line");
    expect(line?.textContent).toBe("Braço direito");
    expect(side().querySelector(".lab-side__doug time")).toBeNull();
    expect(side().querySelector(".lab-side__doug .lab-side__count")).toBeNull();
  });
});

describe("what I pinned, a strip of faces under the Doug", () => {
  test("out of the list, in the order I pinned them (agents, people, groups), names read as names", async () => {
    await go(scene());
    const strip = side().querySelector(".lab-side__doug")?.nextElementSibling as HTMLElement;
    expect(strip.matches("ul.lab-side__pins")).toBe(true);
    expect(strip.getAttribute("aria-label")).toBe("Fixadas");
    // "SONY" reads "Sony" here as everywhere (`shownName`).
    expect(pinned()).toEqual(["Sony", "Rosa", "Junin", "Humanizador", "Bia Castro"]);
    expect(face("Rosa").getAttribute("href")).toEndWith(`/dm/agent/${ROSA}`);
    expect(face("Bia Castro").getAttribute("href")).toEndWith("/dm/person/u-1");
    // One hairline closes it, then the rest by who spoke last: none of the pinned has a row of its own.
    expect(side().querySelector(".lab-side__pins ~ div.lab-side__sep")).toBeTruthy();
    // Drawn, never said: the one separator a screen reader hears in a sidebar is the edge that resizes it (rule 77).
    expect(
      within(side())
        .queryAllByRole("separator")
        .some((el) => el.matches(".lab-side__sep")),
    ).toBe(false);
    expect(listed()).toEqual([
      "ORBITA",
      "Kiara",
      "Mark",
      "Chess",
      "Geral",
      "Bruno Teixeira",
      "Padaria Aurora",
      "Ana Ribeiro",
      "Financeiro",
    ]);
  });

  test("a face says how much waits on its corner: in the accent when it calls me, quiet for a group that doesn't", async () => {
    await go(scene({ pins: "many" }));
    expect(pinned()).toEqual([
      "Sony · 3",
      "Rosa",
      "Junin",
      "Humanizador",
      ...Array.from({ length: 8 }, (_, i) => `Analista ${i + 1}`),
      "Bia Castro",
      "ORBITA · 43",
      "Padaria Aurora · 7",
    ]);
    const count = (label: string) => face(label).querySelector(".lab-side__face-count");
    expect(count("Sony · 3")?.textContent).toBe("3");
    expect(count("Sony · 3")?.classList.contains("lab-side__face-count--quiet")).toBe(false);
    expect(count("ORBITA · 43")?.classList.contains("lab-side__face-count--quiet")).toBe(false);
    expect(count("Padaria Aurora · 7")?.classList.contains("lab-side__face-count--quiet")).toBe(true);
    expect(count("Rosa")).toBeNull();
  });

  test("nothing pinned: the strip is there with no face, for a row to land on, and the list follows", async () => {
    await go(scene({ pins: "none" }));
    const strip = side().querySelector(".lab-side__doug")?.nextElementSibling as HTMLElement;
    expect(strip.matches("ul.lab-side__pins")).toBe(true);
    // Out of sight and out of the layout, its hairline with it (lab.css; `pinned-drag-css.test.ts` holds the rule).
    expect(strip.getAttribute("data-empty")).toBe("true");
    expect(strip.children.length).toBe(0);
    expect(pinned()).toEqual([]);
    expect(strip.nextElementSibling?.matches("div.lab-side__sep")).toBe(true);
    expect(strip.nextElementSibling?.nextElementSibling?.matches("ul.lab-side__list--all")).toBe(true);
    // One with faces says nothing of the kind.
    cleanup();
    await go(scene());
    expect(side().querySelector(".lab-side__pins")?.hasAttribute("data-empty")).toBe(false);
  });

  test("a right click offers Tirar do topo, and the conversation is a row of the list again", async () => {
    const { state } = await go(scene());
    await act(async () => fireEvent.contextMenu(face("Rosa"), { clientX: 150, clientY: 240 }));
    await settle(3);
    const menu = screen().getByRole("menu");
    expect(items(menu)).toEqual([
      "Tirar do topo",
      "Mover para a esquerda",
      "Mover para a direita",
      "Clientes",
      "Vazia",
      "Nova categoria",
    ]);
    await click(within(menu).getByRole("menuitem", { name: "Tirar do topo" }));
    await settle(4);
    expect(state.sidebarView?.pins?.agents).toEqual([SONY, JUNIN, HUMANIZADOR]);
    expect(pinned()).toEqual(["Sony", "Junin", "Humanizador", "Bia Castro"]);
    expect(listed()).toContain("Rosa");
  });

  test("the menu key opens it too, and a row's … pins it into the strip", async () => {
    const { state } = await go(scene());
    await act(async () => fireEvent.keyDown(face("Junin"), { key: "ContextMenu" }));
    await settle(3);
    expect(items(screen().getByRole("menu"))).toContain("Tirar do topo");
    await act(async () => fireEvent.keyDown(screen().getByRole("menu"), { key: "Escape" }));
    await settle(3);
    await pressMenu(within(side()).getByRole("button", { name: "Opções de Mark" }));
    await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Fixar no topo" }));
    await settle(4);
    // First of its kind, as on every list of pins (`togglePin`): where the person looks for what they just pinned.
    expect(state.sidebarView?.pins?.agents).toEqual([MARK, SONY, ROSA, JUNIN, HUMANIZADOR]);
    expect(pinned()).toEqual(["Mark · 2", "Sony", "Rosa", "Junin", "Humanizador", "Bia Castro"]);
    expect(listed()).not.toContain("Mark");
  });

  test("a finger held on a face opens its menu, and the tap that ends the hold opens nothing", async () => {
    const { router } = await go(scene());
    const before = router.state.location.pathname;
    const rosa = face("Rosa");
    const hold = (el: Element, moved = 0) =>
      act(async () => {
        fireEvent.pointerDown(el, { pointerType: "touch", clientX: 100, clientY: 240 });
        if (moved) fireEvent.pointerMove(el, { pointerType: "touch", clientX: 100, clientY: 240 + moved });
        await new Promise((r) => setTimeout(r, TIP_HOLD_MS + 80));
      });
    // A finger that moved is scrolling the list: no menu.
    await hold(rosa, 24);
    await settle(2);
    expect(screen().queryByRole("menu")).toBeNull();
    await act(async () => {
      fireEvent.pointerUp(rosa, { pointerType: "touch" });
    });
    await hold(rosa);
    await settle(3);
    expect(items(screen().getByRole("menu"))).toContain("Tirar do topo");
    await act(async () => {
      fireEvent.pointerUp(rosa, { pointerType: "touch" });
      fireEvent.click(rosa);
    });
    await settle(4);
    expect(router.state.location.pathname).toBe(before);
    // The next tap is a tap again.
    await act(async () => fireEvent.keyDown(screen().getByRole("menu"), { key: "Escape" }));
    await settle(3);
    await act(async () => {
      fireEvent.pointerDown(rosa, { pointerType: "touch", clientX: 100, clientY: 240 });
      fireEvent.pointerUp(rosa, { pointerType: "touch" });
      fireEvent.click(rosa);
    });
    await settle(6);
    expect(router.state.location.pathname).toEndWith(`/dm/agent/${ROSA}`);
  });

  test("the arrows, Home and End move between the faces", async () => {
    await go(scene());
    const faces = all(".lab-side__pin");
    const press = (key: string) => act(async () => fireEvent.keyDown(document.activeElement as Element, { key }));
    await act(async () => faces[0]?.focus());
    await press("ArrowRight");
    expect(document.activeElement).toBe(faces[1] as HTMLElement);
    await press("End");
    expect(document.activeElement).toBe(faces[4] as HTMLElement);
    await press("ArrowRight");
    expect(document.activeElement).toBe(faces[4] as HTMLElement);
    await press("Home");
    expect(document.activeElement).toBe(faces[0] as HTMLElement);
    await press("ArrowLeft");
    expect(document.activeElement).toBe(faces[0] as HTMLElement);
  });

  test("wherever a name is looked for they are rows again, on top, closed by one hairline", async () => {
    await go(scene({ pins: "many" }));
    await click(tab(/Não lidas/));
    await settle(2);
    expect(side().querySelector(".lab-side__pins")).toBeNull();
    // On Não lidas the Doug is a row as any other: nothing stands apart there. A row says its name, so the pinned
    // follow the list's own rule here (who spoke last), not the places their faces keep in the strip.
    expect(side().querySelector(".lab-side__doug")).toBeNull();
    expect(listed()).toEqual(["ORBITA", "Sony", "Padaria Aurora", "—", "Doug", "Mark"]);
    for (const a of all(".lab-side__row")) expect(a.getAttribute("data-unread")).toBe("true");
    // Only pinned ones left: nothing follows, so no hairline.
    await click(tab("Todas"));
    await click(within(side()).getByRole("button", { name: "Buscar" }));
    await settle(2);
    await type("son");
    await settle(2);
    expect(listed()).toEqual(["Sony"]);
  });
});

describe("the pinned faces, moved by hand and by their menu", () => {
  /*
   * The page's part of `side-drag.ts` (its own glides and frames are `side-drag.test.ts`'s): the sidebar laid out by
   * hand (`side-layout.ts`), with reduced motion so a face let go lands at once.
   */
  const byHand = () => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = ((query: string) =>
      query.includes("prefers-reduced-motion")
        ? ({
            matches: true,
            media: query,
            onchange: null,
            addEventListener: () => {},
            removeEventListener: () => {},
            addListener: () => {},
            removeListener: () => {},
            dispatchEvent: () => false,
          } as unknown as MediaQueryList)
        : real(query)) as typeof window.matchMedia;
    undo.push(laySide(), () => {
      window.matchMedia = real;
    });
  };
  type Point = { x: number; y: number };
  /** A row's face on the screen: the list starts under the strip's lines and its hairline. */
  const rowFace = (name: string, lines: number): Point => {
    const top = SIDE.stripTop + (lines ? SIDE.padTop + lines * SIDE.stepY - SIDE.rowGap + SIDE.padFoot + SIDE.sep : 0);
    return { x: SIDE.pad + SIDE.face / 2, y: top + listed().indexOf(name) * (SIDE.row + SIDE.listGap) + 8 + 22 };
  };
  const take = (el: Element, from: Point, to: Point) =>
    act(async () => {
      el.dispatchEvent(pointerEvent("pointerdown", from.x, from.y));
      document.dispatchEvent(pointerEvent("pointermove", from.x, from.y - 6));
      document.dispatchEvent(pointerEvent("pointermove", to.x, to.y));
      // A frame: what letting go here would do is shown.
      await new Promise((done) => setTimeout(done, 40));
    });
  const letGo = async (at: Point) => {
    await act(async () => {
      document.dispatchEvent(pointerEvent("pointerup", at.x, at.y));
    });
    await settle(4);
  };
  const dragTo = async (el: Element, from: Point, to: Point) => {
    await take(el, from, to);
    await letGo(to);
  };
  /** What a drag puts on the page. */
  const held = () => ({
    body: document.body.classList.contains("lab-side-dragging"),
    marks: document.querySelectorAll(
      "[data-drag], [data-lines], [data-slot], [data-lifted], [data-leaving], [data-going]",
    ).length,
    moved: all(".lab-side__pins, .lab-side__pins > li, .lab-side__item, .lab-side__face").filter(
      (el) => el.style.transform || el.style.height,
    ).length,
    said: [...document.querySelectorAll(".lab-rail-label[data-shown]")].map((el) => el.textContent),
  });
  const NOTHING = { body: false, marks: 0, moved: 0, said: [] };
  const key = (k: string) => `${k.charAt(0)}:${k.slice(2)}`;

  test("the menu moves a face one place to the left or to the right, and the strip's order is saved", async () => {
    const { state } = await go(scene());
    const pick = async (label: string, item: string) => {
      await act(async () => fireEvent.contextMenu(face(label), { clientX: 150, clientY: 240 }));
      await settle(3);
      await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: item }));
      await settle(4);
    };
    await pick("Rosa", "Mover para a direita");
    expect(pinned()).toEqual(["Sony", "Junin", "Rosa", "Humanizador", "Bia Castro"]);
    // Every face has a place of its own from then on, each list in the strip's order.
    expect(state.sidebarView?.pinOrder).toEqual(
      [`a:${SONY}`, `a:${JUNIN}`, `a:${ROSA}`, `a:${HUMANIZADOR}`, "p:u-1"].map(key),
    );
    expect(state.sidebarView?.pins).toEqual({
      agents: [SONY, JUNIN, ROSA, HUMANIZADOR],
      channels: [],
      people: ["u-1"],
    });
    // The order is free across kinds: a person before an agent.
    await pick("Bia Castro", "Mover para a esquerda");
    expect(pinned()).toEqual(["Sony", "Junin", "Rosa", "Bia Castro", "Humanizador"]);
    expect(state.sidebarView?.pinOrder).toEqual(
      [`a:${SONY}`, `a:${JUNIN}`, `a:${ROSA}`, "p:u-1", `a:${HUMANIZADOR}`].map(key),
    );
    await pick("Bia Castro", "Mover para a esquerda");
    expect(pinned()).toEqual(["Sony", "Junin", "Bia Castro", "Rosa", "Humanizador"]);
  });

  test("by the keys alone: the menu key on a face, a move, and the keys are still on it for the next", async () => {
    await go(scene());
    /** The menu of whatever the keys are on, opened by the menu key, and what is chosen there with Enter. */
    const menuKey = async () => {
      const on = document.activeElement as HTMLElement;
      await act(async () => fireEvent.keyDown(on, { key: "ContextMenu" }));
      await settle(3);
      return screen().getByRole("menu");
    };
    const choose = async (item: string) => {
      const menu = await menuKey();
      // The open menu has the keys, as every menu does.
      expect(menu.contains(document.activeElement)).toBe(true);
      await act(async () => fireEvent.keyDown(within(menu).getByRole("menuitem", { name: item }), { key: "Enter" }));
      await settle(4);
      expect(screen().queryByRole("menu")).toBeNull();
    };
    await act(async () => face("Rosa").focus());
    // The menu had the keys: closed, it gives them back to the face it was opened on, whichever way the face went
    // (to the right the page moves the face's own element, to the left its neighbour's).
    await choose("Mover para a direita");
    expect(pinned()).toEqual(["Sony", "Junin", "Rosa", "Humanizador", "Bia Castro"]);
    expect(document.activeElement).toBe(face("Rosa"));
    await choose("Mover para a direita");
    expect(pinned()).toEqual(["Sony", "Junin", "Humanizador", "Rosa", "Bia Castro"]);
    expect(document.activeElement).toBe(face("Rosa"));
    await choose("Mover para a esquerda");
    expect(pinned()).toEqual(["Sony", "Junin", "Rosa", "Humanizador", "Bia Castro"]);
    expect(document.activeElement).toBe(face("Rosa"));
    // Closed with Esc, with nothing chosen: back on the face too, and the arrows walk the strip from it.
    const menu = await menuKey();
    await act(async () => fireEvent.keyDown(menu, { key: "Escape" }));
    await settle(3);
    expect(screen().queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(face("Rosa"));
    await act(async () => fireEvent.keyDown(face("Rosa"), { key: "ArrowRight" }));
    expect(document.activeElement).toBe(face("Humanizador"));
    // Taken off the pinned from its menu, the face is gone: the keys are given to nothing that isn't there.
    await choose("Tirar do topo");
    expect(pinned()).toEqual(["Sony", "Junin", "Rosa", "Bia Castro"]);
    expect(all(".lab-side__pin").includes(document.activeElement as HTMLElement)).toBe(false);
  });

  test("the first has nowhere to the left, the last nowhere to the right, and one face alone has no moves", async () => {
    await go(scene());
    const menuOf = async (label: string) => {
      await act(async () => fireEvent.contextMenu(face(label), { clientX: 150, clientY: 240 }));
      await settle(3);
      return screen().getByRole("menu");
    };
    const off = (menu: HTMLElement, name: string) =>
      within(menu).getByRole("menuitem", { name }).getAttribute("aria-disabled");
    let menu = await menuOf("Sony");
    expect(off(menu, "Mover para a esquerda")).toBe("true");
    expect(off(menu, "Mover para a direita")).not.toBe("true");
    await act(async () => fireEvent.keyDown(menu, { key: "Escape" }));
    await settle(3);
    menu = await menuOf("Bia Castro");
    expect(off(menu, "Mover para a esquerda")).not.toBe("true");
    expect(off(menu, "Mover para a direita")).toBe("true");
    await act(async () => fireEvent.keyDown(menu, { key: "Escape" }));
    await settle(3);
    // A row of the list has none of it: its place is who spoke last.
    await pressMenu(within(side()).getByRole("button", { name: "Opções de Mark" }));
    expect(items(screen().getByRole("menu")).filter((i) => i?.startsWith("Mover para a "))).toEqual([]);
    cleanup();
    const one = scene();
    if (one.sidebarView) one.sidebarView.pins = { agents: [SONY], channels: [], people: [] };
    await go(one);
    expect(items(await menuOf("Sony"))).toEqual([
      "Tirar do topo",
      "Clientes",
      "Vazia",
      "Nova categoria",
      "Tirar de Clientes",
    ]);
  });

  test("a face dragged along the strip is saved where it is let go, an agent or a person alike", async () => {
    const { state } = await go(scene());
    byHand();
    await dragTo(face("Sony"), placeMiddle(0), placeMiddle(3));
    expect(pinned()).toEqual(["Rosa", "Junin", "Humanizador", "Sony", "Bia Castro"]);
    expect(state.sidebarView?.pinOrder).toEqual(
      [`a:${ROSA}`, `a:${JUNIN}`, `a:${HUMANIZADOR}`, `a:${SONY}`, "p:u-1"].map(key),
    );
    // The hand's arrangement gave way to the page's the moment it showed it: nothing of the drag is left.
    expect(held()).toEqual(NOTHING);
    await dragTo(face("Bia Castro"), placeMiddle(4), placeMiddle(0));
    expect(pinned()).toEqual(["Bia Castro", "Rosa", "Junin", "Humanizador", "Sony"]);
    expect(state.sidebarView?.pins).toEqual({
      agents: [ROSA, JUNIN, HUMANIZADOR, SONY],
      channels: [],
      people: ["u-1"],
    });
    expect(held()).toEqual(NOTHING);
    // Let go on its own place: nothing is sent.
    const sent = JSON.stringify(state.sidebarView);
    await dragTo(face("Rosa"), placeMiddle(1), { x: placeMiddle(1).x + 9, y: placeMiddle(1).y + 5 });
    expect(JSON.stringify(state.sidebarView)).toBe(sent);
    expect(held()).toEqual(NOTHING);
  });

  test("a face dragged down onto the list is taken off the pinned, and is a row again", async () => {
    const { state } = await go(scene());
    byHand();
    await take(face("Rosa"), placeMiddle(1), { x: 84, y: 300 });
    // Held over the list: the label under it says what letting go does.
    expect(held().said).toEqual(["Tirar do topo"]);
    await letGo({ x: 84, y: 300 });
    expect(state.sidebarView?.pins?.agents).toEqual([SONY, JUNIN, HUMANIZADOR]);
    // A strip nobody arranged stays that way.
    expect(state.sidebarView?.pinOrder ?? []).toEqual([]);
    expect(pinned()).toEqual(["Sony", "Junin", "Humanizador", "Bia Castro"]);
    expect(listed()).toContain("Rosa");
    expect(held()).toEqual(NOTHING);
  });

  test("a conversation's row dragged up is pinned at the place it is let go, up to its kind's limit", async () => {
    const { state } = await go(scene());
    byHand();
    await take(row("Mark"), rowFace("Mark", 1), placeMiddle(1));
    expect(held().said).toEqual(["Fixar no topo"]);
    await letGo(placeMiddle(1));
    expect(pinned()).toEqual(["Sony", "Mark · 2", "Rosa", "Junin", "Humanizador", "Bia Castro"]);
    expect(state.sidebarView?.pins?.agents).toEqual([SONY, MARK, ROSA, JUNIN, HUMANIZADOR]);
    expect(listed()).not.toContain("Mark");
    expect(held()).toEqual(NOTHING);

    // Five agents now: a sixth is refused, said under the held face, and letting go changes nothing.
    const sent = JSON.stringify(state.sidebarView);
    await take(row("Kiara"), rowFace("Kiara", 2), placeMiddle(2));
    expect(held().said).toEqual(["Você já fixou 5 agentes. Tire um do topo para fixar este."]);
    await letGo(placeMiddle(2));
    expect(JSON.stringify(state.sidebarView)).toBe(sent);
    expect(listed()).toContain("Kiara");
    expect(held()).toEqual(NOTHING);

    // A group has its own five: it goes in, first.
    await dragTo(row("ORBITA"), rowFace("ORBITA", 2), placeMiddle(0));
    expect(pinned()).toEqual(["ORBITA · 43", "Sony", "Mark · 2", "Rosa", "Junin", "Humanizador", "Bia Castro"]);
    expect(state.sidebarView?.pins?.channels).toEqual([ORBITA]);
    expect(held()).toEqual(NOTHING);
  });

  test("with nothing pinned a row dragged to the top of the list is the first face", async () => {
    const { state } = await go(scene({ pins: "none" }));
    byHand();
    const strip = side().querySelector(".lab-side__pins") as HTMLElement;
    await dragTo(row("Rosa"), rowFace("Rosa", 0), { x: 84, y: 100 });
    expect(pinned()).toEqual(["Rosa"]);
    expect(state.sidebarView?.pins).toEqual({ agents: [ROSA], channels: [], people: [] });
    expect(strip.hasAttribute("data-empty")).toBe(false);
    expect(listed()).not.toContain("Rosa");
    expect(held()).toEqual(NOTHING);
  });

  test("a click is still a click, Esc puts a held face back, and the release after it opens nothing", async () => {
    const { state, router } = await go(scene());
    byHand();
    const sent = JSON.stringify(state.sidebarView);
    const before = router.state.location.pathname;
    await take(face("Sony"), placeMiddle(0), placeMiddle(3));
    expect(held().body).toBe(true);
    await act(async () => {
      fireEvent.keyDown(document.body, { key: "Escape" });
    });
    expect(held()).toEqual(NOTHING);
    await act(async () => {
      document.dispatchEvent(pointerEvent("pointerup", placeMiddle(3).x, placeMiddle(3).y));
      fireEvent.click(face("Humanizador"));
    });
    await settle(6);
    expect(router.state.location.pathname).toBe(before);
    expect(JSON.stringify(state.sidebarView)).toBe(sent);
    expect(pinned()).toEqual(["Sony", "Rosa", "Junin", "Humanizador", "Bia Castro"]);
    // A press let go where it was is a click: the conversation opens.
    await act(async () => {
      const sony = face("Sony");
      sony.dispatchEvent(pointerEvent("pointerdown", 34, 150));
      document.dispatchEvent(pointerEvent("pointerup", 35, 151));
      fireEvent.click(sony);
    });
    await settle(6);
    expect(router.state.location.pathname).toEndWith(`/dm/agent/${SONY}`);
    expect(held()).toEqual(NOTHING);
  });

  test("only on Todas at rest: on another tab, or while a name is looked for, a row is not taken", async () => {
    await go(scene());
    byHand();
    await click(tab(/Não lidas/));
    await settle(2);
    await take(row("Mark"), { x: 150, y: 300 }, { x: 150, y: 150 });
    expect(held()).toEqual(NOTHING);
    await letGo({ x: 150, y: 150 });
    await click(tab("Todas"));
    await click(within(side()).getByRole("button", { name: "Buscar" }));
    await settle(2);
    await type("ma");
    await settle(2);
    await take(row("Mark"), { x: 150, y: 300 }, { x: 150, y: 150 });
    expect(held()).toEqual(NOTHING);
    await letGo({ x: 150, y: 150 });
  });
});

describe("a row: its face, its name and time, one line and its count", () => {
  test("no role tag, no pin mark, and a dot only on a person who is around", async () => {
    await go(scene({ pins: "none" }));
    // An agent's name in capitals reads as a name, with nothing beside it but its time.
    const sony = row("Sony");
    expect([...(sony.querySelector(".lab-side__row-top")?.children ?? [])].map((c) => c.className)).toEqual([
      "lab-side__row-name",
      "lab-side__row-time",
    ]);
    expect(side().querySelector(".lab-side__row-tag")).toBeNull();
    for (const a of all(".lab-side__row")) expect(a.querySelector(".ac-icon")).toBeNull();
    // An agent's bot shows its own state: no dot. A person's shows while they are around, never for being away.
    expect(sony.querySelector(".ac-avatar__badge")).toBeNull();
    expect(row("Bruno Teixeira").querySelector(".ac-avatar__badge")).toBeTruthy();
    expect(row("Ana Ribeiro").querySelector(".ac-avatar__badge")).toBeNull();
    // With nothing said yet an agent's line is its role, whole.
    const quiet = row("Humanizador");
    expect(quiet.querySelector(".lab-side__row-line")?.textContent).toBe("Última camada de texto");
    expect(quiet.querySelector("time")).toBeNull();
  });

  test("the open conversation's header says the name as its row does", async () => {
    await go(scene({ pins: "none" }));
    // "KIARA" is stored in capitals: the row and the header beside it both read "Kiara".
    expect(row("Kiara").classList.contains("active")).toBe(true);
    expect(document.querySelector(".lab-head__name")?.textContent).toBe("Kiara");
  });

  test("how much waits ends the line: in the accent when it calls me, quiet for a group that doesn't", async () => {
    await go(scene({ worst: true, pins: "none" }));
    const count = (name: string) => row(name).querySelector(".lab-side__row-bottom > .lab-side__count");
    expect(row("Mark Antônio De Oliveira Filho").getAttribute("data-unread")).toBe("true");
    expect(count("Mark Antônio De Oliveira Filho")?.textContent).toBe("2");
    expect(count("Mark Antônio De Oliveira Filho")?.classList.contains("lab-side__count--quiet")).toBe(false);
    // Past the cap a count stays three glyphs wide.
    expect(count("ORBITA")?.textContent).toBe("99+");
    expect(count("Bia Castro")?.textContent).toBe("99+");
    expect(count("ORBITA")?.classList.contains("lab-side__count--quiet")).toBe(false);
    expect(count("Padaria Aurora")?.textContent).toBe("7");
    expect(count("Padaria Aurora")?.classList.contains("lab-side__count--quiet")).toBe(true);
    expect(count("Chess")).toBeNull();
    // No count on a row's face: that is the strip's and the rail's.
    expect(side().querySelector(".lab-side__row .lab-side__face-count")).toBeNull();
  });
});

// The geometry check lays these screens out at every width it measures (`scripts/geometry`).
describe("the worst case", () => {
  test("long names, four categories, counts past the cap and five pinned", async () => {
    await go(scene({ worst: true }));
    expect(side().querySelector(".lab-side__org-name")?.textContent).toBe(
      "Acme Produções Audiovisuais e Marketing Digital do Brasil Ltda",
    );
    expect(pinned()).toEqual(["Sony · 3", "Rosa", "Junin", "Humanizador", "Bia Castro · 99+"]);
    expect(all('.lab-side__tablist [role="tab"]').map((t) => t.textContent)).toEqual([
      "Todas",
      "Não lidas6",
      "Clientes",
      "MARKETING PADARIA AURORA",
      "Financeiro e jurídico",
      "Pessoal",
    ]);
    expect(listed()).toContain("Bruno Teixeira de Albuquerque Cavalcanti");
  });

  test("fifteen pinned: three lines of faces, each with its place", async () => {
    await go(scene({ pins: "many" }));
    expect(pinned()).toHaveLength(15);
    expect(listed()).not.toContain("Sony");
  });

  test("the search open on the worst case, and a category of it", async () => {
    await go(scene({ worst: true }));
    await click(tab("MARKETING PADARIA AURORA"));
    await settle(2);
    expect(tab("MARKETING PADARIA AURORA").getAttribute("aria-selected")).toBe("true");
    expect(within(side()).getByRole("button", { name: "Opções de MARKETING PADARIA AURORA" })).toBeTruthy();
    await click(within(side()).getByRole("button", { name: "Buscar" }));
    await settle(2);
    await type("a");
    await settle(2);
    expect(listed().length).toBeGreaterThan(6);
  });
});

describe("collapsed, a column of faces", () => {
  test("in the strip's order: the Doug, what I pinned as I pinned it, then the rest by who spoke last", async () => {
    localStorage.setItem(STORAGE_KEYS.sidebarCollapsed, "1");
    loadSidebarState();
    await go(scene(), `dm/agent/${ROSA}`);
    expect(side().classList.contains("lab-side--rail")).toBe(true);
    expect(all(".lab-side__rail-face").map((a) => a.getAttribute("aria-label"))).toEqual([
      "Doug · 1",
      "Sony",
      "Rosa",
      "Junin",
      "Humanizador",
      "Bia Castro",
      "ORBITA · 43",
      "Kiara",
      "Mark · 2",
      "Chess",
      "Geral",
      "Bruno Teixeira",
      "Padaria Aurora",
      "Ana Ribeiro",
      "Financeiro",
    ]);
    // The Doug apart from the rest, as on the list.
    expect(side().querySelector(".lab-side__rail-list > li:nth-child(2)")?.className).toBe("lab-side__rail-divider");
    expect(side().querySelector(".lab-side__rail-face .lab-side__face-count")?.textContent).toBe("1");
  });

  test("a name is said once: what the rail's own label names takes no tip of the kit's over it", async () => {
    // The rail's label says a button's or a face's name at once, beside it. The kit's tip (`installTitleTips`) would
    // say it again half a second later, and at once under the keys: `data-no-tip` keeps it away (ui-polish rule 72).
    const twice = () =>
      [...document.querySelectorAll("[data-rail-label]:not([data-no-tip])")].map((el) => el.getAttribute("aria-label"));
    const named = () => document.querySelectorAll("[data-rail-label]").length;
    await go(scene());
    // The strip's faces and the rail of pages.
    expect(all(".lab-side__pin[data-rail-label]").length).toBe(5);
    expect(document.querySelectorAll(".lab-rail [data-rail-label]").length).toBeGreaterThan(3);
    expect(twice()).toEqual([]);
    cleanup();
    localStorage.setItem(STORAGE_KEYS.sidebarCollapsed, "1");
    loadSidebarState();
    await go(scene(), `dm/agent/${ROSA}`);
    // Collapsed: every face of the column, the button that opens it again and the "+".
    expect(all(".lab-side__rail-face[data-rail-label]").length).toBe(15);
    expect(named()).toBeGreaterThan(20);
    expect(twice()).toEqual([]);
  });
});

describe("the drawer of a narrow desktop window", () => {
  test("the same sidebar, opened by the title bar's button, with the pages under it", async () => {
    onNarrowDesktop();
    // The sidebar's worst case under the workspace's usual name: the title bar over it is the desktop app's own piece,
    // with its own tests.
    const state = scene({ worst: true });
    const org = state.me?.organizations[0];
    if (org) org.name = "Acme";
    await go(state);
    await click(document.querySelector(".nav-toggle[aria-controls]") as HTMLElement);
    await settle(8);
    expect(side().getAttribute("data-open")).toBe("true");
    expect(pinned()).toHaveLength(5);
    expect(within(side()).getByRole("button", { name: "Buscar" })).toBeTruthy();
    expect(side().querySelector("nav.lab-rail")).toBeTruthy();
  });
});
