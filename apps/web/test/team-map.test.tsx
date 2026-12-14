import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { Agent } from "@talos/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, GENERAL_ID, ORG_ID, seedState, withRightHand } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const BIA_ID = "00000000-0000-4000-8000-0000000000b7";
const OPS_CH = "00000000-0000-4000-8000-0000000000c9";

function richMapState() {
  const state = withRightHand(seedState());
  const ada = state.agents.find((a) => a.id === ADA_ID);
  if (ada) {
    ada.reportsToAgentId = ATLAS_ID;
    ada.role = "Engenheira";
  }
  state.agents.push({
    ...(state.agents.find((a) => a.id === ADA_ID) as Agent),
    id: BIA_ID,
    name: "Bia",
    handle: "bia",
    role: "Vendas",
    reportsToAgentId: null,
  });
  state.channels.push({
    id: OPS_CH,
    orgId: ORG_ID,
    name: "vendas",
    visibility: "public",
    createdAt: new Date().toISOString(),
  } as never);
  state.channelMembers[GENERAL_ID] = [
    ...(state.channelMembers[GENERAL_ID] ?? []),
    { type: "agent", id: ADA_ID },
    { type: "agent", id: ATLAS_ID },
  ] as never;
  state.channelMembers[OPS_CH] = [{ type: "agent", id: BIA_ID }] as never;
  state.agentGroups = [
    { id: "g-eng", name: "Engenharia", agentIds: [ADA_ID, ATLAS_ID] },
    { id: "g-sales", name: "Comercial", agentIds: [BIA_ID] },
  ];
  return state;
}

const openMap = async (state = richMapState()) => {
  await renderApp(`/org/${ORG_ID}/team?view=map`, { api: createFakeApi(state) });
  await settle(8);
  return state;
};

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(3);
};

describe("Equipe › Mapa controls, collapse, filters and focus", () => {
  test("collapses and expands individual groups and all groups at once", async () => {
    await openMap();
    expect(document.querySelector(`[data-map-agent="${ADA_ID}"]`)).not.toBeNull();
    expect(document.querySelector(`[data-map-agent="${BIA_ID}"]`)).not.toBeNull();

    // Collapse a single group (#vendas)
    const collapseVendas = screen().getByRole("button", { name: "Recolher #vendas" });
    expect(collapseVendas.getAttribute("aria-expanded")).toBe("true");
    await click(collapseVendas);
    expect(document.querySelector(`[data-map-agent="${BIA_ID}"]`)).toBeNull();
    expect(document.querySelector(`[data-map-agent="${ADA_ID}"]`)).not.toBeNull();
    expect(screen().getByRole("button", { name: "Expandir #vendas" }).getAttribute("aria-expanded")).toBe("false");

    // Collapse all remaining groups
    const totalCols = document.querySelectorAll(".team-map__col").length;
    expect(totalCols).toBeGreaterThanOrEqual(2);
    await click(screen().getByRole("button", { name: "Recolher grupos" }));
    expect(document.querySelector(`[data-map-agent="${ADA_ID}"]`)).toBeNull();
    expect(document.querySelectorAll(".team-map__col[data-collapsed]").length).toBe(totalCols);

    // Expand all groups
    await click(screen().getByRole("button", { name: "Expandir grupos" }));
    expect(document.querySelector(`[data-map-agent="${ADA_ID}"]`)).not.toBeNull();
    expect(document.querySelector(`[data-map-agent="${BIA_ID}"]`)).not.toBeNull();
  });

  test("filters by agent search and setor, and offers clearing filters when empty", async () => {
    await openMap();
    const search = screen().getByRole("searchbox", { name: "Buscar agente ou grupo" });
    await act(async () => fireEvent.change(search, { target: { value: "Vendas" } }));
    await settle(2);
    expect(document.querySelector(`[data-map-agent="${BIA_ID}"]`)).not.toBeNull();
    expect(document.querySelector(`[data-map-agent="${ADA_ID}"]`)).toBeNull();

    // Non-matching query shows inline empty state with clear button
    await act(async () => fireEvent.change(search, { target: { value: "inexistente" } }));
    await settle(2);
    expect(document.body.textContent).toContain("Nenhum agente aparece com esse filtro.");
    await click(screen().getByRole("button", { name: "Limpar filtros" }));
    expect(document.querySelector(`[data-map-agent="${ADA_ID}"]`)).not.toBeNull();

    // Filter by setor
    const sectorSelect = screen().getByRole("combobox", { name: "Filtrar por setor" });
    sectorSelect.focus();
    await act(async () => fireEvent.keyDown(sectorSelect, { key: "Enter" }));
    await click(screen().getByRole("option", { name: "Comercial" }));
    expect(document.querySelector(`[data-map-agent="${BIA_ID}"]`)).not.toBeNull();
    expect(document.querySelector(`[data-map-agent="${ADA_ID}"]`)).toBeNull();
  });

  test("toggles connection layers and highlights connected nodes on hover/pin", async () => {
    await openMap();
    const ownersToggle = screen().getByRole("button", { name: /Responsáveis/ });
    const supsToggle = screen().getByRole("button", { name: /Supervisores/ });
    const asksToggle = screen().getByRole("button", { name: /Repasses/ });

    expect(ownersToggle.getAttribute("aria-pressed")).toBe("true");
    expect(supsToggle.getAttribute("aria-pressed")).toBe("true");
    expect(asksToggle.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelectorAll('.team-map__lines path[data-kind="line"]').length).toBeGreaterThan(0);

    // Turning off Supervisores removes supervisor lines from SVG
    await click(supsToggle);
    expect(supsToggle.getAttribute("aria-pressed")).toBe("false");
    expect(document.querySelectorAll('.team-map__lines path[data-kind="line"]').length).toBe(0);

    // Turn back on and pin focus on an agent card
    await click(supsToggle);
    const adaCard = document.querySelector(`[data-map-agent="${ADA_ID}"]`) as HTMLElement;
    const biaCard = document.querySelector(`[data-map-agent="${BIA_ID}"]`) as HTMLElement;
    await click(adaCard);
    expect(adaCard.getAttribute("data-focus")).toBe("active");
    expect(biaCard.getAttribute("data-focus")).toBe("dim");
    expect(document.querySelector(`.team-map__sup[data-map-sup="${ATLAS_ID}"]`)?.getAttribute("data-focus")).toBe(
      "active",
    );

    // Escape clears pinned focus
    await act(async () => fireEvent.keyDown(window, { key: "Escape" }));
    await settle(2);
    expect(adaCard.getAttribute("data-focus")).toBeNull();
    expect(biaCard.getAttribute("data-focus")).toBeNull();
  });

  test("CSS keeps SVG lines behind opaque nodes and channel columns including [data-none]", () => {
    const css = readFileSync(join(import.meta.dir, "../src/pages/team.css"), "utf8");
    expect(css).toMatch(/\.team-map__lines\s*\{[^}]*z-index:\s*0;/);
    expect(css).toMatch(/\.team-map__cols\s*\{[^}]*z-index:\s*1;/);
    expect(css).toMatch(/\.team-map__band\s*\{[^}]*z-index:\s*1;/);
    expect(css).toMatch(/\.team-map__people\s*\{[^}]*z-index:\s*1;/);
    expect(css).toMatch(/\.team-map__col\[data-none\]\s*\{[^}]*background:\s*var\(--vd-base,\s*var\(--surface\)\);/);
    expect(css).not.toMatch(/\.team-map__col\[data-none\]\s*\{[^}]*background:\s*none;/);
  });
});
