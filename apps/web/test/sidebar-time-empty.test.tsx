import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { cleanup, within } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/**
 * Time in a team's full sidebar is never a bare heading (docs/adr/doug-0055-redesign-vidro.md): a new workspace's agents
 * have no AI yet and are still listed, each saying so quietly; with no agent of its own to list, the section holds the
 * way to the rest (Mais N agentes) or to a first one (Novo agente).
 */

afterEach(() => {
  cleanup();
  localStorage.clear();
});

type State = ReturnType<typeof seedState>;
const go = async (state: State) => {
  await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api: createFakeApi(state) });
  await settle(8);
};
const nav = () => screen().getByRole("navigation", { name: "Navegação do workspace" });
const time = () => within(nav()).getByRole("button", { name: "Time" }).closest(".sidebar__section") as HTMLElement;
const rows = () =>
  [...time().querySelectorAll("[data-agent-row]")].map((r) => [
    r.querySelector(".sidebar__item-label")?.textContent,
    r.querySelector(".sidebar__item-role")?.textContent,
  ]);

describe("Time is never a bare heading", () => {
  test("a new workspace's agents with no AI yet are listed, each with a quiet “sem IA” before its role", async () => {
    const state = seedState();
    state.aiStatus = {
      any: false,
      agents: state.agents.map((a) => ({ agentId: a.id, state: "no_ai" as const, reason: "no_key" as const })),
    };
    await go(state);
    const listed = rows();
    expect(listed.map(([name]) => name)).toEqual(["Ada", "Atlas"]);
    for (const [, line] of listed) expect(line).toStartWith("sem IA");
    const ada = state.agents.find((a) => a.id === ADA_ID);
    expect(listed[0]?.[1]).toBe(["sem IA", ada?.role].filter(Boolean).join(" · "));
  });

  test("an agent with an AI keeps its role alone", async () => {
    const state = seedState();
    state.aiStatus = {
      any: true,
      agents: [
        { agentId: ADA_ID, state: "ready" as const },
        { agentId: ATLAS_ID, state: "no_ai" as const, reason: "no_key" as const },
      ],
    };
    await go(state);
    const [ada, atlas] = rows();
    expect(ada?.[1]).not.toContain("sem IA");
    expect(atlas?.[1]).toStartWith("sem IA");
  });

  test("with no agent at all, Time holds Novo agente for who may create one", async () => {
    const state = seedState();
    state.agents = state.agents.filter((a) => a.builtin === "right_hand");
    await go(state);
    expect(rows()).toEqual([]);
    expect(within(time()).getByRole("button", { name: "Novo agente" })).toBeTruthy();
  });

  test("with every agent hidden from my list, Time points at the rest on Equipe", async () => {
    const state = seedState();
    state.sidebarView = {
      agentSort: "recent",
      showAllAgents: false,
      pins: null,
      hiddenAgents: [ADA_ID, ATLAS_ID],
    } as never;
    await go(state);
    expect(rows()).toEqual([]);
    expect(within(time()).getByRole("link", { name: /2 agentes/ })).toBeTruthy();
  });
});
