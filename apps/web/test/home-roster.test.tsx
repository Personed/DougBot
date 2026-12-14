import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, fakePortalOf, ORG_ID, seedDm, seedState } from "./fake-api";
import { type FakePortal, portalItem } from "./fakes/portal";
import { renderApp, settle } from "./render";

/**
 * Conversas on a phone (docs/adr/doug-0055-redesign-vidro.md): the team is one row with its faces, before the groups
 * where there is no client yet (a new workspace sees the team it just made), after the clients' rooms otherwise. A
 * clients' read that fails shows the groups as Grupos and no Alterações widget, never a bar or "0 de clientes".
 */

let media: ReturnType<typeof spyOn> | null = null;

/** Every room had a message, so Conversas lists them (it lists the rooms something was said in). */
const talked = (state: ReturnType<typeof seedState>) => {
  for (const c of state.channels)
    c.lastMessage = {
      id: `last-${c.id}`,
      authorType: "person",
      authorId: null,
      authorName: "Ana",
      preview: "Oi",
      createdAt: new Date().toISOString(),
    };
  return state;
};
afterEach(() => {
  cleanup();
  media?.mockRestore();
  media = null;
});

async function phone(seed: (state: ReturnType<typeof seedState>, portal: FakePortal) => void = () => {}) {
  const real = window.matchMedia.bind(window);
  const narrow = { matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList;
  media = spyOn(window, "matchMedia").mockImplementation((q: string) =>
    q === "(max-width: 760px)" ? narrow : real(q),
  );
  const state = talked(seedState({ authConfig: { approvalPortal: true } }));
  const api = createFakeApi(state);
  seed(state, fakePortalOf.get(api) as FakePortal);
  await renderApp(`/org/${ORG_ID}/conversations`, { api });
  await settle(12);
  return { state, api };
}

const sections = () => [...document.querySelectorAll(".vd-roster > section")].map((s) => s.getAttribute("aria-label"));

describe("Conversas on a phone: the team", () => {
  test("no client yet: Seu time before the groups, its faces, how many, and a press opens Equipe", async () => {
    await phone();
    const list = sections();
    expect(list).toContain("Seu time");
    expect(list.indexOf("Seu time")).toBeLessThan(list.indexOf("Grupos"));
    const row = document.querySelector(".vd-roster__row--team") as HTMLAnchorElement;
    expect(row.getAttribute("href")).toBe(`/org/${ORG_ID}/team`);
    expect(row.querySelectorAll(".vd-roster__faces .ac-avatar").length).toBeGreaterThan(0);
    expect(row.textContent).toMatch(/\d+ agentes?/);
  });

  test("with a client's room: Clientes first, Seu time after the groups", async () => {
    await phone((_s, portal) => {
      portal.items = [portalItem({ id: "p1", client: "eng", title: "Post" })];
    });
    const list = sections();
    expect(list).toContain("Clientes");
    expect(list.indexOf("Clientes")).toBeLessThan(list.indexOf("Seu time"));
    expect(list.at(-1)).toBe("Seu time");
  });

  test("a clients' read that fails: Grupos at once, no waiting bar, no Alterações widget", async () => {
    const { api } = await phone();
    void api;
    cleanup();
    media?.mockRestore();
    const real = window.matchMedia.bind(window);
    const narrow = { matches: true, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList;
    media = spyOn(window, "matchMedia").mockImplementation((q: string) =>
      q === "(max-width: 760px)" ? narrow : real(q),
    );
    const state = talked(seedState({ authConfig: { approvalPortal: true } }));
    const failing = createFakeApi(state);
    const portal = failing.portal as NonNullable<typeof failing.portal>;
    portal.overview = async () => {
      throw new Error("the portal didn't answer");
    };
    await renderApp(`/org/${ORG_ID}/conversations`, { api: failing });
    await settle(12);
    expect(document.querySelector(".vd-roster .sidebar__label--wait")).toBeNull();
    expect(sections()).toContain("Grupos");
    expect(document.querySelector('.vd-widget[data-widget="changes"]')).toBeNull();
  });
});

test("all groups are reachable and the unread filter shows the same chats as its count", async () => {
  await phone((state) => {
    const group = state.channels.find((c) => c.isMember && !c.muted);
    if (!group) throw new Error("Expected a joined group");
    state.channels.forEach((c) => {
      c.unreadCount = c === group ? 3 : 0;
    });
    for (let i = 0; i < 8; i++)
      state.channels.push({
        ...group,
        id: `extra-${i}`,
        name: `extra-${i}`,
        displayName: `Extra ${i}`,
        unreadCount: 0,
      });
    seedDm(state, { type: "agent", id: ADA_ID }, { unread: 2 });
  });
  const inbox = document.querySelector(".conversation-inbox") as HTMLElement;
  expect(within(inbox).getByRole("radio", { name: "Todas" }).getAttribute("aria-checked")).toBe("true");
  expect(within(inbox).getByRole("link", { name: /Extra 7/ })).toBeTruthy();
  expect(sections()).toContain("Mensagens diretas");
  expect(sections().indexOf("Grupos")).toBeLessThan(sections().indexOf("Mensagens diretas"));
  expect(
    within(within(inbox).getByRole("region", { name: "Mensagens diretas" })).getByRole("link", { name: /Ada/ }),
  ).toBeTruthy();
  await act(async () => fireEvent.click(within(inbox).getByRole("radio", { name: /Não lidas/ })));
  await settle(4);
  expect(inbox.querySelectorAll(".vd-roster__row")).toHaveLength(2);
  expect(
    within(within(inbox).getByRole("region", { name: "Mensagens diretas" })).getByRole("link", { name: /Ada/ }),
  ).toBeTruthy();
});
