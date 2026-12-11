import { afterEach, expect, setSystemTime, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  setSystemTime();
});

/**
 * What an agent at work is doing: its quiet line under the last message (docs/adr/doug-0055-redesign-vidro.md),
 * "Ada · Pensando".
 */
const barStep = () => document.querySelector(".vd-inl__text")?.textContent ?? null;

test("its line says the agent's own words for its step once the turn is past a few seconds, and drops them with the answer", async () => {
  const start = new Date(2026, 10, 6, 20, 17, 0);
  setSystemTime(start);
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
  await settle(5);
  const socket = r.sockets.last();
  await act(async () => socket.open());
  await settle(2);
  const ev = (event: Record<string, unknown>) =>
    act(async () => socket.push({ type: "event", channelId: ENG_ID, event: { channelId: ENG_ID, ...event } }));
  const ids = { threadId: null, runId: "r-live", agentId: ADA_ID };
  await ev({ type: "agent.run", ...ids, status: "running" });
  await ev({ type: "agent.step", ...ids, tool: "Read", said: "Vou ler o painel de tarefas do app" });
  await settle(2);
  // A quick turn shows nothing new.
  expect(barStep()).toBe("Ada · Pensando");

  setSystemTime(new Date(start.getTime() + 26_000));
  await act(async () => new Promise((done) => setTimeout(done, 1100)));
  await settle(2);
  expect(barStep()).toBe("Ada · “Vou ler o painel de tarefas do app”");

  await ev({ type: "agent.typing", ...ids });
  await settle(3);
  // Its answer is on its way: the words go, the line says it writes (the answer shows whole once posted).
  expect(barStep()).toBe("Ada · Escrevendo");
});

test("its line's 'Ver' opens the run's task, never the profile; no clock on the line", async () => {
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(seedState()) });
  await settle(5);
  const socket = r.sockets.last();
  await act(async () => socket.open());
  await settle(2);
  const ev = (event: Record<string, unknown>) =>
    act(async () => socket.push({ type: "event", channelId: ENG_ID, event: { channelId: ENG_ID, ...event } }));
  const ids = { threadId: null, runId: "r-steps", agentId: ADA_ID };
  await ev({ type: "agent.run", ...ids, status: "running" });
  await ev({ type: "agent.tool", ...ids, tool: "github_list_prs" });
  await settle(2);
  const line = document.querySelector(".vd-inl") as HTMLElement;
  expect(line.textContent).not.toMatch(/\d+ s/);
  await act(async () => fireEvent.click(within(line).getByRole("button", { name: "Ver" })));
  await settle(3);
  expect(document.querySelector(".run-peek__task")).toBeTruthy();
  expect(screen().queryByRole("complementary", { name: "Perfil da Ada" })).toBeNull();
});
