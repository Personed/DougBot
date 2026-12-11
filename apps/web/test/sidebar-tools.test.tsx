import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { ApiError } from "@talos/client";
import { act, cleanup, createEvent, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { notification } from "./fakes/notifications";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

type State = ReturnType<typeof seedState>;
const go = async (state: State = seedState()) => {
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(8);
  return state;
};
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(3);
};
// The page behind an open dialog is hidden from roles: the sidebar by its element.
const nav = () => document.getElementById("app-nav") as HTMLElement;
const rows = () =>
  [
    ...nav().querySelectorAll(
      ".sidebar__tools > a.sidebar__item:not(.sidebar__dock-settings, .sidebar__nav-settings) .sidebar__item-label",
    ),
  ].map((l) => l.textContent);
/** The tools in the rows on top, in order (the grid has them all), under Início, which always heads them. */
const listed = () => rows().slice(1);
/**
 * The redesign (docs/adr/doug-0055-redesign-vidro.md): the full sidebar has the five places; the tools' rows, in the
 * person's order, are the collapsed rail's. These tests read them there.
 */
const toRail = async () => {
  const collapse = within(nav()).queryByRole("button", { name: "Minimizar barra lateral" });
  if (collapse) await click(collapse);
};
/**
 * Every tool, as Ferramentas shows them (docs/adr/doug-0055-redesign-vidro.md: the old grid beside Go to… became that
 * place): its tiles' ids in order, read from the full sidebar's Ferramentas.
 */
const openTools = async () => {
  const expand = within(nav()).queryByRole("button", { name: "Expandir barra lateral" });
  if (expand) await click(expand);
  await click(within(nav()).getByRole("link", { name: /^Ferramentas/ }));
  await settle(6);
  return [...document.querySelectorAll<HTMLElement>(".tools-tile")];
};
const tileIds = (tiles: HTMLElement[]) => tiles.map((t) => t.dataset.tool);
const openSetup = async () => {
  // Personalizar is in the rail's More (docs/adr/doug-0055-redesign-vidro.md: the grid became Ferramentas).
  await toRail();
  await click(nav().querySelector(".sidebar__more") as HTMLElement);
  await click(screen().getByRole("button", { name: "Personalizar a barra lateral" }));
  return screen().getByRole("dialog", { name: "Personalizar a barra lateral" });
};
const choose = (dialog: HTMLElement, tool: string, place: string) =>
  click(within(within(dialog).getByRole("radiogroup", { name: tool })).getByRole("radio", { name: place }));
const chosen = (dialog: HTMLElement, tool: string) =>
  within(within(dialog).getByRole("radiogroup", { name: tool }))
    .getAllByRole("radio")
    .find((r) => r.getAttribute("aria-checked") === "true")?.textContent;
/** What each choice sent: the tool and its place (null: back on its default), or `{}` for Restaurar o padrão. */
const sent = (state: State) =>
  state.calls
    .filter((c) => c.method === "orgs.setSidebarItem" || c.method === "orgs.setSidebarItems")
    .map((c) => c.args.slice(1));
const noneWaiting = () => {
  const state = seedState();
  for (const a of state.approvals) a.status = "approved";
  for (const p of state.proposals) p.status = "accepted";
  return state;
};

describe("the bell", () => {
  test("beside me at the foot, how many are unread in the sidebar's red count", async () => {
    await go(
      seedState({
        notifications: [notification({ id: "n1", kind: "mention" }), notification({ id: "n2", kind: "dm" })],
      }),
    );
    const bell = within(nav()).getByRole("link", { name: "2 notificações não lidas" });
    expect(bell.getAttribute("href")).toBe(`/org/${ORG_ID}/notifications`);
    // At the foot beside me while something is unread (docs/adr/doug-0055-redesign-vidro.md).
    expect(bell.closest(".sidebar__person")).toBeTruthy();
    expect(bell.textContent).toBe("2");
    // Unread calls on me: red like a mention's count, not a neutral count of things.
    expect(bell.querySelector(".ac-count")?.classList.contains("sidebar__unread")).toBe(true);
    expect(listed()).not.toContain("Notificações");
  });

  test("more than 99 unread: the count on the bell's corner says 99+, its name says how many", async () => {
    await go(
      seedState({ notifications: Array.from({ length: 120 }, (_, i) => notification({ id: `n${i}`, kind: "dm" })) }),
    );
    expect(within(nav()).getByRole("link", { name: "120 notificações não lidas" }).textContent).toBe("99+");
  });

  test("nothing unread: no bell; Notificações is a tile of Ferramentas", async () => {
    await go();
    expect(within(nav()).queryByRole("link", { name: "Notificações" })).toBeNull();
    expect(within(nav()).getByRole("link", { name: "Ferramentas" })).toBeTruthy();
  });
});

// The workspace's rail no longer lists the tools (the owner, 24 November 2026, a Grok-like rail: Início and the
// toggle on top, agents and groups, Agora, the bell and the avatar at the foot); every tool is a tile of Ferramentas.
// These read the tools' rows and their Personalizar in that rail, so they wait until the tools have a place there again.
describe.skip("the tools on top", () => {
  test("each tool row shows its own grip, saying what it moves; a click on it opens nothing; Início carries the section's", async () => {
    const { router } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
    await settle(8);
    // The full sidebar's top is the five places: no tool row there.
    expect(nav().querySelector(".sidebar__top .places")).not.toBeNull();
    expect(
      within(nav().querySelector(".sidebar__top") as HTMLElement).queryByRole("link", { name: "Tarefas" }),
    ).toBeNull();
    await toRail();
    const before = router.state.location.pathname;
    const tasks = within(nav()).getByRole("link", { name: "Tarefas" });
    const grip = tasks.querySelector(".sidebar__tool-grip") as HTMLElement;
    expect(grip.getAttribute("title")).toBe("Arraste para mover Tarefas");
    await click(grip);
    expect(router.state.location.pathname).toBe(before);
    const home = within(nav()).getByRole("link", { name: "Início" });
    expect(home.querySelector(".sidebar__tool-grip")).toBeNull();
    expect(home.getAttribute("draggable")).toBeNull();
    await click(within(nav()).getByRole("button", { name: "Expandir barra lateral" }));
  });

  test("a row says its name on hover only where its words are hidden: the rail", async () => {
    await go();
    const row = (name: string) => within(nav()).getByRole("link", { name });
    // The full sidebar shows the places by name, with no tip.
    expect(row("Conversas").getAttribute("title")).toBeNull();
    await click(within(nav()).getByRole("button", { name: "Minimizar barra lateral" }));
    expect(row("Tarefas").getAttribute("title")).toBe("Tarefas");
    expect(row("Início").getAttribute("title")).toBe("Início");
    await click(within(nav()).getByRole("button", { name: "Expandir barra lateral" }));
  });

  test("by default Início, Tarefas and Quadros, Esperando você while something waits; Ferramentas holds every tool", async () => {
    await go();
    await toRail();
    expect(rows()).toEqual(["Início", "Esperando você", "Tarefas", "Quadros"]);
    const tiles = await openTools();
    expect(tileIds(tiles)).toEqual(expect.arrayContaining(["issues", "routines", "drive", "calendar", "dashboards"]));
    expect(tiles.find((t) => t.dataset.tool === "dashboards")?.getAttribute("href")).toBe(`/org/${ORG_ID}/dashboards`);
    // Personalizar stays in the rail's More.
    await toRail();
    await click(nav().querySelector(".sidebar__more") as HTMLElement);
    expect(screen().getByRole("button", { name: "Personalizar a barra lateral" })).toBeTruthy();
    cleanup();
    await go(noneWaiting());
    await toRail();
    expect(listed()).toEqual(["Tarefas", "Quadros"]);
  });

  test("Personalizar: each choice moves the tool at once and is saved for me; Restaurar o padrão undoes them", async () => {
    const state = await go(noneWaiting());
    const dialog = await openSetup();
    expect(chosen(dialog, "Wiki")).toBe("Em Mais");
    expect(chosen(dialog, "Propostas de melhoria")).toBe("Em Mais");
    expect(chosen(dialog, "Esperando você")).toBe("Quando tiver algo");
    // Only a tool with a count can wait until there's something.
    const offered = (tool: string) =>
      within(within(dialog).getByRole("radiogroup", { name: tool }))
        .getAllByRole("radio")
        .map((r) => r.textContent);
    expect(offered("Propostas de melhoria")).toEqual(["Sempre", "Em Mais", "Quando tiver algo"]);
    expect(offered("Wiki")).toEqual(["Sempre", "Em Mais"]);
    const reset = within(dialog).getByRole("button", { name: "Restaurar o padrão" }) as HTMLButtonElement;
    expect(reset.disabled).toBe(true);

    await choose(dialog, "Wiki", "Sempre");
    expect(listed()).toEqual(["Tarefas", "Quadros", "Wiki"]);
    await choose(dialog, "Drive", "Sempre");
    await choose(dialog, "Esperando você", "Sempre");
    // Propostas with nothing waiting for me: in the grid until something does.
    await choose(dialog, "Propostas de melhoria", "Quando tiver algo");
    expect(listed()).toEqual(["Esperando você", "Tarefas", "Quadros", "Wiki", "Drive"]);
    // One tool each time: what another device chose meanwhile stays.
    expect(sent(state)).toEqual([
      ["wiki", "always"],
      ["drive", "always"],
      ["waiting", "always"],
      ["proposals", "auto"],
    ]);
    expect(state.sidebarItems).toEqual({ wiki: "always", drive: "always", waiting: "always", proposals: "auto" });
    // Back on its default: the tool leaves the saved choices.
    await choose(dialog, "Propostas de melhoria", "Em Mais");
    expect(sent(state).at(-1)).toEqual(["proposals", null]);
    expect(state.sidebarItems).toEqual({ wiki: "always", drive: "always", waiting: "always" });
    // Back on its default: the tool leaves the saved choices.
    await choose(dialog, "Wiki", "Em Mais");
    expect(sent(state).at(-1)).toEqual(["wiki", null]);
    expect(state.sidebarItems).toEqual({ drive: "always", waiting: "always" });

    expect(reset.disabled).toBe(false);
    await click(reset);
    expect(listed()).toEqual(["Tarefas", "Quadros"]);
    expect(sent(state).at(-1)).toEqual([{}]);
    expect(chosen(dialog, "Wiki")).toBe("Em Mais");
  });

  test("another device moved a tool after this one loaded: Personalizar shows it, and a choice here keeps it", async () => {
    const state = await go(noneWaiting());
    state.sidebarItems = { wiki: "always" };
    await toRail();
    const dialog = await openSetup();
    expect(chosen(dialog, "Wiki")).toBe("Sempre");
    expect(listed()).toEqual(["Tarefas", "Quadros", "Wiki"]);
    await choose(dialog, "Drive", "Sempre");
    expect(state.sidebarItems).toEqual({ wiki: "always", drive: "always" });
    expect(listed()).toEqual(["Tarefas", "Quadros", "Wiki", "Drive"]);
  });

  test("Painéis and the task manager are tools like the rest: Sempre brings them into the list, each line one row", async () => {
    const state = await go(noneWaiting());
    const dialog = await openSetup();
    expect([...dialog.querySelectorAll(".sidebar-setup__name")].map((n) => n.textContent)).toEqual(
      expect.arrayContaining(["Painéis", "Atividade dos agentes"]),
    );
    expect(chosen(dialog, "Atividade dos agentes")).toBe("Em Mais");
    await choose(dialog, "Atividade dos agentes", "Sempre");
    await choose(dialog, "Painéis", "Sempre");
    expect(sent(state)).toContainEqual(["taskManager", "always"]);
    expect(sent(state)).toContainEqual(["dashboards", "always"]);
    expect(listed()).toEqual(expect.arrayContaining(["Painéis", "Atividade dos agentes"]));
    expect(dialog.querySelector(".ac-dialog__foot-note")).toBeNull();
  });

  test("the choices couldn't be read: a choice here moves only its tool, and the server's answer shows the rest", async () => {
    const state = noneWaiting();
    state.sidebarItems = { wiki: "always", routines: "always" };
    const api = createFakeApi(state);
    api.orgs.sidebarItems = async () => {
      throw new ApiError(500, "internal", "Não deu");
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    const dialog = await openSetup();
    expect(chosen(dialog, "Wiki")).toBe("Em Mais");
    await choose(dialog, "Drive", "Sempre");
    expect(state.sidebarItems).toEqual({ wiki: "always", routines: "always", drive: "always" });
    expect(chosen(dialog, "Wiki")).toBe("Sempre");
    expect(listed()).toEqual(["Tarefas", "Quadros", "Wiki", "Drive", "Rotinas"]);
  });

  test("proposals waiting count on Esperando você, and on their own row once a person gives them one", async () => {
    const waiting = () => {
      const state = noneWaiting();
      for (const p of state.proposals) Object.assign(p, { status: "pending", canDecide: true });
      return state;
    };
    await go(waiting());
    const row = (name: string) =>
      [...nav().querySelectorAll(".sidebar__tools > a.sidebar__item")].find(
        (a) => a.querySelector(".sidebar__item-label")?.textContent === name,
      );
    expect(listed()).toEqual(["Esperando você", "Tarefas", "Quadros"]);
    expect(row("Esperando você")?.textContent).toContain("2");
    cleanup();
    await go({ ...waiting(), sidebarItems: { proposals: "auto" } });
    expect(listed()).toEqual(["Propostas de melhoria", "Tarefas", "Quadros"]);
    expect(row("Propostas de melhoria")?.textContent).toContain("2");
    expect(row("Propostas de melhoria")?.getAttribute("href")).toBe(`/org/${ORG_ID}/proposals`);
    cleanup();
    // A tab of its page: its row is the one lit, with no second row for the page.
    await renderApp(`/org/${ORG_ID}/proposals`, { api: createFakeApi(waiting()) });
    await settle(10);
    expect(row("Esperando você")?.getAttribute("data-status")).toBe("active");
    expect(nav().querySelector(`.sidebar__more-active a[href$="/proposals"]`)).toBeNull();
  });

  test("the choices are the server's: the same sidebar on every device", async () => {
    await go(seedState({ sidebarItems: { drive: "more", routines: "always", waiting: "more" } }));
    await toRail();
    expect(listed()).toEqual(["Tarefas", "Quadros", "Rotinas"]);
    // Ferramentas shows every tool, the ones in the rows too.
    expect(tileIds(await openTools())).toEqual(expect.arrayContaining(["issues", "routines", "drive"]));
  });

  test("the server refuses: the tool goes back where it was", async () => {
    const state = seedState();
    state.sidebarItemsError = new ApiError(500, "internal", "Não deu");
    await go(state);
    const dialog = await openSetup();
    await choose(dialog, "Wiki", "Sempre");
    await settle(3);
    expect(listed()).toEqual(["Esperando você", "Tarefas", "Quadros"]);
    expect(chosen(dialog, "Wiki")).toBe("Em Mais");
  });

  test("two choices in a row, both refused: the sidebar ends as the server keeps it", async () => {
    const state = seedState();
    state.sidebarItemsError = new ApiError(500, "internal", "Não deu");
    const api = createFakeApi(state);
    const refuse = api.orgs.setSidebarItem;
    let release = () => {};
    const first = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    api.orgs.setSidebarItem = async (orgId, item, place) => {
      if (calls++ === 0) await first;
      return refuse(orgId, item, place);
    };
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    const dialog = await openSetup();
    await choose(dialog, "Wiki", "Sempre");
    // The second waits for the first, and shows at once.
    await choose(dialog, "Drive", "Sempre");
    expect(listed()).toEqual(["Esperando você", "Tarefas", "Quadros", "Wiki", "Drive"]);
    await act(async () => release());
    await settle(6);
    expect(calls).toBe(2);
    expect(listed()).toEqual(["Esperando você", "Tarefas", "Quadros"]);
    expect(chosen(dialog, "Wiki")).toBe("Em Mais");
  });

  describe("one by one, in my order", () => {
    const toolOrder = (state: State) =>
      state.calls.filter((c) => c.method === "orgs.setSidebarToolOrder").map((c) => c.args[1]);
    const tool = (name: string) =>
      [...nav().querySelectorAll(".sidebar__tools > a.sidebar__item")].find(
        (a) => a.querySelector(".sidebar__item-label")?.textContent === name,
      ) as HTMLElement;
    const dataTransfer = { setData: () => {}, getData: () => "", effectAllowed: "", dropEffect: "" };
    // Threads is no tool any more (ADR doug-0018): Propostas de melhoria, also in More by default, moves here instead,
    // and Quadros, in sight by default, waits in More so the lists stay short.

    test("the server's order: the same list on every device", async () => {
      await go(
        seedState({
          sidebarItems: { kanban: "more", proposals: "always", drive: "always" },
          sidebarToolOrder: ["drive", "issues", "waiting", "proposals", "wiki", "routines", "calendar"],
        }),
      );
      expect(listed()).toEqual(["Drive", "Tarefas", "Esperando você", "Propostas de melhoria"]);
    });

    test("Alt+Shift+↑/↓ moves a tool past its neighbour in the list, over the ones in More, and saves it", async () => {
      const state = await go(
        seedState({ sidebarItems: { kanban: "more", wiki: "more", proposals: "always", drive: "always" } }),
      );
      expect(listed()).toEqual(["Esperando você", "Propostas de melhoria", "Tarefas", "Drive"]);
      await act(async () => fireEvent.keyDown(tool("Drive"), { key: "ArrowUp", altKey: true, shiftKey: true }));
      await settle(3);
      // Wiki waits in More between Tarefas and Drive: one press is one step in the list.
      expect(listed()).toEqual(["Esperando você", "Propostas de melhoria", "Drive", "Tarefas"]);
      expect(toolOrder(state)).toEqual([
        [
          "waiting",
          "portal",
          "media",
          "approvals",
          "proposals",
          "threads",
          "issues",
          "kanban",
          "wiki",
          "routines",
          "calendar",
          "team",
          "dashboards",
          "taskManager",
        ],
      ]);
      expect(tool("Drive").getAttribute("aria-keyshortcuts")).toBe("Alt+Shift+ArrowUp Alt+Shift+ArrowDown");
      // At the top, up does nothing; an arrow alone is the page's.
      await act(async () =>
        fireEvent.keyDown(tool("Esperando você"), { key: "ArrowUp", altKey: true, shiftKey: true }),
      );
      await act(async () => fireEvent.keyDown(tool("Propostas de melhoria"), { key: "ArrowDown" }));
      await settle(3);
      expect(toolOrder(state)).toHaveLength(1);
    });

    test("a tool dragged onto another goes before or after it, and saves it", async () => {
      const state = await go(seedState({ sidebarItems: { kanban: "more", proposals: "always", drive: "always" } }));
      await act(async () => fireEvent.dragStart(tool("Drive"), { dataTransfer }));
      const over = createEvent.dragOver(tool("Propostas de melhoria"), { dataTransfer });
      // happy-dom's DragEvent is a plain Event: no clientY from the init (a 0-tall box: 0 is its top half).
      Object.defineProperty(over, "clientY", { value: 0 });
      await act(async () => fireEvent(tool("Propostas de melhoria"), over));
      expect(tool("Propostas de melhoria").getAttribute("data-drop")).toBe("before");
      await act(async () => fireEvent.drop(tool("Propostas de melhoria"), { dataTransfer }));
      await settle(3);
      expect(listed()).toEqual(["Esperando você", "Drive", "Propostas de melhoria", "Tarefas"]);
      expect(tool("Propostas de melhoria").getAttribute("data-drop")).toBeNull();

      for (let i = 0; i < 2; i++) {
        await act(async () => fireEvent.keyDown(tool("Drive"), { key: "ArrowDown", altKey: true, shiftKey: true }));
        await settle(3);
      }
      expect(listed()).toEqual(["Esperando você", "Propostas de melhoria", "Tarefas", "Drive"]);
      // Moved down, its node is re-inserted: the focus comes back to it.
      expect(document.activeElement === tool("Drive")).toBe(true);
      // Quadros and Wiki stay where the steps left them, in More: the order is Drive's own spot now, not the default's.
      expect(toolOrder(state).at(-1)).toEqual([
        "waiting",
        "portal",
        "media",
        "approvals",
        "proposals",
        "threads",
        "issues",
        "kanban",
        "drive",
        "kanban",
        "wiki",
        "routines",
        "calendar",
        "team",
        "dashboards",
        "taskManager",
      ]);
    });

    test("Personalizar lists the tools in my order, with Mover para cima / para baixo; Restaurar o padrão resets it", async () => {
      const state = await go({ ...noneWaiting(), sidebarItems: { kanban: "more", wiki: "always", drive: "always" } });
      const dialog = await openSetup();
      const names = () =>
        [...dialog.querySelectorAll(".sidebar-setup__row .sidebar-setup__name")].map((n) => n.textContent);
      expect(names().slice(0, 3)).toEqual(["Esperando você", "Propostas de melhoria", "Tarefas"]);
      expect(
        (within(dialog).getByRole("button", { name: "Mover para cima: Esperando você" }) as HTMLButtonElement).disabled,
      ).toBe(true);
      for (let i = 0; i < 3; i++) await click(within(dialog).getByRole("button", { name: "Mover para cima: Drive" }));
      expect(names().slice(0, 5)).toEqual(["Esperando você", "Propostas de melhoria", "Drive", "Tarefas", "Quadros"]);
      // At the top its up arrow turns off: the focus goes to the row's down arrow, not out of the dialog.
      for (let i = 0; i < 6; i++) await click(within(dialog).getByRole("button", { name: "Mover para cima: Wiki" }));
      expect(document.activeElement === within(dialog).getByRole("button", { name: "Mover para baixo: Wiki" })).toBe(
        true,
      );
      await click(within(dialog).getByRole("button", { name: "Mover para baixo: Wiki" }));
      expect(listed()).toEqual(["Wiki", "Drive", "Tarefas"]);
      const reset = within(dialog).getByRole("button", { name: "Restaurar o padrão" }) as HTMLButtonElement;
      expect(reset.disabled).toBe(false);
      await click(reset);
      // Restaurar o padrão puts back the places too: Wiki and Drive go back to the grid, Quadros to the list.
      expect(listed()).toEqual(["Tarefas", "Quadros"]);
      expect(toolOrder(state).at(-1)).toBeNull();
      expect(state.sidebarToolOrder).toBeUndefined();
    });
  });
});

describe("the sidebar's parts", () => {
  test("space, no lines, between Fixado, the groups and Time; neither part is a category", async () => {
    const state = seedState();
    state.channelCategories = [{ id: "00000000-0000-4000-8000-0000000000f1", name: "Engenharia", position: 0 }];
    for (const c of state.channels) if (c.id === ENG_ID) c.categoryId = "00000000-0000-4000-8000-0000000000f1";
    await go(state);
    // The rail is kept for the browser: an earlier test left it collapsed.
    const expand = within(nav()).queryByRole("button", { name: "Expandir barra lateral" });
    if (expand) await click(expand);
    const section = (name: string) =>
      within(nav()).getByRole("button", { name }).closest(".sidebar__section") as HTMLElement;
    expect(nav().querySelectorAll(".sidebar__divider")).toHaveLength(0);
    // The redesign (docs/adr/doug-0055-redesign-vidro.md): the places are on top, out of the list; Fixado opens it,
    // then the groups and the people and agents (Time). With no portal client among them, the groups' part is "Grupos"
    // (only a client's room is under "Clientes", sidebar-clients.test.tsx).
    const clients = section("Grupos").closest(".sidebar__block");
    // With no client yet, Time comes before the groups (Fixado, above them, is no block of the order); with clients,
    // Clientes leads (entity-menus.test.tsx).
    const order = [...nav().querySelectorAll<HTMLElement>(".sidebar__block")].map((b) => b.dataset.section);
    expect(order.indexOf("agents")).toBeLessThan(order.indexOf("channels"));
    expect((clients as HTMLElement | null)?.dataset.section).toBe("channels");
    for (const part of ["Grupos", "Time"]) {
      expect(section(part).classList.contains("sidebar__section--part")).toBe(true);
    }
    // The categories follow their part's channels, in its block.
    expect(section("Engenharia").closest(".sidebar__block") === clients).toBe(true);
    expect(section("Engenharia").classList.contains("sidebar__section--part")).toBe(false);
  });
});
