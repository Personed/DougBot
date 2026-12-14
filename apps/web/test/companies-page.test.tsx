import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { isStrictEmail } from "@talos/client/lib/text";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, seedState } from "./fake-api";
import { installTurnstile, removeTurnstile } from "./fake-turnstile";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

/** What the page's form sent, and whether it was answered. */
let posted: { body: Record<string, unknown>; headers: Headers }[] = [];
const realFetch = globalThis.fetch;

function stubFetch(): void {
  posted = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/api/waitlist") || url.endsWith("/api/waitlist/confirm")) {
      posted.push({ body: JSON.parse(String(init?.body ?? "{}")), headers: new Headers(init?.headers) });
      return new Response(JSON.stringify({ ok: true }), { status: url.endsWith("confirm") ? 200 : 202 });
    }
    if (url.endsWith("/api/companies")) {
      posted.push({ body: JSON.parse(String(init?.body ?? "{}")), headers: new Headers(init?.headers) });
      return new Response(JSON.stringify({ ok: true }), { status: 202 });
    }
    if (url.endsWith("/api/companies/delete")) {
      posted.push({ body: JSON.parse(String(init?.body ?? "{}")), headers: new Headers(init?.headers) });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: { code: "not_found", message: "Not found" } }), { status: 404 });
  }) as unknown as typeof fetch;
}

/** Types the one field the waiting list has. */
async function typeEmail(email: string): Promise<void> {
  await act(async () => fireEvent.change(screen().getByLabelText("Seu e-mail"), { target: { value: email } }));
}
const join = () => screen().getByRole("button", { name: "Quero a implementação" }) as HTMLButtonElement;

describe("the landing and its waiting list", () => {
  test("a slow connection selects the compact cast without disabling the conversation", async () => {
    const original = Object.getOwnPropertyDescriptor(navigator, "connection");
    Object.defineProperty(navigator, "connection", { configurable: true, value: { effectiveType: "3g" } });
    try {
      await renderApp("/empresas", {
        api: createFakeApi(seedState({ me: null, instance: { cloud: false }, authConfig: { landingPage: true } })),
      });
      const page = document.querySelector<HTMLElement>(".lp");
      expect(page?.style.getPropertyValue("--lp-sheet")).toBe("var(--lp-compact)");
      expect(page?.classList.contains("lp-motion")).toBe(false);
      fireEvent.click(screen().getByRole("button", { name: /Falar com o Doug/ }));
      fireEvent.click(screen().getByRole("button", { name: "Ver meu dia" }));
      expect(document.querySelector(".lp-stage.lp-happy")).not.toBeNull();
    } finally {
      if (original) Object.defineProperty(navigator, "connection", original);
      else Reflect.deleteProperty(navigator, "connection");
    }
  });

  test("the original headline leads to a crew with one selected specialist and biography", async () => {
    await renderApp("/empresas", {
      api: createFakeApi(seedState({ me: null, instance: { cloud: false }, authConfig: { landingPage: true } })),
    });
    expect(screen().getByRole("heading", { level: 1 }).textContent).toBe(
      "Seu braço direito, com um time de IA inteiro.",
    );
    const orbit = document.querySelectorAll<HTMLAnchorElement>("[data-pick]");
    expect(orbit).toHaveLength(6);
    for (const link of orbit) {
      expect(link.getAttribute("href")).toBe("#time");
      fireEvent.click(link);
      expect(document.querySelector('[data-member][aria-pressed="true"]')?.getAttribute("data-member")).toBe(
        link.dataset.pick,
      );
      expect(document.querySelector("[data-bio]:not([hidden])")?.getAttribute("data-bio")).toBe(link.dataset.pick);
    }
    for (const name of ["Rosa", "Mark", "Doug"]) {
      const button = screen().getByRole("button", { name });
      fireEvent.click(button);
      expect(document.querySelectorAll('[data-member][aria-pressed="true"]')).toHaveLength(1);
      expect(button.getAttribute("aria-pressed")).toBe("true");
      const visible = document.querySelectorAll("[data-bio]:not([hidden])");
      expect(visible).toHaveLength(1);
      expect(visible[0]?.getAttribute("data-bio")).toBe(name.toLowerCase());
    }
  });

  test("Doug answers by keyboard, selects the requested demo and returns focus on Escape", async () => {
    await renderApp("/empresas", {
      api: createFakeApi(seedState({ me: null, instance: { cloud: false }, authConfig: { landingPage: true } })),
    });
    const meet = screen().getByRole("button", { name: /Falar com o Doug/ });
    fireEvent.click(meet);
    expect(document.activeElement).toBe(screen().getByRole("button", { name: "Criar campanha" }));
    const choice = screen().getByRole("button", { name: "Atender cliente" });
    fireEvent.click(choice);
    expect(choice.getAttribute("aria-pressed")).toBe("true");
    expect(screen().getByText(/Minha sugestão para o WhatsApp/)).toBeDefined();
    const preview = document.querySelector("#lp-dialog a");
    if (!preview) throw new Error("Missing screen preview");
    fireEvent.click(preview);
    const tab = screen().getByRole("tab", { name: "WhatsApp" });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(tab, { key: "ArrowRight" });
    expect(screen().getByRole("tab", { name: "Grupos" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(choice, { key: "Escape" });
    expect(document.activeElement).toBe(meet);
    expect(meet.getAttribute("aria-expanded")).toBe("false");
  });

  test("Doug calls in the right specialists and respects a change of motion preference", async () => {
    let reduce = false;
    const match = window.matchMedia.bind(window);
    const media = spyOn(window, "matchMedia").mockImplementation((query) => {
      const result = match(query);
      if (query.includes("prefers-reduced-motion")) {
        Object.defineProperty(result, "matches", {
          configurable: true,
          get: () => query.includes(": reduce") === reduce,
        });
      }
      return result;
    });
    try {
      await renderApp("/empresas", {
        api: createFakeApi(seedState({ me: null, instance: { cloud: false }, authConfig: { landingPage: true } })),
      });
      const gestures: string[] = [];
      for (const face of document.querySelectorAll(".lp-stage .lp-face")) {
        Object.defineProperty(face, "animate", { value: () => gestures.push(face.classList[1] ?? "") });
      }
      const ask = (name: string) => {
        fireEvent.click(screen().getByRole("button", { name }));
        return gestures.splice(0).sort();
      };
      fireEvent.click(screen().getByRole("button", { name: /Falar com o Doug/ }));
      expect(ask("Criar campanha")).toEqual(["lp-doug", "lp-mark", "lp-rosa", "lp-sony"]);
      expect(ask("Ver meu dia")).toEqual(["lp-doug"]);
      expect(ask("Atender cliente")).toEqual(["lp-doug", "lp-junin"]);
      reduce = true;
      expect(ask("Criar campanha")).toEqual([]);
      expect(document.querySelector("#lp-dialog p")?.textContent).toContain("A Rosa faz as artes");
    } finally {
      media.mockRestore();
    }
  });

  test("the bot check waits for the email field and sends its token only with the address", async () => {
    const widget = installTurnstile();
    stubFetch();
    try {
      await renderApp("/empresas", {
        api: createFakeApi(
          seedState({
            me: null,
            instance: { cloud: false },
            authConfig: { landingPage: true, turnstileSiteKey: "test" },
          }),
        ),
      });
      expect(widget.scripts()).toHaveLength(0);
      screen().getByLabelText("Seu e-mail").focus();
      await typeEmail("test@example.org");
      await settle(4);
      expect(widget.widgets[0]?.options.action).toBe("waitlist");
      await act(async () => fireEvent.click(join()));
      await settle(4);
      expect(posted).toHaveLength(1);
      expect(posted[0]?.headers.get("x-captcha-response")).toBe("w1-1");
      expect(widget.widgets[0]?.removed).toBe(true);
    } finally {
      removeTurnstile();
      globalThis.fetch = realFetch;
    }
  });

  test("a comma or a query in the address never counts as one, as on the server", () => {
    expect(isStrictEmail("ana@company.com")).toBe(true);
    expect(isStrictEmail("a,victim@x.com")).toBe(false);
    expect(isStrictEmail("a@b.co?cc=x")).toBe(false);
  });

  test("on agentes.chat Cloud the page is not found: neither the form nor its links exist there", async () => {
    stubFetch();
    try {
      window.history.replaceState(null, "", "/empresas");
      // The fake server is on the Cloud by default (`instance.cloud`).
      await renderApp("/empresas", { api: createFakeApi(seedState({ me: null })) });
      expect(screen().getByText(/Página não encontrada|Page not found/)).toBeDefined();
      expect(screen().queryByLabelText("E-mail")).toBeNull();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("the list is one email field: a bad address sends nothing, a good one sends it alone in the app's language", async () => {
    stubFetch();
    try {
      window.history.replaceState(null, "", "/empresas");
      // A self-hosted server: on the Cloud neither the route nor the page exists (ADR doug-0033).
      await renderApp("/empresas", {
        api: createFakeApi(seedState({ me: null, instance: { cloud: false }, authConfig: { landingPage: true } })),
      });
      // No other field, no box to tick.
      expect(screen().queryByLabelText("WhatsApp")).toBeNull();
      expect(screen().queryByRole("checkbox")).toBeNull();
      await typeEmail("a,victim@x.com");
      await act(async () => fireEvent.click(join()));
      await settle(2);
      expect(posted).toHaveLength(0);
      expect(screen().getByRole("alert").textContent).toContain("ana@empresa.com");
      await typeEmail("ana@aurora.com");
      await act(async () => fireEvent.click(join()));
      await settle(4);
      // The locale is a resolved code (`pt-BR`), never a raw browser tag.
      expect(posted.map((p) => p.body)).toEqual([{ email: "ana@aurora.com", locale: "pt-BR" }]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("the landing compares with Grok Bot, shows the team, and the implementation list answers in its own place", async () => {
    stubFetch();
    try {
      window.history.replaceState(null, "", "/empresas");
      await renderApp("/empresas", {
        api: createFakeApi(seedState({ me: null, instance: { cloud: false }, authConfig: { landingPage: true } })),
      });
      expect(screen().getByRole("heading", { level: 1, name: /Seu braço direito/ })).toBeDefined();
      const comparison = document.querySelector("#diferenca") as HTMLElement;
      expect(comparison.textContent).toContain("pessoas e agentes de IA trabalham nos mesmos grupos");
      expect(comparison.textContent).not.toMatch(/como paga|assinatura|preço|certificad[oa]/i);
      const columns = [...comparison.querySelectorAll("article")];
      expect(columns).toHaveLength(2);
      expect(columns[0]?.textContent).toContain("Grok Bot");
      expect(columns[0]?.textContent).toContain("Uso pessoal");
      expect(columns[1]?.textContent).toContain("Uso empresarial");
      for (const column of columns) {
        expect([...column.querySelectorAll("dt")].map((term) => term.textContent)).toEqual([
          "Servidor e dados",
          "Modelos de IA",
          "Segurança",
          "Auditoria",
        ]);
      }
      expect([...comparison.querySelectorAll("article:last-child dd")].map((entry) => entry.textContent)).toEqual([
        expect.stringContaining("próprio servidor"),
        expect.stringContaining("modelo e o provedor de cada agente"),
        expect.stringContaining("aprovação humana"),
        expect.stringContaining("evidências assinadas para auditorias ISO/IEC 42001 e 27001"),
      ]);
      for (const name of ["Doug", "Rosa", "Sony", "Mark", "Chess", "Kiara", "Junin"])
        expect(screen().getAllByText(name).length).toBeGreaterThan(0);
      // Whoever runs a server of their own finds the one-line install, the code on GitHub, the docs and the team.
      const own = document.querySelector("#instalar") as HTMLElement;
      expect(own.querySelector("pre")?.textContent).toBe("curl -fsSL https://talos.app/install | sh");
      expect([...own.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([
        "https://github.com/TALOSAPP/TALOS",
        "https://apps.apple.com/us/app/talos/id6834280635",
        "/docs",
        "/docs/install-on-a-server",
        "mailto:dev@talos.app",
      ]);
      // The hero leads to the implementation list and GitHub (no "Instalar grátis" CTA in hero, PR #443); nav links to #instalar.
      expect(screen().getByRole("link", { name: "Implementar na minha empresa" }).getAttribute("href")).toBe("#lista");
      expect(screen().queryByRole("link", { name: /Instalar grátis/ })).toBeNull();
      expect(screen().getByRole("link", { name: "Instalar" }).getAttribute("href")).toBe("#instalar");
      for (const link of screen().getAllByRole("link", { name: "TALOS no GitHub (abre em outra aba)" })) {
        expect(link.getAttribute("href")).toBe("https://github.com/TALOSAPP/TALOS");
        expect(link.getAttribute("target")).toBe("_blank");
      }
      await typeEmail("ana@aurora.com");
      await act(async () => fireEvent.click(join()));
      await settle(4);
      expect(posted).toHaveLength(1);
      // The answer takes the field's place on the same page: the landing stays around it.
      expect(screen().getByRole("heading", { level: 2, name: "Você está na lista." })).toBeDefined();
      expect(screen().queryByLabelText("Seu e-mail")).toBeNull();
      expect(screen().getByRole("heading", { level: 1, name: /Seu braço direito/ })).toBeDefined();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("the real screens change by tab, and each system's tab offers its app", async () => {
    stubFetch();
    try {
      window.history.replaceState(null, "", "/empresas");
      await renderApp("/empresas", {
        api: createFakeApi(seedState({ me: null, instance: { cloud: false }, authConfig: { landingPage: true } })),
      });
      const shot = () => document.querySelector("#cl-screen-panel img") as HTMLImageElement;
      expect(shot().getAttribute("src")).toBe("/landing/pt-channel.webp");
      await act(async () => fireEvent.click(screen().getByRole("tab", { name: "Seu time" })));
      expect(shot().getAttribute("src")).toBe("/landing/pt-team.webp");
      expect(screen().getByRole("tab", { name: "Seu time" }).getAttribute("aria-selected")).toBe("true");
      // The connections name the services and any MCP server.
      for (const name of ["WhatsApp", "Gmail", "Notion", "Qualquer servidor MCP"])
        expect(screen().getAllByText(name).length).toBeGreaterThan(0);
      // The install block starts on the server, and each desktop tab offers that system's app.
      expect(screen().getByRole("tab", { name: "Servidor" }).getAttribute("aria-selected")).toBe("true");
      await act(async () => fireEvent.click(screen().getByRole("tab", { name: "macOS" })));
      await settle(2);
      expect(screen().getByRole("link", { name: "Baixar para macOS (Apple Silicon)" })).toBeDefined();
      expect(screen().getByRole("link", { name: "Passo a passo completo" }).getAttribute("href")).toBe(
        "/download?system=mac",
      );
      await act(async () => fireEvent.click(screen().getByRole("button", { name: "Baixar a versão x64" })));
      expect(screen().getByRole("link", { name: "Baixar para macOS (Intel)" }).getAttribute("href")).toBe(
        "/download?system=mac&arch=x64",
      );
      expect(screen().getByRole("link", { name: "Passo a passo completo" }).getAttribute("href")).toBe(
        "/download?system=mac&arch=x64",
      );
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("the list's link confirms the address on a POST and lands on the page saying so", async () => {
    stubFetch();
    try {
      const token = "Kp3vTz8bRnW2sQyL6mXj0AdCg4HeFuN1";
      window.history.replaceState(null, "", `/empresas?lista=${token}`);
      await renderApp(`/empresas?lista=${token}`, {
        api: createFakeApi(seedState({ me: null, instance: { cloud: false }, authConfig: { landingPage: true } })),
      });
      await settle(4);
      expect(posted.map((p) => p.body)).toEqual([{ token }]);
      expect(screen().getByRole("heading", { level: 2, name: "E-mail confirmado." })).toBeDefined();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("the delete link asks first, and only its button posts the token to erase", async () => {
    stubFetch();
    try {
      const token = "Kp3vTz8bRnW2sQyL6mXj0AdCg4HeFuN1";
      window.history.replaceState(null, "", `/empresas?delete=${token}`);
      await renderApp(`/empresas?delete=${token}`, {
        api: createFakeApi(seedState({ me: null, instance: { cloud: false }, authConfig: { landingPage: true } })),
      });
      // Opening the page posts nothing: a scanner that only fetches the link deletes nothing.
      expect(posted).toHaveLength(0);
      // The button sends the token, on a POST, and the page says it is gone.
      await act(async () =>
        fireEvent.click(screen().getByRole("button", { name: /Apagar meu pedido|Delete my request/ })),
      );
      await settle(4);
      const [erase] = posted;
      expect(erase?.body).toMatchObject({ token });
      expect(erase?.headers.get("content-type")).toContain("application/json");
      expect(screen().getByText(/Pedido apagado|Request deleted/)).toBeDefined();
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
