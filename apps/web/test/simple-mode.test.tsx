import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * Simple mode (docs/adr/doug-0045-simple-mode.md): the settings' short list, Avançado holding the rest, and "Mostrar
 * opções avançadas" in Sua conta showing everything again. An agent's page without the choice is now the lab's compact
 * profile (lab-shape.test.tsx, the addendum of 2026-11-26), so only the full page's ways back are held here.
 */

afterEach(() => cleanup());

type State = ReturnType<typeof seedState>;
/** A person who never touched the choice, on a server that keeps it. */
const simple = (state: State = seedState()) => withChatPrefs(state, {});
const go = async (path: string, state: State = simple()) => {
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(8);
  return { ...r, state };
};
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const nav = () => screen().getByRole("navigation", { name: "Seções das configurações" });
const rows = () => [...nav().querySelectorAll(".settings__link")].map((l) => l.lastChild?.textContent);
const STRIP = '.settings__body [role="tablist"]:not([aria-label="IA e uso"])';
const tabs = () => [...document.querySelectorAll(`${STRIP} [role="tab"]`)].map((t) => t.textContent);

describe("an agent's page", () => {
  test("an address with a tab opens that focused single-panel view without tabs", async () => {
    await go(`agents/${ADA_ID}?tab=memory`);
    expect(screen().getByRole("heading", { level: 1, name: "Memória" })).toBeTruthy();
    expect(screen().getByRole("button", { name: "Ada" })).toBeTruthy();
    expect(screen().queryByRole("tablist", { name: "Seções da Ada" })).toBeNull();
  });

  test("with the choice on, the full front comes back", async () => {
    await go(`agents/${ADA_ID}`, withChatPrefs(seedState(), { advanced: true }));
    expect(screen().getByRole("button", { name: "Tarefas" })).toBeTruthy();
    expect(screen().getByRole("heading", { name: "Hoje" })).toBeTruthy();
    expect(document.querySelector(".agf-block")).toBeNull();
  });
});

describe("the settings", () => {
  test("the five entries (docs/adr/doug-0055-redesign-vidro.md) and Governança (docs/adr/doug-0136), no Avançado; with no section named, Geral", async () => {
    const { router } = await go("settings", simple(seedState({ authConfig: { cloud: false } })));
    expect(rows()).toEqual(["Geral", "Sua conta", "Pessoas e agentes", "Governança", "Apps conectados", "IA e plano"]);
    expect(nav().querySelector('[aria-current="page"]')?.lastChild?.textContent).toBe("Geral");
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings`);
    expect(within(nav()).queryByRole("button", { name: "Avançado" })).toBeNull();
  });

  test("Pessoas e agentes holds the people, the invitations and the roles", async () => {
    await go("settings/roles");
    expect(nav().querySelector('[aria-current="page"]')?.lastChild?.textContent).toBe("Pessoas e agentes");
    expect(tabs()).toEqual(["Membros", "GIFs e figurinhas", "Convites", "Cargos", "Importar e exportar"]);
  });

  test("a technical section none of the five lists still opens by its address, under Geral", async () => {
    await go("settings/audit");
    expect(nav().querySelector('[aria-current="page"]')?.lastChild?.textContent).toBe("Geral");
    expect(screen().getByRole("heading", { level: 2, name: "Histórico" })).toBeTruthy();
  });

  test("Modo Dev in Geral (doug-0045's choice, renamed: docs/adr/doug-0055-redesign-vidro.md) saves it and adds Desenvolvedor", async () => {
    const { state } = await go("settings/start");
    expect(rows()).not.toContain("Desenvolvedor");
    const toggle = screen().getByRole("switch", { name: "Modo Dev" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await click(toggle);
    expect(state.me?.organizations[0]?.chatPrefs).toEqual({ advanced: true });
    expect(rows()).toContain("Desenvolvedor");
  });

  test("Modo Instinto shows on Geral's own list, on by default, and its switch saves it (docs/adr/doug-0080-instinct-mode.md)", async () => {
    const { state } = await go("settings/start");
    const toggle = screen().getByRole("switch", { name: "Modo Instinto" });
    const card = toggle.closest(".vd-menu") as HTMLElement;
    expect(card.querySelector('[data-row="approvals"]')).toBeTruthy();
    expect(card.querySelector('[data-row="dev"]')).toBeNull();
    expect(document.querySelector('[data-row="theme"],[data-row="notifications"]')).toBeNull();
    expect(screen().getByText("Tema e notificações ficam em Sua conta.")).toBeTruthy();
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await click(toggle);
    expect(state.instinct?.on).toBe(false);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  test("who can't change Modo Instinto sees whether it is on, the switch locked", async () => {
    const state = simple();
    state.instinct = { on: true, canEdit: false };
    await go("settings/start", state);
    const toggle = screen().getByRole("switch", { name: "Modo Instinto" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(toggle.hasAttribute("disabled") || toggle.getAttribute("aria-disabled") === "true").toBe(true);
    expect(screen().getByText("Só donos e administradores mudam.")).toBeTruthy();
  });

  test("with Modo Dev, Geral shows the technical groups first and its own rows folded under one Geral row after them", async () => {
    await go("settings/start", withChatPrefs(seedState(), { advanced: true }));
    const body = document.querySelector(".vd-settings") as HTMLElement;
    const group = within(body).getByRole("heading", { level: 3, name: "Desenvolvedor" });
    const fold = body.querySelector<HTMLButtonElement>('[data-row="general-fold"]') as HTMLButtonElement;
    expect(fold.textContent).toStartWith("Geral");
    // After the technical groups, closed: none of Geral's rows on screen yet.
    expect(group.compareDocumentPosition(fold) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(body.querySelector('[data-row="company"]')).toBeNull();
    // Opened in place, every row is there again, and it closes the same way.
    await click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    const panel = document.getElementById(fold.getAttribute("aria-controls") ?? "") as HTMLElement;
    expect(panel.hidden).toBe(false);
    expect(within(panel).getByText("Empresa")).toBeTruthy();
    expect(within(panel).getByRole("heading", { level: 3, name: "Autonomia" })).toBeTruthy();
    expect(panel.querySelector('[data-row="approvals"]')).toBeTruthy();
    await click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(panel.hidden).toBe(true);
  });
});
