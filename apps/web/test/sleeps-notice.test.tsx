import { afterEach, beforeEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ApiClient, Routine } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { MOVE_TO_SERVER_URL, thisComputerKind } from "@/components/SleepsNotice";
import { STORAGE_KEYS } from "@/lib/storage";
import { ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

beforeEach(() => localStorage.removeItem(STORAGE_KEYS.sleepsNotice));
afterEach(() => cleanup());

const TITLE = "Suas rotinas param quando este computador dorme";

const routine: Routine = {
  id: "r1",
  name: "Resumo da manhã",
  agentId: ATLAS_ID,
  prompt: "Resuma o que chegou.",
  target: { type: "channel", channelId: ENG_ID },
  trigger: {
    type: "schedule",
    phrase: null,
    rule: { freq: "daily", times: ["09:00"], timezone: "America/Sao_Paulo" },
    cron: "0 9 * * *",
    timezone: "America/Sao_Paulo",
    description: "Todos os dias, às 09:00",
  },
  active: true,
  nextRunAt: new Date(Date.now() + 3_600_000).toISOString(),
  createdAt: new Date(Date.now() - 86_400_000).toISOString(),
  access: "read",
  report: "when_new",
  pausedReason: null,
  failuresInRow: 0,
  state: "active",
  waitingFor: null,
  brain: { kind: "model", machineName: null },
  health: { ok: 0, silent: 0, failed: 0, skipped: 0, missed: 0, total: 0 },
  canSeeDetails: true,
  canManage: true,
  lastRun: null,
  recentRuns: [],
  usage: { runs: 0, tokens: 0, costNanoUsd: 0, billedTo: "api" },
} as Routine;

/** Rotinas on a server with these routines, run on a person's own computer or not. */
async function open(list: Routine[], personalComputer: boolean) {
  const state = seedState();
  state.instance = { ...state.instance, personalComputer };
  const base = createFakeApi(state);
  const api: ApiClient = { ...base, routines: { ...base.routines, list: async () => structuredClone(list) } };
  await renderApp(`/org/${ORG_ID}/routines`, { api });
  await settle(8);
}

const notice = () => screen().queryByRole("region", { name: TITLE });

/** docs/adr/doug-0154-start-here.md: the routines stop when the computer the server runs on sleeps. */
test("on this computer with routines, the notice shows both places and the way to a server", async () => {
  await open([routine], true);
  const card = notice() as HTMLElement;
  expect(card).toBeTruthy();
  expect(card.textContent).toContain("Este computador");
  expect(card.textContent).toContain("Para quando dorme");
  expect(card.textContent).toContain("Um servidor");
  expect(card.textContent).toContain("Nunca dorme");
  const opened: string[] = [];
  window.open = ((url: string) => {
    opened.push(url);
    return null;
  }) as typeof window.open;
  await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Levar para um servidor" })));
  expect(opened).toEqual([MOVE_TO_SERVER_URL]);
});

test("Agora não hides it, and it stays hidden", async () => {
  await open([routine], true);
  await act(async () => fireEvent.click(within(notice() as HTMLElement).getByRole("button", { name: "Agora não" })));
  expect(notice()).toBeNull();
  cleanup();
  await open([routine], true);
  expect(notice()).toBeNull();
});

test("no notice on a server that isn't someone's computer, nor before there are routines", async () => {
  await open([routine], false);
  expect(notice()).toBeNull();
  cleanup();
  await open([], true);
  expect(notice()).toBeNull();
});

test("this computer's kind comes from the browser", () => {
  expect(thisComputerKind("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("mac");
  expect(thisComputerKind("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("windows");
  expect(thisComputerKind("Mozilla/5.0 (X11; Linux x86_64)")).toBe("linux");
});
