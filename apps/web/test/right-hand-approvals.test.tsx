import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { AgentProposalCard, CardDelegate, Message } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import {
  ATLAS_ID,
  createFakeApi,
  ENG_ID,
  type FakeState,
  LODI_ID,
  NOW,
  ORG_ID,
  seedState,
  withRightHand,
} from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const HOUR = 3_600_000;
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const last = (state: FakeState, method: string) => state.calls.findLast((c) => c.method === method)?.args;
const section = () => within(document.querySelector(".page") as HTMLElement);

/** Atlas's proposal of Nina in #eng, as the right hand left it for `forUserId`. */
const proposal = (delegate: CardDelegate, card: Partial<AgentProposalCard> = {}): Message => ({
  id: "p-1",
  channelId: ENG_ID,
  threadId: null,
  author: { type: "agent", id: ATLAS_ID },
  body: "Proposed a new agent, Nina: server text",
  mentionedAgentIds: [],
  agentRunId: "r-p-1",
  meta: {
    bodyCode: "agent_proposal",
    bodyParams: { name: "Nina" },
    actionCard: {
      kind: "agent_proposal",
      forUserId: delegate.forUserId,
      params: {
        draft: {
          name: "Nina",
          handle: "nina",
          role: "Designer",
          instructions: "Desenha as telas.",
          appearance: null,
          channelIds: [ENG_ID],
          access: [],
          ai: { kind: "model" },
        },
        why: "Você pediu alguém para o design.",
      },
      state: "pending",
      agentId: null,
      decidedByUserId: null,
      decidedAt: null,
      expiresAt: new Date(Date.now() + 20 * HOUR).toISOString(),
      delegate,
      ...card,
    } satisfies AgentProposalCard,
  },
  createdAt: NOW.toISOString(),
});

describe("Doug's page: what it does for me without asking (ADR 0139 §2)", () => {
  test("one switch in the flat list, what never leaves me under it, then two kinds, the budget and the guidance", async () => {
    const state = seedState();
    withRightHand(state);
    await renderApp(`/org/${ORG_ID}/agents/${LODI_ID}`, { api: createFakeApi(state) });
    await settle(6);
    // A row of "Só para você", no card inside the list: its switch, why behind the ⓘ, what never leaves the person.
    const toggle = section().getByRole("switch", { name: "Doug cria e ajusta agentes por você" });
    const row = toggle.closest(".settings-row") as HTMLElement;
    expect(row.parentElement?.classList.contains("rh-flat__list")).toBe(true);
    expect(row.closest(".ac-card")).toBeNull();
    expect(row.querySelector(".settings-row__status")?.textContent).toBe(
      "Nunca sem você: dinheiro, pessoas e cargos, chaves, e-mail, exclusões.",
    );
    expect(within(row).getByText(/Só o que veio de um pedido seu/)).toBeTruthy();
    expect(section().queryByRole("checkbox", { name: "Criar agentes que outros agentes propõem" })).toBeNull();

    await click(toggle);
    expect(last(state, "approvals.setRightHand")).toEqual([ORG_ID, { enabled: true }]);
    // Its kinds, budget and guidance under it, indented to its words.
    const card = row.nextElementSibling as HTMLElement;
    expect(card.classList.contains("rh-flat__sub")).toBe(true);
    await click(within(card).getByRole("checkbox", { name: "Criar agentes que outros agentes propõem" }));
    expect(last(state, "approvals.setRightHand")).toEqual([ORG_ID, { newAgents: false }]);

    const budget = within(card).getByRole("textbox", { name: "Orçamento a mais, por agente" }) as HTMLInputElement;
    expect(budget.value).toBe("20");
    await act(async () => {
      fireEvent.change(budget, { target: { value: "30" } });
      fireEvent.blur(budget);
    });
    await settle(4);
    expect(last(state, "approvals.setRightHand")).toEqual([ORG_ID, { budgetCapNanoUsd: 30_000_000_000 }]);

    const guidance = within(card).getByRole("textbox", { name: "Como Doug decide por você" });
    const guidanceRow = guidance.closest(".settings-row") as HTMLElement;
    expect(guidanceRow).not.toBe(budget.closest(".settings-row"));
    expect(within(guidanceRow).queryByRole("textbox", { name: "Orçamento a mais, por agente" })).toBeNull();
    expect(guidance.getAttribute("aria-describedby")).toBe("rh-guidance-help");
    // The last of the switch's rows.
    expect(guidanceRow.nextElementSibling).toBeNull();
    expect(within(guidanceRow).getByText("Doug lê isto antes de decidir. Opcional.")).toBeTruthy();
    expect(guidance.getAttribute("placeholder")).toContain("Ex.: nada de agente duplicado\n");
    await act(async () => {
      fireEvent.change(guidance, { target: { value: "Nada de agente duplicado." } });
      fireEvent.blur(guidance);
    });
    await settle(4);
    expect(last(state, "approvals.setRightHand")).toEqual([ORG_ID, { guidance: "Nada de agente duplicado." }]);
  });

  test("a kind the person can't decide is greyed, and a pause says why", async () => {
    const state = seedState();
    withRightHand(state);
    state.rightHandApprovals = {
      enabled: true,
      newAgents: true,
      agentChanges: true,
      budgetCapNanoUsd: 20_000_000_000,
      guidance: "",
      pausedAt: null,
      rightHand: { id: LODI_ID, name: "Doug" },
      mayDecide: { newAgents: false, agentChanges: true },
      caps: { decisionsPerDay: 10, newAgentsPerDay: 2, monthNanoUsd: 50_000_000_000 },
      used: { decisionsToday: 0, newAgentsToday: 0, monthNanoUsd: 0 },
    };
    await renderApp(`/org/${ORG_ID}/agents/${LODI_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const box = section().getByRole("checkbox", { name: "Criar agentes que outros agentes propõem" });
    expect(box.hasAttribute("disabled")).toBe(true);
    expect(section().getByText("Você não decide isso hoje")).toBeTruthy();
  });
});

describe("a card the right hand looked at", () => {
  test("approved for me: the card stays with its reason, who approved, what Desfazer does, and Desfazer", async () => {
    const state = seedState();
    withRightHand(state);
    const me = state.me?.user.id ?? "";
    const at = new Date().toISOString();
    state.messages.push(
      proposal(
        {
          agentId: LODI_ID,
          forUserId: me,
          state: "approved",
          reason: "Veio do seu pedido e não há outro igual.",
          decisionId: "d-1",
          at,
          undoUntil: new Date(Date.now() + 24 * HOUR).toISOString(),
        },
        { state: "created", agentId: ATLAS_ID, decidedByUserId: me, decidedAt: at },
      ),
    );
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    const line = screen().getByRole("group", { name: "Atlas propõe um novo agente" });
    // The same card: its reason as its words, who approved where the buttons were, and what Desfazer does under it.
    expect(line.classList.contains("rq--ended")).toBe(true);
    expect(line.querySelector(".rq__wt b")?.textContent).toBe("Nina");
    expect(line.querySelector(".rq__lead")?.textContent).toBe("Veio do seu pedido e não há outro igual.");
    expect(line.querySelector(".rq__answer-text")?.textContent).toContain("Aprovado por Doug em seu nome");
    expect(line.querySelector(".rq__answer-note")?.textContent).toContain("Desfazer arquiva Nina. Vale até");
    await click(within(line).getByRole("button", { name: "Desfazer" }));
    expect(last(state, "approvals.undoRightHand")).toEqual([ORG_ID, "d-1"]);
  });

  test("passed to me says why on the open card; another person reads nothing of it", async () => {
    const state = seedState();
    withRightHand(state);
    const me = state.me?.user.id ?? "";
    const passed = { agentId: LODI_ID, state: "passed" as const, reason: "Já existe a Ada.", at: NOW.toISOString() };
    state.messages.push(proposal({ ...passed, forUserId: me }));
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(6);
    expect(screen().getByText("Doug passou para você: Já existe a Ada.")).toBeTruthy();
    cleanup();

    const other = seedState();
    withRightHand(other);
    other.messages.push(proposal({ ...passed, forUserId: "u-someone" }));
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(other) });
    await settle(6);
    expect(screen().queryByText(/passou para/)).toBeNull();
  });
});
