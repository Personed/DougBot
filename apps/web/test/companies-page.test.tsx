import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { isStrictEmail } from "@talos/client/lib/text";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, seedState } from "./fake-api";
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
      expect(screen().getByRole("heading", { level: 1, name: "Forged for autonomy" })).toBeDefined();
      // The comparison names the other service as its own column, and every row says both sides.
      expect(screen().getAllByText("Grok Bot").length).toBeGreaterThan(0);
      expect(screen().getAllByText("Onde roda").length).toBe(2);
      expect(screen().getAllByText("Num servidor só seu").length).toBeGreaterThan(0);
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
      // The hero and bar lead to self-service sign-up; nav still links to the install section.
      for (const link of screen().getAllByRole("link", { name: "Criar meu workspace" }))
        expect(link.getAttribute("href")).toBe("/signup");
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
      expect(screen().getByRole("heading", { level: 1, name: "Forged for autonomy" })).toBeDefined();
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("first-party Pix turns the implementation list into the self-service sign-up close", async () => {
    window.history.replaceState(null, "", "/empresas");
    await renderApp("/empresas", {
      api: createFakeApi(
        seedState({
          me: null,
          instance: { cloud: false },
          authConfig: { landingPage: true, billingProvider: "mercadopago" },
        }),
      ),
    });
    await settle(5);
    expect(screen().queryByLabelText("Seu e-mail")).toBeNull();
    expect(screen().queryByRole("button", { name: "Quero a implementação" })).toBeNull();
    expect(screen().getAllByRole("link", { name: "Criar meu workspace" }).length).toBeGreaterThan(1);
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
      expect(screen().getByRole("link", { name: "Baixar para macOS" })).toBeDefined();
      expect(screen().getByRole("link", { name: "Passo a passo completo" }).getAttribute("href")).toBe(
        "/download?system=mac",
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
