import { afterEach, expect, test } from "bun:test";
import type { AiAccounts } from "@talos/client";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, fakeMachinesOf, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/* Contas reserva: each account's level of effort while it stands in (ADR doug-0003, addendum 2026-12-03). */

afterEach(() => cleanup());

const account = (
  id: string,
  kind: "claude_code" | "codex" | "cursor",
  useOrder: number,
  over: Partial<AiAccounts["accounts"][number]> = {},
): AiAccounts["accounts"][number] => ({
  id,
  kind,
  label: `Conta ${id}`,
  email: "um.endereco.bem.comprido.do.estudio@empresa-de-exemplo.com.br",
  plan: "max",
  status: "active",
  ownerId: "u-walter",
  ownerName: "Walter",
  mine: true,
  usedBy: [],
  usage: null,
  provider: null,
  keyHint: null,
  machineId: "machine_1",
  computer: "MacBook",
  useOrder,
  standInEffort: null,
  ...over,
});

async function open(accounts: AiAccounts["accounts"]) {
  const state = seedState();
  const api = createFakeApi(state);
  fakeMachinesOf.get(api)?.setAiAccounts({ accounts, computers: [] });
  await renderApp(`/org/${ORG_ID}/ai`, { api });
  await settle(8);
  return state;
}

test("each level its AI takes, none where it takes none; a pick saves only that account's", async () => {
  const state = await open([
    account("a", "claude_code", 1, { standInEffort: "low" }),
    account("b", "codex", 2),
    account("c", "cursor", 3),
  ]);
  const selects = screen().getAllByRole("combobox", { name: /^Esforço de/ });
  expect(selects.map((s) => s.textContent)).toEqual(["Esforço baixo", "Esforço automático"]);
  await act(async () => {
    fireEvent.keyDown(selects[1] as Element, { key: "Enter" });
  });
  await settle(4);
  const list = within(screen().getByRole("listbox"));
  expect(list.getAllByRole("option").map((o) => o.textContent)).toEqual([
    "Esforço automático",
    "Esforço baixo",
    "Esforço médio",
    "Esforço alto",
  ]);
  await act(async () => {
    const option = list.getByRole("option", { name: "Esforço médio" });
    option.focus();
    fireEvent.keyDown(option, { key: "Enter" });
  });
  await settle(4);
  expect(state.calls.filter((c) => c.method === "machines.setStandInOrder").at(-1)?.args).toEqual([
    ORG_ID,
    ["a", "b", "c"],
    { b: "medium" },
  ]);
});

test("an older server: the order as it was, with no level", async () => {
  await open([
    account("a", "claude_code", 1, { standInEffort: undefined }),
    account("b", "codex", 2, { standInEffort: undefined }),
  ]);
  expect(screen().getByRole("button", { name: "Subir Conta b" })).toBeTruthy();
  expect(screen().queryAllByRole("combobox", { name: /^Esforço de/ })).toHaveLength(0);
});
