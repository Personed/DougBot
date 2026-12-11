import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { Routine } from "@talos/client";
import { cleanup } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

/** The server's own English for the two crons no rule says, as the clean install showed them. */
const CRONS: Record<string, { cron: string; description: string }> = {
  "Resumo da semana": { cron: "0 8-20 * * *", description: "Every hour from 08:00 to 20:00" },
  "Erros do Sentry do dia": { cron: "0 9 */2 * *", description: "cron 0 9 */2 * * (Brasília time)" },
};

describe("Rotinas: a cron no rule says", () => {
  test("reads in the person's language on its card, never the server's English", async () => {
    const api = createFakeApi(seedState());
    const list = api.routines.list.bind(api.routines);
    api.routines.list = async (orgId) =>
      (await list(orgId)).map((r): Routine => {
        const kept = CRONS[r.name];
        return kept
          ? { ...r, trigger: { type: "schedule", phrase: null, rule: null, timezone: "America/Sao_Paulo", ...kept } }
          : r;
      });
    await renderApp(`/org/${ORG_ID}/routines`, { api });
    await settle(8);
    const card = (name: string) => screen().getByRole("article", { name }).textContent;
    expect(card("Resumo da semana")).toContain("De hora em hora, das 08:00 às 20:00");
    expect(card("Erros do Sentry do dia")).toContain("Nos dias ímpares do mês, às 09:00");
    expect(document.querySelector(".page")?.textContent).not.toMatch(/Every hour|Brasília time|cron 0/);
  });
});
