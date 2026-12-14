import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ApiClient, WhatsAppAccount, WhatsAppAccountPatch } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/**
 * "Falar com o Doug por este número" (docs/adr/doug-0043-doug-on-whatsapp.md): a switch among the number's settings,
 * as on the phone, for whoever manages the number. It is set once, so it takes no room beside the conversations.
 */

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

const ACCOUNT_ID = "0193e0a0-0000-7000-8000-00000000a001";

const numberOf = (over: Partial<WhatsAppAccount> = {}): WhatsAppAccount => ({
  id: ACCOUNT_ID,
  label: "Comercial",
  status: "connected",
  phone: "5511911112222",
  pushName: "Ana",
  qr: null,
  people: [],
  agentId: null,
  instructions: "",
  agentOn: false,
  agentStyle: { waitSeconds: 8, pace: "natural", messages: 3, quietMinutes: 60 },
  teamDoug: false,
  mine: true,
  manage: true,
  createdAt: "2026-11-20T10:00:00.000Z",
  ...over,
});

async function go(over: Partial<WhatsAppAccount> = {}) {
  const api = createFakeApi(seedState());
  let account = numberOf(over);
  const patches: WhatsAppAccountPatch[] = [];
  (api as { whatsapp?: unknown }).whatsapp = {
    overview: async () => ({ on: true, manage: account.manage, accounts: [account] }),
    chats: async () => ({ chats: [], next: null }),
    stickers: async () => ({ stickers: [] }),
    update: async (_org: string, _id: string, patch: WhatsAppAccountPatch) => {
      patches.push(patch);
      account = { ...account, ...(patch.teamDoug !== undefined ? { teamDoug: patch.teamDoug } : {}) };
      return account;
    },
  } as unknown as ApiClient["whatsapp"];
  const app = await renderApp(`/org/${ORG_ID}/whatsapp?account=${ACCOUNT_ID}`, { api });
  await settle(8);
  return { ...app, patches };
}

const settings = async () => {
  const number = screen().getByRole("button", { name: /^Número: / });
  await act(async () => number.focus());
  await act(async () => void fireEvent.keyDown(number, { key: "Enter" }));
  await settle(6);
  await act(async () => void fireEvent.click(screen().getByRole("menuitem", { name: "Configurar número" })));
  await settle(6);
  return within(screen().getByRole("dialog", { name: "Configurar número" }));
};

describe("talking with the Doug on a number", () => {
  test("a switch in the number's settings turns it on, and off again", async () => {
    const { patches } = await go();
    // Nothing of it beside the conversations: it is one of the number's settings.
    expect(document.querySelector(".wa-side")?.textContent).not.toContain("Doug");
    let form = await settings();
    const toggle = () => form.getByRole("switch", { name: "Falar com o Doug por este número" });
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    await act(async () => void fireEvent.click(toggle()));
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    // Saved with the rest of the form, never at the flip.
    expect(patches).toEqual([]);
    await act(async () => void fireEvent.click(form.getByRole("button", { name: "Salvar" })));
    await settle(8);
    expect(patches.map((patch) => patch.teamDoug)).toEqual([true]);
    expect(screen().queryByRole("dialog")).toBeNull();

    form = await settings();
    expect(toggle().getAttribute("aria-checked")).toBe("true");
    await act(async () => void fireEvent.click(toggle()));
    await act(async () => void fireEvent.click(form.getByRole("button", { name: "Salvar" })));
    await settle(8);
    expect(patches.map((patch) => patch.teamDoug)).toEqual([true, false]);
  });

  test("a form saved without touching the switch says nothing of it", async () => {
    const { patches } = await go({ teamDoug: true });
    const form = await settings();
    await act(async () => void fireEvent.click(form.getByRole("button", { name: "Salvar" })));
    await settle(8);
    expect(patches).toHaveLength(1);
    expect(patches[0] && "teamDoug" in patches[0]).toBe(false);
  });

  test("not offered to someone who can't change the number, nor by an older server", async () => {
    await go({ manage: false });
    // Their menu still starts a conversation, and holds no settings to open.
    const number = screen().getByRole("button", { name: /^Número: / });
    await act(async () => number.focus());
    await act(async () => void fireEvent.keyDown(number, { key: "Enter" }));
    await settle(6);
    expect(screen().getByRole("menuitem", { name: "Nova conversa" })).toBeTruthy();
    expect(screen().queryByRole("menuitem", { name: "Configurar número" })).toBeNull();
    expect(document.body.textContent).not.toContain("Falar com o Doug");
    cleanup();
    await go({ teamDoug: undefined });
    const form = await settings();
    expect(form.queryByRole("switch", { name: "Falar com o Doug por este número" })).toBeNull();
  });
});
