import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { ApiError } from "@talos/client";
import { canDeleteIssue } from "@talos/client/lib/issues";
import { box, place } from "@talos/ui/testing";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

const click = (el: Element) => act(async () => fireEvent.click(el));
const cardOf = (number: number) => document.querySelector<HTMLElement>(`[data-card="${number}"]`) as HTMLElement;
const board = async (state = seedState()) => {
  const api = createFakeApi(state);
  await renderApp(`/org/${ORG_ID}/issues`, { api });
  await settle(8);
  return { api, state };
};
const menu = async (number: number) => {
  await act(async () => fireEvent.contextMenu(cardOf(number), { clientX: 10, clientY: 10 }));
  await settle(2);
  return screen().queryByRole("menu");
};

describe("Excluir tarefa", () => {
  test("the card's menu asks first, says what goes with it, and the card leaves the board", async () => {
    const { state } = await board();
    const items = await menu(128);
    await click(within(items as HTMLElement).getByRole("menuitem", { name: "Excluir tarefa" }));
    await settle(3);
    const dialog = screen().getByRole("dialog", { name: "Excluir a tarefa #128?" });
    expect(dialog.textContent).toContain("com a conversa e os arquivos da conversa");
    expect(dialog.textContent).toContain("Não dá para desfazer.");
    await click(within(dialog).getByRole("button", { name: "Excluir" }));
    await settle(6);
    expect(state.calls.some((c) => c.method === "issues.delete")).toBe(true);
    expect(cardOf(128)).toBeNull();
    expect(document.querySelector(".ac-toast")?.textContent).toContain("Tarefa #128 excluída.");
  });

  test("the task's own dialog and page have it too", async () => {
    await board();
    await click(cardOf(128));
    await settle(4);
    const dialog = screen().getAllByRole("dialog").at(-1) as HTMLElement;
    // In the dialog, behind ⋯ beside the ×, after a divider.
    const more = within(dialog).getByRole("button", { name: "Mais opções" });
    more.focus();
    await act(async () => fireEvent.keyDown(more, { key: "Enter" }));
    await settle(2);
    await click(within(screen().getByRole("menu")).getByRole("menuitem", { name: "Excluir tarefa" }));
    await settle(3);
    expect(screen().getByRole("dialog", { name: "Excluir a tarefa #128?" })).toBeTruthy();
    cleanup();
    await renderApp(`/org/${ORG_ID}/issues/128`, { api: createFakeApi(seedState()) });
    await settle(8);
    expect(screen().getByRole("button", { name: "Excluir tarefa" })).toBeTruthy();
  });

  test("Cancelar keeps it", async () => {
    const { state } = await board();
    const items = await menu(128);
    await click(within(items as HTMLElement).getByRole("menuitem", { name: "Excluir tarefa" }));
    await settle(3);
    const dialog = screen().getByRole("dialog", { name: "Excluir a tarefa #128?" });
    await click(within(dialog).getByRole("button", { name: "Cancelar" }));
    await settle(3);
    expect(state.calls.some((c) => c.method === "issues.delete")).toBe(false);
    expect(cardOf(128)).toBeTruthy();
  });

  test("a member who didn't create it isn't offered it, and who may is the same rule everywhere", () => {
    const task = { createdBy: { type: "person" as const, id: "u-joao" } };
    const agents = { createdBy: { type: "agent" as const, id: "a-ada" } };
    const member = { permissions: ["read", "assign_work"] };
    const admin = { permissions: ["read", "administrator"] };
    expect(canDeleteIssue(member, task, "u-ana")).toBe(false);
    expect(canDeleteIssue(member, task, "u-joao")).toBe(true);
    expect(canDeleteIssue(admin, task, "u-ana")).toBe(true);
    expect(canDeleteIssue(member, agents, "u-ana")).toBe(true);
    expect(canDeleteIssue({ permissions: ["read"] }, agents, "u-ana")).toBe(false);
  });

  test("a card dragged onto the trash beside the search asks first, and the card waits in its place", async () => {
    const { state } = await board();
    const trash = document.querySelector<HTMLElement>(".issues-trash") as HTMLElement;
    // Beside the search, in its slot, for a page that may delete; a place to drop on, not a button.
    expect(trash.parentElement?.classList.contains("ac-toolbar__search")).toBe(true);
    expect(trash.getAttribute("data-drop-away")).toBe("trash");
    // happy-dom lays nothing out: the trash at the top, the card's column under it.
    place(trash, box(80, 100, 32, 32));
    const card = cardOf(128);
    const col = card.closest<HTMLElement>("[data-col]") as HTMLElement;
    place(col, box(40, 200, 250, 600));
    place(card.closest<HTMLElement>("[data-slot]") as HTMLElement, box(48, 240, 234, 80));
    const at = (x: number, y: number) => ({ clientX: x, clientY: y, button: 0, pointerId: 1, pointerType: "mouse" });
    await act(async () => {
      fireEvent.pointerDown(card, at(60, 250));
      fireEvent.pointerMove(document, at(70, 262));
      fireEvent.pointerMove(document, at(96, 116));
    });
    await settle(2);
    // While it moves the trash says what letting go there does, and lights under the card.
    expect(trash.hasAttribute("data-moving")).toBe(true);
    expect(trash.textContent).toBe("Excluir");
    expect(trash.hasAttribute("data-drop-over")).toBe(true);
    await act(async () => fireEvent.pointerUp(document, at(96, 116)));
    await settle(6);
    expect(trash.hasAttribute("data-moving")).toBe(false);
    const dialog = screen().getByRole("dialog", { name: "Excluir a tarefa #128?" });
    expect(cardOf(128)).toBeTruthy();
    await click(within(dialog).getByRole("button", { name: "Excluir" }));
    await settle(6);
    expect(state.calls.some((c) => c.method === "issues.delete")).toBe(true);
    expect(cardOf(128)).toBeNull();
  });

  test("the card leaves on Excluir, before the server answers; a refusal brings it back", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const remove = api.issues.delete;
    let answer = () => {};
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    api.issues.delete = async (orgId, id) => {
      await held;
      return remove(orgId, id);
    };
    await renderApp(`/org/${ORG_ID}/issues`, { api });
    await settle(8);
    const items = await menu(128);
    await click(within(items as HTMLElement).getByRole("menuitem", { name: "Excluir tarefa" }));
    await settle(3);
    const dialog = screen().getByRole("dialog", { name: "Excluir a tarefa #128?" });
    await click(within(dialog).getByRole("button", { name: "Excluir" }));
    await settle(2);
    // The card went with the press: the board isn't waiting for the answer to say so.
    expect(cardOf(128)).toBeNull();
    answer();
    await settle(6);
    expect(state.calls.some((c) => c.method === "issues.delete")).toBe(true);
    expect(cardOf(128)).toBeNull();
  });

  test("a change is written, not read back: the board takes the answer and the event's own task", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    let reads = 0;
    const list = api.issues.list;
    api.issues.list = async (orgId, filters) => {
      reads++;
      return list(orgId, filters);
    };
    const r = await renderApp(`/org/${ORG_ID}/issues`, { api });
    await settle(8);
    const socket = r.sockets.last();
    await act(async () => socket.open());
    await settle(4);
    const before = reads;
    const items = await menu(128);
    await click(within(items as HTMLElement).getByRole("menuitem", { name: "Excluir tarefa" }));
    await settle(3);
    const dialog = screen().getByRole("dialog", { name: "Excluir a tarefa #128?" });
    await click(within(dialog).getByRole("button", { name: "Excluir" }));
    await settle(6);
    // The card went with the press and the board read nothing of every task: the answer said what left.
    expect(cardOf(128)).toBeNull();
    expect(reads).toBe(before);
    // Someone else's change arrives carrying the task itself: the card takes it, and no list is read.
    const task = await api.issues.get(ORG_ID, 131);
    await act(async () =>
      socket.push({
        type: "event",
        scope: "org",
        event: { type: "issue.updated", issue: { ...task, title: "Tabela de concorrentes refeita" } },
      }),
    );
    await settle(6);
    expect(cardOf(131).querySelector(".issue-card__title")?.textContent).toBe("Tabela de concorrentes refeita");
    expect(reads).toBe(before);
  });

  test("a refused delete puts the card back where it was", async () => {
    const { api } = await board();
    api.issues.delete = async () => {
      throw new ApiError(403, "issue.delete_forbidden", "Só quem criou esta tarefa pode excluí-la.");
    };
    const items = await menu(128);
    await click(within(items as HTMLElement).getByRole("menuitem", { name: "Excluir tarefa" }));
    await settle(3);
    const dialog = screen().getByRole("dialog", { name: "Excluir a tarefa #128?" });
    await click(within(dialog).getByRole("button", { name: "Excluir" }));
    await settle(5);
    expect(cardOf(128)).toBeTruthy();
    expect(document.querySelector(".ac-toast")?.textContent).toContain(
      "Só quem criou esta tarefa ou um administrador pode excluir.",
    );
  });

  test("the trash follows who may delete: the creator of a task gets it, a reader who created none does not", async () => {
    const state = seedState();
    const org = state.me?.organizations[0];
    if (org) org.permissions = ["read"];
    // Only reading, but these tasks are mine (the fake makes them as its first members): I may delete them.
    const fresh = await board(state);
    expect(document.querySelector(".issues-trash")).toBeTruthy();
    cleanup();
    if (fresh.state.me) fresh.state.me.user.id = "u-reader";
    await board(fresh.state);
    expect(cardOf(128)).toBeTruthy();
    expect(document.querySelector(".issues-trash")).toBeNull();
  });
});
