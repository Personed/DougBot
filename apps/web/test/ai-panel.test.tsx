import { afterEach, expect, test } from "bun:test";
import type { AiAccounts } from "@talos/client";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, fakeMachinesOf, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

function accountRow(id: string, over: Partial<AiAccounts["accounts"][number]> = {}): AiAccounts["accounts"][number] {
  return {
    id,
    kind: "claude_code",
    label: `Conta ${id}`,
    email: `${id}@acme.com.br`,
    plan: "max",
    status: "active",
    ownerId: "u-walter",
    ownerName: "Walter",
    mine: true,
    usedBy: [],
    usage: {
      source: "probe",
      at: new Date().toISOString(),
      windows: [{ kind: "five_hour", usedPercent: 32, resetsAt: new Date(Date.now() + 3600_000).toISOString() }],
    },
    provider: null,
    keyHint: null,
    machineId: "machine_1",
    computer: "MacBook",
    useOrder: 1,
    standInEffort: null,
    standInModel: null,
    accountRole: "queue",
    policy: null,
    ...over,
  };
}

async function openCockpit(accounts: AiAccounts["accounts"], url = `/org/${ORG_ID}/ai`) {
  const state = seedState();
  const api = createFakeApi(state);
  fakeMachinesOf.get(api)?.setAiAccounts({
    accounts,
    computers: [
      {
        machineId: "machine_1",
        name: "MacBook",
        online: true,
        mine: true,
        canAdd: true,
        keys: true,
        brains: { claude_code: true, codex: true },
      },
    ],
  });
  await renderApp(url, { api });
  await settle(8);
  return state;
}

test("surgical cockpit renders slot badges, guardrail inspector, escalation ladder, and batch actions", async () => {
  const state = await openCockpit([
    accountRow("c1", { label: "Claude Principal", useOrder: 1 }),
    accountRow("r1", { label: "Claude Reserva", useOrder: 2, standInModel: "haiku" }),
    accountRow("iso", { label: "Claude Pessoal", useOrder: null, accountRole: "isolated" }),
  ]);

  expect(screen().getByText("Controle de planos e IAs")).toBeTruthy();
  expect(screen().getByText("Conta #1 · Titular")).toBeTruthy();
  expect(screen().getByText("Reserva #1")).toBeTruthy();
  expect(screen().getByText("Isolada · Dedicada")).toBeTruthy();
  expect(screen().getByLabelText("Escada ativa da fila")).toBeTruthy();

  // Open Guardrail Inspector for Conta #1 and adjust usage ceiling to 70% + uncheck Routines.
  const [firstRulesBtn] = screen().getAllByRole("button", { name: "Regras" });
  if (!firstRulesBtn) throw new Error("missing rules button");
  await act(async () => {
    fireEvent.click(firstRulesBtn);
  });
  await settle(4);

  const inspector = screen().getByTestId("slot-inspector-c1");
  await act(async () => {
    fireEvent.click(within(inspector).getByRole("button", { name: "70%" }));
  });
  await settle(4);

  expect(screen().getByText("Teto 70% (30% livre fora)")).toBeTruthy();
  const originCheck = within(inspector).getByLabelText("Rotinas e crons");
  await act(async () => {
    fireEvent.click(originCheck);
  });
  await settle(4);

  const policyCalls = state.calls.filter((c) => c.method === "machines.setAccountPolicy");
  expect(policyCalls.length).toBeGreaterThanOrEqual(2);
  expect(policyCalls[0]?.args[1]).toBe("c1");

  // Select all editable agents and run a batch update from Agent × Context matrix.
  const selectAll = screen().getByLabelText("Selecionar todos os agentes editáveis");
  await act(async () => {
    fireEvent.click(selectAll);
  });
  await settle(4);

  const batchContext = screen().getByRole("combobox", { name: "Limite de contexto" });
  await act(async () => {
    fireEvent.keyDown(batchContext, { key: "Enter" });
  });
  await settle(4);
  const listbox = within(screen().getByRole("listbox"));
  const opt200 = listbox.getByRole("option", { name: "Limite 200k" });
  await act(async () => {
    opt200.focus();
    fireEvent.keyDown(opt200, { key: "Enter" });
  });
  await settle(4);

  await act(async () => {
    fireEvent.click(screen().getByRole("button", { name: "Aplicar em 2" }));
  });
  await settle(4);

  const batchCalls = state.calls.filter((c) => c.method === "agents.batchAiCockpit");
  expect(batchCalls).toHaveLength(1);
  expect(batchCalls[0]?.args[1]).toMatchObject({
    agentIds: expect.any(Array),
    patch: { contextTokens: 200_000 },
  });
});

test("deep-link ?agent= opens ChangeAiDialog setup wizard directly", async () => {
  await openCockpit(
    [accountRow("c1", { label: "Claude Principal", useOrder: 1 })],
    `/org/${ORG_ID}/ai?agent=${ADA_ID}`,
  );
  expect(screen().getByRole("dialog")).toBeTruthy();
});

test("cockpit lets admins toggle blockPaidApis and run the 0-token queue simulator", async () => {
  const state = await openCockpit([accountRow("c1", { label: "Claude Principal", useOrder: 1 })]);

  const blockSwitch = screen().getByRole("switch", {
    name: "Bloquear APIs pagas (somente assinaturas e modelos gratuitos)",
  });
  await act(async () => {
    fireEvent.click(blockSwitch);
  });
  await settle(6);

  const policyCalls = state.calls.filter((c) => c.method === "orgs.updateGuardrailPolicies");
  expect(policyCalls).toHaveLength(1);
  expect(policyCalls[0]?.args[1]).toMatchObject({
    aiSources: { allowSubscriptions: true, allowFreeModels: true, blockPaidApis: true },
  });

  const simBtn = screen().getByRole("button", { name: "Simular (0 tokens)" });
  await act(async () => {
    fireEvent.click(simBtn);
  });
  await settle(6);

  const simCalls = state.calls.filter((c) => c.method === "agents.simulateAiCockpit");
  expect(simCalls).toHaveLength(1);
  expect(screen().getByText("Ordem avaliada")).toBeTruthy();
});
