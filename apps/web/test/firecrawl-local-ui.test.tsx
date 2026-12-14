import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { FIRECRAWL_SOURCE_URL } from "@talos/client/lib/about";
import { catalogLabel } from "@talos/client/lib/tool-labels";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createI18n } from "@/i18n";
import { service } from "./catalog";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const type = (el: Element, value: string) => act(async () => fireEvent.change(el, { target: { value } }));

const openCatalog = async (firecrawlLocal: boolean) => {
  const state = seedState({
    connections: [],
    instance: { firecrawlLocal },
  });
  const api = createFakeApi(state);
  await renderApp(`/org/${ORG_ID}/settings/connectors`, { api });
  await settle(8);
  await click(screen().getByRole("button", { name: "Conectar um app" }));
  return { state, dialog: screen().getByRole("dialog", { name: "Conectar um app" }) };
};

const tileNames = (dialog: HTMLElement) =>
  [...dialog.querySelectorAll(".catalog-tile__name")].map((el) => el.textContent);

describe("Firecrawl Local in ConnectorCatalog", () => {
  test("appears with native free status in All, Data and Connected views when instance.firecrawlLocal is true", async () => {
    const { dialog } = await openCatalog(true);

    const tile = within(dialog).getByRole("button", { name: "Firecrawl Local, nativo e grátis" });
    expect(tile.querySelector(".catalog-icon__check")).toBeTruthy();
    expect(tile.querySelector(".ac-chip")?.textContent).toBe("Nativo · Grátis");
    expect(tile.textContent).toContain("Markdown");

    // Visible under Dados ("data") category even without searching.
    const cats = within(dialog).getByRole("radiogroup", { name: "Categorias" });
    await click(within(cats).getByRole("radio", { name: /^Dados/ }));
    expect(tileNames(dialog)).toContain("Firecrawl Local");

    // Also listed under Conectados since it is natively active.
    await click(within(cats).getByRole("radio", { name: /^Conectados/ }));
    expect(tileNames(dialog)).toContain("Firecrawl Local");
  });

  test("is hidden when instance.firecrawlLocal is false", async () => {
    const { dialog } = await openCatalog(false);
    expect(within(dialog).queryByRole("button", { name: /Firecrawl Local/ })).toBeNull();
    expect(tileNames(dialog)).not.toContain("Firecrawl Local");
  });

  test("is searchable by firecrawl, scraping, crawl, map and markdown", async () => {
    const { dialog } = await openCatalog(true);
    const search = within(dialog).getByRole("searchbox", { name: "Buscar app" });

    for (const term of ["firecrawl", "scraping", "scrape", "crawl", "map", "markdown", "web"]) {
      await type(search, term);
      expect(tileNames(dialog)).toContain("Firecrawl Local");
    }
  });

  test("clicking Firecrawl Local opens the detail pane with zero-credit info and no Connect or API key prompt", async () => {
    const { state, dialog } = await openCatalog(true);
    await click(within(dialog).getByRole("button", { name: "Firecrawl Local, nativo e grátis" }));

    const detail = service("Firecrawl Local");
    expect(detail.textContent).toContain("Ativo nativamente · 0 créditos");
    expect(detail.textContent).toContain("O que já vem ativo nativamente");
    expect(detail.textContent).toContain("web_fetch");
    expect(detail.textContent).toContain("web_map");
    expect(detail.textContent).toContain("web_crawl");
    expect(detail.textContent).toContain("sem precisar de chave de API");
    expect(detail.textContent).toContain("Sem precisar instalar nada.");

    // No broken Connect / Reconnect button or API key field.
    expect(within(detail).queryByRole("button", { name: /Conectar|Reconectar/ })).toBeNull();
    expect(within(detail).queryByLabelText(/Chave de API/i)).toBeNull();

    // Closing the detail pane keeps the catalog open and makes no connect API calls.
    await click(within(detail).getByRole("button", { name: "Fechar" }));
    expect(screen().queryByRole("dialog", { name: "Firecrawl Local" })).toBeNull();
    expect(screen().getByRole("dialog", { name: "Conectar um app" })).toBe(dialog);
    expect(
      state.calls.filter((c) =>
        ["customConnectors.connect", "connectors.startOAuth", "connectors.connectWithKey"].includes(c.method),
      ),
    ).toEqual([]);
  });
});

describe("Firecrawl Local in AboutSection", () => {
  test("renders AGPL-3.0 attribution link when instance.firecrawlLocal is true", async () => {
    const state = seedState({
      authConfig: { cloud: false },
      instance: { version: "2026.12.03.1", firecrawlLocal: true },
    });
    await renderApp(`/org/${ORG_ID}/settings/about`, { api: createFakeApi(state) });
    await settle(8);

    const link = screen().getByRole("link", { name: "Firecrawl Local" });
    expect(link.getAttribute("href")).toBe(FIRECRAWL_SOURCE_URL);
    expect(link.getAttribute("href")).toBe("https://github.com/firecrawl/firecrawl");
    expect(link.closest("p")?.textContent).toContain("AGPL-3.0");
  });

  test("omits Firecrawl Local attribution when instance.firecrawlLocal is false", async () => {
    const state = seedState({
      authConfig: { cloud: false },
      instance: { version: "2026.12.03.1", firecrawlLocal: false },
    });
    await renderApp(`/org/${ORG_ID}/settings/about`, { api: createFakeApi(state) });
    await settle(8);

    expect(screen().queryByRole("link", { name: "Firecrawl Local" })).toBeNull();
  });
});

describe("Firecrawl Local tool labels (en & pt-BR)", () => {
  test("labels web_fetch neutrally and web_map/web_crawl with Firecrawl Local", () => {
    const en = createI18n("en").t;
    const pt = createI18n("pt-BR").t;

    expect(catalogLabel(en, "web_fetch")).toBe("Read web page");
    expect(catalogLabel(en, "web_map")).toBe("Map site · Firecrawl Local");
    expect(catalogLabel(en, "web_crawl")).toBe("Crawl site · Firecrawl Local");

    expect(catalogLabel(pt, "web_fetch")).toBe("Ler página da web");
    expect(catalogLabel(pt, "web_map")).toBe("Mapear site · Firecrawl Local");
    expect(catalogLabel(pt, "web_crawl")).toBe("Rastrear site · Firecrawl Local");
  });
});
