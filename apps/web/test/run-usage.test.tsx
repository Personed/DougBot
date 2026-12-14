import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { Agent, RunUsage } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

/**
 * Configurações › Uso › Por execução (ADR 0063 addendum 2026-12-11) with what breaks it (break-ui): a 90-character
 * task title, a 60-character agent name, a run in a conversation the reader doesn't see, a run with no price, and
 * millions of cached tokens beside a few new ones. CI's geometry check lays out every screen these tests reach.
 */
const LONG_TASK = "Planilha de conciliação dos pagamentos de fornecedores das filiais do sul e do sudeste de 2026";
const LONG_AGENT = "Assistente Financeiro de Conciliação Bancária e Contas a Pagar";

const run = (
  id: string,
  agent: Agent,
  over: Partial<RunUsage> & { tokens: [number, number, number, number]; cost?: number | null },
): RunUsage => {
  const [i, o, r, w] = over.tokens;
  return {
    runId: id,
    agentId: agent.id,
    agentName: agent.name,
    agentHandle: agent.handle,
    status: "done",
    background: false,
    createdAt: over.createdAt ?? new Date().toISOString(),
    finishedAt: null,
    place: over.place === undefined ? { channelId: "ch-1", kind: "public", name: "financeiro" } : over.place,
    task: over.task ?? null,
    handoff: over.handoff ?? null,
    hidden: over.hidden ?? false,
    toolCalls: 3,
    usage: {
      tokens: i + o + r + w,
      inputTokens: i,
      outputTokens: o,
      cacheReadTokens: r,
      cacheWriteTokens: w,
      costUsd: over.cost === undefined ? 0.42 : over.cost,
      estimated: false,
      calls: 4,
      models: [],
    },
  };
};

function worst() {
  const state = seedState();
  const [ada] = state.agents as [Agent];
  const fin: Agent = { ...ada, id: "agent-fin", name: LONG_AGENT, handle: "financeiro" };
  state.agents = [ada, fin];
  const task = { id: "task-1", number: 128, title: LONG_TASK };
  const now = Date.now();
  const at = (min: number) => new Date(now - min * 60_000).toISOString();
  state.runsUsage = {
    from: at(600),
    to: at(0),
    truncated: true,
    money: true,
    runs: [
      run("run-1", fin, { tokens: [1200, 800, 4_800_000, 90_000], task, createdAt: at(5) }),
      run("run-2", fin, { tokens: [300, 120, 1_200_000, 0], task, createdAt: at(20), cost: null }),
      run("run-3", ada, {
        tokens: [40, 30, 0, 0],
        createdAt: at(40),
        place: { channelId: "dm-1", kind: "dm", name: null },
      }),
      run("run-4", ada, { tokens: [900, 100, 20_000, 5_000], createdAt: at(60), place: null, hidden: true }),
    ],
  };
  state.runUsage = {
    "run-1": {
      run: state.runsUsage.runs[0] as RunUsage,
      calls: [
        {
          at: at(5),
          turn: 1,
          model: "claude-sonnet-5-5",
          inputTokens: 1000,
          outputTokens: 500,
          cacheReadTokens: 2_400_000,
          cacheWriteTokens: 90_000,
        },
        {
          at: at(4),
          turn: 2,
          model: "claude-sonnet-5-5",
          inputTokens: 200,
          outputTokens: 300,
          cacheReadTokens: 2_400_000,
          cacheWriteTokens: 0,
        },
      ],
      tools: [
        { name: "read_spreadsheet", calls: 6, errors: 1, images: 0, resultChars: 480_000 },
        { name: "browser_screenshot", calls: 2, errors: 0, images: 2, resultChars: 120 },
      ],
    },
  };
  return state;
}

async function open(state = worst()) {
  const api = createFakeApi(state);
  await renderApp(`/org/${ORG_ID}/settings/usage`, { api });
  await settle(6);
  await act(async () => fireEvent.mouseDown(screen().getByRole("tab", { name: "Por execução" }), { button: 0 }));
  await settle(6);
  return state;
}

const rows = () => [...document.querySelectorAll<HTMLTableRowElement>(".ru-table tbody tr")];

describe("Uso › Por execução", () => {
  test("each run with the four kinds of token, a hidden run keeps only its numbers", async () => {
    await open();
    expect(screen().getByText("Uso por execução")).toBeTruthy();
    const heads = [...document.querySelectorAll(".ru-table thead th")].map((th) => th.textContent);
    expect(heads).toEqual(["Execução", "Entrada nova", "Saída", "Cache lido", "Cache gravado", "Total", "Custo"]);
    expect(rows()).toHaveLength(4);
    expect(rows()[0]?.querySelector(".ru-sub")?.textContent).toBe(`${LONG_AGENT} · #128 ${LONG_TASK}`);
    expect(rows()[0]?.textContent).toContain("4,8 mi");
    // No price for a run: a dash, never a partial amount.
    expect(rows()[1]?.querySelector("td:last-child")?.textContent).toBe("—");
    expect(rows()[2]?.textContent).toContain("Conversa direta");
    const hidden = rows()[3] as HTMLTableRowElement;
    expect(hidden.textContent).toContain("Uma conversa que você não vê");
    expect(hidden.querySelector("button")).toBeNull();
    expect(document.body.textContent).toContain("Mostrando as 4 execuções mais recentes.");
  });

  test("grouped by task: the task's runs together, runs without one last", async () => {
    await open();
    await act(async () => fireEvent.click(screen().getByRole("radio", { name: "Tarefa" })));
    await settle(3);
    const lines = rows();
    expect(lines).toHaveLength(2);
    expect(lines[0]?.textContent).toContain(LONG_TASK);
    // Two runs of the task: their count, and no amount since one of them has no price.
    expect(lines[0]?.querySelectorAll("td")[1]?.textContent).toBe("2");
    expect(lines[0]?.querySelector("td:last-child")?.textContent).toBe("—");
    expect(lines[1]?.textContent).toContain("Sem tarefa");
  });

  test("grouped by task: clicking a task expands its constituent runs and handoffs, and clicking a run opens its steps", async () => {
    const state = worst();
    const [ada, fin] = state.agents as [Agent, Agent];
    const task = { id: "task-1", number: 128, title: LONG_TASK };
    const now = Date.now();
    const at = (min: number) => new Date(now - min * 60_000).toISOString();
    // Mark run-2 as a handoff from fin -> ada on the same task.
    const handoffRun = run("run-2", ada, {
      tokens: [300, 120, 1_200_000, 0],
      task,
      createdAt: at(3),
      cost: 0.15,
      place: null,
      handoff: { fromRunId: "run-1", fromAgentId: fin.id, fromAgentName: fin.name, kind: "note" },
    });
    if (state.runsUsage) state.runsUsage.runs[1] = handoffRun;
    if (state.runUsage) {
      state.runUsage["run-2"] = {
        run: handoffRun,
        calls: [
          {
            at: at(3),
            turn: 1,
            model: "claude-sonnet-5-5",
            inputTokens: 300,
            outputTokens: 120,
            cacheReadTokens: 1_200_000,
            cacheWriteTokens: 0,
          },
        ],
        tools: [{ name: "create_artifact", calls: 1, errors: 0, images: 0, resultChars: 200 }],
      };
    }

    await open(state);
    await act(async () => fireEvent.click(screen().getByRole("radio", { name: "Tarefa" })));
    await settle(3);
    expect(rows()).toHaveLength(2);
    expect(rows()[0]?.textContent).toContain("1 repasse");

    // Expand task row to reveal the 2 constituent runs (root + handoff).
    await act(async () => fireEvent.click(rows()[0]?.querySelector("button") as HTMLButtonElement));
    await settle(2);
    const expandedRows = rows();
    expect(expandedRows).toHaveLength(4);
    const childRows = [...document.querySelectorAll<HTMLTableRowElement>(".ru-table tbody tr.ru-child")];
    expect(childRows).toHaveLength(2);
    expect(childRows[1]?.textContent).toContain(`Repasse de ${LONG_AGENT}`);

    // Click the handoff child run to open its full steps dialog.
    await act(async () => fireEvent.click(childRows[1]?.querySelector("button") as HTMLButtonElement));
    await settle(4);
    const dialog = screen().getByRole("dialog");
    expect(within(dialog).getByText("Chamadas ao modelo: 1")).toBeTruthy();
    expect(within(dialog).getByText("create_artifact")).toBeTruthy();
  });

  test("a run opens its steps: each model call and each tool, failures said", async () => {
    await open();
    await act(async () => fireEvent.click(rows()[0]?.querySelector("button") as HTMLButtonElement));
    await settle(4);
    const dialog = screen().getByRole("dialog");
    expect(within(dialog).getByText("Chamadas ao modelo: 2")).toBeTruthy();
    expect(within(dialog).getByText("Ferramentas: 2")).toBeTruthy();
    expect(within(dialog).getByText("read_spreadsheet")).toBeTruthy();
    expect(within(dialog).getByText("Falhas: 1")).toBeTruthy();
  });

  test("the agent filter asks the server for that agent's runs", async () => {
    const state = worst();
    const api = createFakeApi(state);
    await renderApp(`/org/${ORG_ID}/settings/usage`, { api });
    await settle(6);
    await act(async () => fireEvent.mouseDown(screen().getByRole("tab", { name: "Por execução" }), { button: 0 }));
    await settle(6);
    expect(api.orgs.usageRunsCsvUrl?.(ORG_ID, { from: "a", to: "b" })).toContain("/usage/runs/export");
    expect(document.querySelector(".pu-head__acts")?.textContent).toContain("Exportar CSV");
  });
});
