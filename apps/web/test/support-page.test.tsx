import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup } from "@testing-library/react";
import { createFakeApi, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const page = (authConfig = {}) => createFakeApi(seedState({ me: null, authConfig }));
const heading = () => screen().getByRole("heading", { level: 1 }).textContent;

describe("/support", () => {
  test("is public and TALOS's own, with the support address the server sets and the legal documents", async () => {
    await renderApp("/support", {
      api: page({ support: { email: "ajuda@example.com", whatsapp: "+55 11 99999-0000" } }),
    });
    expect(heading()).toBe("Suporte");
    const links = [...document.querySelectorAll<HTMLAnchorElement>(".legal__doc a")].map((a) => a.getAttribute("href"));
    expect(links).toContain("mailto:ajuda@example.com");
    expect(links).toContain("https://wa.me/5511999990000");
    expect(links).toContain("/termos");
    expect(links).toContain("/privacidade");
    expect(document.body.textContent).not.toContain("agentes.chat");
  });

  test("reads English outside Portuguese, with the legal address when the server sets no support address", async () => {
    const { services } = await renderApp("/support", { api: page() });
    await act(async () => {
      await services.i18n.changeLanguage("en");
    });
    await settle(3);
    expect(heading()).toBe("Support");
    const links = [...document.querySelectorAll<HTMLAnchorElement>(".legal__doc a")].map((a) => a.getAttribute("href"));
    expect(links).toContain("mailto:legal@talos.app");
    expect(links).toContain("/terms");
    expect(links).toContain("/privacy");
  });

  test("/suporte is the same page", async () => {
    await renderApp("/suporte", { api: page() });
    expect(heading()).toBe("Suporte");
  });
});
