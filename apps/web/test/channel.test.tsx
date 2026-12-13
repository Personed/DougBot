import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, ATLAS_ID, createFakeApi, ENG_ID, ORG_ID, seedDm, seedState } from "./fake-api";
import { fromHeader } from "./header-menu";
import { openMoreMenu, renderApp, screen, settle } from "./render";

let restoreObserver: (() => void) | undefined;
afterEach(() => {
  cleanup();
  restoreObserver?.();
  restoreObserver = undefined;
});

const open = async (state = seedState()) => {
  const r = await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(4);
  const socket = r.sockets.last();
  await act(async () => socket.open());
  return { ...r, socket, state };
};

/**
 * Every request card reads as out of view once it is observed (happy-dom's IntersectionObserver never answers), so
 * the activity bar speaks for it. Returns the undo.
 */
function asksOutOfView(visible = false) {
  const native = globalThis.IntersectionObserver;
  globalThis.IntersectionObserver = class {
    answer: IntersectionObserverCallback;
    constructor(answer: IntersectionObserverCallback) {
      this.answer = answer;
    }
    observe(target: Element) {
      if (target.matches("[data-ask-id]"))
        this.answer([{ isIntersecting: visible, target } as IntersectionObserverEntry], this as never);
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  } as unknown as typeof IntersectionObserver;
  return () => {
    globalThis.IntersectionObserver = native;
  };
}

/** Waits, in real time, until `at` has passed: a request's own timer, with no event from the server. */
const until = (at: number) => act(() => new Promise((r) => setTimeout(r, Math.max(0, at - Date.now()) + 50)));

describe("Grupo", () => {
  test("header, messages with agent replies inline, neutral mentions and code", async () => {
    await open();
    const heading = screen().getByRole("heading", { name: "eng" });
    // The mock's header (docs/adr/doug-0055-redesign-vidro.md): who is in it under the name, the topic in its tip.
    expect(heading.getAttribute("title")).toContain("Código, erros e deploys");
    expect(document.querySelector(".channel__who")?.textContent).toContain("Ada");
    expect(screen().queryByText(/respondem aqui/)).toBeNull();
    const log = screen().getByRole("region", { name: "Mensagens" });
    const articles = within(log).getAllByRole("article");
    const ask = articles.find((a) => a.textContent?.includes("o login está devolvendo 401"));
    expect(ask?.textContent).toContain("João");
    expect(ask?.querySelector(".ac-mention")?.textContent).toBe("@Ada");
    // Ada was asked in the channel, so her reply is in the channel.
    const reply = articles.find((a) => a.textContent?.includes("Achei a causa"));
    expect(reply?.querySelector(".ac-avatar--agent")).not.toBeNull();
    expect(reply?.querySelector("code")?.textContent).toBe("expires_at");
    // No standing footer under the composer: the hint only shows while an agent works (or the channel is locked).
    expect(document.querySelector(".ac-composer__hint")).toBeNull();
  });

  test("subscribes to the channel over the WebSocket", async () => {
    const { socket } = await open();
    expect(socket.url).toBe(`ws://localhost:3000/api/ws?orgId=${ORG_ID}`);
    expect(socket.sent).toContainEqual({ type: "subscribe", channelId: ENG_ID });
  });

  test("the composer posts with Enter and the message appears once (HTTP + event)", async () => {
    const { socket, state } = await open();
    const box = screen().getByRole("textbox", { name: "Mensagem para #eng" });
    expect(box.getAttribute("placeholder")).toBe("Fale com eng");
    await act(async () => fireEvent.change(box, { target: { value: "@atlas acompanha o deploy?" } }));
    await act(async () => fireEvent.keyDown(box, { key: "Enter" }));
    await settle(4);
    expect(state.calls.find((c) => c.method === "chat.post")?.args[2]).toMatchObject({
      body: "@atlas acompanha o deploy?",
    });
    const posted = state.messages[state.messages.length - 1];
    await act(async () =>
      socket.push({
        type: "event",
        channelId: ENG_ID,
        event: { type: "message.created", channelId: ENG_ID, messageId: posted?.id, message: posted },
      }),
    );
    await settle();
    expect(screen().getAllByText("acompanha o deploy?", { exact: false })).toHaveLength(1);
    expect((box as HTMLTextAreaElement).value).toBe("");
  });

  test("an agent at work: its quiet line and the running ring say it, none of its words; then its final message, whole", async () => {
    const withDm = seedState();
    seedDm(withDm, { type: "agent", id: ATLAS_ID });
    const { socket } = await open(withDm);
    const ev = (event: Record<string, unknown>) =>
      act(async () => socket.push({ type: "event", channelId: ENG_ID, event: { channelId: ENG_ID, ...event } }));
    // Asked in the channel: it answers there, its events carry no thread.
    const run = { threadId: null, runId: "r-9", agentId: ATLAS_ID };
    await ev({ type: "agent.run", ...run, status: "running" });
    await ev({ type: "agent.typing", ...run });
    await ev({ type: "agent.delta", ...run, seq: 1, text: "Os 401 no Sentry caíram de 312 para" });
    await settle();
    expect(document.querySelector(".ac-msg--streaming")).toBeNull();
    expect(document.body.textContent).not.toContain("Os 401 no Sentry caíram de 312 para");
    // Under the last message (docs/adr/doug-0055-redesign-vidro.md): its name and what it does, no clock.
    const line = document.querySelector(".vd-inl") as HTMLElement;
    expect(line.textContent).toContain("Atlas · Escrevendo");
    expect(line.textContent).not.toMatch(/\d+ s/);
    // Its DM in the sidebar shows the ring too.
    const nav = screen().getByRole("navigation", { name: "Navegação do workspace" });
    expect(nav.querySelector(".ac-avatar--running")).not.toBeNull();

    await ev({
      type: "message.created",
      messageId: "m-final",
      message: {
        id: "m-final",
        channelId: ENG_ID,
        threadId: null,
        author: { type: "agent", id: ATLAS_ID },
        body: "Os 401 no Sentry caíram de 312 para 4.",
        mentionedAgentIds: [],
        agentRunId: "r-9",
        createdAt: new Date().toISOString(),
      },
    });
    await ev({ type: "agent.run", ...run, status: "done" });
    await settle();
    expect(document.querySelector(".ac-msg--streaming")).toBeNull();
    expect(screen().getByText("Os 401 no Sentry caíram de 312 para 4.")).toBeTruthy();
  });

  /** Atlas's run in #engenharia failing with `failure` (the stored error and what the server derives from it). */
  const failRun = async (failure: Record<string, unknown>) => {
    const { socket } = await open();
    await act(async () =>
      socket.push({
        type: "event",
        channelId: ENG_ID,
        event: {
          type: "agent.run",
          channelId: ENG_ID,
          threadId: null,
          runId: "r-x",
          agentId: ATLAS_ID,
          status: "failed",
          ...failure,
        },
      }),
    );
    await settle();
    return screen().getByRole("alert").textContent ?? "";
  };

  test("a failed run explains why", async () => {
    // As the server sends it: the stored code and the stable one the app words.
    expect(await failRun({ error: "budget_exceeded", errorCode: "run.budget_exceeded" })).toContain(
      "Atlas não conseguiu responder: o orçamento do mês acabou",
    );
  });

  test("a failed run whose reason is a bare code says it couldn't answer, never the code", async () => {
    // What a code the server doesn't know becomes: a generic failure with the code as its detail.
    const line = await failRun({
      error: "unsupported",
      errorCode: "run.failed",
      errorParams: { detail: "unsupported" },
    });
    expect(line).toContain("Atlas não conseguiu responder. Tente de novo.");
    expect(line).not.toContain("unsupported");
  });

  test("a connector's request says its values in words, waiting and decided, so two calls of one tool differ", async () => {
    const state = seedState();
    const [first] = state.approvals;
    if (!first) throw new Error("no approval");
    Object.assign(first, {
      tool: "goal_upsert",
      title: "Painel: Goal upsert",
      detail: "panel.goal_upsert · role=seller · month=2026-10 · revenue_goal=97000",
      connector: "panel",
      params: { role: "seller", month: "2026-10", revenue_goal: 97000 },
    });
    await open(state);
    const card = screen().getByRole("group", { name: "Pedido de autorização" });
    // Values live behind Ver detalhes (ADR 0273); never raw `role=seller` or values on the card's face.
    expect(card.textContent).not.toContain("role=seller");
    expect(card.textContent).not.toContain("2026-10");
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Ver detalhes" })));
    const rows = [...card.querySelectorAll(".ap-exact__rows > div")].map((d) => [
      d.querySelector("dt")?.textContent,
      d.querySelector("dd")?.textContent,
    ]);
    expect(rows).toContainEqual(["Role", "seller"]);
    expect(rows).toContainEqual(["Month", "2026-10"]);
    expect(card.textContent).not.toContain("role=seller");
    const approve = within(card)
      .getAllByRole("button")
      .find((b) => /^Aprovar/.test(b.textContent ?? "") && !/sempre/.test(b.textContent ?? ""));
    if (!approve) throw new Error("no approve button");
    await act(async () => fireEvent.click(approve));
    await settle(4);
    const done = screen().getByRole("group", { name: "Pedido aprovado" });
    expect(done.textContent).toContain("Aprovado por você");
    expect(done.classList.contains("rq--folded")).toBe(true);
  });

  test("several requests of one kind on one card: one run, 'Aprovar todos' for exactly those listed, a new one joining live", async () => {
    const state = seedState();
    const [merge] = state.approvals;
    if (!merge) throw new Error("no approval");
    const goal = (id: string, month: string, minutes: number) => ({
      ...merge,
      id,
      tool: "goal_upsert",
      title: "Painel: Goal upsert",
      detail: `panel.goal_upsert · month=${month}`,
      connector: "panel",
      params: { month },
      createdAt: new Date(Date.now() - minutes * 60_000).toISOString(),
    });
    state.approvals.splice(0, 1, goal("ap-g1", "2026-11", 4), goal("ap-g2", "2026-12", 3), goal("ap-g3", "2027-01", 2));
    const cardMessage = state.messages.find((m) => m.id === "msg-card");
    if (cardMessage) cardMessage.meta = { ...cardMessage.meta, approvalId: "ap-g1" };
    const { socket } = await open(state);
    const card = screen().getByRole("group", { name: "Pedido de autorização" });
    expect(screen().getAllByRole("group", { name: "Pedido de autorização" })).toHaveLength(1);
    // Folded: the run said as one, its buttons in the footer.
    const head = card.querySelector(".rq__well b")?.textContent ?? "";
    expect(head).toMatch(/^3 pedidos de Ada para /);
    expect(card.querySelectorAll(".rq__item")).toHaveLength(0);
    expect([...(card.querySelector(".rq__foot")?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).toEqual([
      "Aprovar todos",
      "Recusar todos",
      // Under the decision, on its own line.
      "Mudar quando perguntar",
    ]);
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Ver cada um" })));
    expect(card.querySelectorAll(".rq__item")).toHaveLength(3);
    // A fourth joins the open card over realtime, not a card of its own.
    const fourth = { ...goal("ap-g4", "2027-02", 0), canDecide: false };
    state.approvals.push(fourth);
    await act(async () =>
      socket.push({
        type: "event",
        channelId: ENG_ID,
        event: { type: "approval.created", channelId: ENG_ID, approval: fourth },
      }),
    );
    await settle();
    expect(card.querySelectorAll(".rq__item")).toHaveLength(4);
    expect(card.querySelector(".rq__well b")?.textContent).toMatch(/^4 pedidos de Ada para /);
    // Ana may decide three of the four (only an admin decides the new one): it says so.
    expect(card.textContent).toContain("Você pode decidir 3 de 4");
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Aprovar todos" })));
    await settle(4);
    expect(state.calls.find((c) => c.method === "approvals.decideMany")?.args).toEqual([
      ORG_ID,
      ["ap-g1", "ap-g2", "ap-g3"],
      "approve",
    ]);
    // Decided ones fold into the card with how they ended; the one still waiting keeps it open.
    const after = screen().getByRole("group", { name: "Pedido de autorização" });
    expect(after.querySelectorAll(".rq__item--done")).toHaveLength(3);
    expect(after.textContent).toContain("Aprovado por você");
  });

  test("a mixed card: each item's buttons in a row under its values, a run among them with its own", async () => {
    const state = seedState();
    const [merge] = state.approvals;
    if (!merge) throw new Error("no approval");
    const goal = (id: string, month: string, minutes: number) => ({
      ...merge,
      id,
      tool: "goal_upsert",
      title: "Painel: Goal upsert",
      detail: `panel.goal_upsert · month=${month}`,
      connector: "panel",
      params: { month },
      createdAt: new Date(Date.now() - minutes * 60_000).toISOString(),
    });
    const close = { ...goal("ap-c1", "2026-10", 1), tool: "ticket_close", title: "Painel: Ticket close" };
    state.approvals.splice(0, 1, goal("ap-g1", "2026-11", 4), goal("ap-g2", "2026-12", 3), close);
    const cardMessage = state.messages.find((m) => m.id === "msg-card");
    if (cardMessage) cardMessage.meta = { ...cardMessage.meta, approvalId: "ap-g1" };
    await open(state);
    const card = screen().getByRole("group", { name: "Pedido de autorização" });
    const [run, single] = [...card.querySelectorAll(".rq__items > .rq__item")] as HTMLElement[];
    if (!run || !single) throw new Error("no items");
    expect(run.classList.contains("rq__run")).toBe(true);
    expect(run.querySelector(".rq__well b")?.textContent).toMatch(/^2 pedidos de Ada para /);
    // The buttons sit under the item, never squeezed inside its heading.
    for (const item of [run, single]) {
      expect(item.querySelector(".rq__heading button")).toBeNull();
      expect(item.querySelector(".rq__item-acts")).not.toBeNull();
    }
    const labels = (el: Element | null) =>
      [...(el?.querySelectorAll(":scope > button") ?? [])].map((b) => b.textContent);
    expect(labels(run.querySelector(".rq__item-acts"))).toEqual(["Aprovar todos", "Recusar todos"]);
    expect(labels(single.querySelector(".rq__item-acts")).at(-1)).toBe("Recusar");
    // The card's own footer decides all three.
    expect(labels(card.querySelector(".rq__foot"))).toEqual(["Aprovar tudo", "Recusar todos"]);
    await act(async () => fireEvent.click(within(run).getByRole("button", { name: "Aprovar todos" })));
    await settle(4);
    expect(state.calls.find((c) => c.method === "approvals.decideMany")?.args).toEqual([
      ORG_ID,
      ["ap-g1", "ap-g2"],
      "approve",
    ]);
  });

  test("a run that offers 'Aprovar sempre': once, in its footer, approving the run's like ones with it", async () => {
    const state = seedState();
    const [merge] = state.approvals;
    if (!merge) throw new Error("no approval");
    const goal = (id: string, month: string, why: string, minutes: number) => ({
      ...merge,
      id,
      tool: "goal_upsert",
      scope: "",
      title: "Painel: Goal upsert",
      detail: `panel.goal_upsert · month=${month}`,
      connector: "panel",
      params: { month },
      why,
      approveAlways: { tool: "goal_upsert", actions: [] },
      createdAt: new Date(Date.now() - minutes * 60_000).toISOString(),
    });
    state.approvals.splice(
      0,
      1,
      goal("ap-g1", "2026-11", "Pedido do time de vendas.", 4),
      goal("ap-g2", "2026-12", "Pedido do time de vendas.", 3),
      goal("ap-g3", "2027-01", "Branch velha, já mergeada.", 2),
    );
    const cardMessage = state.messages.find((m) => m.id === "msg-card");
    if (cardMessage) cardMessage.meta = { ...cardMessage.meta, approvalId: "ap-g1" };
    await open(state);
    const card = screen().getByRole("group", { name: "Pedido de autorização" });
    const foot = card.querySelector(".rq__foot") as HTMLElement;
    expect([...foot.querySelectorAll(":scope > button")].map((b) => b.textContent)).toEqual([
      "Aprovar todos",
      "Aprovar sempre",
      "Recusar todos",
    ]);
    // Only buttons, and the quiet link under them: what it covers is the button's tip and description.
    expect([...foot.children].every((el) => el.matches("button, .rq__end, .rq__under"))).toBe(true);
    expect(within(foot).getByRole("button", { name: "Aprovar sempre" }).getAttribute("aria-description")).toContain(
      "de agora em diante",
    );
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Ver cada um" })));
    const items = [...card.querySelectorAll(".rq__item")] as HTMLElement[];
    expect(items).toHaveLength(3);
    // The lead's why is the card's; the one asked for another reason says its own on its line.
    expect(items[1]?.querySelector(".rq__item-why")).toBeNull();
    expect(items[2]?.querySelector(".rq__item-why")?.textContent).toBe("Branch velha, já mergeada.");
    for (const item of items) expect(within(item).queryByRole("button", { name: /Aprovar sempre/ })).toBeNull();
    await act(async () => fireEvent.click(within(foot).getByRole("button", { name: "Aprovar sempre" })));
    await settle(4);
    expect(state.calls.find((c) => c.method === "approvals.approve")?.args).toEqual([ORG_ID, "ap-g1", undefined, true]);
    expect(state.calls.find((c) => c.method === "approvals.decideMany")?.args).toEqual([
      ORG_ID,
      ["ap-g2", "ap-g3"],
      "approve",
    ]);
  });

  test("a card older than the approvals list reaches still lists all its requests, fetched by the card", async () => {
    const state = seedState();
    const [merge] = state.approvals;
    if (!merge) throw new Error("no approval");
    const goal = (id: string, month: string, days: number) => ({
      ...merge,
      id,
      status: "approved" as const,
      canDecide: false,
      decidedByUserId: state.me?.user.id ?? null,
      decidedAt: new Date(Date.now() - days * 86_400_000).toISOString(),
      tool: "goal_upsert",
      title: "Painel: Goal upsert",
      detail: `panel.goal_upsert · month=${month}`,
      connector: "panel",
      params: { month },
      createdAt: new Date(Date.now() - days * 86_400_000).toISOString(),
    });
    // A newer request elsewhere fills the list's window: the card's own fall outside it.
    const newer = { ...merge, id: "ap-newer", messageId: null, createdAt: new Date().toISOString() };
    state.approvals.splice(0, 1, goal("ap-g1", "2026-11", 3), goal("ap-g2", "2026-12", 2.9), newer);
    state.approvalsWindow = 1;
    const cardMessage = state.messages.find((m) => m.id === "msg-card");
    if (cardMessage) cardMessage.meta = { ...cardMessage.meta, approvalId: "ap-g1" };
    await open(state);
    await settle(4);
    expect(state.calls.some((c) => c.method === "approvals.list" && JSON.stringify(c.args).includes("msg-card"))).toBe(
      true,
    );
    // Both its requests, each folded to its title and how it ended (ADR 0273, addendum of 2026-12-03).
    const items = [...document.querySelectorAll(".rq__item")] as HTMLElement[];
    expect(items.map((li) => li.dataset.status)).toEqual(["approved", "approved"]);
    for (const li of items) {
      expect(li.querySelector(".rq__result[data-tone='ok'] .rq__result-line")?.textContent).toContain(
        "Aprovado por você",
      );
    }
  });

  test("the request docked above the composer: ↑ from the empty box, a digit picks, Enter answers through the card, Esc goes back", async () => {
    restoreObserver = asksOutOfView();
    const { state } = await open();
    await settle(2);
    const dock = document.querySelector(".ask-dock") as HTMLElement;
    expect(dock).not.toBeNull();
    expect(dock.getAttribute("aria-label")).toBe("Pede sua autorização");
    expect(dock.querySelector(".ask-dock__who")?.textContent).toBe("Ada");
    const options = [...dock.querySelectorAll<HTMLButtonElement>(".ask-dock__option")];
    expect(options.map((o) => o.querySelector(".ac-btn__label")?.textContent)).toContain("Recusar");
    expect(options[0]?.querySelector(".ac-btn__kbd")?.textContent).toBe("1");
    const box = screen().getByRole("textbox", { name: "Mensagem para #eng" }) as HTMLTextAreaElement;
    box.focus();
    await act(async () => fireEvent.keyDown(box, { key: "ArrowUp" }));
    expect(document.activeElement).toBe(options[0] ?? null);
    await act(async () => fireEvent.keyDown(dock, { key: "Escape" }));
    expect(document.activeElement).toBe(box);
    await act(async () => fireEvent.keyDown(box, { key: "ArrowUp" }));
    await act(async () => fireEvent.keyDown(dock, { key: "1" }));
    expect(document.activeElement).toBe(options[0] ?? null);
    await act(async () => fireEvent.keyDown(dock, { key: "Enter" }));
    await settle(4);
    expect(state.calls.some((c) => c.method === "approvals.approve")).toBe(true);
  });

  test("the dock × hides the reminder and leaves the request pending", async () => {
    restoreObserver = asksOutOfView();
    const { state } = await open();
    await settle(2);
    const dock = document.querySelector(".ask-dock") as HTMLElement;
    expect(dock).not.toBeNull();
    // The keys live in the options' tooltip, never a line of their own.
    expect(dock.querySelector(".ask-dock__hint")).toBeNull();
    expect(dock.querySelector(".ask-dock__options")?.getAttribute("title")).toContain("1–9");
    const close = within(dock).getByRole("button", { name: "Fechar" });
    await act(async () => fireEvent.click(close));
    expect(document.querySelector(".ask-dock")).toBeNull();
    await settle(4);
    expect(state.calls.some((c) => c.method === "approvals.refuse" || c.method === "approvals.approve")).toBe(false);
    expect(state.approvals.find((a) => a.id === "ap-merge")?.status).toBe("pending");
  });

  test("the mouse resting on the docked request shows its card whole above the dock, answered from there", async () => {
    restoreObserver = asksOutOfView();
    const { state } = await open();
    await settle(2);
    const dock = document.querySelector(".ask-dock") as HTMLElement;
    const head = dock.querySelector(".ask-dock__head") as HTMLElement;
    // Passing over opens nothing; resting does.
    await act(async () => fireEvent.pointerOver(head, { pointerType: "mouse" }));
    expect(dock.querySelector(".ask-peek")).toBeNull();
    await act(async () => new Promise((r) => setTimeout(r, 300)));
    const peek = dock.querySelector(".ask-peek") as HTMLElement;
    expect(peek).not.toBeNull();
    // The card itself, drawn again: its title and buttons, no second registration or ids.
    expect(peek.textContent).toContain("Fazer um merge");
    expect(peek.querySelector("[data-ask-id]")).toBeNull();
    expect(peek.querySelector("[id]")).toBeNull();
    // A press there presses the card's own button.
    const approve = [...peek.querySelectorAll("button")].find((b) => b.textContent?.includes("Aprovar merge"));
    expect(approve).toBeTruthy();
    await act(async () => fireEvent.click(approve as HTMLElement));
    await settle(4);
    expect(state.calls.find((c) => c.method === "approvals.approve")?.args).toEqual([ORG_ID, "ap-merge", undefined]);
  });

  test("a press in the peek that opens a field (a refusal's why) goes on in the card, in the conversation", async () => {
    restoreObserver = asksOutOfView();
    await open();
    await settle(2);
    const dock = document.querySelector(".ask-dock") as HTMLElement;
    await act(async () =>
      fireEvent.pointerOver(dock.querySelector(".ask-dock__head") as HTMLElement, { pointerType: "mouse" }),
    );
    await act(async () => new Promise((r) => setTimeout(r, 300)));
    const peek = dock.querySelector(".ask-peek") as HTMLElement;
    const refuse = [...peek.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Recusar");
    await act(async () => fireEvent.click(refuse as HTMLElement));
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    const card = screen().getByRole("group", { name: "Pedido de autorização" });
    expect(card.querySelector(".ap-refuse textarea")).not.toBeNull();
    expect(dock.querySelector(".ask-peek")).toBeNull();
    expect(card.classList.contains("rq--flash")).toBe(true);
  });

  test("closing the peek returns to the reminder and keeps the request pending", async () => {
    restoreObserver = asksOutOfView();
    const { state } = await open();
    await settle(2);
    const dock = document.querySelector(".ask-dock") as HTMLElement;
    await act(async () =>
      fireEvent.pointerOver(dock.querySelector(".ask-dock__head") as HTMLElement, { pointerType: "mouse" }),
    );
    await act(async () => new Promise((r) => setTimeout(r, 300)));
    const peek = dock.querySelector(".ask-peek") as HTMLElement;
    await act(async () => fireEvent.click(peek.querySelector(".ask-peek__close") as HTMLElement));
    expect(document.querySelector(".ask-peek")).toBeNull();
    expect(document.querySelector(".ask-dock")).not.toBeNull();
    expect(document.activeElement).toBe(dock.querySelector(".ask-dock__head") as HTMLElement);
    expect(state.calls.some((c) => c.method === "approvals.refuse")).toBe(false);
  });

  test("the dock says what a decision is in plain words: the agent's first sentence of why, not the tool's title", async () => {
    restoreObserver = asksOutOfView();
    const state = seedState();
    const merge = state.approvals.find((a) => a.id === "ap-merge");
    if (merge) merge.why = "Fazer o merge da mudança do WhatsApp de hoje. Os testes passaram e o revert desfaz.";
    await open(state);
    await settle(2);
    const what = document.querySelector(".ask-dock__what") as HTMLElement;
    expect(what.textContent).toBe("Fazer o merge da mudança do WhatsApp de hoje");
  });

  test("a request in the conversation: approve calls the API, the card stays and says who approved; events update it", async () => {
    const r0 = await open();
    const { state, socket } = r0;
    const card = screen().getByRole("group", { name: "Pedido de autorização" });
    expect(card.closest("article")?.textContent).toContain("Ada");
    expect(card.textContent).toContain("Fazer um merge");
    // Its text isn't repeated above it ("Pedido de aprovação: …"), and no generic fallback lead when no why is given (ADR 0273).
    expect(card.closest("article")?.querySelector(".ac-msg__text")).toBeNull();
    expect(card.textContent).not.toContain("Preciso do seu ok para seguir:");
    expect(within(card).getByRole("button", { name: "Recusar" })).toBeTruthy();
    await act(async () => fireEvent.click(within(card).getByRole("button", { name: "Aprovar merge" })));
    await settle(4);
    expect(state.calls.find((c) => c.method === "approvals.approve")?.args).toEqual([ORG_ID, "ap-merge", undefined]);
    // The same card, folded (ADR 0273, addendum of 2026-12-03): its title, then who approved and when, in green, the
    // card's one time.
    const done = screen().getByRole("group", { name: "Pedido aprovado" });
    expect(done.classList.contains("rq")).toBe(true);
    expect(done.classList.contains("rq--ended")).toBe(true);
    expect(done.classList.contains("rq--folded")).toBe(true);
    expect(done.querySelector(".rq__heading b")?.textContent).toBe("Fazer um merge");
    const answer = done.querySelector(".rq__result[data-tone='ok']") as HTMLElement;
    expect(answer.querySelector(".rq__result-line")?.textContent).toMatch(/^Aprovado por você · \d{2}:\d{2}$/);
    expect(answer.querySelector(".rq-done__mark[data-done]")).not.toBeNull();
    // Nothing left to decide: no button, and the bar never brings it back.
    expect(within(done).queryAllByRole("button")).toEqual([]);
    expect(done.hasAttribute("data-ask-id")).toBe(false);
    expect(done.hasAttribute("data-ask-mine")).toBe(false);
    // Someone else refuses another approval: the event updates the card live.
    const deploy = {
      ...state.approvals[1],
      status: "refused",
      decidedByUserId: "u-joao",
      decidedAt: new Date().toISOString(),
    };
    await act(async () =>
      socket.push({
        type: "event",
        channelId: ENG_ID,
        event: { type: "approval.decided", channelId: ENG_ID, approval: deploy },
      }),
    );
    await settle();
    const list = (await r0.services.queryClient.getQueryData(["org", ORG_ID, "approvals"])) as {
      id: string;
      status: string;
    }[];
    expect(list.find((a) => a.id === "ap-deploy")?.status).toBe("refused");
  });

  test("a request in view has exactly one set of decision actions", async () => {
    restoreObserver = asksOutOfView(true);
    await open();
    await settle(2);
    expect(document.querySelector(".ask-dock")).toBeNull();
    expect(
      within(screen().getByRole("group", { name: "Pedido de autorização" })).getAllByRole("button", {
        name: "Aprovar merge",
      }),
    ).toHaveLength(1);
  });

  test("a request waiting for you out of view: the dock above the composer says it once, and 'Ver cartão' brings it back", async () => {
    const undo = asksOutOfView();
    try {
      const { socket, state } = await open();
      // The card registers with the conversation as it comes (its approval loads after the page).
      await settle(2);
      // The conversation's card, registered as the request it says.
      const card = document.querySelector(".rq") as HTMLElement;
      expect(card.getAttribute("data-ask-id")).toBe("ap-merge");
      // Not the bar (the mock has none): a quiet line under the last message (docs/adr/doug-0055-redesign-vidro.md).
      const bar = document.querySelector(".ac-typing") as HTMLElement;
      expect(bar.hasAttribute("data-ask")).toBe(false);
      // The dock shows it: the line under the messages doesn't say the same request a second time.
      expect(document.querySelector(".vd-inl--ask")).toBeNull();
      const dock = document.querySelector(".ask-dock") as HTMLElement;
      expect(dock.textContent).toContain("Fazer um merge");
      await act(async () => fireEvent.click(dock.querySelector(".ask-dock__head") as HTMLElement));
      expect(card.classList.contains("rq--flash")).toBe(true);
      // Ada at work meanwhile: the bar still says the request, no stop there (her pane stops her); her quiet line
      // under the messages says what she does.
      const run = { type: "agent.run", channelId: ENG_ID, threadId: null, runId: "r-live", agentId: ADA_ID };
      await act(async () => socket.push({ type: "event", channelId: ENG_ID, event: { ...run, status: "running" } }));
      await settle(2);
      expect(document.querySelector(".vd-inl--ask")).toBeNull();
      expect(document.querySelector(".ask-dock")?.textContent).toContain("Fazer um merge");
      expect(within(bar).queryByRole("button", { name: "Parar" })).toBeNull();
      expect(document.querySelector(".vd-inl:not(.vd-inl--ask) .vd-inl__text")?.textContent).toStartWith("Ada · ");
      expect(state.calls.some((c) => c.method === "agents.cancelRun")).toBe(false);
    } finally {
      undo();
    }
  });

  test("what a request says reaches its line as written, never read as markup", async () => {
    const undo = asksOutOfView();
    try {
      const state = seedState();
      const merge = state.approvals.find((a) => a.id === "ap-merge");
      if (merge)
        Object.assign(merge, { tool: "request_approval", params: { action: "merge", target: "<b>PR</b> #42" } });
      await open(state);
      await settle(2);
      // Said by the dock above the composer (the line under the messages leaves it to the dock).
      const line = document.querySelector(".ask-dock__what") as HTMLElement;
      expect(line.textContent).toBe("Fazer merge de <b>PR</b> #42");
      expect(line.querySelectorAll("b").length).toBe(0);
    } finally {
      undo();
    }
  });

  // Real time passes in it (the request's own timer), so it gets more than the default 5 s.
  test("an approval past its time with no event: it stops waiting for you and reads as expired", async () => {
    const state = seedState();
    const merge = state.approvals.find((a) => a.id === "ap-merge");
    const expiresAt = Date.now() + 3_000;
    if (merge) merge.expiresAt = new Date(expiresAt).toISOString();
    await open(state);
    const card = screen().getByRole("group", { name: "Pedido de autorização" });
    expect(card.hasAttribute("data-ask-mine")).toBe(true);
    await until(expiresAt);
    await settle(2);
    expect(document.querySelector('[data-ask-id="ap-merge"]')).toBeNull();
    const expired = screen().getByRole("group", { name: "Pedido expirado" });
    expect(expired.textContent).toContain("Expirou");
    expect(expired.querySelector(".rq-done__mark[data-done]")).toBeNull();
  }, 15_000);

  test("a refused request folds to its title, who refused it in red, and the reason under it", async () => {
    const state = seedState();
    const merge = state.approvals.find((a) => a.id === "ap-merge");
    if (merge)
      Object.assign(merge, {
        status: "refused",
        decidedByUserId: "u-walter",
        decidedAt: new Date().toISOString(),
        reason: "Falta a revisão.",
      });
    await open(state);
    await settle(2);
    const line = screen().getByRole("group", { name: "Pedido recusado" });
    expect(line.querySelector(".rq__heading b")?.textContent).toBe("Fazer um merge");
    const result = line.querySelector(".rq__result[data-tone='danger']") as HTMLElement;
    expect(result.querySelector(".rq__result-line")?.textContent).toMatch(/^Recusado por você · \d{2}:\d{2}$/);
    expect(result.querySelector(".rq-done__mark[data-done]")).toBeNull();
    expect(result.querySelector(".rq__result-note")?.textContent).toBe("Motivo: Falta a revisão.");
    expect(within(line).queryAllByRole("button")).toEqual([]);
  });

  test("a request whose run stopped reads as canceled, not as refused by no one", async () => {
    const state = seedState();
    const merge = state.approvals.find((a) => a.id === "ap-merge");
    if (merge) Object.assign(merge, { status: "canceled", decidedAt: new Date().toISOString() });
    await open(state);
    await settle(2);
    const line = screen().getByRole("group", { name: "Pedido cancelado" });
    expect(line.querySelector(".rq__heading b")?.textContent).toBe("Fazer um merge");
    // Quiet: no color of its own.
    const result = line.querySelector(".rq__result:not([data-tone])") as HTMLElement;
    expect(result.querySelector(".rq__result-line")?.textContent).toMatch(/^Cancelado · \d{2}:\d{2}$/);
    expect(result.querySelector(".rq-done__mark[data-done]")).toBeNull();
  });

  test("not a member of a public channel: join instead of the composer", async () => {
    const state = seedState();
    const eng = state.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.isMember = false;
    await open(state);
    expect(screen().queryByRole("textbox", { name: "Mensagem para #eng" })).toBeNull();
    await act(async () => fireEvent.click(screen().getByRole("button", { name: "Entrar no #eng" })));
    await settle(4);
    expect(state.calls.some((c) => c.method === "chat.join")).toBe(true);
    expect(screen().getByRole("textbox", { name: "Mensagem para #eng" })).toBeTruthy();
  });

  test("channel details: agents and people in groups, no search on a short list", async () => {
    await open();
    await fromHeader("Configurações do grupo");
    await settle(3);
    const dialog = screen().getByRole("dialog", { name: "#eng" });
    // Who manages it lands on Visão geral (ADR 0134): its people and agents are under Membros.
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Membros" })));
    await settle(2);
    expect(dialog.textContent).toContain("Agentes");
    expect(dialog.textContent).toContain("Pessoas");
    expect(dialog.textContent).toContain("João");
    expect(dialog.textContent).toContain("Entra na conversa por conta própria");
    expect(within(dialog).queryByRole("searchbox", { name: "Buscar pessoa ou agente" })).toBeNull();
  });

  test("counts read as the person's language writes them, in the reply's pills: 1.284", async () => {
    const state = seedState();
    const reply = state.messages.find((m) => m.id === "m-2") as { reactions?: unknown };
    reply.reactions = [
      { reaction: "+1", count: 1284, userIds: ["u-walter"] },
      { reaction: "-1", count: 37, userIds: ["u-x"] },
    ];
    await open(state);
    const row = screen()
      .getAllByRole("article")
      .find((a) => a.textContent?.includes("Achei a causa")) as HTMLElement;
    const pills = [...row.querySelectorAll(".ac-reacts .ac-react .tabular")].map((c) => c.textContent);
    expect(pills).toEqual(["1.284", "37"]);
  });

  test("agent replies: 👍/👎 toggle with the API and Corrigir resposta sends a correction", async () => {
    const { state } = await open();
    const reply = screen()
      .getAllByRole("article")
      .find((a) => a.textContent?.includes("Achei a causa")) as HTMLElement;
    await act(async () => fireEvent.mouseEnter(reply));
    const bar = within(reply).getByRole("toolbar", { name: "Ações da mensagem de Ada" });
    expect(within(bar).queryByRole("button", { name: "Útil" })).toBeNull();
    const menuOf = async () => within(await openMoreMenu(bar));
    await act(async () => fireEvent.click((await menuOf()).getByRole("menuitem", { name: "Útil" })));
    await settle(4);
    expect(state.calls.find((c) => c.method === "chat.react")?.args).toEqual([ORG_ID, "m-2", "+1"]);
    // 👎 replaces 👍.
    await act(async () => fireEvent.click((await menuOf()).getByRole("menuitem", { name: "Não ajudou" })));
    await settle(4);
    expect(state.calls.find((c) => c.method === "chat.unreact")?.args).toEqual([ORG_ID, "m-2", "+1"]);
    expect(state.calls.filter((c) => c.method === "chat.react").at(-1)?.args[2]).toBe("-1");
    await act(async () => fireEvent.click((await menuOf()).getByRole("menuitem", { name: "Corrigir resposta" })));
    const dialog = screen().getByRole("dialog", { name: "Corrigir a resposta da Ada" });
    await act(async () =>
      fireEvent.change(within(dialog).getByLabelText("Como deveria ser"), {
        target: { value: "O token expira em 15 min." },
      }),
    );
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Enviar correção" })));
    await settle(4);
    expect(state.calls.find((c) => c.method === "chat.correct")?.args).toEqual([
      ORG_ID,
      "m-2",
      "O token expira em 15 min.",
    ]);
    expect(document.body.textContent).toContain("Correção enviada. A Ada vai aprender com ela.");
  });

  test("people's messages have no feedback buttons: Reagir, Responder and '…'", async () => {
    await open();
    const ask = screen()
      .getAllByRole("article")
      .find((a) => a.textContent?.includes("o login está devolvendo 401")) as HTMLElement;
    const bar = within(ask).getByRole("toolbar", { name: "Ações da mensagem de João" });
    expect(within(bar).queryByRole("button", { name: "Útil" })).toBeNull();
    expect(
      within(bar)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Reagir", "Responder", "Mais ações da mensagem"]);
  });

  test("admins edit the channel topic from the details", async () => {
    const { state } = await open();
    await fromHeader("Configurações do grupo");
    await settle(3);
    const dialog = screen().getByRole("dialog", { name: "#eng" });
    await act(async () =>
      fireEvent.change(within(dialog).getByLabelText("Descrição"), { target: { value: "Código e deploys" } }),
    );
    // Saves on blur, without a button.
    await act(async () => fireEvent.blur(within(dialog).getByLabelText("Descrição")));
    await settle(4);
    expect(state.calls.find((c) => c.method === "chat.update")?.args[2]).toEqual({ topic: "Código e deploys" });
  });
});
