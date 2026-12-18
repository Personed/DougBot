import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { domWindow, setupDom } from "@talos/ui/testing/dom";

setupDom();

import type { ApiClient, ConversationSession, Message, WorkView } from "@talos/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import {
  ADA_ID,
  createFakeApi,
  type FakeState,
  LODI_ID,
  ORG_ID,
  seedDm,
  seedState,
  withChatPrefs,
  withRightHand,
} from "./fake-api";
import { renderApp, screen, settle } from "./render";

/*
 * A conversation's sessions as a browser's tabs (docs/adr/doug-0056-conversation-sessions.md, addendum 2026-12-10), in
 * the lab's header of a DM with the Doug and with any other agent: "+" opens a tab at the end and keeps the others, a
 * tab goes back to its conversation without moving, "×" closes one as a browser does, "⌄" opens a closed one again as a
 * tab, and the open tabs stay through a reload.
 */

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

const EPOCH = "1970-01-01T00:00:00.000Z";
let clock = Date.parse("2026-12-10T12:00:00.000Z");
const tick = () => {
  clock += 60_000;
  return new Date(clock).toISOString();
};

/** A sessions server as production's: "+" closes the current one, a reopening continues the one it reopens. */
function fakeSessions(seed: ConversationSession[]) {
  let sessions = structuredClone(seed);
  const calls = { start: 0, reopen: [] as (string | null)[], rename: [] as [string, string][] };
  // A slow server: reopenings wait until it is let go.
  let gate: Promise<void> | null = null;
  const hold = () => {
    let release = () => {};
    gate = new Promise<void>((resolve) => {
      release = () => {
        gate = null;
        resolve();
      };
    });
    return release;
  };
  const begin = (made: ConversationSession) => {
    sessions = [made, ...sessions.map((s) => (s.current ? { ...s, current: false, endedAt: made.startedAt } : s))];
    return { session: structuredClone(made) };
  };
  const api: NonNullable<ApiClient["sessions"]> = {
    list: async () => ({ sessions: structuredClone(sessions) }),
    start: async () => {
      calls.start++;
      return begin({
        id: crypto.randomUUID(),
        startedAt: tick(),
        endedAt: null,
        current: true,
        title: null,
        messages: 0,
        spans: [],
        heldRunIds: [],
        continuesId: null,
      });
    },
    messages: async () => ({ messages: [] }),
    rename: async (_org, _channel, sessionId, title) => {
      calls.rename.push([sessionId, title]);
      // The name goes to the whole chain the session belongs to.
      const rootOf = (id: string | null): string | null => {
        const s = sessions.find((x) => x.id === id);
        return s?.continuesId ? rootOf(s.continuesId) : id;
      };
      const root = rootOf(sessionId === "first" ? null : sessionId);
      const name = title.trim() || null;
      sessions = sessions.map((s) => (rootOf(s.id) === root ? { ...s, name } : s));
      return {
        session: structuredClone(sessions.find((s) => s.id === (sessionId === "first" ? null : sessionId)) ?? null),
      };
    },
    reopen: async (_org, _channel, sessionId) => {
      const id = sessionId === "first" ? null : sessionId;
      calls.reopen.push(id);
      if (gate) await gate;
      const from = sessions.find((s) => s.id === id && !s.current);
      if (!from) throw new Error("Session not found");
      const startedAt = tick();
      const own = from.messages > 0 ? [{ from: id === null ? EPOCH : from.startedAt, until: startedAt }] : [];
      return begin({
        id: crypto.randomUUID(),
        startedAt,
        endedAt: null,
        current: true,
        title: from.title,
        name: from.name ?? null,
        messages: 0,
        spans: [...from.spans, ...own],
        heldRunIds: [],
        continuesId: id,
      });
    },
  };
  return { api, calls, hold, sessions: () => sessions };
}

/** The first conversation ("Relatório da semana"), then a session about a campaign, current. */
function seedSessions(longTitles = false): ConversationSession[] {
  const first = "2026-12-09T10:00:00.000Z";
  const second = "2026-12-09T11:00:00.000Z";
  return [
    {
      id: "s-campaign",
      startedAt: second,
      endedAt: null,
      current: true,
      title: longTitles
        ? "Uma campanha de Natal com um nome enorme que nunca termina e ocupa toda a largura do cabeçalho inteiro"
        : "Campanha de Natal",
      messages: 2,
      spans: [],
      heldRunIds: [],
      continuesId: null,
    },
    {
      id: null,
      startedAt: first,
      endedAt: second,
      current: false,
      title: "Relatório da semana",
      messages: 3,
      spans: [],
      heldRunIds: [],
      continuesId: null,
    },
  ];
}

const AGENTS = [
  { label: "the Doug", id: LODI_ID, name: "Doug" },
  { label: "another agent", id: ADA_ID, name: "Ada" },
] as const;

async function open(agentId: string, seed = seedSessions(), prepare?: (state: FakeState, channelId: string) => void) {
  const state = seedState();
  withChatPrefs(state, { advanced: false });
  if (agentId === LODI_ID) withRightHand(state);
  const channelId = seedDm(state, { type: "agent", id: agentId });
  prepare?.(state, channelId);
  const api = createFakeApi(state);
  const server = fakeSessions(seed);
  api.sessions = server.api;
  const view = await renderApp(`/org/${ORG_ID}/dm/agent/${agentId}`, { api });
  await settle(10);
  return { api, server, state, view };
}

const strip = () => document.querySelector('.lab-head [role="tablist"]') as HTMLElement;
const tabs = () => within(strip()).getAllByRole("tab") as HTMLButtonElement[];
const names = () => tabs().map((t) => t.textContent?.trim());
const active = () =>
  tabs()
    .find((t) => t.getAttribute("aria-selected") === "true")
    ?.textContent?.trim();
const press = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(10);
};
const plus = (name: string) =>
  within(document.querySelector(".lab-head") as HTMLElement).getByRole("button", {
    name: `Nova sessão com ${name}`,
  }) as HTMLButtonElement;
const closeOf = (tab: HTMLElement) =>
  tab.parentElement?.querySelector(".lab-sessions__close") as HTMLButtonElement | null;

for (const agent of AGENTS) {
  describe(`session tabs with ${agent.label}`, () => {
    test("'+' opens a tab at the end and keeps the other; going back keeps the order, no duplicate", async () => {
      const { server } = await open(agent.id);
      expect(names()).toEqual(["Campanha de Natal"]);
      await press(plus(agent.name));
      expect(server.calls.start).toBe(1);
      expect(names()).toEqual(["Campanha de Natal", "Nova sessão"]);
      expect(active()).toBe("Nova sessão");
      // The composer takes the typing at once.
      expect(document.activeElement?.tagName).toBe("TEXTAREA");
      // "+" waits while the new tab is empty.
      expect(plus(agent.name).disabled).toBe(true);

      // Peek at the first tab: it comes forward in its place and the empty new tab stays.
      await press(tabs()[0] as HTMLElement);
      expect(server.calls.reopen).toEqual(["s-campaign"]);
      expect(names()).toEqual(["Campanha de Natal", "Nova sessão"]);
      expect(active()).toBe("Campanha de Natal");

      // Back and forth again: still two tabs, in the same order.
      for (let i = 0; i < 3; i++) {
        await press(tabs()[1] as HTMLElement);
        expect(active()).toBe("Nova sessão");
        await press(tabs()[0] as HTMLElement);
        expect(active()).toBe("Campanha de Natal");
      }
      expect(names()).toEqual(["Campanha de Natal", "Nova sessão"]);
    });

    test("'×' on a tab not in front closes it without asking the server; on the tab in front, its neighbour comes", async () => {
      const { server } = await open(agent.id);
      await press(plus(agent.name));
      await press(tabs()[0] as HTMLElement);
      const before = server.calls.reopen.length;
      // The empty tab not in front: gone, nothing asked.
      await press(closeOf(tabs()[1] as HTMLElement) as HTMLElement);
      expect(server.calls.reopen.length).toBe(before);
      expect(names()).toEqual(["Campanha de Natal"]);

      // Two tabs again, then the one in front closed: the one to its left comes forward.
      await press(plus(agent.name));
      expect(names()).toEqual(["Campanha de Natal", "Nova sessão"]);
      await press(closeOf(tabs()[1] as HTMLElement) as HTMLElement);
      expect(names()).toEqual(["Campanha de Natal"]);
      expect(active()).toBe("Campanha de Natal");
    });

    test("'⌄' opens a closed conversation again as a tab, and the tabs stay through a reload", async () => {
      const { api } = await open(agent.id);
      const menu = within(document.querySelector(".lab-head") as HTMLElement).getByRole("button", {
        name: "Outras sessões",
      });
      await act(async () => fireEvent.pointerDown(menu, { button: 0, ctrlKey: false }));
      await settle(6);
      const item = await screen().findByRole("menuitem", { name: /Relatório da semana/ });
      await press(item);
      expect(names()).toEqual(["Campanha de Natal", "Relatório da semana"]);
      expect(active()).toBe("Relatório da semana");
      // Nothing closed is left to list.
      expect(
        within(document.querySelector(".lab-head") as HTMLElement).queryByRole("button", { name: "Outras sessões" }),
      ).toBeNull();

      // Away and back: the same tabs, in the same order.
      cleanup();
      await renderApp(`/org/${ORG_ID}/dm/agent/${agent.id}`, { api });
      await settle(10);
      expect(names()).toEqual(["Campanha de Natal", "Relatório da semana"]);
      expect(active()).toBe("Relatório da semana");
    });

    test("keys move along the tabs; a middle click closes one", async () => {
      await open(agent.id);
      await press(plus(agent.name));
      await press(tabs()[0] as HTMLElement);
      const [first, second] = tabs();
      expect(first?.tabIndex).toBe(0);
      expect(second?.tabIndex).toBe(-1);
      first?.focus();
      await act(async () => fireEvent.keyDown(first as HTMLElement, { key: "ArrowRight" }));
      expect(document.activeElement).toBe(second as HTMLElement);
      await act(async () => fireEvent.keyDown(second as HTMLElement, { key: "ArrowRight" }));
      expect(document.activeElement).toBe(first as HTMLElement);
      await act(async () => fireEvent.keyDown(first as HTMLElement, { key: "End" }));
      expect(document.activeElement).toBe(second as HTMLElement);
      await act(async () => fireEvent.keyDown(second as HTMLElement, { key: "Home" }));
      expect(document.activeElement).toBe(first as HTMLElement);

      await act(async () => fireEvent(second as HTMLElement, new MouseEvent("auxclick", { bubbles: true, button: 1 })));
      await settle(6);
      expect(names()).toEqual(["Campanha de Natal"]);
    });
  });
}

describe("a lone empty tab", () => {
  test("its '×' goes back to the latest closed conversation, a lone tab with words has none", async () => {
    const { server } = await open(ADA_ID);
    // A lone tab with something in it has nowhere to close to.
    expect(closeOf(tabs()[0] as HTMLElement)).toBeNull();
    await press(plus("Ada"));
    await press(closeOf(tabs()[0] as HTMLElement) as HTMLElement);
    expect(names()).toEqual(["Nova sessão"]);
    await press(closeOf(tabs()[0] as HTMLElement) as HTMLElement);
    expect(server.calls.reopen.at(-1)).toBe("s-campaign");
    expect(names()).toEqual(["Campanha de Natal"]);
    expect(active()).toBe("Campanha de Natal");
  });
});

describe("worst case", () => {
  test("long titles and many tabs stay in one scrolling strip, each title whole in its label", async () => {
    await open(ADA_ID, seedSessions(true));
    for (let i = 0; i < 4; i++) {
      await press(plus("Ada"));
      await press(tabs()[0] as HTMLElement);
    }
    // Each "+" opened one tab; going back to the first never doubled it.
    expect(tabs()).toHaveLength(5);
    expect(new Set(names()).size).toBeLessThanOrEqual(5);
    const long = tabs()[0] as HTMLButtonElement;
    expect(long.getAttribute("title")).toContain("ocupa toda a largura");
    expect(long.querySelector(".lab-sessions__title")).toBeTruthy();
    // Every tab can be closed, and no button sits inside another.
    for (const tab of tabs()) {
      expect(closeOf(tab)).toBeTruthy();
      expect(tab.querySelector("button")).toBeNull();
    }
  });
});

/*
 * Calm chat's working line names the task its long work is on, and once the person wrote while it works, a new ask can
 * go to a tab of its own (ADR 0121 addendum 2026-12-11): no "Isso vai levar um tempo…" line in the conversation.
 */
describe("a long work at it in a DM with tabs", () => {
  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
  const work = (channelId: string): WorkView => ({
    id: "w-up",
    agentId: ADA_ID,
    channelId,
    title: "Subir a versão empilhada",
    status: "live",
    state: "working",
    how: "auto",
    anchorMessageId: "anchor",
    threadId: null,
    homeThreadId: null,
    runId: "r-up",
    requestedByUserId: null,
    startedAt: minutesAgo(6),
    finishedAt: null,
    nextUpdateAt: null,
    estimateAt: null,
    lastUpdate: null,
    question: null,
    plan: [],
    issue: { id: "i97", number: 97 },
    resultMessageId: null,
    queuePosition: null,
    pausedUntil: null,
    canceledByUserId: null,
    errorCode: null,
  });
  const prepare = (wroteSince: boolean) => (state: FakeState, channelId: string) => {
    // Calm chat, the default (ADR doug-0046 addendum 2026-12-04).
    const org = state.me?.organizations[0];
    if (org) org.showActivity = false;
    const me = state.me?.user.id ?? "";
    const msg = (id: string, ago: number, over: Partial<Message>): Message =>
      ({
        id,
        channelId,
        threadId: null,
        author: { type: "person", id: me },
        body: "",
        mentionedAgentIds: [],
        agentRunId: null,
        createdAt: minutesAgo(ago),
        ...over,
      }) as Message;
    state.messages.push(
      msg("ask", 8, { body: "pode subir a empilhada nova versão" }),
      msg("anchor", 6, {
        author: { type: "agent", id: ADA_ID },
        agentRunId: "r-up",
        body: "Trabalhando nisso. Te aviso aqui quando terminar.",
        meta: { bodyCode: "work_auto_moved", bodyParams: { minutes: "10" }, longWork: { id: "w-up", auto: true } },
        longWork: work(channelId),
      }),
    );
    if (wroteSince) state.messages.push(msg("again", 1, { body: "e faz também a legenda do outro vídeo" }));
  };

  test("the dots say the task, its #N and Parar; the server's line draws no row", async () => {
    await open(ADA_ID, seedSessions(), prepare(false));
    expect(document.querySelector('[data-message-id="anchor"]')).toBeNull();
    const line = document.querySelector(".calm-typing") as HTMLElement;
    expect(line.querySelector(".calm-work__text")?.textContent).toBe(
      "Trabalhando em Subir a versão empilhada · há 6 min",
    );
    expect(within(line).getByRole("button", { name: "Abrir tarefa #97" })).toBeTruthy();
    expect(document.querySelector(".calm-work--ask")).toBeNull();
  });

  test("once the person wrote while it works, a new ask can go to a new tab", async () => {
    const { server } = await open(ADA_ID, seedSessions(), prepare(true));
    const ask = document.querySelector(".calm-work--ask") as HTMLElement;
    expect(ask.textContent).toContain("Pedido novo? Fica para depois desta, ou");
    await press(within(ask).getByRole("button", { name: "Abrir nova aba" }));
    // A new tab in front, the work's tab kept beside it (its title is the sessions' clock's business).
    expect(server.calls.start).toBe(1);
    expect(tabs()).toHaveLength(2);
    expect(tabs()[1]?.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement?.tagName).toBe("TEXTAREA");
  });
});

describe("renaming a tab", () => {
  test("a right click on a tab renames it in place: Enter keeps the name, for that tab only, through going back", async () => {
    const { server } = await open(ADA_ID);
    await press(plus("Ada"));
    await press(tabs()[0] as HTMLElement);
    expect(names()).toEqual(["Campanha de Natal", "Nova sessão"]);

    await act(async () => fireEvent.contextMenu(tabs()[0] as HTMLElement, { clientX: 40, clientY: 20 }));
    await settle(4);
    await press(await screen().findByRole("menuitem", { name: "Renomear aba" }));
    const field = screen().getByRole("textbox", { name: "Nome da aba" }) as HTMLInputElement;
    // It opens with the tab's name, ready to be typed over.
    expect(field.value).toBe("Campanha de Natal");
    expect(document.activeElement).toBe(field);
    await act(async () => fireEvent.change(field, { target: { value: "Natal 2026" } }));
    await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
    await settle(10);
    // Asked once, by the tab's newest session (the server names the tab it belongs to).
    expect(server.calls.rename.map(([, title]) => title)).toEqual(["Natal 2026"]);
    expect(names()).toEqual(["Natal 2026", "Nova sessão"]);

    // Away and back: the name stays on its tab.
    await press(tabs()[1] as HTMLElement);
    await press(tabs()[0] as HTMLElement);
    expect(names()).toEqual(["Natal 2026", "Nova sessão"]);
    expect(active()).toBe("Natal 2026");
  });

  test("a tab renamed while its switch is still on its way names that tab on the server", async () => {
    const { server } = await open(ADA_ID);
    await press(plus("Ada"));
    const release = server.hold();
    await press(tabs()[0] as HTMLElement);
    expect(active()).toBe("Campanha de Natal");
    await act(async () => fireEvent.keyDown(tabs()[0] as HTMLElement, { key: "F2" }));
    const field = screen().getByRole("textbox", { name: "Nome da aba" }) as HTMLInputElement;
    await act(async () => fireEvent.change(field, { target: { value: "Natal 2026" } }));
    await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
    await settle(10);
    // Named by the session the tab reopens, never by the id the app gave it while it waited.
    expect(server.calls.rename).toEqual([["s-campaign", "Natal 2026"]]);
    expect(names()).toEqual(["Natal 2026", "Nova sessão"]);
    await act(async () => release());
    await settle(10);
    expect(names()).toEqual(["Natal 2026", "Nova sessão"]);
    expect(active()).toBe("Natal 2026");
  });

  test("F2 renames from the keys, Esc leaves it as it was, and the empty new tab takes a name too", async () => {
    const { server } = await open(ADA_ID);
    const first = tabs()[0] as HTMLElement;
    await act(async () => fireEvent.keyDown(first, { key: "F2" }));
    const field = screen().getByRole("textbox", { name: "Nome da aba" }) as HTMLInputElement;
    await act(async () => fireEvent.change(field, { target: { value: "Outra coisa" } }));
    await act(async () => fireEvent.keyDown(field, { key: "Escape" }));
    await settle(4);
    expect(server.calls.rename).toEqual([]);
    expect(names()).toEqual(["Campanha de Natal"]);

    await press(plus("Ada"));
    await act(async () => fireEvent.doubleClick(tabs()[1] as HTMLElement));
    const blank = screen().getByRole("textbox", { name: "Nome da aba" }) as HTMLInputElement;
    expect(blank.value).toBe("");
    await act(async () => fireEvent.change(blank, { target: { value: "Orçamento" } }));
    await act(async () => fireEvent.blur(blank));
    await settle(10);
    expect(names()).toEqual(["Campanha de Natal", "Orçamento"]);
  });
});

/**
 * A DM with Ada whose first conversation ("Relatório da semana", 10:00–11:00) and campaign (from 11:00) have a dozen
 * messages each, and a list that measures: 3000px tall in a 500px window, glides recorded.
 */
async function openLong(lastReadAt?: string) {
  const state = seedState();
  withChatPrefs(state, { advanced: false });
  const dmId = seedDm(state, { type: "agent", id: ADA_ID });
  const dm = state.dms.find((d) => d.channelId === dmId);
  if (dm && lastReadAt) Object.assign(dm, { lastReadAt });
  for (const m of state.messages) if (m.channelId === dmId) m.createdAt = "2026-12-09T11:10:00.000Z";
  const say = (id: string, i: number, body: string, at: string) =>
    state.messages.push({
      id,
      channelId: dmId,
      threadId: null,
      author: i % 2 ? { type: "agent", id: ADA_ID } : { type: "person", id: state.me?.user.id ?? "" },
      body,
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: new Date(Date.parse(at) + i * 60_000).toISOString(),
    });
  for (let i = 0; i < 12; i++) {
    say(`report-${i}`, i, `Mensagem ${i} do relatório`, "2026-12-09T10:20:00.000Z");
    say(`campaign-${i}`, i, `Mensagem ${i} da campanha`, "2026-12-09T11:20:00.000Z");
  }
  const api = createFakeApi(state);
  api.sessions = fakeSessions(seedSessions()).api;
  await renderApp(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, { api });
  await settle(10);
  const log = screen().getByRole("region", { name: "Mensagens" });
  const box = { height: 3000 };
  Object.defineProperty(log, "scrollHeight", { configurable: true, get: () => box.height });
  Object.defineProperty(log, "clientHeight", { configurable: true, value: 500 });
  const glides: (ScrollBehavior | undefined)[] = [];
  log.scrollTo = ((opts: ScrollToOptions) => {
    glides.push(opts.behavior);
    log.scrollTop = opts.top ?? 0;
  }) as typeof log.scrollTo;
  // Long after the conversation opened: rows that arrive now would glide.
  await act(() => new Promise((r) => setTimeout(r, 1600)));
  return { log, box, glides };
}

describe("going to another tab", () => {
  const device = domWindow().happyDOM.settings.device;
  let previous = device.prefersReducedMotion;
  beforeEach(() => {
    previous = device.prefersReducedMotion;
    device.prefersReducedMotion = "no-preference";
  });
  afterEach(() => {
    device.prefersReducedMotion = previous;
  });

  test("its conversation opens at its end at once, never gliding down through all of it", async () => {
    const { log, box, glides } = await openLong();
    const durations: number[] = [];
    log.style.setProperty("--dur-base", "200ms");
    Object.assign(log, {
      animate: (_: unknown, options: { duration: number }) => {
        durations.push(options.duration);
        return { cancel() {} };
      },
    });
    await press(plus("Ada"));
    expect(active()).toBe("Nova sessão");
    // The new tab is empty: the list swapped to nothing, as a browser leaves its scroll at the top.
    box.height = 500;
    log.scrollTop = 0;
    await act(() => new Promise((r) => setTimeout(r, 1600)));

    box.height = 3000;
    await press(tabs()[0] as HTMLElement);
    expect(active()).toBe("Campanha de Natal");
    expect(document.body.textContent).toContain("Mensagem 11 da campanha");
    // Seen up to its end when it was left: nothing new, no "Novas".
    expect(document.querySelector(".channel__unread")).toBeNull();
    expect(glides.filter((g) => g === "smooth")).toEqual([]);
    expect(log.scrollTop).toBe(3000);
    // One cue per tab change, with no extra entrance when the server confirms the selection.
    expect(durations).toEqual([200, 200]);
  });

  test("with something it never showed since the last read, it opens at the 'Novas' line", async () => {
    // Read up to 10:25 of the first conversation: Ada's 10:21 and 10:23 were seen, her 10:25 wasn't.
    const { glides } = await openLong("2026-12-09T10:24:30.000Z");
    const menu = within(document.querySelector(".lab-head") as HTMLElement).getByRole("button", {
      name: "Outras sessões",
    });
    await act(async () => fireEvent.pointerDown(menu, { button: 0, ctrlKey: false }));
    await settle(6);
    await press(await screen().findByRole("menuitem", { name: /Relatório da semana/ }));
    expect(active()).toBe("Relatório da semana");
    const line = document.querySelector(".channel__unread");
    expect(line).not.toBeNull();
    // The line goes before the first message after the read mark that isn't the person's own.
    const after = line?.nextElementSibling;
    expect(after?.textContent).toContain("Mensagem 5 do relatório");
    expect(glides.filter((g) => g === "smooth")).toEqual([]);
  });
});

describe("switching tabs at the speed of a click (addendum 2026-12-11)", () => {
  test("the tab gone to is in front before the server answers, and its answer moves nothing", async () => {
    const { server } = await open(LODI_ID);
    await press(plus("Doug"));
    expect(active()).toBe("Nova sessão");
    const release = server.hold();
    await press(tabs()[0] as HTMLElement);
    // Still on its way to the server, already in front.
    expect(server.calls.reopen).toEqual(["s-campaign"]);
    expect(active()).toBe("Campanha de Natal");
    expect(names()).toEqual(["Campanha de Natal", "Nova sessão"]);
    await act(async () => release());
    await settle(10);
    expect(active()).toBe("Campanha de Natal");
    expect(names()).toEqual(["Campanha de Natal", "Nova sessão"]);
    expect(server.sessions()[0]?.continuesId).toBe("s-campaign");
  });

  test("clicks through tabs while the server is slow: each shows at once, and only the last one is asked for", async () => {
    const { server } = await open(LODI_ID);
    await press(plus("Doug"));
    const fresh = server.sessions()[0]?.id;
    const release = server.hold();
    await press(tabs()[0] as HTMLElement);
    expect(active()).toBe("Campanha de Natal");
    await press(tabs()[1] as HTMLElement);
    expect(active()).toBe("Nova sessão");
    await press(tabs()[0] as HTMLElement);
    expect(active()).toBe("Campanha de Natal");
    await press(tabs()[1] as HTMLElement);
    expect(active()).toBe("Nova sessão");
    await act(async () => release());
    await settle(10);
    // The first click was on its way; the two between were passed by the last one, which goes back to the new tab.
    expect(server.calls.reopen).toEqual(["s-campaign", fresh ?? ""]);
    expect(active()).toBe("Nova sessão");
    expect(names()).toEqual(["Campanha de Natal", "Nova sessão"]);
  });
});
