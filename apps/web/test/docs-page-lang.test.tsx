import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { cleanup, fireEvent } from "@testing-library/react";
import { docLang } from "@/docs/doug-docs";
import { createFakeApi, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

/* The docs have a language switch of their own: the document says what the page shows, or Chrome offers to translate a
   page already in the reader's language. */
describe("the docs say their language on the document", () => {
  test("the page's language is the document's, follows its switch, and the app's own comes back on leaving", async () => {
    await renderApp("/docs/install-on-a-server", { api: createFakeApi(seedState({ me: null })) });
    await settle(6);
    expect(document.documentElement.lang).toBe("pt-BR");
    fireEvent.click(screen().getByRole("combobox", { name: "Idioma" }));
    fireEvent.click(await screen().findByRole("option", { name: "English" }));
    await settle(6);
    expect(screen().getByRole("heading", { level: 1 }).textContent).toBe("Install TALOS on a server");
    expect(document.documentElement.lang).toBe("en");
    cleanup();
    expect(document.documentElement.lang).not.toBe("en");
  });

  test("the open source page, written in Portuguese and English only, says which of the two it shows", () => {
    expect(docLang("open-source", "es")).toBe("en");
    expect(docLang("open-source", "pt-BR")).toBe("pt-BR");
    expect(docLang("install-on-a-server", "es")).toBe("es");
    expect(docLang(undefined, "de")).toBe("de");
  });
});
