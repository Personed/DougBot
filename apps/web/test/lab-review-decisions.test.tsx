import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ApiClient, AppNotification, VideoReviewSummary } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedState, withChatPrefs } from "./fake-api";
import { notification } from "./fakes/notifications";
import { renderApp, screen, settle } from "./render";

/*
 * Revisão in the lab's shape holds everything that waits on the person (docs/adr/doug-0045-simple-mode.md, addendum
 * 2026-11-27): Materiais, the pieces to review, and Decisões, the same list as the Decisões page. It opens on the part
 * with something waiting (Decisões first), and the rail's Revisão counts both.
 */

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function piece(over: Partial<VideoReviewSummary>): VideoReviewSummary {
  return {
    id: crypto.randomUUID(),
    medium: "video",
    title: "Vista Mar",
    client: "Vento Sul",
    status: "in_review",
    version: 1,
    artifactId: null,
    cover: null,
    agent: { id: ADA_ID, name: "Ada", handle: "ada" },
    channelId: ENG_ID,
    threadId: null,
    openNotes: 0,
    updatedAt: ago(1),
    createdAt: ago(60),
    ...over,
  } as VideoReviewSummary;
}

/** An approval and a secret to give: two kinds of decision waiting on me. */
const waiting = (): AppNotification[] => [
  notification({
    id: "n-ap",
    kind: "approval",
    waiting: true,
    actors: [{ type: "agent", id: ADA_ID }],
    source: { approvalId: "ap-merge", channelId: ENG_ID },
    latest: { title: "Merge PR #42 into main" },
    createdAt: ago(30),
  }),
  notification({
    id: "n-secret",
    kind: "secret_request",
    waiting: true,
    actors: [{ type: "agent", id: ATLAS_ID }],
    source: { channelId: ENG_ID, messageId: "m-1" },
    latest: { title: "Senha do painel", text: "Para entrar no painel de vendas." },
    createdAt: ago(20),
  }),
];

const go = async ({
  notifications = waiting(),
  reviews = [piece({ title: "Vista Mar" }), piece({ title: "Carrossel Aurora", medium: "design" })],
  approvals = true,
  path = "review",
}: {
  notifications?: AppNotification[];
  reviews?: VideoReviewSummary[];
  approvals?: boolean;
  path?: string;
} = {}) => {
  const state = withChatPrefs(seedState({ notifications }), {});
  // No decision at all: the approvals decided and no idea of the team's to accept.
  if (!approvals) {
    for (const a of state.approvals) a.status = "approved";
    state.proposals = [];
  }
  const api = createFakeApi(state) as ApiClient;
  api.videoReviews = { ...api.videoReviews, list: async () => ({ reviews }) } as ApiClient["videoReviews"];
  const app = await renderApp(`/org/${ORG_ID}/${path}`, { api });
  await settle(12);
  return { state, router: app.router, services: app.services, main: screen().getByRole("main") };
};
const tab = (name: RegExp) => screen().getByRole("tab", { name });
const railReview = () =>
  screen()
    .getByRole("navigation", { name: "Páginas" })
    .querySelector<HTMLAnchorElement>('a.lab-rail__button[data-page="review"]');
const decisionRows = () => [...document.querySelectorAll<HTMLElement>(".dc-section--first [data-n]")];

describe("Revisão with decisions", () => {
  test("the inbox opens the requested approval in Review, without deciding, and Back keeps the filter", async () => {
    const { state, router } = await go({ path: "notifications?filter=waiting" });
    const notice = document.querySelector('[data-n="n-ap"]') as HTMLElement;
    expect(within(notice).queryByRole("button", { name: "Recusar" })).toBeNull();
    expect(within(notice).queryByRole("button", { name: "Mudar quando perguntar" })).toBeNull();
    expect(within(notice).getByRole("button", { name: "Lembrar depois" })).toBeTruthy();
    expect(notice.querySelector(".rq__heading")).toBeTruthy();
    await act(async () => fireEvent.click(within(notice).getByRole("button", { name: "Abrir em Revisão" })));
    await settle(10);
    expect(router.state.location.search).toMatchObject({ part: "decisions", request: "n-ap" });
    const opened = document.querySelector(".dc-item.is-open") as HTMLElement;
    expect(opened.dataset.n).toBe("n-ap");
    expect(within(opened).getAllByRole("button", { name: "Aprovar merge" })).toHaveLength(1);
    expect(within(opened).getByRole("button", { name: "Recusar" })).toBeTruthy();
    expect(state.calls.some((c) => c.method === "approvals.approve" || c.method === "approvals.refuse")).toBe(false);
    await act(async () => router.history.back());
    await settle(8);
    expect(router.state.location.search).toMatchObject({ filter: "waiting" });
    expect(document.querySelector('[data-n="n-ap"] .nt-tail')).toBeTruthy();
  });
  test("both parts: it opens on Decisões, its rows are the Decisões page's; Materiais keeps the pieces", async () => {
    const { main } = await go();
    expect(within(main).getByRole("heading", { level: 1, name: "Decisões" })).toBeTruthy();
    expect(tab(/^Decisões/).getAttribute("aria-selected")).toBe("true");
    expect(decisionRows().map((r) => r.dataset.n)).toEqual(expect.arrayContaining(["n-ap", "n-secret"]));
    // Its chips and search, under the page's own title: no second heading.
    expect(within(main).getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(within(main).getByRole("group", { name: "Mostrar" })).toBeTruthy();

    await act(async () => fireEvent.mouseDown(tab(/^Materiais/)));
    await settle(4);
    expect(tab(/^Materiais/).getAttribute("aria-selected")).toBe("true");
    expect(within(main).getByText("Vista Mar")).toBeTruthy();
    expect(within(main).getByText("Carrossel Aurora")).toBeTruthy();
    expect(decisionRows()).toHaveLength(0);
  });

  test("the rail keeps separate counts for review and decisions", async () => {
    await go();
    const link = railReview();
    expect(link).toBeTruthy();
    expect(link?.querySelector(".workspace-number")?.textContent).toBe("2");
    const label = link?.getAttribute("aria-label") ?? "";
    expect(label).toContain("Materiais em revisão: 2");
    // The decisions' number is the one Decisões' Tudo says (one count everywhere).
    const tudo = within(screen().getByRole("group", { name: "Mostrar" })).getByRole("button", { name: /^Tudo · \d+$/ });
    const decisions = Number(tudo.textContent?.replace(/\D/g, ""));
    expect(decisions).toBeGreaterThan(0);
    const shortcut = document.querySelector('a[data-page="decisions"]');
    expect(shortcut?.getAttribute("aria-label")).toBe(`Decisões · ${decisions}`);
    expect(shortcut?.getAttribute("href")).toContain("part=decisions");
    expect(link?.getAttribute("href")).toContain("part=materials");
    await act(async () => fireEvent.click(link as HTMLAnchorElement));
    await settle(8);
    expect(tab(/^Materiais/).getAttribute("aria-selected")).toBe("true");
    await act(async () => fireEvent.click(shortcut as HTMLAnchorElement));
    await settle(8);
    expect(tab(/^Decisões/).getAttribute("aria-selected")).toBe("true");
    expect(tab(/^Decisões/).textContent).toContain(String(decisions));
    expect(tab(/^Materiais/).textContent).toContain("2");
  });

  test("Aprovar on a decision decides it as the card's own, and the row leaves the list", async () => {
    const { state, services } = await go();
    const row = document.querySelector<HTMLElement>('[data-n="n-ap"]') as HTMLElement;
    await act(async () => fireEvent.click(row.querySelector(".dc-row__act button") as HTMLButtonElement));
    await settle(6);
    expect(state.calls.some((c) => c.method === "approvals.approve" && c.args[1] === "ap-merge")).toBe(true);
    // The server resolves its notice and tells the app (`notification.upserted`), which reads the list again.
    for (const n of state.notifications ?? []) if (n.id === "n-ap") n.waiting = false;
    await act(async () => void (await services.queryClient.invalidateQueries()));
    await settle(12);
    expect(decisionRows().map((r) => r.dataset.n)).not.toContain("n-ap");
    // Revisão stays on Decisões while the rest is decided: the page never moves under the hand.
    expect(tab(/^Decisões/).getAttribute("aria-selected")).toBe("true");
  });

  test("only pieces waiting: it opens on Materiais", async () => {
    await go({ notifications: [], approvals: false });
    expect(tab(/^Materiais/).getAttribute("aria-selected")).toBe("true");
    expect(screen().getByText("Vista Mar")).toBeTruthy();
  });

  test("nothing waits: each part says so, and the rail shows no dot", async () => {
    const { main } = await go({ notifications: [], approvals: false, reviews: [] });
    expect(tab(/^Materiais/).getAttribute("aria-selected")).toBe("true");
    expect(within(main).getByText("Nada para revisar")).toBeTruthy();
    expect(railReview()?.querySelector(".lab-rail__dot")).toBeNull();
    expect(railReview()?.getAttribute("aria-label")).toBe("Revisão");
    await act(async () => fireEvent.mouseDown(tab(/^Decisões/)));
    await settle(8);
    expect(decisionRows()).toHaveLength(0);
    expect(within(main).getByText("Ninguém está esperando você.")).toBeTruthy();
  });

  test("an old Decisões link (/waiting) opens Revisão › Decisões", async () => {
    const { router } = await go({ path: "waiting", reviews: [] });
    expect(router.state.location.pathname).toBe(`/org/${ORG_ID}/review`);
    expect(router.state.location.search).toMatchObject({ part: "decisions" });
    expect(tab(/^Decisões/).getAttribute("aria-selected")).toBe("true");
  });
});
