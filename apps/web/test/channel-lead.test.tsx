import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** Configurações › Geral: channel lead rollout mode (docs/adr/doug-0097-channel-lead-and-context.md). */

afterEach(() => cleanup());

const card = () => {
  const title = screen().getByRole("heading", { name: "Líder de canal" });
  const section = title.closest("section, .ac-card, [aria-labelledby]");
  if (!section) throw new Error("no card");
  return within(section as HTMLElement);
};

describe("channel lead settings", () => {
  test("off by default; owner switches to doug_default", async () => {
    const state = seedState();
    await renderApp(`/org/${ORG_ID}/settings/general`, { api: createFakeApi(state) });
    await settle(6);
    const trigger = card().getByRole("combobox");
    expect(trigger.textContent).toContain("Desligado");
    await act(async () => fireEvent.click(trigger));
    await settle(3);
    const opt = screen().getByRole("option", { name: "Doug por padrão nos canais compartilhados" });
    await act(async () => fireEvent.click(opt));
    await settle(4);
    expect(state.calls.filter((c) => c.method === "orgs.setChannelLead").map((c) => c.args[1])).toEqual([
      "doug_default",
    ]);
    expect(state.channelLead?.mode).toBe("doug_default");
  });

  test("read-only when canEdit is false", async () => {
    const state = seedState();
    state.channelLead = { mode: "explicit", canEdit: false };
    await renderApp(`/org/${ORG_ID}/settings/general`, { api: createFakeApi(state) });
    await settle(6);
    expect(card().getByRole("combobox").hasAttribute("disabled")).toBe(true);
    expect(card().getByText("Só quem configura o workspace pode mudar.")).toBeTruthy();
  });
});
