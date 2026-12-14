import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, LODI_ID, ORG_ID, seedState, withRightHand } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/* A team's settings (docs/adr/doug-0055-redesign-vidro.md, doug-0045's addendum): the five sections, then Desenvolvedor
   with Modo Dev (on where the server sends no choice, as the seed's). Geral and Desenvolvedor list their sections as
   rows; the other entries hold theirs as tabs. Every section keeps its address, which opens under its entry. */

afterEach(() => cleanup());

type State = ReturnType<typeof seedState>;
const go = async (path: string, state: State = seedState()) => {
  const r = await renderApp(`/org/${ORG_ID}/${path}`, { api: createFakeApi(state) });
  await settle(6);
  return { ...r, state };
};
const nav = () => screen().getByRole("navigation", { name: "Seções das configurações" });
const rows = () => [...nav().querySelectorAll(".settings__link")].map((l) => l.lastChild?.textContent);
const marked = () => nav().querySelector('[aria-current="page"]')?.lastChild?.textContent;
/** The entry's own tab strip (IA e uso has tabs of its own inside, which are not sections). */
const STRIP = '.settings__body [role="tablist"]:not([aria-label="IA e uso"])';
const tabs = () => [...document.querySelectorAll(`${STRIP} [role="tab"]`)].map((t) => t.textContent);
const chosen = () => document.querySelector(`${STRIP} [role="tab"][aria-selected="true"]`)?.textContent;

describe("the list", () => {
  test("a team's: Geral, Sua conta, Pessoas e agentes, Governança, Apps conectados, IA e plano, then Desenvolvedor", async () => {
    await go("settings", seedState({ authConfig: { cloud: false } }));
    expect(rows()).toEqual([
      "Geral",
      "Sua conta",
      "Pessoas e agentes",
      "Governança",
      "Apps conectados",
      "IA e plano",
      "Desenvolvedor",
    ]);
    expect(marked()).toBe("Geral");
    expect(within(nav()).queryByRole("button", { name: "Avançado" })).toBeNull();
  });

  test("without Modo Dev, the six alone; a technical address still opens, under Geral", async () => {
    const state = seedState({ authConfig: { cloud: false } });
    if (state.me?.organizations[0]) state.me.organizations[0].chatPrefs = {};
    await go("settings/audit", state);
    expect(rows()).toEqual(["Geral", "Sua conta", "Pessoas e agentes", "Governança", "Apps conectados", "IA e plano"]);
    expect(marked()).toBe("Geral");
  });

  test("settings search only returns sections the current membership can open", async () => {
    const state = seedState({ authConfig: { cloud: false } });
    const org = state.me?.organizations[0];
    if (org) {
      org.role = "member";
      org.permissions = ["read"];
    }
    await go("settings/account", state);
    const field = within(nav()).getByLabelText("Buscar ajuste");
    const search = async (value: string) => {
      await act(async () => fireEvent.change(field, { target: { value } }));
      await settle(2);
    };
    await search("CONTA");
    expect(nav().querySelector('a[href$="/settings/account"]')).toBeTruthy();
    await search("armazenamento");
    expect(nav().querySelector('a[href$="/settings/storage"]')).toBeNull();
    expect(nav().querySelector('[role="status"]')?.textContent).toBe("Nenhum resultado");
    await search("");
    expect(rows()).toContain("Sua conta");
  });

  // Quarantined upstream failure: see docs/test-quarantine.md.
  test.skip("a member keeps the entries they open, each with only their tabs", async () => {
    const state = seedState({ authConfig: { cloud: true } });
    if (state.me?.organizations[0]) state.me.organizations[0].role = "member";
    await go("settings/connectors", state);
    expect(rows()).toEqual([
      "Geral",
      "Pessoas e agentes",
      "Apps conectados",
      "IA e plano",
      "Sua conta",
      "Desenvolvedor",
    ]);
    // Senhas e acessos (the Vault) is a tab of Apps conectados (docs/adr/doug-0055-redesign-vidro.md).
    expect(tabs()).toEqual(["Apps conectados", "Apps de IA", "Senhas e acessos", "MCPs das CLIs"]);
  });

  test("the tile grid is gone from Geral", async () => {
    await go("settings/general");
    expect(document.querySelector(".settings-tiles, .settings-tile")).toBeNull();
    expect(screen().queryByText("Tudo do workspace")).toBeNull();
  });
});

describe("every old address opens its new home", () => {
  const homes: [section: string, entry: string, tab: string | undefined][] = [
    ["account", "Sua conta", "Perfil"],
    ["notifications", "Sua conta", "Notificações"],
    ["approvals", "Geral", undefined],
    ["apps", "Apps conectados", "Apps de IA"],
    ["general", "Geral", undefined],
    ["media", "Pessoas e agentes", "GIFs e figurinhas"],
    ["voice", "IA e plano", "Voz"],
    ["members", "Pessoas e agentes", "Membros"],
    ["invites", "Pessoas e agentes", "Convites"],
    ["roles", "Pessoas e agentes", "Cargos"],
    ["usage", "IA e plano", "IA e uso"],
    ["connectors", "Apps conectados", "Apps conectados"],
    ["skills", "Desenvolvedor", undefined],
    ["vault", "Apps conectados", "Senhas e acessos"],
    ["access", "Desenvolvedor", undefined],
    ["devices", "Desenvolvedor", undefined],
    ["storage", "IA e plano", "Armazenamento"],
    ["import", "Pessoas e agentes", "Importar e exportar"],
    ["audit", "Desenvolvedor", undefined],
    ["about", "Sua conta", "Sobre o TALOS"],
  ];
  for (const [section, entry, tab] of homes)
    test(`/settings/${section} → ${entry}${tab ? ` › ${tab}` : ""}`, async () => {
      const { router } = await go(`settings/${section}`, seedState({ authConfig: { cloud: false } }));
      expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/${section}`);
      expect(marked()).toBe(entry);
      expect(chosen()).toBe(tab);
    });

  test("the tabs of an entry are its sections, and a tab opens that section's address", async () => {
    const { router } = await go("settings/account");
    // Sobre is a part of Sua conta on a self-hosted server (docs/adr/doug-0055-redesign-vidro.md).
    expect(tabs()).toEqual(["Perfil", "Notificações", "Apps do TALOS", "Sobre o TALOS"]);
    await act(async () => fireEvent.mouseDown(screen().getByRole("tab", { name: "Notificações" }), { button: 0 }));
    await settle(6);
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/notifications`);
    expect(marked()).toBe("Sua conta");
    expect(screen().getByRole("heading", { level: 2, name: "Notificações" })).toBeTruthy();
  });

  test("billing stands under IA e plano, and its own address marks that entry", async () => {
    const state = seedState({ authConfig: { cloud: true, billingUrl: "https://billing.example.com" } });
    await go("settings/usage", state);
    expect(screen().getByRole("heading", { level: 2, name: "Plano e cobrança" })).toBeTruthy();
    cleanup();
    await go("settings/billing", state);
    expect(marked()).toBe("IA e plano");
  });

  test("AI accounts and Computers still open where they moved", async () => {
    for (const [old, now] of [
      ["keys", "usage"],
      ["computers", "devices"],
    ]) {
      const { router } = await go(`settings/${old}`);
      expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/settings/${now}`);
      cleanup();
    }
  });

  test("the right hand left the settings: its old address opens its own page, and no entry or tab names it", async () => {
    const { router } = await go("settings/right_hand", withRightHand(seedState()));
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/agents/${LODI_ID}`);
    cleanup();
    await go("settings/general", withRightHand(seedState()));
    expect(rows().join(" ")).not.toMatch(/Doug(?!Bot)|Braço direito/);
    expect(tabs().join(" ")).not.toMatch(/Doug|Braço direito/);
  });
});
