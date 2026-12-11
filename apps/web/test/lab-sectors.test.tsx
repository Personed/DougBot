import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { Agent, AgentStatus } from "@talos/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { loadSidebarState } from "@/components/shell-events";
import { createFakeApi, LODI_ID, ORG_ID, seedState, withChatPrefs, withRightHand } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * The team's sectors in the conversations (issue #486): each sector a tab after Não lidas and, on Todas, a part of the
 * list that closes, remembered for the person; then every other conversation in one more part. A workspace with no
 * sector keeps one list.
 */

afterEach(() => {
  cleanup();
  localStorage.clear();
  loadSidebarState();
});

type State = ReturnType<typeof seedState>;
const id = (n: number) => `00000000-0000-4000-8000-${(0xc00 + n).toString(16).padStart(12, "0")}`;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const KIARA = id(1);
const SONY = id(2);
const ROSA = id(3);
const MARK = id(4);
const SOLTO = id(5);

/** A team in two sectors and one agent in none, a person and a group; `big` adds ten more agents to the first. */
function scene({ sectors = true, big = false }: { sectors?: boolean; big?: boolean } = {}): State {
  const state = withChatPrefs(withRightHand(seedState()), {});
  const base = state.agents[0] as Agent;
  const doug = state.agents.find((a) => a.id === LODI_ID) as Agent;
  const agent = (agentId: string, name: string): Agent => ({
    ...base,
    id: agentId,
    name,
    handle: name.toLowerCase().replace(/\W+/g, "-"),
    role: "Equipe",
  });
  const more = big ? Array.from({ length: 10 }, (_, i) => agent(id(20 + i), `Analista ${i + 1}`)) : [];
  state.agents = [
    doug,
    agent(KIARA, "Kiara"),
    agent(SONY, "Sony"),
    agent(ROSA, "Rosa"),
    agent(MARK, "Mark"),
    agent(SOLTO, "Solto"),
    ...more,
  ];
  const me = state.members[0];
  state.messages = [];
  state.dms = [];
  const talk = (agentId: string, name: string, minutes: number, unread = 0) => {
    const channelId = `dm-${agentId}`;
    state.dms.push({ channelId, with: { type: "agent", id: agentId, name, handle: null }, unread });
    state.channelMembers[channelId] = [
      { type: "person", id: me?.userId ?? "" },
      { type: "agent", id: agentId },
    ];
    state.messages.push({
      id: `m-${channelId}`,
      channelId,
      threadId: null,
      author: { type: "agent", id: agentId },
      body: `${name} falou`,
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: ago(minutes),
    });
  };
  talk(LODI_ID, "Doug", 1);
  talk(SONY, "Sony", 5, 2);
  talk(KIARA, "Kiara", 10);
  talk(MARK, "Mark", 20, 1);
  talk(ROSA, "Rosa", 30);
  talk(SOLTO, "Solto", 40);
  state.sidebarView = {
    agentSort: "recent",
    showAllAgents: false,
    pins: { agents: [], channels: [], people: [] },
    hiddenAgents: [],
    folders: [{ id: "f1", name: "Minha pasta", items: [`a:${ROSA}`] }],
  };
  state.agentGroups = sectors
    ? [
        { id: "atd", name: "Atendimento", agentIds: [KIARA, SONY, ...more.map((a) => a.id)], color: "lime" },
        { id: "cri", name: "Criação", agentIds: [ROSA, MARK] },
        // Nobody the person talks to: no tab, no part.
        { id: "vazio", name: "Financeiro", agentIds: [] },
      ]
    : [];
  state.agentStatuses = state.agents.map(
    (a): AgentStatus => ({ agentId: a.id, presence: "online", status: null, working: a.id === MARK }) as AgentStatus,
  );
  return state;
}

const go = async (state: State) => {
  const r = await renderApp(`/org/${ORG_ID}/dm/agent/${KIARA}`, { api: createFakeApi(state) });
  await settle(10);
  return r;
};
const side = () => screen().getByRole("navigation", { name: "Navegação do workspace" });
const all = (selector: string) => [...side().querySelectorAll<HTMLElement>(selector)];
const tabs = () => all('[role="tab"]').map((b) => b.textContent?.trim() ?? "");
const parts = () => all(".lab-side__part").map((p) => p.getAttribute("aria-label"));
const namesIn = (part: string) => {
  const el = all(".lab-side__part").find((p) => p.getAttribute("aria-label") === part);
  if (!el) throw new Error(`no part ${part}`);
  return [...el.querySelectorAll(".lab-side__row-name")].map((n) => n.textContent);
};
const part = (name: string) => {
  const el = all(".lab-side__part").find((p) => p.getAttribute("aria-label") === name);
  if (!el) throw new Error(`no part ${name}`);
  return el;
};
const click = (el: Element) => act(async () => fireEvent.click(el));

describe("the team's sectors in the conversations", () => {
  test("Todas stands in the sectors, newest first in each, then the other conversations", async () => {
    await go(scene());
    expect(tabs()).toEqual(["Todas", "Não lidas2", "Atendimento", "Criação", "Minha pasta"]);
    expect(parts()).toEqual(["Atendimento", "Criação", "Outras conversas"]);
    expect(namesIn("Atendimento")).toEqual(["Sony", "Kiara"]);
    expect(namesIn("Criação")).toEqual(["Mark", "Rosa"]);
    expect(namesIn("Outras conversas")).toContain("Solto");
    // The Doug stays alone on top, in no part.
    expect(all(".lab-side__part .lab-side__row-name").map((n) => n.textContent)).not.toContain("Doug");
  });

  test("a part closes and stays closed, its head saying who works and what is unread in it", async () => {
    await go(scene());
    const toggle = part("Criação").querySelector(".lab-side__part-toggle") as HTMLElement;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(part("Criação").querySelector(".lab-side__part-unread")).toBeNull();
    await click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(part("Criação").hasAttribute("data-open")).toBe(false);
    expect(part("Criação").querySelector(".lab-side__part-unread")?.textContent).toBe("1");
    expect(part("Criação").querySelector(".lab-side__part-faces")?.getAttribute("aria-label")).toBe("1 trabalhando");
    // Remembered for this person: the same list drawn again opens closed.
    cleanup();
    await go(scene());
    expect(part("Criação").hasAttribute("data-open")).toBe(false);
    expect(part("Atendimento").hasAttribute("data-open")).toBe(true);
  });

  test("a sector's tab lists its agents alone, with no Doug and no parts", async () => {
    await go(scene());
    const tab = all('[role="tab"]').find((b) => b.textContent?.includes("Criação")) as HTMLElement;
    await click(tab);
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(parts()).toEqual([]);
    expect(all(".lab-side__row-name").map((n) => n.textContent)).toEqual(["Mark", "Rosa"]);
    expect(all(".lab-side__doug")).toHaveLength(0);
  });

  test("a long team's sectors start closed, the rest open", async () => {
    await go(scene({ big: true }));
    expect(part("Atendimento").hasAttribute("data-open")).toBe(false);
    expect(part("Criação").hasAttribute("data-open")).toBe(false);
    expect(part("Outras conversas").hasAttribute("data-open")).toBe(true);
  });

  test("with no sector the list stays one list", async () => {
    await go(scene({ sectors: false }));
    expect(parts()).toEqual([]);
    expect(tabs()).toEqual(["Todas", "Não lidas2", "Minha pasta"]);
    expect(all(".lab-side__list--all .lab-side__row-name").length).toBeGreaterThan(4);
  });
});
