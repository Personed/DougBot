import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { OrgPlanUsage, PromptCache } from "@talos/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, ORG_ID, seedState, withRightHand } from "./fake-api";
import { renderApp, settle, showIn } from "./render";

/** Settings › Usage: the month's prompt cache, overall and per agent or model; hidden while nothing went through it. */

afterEach(() => cleanup());

const stats = (input: number, read: number, write: number): PromptCache => ({
  inputTokens: input,
  cacheReadTokens: read,
  cacheWriteTokens: write,
  totalPromptTokens: input + read + write,
  cacheHitRate: input + read + write > 0 ? read / (input + read + write) : null,
});

async function openUsage(over: Partial<OrgPlanUsage>) {
  const api = createFakeApi(withRightHand(seedState()));
  api.orgs.planUsage = async (): Promise<OrgPlanUsage> => ({
    month: new Date().toISOString().slice(0, 7),
    money: false,
    api: [],
    accounts: [],
    ...over,
  });
  const { services } = await renderApp(`/org/${ORG_ID}/settings/usage`, { api });
  await settle(6);
  await showIn(services, "en");
  await settle(2);
}

test("the rate, its counts and the rows per agent, then per model", async () => {
  await openUsage({
    cache: stats(200_000, 1_500_000, 300_000),
    cacheByAgent: [
      { agentId: ADA_ID, name: "Ada", ...stats(100_000, 1_200_000, 200_000) },
      { agentId: ATLAS_ID, name: "Atlas", ...stats(100_000, 300_000, 100_000) },
    ],
    cacheByModel: [{ model: "claude-sonnet-5-5", ...stats(200_000, 1_500_000, 300_000) }],
  });
  const card = document.getElementById("sec-usage-cache")?.closest("section");
  expect(card?.textContent).toContain("Prompt cache");
  expect(card?.textContent).toContain("75% read from cache this month");
  expect(card?.textContent).toContain("1.5M tokens read from cache · 300k written to it · 200k new");
  expect([...(card?.querySelectorAll(".plan-cache__row") ?? [])].map((r) => r.textContent)).toEqual([
    expect.stringContaining("Ada"),
    expect.stringContaining("Atlas"),
  ]);
  const model = [...(card?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "Model");
  await act(async () => fireEvent.click(model as HTMLElement));
  expect(card?.querySelectorAll(".plan-cache__row").length).toBe(1);
});

test("no card while nothing went through a cache, or from an older server", async () => {
  await openUsage({ cache: stats(5000, 0, 0), cacheByAgent: [], cacheByModel: [] });
  expect(document.getElementById("sec-usage-cache")).toBeNull();
  cleanup();
  await openUsage({});
  expect(document.getElementById("sec-usage-cache")).toBeNull();
});
