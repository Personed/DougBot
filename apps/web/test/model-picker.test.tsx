import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, fakeMachinesOf, meWithRole, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * The model picker in a DM's header: one click opens the agent's AIs as tiles and the shown AI's models, a pick saves
 * at once (Desfazer in the toast), and another AI's tile only shows its models until one is picked.
 */

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(6);
};

/**
 * TALOS opens an agent's DM with its side panel beside it on a wide screen, whose Como pensa says the model: the
 * header's button is there once the panel is closed.
 */
const closeSide = async () => {
  const toggle = document.querySelector(".dm-side-toggle");
  if (toggle?.getAttribute("aria-pressed") === "true") await click(toggle);
};

async function openPicker(state = seedState()) {
  const api = createFakeApi(state);
  await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
  await settle(8);
  await closeSide();
  const header = document.querySelector(".channel__header") as HTMLElement;
  await click(within(header).getByRole("button", { name: "Mudar o modelo de Ada" }));
  const panel = document.querySelector(".mp") as HTMLElement;
  return { state, panel };
}

test("the DM header's button opens the tiles and models; a model of another AI switches only when picked", async () => {
  const { state, panel } = await openPicker();
  expect(panel).toBeTruthy();
  // The tiles: Claude's and ChatGPT's plans on its computer, then the workspace's keys, and connecting one more.
  const tiles = [...panel.querySelectorAll(".mp__tile")].map((b) => b.getAttribute("aria-label"));
  expect(tiles).toContain("Claude");
  expect(tiles).toContain("Conectar uma IA");
  // Showing Claude's models changes nothing yet.
  await click(within(panel).getByRole("button", { name: "Claude" }));
  expect(state.calls.some((c) => c.method === "agents.setBrain")).toBe(false);
  const models = [...panel.querySelectorAll(".mp__model-name")].map((n) => n.textContent);
  expect(models).toEqual(["Automático", "Opus 5.5", "Sonnet 5.5", "Haiku 5.5"]);
  // Automático says what it does, with no tag repeating that it is the default.
  expect(panel.querySelector(".mp__model-tag")).toBeNull();
  expect(within(panel).getByRole("option", { name: /^Automático/ }).textContent).not.toContain("padrão");
  await click(within(panel).getByRole("option", { name: /Opus/ }));
  const call = state.calls.find((c) => c.method === "agents.setBrain");
  expect(call?.args[2]).toMatchObject({ brain: "claude_code", model: "opus" });
  // Saved, with a way back, and still open: its effort is set next.
  expect(document.querySelector(".mp")).toBeTruthy();
  expect(screen().getByRole("button", { name: "Desfazer" })).toBeTruthy();
});

test("the picker opens on the AI the agent thinks with, even when the models come after it", async () => {
  const state = seedState();
  const ada = state.agents.find((a) => a.id === ADA_ID);
  if (ada) ada.model = "gpt-5";
  state.credentials.push({ ...state.credentials[0], id: "cred-oa", provider: "openai", label: "OpenAI" } as never);
  const api = createFakeApi(state);
  const models = api.agents.models;
  let arrive = () => {};
  const held = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  api.agents.models = async () => {
    await held;
    return models();
  };
  await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
  await settle(8);
  await closeSide();
  const header = document.querySelector(".channel__header") as HTMLElement;
  await click(within(header).getByRole("button", { name: "Mudar o modelo de Ada" }));
  await act(async () => arrive());
  await settle(8);
  const open = document.querySelector('.mp .mp__tile[aria-pressed="true"]');
  expect(open?.getAttribute("aria-label")).toBe("OpenAI por chave de API");
});

test("who can't change it reads what it thinks with, with nothing to press", async () => {
  const state = seedState();
  const ada = state.agents.find((a) => a.id === ADA_ID);
  if (ada) ada.ownerUserId = "someone_else";
  meWithRole(state, []);
  const api = createFakeApi(state);
  await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
  await settle(8);
  await closeSide();
  const header = document.querySelector(".channel__header") as HTMLElement;
  expect(within(header).queryByRole("button", { name: "Mudar o modelo de Ada" })).toBeNull();
  expect(header.querySelector(".mp-label")?.textContent).toBeTruthy();
});

test("a reply Automático gave with another model names neither; its button opens the key's dialog on the one that answered", async () => {
  const state = seedState();
  state.messages.push({
    id: "msg-standin",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "Feito.",
    mentionedAgentIds: [],
    agentRunId: "r-standin",
    meta: {
      modelStandIn: {
        auto: true,
        plan: "OpenCode Go",
        model: "glm-5.3",
        machineId: "machine_1",
        account: "acct_go",
      },
    },
    createdAt: new Date().toISOString(),
  });
  const api = createFakeApi(state);
  fakeMachinesOf.get(api)?.setAiAccounts({
    accounts: [
      {
        id: "acct_go",
        kind: "claude_code",
        label: "OpenCode Go",
        email: null,
        plan: null,
        status: "active",
        ownerId: "u-walter",
        ownerName: "Walter",
        mine: true,
        usedBy: ["Ada"],
        usage: null,
        provider: "opencode",
        keyHint: "AbCd",
        machineId: "machine_1",
        computer: "MacBook",
      },
    ],
    computers: [],
  });
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
  await settle(8);
  const line = [...document.querySelectorAll(".cn-pill")].find((p) =>
    p.textContent?.includes("recusou um modelo do Automático"),
  ) as HTMLElement;
  expect(line).toBeTruthy();
  expect(line.textContent).not.toMatch(/GLM|MiniMax/);
  await click(within(line).getByRole("button", { name: "Usar o que respondeu em todos" }));
  const dialog = screen().getByRole("dialog");
  expect(
    within(dialog)
      .getByRole("radio", { name: /^GLM-5\.3(?! Flash)/ })
      .getAttribute("aria-checked"),
  ).toBe("true");
  await act(async () => fireEvent.keyDown(dialog, { key: "Escape" }));
  await settle(4);
  await click(within(line).getByRole("button", { name: "Escolher modelo" }));
  expect(document.querySelector(".mp")).toBeTruthy();
});

test("on an API key with a fixed model the picker's ramp has the three levels the API takes, none chosen yet", async () => {
  const { state, panel } = await openPicker();
  const ramp = within(panel).getByRole("slider", { name: "Esforço" });
  // Under the model it is of, on one plate with it.
  expect(ramp.closest(".mp__chosen")?.querySelector('[role="option"][aria-selected="true"]')).toBeTruthy();
  expect(ramp.getAttribute("aria-valuemax")).toBe("3");
  expect(ramp.getAttribute("aria-valuetext")).toBe("Padrão do modelo");
  await act(async () => fireEvent.keyDown(ramp, { key: "ArrowRight" }));
  await settle(6);
  expect(state.calls.find((c) => c.method === "agents.setBrain")?.args[2]).toEqual({ brain: "model", effort: "low" });
});

/*
 * The same picker where the agent's own page changes its AI: "Pensa com" in Ajustes and the IA row of its front open
 * it in a dialog, and its "Mais opções" is the full "Quem pensa".
 */

test("Ajustes' Pensa com opens the picker; a model saves at once, and Mais opções opens the full Quem pensa", async () => {
  const state = seedState();
  await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=overview`, { api: createFakeApi(state) });
  await settle(8);
  await click(screen().getByRole("button", { name: "Mudar quem pensa" }));
  const picker = document.querySelector(".mp-dialog") as HTMLElement;
  expect(picker.getAttribute("role")).toBe("dialog");
  const tiles = [...picker.querySelectorAll(".mp__tile")].map((b) => b.getAttribute("aria-label"));
  expect(tiles).toContain("Claude");
  await click(within(picker).getByRole("button", { name: "Claude" }));
  await click(within(picker).getByRole("option", { name: /Opus/ }));
  expect(state.calls.find((c) => c.method === "agents.setBrain")?.args[2]).toMatchObject({
    brain: "claude_code",
    model: "opus",
  });
  // Still open, for its effort; everything else is the full dialog in its place.
  await click(within(document.querySelector(".mp-dialog") as HTMLElement).getByRole("button", { name: "Mais opções" }));
  expect(document.querySelector(".mp-dialog")).toBeNull();
  expect(screen().getByRole("dialog", { name: /^Quem pensa/ })).toBeTruthy();
});

test("the front's IA row opens the picker in place, never the Painel de IA", async () => {
  const { router } = await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}`, { api: createFakeApi(seedState()) });
  await settle(8);
  await click(screen().getByRole("button", { name: "Trocar a IA" }));
  expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/agents/${ADA_ID}`);
  const picker = document.querySelector(".mp-dialog") as HTMLElement;
  expect(picker.querySelectorAll(".mp__tile").length).toBeGreaterThan(0);
  expect(picker.querySelectorAll(".mp__model").length).toBeGreaterThan(0);
  await click(within(picker).getByRole("button", { name: "Fechar" }));
  expect(document.querySelector(".mp-dialog")).toBeNull();
});
