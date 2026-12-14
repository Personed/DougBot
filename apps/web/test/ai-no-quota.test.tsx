import { afterEach, describe, expect, test } from "bun:test";
import type { AgentStatus, AiAccounts, AiComputer } from "@talos/client";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, fakeMachinesOf, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * "Sem cota agora" at the top of the Painel de IA (ADR doug-0003, addendum 2026-11-28): every agent stopped at a limit,
 * all picked, one place with room and "Trocar N agentes" through "Usar em outros agentes".
 */

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};

const MAC: AiComputer = {
  machineId: "machine_1",
  name: "MacBook",
  online: true,
  mine: true,
  canAdd: true,
  keys: true,
  brains: { claude_code: true, codex: true },
};
const hoursFromNow = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
const base = {
  kind: "claude_code" as const,
  status: "active" as const,
  ownerId: "u-walter",
  ownerName: "Walter",
  mine: true,
  provider: null,
  keyHint: null,
  machineId: "machine_1",
  computer: "MacBook",
  email: null,
};
const usage = (used: number) => ({
  windows: [{ kind: "five_hour" as const, usedPercent: used, resetsAt: hoursFromNow(3) }],
  source: "probe" as const,
  at: new Date().toISOString(),
});
const FULL: AiAccounts["accounts"][number] = {
  ...base,
  id: "acct_full",
  label: "Claude",
  plan: "max",
  usedBy: ["Ada", "Atlas"],
  usage: usage(100),
};
const ROOM: AiAccounts["accounts"][number] = {
  ...base,
  id: "acct_room",
  label: "Claude 2",
  plan: "pro",
  usedBy: [],
  usage: usage(20),
  shared: true,
};

const out = (agentId: string, kind: "out_of_plan" | "out_of_budget" = "out_of_plan"): AgentStatus => ({
  agentId,
  presence: "out",
  status: { by: "auto", text: null, kind, subject: null, emoji: null, until: hoursFromNow(3) },
  activeAt: null,
});

async function open(
  o: { stuck?: string[]; accounts?: AiAccounts["accounts"]; skip?: string; noKey?: boolean; budget?: boolean } = {},
) {
  const state = seedState();
  if (o.noKey) {
    state.credentials = [];
    state.platformKey = false;
  }
  const stuck = o.stuck ?? [ADA_ID, ATLAS_ID];
  state.agents = state.agents.map((a) => ({
    ...a,
    brain: { kind: "claude_code", model: "Sonnet 5.5", computer: "MacBook", account: "Claude Max" },
  }));
  state.agentStatuses = state.agents.map((a) =>
    stuck.includes(a.id)
      ? out(a.id, o.budget ? "out_of_budget" : "out_of_plan")
      : { agentId: a.id, presence: "online", status: null, activeAt: null },
  );
  if (o.skip)
    state.setupResults = {
      [o.skip]: { status: "skipped", reason: "other_computer", params: { computer: "Servidor" } },
    };
  const api = createFakeApi(state);
  fakeMachinesOf.get(api)?.setAiAccounts({ accounts: o.accounts ?? [FULL, ROOM], computers: [MAC] });
  await renderApp(`/org/${ORG_ID}/ai`, { api });
  await settle(8);
  return state;
}

const section = () => screen().getByRole("region", { name: /Sem cota agora/ });

describe("Sem cota agora", () => {
  test("lists the stopped agents, all picked, and moves them all to the account with room", async () => {
    const state = await open();
    const s = section();
    const list = within(s).getByRole("list", { name: "Agentes sem cota" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(list.textContent).toContain("Claude Max chegou ao limite · volta");
    for (const box of within(list).getAllByRole("checkbox")) expect(box.getAttribute("aria-checked")).toBe("true");
    // The account at its limit is never offered: the one with room is, already chosen.
    const places = within(s).getAllByRole("radio");
    expect(places.map((p) => p.textContent)).toEqual([
      expect.stringContaining("Claude 2 Pro"),
      expect.stringContaining("Chave do workspace"),
    ]);
    expect(places[0]?.getAttribute("aria-checked")).toBe("true");
    expect(list.textContent).toContain("Vai para Claude 2 Pro");
    await click(within(s).getByRole("button", { name: "Trocar 2 agentes" }));
    const call = state.calls.filter((c) => c.method === "agents.applySetup").at(-1);
    expect(call?.args).toEqual([
      ORG_ID,
      {
        setup: { brain: "claude_code", machineId: "machine_1", account: "acct_room", model: null },
        agentIds: [ADA_ID, ATLAS_ID],
      },
    ]);
    expect(s.textContent).toContain("2 agentes agora pensam com o Claude 2 Pro.");
  });

  test("an agent taken off stays out of the switch", async () => {
    const state = await open();
    const s = section();
    await click(within(s).getAllByRole("checkbox")[1] as HTMLElement);
    await click(within(s).getByRole("button", { name: "Trocar 1 agente" }));
    const call = state.calls.filter((c) => c.method === "agents.applySetup").at(-1);
    expect((call?.args[1] as { agentIds: string[] } | undefined)?.agentIds).toEqual([ADA_ID]);
  });

  test("one that can't take the place says why and is left out", async () => {
    await open({ skip: ATLAS_ID });
    const s = section();
    expect(s.textContent).toContain("Servidor");
    expect(within(s).getByRole("button", { name: "Trocar 1 agente" })).toBeTruthy();
  });

  test("a spent budget: the key doesn't help it, an account does", async () => {
    await open({ stuck: [ATLAS_ID], budget: true });
    const s = section();
    expect(s.textContent).toContain("O orçamento do mês acabou");
    await click(within(s).getAllByRole("radio")[1] as HTMLElement);
    expect(s.textContent).toContain("Uma chave não resolve. O orçamento é do próprio agente.");
    expect(within(s).getByRole("button", { name: "Escolha os agentes" }).hasAttribute("disabled")).toBe(true);
  });

  test("with no place with room: says so, nothing to switch", async () => {
    await open({ accounts: [FULL], noKey: true });
    const s = section();
    expect(within(s).queryByRole("radio")).toBeNull();
    expect(s.textContent).toContain("Nenhuma outra conta tem espaço agora.");
  });

  test("nobody stopped: no section", async () => {
    await open({ stuck: [] });
    expect(screen().queryByRole("region", { name: /Sem cota agora/ })).toBeNull();
  });
});
