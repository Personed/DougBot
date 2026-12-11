import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { AgentEditors, OrgRole } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import {
  ADA_ID,
  createFakeApi,
  ENG_ID,
  type FakeState,
  LODI_ID,
  meWithRole,
  ORG_ID,
  seedRoles,
  seedState,
  withRightHand,
} from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * "Who can edit" (ADR 0085, addendum of 2026-11-17): who changes how an agent works (its instructions, role, skills and
 * routines) besides who looks after it. A row of the overview's "Who it works with" card, its dialog, and its own
 * section in Settings; its owner and who manages it change it, everyone else reads it.
 */

afterEach(() => cleanup());

const SUPPORT_ID = "role-support";

/** Acme with a "Suporte" role that gives nothing past posting; Ada is João's and answers everyone. I am Walter. */
function acme(editors?: AgentEditors) {
  const state = seedState();
  const [admin, everyone] = seedRoles() as [OrgRole, OrgRole];
  const support = { ...admin, id: SUPPORT_ID, name: "Suporte", icon: "person", color: "teal", position: 1 };
  state.roles = [admin, { ...support, permissions: ["post"], hoist: false }, { ...everyone, position: 2 }];
  const ada = state.agents.find((a) => a.id === ADA_ID);
  if (ada && editors) ada.editors = editors;
  return state;
}
/** I am a member who holds no role past `everyone`: Ada answers me, I don't manage her. */
const asMember = (state: FakeState) => {
  const org = state.me?.organizations[0];
  if (org) org.role = "member";
  return state;
};
/** A personal workspace where I am alone, Ada mine. */
const alone = (editors?: AgentEditors) => {
  const state = acme(editors);
  const org = state.me?.organizations[0];
  if (org) org.mode = "personal";
  state.members = state.members.filter((m) => m.userId === state.me?.user.id);
  const ada = state.agents.find((a) => a.id === ADA_ID);
  if (ada) ada.ownerUserId = "u-walter";
  return state;
};

const go = async (query = "?tab=overview", state = acme(), agentId = ADA_ID) => {
  const r = await renderApp(`/org/${ORG_ID}/agents/${agentId}${query}`, { api: createFakeApi(state) });
  await settle(8);
  return { ...r, state };
};
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(2);
};
const updates = (state: FakeState) => state.calls.filter((c) => c.method === "agents.update").map((c) => c.args[2]);
/** The overview's "Who it works with" card. */
const withWhom = () => screen().getByRole("region", { name: "Com quem" });
/** The fact sheet's "Who can edit" row, if shown. */
const editorsRow = () => within(withWhom()).queryByRole("button", { name: "Quem pode editar" });
const rowValue = (row: Element | null) => row?.querySelector(".agp-cell__value")?.textContent;
/** The kit's shared access dialog that picks who edits it (`AgentEditorsDialog`). */
const accessDialog = () => screen().getByRole("dialog", { name: "Quem pode editar a Ada" });

/** Waits for the open list: its rows mount a moment after the key, and with no layout here the popper hides them. */
const optionsOpen = async () => {
  for (let i = 0; i < 50; i++) {
    const found = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    if (found.length) return found;
    await act(() => new Promise((r) => setTimeout(r, 10)));
  }
  throw new Error("the list didn't open");
};
/** Adds a role or a person in the dialog's search. */
const add = async (name: string) => {
  await act(() => new Promise((r) => setTimeout(r, 30)));
  const trigger = within(accessDialog()).getByRole("combobox", { name: "Adicionar um cargo ou uma pessoa" });
  trigger.focus();
  await act(async () => fireEvent.keyDown(trigger, { key: "Enter" }));
  // A person's row starts with their face's initial: their name is in it, after.
  const row = (await optionsOpen()).find((o) => o.textContent?.includes(name));
  if (!row) throw new Error(`no ${name}`);
  await act(async () => fireEvent.click(row));
  await settle(2);
};

describe("Who can edit on the overview's Who it works with card", () => {
  test("its row, after Who can talk: only who looks after it, or its owner then whom it names", async () => {
    await go();
    const rows = within(withWhom())
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label"));
    expect(rows.indexOf("Quem pode editar")).toBe(rows.indexOf("Quem pode falar") + 1);
    expect(rowValue(editorsRow())).toBe("Só quem cuida dela");
    cleanup();
    await go(undefined, acme({ userIds: ["u-walter"], roleIds: [SUPPORT_ID] }));
    expect(rowValue(editorsRow())).toBe("João, Walter e Suporte");
  });

  test("its dialog is the kit's access dialog: who looks after it always edits, a role added and saved", async () => {
    const { state } = await go();
    await click(editorsRow() as HTMLElement);
    const dialog = accessDialog();
    // Who looks after it, as a row that is always there; what editing is, and what stays with who edits agents.
    expect(dialog.textContent).toContain("Quem cuida da Ada");
    expect(dialog.textContent).toContain(
      "Editar é mudar como a Ada trabalha, a função, as habilidades e as tarefas que se repetem. Apps, orçamento e responsável continuam com quem edita agentes.",
    );
    expect(within(dialog).queryByRole("button", { name: "Remover Quem cuida da Ada" })).toBeNull();
    await add("Suporte");
    await click(within(accessDialog()).getByRole("button", { name: "Salvar" }));
    await settle(6);
    expect(updates(state)).toEqual([{ editors: { userIds: [], roleIds: [SUPPORT_ID] } }]);
    expect(screen().queryByRole("dialog", { name: "Quem pode editar a Ada" })).toBeNull();
    expect(rowValue(editorsRow())).toBe("João e Suporte");
  });

  test("taking everyone out sends empty lists; Cancel sends nothing", async () => {
    const { state } = await go(undefined, acme({ userIds: ["u-walter"], roleIds: [SUPPORT_ID] }));
    await click(editorsRow() as HTMLElement);
    await click(within(accessDialog()).getByRole("button", { name: "Remover Suporte" }));
    await click(within(accessDialog()).getByRole("button", { name: "Cancelar" }));
    expect(updates(state)).toEqual([]);
    await click(editorsRow() as HTMLElement);
    await click(within(accessDialog()).getByRole("button", { name: "Remover Suporte" }));
    await click(within(accessDialog()).getByRole("button", { name: "Remover Walter" }));
    await click(within(accessDialog()).getByRole("button", { name: "Salvar" }));
    await settle(6);
    expect(updates(state)).toEqual([{ editors: { userIds: [], roleIds: [] } }]);
    expect(rowValue(editorsRow())).toBe("Só quem cuida dela");
  });

  test("alone in a personal workspace the row shows only once it names someone", async () => {
    await go(undefined, alone());
    expect(editorsRow()).toBeNull();
    cleanup();
    await go(undefined, alone({ userIds: [], roleIds: [SUPPORT_ID] }));
    expect(rowValue(editorsRow())).toBe("Walter e Suporte");
  });
});

describe("Who can edit in Settings", () => {
  test("its own section after Who can talk; Mudar opens the access dialog and the save bar saves it", async () => {
    const { state } = await go("?tab=settings&sec=editors");
    const nav = screen().getByRole("navigation", { name: "Seções das configurações" });
    const items = within(nav)
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(items.indexOf("Quem pode editar")).toBe(items.indexOf("Quem pode falar") + 1);
    const section = screen().getByRole("region", { name: "Quem pode editar a Ada" });
    expect(section.textContent).toContain("Só quem cuida dela");
    await click(within(section).getByRole("button", { name: "Mudar" }));
    await add("Walter");
    await click(within(accessDialog()).getByRole("button", { name: "Salvar" }));
    // The choice joins the page's draft: what it was under the line, and in the bar's list of changes.
    expect(updates(state)).toEqual([]);
    expect(section.textContent).toContain("Antes: Só quem cuida dela");
    const bar = screen().getByRole("region", { name: "Alterações não salvas" });
    expect(bar.textContent).toContain("Quem pode editar");
    await click(within(bar).getByRole("button", { name: /^Salvar/ }));
    await settle(6);
    expect(updates(state)).toEqual([{ editors: { userIds: ["u-walter"], roleIds: [] } }]);
  });
});

describe("Who can edit for who doesn't change it", () => {
  test("a member reads it: the summary and the note, no choices, Close only", async () => {
    await go("?tab=settings&sec=editors", asMember(acme({ userIds: [], roleIds: [SUPPORT_ID] })));
    const section = screen().getByRole("region", { name: "Quem pode editar a Ada" });
    expect(within(section).queryByRole("button", { name: "Mudar" })).toBeNull();
    expect(section.textContent).toContain("João e Suporte");
    expect(section.textContent).toContain("Editar é mudar como a Ada trabalha");
    cleanup();
    await go(undefined, asMember(acme()));
    expect(rowValue(editorsRow())).toBe("Só quem cuida dela");
    await click(editorsRow() as HTMLElement);
    const dialog = screen().getByRole("dialog", { name: "Quem pode editar a Ada" });
    expect(within(dialog).queryByRole("button", { name: "Mudar" })).toBeNull();
    expect(within(dialog).queryByRole("button", { name: "Salvar" })).toBeNull();
    expect(within(dialog).getAllByRole("button", { name: "Fechar" }).length).toBeGreaterThan(0);
  });

  test("someone it names edits its instructions, and reads who edits it", async () => {
    const { state } = await go("?tab=settings&sec=editors", asMember(acme({ userIds: ["u-walter"], roleIds: [] })));
    const section = screen().getByRole("region", { name: "Quem pode editar a Ada" });
    expect(within(section).queryByRole("button", { name: "Mudar" })).toBeNull();
    expect(section.textContent).toContain("João e Walter");
    cleanup();
    await go("?tab=instructions", state);
    const box = screen().getByRole("textbox", { name: "Como ele trabalha" });
    await act(async () => fireEvent.change(box, { target: { value: "Instruções de Ada.\nRevisa PRs pequenos." } }));
    await click(
      within(screen().getByRole("region", { name: "Alterações não salvas" })).getByRole("button", { name: /^Salvar/ }),
    );
    await settle(6);
    expect(updates(state)).toEqual([{ instructions: "Instruções de Ada.\nRevisa PRs pequenos." }]);
  });
});

describe("Who can edit, for someone it names who doesn't talk to it", () => {
  /** Ada answers only João; her "Who can edit" names me, a member who holds no key. */
  const namedOnly = () => {
    const state = asMember(acme({ userIds: ["u-walter"], roleIds: [] }));
    const ada = state.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.audience = { mode: "owner", userIds: [] };
    return state;
  };
  const visit = async (path: string, state: FakeState) => {
    const r = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
    await settle(8);
    return r;
  };
  const rightClick = async (el: Element) => {
    await act(async () =>
      el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 30, clientY: 40 })),
    );
    await settle(2);
  };

  test("Team takes me to her page, which edits how she works and offers no Chat to a DM she'd refuse", async () => {
    const state = namedOnly();
    await visit("team?view=list", state);
    expect(document.querySelector(`.team-table__row a[href="/org/${ORG_ID}/agents/${ADA_ID}"]`)).not.toBeNull();
    cleanup();
    await visit(`agents/${ADA_ID}?tab=instructions`, state);
    expect(screen().getByRole("textbox", { name: "Como ele trabalha" })).toBeTruthy();
    expect(screen().getByRole("button", { name: "Mais ações" })).toBeTruthy();
    // The server opens her DM only to whom she answers and who manages her (ADR 0085 addendum of 2026-11-17).
    expect(screen().queryByRole("link", { name: "Conversar" })).toBeNull();
  });

  test("no row or item leads to her DM: the sidebar, ⌘K's Go to and her face's menu leave it out", async () => {
    await visit(`c/${ENG_ID}`, namedOnly());
    const nav = screen().getByRole("navigation", { name: "Navegação do workspace" });
    const rows = [...nav.querySelectorAll("[data-agent-row] .sidebar__item-label")].map((l) => l.textContent);
    expect(rows).not.toContain("Ada");
    // Her name on her message in #eng: View profile and Edit agent, no Direct message.
    const face = screen()
      .getAllByRole("button", { name: "Perfil de Ada" })
      .find((b) => !b.hasAttribute("aria-hidden"));
    if (!face) throw new Error("no author name for Ada");
    await rightClick(face);
    const items = within(screen().getByRole("menu", { name: "Ações" }))
      .getAllByRole("menuitem")
      .map((i) => i.textContent);
    expect(items).toContain("Ver perfil");
    expect(items).toContain("Editar agente");
    expect(items).not.toContain("Mensagem direta");
    await act(async () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" }));
    await settle(2);
    // ⌘K: her Agent page and its parts, never Go to her DM.
    await act(async () => fireEvent.keyDown(window, { key: "k", metaKey: true }));
    const input = screen().getByRole("combobox", { name: "Ir para, ou pedir a um agente" });
    await act(async () => fireEvent.change(input, { target: { value: "Ada" } }));
    await settle(2);
    const found = within(screen().getByRole("listbox", { name: "Resultados" }))
      .getAllByRole("option")
      .map((o) => o.textContent ?? "");
    expect(found.some((o) => o.includes("Ada · Página do agente"))).toBe(true);
    expect(found.some((o) => o.includes("agente · Dev"))).toBe(false);
  });

  test("her routines change but aren't made or copied: a routine asks her on its creator's behalf", async () => {
    await visit("routines", namedOnly());
    // No agent answers me and lets me set up its routines: nothing to make one for, no New routine, and N opens nothing
    // (the server's createRoutine).
    expect(screen().queryByRole("button", { name: "Nova tarefa que se repete" })).toBeNull();
    await act(async () => fireEvent.keyDown(window, { key: "n" }));
    await settle(2);
    expect(screen().queryByRole("dialog")).toBeNull();
    // One of hers: Edit, never Duplicate.
    await rightClick(screen().getByRole("article", { name: "Revisar PR aberto" }));
    const items = within(screen().getByRole("menu", { name: "Ações" }))
      .getAllByRole("menuitem")
      .map((i) => i.textContent);
    expect(items).toContain("Editar");
    expect(items).not.toContain("Duplicar");
  });

  test("with Create routines, New routine offers the agents that answer me, never her", async () => {
    const state = namedOnly();
    meWithRole(state, ["manage_routines"]);
    await visit("routines", state);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Nova tarefa que se repete" })));
    await settle(4);
    const field = within(screen().getByRole("dialog", { name: "Nova tarefa que se repete" })).getByRole("combobox", {
      name: "Agente",
    });
    field.focus();
    await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
    await settle(2);
    const offered = screen()
      .getAllByRole("option")
      .map((o) => o.textContent ?? "");
    expect(offered.some((o) => o.includes("Atlas"))).toBe(true);
    expect(offered.some((o) => o.includes("Ada"))).toBe(false);
  });
});

describe("Who can edit on the team's right hand", () => {
  test("nobody edits how it works: no row and no section", async () => {
    const state = withRightHand(acme());
    await go(undefined, state, LODI_ID);
    expect(screen().queryByRole("button", { name: "Quem pode editar" })).toBeNull();
    expect(document.body.textContent).not.toContain("Quem pode editar");
    cleanup();
    await go("?tab=settings&sec=editors", state, LODI_ID);
    expect(screen().queryByRole("region", { name: "Quem pode editar o Doug" })).toBeNull();
    expect(document.body.textContent).not.toContain("Quem pode editar");
  });
});
