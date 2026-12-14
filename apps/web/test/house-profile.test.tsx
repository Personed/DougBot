import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { cleanup } from "@testing-library/react";
import { ADA_ID, createFakeApi, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { renderApp, screen, settle } from "./render";

// A Doug team agent's instructions are protected (doug-0063): its profile says they are the team's, never that
// nothing is there.

afterEach(() => cleanup());

test("a Doug team agent's profile says its instructions are the Doug team's, never \"Nada ainda\"", async () => {
  const state = withChatPrefs(seedState(), {});
  const ada = state.agents.find((a) => a.id === ADA_ID);
  if (ada) Object.assign(ada, { instructions: "", houseInstructions: true });
  await renderApp(`/org/${ORG_ID}/agents/${ADA_ID}`, { api: createFakeApi(state) });
  await settle(8);
  const row = screen().getByRole("button", { name: /^Instruções/ });
  expect(row.textContent).toContain("Do Time Doug");
  expect(row.textContent).not.toContain("Nada ainda");
});

test("the phone's profile, settings and info sheet say it too", async () => {
  const phone = async (file: string) =>
    (await Bun.file(new URL(`../../mobile/src/features/agents/${file}.tsx`, import.meta.url)).text()).replace(
      /\s+/g,
      " ",
    );
  // The words live in one place on the phone, which also knows when the texts are away (doug-0136).
  const words = await phone("HouseTexts");
  expect(words).toContain('return away ? t(houseAwayKey(away)) : t("agent.houseInstructions");');
  expect(words).toContain('return house ? t(away ? "dougTeam.away.row" : "skills.source.house") : null;');
  // Settings and the info sheet say it where its instructions would be.
  for (const [file, slot] of [
    ["AgentSettingsScreen", "sub={instructionsPreview || (agent.houseInstructions ? houseLine :"],
    ["AgentInfoSheet", "label={instructions || (agent.houseInstructions ? houseLine :"],
  ] as const) {
    const source = await phone(file);
    expect([file, source.includes("const houseLine = useHouseLine(agent")]).toEqual([file, true]);
    expect([file, source.includes(slot)]).toEqual([file, true]);
  }
  // The profile says it in a row of its menu: what it draws. Words handed to simple mode's blocks, which the phone's
  // profile doesn't draw, reached nobody.
  const profile = await phone("AgentProfileScreen");
  const menu = profile.slice(profile.indexOf("const menu: ProfileMenuSection[]"), profile.indexOf("const thinks ="));
  expect(profile).toContain("const houseRow = useHouseRow(agent?.houseInstructions);");
  expect(menu).toContain('key: "instructions"');
  expect(menu).toContain("sub: houseRow,");
  expect(profile).toContain("{...(menu ? { menu } : {})}");
  const view = await phone("ProfileView");
  expect(view).toContain("{p.menu ? p.menu");
  expect(view).toContain("{...(r.sub ? { sub: r.sub } : {})}");
});
