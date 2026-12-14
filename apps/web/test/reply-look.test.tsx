import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { Message, WorkView } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { ADA_ID, createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

afterEach(() => cleanup());

/**
 * The four ways a reply shows its work, side by side in one conversation (ADR doug-0046 addendum 2026-11-27): long work
 * at it and done in a card, a quick reply's one line, a reply that delivered files in the done card. Also what CI's
 * geometry check lays out at 1280 and 320, with worst-case words: a long step and long file names.
 */
const now = Date.now();
const ago = (ms: number) => new Date(now - ms).toISOString();
const plan = (doing: number): WorkView["plan"] =>
  [
    "Li a concepção do projeto",
    "Buscando filmes de referência com cenas de perseguição noturna em ruas molhadas",
    "Montar a lista com trechos",
    "Salvar no Drive",
  ].map((text, i) => ({ id: `p${i}`, text, state: i < doing ? "done" : i === doing ? "doing" : "todo" }));
const work = (over: Partial<WorkView>): WorkView => ({
  id: "w1",
  agentId: ADA_ID,
  channelId: ENG_ID,
  title: "Filmes de referência",
  status: "live",
  state: "working",
  how: "agent",
  anchorMessageId: "long",
  threadId: "long",
  homeThreadId: null,
  runId: "r1",
  requestedByUserId: "u-walter",
  startedAt: ago(60_000),
  finishedAt: null,
  nextUpdateAt: new Date(now + 10 * 60_000 + 20_000).toISOString(),
  estimateAt: new Date(now + 8 * 60_000 + 20_000).toISOString(),
  lastUpdate: null,
  question: null,
  plan: plan(1),
  issue: { id: "i97", number: 97 },
  resultMessageId: null,
  queuePosition: null,
  pausedUntil: null,
  canceledByUserId: null,
  errorCode: null,
  ...over,
});

const reply = (id: string, minutesAgo: number, over: Partial<Message>): Message =>
  ({
    id,
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ADA_ID },
    body: "Entendido. Vou trazer os filmes de referência da concepção.",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: ago(minutesAgo * 60_000),
    ...over,
  }) as Message;

async function open(showActivity = false, movedAtWork = false) {
  const state = seedState();
  // The default is calm chat (the switch that shows the steps under every reply off); on, the technical view.
  const org = state.me?.organizations[0];
  if (org) org.showActivity = showActivity;
  state.messages = state.messages.filter((m) => m.channelId !== ENG_ID);
  state.messages.push(
    reply("quick", 9, {
      body: "Pronto: o lembrete de amanhã está marcado para 9h.",
      agentRunId: "r-quick",
      meta: { work: { steps: 2, calls: [{ name: "run_code" }, { name: "create_issue" }], durationMs: 6000 } },
    }),
    reply("files", 8, {
      body: "Juntei os três arquivos da concepção.",
      agentRunId: "r-files",
      meta: {
        work: { steps: 4, calls: [{ name: "run_code", n: 3 }, { name: "create_artifact" }], durationMs: 420_000 },
        proof: [
          { kind: "file", label: "Filmes de referência com cenas noturnas.pdf", ref: "f1" },
          { kind: "file", label: "Trechos.xlsx", ref: "f2" },
          { kind: "task", label: "#97", ref: "97" },
        ],
      },
    }),
    reply("done", 7, {
      longWork: work({
        id: "w2",
        anchorMessageId: "done",
        threadId: "done",
        status: "done",
        state: null,
        plan: plan(4),
        startedAt: ago(14 * 60_000),
        finishedAt: ago(7 * 60_000),
        resultMessageId: "quick",
      }),
    }),
    // The server's own anchor of a work it moved to the background, the work over: its words show nothing.
    reply("moved", 5, {
      body: "Isso vai levar um tempo, então sigo em segundo plano. Te aviso aqui. O próximo update deve sair em ~10 min.",
      meta: { bodyCode: "work_auto_moved", bodyParams: { minutes: "10" } },
      longWork: work({
        id: "w3",
        anchorMessageId: "moved",
        threadId: null,
        ...(movedAtWork
          ? { status: "live" as const, state: "working" as const, plan: plan(1), finishedAt: null }
          : { status: "done" as const, state: null, plan: plan(4), finishedAt: ago(3 * 60_000) }),
        startedAt: ago(9 * 60_000),
      }),
    }),
    reply("long", 1, { longWork: work({}) }),
  );
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(8);
  const row = (id: string) => document.querySelector(`[data-message-id="${id}"]`) as HTMLElement;
  return { row };
}

describe("the technical view: work under a reply (showActivity on)", () => {
  test("long work at it: what's left, the step, Passos, Tarefa and Parar", async () => {
    await open(true);
    const working = document.querySelector(".work-chat-line--working") as HTMLElement;
    expect(working.querySelector(".work-chat-line__text")?.textContent).toBe(
      "Buscando filmes de referência com cenas de perseguição noturna em ruas molhadas",
    );
    expect(working.querySelector(".work-chat-line__meta")?.textContent).toBe("faltam ~8 min");
    expect(working.textContent).not.toContain("Em segundo plano");
    expect(within(working).getByRole("button", { name: "Passos · 1 de 4" })).toBeTruthy();
    expect(within(working).getByRole("button", { name: "Abrir tarefa #97" })).toBeTruthy();
    expect(within(working).getByRole("button", { name: "Parar" })).toBeTruthy();
    expect(within(working).queryByRole("button", { name: "Abrir thread" })).toBeNull();
    await act(async () => fireEvent.click(within(working).getByRole("button", { name: "Passos · 1 de 4" })));
    expect(working.querySelectorAll(".reply-card__plan-step")).toHaveLength(4);
    expect(document.querySelector(".active-work-strip")).toBeTruthy();
  });

  test("done: the Pronto line with #97 and Ver resultado; every proof chip, the task's too", async () => {
    const { row } = await open(true);
    const doneWork = document.querySelector(".work-chat-line--done") as HTMLElement;
    expect(doneWork.querySelector(".work-chat-line__text")?.textContent).toBe("Pronto em 7 min");
    expect(within(doneWork).getByRole("button", { name: "Abrir tarefa #97" })).toBeTruthy();
    expect(within(doneWork).getByRole("button", { name: "Ver resultado" })).toBeTruthy();
    expect(row("files").querySelectorAll(".proof-line__chip")).toHaveLength(3);
  });

  test("the mark keeps a column of its own: the words and the actions start on one edge", async () => {
    await open(true);
    const working = document.querySelector(".work-chat-line--working") as HTMLElement;
    const body = working.querySelector(":scope > .work-chat-line__body") as HTMLElement;
    expect(working.querySelector(":scope > .work-chat-line__mark")).toBeTruthy();
    expect(body.querySelector(".work-chat-line__head")).toBeTruthy();
    expect(body.querySelector(".work-chat-line__acts")).toBeTruthy();
  });
});

describe("calm chat: the reply speaks for itself (ADR doug-0046 addendum 2026-12-04)", () => {
  test("long work at it: the dots say the task it is on, its #N and Parar; no bar over the composer", async () => {
    await open();
    // Under its anchor: nothing; the bar over the composer stays away.
    expect(document.querySelector(".work-chat-line--working")).toBeNull();
    expect(document.querySelector(".active-work-strip")).toBeNull();
    const dots = document.querySelectorAll<HTMLElement>(".calm-typing");
    expect(dots).toHaveLength(1);
    const pill = dots[0] as HTMLElement;
    expect(pill.querySelector(".ac-visually-hidden")?.getAttribute("role")).toBe("status");
    expect(pill.querySelectorAll(".calm-typing__dots > span")).toHaveLength(3);
    expect(pill.querySelector('[role="status"]')?.textContent).toBe("Filmes de referência");
    // What it is on (ADR 0121 addendum 2026-12-11): the task, its clock, #97 and Parar.
    expect(pill.querySelector(".calm-work__text")?.textContent).toBe(
      "Trabalhando em Filmes de referência · faltam ~8 min",
    );
    expect(within(pill).getByRole("button", { name: "Abrir tarefa #97" })).toBeTruthy();
    expect(within(pill).getByRole("button", { name: "Parar" })).toBeTruthy();
    // Steps stay out of calm chat; nobody wrote since, so no new-ask line.
    expect(pill.textContent).not.toContain("Passos");
    expect(document.querySelector(".calm-work--ask")).toBeNull();
  });

  test("switched on, the technical view keeps the line under the anchor and the bar over the composer", async () => {
    await open(true);
    expect(document.querySelector(".work-chat-line--working")).not.toBeNull();
    expect(document.querySelector(".active-work-strip")).not.toBeNull();
    expect(document.querySelector(".calm-typing")).toBeNull();
  });

  test("done: no Pronto line, no done card, no quiet line; files still show, never the task", async () => {
    const { row } = await open();
    expect(document.querySelector(".work-chat-line--done")).toBeNull();
    expect(document.querySelector(".reply-card--done")).toBeNull();
    expect(document.querySelector(".reply-line")).toBeNull();
    expect(document.body.textContent).not.toContain("Pronto em 7 min");
    expect(document.body.textContent).not.toContain("Feito · 2 passos");
    const chips = Array.from(row("files").querySelectorAll(".proof-line__chip")).map((c) => c.textContent);
    expect(chips).toEqual(["Filmes de referência com cenas noturnas.pdf", "Trechos.xlsx"]);
  });

  test("a moved work's own anchor, the work over, has nothing to say: no row, never an empty bubble", async () => {
    const { row } = await open();
    expect(row("moved")).toBeNull();
    for (const text of document.querySelectorAll(".ac-msg__text"))
      expect(text.querySelector(".md")?.textContent?.trim() || text.textContent?.trim()).toBeTruthy();
  });

  test("a moved work's own anchor, the work still at it, draws no row either: never a face alone in a gap", async () => {
    const { row } = await open(false, true);
    expect(row("moved")).toBeNull();
    // The work still says it is at work, in calm chat's dots at the end.
    expect(document.querySelectorAll(".calm-typing")).toHaveLength(1);
  });

  test("switched on, the technical view keeps the anchor with its line, still with no empty bubble", async () => {
    const { row } = await open(true);
    expect(row("moved")).not.toBeNull();
    expect(row("moved").querySelector(".ac-msg__text")).toBeNull();
  });

  async function openAutoMoved(showActivity: boolean, silent: boolean) {
    const state = seedState();
    const org = state.me?.organizations[0];
    if (org) org.showActivity = showActivity;
    state.messages = state.messages.filter((m) => m.channelId !== ENG_ID);
    state.messages.push(
      reply("auto-live", 1, {
        body: "Isso vai levar um tempo, então sigo em segundo plano. Te aviso aqui.",
        meta: {
          bodyCode: "work_auto_moved",
          bodyParams: { minutes: "10" },
          longWork: { id: "w-auto", auto: true, ...(silent ? { silent: true } : {}) },
        },
        longWork: work({ id: "w-auto", anchorMessageId: "auto-live", how: "auto", status: "live", state: "working" }),
      }),
    );
    await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
    await settle(8);
    return (id: string) => document.querySelector(`[data-message-id="${id}"]`) as HTMLElement | null;
  }

  // Calm chat draws no auto-moved anchor at all, mute or not (ADR 0121 addendum 2026-12-11): the dots say it works.
  test("live auto-moved work when mute hides row while keeping dots", async () => {
    const row = await openAutoMoved(false, false);
    expect(row("auto-live")).toBeNull();
    expect(document.querySelectorAll(".calm-typing")).toHaveLength(1);
  });

  test("live auto-moved work when silent hides row while keeping dots", async () => {
    const row = await openAutoMoved(false, true);
    expect(row("auto-live")).toBeNull();
    expect(document.querySelectorAll(".calm-typing")).toHaveLength(1);
  });

  test("technical view keeps status line for both mute and silent live auto-moved work", async () => {
    const rowMute = await openAutoMoved(true, false);
    expect(rowMute("auto-live")).not.toBeNull();
    expect(rowMute("auto-live")?.querySelector(".ac-msg__text .md")).toBeNull();
    expect(rowMute("auto-live")?.querySelector(".work-chat-line--working")).not.toBeNull();
    cleanup();

    const rowSilent = await openAutoMoved(true, true);
    expect(rowSilent("auto-live")).not.toBeNull();
    expect(rowSilent("auto-live")?.querySelector(".ac-msg__text .md")).toBeNull();
    expect(rowSilent("auto-live")?.querySelector(".work-chat-line--working")).not.toBeNull();
  });
});
