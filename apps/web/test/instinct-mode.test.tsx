import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** Configurações › Geral: instinct mode (docs/adr/doug-0080-instinct-mode.md), on by default. */

afterEach(() => cleanup());

const card = () => {
  const title = screen().getByRole("heading", { name: "Modo Instinto" });
  const section = title.closest("section, .ac-card, [aria-labelledby]");
  if (!section) throw new Error("no card");
  return within(section as HTMLElement);
};

describe("instinct mode", () => {
  test("on by default; an owner turns it off", async () => {
    const state = seedState();
    await renderApp(`/org/${ORG_ID}/settings/general`, { api: createFakeApi(state) });
    await settle(6);
    const toggle = card().getByRole("switch", { name: "Resolver sem pedir licença" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await act(async () => fireEvent.click(toggle));
    await settle(4);
    expect(state.calls.filter((c) => c.method === "orgs.setInstinct").map((c) => c.args[1])).toEqual([{ on: false }]);
    expect(state.instinct?.on).toBe(false);
  });

  test("a member who isn't an administrator reads it and can't change it", async () => {
    const state = seedState();
    state.instinct = { on: true, canEdit: false };
    await renderApp(`/org/${ORG_ID}/settings/general`, { api: createFakeApi(state) });
    await settle(6);
    expect(card().getByRole("switch", { name: "Resolver sem pedir licença" }).hasAttribute("disabled")).toBe(true);
    expect(card().getByText("Só donos e administradores mudam.")).toBeTruthy();
  });
});
