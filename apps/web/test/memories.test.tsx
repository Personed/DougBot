import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ATLAS_ID, createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const go = async (state = seedState()) => {
  const r = await renderApp(`/org/${ORG_ID}/memory`, { api: createFakeApi(state) });
  await settle(6);
  return { ...r, state };
};

describe("Memória (docs/adr/doug-0055-redesign-vidro.md)", () => {
  test("a small title with its search, the constellation on glass, the lists; nothing pixel-drawn", async () => {
    await go();
    expect(screen().getByRole("heading", { level: 1 }).textContent).toBe("Memória");
    expect(screen().getByRole("searchbox", { name: "Buscar nas lembranças" })).toBeTruthy();
    expect(screen().getByRole("region", { name: "Constelação" })).toBeTruthy();
    expect(screen().getByRole("heading", { name: "Aprenderam agora há pouco" })).toBeTruthy();
    expect(screen().getByRole("heading", { name: "Mais usadas" })).toBeTruthy();
    // Smooth SVG and HTML only: no canvas, no dither.
    expect(document.querySelector(".vd-mem canvas")).toBeNull();
    const rows = [...document.querySelectorAll(".vd-mem__list .vd-mem__row")];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]?.getAttribute("href")).toContain("/memory?item=");
  });

  test("a search shows what it finds instead of the sky, by words or the agent's name", async () => {
    await go();
    const search = screen().getByRole("searchbox", { name: "Buscar nas lembranças" });
    await act(async () => fireEvent.change(search, { target: { value: "Internet Explorer" } }));
    await settle(2);
    expect(screen().queryByRole("region", { name: "Constelação" })).toBeNull();
    const found = screen().getByRole("region", { name: "Buscar nas lembranças" });
    expect(within(found).getAllByRole("link")).toHaveLength(1);
    await act(async () => fireEvent.change(search, { target: { value: "nada disso existe" } }));
    await settle(2);
    expect(screen().getByText("Nenhuma lembrança com isso.")).toBeTruthy();
  });

  test("no memory yet: one line says where they come from", async () => {
    const state = seedState();
    state.memories = [];
    await go(state);
    expect(screen().getByText(/Nada aprendido ainda/)).toBeTruthy();
    expect(screen().queryByRole("region", { name: "Constelação" })).toBeNull();
  });

  test("a tile of Ferramentas opens it", async () => {
    const state = seedState();
    state.memories = state.memories.map((m, i) => (i % 2 ? { ...m, agentId: ATLAS_ID } : m));
    const { router } = await renderApp(`/org/${ORG_ID}/tools`, { api: createFakeApi(state) });
    await settle(4);
    const tile = document.querySelector('.tools-tile[data-tool="memory"]') as HTMLElement;
    expect(tile.textContent).toContain("Memória");
    await act(async () => fireEvent.click(tile));
    await settle(6);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/memory`);
    // Two agents: a chip each, after Tudo.
    const chips = within(screen().getByRole("group", { name: "Memória" })).getAllByRole("button");
    expect(chips[0]?.textContent).toBe("Tudo");
    expect(chips[0]?.getAttribute("aria-pressed")).toBe("true");
  });
});
