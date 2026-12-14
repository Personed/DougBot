import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { PublicMarketplaceCard, PublicMarketplaceItem } from "@talos/client";
import { cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, fakeMarketplaceOf, ORG_ID, seedState } from "./fake-api";
import type { FakeMarketplace } from "./fakes/marketplace";
import { renderApp, screen, settle } from "./render";

/** The public Marketplace (docs/adr/doug-0114-marketplace-bots-skills.md, addendum 2026-12-10). */

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

const cards: PublicMarketplaceCard[] = [
  {
    id: "builtin-bot-garimpo",
    kind: "bot",
    name: "Garimpo",
    summary: "Acha as dores que se repetem nos comentários.",
    category: "marketing",
    tags: [],
    authorName: "DougBot",
    installCount: 4,
    bot: { handle: "garimpo", role: "Pesquisa", appearance: null },
  },
  {
    id: "builtin-skill-ler-contrato",
    kind: "skill",
    name: "Ler contrato",
    summary: "Aponta as cláusulas que pedem atenção.",
    category: "legal",
    tags: [],
    authorName: "DougBot",
    installCount: 0,
    bot: null,
  },
];

const garimpo: PublicMarketplaceItem = {
  id: "builtin-bot-garimpo",
  kind: "bot",
  name: "Garimpo",
  summary: "Acha as dores que se repetem nos comentários.",
  description: "",
  category: "marketing",
  tags: [],
  authorName: "DougBot",
  version: 1,
  installCount: 4,
  updatedAt: "2026-12-10T12:00:00.000Z",
  bot: { handle: "garimpo", role: "Pesquisa", instructions: "Leia.", appearance: null, skills: [], knowledgeCount: 0 },
  skill: null,
  preview: false,
  shareId: null,
};

test("signed out, the grid sends the person to sign in first", async () => {
  const state = seedState();
  state.me = null;
  const api = createFakeApi(state);
  const { router } = await renderApp("/marketplace", { api });
  await settle(8);
  expect(router.state.location.pathname).toBe("/login");
  expect(screen().queryByRole("heading", { level: 1, name: "Bots e skills para o seu DougBot" })).toBeNull();
});

test("signed out, an item's page shows only the start and a way to read it all", async () => {
  const state = seedState();
  state.me = null;
  const api = createFakeApi(state);
  const fake = fakeMarketplaceOf.get(api) as FakeMarketplace;
  let catalogRead = false;
  fake.client.publicCatalog = async () => {
    catalogRead = true;
    return { items: cards };
  };
  fake.client.publicItem = async () => ({
    ...garimpo,
    bot: garimpo.bot ? { ...garimpo.bot, instructions: "Leia os comentários…" } : null,
    preview: true,
  });
  await renderApp("/marketplace/builtin-bot-garimpo", { api });
  await settle(8);
  expect(screen().getByRole("heading", { level: 1, name: "Garimpo" })).toBeTruthy();
  expect(screen().getByText("Leia os comentários…")).toBeTruthy();
  expect(screen().queryByRole("button", { name: "Ler mais" })).toBeNull();
  expect(screen().getByRole("link", { name: "Entre para ler tudo" })).toBeTruthy();
  // No grid for someone not signed in: no "Mais no Marketplace", and no read of it.
  expect(screen().queryByText("Mais no Marketplace")).toBeNull();
  expect(screen().queryByRole("link", { name: /Todo o Marketplace/ })).toBeNull();
  expect(catalogRead).toBe(false);
});

test("the grid lists every item, filters by kind and search, and each card opens its page", async () => {
  const api = createFakeApi(seedState());
  const fake = fakeMarketplaceOf.get(api) as FakeMarketplace;
  fake.client.publicCatalog = async () => ({ items: cards });
  await renderApp("/marketplace", { api });
  await settle(8);

  expect(screen().getByRole("heading", { level: 1, name: "Bots e skills para o seu DougBot" })).toBeTruthy();
  expect(screen().getByRole("link", { name: "Garimpo" })).toBeTruthy();
  expect(screen().getByRole("link", { name: "Ler contrato" })).toBeTruthy();

  fireEvent.click(screen().getByRole("radio", { name: "Skills" }));
  await settle(2);
  expect(screen().queryByRole("link", { name: "Garimpo" })).toBeNull();
  expect(screen().getByRole("link", { name: "Ler contrato" })).toBeTruthy();

  fireEvent.change(screen().getByRole("searchbox"), { target: { value: "nada disso" } });
  await settle(2);
  expect(screen().getByText("Nada encontrado")).toBeTruthy();
});

test("an item's page adds it to the person's workspace through the Marketplace's own import", async () => {
  const api = createFakeApi(seedState());
  const fake = fakeMarketplaceOf.get(api) as FakeMarketplace;
  const added: unknown[] = [];
  fake.client.publicItem = async () => garimpo;
  fake.client.importBot = async (orgId, itemId) => {
    added.push([orgId, itemId]);
    return { agent: { id: "a-new" } } as Awaited<ReturnType<FakeMarketplace["client"]["importBot"]>>;
  };
  await renderApp("/marketplace/builtin-bot-garimpo", { api });
  await settle(8);

  expect(screen().getByRole("heading", { level: 1, name: "Garimpo" })).toBeTruthy();
  fireEvent.click(screen().getByRole("button", { name: /^Adicionar a / }));
  await settle(8);
  expect(added).toEqual([[ORG_ID, "builtin-bot-garimpo"]]);
});

test("an item no longer there says so and leads back to the grid", async () => {
  const api = createFakeApi(seedState());
  await renderApp("/marketplace/builtin-bot-sumiu", { api });
  await settle(8);
  expect(screen().getByRole("heading", { level: 1, name: "Isto não está no Marketplace" })).toBeTruthy();
  expect(screen().getByRole("link", { name: "Ver o Marketplace inteiro" })).toBeTruthy();
});

test("a listing of this server's opens on another by its public link, which that server can read", async () => {
  const state = seedState();
  state.me = null;
  const api = createFakeApi(state);
  const fake = fakeMarketplaceOf.get(api) as FakeMarketplace;
  const id = "listing-01a26241-a3a6-7618-9b95-f61a1d7b4d85";
  fake.client.publicItem = async () => ({ ...garimpo, id, shareId: "AbCdEfGhIjKlMnOpQrStUv" });
  const went: string[] = [];
  const assign = window.location.assign;
  Object.defineProperty(window.location, "assign", { configurable: true, value: (to: string) => went.push(to) });
  try {
    await renderApp(`/marketplace/${id}`, { api });
    await settle(8);
    fireEvent.change(screen().getByLabelText("Endereço do seu servidor"), { target: { value: "dougbot.acme.com.br" } });
    fireEvent.click(screen().getByRole("button", { name: "Abrir lá" }));
    await settle(2);
    // Another server knows this one's listings by no id of its own: `/marketplace/listing-…` would be gone there.
    expect(went).toEqual(["https://dougbot.acme.com.br/s/AbCdEfGhIjKlMnOpQrStUv"]);
  } finally {
    Object.defineProperty(window.location, "assign", { configurable: true, value: assign });
  }
});
