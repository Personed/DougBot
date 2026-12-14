import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { AgentBrain } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { pillWords } from "@/components/ai/LabModelPicker";
import {
  ADA_ID,
  createFakeApi,
  fakeAgentBrain,
  LODI_ID,
  meWithRole,
  ORG_ID,
  seedState,
  withChatPrefs,
  withRightHand,
} from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * The lab's header picker (a DM in the lab's shape): the pill says "<model> <effort>", one click opens the AIs as a grid
 * of logos and the shown one's models in groups, the search filters them, a pick saves at once (Desfazer in the
 * toast), and whoever can't change the agent reads the pill with nothing to press.
 */

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(6);
};

function labState() {
  const state = seedState();
  withChatPrefs(state, { advanced: false });
  return state;
}

async function openLab(state = labState()) {
  const api = createFakeApi(state);
  await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
  await settle(8);
  const header = document.querySelector(".lab-head") as HTMLElement;
  return { state, header };
}

async function openPicker(seed?: ReturnType<typeof labState>) {
  const { state, header } = await openLab(seed);
  const trigger = within(header).getByRole("button", { name: /^Mudar o modelo de Ada/ });
  await click(trigger);
  return { state, trigger, panel: document.querySelector(".mpl") as HTMLElement };
}

test("the lab's header pill opens the AIs as a strip and the shown one's models", async () => {
  const { trigger, panel } = await openPicker();
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(panel).toBeTruthy();
  const tabs = within(panel).getAllByRole("tab");
  expect(tabs.map((b) => b.getAttribute("title"))).toContain("Claude");
  // One AI shown at a time, the rest reachable by the keys.
  expect(tabs.filter((b) => b.getAttribute("aria-selected") === "true")).toHaveLength(1);
  expect(within(panel).getByRole("button", { name: "Conectar uma IA" })).toBeTruthy();
  expect(within(panel).getByRole("listbox")).toBeTruthy();
  expect(within(panel).getByRole("textbox", { name: "Buscar modelos" })).toBeTruthy();
});

test("Claude's models in its account's group; the search filters; a pick saves the agent's model", async () => {
  // Ada is mine, so a plan's pick (only its owner talks to it then) keeps her conversation and her pill.
  const mine = labState();
  const ada = mine.agents.find((a) => a.id === ADA_ID);
  if (ada && mine.me) ada.ownerUserId = mine.me.user.id;
  const { state, panel } = await openPicker(mine);
  await click(within(panel).getByRole("tab", { name: "Claude" }));
  expect(state.calls.some((c) => c.method === "agents.setBrain")).toBe(false);
  const names = [...panel.querySelectorAll(".mpl__model-name")].map((n) => n.textContent);
  expect(names).toEqual(["Automático", "Opus 5.5", "Sonnet 5.5", "Haiku 5.5"]);
  expect(panel.querySelectorAll(".mpl__group-name").length).toBeGreaterThan(0);
  const search = within(panel).getByRole("textbox", { name: "Buscar modelos" });
  await act(async () => fireEvent.change(search, { target: { value: "son" } }));
  await settle(2);
  expect([...panel.querySelectorAll(".mpl__model-name")].map((n) => n.textContent)).toEqual(["Sonnet 5.5"]);
  await act(async () => fireEvent.change(search, { target: { value: "" } }));
  await settle(2);
  // The model first: the card stays open and the effort opens right under the row picked, on one plate with it.
  await act(async () => fireEvent.click(within(panel).getByRole("option", { name: /Opus/ })));
  expect(document.querySelector(".mpl")).toBe(panel);
  const plate = panel.querySelector(".mpl__chosen") as HTMLElement;
  expect(plate.querySelector(".mpl__model-name")?.textContent).toBe("Opus 5.5");
  expect(within(plate).getByRole("slider", { name: "Esforço" })).toBeTruthy();
  expect(panel.querySelectorAll(".mpl__effort")).toHaveLength(1);
  await settle(6);
  const call = state.calls.find((c) => c.method === "agents.setBrain");
  expect(call?.args[2]).toMatchObject({ brain: "claude_code", model: "opus" });
  // Saved, the card is still there, the effort under Opus.
  expect(document.querySelector(".mpl .mpl__chosen .mpl__model-name")?.textContent).toBe("Opus 5.5");
  expect(screen().getByRole("button", { name: "Desfazer" })).toBeTruthy();
});

test("efforts asked while one saves go one at a time, and the last wins", async () => {
  const state = labState();
  const ada = state.agents.find((a) => a.id === ADA_ID);
  if (ada && state.me) ada.ownerUserId = state.me.user.id;
  const api = createFakeApi(state);
  const sent: unknown[] = [];
  const ends: (() => void)[] = [];
  let effort = "medium";
  const view = () =>
    fakeAgentBrain(ADA_ID, {
      brain: "claude_code",
      model: "opus",
      effectiveModel: "opus",
      effort,
    } as Partial<AgentBrain>);
  api.agents.brain = async () => view();
  api.agents.setBrain = async (_org, _id, input) => {
    sent.push(input.effort);
    await new Promise<void>((end) => ends.push(end));
    effort = input.effort as string;
    return view();
  };
  await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
  await settle(8);
  const header = document.querySelector(".lab-head") as HTMLElement;
  await click(within(header).getByRole("button", { name: /^Mudar o modelo de Ada/ }));
  const slider = () => document.querySelector(".mpl [role=slider]") as HTMLElement;
  const key = (k: string) => act(async () => fireEvent.keyDown(slider(), { key: k }));
  const was = slider().getAttribute("aria-valuetext");
  await key("ArrowRight");
  await key("ArrowRight");
  await key("ArrowLeft");
  await key("ArrowLeft");
  // Four asked, back where it was: one in flight, nothing beside it.
  expect(sent).toEqual(["high"]);
  expect(slider().getAttribute("aria-valuetext")).toBe(was);
  await act(async () => ends[0]?.());
  await settle(4);
  expect(sent).toEqual(["high", "medium"]);
  expect(slider().getAttribute("aria-valuetext")).toBe(was);
  await act(async () => ends[1]?.());
  await settle(6);
  expect(slider().getAttribute("aria-valuetext")).toBe(was);
  expect(effort).toBe("medium");
});

test("the arrow keys move along the strip and show that AI's models", async () => {
  const { panel } = await openPicker();
  const tabs = within(panel).getAllByRole("tab");
  if (tabs.length < 2) return;
  const first = tabs.find((b) => b.getAttribute("aria-selected") === "true") as HTMLElement;
  first.focus();
  await act(async () => fireEvent.keyDown(first, { key: "ArrowDown" }));
  await settle(2);
  const now = within(panel)
    .getAllByRole("tab")
    .find((b) => b.getAttribute("aria-selected") === "true");
  expect(now).not.toBe(first);
  expect(document.activeElement).toBe(now as HTMLElement);
});

test("who can't change the agent reads the pill, with nothing to press", async () => {
  const state = labState();
  const ada = state.agents.find((a) => a.id === ADA_ID);
  if (ada) ada.ownerUserId = "someone_else";
  meWithRole(state, []);
  const { header } = await openLab(state);
  expect(within(header).queryByRole("button", { name: /^Mudar o modelo de Ada/ })).toBeNull();
  const pill = header.querySelector(".mpl-trigger[data-readonly]");
  expect(pill?.textContent).toBeTruthy();
  expect(pill?.getAttribute("title")).toContain("Só admins");
});

/*
 * The team's right hand thinks with each person's own AI (ADR 0137 §11): the pill opens for any member, lists their
 * plans (never the workspace's API key), saves `scope: "mine"` and goes back to the workspace's AI from the foot.
 */
async function openDoug(onPlan: boolean | null) {
  const state = withRightHand(labState(), { brain: { kind: "claude_code", model: "Opus 5.5" } });
  meWithRole(state, []);
  const me = state.me?.user.id;
  const api = createFakeApi(state);
  const sent: unknown[] = [];
  const view = (): AgentBrain =>
    fakeAgentBrain(LODI_ID, {
      scope: "mine",
      brain: onPlan ? "claude_code" : "model",
      ...(onPlan ? { account: "acc-ana", model: "opus", effectiveModel: "opus" } : {}),
      accounts:
        onPlan === null
          ? []
          : [
              {
                id: "acc-ana",
                kind: "claude_code",
                label: "Trabalho",
                ownerId: me,
                mine: true,
                status: "active",
                shared: true,
                usedBy: [],
              } as never,
            ],
      onlyOwner: true,
      ownSignIn: false,
      workspaceAi: { brain: "model", ownerId: null, servesYou: true, key: { provider: "openai", label: "OpenAI" } },
    });
  api.agents.brain = async () => view();
  api.agents.setBrain = async (_org, _id, input) => {
    sent.push(input);
    return view();
  };
  await renderApp(`/org/${ORG_ID}/dm/agent/${LODI_ID}`, { api });
  await settle(8);
  const header = document.querySelector(".lab-head") as HTMLElement;
  const trigger = within(header).getByRole("button", { name: /^Mudar o modelo de Doug/ });
  await click(trigger);
  return { sent, panel: document.querySelector(".mpl") as HTMLElement };
}

test("a member opens Doug's pill: their own plans, a pick saved as theirs alone", async () => {
  const { sent, panel } = await openDoug(true);
  const tabs = within(panel).getAllByRole("tab");
  expect(tabs.map((b) => b.getAttribute("title"))).toEqual(["Claude"]);
  expect(panel.textContent).toContain("Vale só para a sua conversa com o Doug.");
  await click(within(panel).getByRole("option", { name: /Sonnet/ }));
  // Sonnet is the plan's default: saved as null, "the brain's default".
  expect(sent[0]).toMatchObject({ scope: "mine", brain: "claude_code", model: null });
  expect(screen().getByText(/Sua conversa com o Doug agora pensa com Sonnet 5.5/)).toBeTruthy();
  expect(screen().getByRole("button", { name: "Desfazer" })).toBeTruthy();
});

test("Doug's pill goes back to the workspace's AI from its foot, with Desfazer", async () => {
  const { sent, panel } = await openDoug(true);
  await click(within(panel).getByRole("button", { name: "Usar a do workspace" }));
  expect(sent[0]).toEqual({ brain: "model", scope: "mine" });
  expect(screen().getByText("Sua conversa com o Doug voltou a pensar com a IA do workspace.")).toBeTruthy();
  await click(screen().getByRole("button", { name: "Desfazer" }));
  expect(sent[1]).toMatchObject({ scope: "mine", brain: "claude_code", account: "acc-ana", model: "opus" });
});

test("with no plan of their own, Doug's card offers to connect one", async () => {
  const { panel } = await openDoug(null);
  expect(within(panel).queryAllByRole("tab")).toHaveLength(0);
  expect(within(panel).queryByRole("button", { name: "Conectar uma IA" })).toBeNull();
  expect(within(panel).queryByRole("listbox")).toBeNull();
  expect(within(panel).getByRole("button", { name: "Conectar meu plano" })).toBeTruthy();
  expect(within(panel).queryByRole("button", { name: "Usar a do workspace" })).toBeNull();
});

/*
 * Calm chat (docs/adr/doug-0046-conversation-without-technique.md, addendum 2026-12-09): the picker stays in the
 * header with "Mostrar o que os agentes fizeram" off, and its pill says the model and the effort after the logo.
 */
test("calm chat keeps the header's model picker", async () => {
  const state = labState();
  for (const o of state.me?.organizations ?? []) o.showActivity = false;
  const { header } = await openLab(state);
  const trigger = within(header).getByRole("button", { name: /^Mudar o modelo de Ada/ });
  expect(trigger.querySelector(".mpl-trigger__text")?.textContent).toBe("Sonnet 5.5");
  await click(trigger);
  const panel = document.querySelector(".mpl") as HTMLElement;
  expect(panel.querySelector(".mpl__rail .mpl__tabs")).toBeTruthy();
  expect(within(panel).getByText("Vale a partir da próxima resposta.")).toBeTruthy();
});

test("a Gemini slug's pill reads its model and the level in its name, not the stored effort", async () => {
  const state = labState();
  const ada = state.agents.find((a) => a.id === ADA_ID);
  if (ada) ada.brain = { kind: "antigravity", model: "gemini-4-neon-high", computer: "MacBook" };
  const { header } = await openLab(state);
  const pill = header.querySelector(".mpl-trigger") as HTMLElement;
  expect(pill.querySelector(".mpl-trigger__text")?.textContent).toBe("Gemini 4 Neon");
  expect(pill.querySelector(".mpl-trigger__effort")?.textContent).toBe("Alto");
  expect(pill.textContent).not.toContain("gemini-4-neon-high");
});

test("the pill says the model beside the logo, never the AI twice", () => {
  expect(pillWords("Claude · Opus 5.5", "Claude", "Automático")).toBe("Opus 5.5");
  expect(pillWords("Claude Sonnet 5.5", "Claude", "Automático")).toBe("Sonnet 5.5");
  expect(pillWords("Automático · Gemini", "Gemini", "Automático")).toBe("Automático");
  expect(pillWords("Claude · Opus 5.5", null, "Automático")).toBe("Claude/Opus 5.5");
  expect(pillWords("GPT-5", "OpenAI", "Automático")).toBe("GPT-5");
});
