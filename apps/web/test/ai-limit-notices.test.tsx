import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { AiLimit } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, fakeMachinesOf, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** ADR doug-0003, addendum 2026-11-27: an AI account at its limit with agents stopped on it, at the top of the work area. */

const ACCOUNT = "00000000-0000-4000-8000-0000000007aa";
const SECOND = "00000000-0000-4000-8000-0000000007bb";
const MACHINE = "00000000-0000-4000-8000-0000000009aa";
const REGION = "Contas de IA no limite";

const click = (el: Element) => act(async () => fireEvent.click(el));

function limit(over: Partial<AiLimit> = {}): AiLimit {
  return {
    id: "00000000-0000-4000-8000-0000000006aa",
    accountId: ACCOUNT,
    machineId: MACHINE,
    kind: "claude_code",
    provider: null,
    label: "Claude",
    plan: "max",
    until: null,
    since: new Date(Date.now() - 5 * 60_000).toISOString(),
    mine: true,
    agents: [
      { id: ADA_ID, name: "Ada" },
      { id: ATLAS_ID, name: "Atlas" },
    ],
    backup: null,
    ...over,
  };
}

function setup(alerts: AiLimit[]) {
  const state = seedState();
  const api = createFakeApi(state);
  fakeMachinesOf.get(api)?.setAiLimits(alerts);
  return { state, api };
}

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

describe("an AI account at its limit: the alert", () => {
  test("says whose account, who stopped and the two ways out", async () => {
    const until = new Date(Date.now() + 2 * 3600_000);
    const { api } = setup([limit({ until: until.toISOString() })]);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    const notice = screen().getByRole("region", { name: REGION });
    expect(notice.textContent).toContain("Sua conta Claude · Max chegou ao limite até");
    expect(notice.textContent).toContain("Ada e Atlas pararam. Troque a IA ou adicione uma conta de backup.");
    // Several agents: the panel, where each one's AI changes.
    expect(within(notice).getByRole("link", { name: "Trocar a IA" }).getAttribute("href")).toBe(
      `/org/${ORG_ID}/ai?account=${ACCOUNT}`,
    );
    expect(within(notice).getByRole("button", { name: "Adicionar conta de backup" })).toBeTruthy();
  });

  test("one agent: Trocar a IA opens its own change", async () => {
    const { api } = setup([limit({ agents: [{ id: ADA_ID, name: "Ada" }] })]);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    const notice = screen().getByRole("region", { name: REGION });
    expect(notice.textContent).toContain("Ada parou.");
    // One agent's change opens right here, over the page, not on the panel.
    await act(async () => fireEvent.click(within(notice).getByRole("button", { name: "Trocar a IA" })));
    await settle(4);
    expect(screen().getByRole("dialog", { name: "Trocar a IA da Ada" })).toBeTruthy();
  });

  test("with an account that could be the backup: one click sets it, and the alert goes", async () => {
    const backup = { accountId: SECOND, label: "Claude 2", plan: null, kind: "claude_code" as const, provider: null };
    const { api, state } = setup([limit({ backup })]);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    const notice = screen().getByRole("region", { name: REGION });
    expect(within(notice).queryByRole("button", { name: "Adicionar conta de backup" })).toBeNull();
    await click(within(notice).getByRole("button", { name: "Usar Claude 2 como backup" }));
    await settle(8);
    expect(state.calls.find((c) => c.method === "machines.chooseBackup")?.args).toEqual([ORG_ID, ACCOUNT, SECOND]);
    expect(screen().queryByRole("region", { name: REGION })).toBeNull();
    expect(screen().getByText("Claude 2 agora é o backup. Os agentes seguem com ela.")).toBeTruthy();
  });

  test("an administrator's view of a shared account: another AI only, the backup is its owner's", async () => {
    const { api } = setup([limit({ mine: false })]);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    const notice = screen().getByRole("region", { name: REGION });
    expect(notice.textContent).toContain("A conta Claude · Max chegou ao limite");
    expect(notice.textContent).toContain("Troque a IA desses agentes.");
    expect(within(notice).queryByRole("button", { name: /backup/ })).toBeNull();
    expect(within(notice).getByRole("link", { name: "Trocar a IA" })).toBeTruthy();
  });

  test("closing hides that episode only; a new limit shows again", async () => {
    const { api } = setup([limit()]);
    const first = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    await click(screen().getByRole("button", { name: "Fechar este aviso" }));
    expect(screen().queryByRole("region", { name: REGION })).toBeNull();
    first.unmount();
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    expect(screen().queryByRole("region", { name: REGION })).toBeNull();
    cleanup();
    fakeMachinesOf.get(api)?.setAiLimits([limit({ id: "00000000-0000-4000-8000-0000000006bb" })]);
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    expect(screen().getByRole("region", { name: REGION })).toBeTruthy();
  });

  test("past its reset it shows nothing; the user event ai.limit reads the list again", async () => {
    const { api } = setup([limit({ until: new Date(Date.now() - 60_000).toISOString() })]);
    const { sockets } = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api });
    await settle(8);
    expect(screen().queryByRole("region", { name: REGION })).toBeNull();
    fakeMachinesOf.get(api)?.setAiLimits([limit()]);
    await act(async () =>
      sockets.last().push({ type: "event", scope: "user", event: { type: "ai.limit", accountId: ACCOUNT } }),
    );
    await settle(8);
    expect(screen().getByRole("region", { name: REGION })).toBeTruthy();
  });
});
