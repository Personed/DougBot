import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, fakePortalOf, meWithRole, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { type FakePortal, portalCard } from "./fakes/portal";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

/*
 * Gestão de projetos in simple mode (docs/adr/doug-0045-simple-mode.md): everyone's by default, so the way to make the
 * first client or project (docs/adr/doug-0111-project-management-name.md) is there too, in the empty page and its head.
 */

type State = ReturnType<typeof seedState>;
/** A server with an approval portal, in simple mode ("Mostrar opções avançadas" off). */
const simple = () => withChatPrefs(seedState({ authConfig: { approvalPortal: true } }), {});

async function go(state: State = simple(), seed: (portal: FakePortal) => void = () => {}) {
  const api = createFakeApi(state);
  const portal = fakePortalOf.get(api) as FakePortal;
  portal.cards = [];
  portal.items = [];
  portal.clients = [];
  seed(portal);
  const app = await renderApp(`/org/${ORG_ID}/portal`, { api });
  await settle(8);
  return { ...app, portal };
}

const page = () => document.querySelector<HTMLElement>(".lab-page") as HTMLElement;
const head = () => page().querySelector<HTMLElement>(".lab-page__head") as HTMLElement;
const empty = () => page().querySelector<HTMLElement>(".ac-empty") as HTMLElement;
const NEW = "Novo cliente ou projeto";

async function make(opener: HTMLElement, kind: string, name: string) {
  opener.focus();
  await act(async () => fireEvent.keyDown(opener, { key: "Enter" }));
  await settle(4);
  await act(async () => fireEvent.click(within(document.body).getByRole("menuitem", { name: kind })));
  const dialog = within(document.body).getByRole("dialog");
  await act(async () => fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: name } }));
  await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Criar" })));
  await settle(8);
}

describe("Gestão de projetos in simple mode", () => {
  test("with nothing yet, both the page and its head make the first one; the words aren't said twice", async () => {
    const app = await go();
    expect(page()).toBeTruthy();
    expect(within(head()).getByRole("button", { name: NEW })).toBeTruthy();
    expect(empty().querySelector(".ac-empty__title")?.textContent).toBe("Nenhum cliente ou projeto ainda");
    expect(empty().querySelector(".ac-empty__text")?.textContent).toBe("Crie o primeiro em Novo.");
    await make(within(empty()).getByRole("button", { name: NEW }), "Novo cliente", "Padaria Sol");
    expect(app.router.state.location.href).toContain("client=padaria-sol");
    expect(screen().getByRole("heading", { level: 1 }).textContent).toContain("Padaria Sol");
  });

  test("with clients, the head still makes another one", async () => {
    const app = await go(simple(), (portal) => {
      portal.cards = [portalCard({ id: "c-000001", client: "acme-foods", title: "Lançamento" })];
      portal.clients = ["acme-foods"];
    });
    expect(page().querySelector(".lab-rows")).toBeTruthy();
    await make(within(head()).getByRole("button", { name: NEW }), "Novo projeto", "Site Novo");
    expect(app.router.state.location.href).toContain("client=site-novo");
  });

  test("a project is listed as a project, never counted as a client", async () => {
    await go(simple(), (portal) => {
      portal.clients = ["acme-foods", "site-novo"];
      portal.made["site-novo"] = "project";
    });
    expect(head().textContent).toContain("1 cliente · 1 projeto");
    expect(head().textContent).not.toContain("2 clientes");
    const clients = within(page()).getByRole("region", { name: "Clientes" });
    const projects = within(page()).getByRole("region", { name: "Projetos" });
    expect(clients.querySelectorAll(".lab-rows__item")).toHaveLength(1);
    expect(projects.querySelectorAll(".lab-rows__item")).toHaveLength(1);
    expect(projects.textContent).toContain("Site");
  });

  test("a client the team hid can be shown again", async () => {
    const app = await go(simple(), (portal) => {
      portal.clients = ["acme-foods"];
      portal.hidden.add("acme-foods");
    });
    await act(async () => fireEvent.click(within(page()).getByRole("button", { name: "Mostrar de novo" })));
    await settle(8);
    expect(app.portal.hidden.size).toBe(0);
    expect(page().querySelector(".lab-rows")).toBeTruthy();
  });

  test("who can't give agents work gets no button, and the page says who makes the first one", async () => {
    const state = simple();
    meWithRole(state, []);
    // Everyone's base without "give agents work" (`assign_work`).
    const everyone = state.roles?.find((r) => r.kind === "everyone");
    if (everyone) everyone.permissions = ["post"];
    await go(state);
    expect(within(page()).queryByRole("button", { name: NEW })).toBeNull();
    expect(empty().querySelector(".ac-empty__text")?.textContent).toBe(
      "O primeiro é criado por quem pode dar trabalho aos agentes.",
    );
  });

  test("where the approval portal isn't this workspace's: Em breve, with nothing to press (ADR 9001 §18)", async () => {
    const state = simple();
    const org = state.me?.organizations[0];
    if (org) org.portal = false;
    await go(state);
    expect(screen().getByText("Em breve")).toBeTruthy();
    expect(screen().queryByRole("button", { name: NEW })).toBeNull();
  });
});
