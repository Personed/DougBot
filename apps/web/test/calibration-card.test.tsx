import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { CalibrationLevel, Machine, MachineCalibration } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, fakeMachinesOf, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};

const level = (id: CalibrationLevel["id"], name: string, jobs: number, time: string): CalibrationLevel => ({
  id,
  name,
  summary: null,
  lines: [],
  heavyJobs: jobs,
  agents: jobs + 1,
  model: { name: "Qwen3 8B", memoryGb: 5.2, tokensPerSecond: 41, fitsNow: true },
  tasks: [
    { label: "Exportar um Reel de 45 s", time, range: "6,2 a 7,0 s", seconds: 6.6, origin: "medido", note: null },
    {
      label: "Transcrever 10 min de áudio corrido",
      time: "4 s",
      range: null,
      seconds: 4,
      origin: "estimado",
      note: null,
    },
  ],
});

const DONE: MachineCalibration = {
  id: "c1",
  status: "done",
  area: "video",
  mode: "padrao",
  cause: null,
  error: null,
  startedAt: "2026-11-26T12:00:00Z",
  finishedAt: "2026-11-26T12:02:00Z",
  measuredAt: "2026-11-26T12:02:00Z",
  stale: "battery",
  recommendedLevel: "equilibrado",
  appliedLevel: null,
  appliedAt: null,
  canUndo: false,
  areas: [],
  machine: { model: "MacBook Pro 14", chip: "Apple M5 Pro", memoryGb: 24, cpu: null, gpuCores: null, macos: null },
  energy: { text: "Na bateria", battery: true },
  components: [],
  findings: [],
  warnings: [],
  reasons: ["O Mac está na tomada, com 9 GiB de memória livre."],
  levels: [
    level("leve", "Leve", 1, "9 s"),
    level("equilibrado", "Equilibrado", 2, "6,6 s"),
    level("desempenho", "Desempenho", 4, "5 s"),
    level("maximo", "Máximo", 6, "4 s"),
  ],
};

/** Walter's Mac page, the calibration answers kept in `calls`. */
async function open(first: MachineCalibration | null, over: Partial<Machine> = {}) {
  const api = createFakeApi(seedState());
  const m = fakeMachinesOf.get(api)?.pair({ name: "Mac do Walter", os: "darwin", ...over }) as Machine;
  const calls: [string, unknown][] = [];
  let now = first;
  const answer = async () => ({ calibration: now });
  api.calibration = {
    get: answer,
    start: async (_o, _m, input) => {
      calls.push(["start", input]);
      now = DONE;
      return { calibration: now };
    },
    cancel: answer,
    setArea: answer,
    apply: async (_o, _m, level) => {
      calls.push(["apply", level]);
      now = { ...DONE, appliedLevel: level, canUndo: true };
      return { calibration: now };
    },
    undo: async () => {
      calls.push(["undo", null]);
      now = DONE;
      return { calibration: now };
    },
  };
  await renderApp(`/org/${ORG_ID}/settings/devices/${m.id}`, { api });
  await settle(6);
  const card = () => screen().getByRole("region", { name: "Desempenho" });
  return { calls, card };
}

test("a Mac never measured offers it to who connected it: the kind of work, the length, Medir", async () => {
  const { calls, card } = await open(null);
  expect(within(card()).getByText("Ainda não medido. Escolha o tipo de trabalho feito aqui.")).toBeTruthy();
  await click(within(card()).getByRole("button", { name: "Medir" }));
  expect(calls).toEqual([["start", { area: "video", mode: "padrao" }]]);
  // The levels come back: the recommended one first, each task's time with its range and where it comes from.
  expect(within(card()).getByRole("radio", { name: "Equilibrado" }).getAttribute("aria-checked")).toBe("true");
  expect(within(card()).getByText("Recomendado")).toBeTruthy();
  expect(card().textContent).toContain("Exportar um Reel de 45 s");
  expect(card().textContent).toContain("6,6 s 6,2 a 7,0 s · medido");
  expect(card().textContent).toContain("Medido na bateria. Na tomada os tempos são menores.");
});

test("another level is applied, and Desfazer puts the limits back", async () => {
  const { calls, card } = await open(DONE);
  await click(within(card()).getByRole("radio", { name: "Desempenho" }));
  expect(card().textContent).toContain("5 s");
  await click(within(card()).getByRole("button", { name: "Aplicar Desempenho" }));
  expect(within(card()).getByText("Em uso: Desempenho")).toBeTruthy();
  await click(within(card()).getByRole("button", { name: "Desfazer" }));
  expect(calls).toEqual([
    ["apply", "desempenho"],
    ["undo", null],
  ]);
});

test("anyone else reads it, and a computer that isn't a Mac shows no card", async () => {
  const other = await open(null, { pairedBy: { id: "u-other", name: "Rui" } });
  expect(within(other.card()).getByText("Só Rui, que conectou este Mac, pode medir.")).toBeTruthy();
  expect(within(other.card()).queryByRole("button", { name: "Medir" })).toBeNull();
  cleanup();
  await open(null, { os: "linux" });
  expect(screen().queryByRole("region", { name: "Desempenho" })).toBeNull();
});
