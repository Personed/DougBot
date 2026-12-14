import { afterEach, describe, expect, test } from "bun:test";
import { ApiError } from "@talos/client";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, fakeAgentBrain, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(3);
};

const openMenu = async (button: Element) => {
  (button as HTMLElement).focus();
  await act(async () => {
    fireEvent.keyDown(button, { key: "Enter" });
    fireEvent.keyUp(button, { key: "Enter" });
  });
  await settle(2);
  return screen().getByRole("menu");
};

const card = () => screen().getByRole("region", { name: "Prioridade e fallback de IA" });

function setupBrainWorld(patch: Parameters<typeof fakeAgentBrain>[1] = {}) {
  const state = seedState();
  const baseCreatedAt = state.credentials[0]?.createdAt ?? new Date().toISOString();
  state.credentials.push({
    id: "cred-openai",
    provider: "openai",
    label: "OpenAI Backup",
    keyHint: "99ab",
    createdAt: baseCreatedAt,
    revokedAt: null,
  });
  const api = createFakeApi(state);
  const initialBrain = fakeAgentBrain(ADA_ID, {
    brain: "claude_code",
    effectiveModel: "sonnet",
    keys: [
      { id: "cred-1", provider: "anthropic", label: "Claude da Acme" },
      { id: "cred-openai", provider: "openai", label: "OpenAI Backup" },
    ],
    ...patch,
  });
  api.agents.brain = async () => structuredClone(initialBrain);
  return { state, api };
}

describe("Fallback & priority order inside bot settings", () => {
  test("configures custom mixed API + plan order, reorders, sets model & effort, and saves payload", async () => {
    const { state, api } = setupBrainWorld();
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=fallback`, { api });
    await settle(8);

    // Primary #1 row renders read-only alongside default Inherit mode.
    expect(within(card()).getByTestId("fb-primary").textContent).toContain("Principal");
    expect(within(card()).getByRole("radio", { name: "Seguir padrão do workspace" }).getAttribute("aria-checked")).toBe(
      "true",
    );

    // Switch to custom mode -> shows empty state and Add button.
    await click(within(card()).getByRole("radio", { name: "Ordem própria" }));
    expect(card().textContent).toContain("Adicione pelo menos um provedor ou plano abaixo");

    // Add OpenAI API key slot (#2).
    const addBtn = within(card()).getByRole("button", { name: "Adicionar provedor ou plano" });
    const menu1 = await openMenu(addBtn);
    await click(within(menu1).getByRole("menuitem", { name: /OpenAI/ }));

    expect(within(card()).getByTestId("fb-slot-0").textContent).toContain("#2");
    expect(within(card()).getByTestId("fb-slot-0").textContent).toContain("OpenAI");
    // Shows paid API backup notice because primary #1 is a computer plan (claude_code).
    expect(card().textContent).toContain("Reservas via chave de API paga");

    // Change slot #2 model to GPT-5 and effort to Alto.
    const modelSelect = within(card()).getByRole("combobox", { name: "OpenAI · Modelo" });
    await click(modelSelect);
    await click(screen().getByRole("option", { name: "GPT-5" }));
    const effortSelect = within(card()).getByRole("combobox", { name: "OpenAI · Nível de esforço" });
    await click(effortSelect);
    await click(screen().getByRole("option", { name: "Alto" }));

    // Add ChatGPT (Codex) plan on MacBook as slot #3.
    const menu2 = await openMenu(within(card()).getByRole("button", { name: "Adicionar provedor ou plano" }));
    await click(within(menu2).getByRole("menuitem", { name: /ChatGPT/ }));
    expect(within(card()).getByTestId("fb-slot-1").textContent).toContain("#3");
    expect(within(card()).getByTestId("fb-slot-1").textContent).toContain("ChatGPT");

    // Move ChatGPT (#3) above OpenAI (#2).
    await click(within(card()).getByRole("button", { name: "ChatGPT · Subir prioridade" }));
    expect(within(card()).getByTestId("fb-slot-0").textContent).toContain("ChatGPT");
    expect(within(card()).getByTestId("fb-slot-1").textContent).toContain("OpenAI");

    // Click Save -> verify exact API payload.
    await click(within(card()).getByRole("button", { name: "Salvar ordem" }));
    const saveCall = state.calls.filter((c) => c.method === "agents.setBrain").at(-1)?.args[2] as Record<
      string,
      unknown
    >;
    expect(saveCall.fallbackMode).toBe("custom");
    expect(saveCall.fallbacks).toEqual([
      expect.objectContaining({ kind: "codex", machineId: "machine_1", model: null }),
      expect.objectContaining({
        kind: "api",
        provider: "openai",
        credentialId: "cred-openai",
        model: "gpt-5",
        effort: "high",
      }),
    ]);

    // Remove one slot and switch to pinned mode.
    await click(within(card()).getByRole("button", { name: "ChatGPT · Remover" }));
    expect(within(card()).queryByTestId("fb-slot-1")).toBeNull();
    await click(within(card()).getByRole("radio", { name: "Só a IA principal" }));
    await click(within(card()).getByRole("button", { name: "Salvar ordem" }));
    const pinCall = state.calls.filter((c) => c.method === "agents.setBrain").at(-1)?.args[2] as Record<
      string,
      unknown
    >;
    expect(pinCall).toEqual({ fallbackMode: "pinned" });
  });

  test("handles read-only viewers, surfaces server error toasts, and drills in from LabProfile", async () => {
    // 1) Read-only (canEdit: false) disables mode radio group and hides Save button.
    const { api: roApi } = setupBrainWorld({ canEdit: false });
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=fallback`, { api: roApi });
    await settle(8);
    expect(within(card()).queryByRole("button", { name: "Salvar ordem" })).toBeNull();
    expect(
      within(card()).getByRole("radio", { name: "Ordem própria" }).getAttribute("aria-disabled") ??
        (within(card()).getByRole("radio", { name: "Ordem própria" }) as HTMLButtonElement).disabled,
    ).toBeTruthy();

    cleanup();

    // 2) Server error toast on brain.fallback_system_mode.
    const { api: errApi } = setupBrainWorld();
    errApi.agents.setBrain = async () => {
      throw new ApiError(400, "brain.fallback_system_mode", "system mode unsupported");
    };
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=fallback`, { api: errApi });
    await settle(8);
    await click(within(card()).getByRole("radio", { name: "Só a IA principal" }));
    await click(within(card()).getByRole("button", { name: "Salvar ordem" }));
    expect(screen().getByText(/usuário único|Single-user/i)).toBeTruthy();

    cleanup();

    // 3) LabProfile shows custom summary row under Cérebro and drills down on click.
    const state = seedState();
    const firstOrg = state.me?.organizations[0];
    if (firstOrg) {
      firstOrg.chatPrefs = { advanced: false };
      firstOrg.agentStyle = "simple";
    }
    const firstAgent = state.agents[0];
    if (firstAgent) {
      firstAgent.brain = { kind: "claude_code", model: "sonnet", fallbackMode: "custom", fallbackCount: 2 };
    }
    const api = createFakeApi(state);
    api.agents.brain = async () =>
      fakeAgentBrain(ADA_ID, {
        brain: "claude_code",
        effectiveModel: "sonnet",
        fallbackMode: "custom",
        fallbacks: [
          {
            id: "00000000-0000-4000-8000-000000000001",
            position: 0,
            kind: "api",
            provider: "openai",
            credentialId: "cred-openai",
            credentialLabel: "OpenAI Backup",
            machineId: null,
            machineName: null,
            machineAccountId: null,
            accountLabel: null,
            model: "gpt-5",
            effort: "medium",
            ready: true,
            unavailableReason: null,
          },
          {
            id: "00000000-0000-4000-8000-000000000002",
            position: 1,
            kind: "codex",
            provider: null,
            credentialId: null,
            credentialLabel: null,
            machineId: "machine_1",
            machineName: "MacBook",
            machineAccountId: null,
            accountLabel: null,
            model: null,
            effort: null,
            ready: true,
            unavailableReason: null,
          },
        ],
      });
    await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}`, { api });
    await settle(8);
    const fbRow = screen().getByRole("button", { name: /Prioridade e fallback de IA/ });
    expect(fbRow.textContent).toContain("Ordem própria (+2)");
    await click(fbRow);
    await settle(6);
    expect(within(card()).getByTestId("fb-slot-0").textContent).toContain("OpenAI");
  });
});
