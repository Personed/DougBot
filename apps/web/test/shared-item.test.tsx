import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { SharedMarketplaceItem } from "@talos/client";
import { cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, fakeMarketplaceOf, ORG_ID, seedState } from "./fake-api";
import type { FakeMarketplace } from "./fakes/marketplace";
import { renderApp, screen, settle } from "./render";

/** A shared bot's public page (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-10). */

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

const SHARE_ID = "AbCdEfGhIjKlMnOpQrStUv";
const LONG = "Leia os comentários mais votados do nicho e anote cada dor repetida. ".repeat(20);

const item: SharedMarketplaceItem = {
  shareId: SHARE_ID,
  kind: "bot",
  name: "Garimpo de Dores com um nome bem comprido para ver a quebra de linha",
  summary: "Acha as dores que se repetem nos comentários.",
  description: "",
  category: "marketing",
  tags: [],
  authorName: "Rita",
  version: 2,
  installCount: 3,
  updatedAt: "2026-12-10T12:00:00.000Z",
  bot: {
    handle: "garimpo",
    role: "Pesquisa",
    instructions: LONG,
    appearance: null,
    skills: [{ slug: "ler-comentarios", name: "ler-comentarios", description: "Lê os 50 comentários do topo." }],
    knowledgeCount: 2,
  },
  skill: null,
  preview: false,
};

test("shows the bot, folds long instructions and adds it to the person's workspace", async () => {
  const api = createFakeApi(seedState());
  const fake = fakeMarketplaceOf.get(api) as FakeMarketplace;
  const added: unknown[] = [];
  fake.client.shared = async () => item;
  fake.client.importShared = async (orgId, shareId) => {
    added.push([orgId, shareId]);
    return { kind: "bot", agentId: "a-new", skillId: null, renamedHandle: false };
  };
  await renderApp(`/s/${SHARE_ID}`, { api });
  await settle(8);

  expect(screen().getByRole("heading", { level: 1, name: item.name })).toBeTruthy();
  expect(screen().getByText("por Rita")).toBeTruthy();
  for (const chip of ["Marketing", "1 skill", "2 memórias", "adicionado 3 vezes"]) {
    expect(screen().getByText(chip)).toBeTruthy();
  }
  expect(screen().queryByText(LONG.trim())).toBeNull();
  fireEvent.click(screen().getByRole("button", { name: "Ler mais" }));
  await settle(2);
  expect(screen().getByText(LONG.trim(), { normalizer: (s) => s.trim() })).toBeTruthy();

  fireEvent.click(screen().getByRole("button", { name: /^Adicionar a / }));
  await settle(8);
  expect(added).toEqual([[ORG_ID, SHARE_ID]]);
});

test("a link that no longer works says so", async () => {
  const api = createFakeApi(seedState());
  await renderApp(`/s/${SHARE_ID}`, { api });
  await settle(8);
  expect(screen().getByRole("heading", { level: 1, name: "Este link não funciona mais" })).toBeTruthy();
});

test("signed out, the person's own server comes first, remembered next time, and the link is reported", async () => {
  const state = seedState();
  state.me = null;
  const api = createFakeApi(state);
  const fake = fakeMarketplaceOf.get(api) as FakeMarketplace;
  const reported: string[] = [];
  fake.client.shared = async () => item;
  fake.client.reportShared = async (shareId) => {
    reported.push(shareId);
  };
  const went: string[] = [];
  const assign = window.location.assign;
  Object.defineProperty(window.location, "assign", { configurable: true, value: (to: string) => went.push(to) });
  try {
    await renderApp(`/s/${SHARE_ID}`, { api });
    await settle(8);
    // Signed out, the person's own server comes first, its address in sight.
    expect(screen().getByRole("heading", { level: 2, name: "Adicione ao seu DougBot" })).toBeTruthy();
    const field = screen().getByLabelText("Endereço do seu servidor");
    fireEvent.change(field, { target: { value: "not an address" } });
    fireEvent.click(screen().getByRole("button", { name: "Abrir lá" }));
    await settle(2);
    expect(screen().getByRole("alert").textContent).toContain("dougbot.suaempresa.com");
    fireEvent.change(field, { target: { value: "dougbot.acme.com.br/qualquer" } });
    fireEvent.click(screen().getByRole("button", { name: "Abrir lá" }));
    await settle(2);
    expect(went).toEqual([`https://dougbot.acme.com.br/s/${SHARE_ID}`]);
    expect(localStorage.getItem("dougbot.share.server")).toBe("https://dougbot.acme.com.br");

    fireEvent.click(screen().getByRole("button", { name: "Denunciar" }));
    await settle(4);
    expect(reported).toEqual([SHARE_ID]);
    expect(screen().getByText("Obrigado. Este link vai ser analisado.")).toBeTruthy();

    // The next link offers that server first.
    cleanup();
    await renderApp(`/s/${SHARE_ID}`, { api });
    await settle(8);
    expect(screen().getByRole("button", { name: "Adicionar em dougbot.acme.com.br" })).toBeTruthy();
  } finally {
    Object.defineProperty(window.location, "assign", { configurable: true, value: assign });
  }
});

test("a server that takes no new accounts offers only signing in there, and a machine's name opens as an address", async () => {
  const state = seedState({ authConfig: { signupOpen: false } });
  state.me = null;
  const api = createFakeApi(state);
  const fake = fakeMarketplaceOf.get(api) as FakeMarketplace;
  fake.client.shared = async () => item;
  const went: string[] = [];
  const assign = window.location.assign;
  Object.defineProperty(window.location, "assign", { configurable: true, value: (to: string) => went.push(to) });
  try {
    await renderApp(`/s/${SHARE_ID}`, { api });
    await settle(8);
    // Someone with no account here (DougBot's own site takes none) isn't offered one.
    expect(screen().getByText(`Já tem conta no ${window.location.host}?`)).toBeTruthy();
    expect(screen().getByRole("button", { name: "Entrar para adicionar" })).toBeTruthy();
    expect(screen().queryByRole("button", { name: "Criar conta" })).toBeNull();
    // A server on the person's own network, named with no dot.
    fireEvent.change(screen().getByLabelText("Endereço do seu servidor"), { target: { value: "http://doug:3000" } });
    fireEvent.click(screen().getByRole("button", { name: "Abrir lá" }));
    await settle(2);
    expect(went).toEqual([`http://doug:3000/s/${SHARE_ID}`]);
  } finally {
    Object.defineProperty(window.location, "assign", { configurable: true, value: assign });
  }
});
