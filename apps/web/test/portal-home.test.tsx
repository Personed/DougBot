import { afterAll, afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

// Exactly one hour old stays "há 1 h": a run just after midnight must not turn it into yesterday.
setSystemTime(new Date("2026-06-15T12:00:00Z"));
afterAll(() => setSystemTime());

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, fakePortalOf, ORG_ID, seedState } from "./fake-api";
import type { FakePortal } from "./fakes/portal";
import { agencyMembers, fillAgency } from "./fakes/portal-agency";
import { renderApp, settle } from "./render";

// The portal's first screen in the redesign (docs/adr/doug-0055-redesign-vidro.md): chips that switch the view, a
// glass card per client with its ring, its line and what waits on the team, and the client's latest reply.

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

/** The agency's portal, the client's words on Acme's adjustment said an hour ago. */
const withReply = (portal: FakePortal) => {
  fillAgency(portal);
  const a1 = portal.items.find((i) => i.id === "a1");
  if (a1?.lastNote) a1.lastNote.at = new Date(Date.now() - 60 * 60_000).toISOString();
};

const go = async (path = "portal", seed: (portal: FakePortal) => void = withReply, embedded = false) => {
  const state = seedState({ authConfig: { approvalPortal: true, approvalPortalEmbedded: embedded } });
  const like = state.members[0];
  if (like) state.members.push(...agencyMembers(like));
  const api = createFakeApi(state);
  seed(fakePortalOf.get(api) as FakePortal);
  const app = await renderApp(`/org/${ORG_ID}/${path}`, { api });
  await settle(8);
  return app;
};
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const main = () => document.querySelector(".portal") as HTMLElement;
const chip = (name: RegExp) => within(main()).getByRole("button", { name });
const cards = () => [...main().querySelectorAll<HTMLAnchorElement>(".ph-client")];
const card = (name: string) => cards().find((c) => c.querySelector(".ph-client__name")?.textContent === name);

describe("the portal's clients, as glass cards", () => {
  test("a card per client: its mark, its name, what waits on the team, its line and its ring; the card opens it", async () => {
    await go();
    expect(cards().map((c) => c.querySelector(".ph-client__name")?.textContent)).toEqual([
      "Acme",
      "Norte Moveis",
      "Orla Cafe",
      "Zeta",
      "Vila Pet",
    ]);
    const line = (name: string) => card(name)?.querySelector(".ph-client__line")?.textContent;
    expect(line("Acme")).toBe("2 aprovados · 1 esperando · 1 em ajuste · 2 em produção");
    expect(line("Norte Moveis")).toBe("3 aprovados");
    expect(line("Orla Cafe")).toBe("3 esperando");
    expect(line("Vila Pet")).toBe("Sem trabalho aberto");
    // The ring: the share of the open work the client approved.
    const ring = (name: string) => card(name)?.querySelector(".portal-ring")?.textContent ?? null;
    expect([ring("Acme"), ring("Norte Moveis"), ring("Orla Cafe"), ring("Vila Pet")]).toEqual([
      "33%",
      "100%",
      "0%",
      null,
    ]);
    // In lime, how many wait on the team: Acme's adjustment and its other late card.
    expect(card("Acme")?.querySelector(".ph-client__badge")?.textContent).toContain("2");
    expect(card("Norte Moveis")?.querySelector(".ph-client__badge")).toBeNull();
    expect(card("Acme")?.querySelector(".portal-mark")?.textContent).toBe("A");
    expect(card("Acme")?.getAttribute("href")).toBe(`/org/${ORG_ID}/portal?client=acme`);
    // The full overview's tiles aren't here.
    expect(within(main()).queryByRole("region", { name: "Agora" })).toBeNull();
  });

  test("Novo makes a project: its board opens, and it is on the list as a project", async () => {
    const app = await go();
    const button = within(main()).getByRole("button", { name: "Novo cliente ou projeto" });
    button.focus();
    await act(async () => fireEvent.keyDown(button, { key: "Enter" }));
    await settle(4);
    await click(within(document.body).getByRole("menuitem", { name: "Novo projeto" }));
    const dialog = within(document.body).getByRole("dialog");
    await act(async () => fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "Site Novo" } }));
    await click(within(dialog).getByRole("button", { name: "Criar" }));
    await settle(8);
    expect(app.router.state.location.href).toContain("client=site-novo");
    expect(main().querySelector("h1")?.textContent).toContain("Site Novo");
  });

  test("the chips count the clients, the replies and what is scheduled; the latest reply opens its card", async () => {
    await go();
    expect(chip(/^Clientes · 5$/).getAttribute("aria-pressed")).toBe("true");
    expect(chip(/^Respostas · 1$/).getAttribute("aria-pressed")).toBe("false");
    expect(chip(/^Agendados · 1$/)).toBeTruthy();
    const last = within(main()).getByRole("region", { name: "Última resposta" });
    expect(last.querySelector(".ph-reply__quote")?.textContent).toBe("Trocar a música e cortar os 3 segundos finais.");
    expect(last.querySelector(".ph-reply__line")?.textContent).toBe("Acme · Depoimento da aluna Júlia · há 1 h");
    const reply = within(last).getByRole("link", { name: "Responder: Depoimento da aluna Júlia" });
    expect(reply.textContent).toBe("Responder");
    expect(reply.getAttribute("href")).toBe(`/org/${ORG_ID}/portal?client=acme&tab=plan&card=c-00a001`);
  });

  test("Respostas, Agendados and Visão completa switch the view, in the address", async () => {
    const { router } = await go();
    await click(chip(/^Respostas/));
    expect(router.state.location.search).toEqual({ view: "replies" });
    const replies = within(main()).getByRole("region", { name: "Respostas dos clientes" });
    expect([...replies.querySelectorAll(".ph-reply__quote")].map((q) => q.textContent)).toEqual([
      "Trocar a música e cortar os 3 segundos finais.",
    ]);

    await click(chip(/^Agendados/));
    expect(router.state.location.search).toEqual({ view: "scheduled" });
    const scheduled = within(main()).getByRole("region", { name: "Agendados" });
    const row = within(scheduled).getByRole("link", { name: /Dicas de hidratação/ });
    expect(row.querySelector(".ph-reply__line")?.textContent).toMatch(/^Acme · Reel · sai /);

    // The full overview of before: its tiles and its pipeline, with the chips still over it.
    await click(chip(/^Visão completa/));
    expect(router.state.location.search).toEqual({ view: "board" });
    expect(within(main()).getByRole("region", { name: "Agora" })).toBeTruthy();
    expect(main().querySelectorAll(".portal-pipeline .issue-card").length).toBe(15);
    expect(cards()).toEqual([]);

    await click(chip(/^Clientes/));
    expect(router.state.location.search).toEqual({});
    expect(cards().length).toBe(5);
  });

  test("an old link with the full overview's filters still opens it", async () => {
    await go("portal?stage=you");
    expect(within(main()).getByRole("region", { name: "Agora" })).toBeTruthy();
    expect(chip(/^Visão completa/).getAttribute("aria-pressed")).toBe("true");
  });

  test("the search keeps the clients whose name has it, without case or accents", async () => {
    await go();
    const field = within(main()).getByRole("searchbox", { name: "Procurar" });
    await act(async () => fireEvent.change(field, { target: { value: "CAFÉ" } }));
    await settle(4);
    expect(cards().map((c) => c.querySelector(".ph-client__name")?.textContent)).toEqual(["Orla Cafe"]);
    await act(async () => fireEvent.change(field, { target: { value: "nada assim" } }));
    await settle(4);
    expect(within(main()).getByText("Nada encontrado para “nada assim”")).toBeTruthy();
  });

  test("on a server with its own portal, when the client last opened its link", async () => {
    const at = new Date();
    at.setHours(8, 40, 0, 0);
    await go(
      "portal",
      (portal) => {
        withReply(portal);
        portal.accounts = {
          acme: {
            id: "acc-acme",
            client: "acme",
            name: "Acme",
            contacts: [],
            color: null,
            link: null,
            revoked: false,
            linkStale: false,
            visitedAt: at.toISOString(),
            locale: null,
            createdAt: at.toISOString(),
          },
        };
      },
      true,
    );
    expect(card("Acme")?.querySelector(".ph-client__line")?.textContent).toBe(
      "2 aprovados · 1 esperando · 1 em ajuste · visitou 08:40 · 2 em produção",
    );
    expect(card("Zeta")?.querySelector(".ph-client__line")?.textContent).toBe("3 em produção");
  });
});
