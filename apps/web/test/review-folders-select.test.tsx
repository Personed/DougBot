import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ApiClient, VideoReviewSummary } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/* The review list: one folder per client, and Selecionar to approve several pieces at once. */

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const piece = (n: number, client: string): VideoReviewSummary =>
  ({
    id: `2111111${n}-2222-4333-8444-555555555555`,
    medium: "design",
    title: `Peça ${n}`,
    client,
    status: "in_review",
    version: 1,
    cover: null,
    agent: { id: "agent-1", name: "Rosa", handle: "rosa" },
    channelId: ENG_ID,
    openNotes: 0,
    updatedAt: new Date(Date.now() - n * 60_000).toISOString(),
  }) as unknown as VideoReviewSummary;

const go = async (decided: string[]) => {
  const api = createFakeApi(seedState()) as ApiClient;
  const rows = [piece(1, "Café Aurora"), piece(2, "Vida Bela"), piece(3, "Café Aurora")];
  api.videoReviews = {
    ...api.videoReviews,
    list: async () => ({ reviews: rows }),
    decide: async (_org: string, id: string, input: { decision: string }) => {
      decided.push(`${id}:${input.decision}`);
      return rows[0];
    },
  } as unknown as ApiClient["videoReviews"];
  await renderApp(`/org/${ORG_ID}/review?view=list`, { api });
  await settle(10);
  return screen().getByRole("main");
};

test("by client, the pieces go into one folder per client and a folder closes", async () => {
  const main = await go([]);
  const m = within(main);
  const folders = [...main.querySelectorAll(".vr-folder")];
  expect(folders.length).toBe(2);
  expect(folders[0]?.textContent).toContain("Café Aurora");
  expect(folders[0]?.querySelectorAll(".vr-row").length).toBe(2);
  await act(async () => fireEvent.click(main.querySelector(".vr-folder__toggle") as HTMLElement));
  await settle(2);
  expect(main.querySelectorAll(".vr-folder")[0]?.querySelectorAll(".vr-row").length).toBe(0);
  await act(async () => fireEvent.click(m.getByRole("radio", { name: "Tudo junto" })));
  await settle(2);
  expect(main.querySelectorAll(".vr-folder").length).toBe(0);
  expect(main.querySelectorAll(".vr-row").length).toBe(3);
  expect(localStorage.getItem("talos.review.folders")).toBe("off");
});

test("Selecionar ticks several pieces and approves only those", async () => {
  const decided: string[] = [];
  const main = await go(decided);
  const m = within(main);
  await act(async () => fireEvent.click(m.getByRole("button", { name: "Selecionar" })));
  await settle(2);
  const rows = main.querySelectorAll("button.vr-row");
  expect(rows.length).toBe(3);
  await act(async () => fireEvent.click(rows[0] as HTMLElement));
  await act(async () => fireEvent.click(rows[1] as HTMLElement));
  await settle(2);
  expect(m.getByText("2 selecionados")).toBeTruthy();
  await act(async () => fireEvent.click(m.getByRole("button", { name: "Aprovar selecionados" })));
  await settle(2);
  const dialog = within(document.body);
  await act(async () => fireEvent.click(dialog.getByRole("button", { name: "Aprovar" })));
  await settle(10);
  expect(decided).toEqual([
    "21111111-2222-4333-8444-555555555555:approve",
    "21111113-2222-4333-8444-555555555555:approve",
  ]);
});
