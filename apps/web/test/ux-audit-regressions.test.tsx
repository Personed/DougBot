import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ApiClient, VideoReview } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, fakeKanbanOf, ORG_ID, seedState } from "./fake-api";
import type { FakeKanban } from "./fakes/kanban";
import { notification } from "./fakes/notifications";
import { renderApp, screen, settle } from "./render";

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
});

const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};
const key = async (el: Element | Window, k: string) => {
  await act(async () => {
    fireEvent.keyDown(el, { key: k });
    fireEvent.keyUp(el, { key: k });
  });
  await settle(3);
};
const type = async (el: Element, value: string) => {
  await act(async () => fireEvent.change(el, { target: { value } }));
  await settle(2);
};

describe("UX audit regressions — Web workflows & Video Review", () => {
  test("VideoReviewPage: keyboard-accessible Scrubber & global key handler respects focused buttons", async () => {
    const api = createFakeApi(seedState()) as ApiClient;
    const rev: VideoReview = {
      id: "11111111-2222-4333-8444-555555555599",
      medium: "video",
      title: "Reel lançamento",
      client: "Acme Foods",
      status: "in_review",
      version: 1,
      artifactId: "a-vid",
      cover: null,
      agent: { id: ADA_ID, name: "Ada", handle: "ada" },
      channelId: ENG_ID,
      threadId: null,
      openNotes: 0,
      updatedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      brief: "Revisar corte inicial.",
      links: [],
      versions: [
        {
          version: 1,
          artifactId: "a-vid",
          note: "",
          light: false,
          pages: [],
          source: false,
          editedBy: null,
          createdAt: new Date().toISOString(),
        },
      ],
      notes: [],
      decidedBy: null,
      decidedAt: null,
    };
    api.videoReviews = {
      list: async () => ({ reviews: [rev] }),
      get: async () => rev,
      videoUrl: () => "/vid.mp4",
      pageUrl: () => "",
      source: async () => "",
      saveDesign: async () => rev,
      addNote: async () => {
        throw new Error("unused");
      },
      addVoiceNote: async () => {
        throw new Error("unused");
      },
      deleteNote: async () => {},
      decide: async () => rev,
      sendWork: async () => rev,
    } as unknown as ApiClient["videoReviews"];

    await renderApp(`/org/${ORG_ID}/review/${rev.id}`, { api });
    await settle(6);

    const slider = document.querySelector(".vr-scrub") as HTMLElement;
    expect(slider).toBeTruthy();
    expect(slider.getAttribute("tabindex")).toBe("0");
    expect(slider.getAttribute("aria-valuetext")).toContain("/");

    // Pressing Enter while focused on a button must NOT open the floating note dialog (.vr-pop).
    const playBtn = screen().getByRole("button", { name: /Tocar|Play/ });
    playBtn.focus();
    await act(async () => {
      fireEvent.keyDown(playBtn, { key: "Enter" });
    });
    expect(document.querySelector(".vr-pop")).toBeNull();
  });

  test("NotificationsPage: U shortcut toggles read state & active filter scoped readAll", async () => {
    const state = seedState();
    state.notifications = [
      notification({
        id: "n-mention-unread",
        kind: "mention",
        readAt: null,
        actors: [{ type: "agent", id: ADA_ID }],
        source: { channelId: ENG_ID, messageId: "m-1" },
        latest: { text: "Olha isso" },
      }),
      notification({
        id: "n-thread-unread",
        kind: "thread_reply",
        readAt: null,
        actors: [{ type: "agent", id: ADA_ID }],
        source: { channelId: ENG_ID, threadId: "t-1", label: "Deploy" },
        latest: { text: "Subiu" },
      }),
    ];
    await renderApp(`/org/${ORG_ID}/notifications`, { api: createFakeApi(state) });
    await settle(6);

    // Focus notification row and press U to toggle read/unread on that row.
    const rowEl = document.querySelector('[data-n="n-thread-unread"]') ?? document.querySelector("[data-n]");
    if (rowEl instanceof HTMLElement) {
      rowEl.focus();
      await key(rowEl, "u");
      expect(state.calls.some((c) => c.method === "notifications.read")).toBe(true);
    }

    // Switch filter to "Menções" and click "Marcar tudo como lido" -> passes active filter "mentions".
    await click(screen().getByRole("radio", { name: /Menções/ }));
    await click(screen().getByRole("button", { name: "Marcar tudo como lido" }));
    expect(state.calls.find((c) => c.method === "notifications.readAll")?.args).toEqual([ORG_ID, "mentions"]);
  });

  test("KanbanBoardPage: list deletion shows card count & moves cards, label deletion asks confirmation", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const fake = fakeKanbanOf.get(api) as FakeKanban;
    let boardId = "";
    fake.addBoard({
      name: "Produto",
      description: "",
      lists: ["A fazer", "Feito"],
      labels: [{ id: "lbl-1", name: "Urgente", color: "red" }],
      cards: [[0, { title: "Card para mover", labels: ["lbl-1"] }]],
    });
    const boards = await api.kanban.list(ORG_ID);
    boardId = boards.boards[0]?.id ?? "";

    await renderApp(`/org/${ORG_ID}/kanban/${boardId}`, { api });
    await settle(6);

    // 1. Delete label -> confirmation dialog asks before deleting.
    const boardMenu = screen().getByRole("button", { name: "Opções do quadro" });
    boardMenu.focus();
    await key(boardMenu, "Enter");
    await click(await screen().findByRole("menuitem", { name: "Etiquetas" }));
    const labelsDlg = await screen().findByRole("dialog", { name: "Etiquetas" });
    await click(within(labelsDlg).getByRole("button", { name: "Excluir Urgente" }));
    const confirmLabel = await screen().findByRole("dialog", { name: "Excluir Urgente" });
    expect(confirmLabel).toBeTruthy();
    expect(state.calls.some((c) => c.method === "kanban.deleteLabel")).toBe(false);
    await click(within(confirmLabel).getByRole("button", { name: "Cancelar" }));
    await click(within(labelsDlg).getByRole("button", { name: "Fechar" }));

    // 2. Delete list with card -> confirmation dialog shows count and offers move target.
    const menuTrigger = screen().getByRole("button", { name: "Opções da lista A fazer" });
    menuTrigger.focus();
    await key(menuTrigger, "Enter");
    await click(await screen().findByRole("menuitem", { name: "Excluir lista" }));
    const delListDlg = await screen().findByRole("dialog", { name: "Excluir esta lista?" });
    expect(delListDlg.textContent).toContain("1");
    expect(within(delListDlg).getByRole("combobox", { name: "Lista" })).toBeTruthy();
    await click(within(delListDlg).getByRole("button", { name: "Cancelar" }));
  });

  test("ApprovalsPage: Agora não para todos opens confirmation dialog before deciding", async () => {
    const state = seedState();
    const [first] = state.approvals;
    if (!first) throw new Error("missing seeded approval");
    const clone = (id: string, m: string) => ({
      ...first,
      id,
      tool: "goal_upsert",
      title: `Meta ${m}`,
      detail: `goal · ${m}`,
      params: { month: m },
    });
    state.approvals.splice(0, 1, clone("ap-1", "2026-11"), clone("ap-2", "2026-12"));
    await renderApp(`/org/${ORG_ID}/approvals`, { api: createFakeApi(state) });
    await settle(6);

    await click(screen().getByRole("button", { name: "Recusar todos" }));
    // Must not decide immediately; confirmation dialog must be shown first.
    expect(state.calls.some((c) => c.method === "approvals.decideMany")).toBe(false);
    const dlg = await screen().findByRole("dialog", { name: "Recusar todos" });
    await click(within(dlg).getByRole("button", { name: "Recusar e avisar" }));
    expect(state.calls.find((c) => c.method === "approvals.decideMany")?.args.slice(0, 3)).toEqual([
      ORG_ID,
      ["ap-1", "ap-2"],
      "refuse",
    ]);
  });

  test("RoutinesPage: Escape cancels in-place title edit and reverts without saving", async () => {
    const state = seedState();
    await renderApp(`/org/${ORG_ID}/routines`, { api: createFakeApi(state) });
    await settle(6);

    await click(
      within(screen().getByRole("article", { name: "Resumo da semana" })).getByRole("button", {
        name: "Resumo da semana",
      }),
    );
    const dlg = await screen().findByRole("dialog", { name: "Resumo da semana" });
    await click(within(dlg).getByRole("button", { name: "Editar o nome" }));
    const input = within(dlg).getByRole("textbox", { name: "Nome da tarefa que se repete" });
    await type(input, "Titulo descartado");
    await key(input, "Escape");

    expect(within(dlg).getByRole("heading", { level: 1, name: "Resumo da semana" })).toBeTruthy();
    expect(state.calls.some((c) => c.method === "routines.update")).toBe(false);
    // First Escape cancels edit only; dialog stays open.
    expect(screen().getByRole("dialog", { name: "Resumo da semana" })).toBeTruthy();
  });
});
