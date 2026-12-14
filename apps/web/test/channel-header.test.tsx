import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

/** The pill's "···" menu, opened with the keyboard like any of our menus. */
const more = async (header: HTMLElement) => {
  const button = within(header).getByRole("button", { name: "Mais" });
  await act(async () => {
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.keyUp(button, { key: "Enter" });
  });
  await settle(2);
  return screen().getByRole("menu", { name: "Mais" });
};
const open = async () => {
  const api = createFakeApi(seedState());
  api.pins = { list: async () => [], pin: async () => ({}) as never, unpin: async () => {} };
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  return document.querySelector(".channel__header") as HTMLElement;
};

describe("the channel header, as Discord's", () => {
  test("the mock's header (docs/adr/doug-0055-redesign-vidro.md): the name, then only the pill; the rest is in its ···", async () => {
    const header = await open();
    expect(within(header).getByRole("heading", { level: 1, name: "eng" })).toBeTruthy();
    // The name and the glyphs are an action line: the glyphs go under a name that can't keep its row beside them.
    const line = header.querySelector(":scope > .ac-actline.channel__line") as HTMLElement;
    expect(line.firstElementChild?.matches(".channel__head-text")).toBe(true);
    expect(line.lastElementChild?.matches(".channel__acts")).toBe(true);
    // No icon of its own for threads, pins, settings or members: they moved into "···" (the search's field stays,
    // its icon hidden by the style sheet, and opens from there).
    const icons = [...header.querySelectorAll(".channel__acts > .channel__icon")].filter(
      (b) => !b.classList.contains("channel__search-icon"),
    );
    expect(icons).toHaveLength(0);
    // A group is everyone's: no pencil for a new session there, only a person's conversation with an agent has it.
    expect(within(header).queryByRole("button", { name: "Nova sessão" })).toBeNull();
    const menu = await more(header);
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(
      expect.arrayContaining(["Buscar nesta conversa", "Threads", "Mensagens fixadas", "Configurações do grupo"]),
    );
    expect(within(menu).getByRole("menuitemcheckbox", { name: "Membros do grupo (4)" })).toBeTruthy();
  });

  test("from ···, the settings open the channel's details; the pins list the pins, or say there are none", async () => {
    const header = await open();
    await act(async () =>
      fireEvent.click(within(await more(header)).getByRole("menuitem", { name: "Configurações do grupo" })),
    );
    await settle(3);
    expect(screen().getByRole("dialog", { name: /eng/ })).toBeTruthy();
    await act(async () => fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Escape" }));
    await settle(2);
    await act(async () =>
      fireEvent.click(within(await more(header)).getByRole("menuitem", { name: "Mensagens fixadas" })),
    );
    await settle(2);
    const pins = screen().getByRole("dialog", { name: "Mensagens fixadas em #eng" });
    expect(pins.textContent).toContain("Nada fixado aqui ainda");
  });
});
