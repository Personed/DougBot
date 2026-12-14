import { describe, expect, test } from "bun:test";
import { ptBR } from "@talos/i18n";
import i18next from "i18next";
import type { WorkView } from "../src/api/types";
import { workCard, workLine } from "../src/lib/long-work";
import {
  LONG_REPLY_MS,
  liveLook,
  replyCardDone,
  replyHasWork,
  replyLineText,
  replyLook,
  replyShowsFiles,
  replySteps,
  replyWork,
  silentWorkAnchor,
} from "../src/lib/reply-details";
import { calmChat } from "../src/lib/simple-mode";
import { barStep, toolItemsLive, toolPhrase, waitStep } from "../src/lib/work";
import type { LiveWork } from "../src/realtime/streams";

const i18n = i18next.createInstance();
await i18n.init({ lng: "pt-BR", resources: { "pt-BR": { translation: ptBR } }, interpolation: { escapeValue: false } });
const t = i18n.t;

const call = (over: Partial<Extract<LiveWork, { kind: "call" }>> = {}): LiveWork =>
  ({
    kind: "call",
    id: "k1",
    tool: "read_file",
    connector: null,
    detail: "src/auth/refresh.ts",
    code: null,
    output: [],
    running: true,
    since: 1000,
    ...over,
  }) as LiveWork;

const off = { showActivity: false };
const on = { showActivity: true };
const worked = { work: { steps: 2, calls: [{ name: "run_code" }, { name: "create_issue" }], durationMs: 5000 } };

describe("how a reply shows the work behind it (ADR doug-0046)", () => {
  test("a person who turned the steps on sees them; otherwise they fold behind Ver detalhes", () => {
    expect(replyWork(on, { meta: worked })).toBe("shown");
    expect(replyWork(off, { meta: worked })).toBe("folded");
    // Off by default, and with a server that doesn't send the setting.
    expect(replyWork(undefined, { meta: worked })).toBe("folded");
  });

  test("nothing behind the reply: no link", () => {
    expect(replyWork(off, { meta: {} })).toBe("none");
    expect(replyWork(off, { meta: { work: { steps: 0, calls: [], durationMs: null } } })).toBe("none");
    // A lone quick read that only fed the answer says nothing the reply doesn't.
    const quiet = { work: { steps: 1, calls: [{ name: "search_context" }], durationMs: 300, ms: 300 } };
    expect(replyWork(off, { meta: quiet })).toBe("none");
  });

  test("the screens' trails alone are enough, and calls their cards show don't count twice", () => {
    expect(replyHasWork({ trails: 2 })).toBe(true);
    const browsed = { work: { steps: 2, calls: [{ name: "browser_open", n: 2 }], durationMs: 4000 } };
    expect(replyHasWork({ meta: browsed, skipScreens: ["browser"] })).toBe(false);
    expect(replyHasWork({ meta: browsed, skipScreens: ["browser"], trails: 2 })).toBe(true);
  });

  test("the live steps the app still holds decide over the saved summary", () => {
    expect(replyHasWork({ items: toolItemsLive([call({ running: false })], true) })).toBe(true);
    expect(replyHasWork({ items: [] })).toBe(false);
  });
});

describe("the working line in simple words (ADR doug-0046)", () => {
  test("simple: the verb alone, no file, address or the brain's own words for the call", () => {
    expect(waitStep(t, [call()])).toBe("Mexendo nos arquivos do PC · refresh.ts…");
    expect(waitStep(t, [call()], undefined, true)).toBe("Mexendo nos arquivos do PC…");
    expect(
      waitStep(t, [call({ tool: "browser_navigate", detail: "https://console.example.com/x" })], undefined, true),
    ).toBe("Usando o navegador…");
    expect(waitStep(t, [call()], { tool: "Bash", said: "Run git status" }, true)).toBe("Mexendo nos arquivos do PC…");
  });

  test("simple: a command's own name reads as running a command", () => {
    const step = barStep(
      t,
      { status: "thinking", work: [call({ tool: "Bash", detail: "git status" })], startedAt: 0, workingSince: 0 },
      "pt-BR",
      0,
      true,
    );
    expect(step).not.toContain("git");
  });
});

describe("the opened steps in simple words (ADR doug-0046)", () => {
  test("a command's name and a tool's own name never show on simple screens", () => {
    const ran = { kind: "runningCommand" as const, app: "git", tool: "Bash", state: "done" as const };
    expect(toolPhrase(t, ran)).toContain("git");
    expect(toolPhrase(t, ran, "pt-BR", true)).toBe("Rodou um comando");
    expect(toolPhrase(t, { ...ran, state: "fail" }, "pt-BR", true)).not.toContain("git");
    const odd = { kind: "usingTool" as const, tool: "mcp__acme__sync_ledger_v2", state: "done" as const };
    expect(toolPhrase(t, odd, "pt-BR", true)).toBe("Usou 1 ferramenta");
    expect(toolPhrase(t, odd, "pt-BR", true)).not.toMatch(/ledger|acme|mcp/i);
  });
});

describe("card or line, decided from what the app holds (ADR doug-0046 addendum 2026-11-27)", () => {
  const quick = { work: { steps: 2, calls: [{ name: "run_code" }, { name: "create_issue" }], durationMs: 8000 } };
  const long = { work: { ...quick.work, durationMs: LONG_REPLY_MS + 1 } };

  test("background work is a card for a person who turned the steps on, done or at work", () => {
    expect(replyLook(on, { meta: quick, longWork: { status: "live" } })).toBe("card");
    expect(replyLook(on, { meta: {}, longWork: { status: "done" } })).toBe("card");
  });

  test("a reply whose picture or video is the delivery shows no card under it, however long it took", () => {
    expect(replyLook(on, { meta: long, durationMs: LONG_REPLY_MS * 2, showsFiles: true })).toBe("none");
    expect(replyLook(on, { meta: long, durationMs: LONG_REPLY_MS * 2, showsFiles: true, delivered: 1 })).toBe("shown");
    expect(replyLook(on, { meta: {}, longWork: { status: "live" }, showsFiles: true })).toBe("card");
    expect(replyShowsFiles({ artifacts: [{ id: "a" }] })).toBe(true);
    expect(replyShowsFiles({ artifacts: [] })).toBe(false);
  });

  test("steps turned on still show under the reply, long, delivered or stopped", () => {
    expect(replyLook(on, { meta: long, durationMs: LONG_REPLY_MS * 3, delivered: 2 })).toBe("shown");
    expect(replyLook(on, { meta: quick, durationMs: 8000 })).toBe("shown");
    expect(replyLook(on, { meta: long, durationMs: LONG_REPLY_MS * 2, delivered: 1, stopped: true })).toBe("shown");
  });

  test("a long run with nothing behind it shows nothing: no card for a bare clock", () => {
    expect(replyLook(on, { meta: {}, durationMs: LONG_REPLY_MS * 2 })).toBe("shown");
    expect(replyLook(off, { meta: {}, durationMs: LONG_REPLY_MS * 2 })).toBe("none");
    expect(replyLook(off, { meta: {} })).toBe("none");
  });
});

describe("calm chat: the reply speaks for itself (ADR doug-0046 addendum 2026-12-04)", () => {
  const quick = { work: { steps: 2, calls: [{ name: "run_code" }, { name: "create_issue" }], durationMs: 8000 } };
  const long = { work: { ...quick.work, durationMs: LONG_REPLY_MS + 1 } };

  test("the switch off, or never set, is calm chat", () => {
    expect(calmChat(off)).toBe(true);
    expect(calmChat({})).toBe(true);
    expect(calmChat(null)).toBe(true);
    expect(calmChat(on)).toBe(false);
  });

  test("no quiet line and no done card: not for a quick reply, a long one, one that delivered or one stopped", () => {
    expect(replyLook(off, { meta: quick, durationMs: 8000 })).toBe("none");
    expect(replyLook(off, { meta: long, durationMs: LONG_REPLY_MS })).toBe("none");
    expect(replyLook(off, { meta: quick, durationMs: 8000, delivered: 1 })).toBe("none");
    expect(replyLook(off, { meta: long, durationMs: LONG_REPLY_MS * 2, delivered: 1, stopped: true })).toBe("none");
    expect(replyLook(undefined, { meta: quick, durationMs: 8000 })).toBe("none");
  });

  test("background work keeps its line only while it works or waits its turn", () => {
    expect(replyLook(off, { meta: quick, longWork: { status: "live" } })).toBe("card");
    expect(replyLook(off, { meta: {}, longWork: { status: "queued" } })).toBe("card");
    for (const status of ["done", "failed", "canceled"] as const)
      expect(replyLook(off, { meta: quick, longWork: { status } })).toBe("none");
  });

  test("the server's own anchor in calm chat has nothing to show: no row, never an empty bubble nor a face alone", () => {
    const moved = { bodyCode: "work_auto_moved" };
    // Ended, or still at work (calm chat's dots say so, its line draws nothing): no row.
    for (const status of ["done", "failed", "canceled", "live", "queued"] as const)
      expect(silentWorkAnchor(off, { meta: moved, longWork: { status } })).toBe(true);
    // With the steps shown its card stays; an agent's own words always show.
    expect(silentWorkAnchor(on, { meta: moved, longWork: { status: "live" } })).toBe(false);
    expect(silentWorkAnchor(on, { meta: moved, longWork: { status: "done" } })).toBe(false);
    expect(silentWorkAnchor(off, { meta: {}, longWork: { status: "done" } })).toBe(false);
    expect(silentWorkAnchor(off, { meta: moved, longWork: null })).toBe(false);
  });

  test("a silent auto-move anchor is hidden in calm chat across every state, never in technical view", () => {
    const silent = { bodyCode: "work_auto_moved", longWork: { id: "w1", auto: true, silent: true } };
    for (const status of ["live", "queued", "done", "failed", "canceled"] as const) {
      expect(silentWorkAnchor(off, { meta: silent, longWork: { status } })).toBe(true);
      expect(silentWorkAnchor(on, { meta: silent, longWork: { status } })).toBe(false);
    }
    expect(silentWorkAnchor(off, { meta: silent, longWork: null })).toBe(true);
    expect(silentWorkAnchor(on, { meta: silent, longWork: null })).toBe(false);
  });
});

describe("a run at work (ADR doug-0046 addendum 2026-11-27)", () => {
  const quick = { work: { steps: 2, calls: [{ name: "run_code" }, { name: "create_issue" }], durationMs: 8000 } };

  test("at work: a card past a minute, a line once it made a call, else nothing", () => {
    expect(liveLook(LONG_REPLY_MS, 0)).toBe("card");
    expect(liveLook(5000, 2)).toBe("line");
    expect(liveLook(5000, 0)).toBe("none");
  });

  test("the steps it counts leave out the calls a screen's card shows", () => {
    expect(replySteps({ meta: quick })).toBe(2);
    const browsed = {
      work: { steps: 3, calls: [{ name: "browser_open", n: 2 }, { name: "run_code" }], durationMs: 1 },
    };
    expect(replySteps({ meta: browsed, skipScreens: ["browser"] })).toBe(1);
  });

  test("the line's words", () => {
    expect(replyLineText(t, { done: true, steps: 2 })).toBe("Feito · 2 passos");
    expect(replyLineText(t, { done: true, steps: 1 })).toBe("Feito · 1 passo");
    expect(replyLineText(t, { done: false, now: "Buscando…", step: 2 })).toBe("Buscando… · passo 2");
    expect(replyLineText(t, { done: false, now: "Buscando…", step: 2, total: 4 })).toBe("Buscando… · passo 2 de 4");
    expect(replyLineText(t, { done: false, now: "Pensando…", step: 0 })).toBe("Pensando…");
    expect(replyCardDone(t, 40_000)).toBe("Pronto em 40 s");
    expect(replyCardDone(t, 7 * 60_000)).toBe("Pronto em 7 min");
    expect(replyCardDone(t, null)).toBe("Pronto");
  });
});

describe("a long work's card (ADR doug-0046 addendum 2026-11-27)", () => {
  const now = new Date("2026-11-27T12:10:00Z");
  const base: WorkView = {
    id: "w1",
    agentId: "a1",
    channelId: "c1",
    title: "Filmes de referência",
    status: "live",
    state: "working",
    how: "agent",
    anchorMessageId: "m1",
    threadId: "m1",
    homeThreadId: null,
    runId: "r1",
    requestedByUserId: "u1",
    startedAt: "2026-11-27T12:00:00Z",
    finishedAt: null,
    nextUpdateAt: "2026-11-27T12:20:00Z",
    estimateAt: "2026-11-27T12:18:00Z",
    lastUpdate: null,
    question: null,
    plan: [
      { id: "p1", text: "Li a concepção do projeto", state: "done" },
      { id: "p2", text: "Buscando filmes de referência", state: "doing" },
      { id: "p3", text: "Montar a lista com trechos", state: "todo" },
      { id: "p4", text: "Salvar no Drive", state: "todo" },
    ],
    issue: { id: "i1", number: 97 },
    resultMessageId: null,
    queuePosition: null,
    pausedUntil: null,
    canceledByUserId: null,
    errorCode: null,
  };
  const card = (w: WorkView) =>
    workCard(t, w, workLine(t, w, { locale: "pt-BR", now, agentName: "Sebastião", canStop: true }), now);

  test("at work: in the background, what's left, the plan's progress and the step it is on", () => {
    expect(card(base)).toEqual({
      title: "Em segundo plano",
      side: "faltam ~8 min",
      progress: 0.25,
      step: "Buscando filmes de referência",
      steps: "Passos · 1 de 4",
    });
  });

  test("past its estimate, how long so far; without a plan, the bar follows the time, never full while it works", () => {
    const late = card({ ...base, estimateAt: "2026-11-27T12:05:00Z", plan: [] });
    expect(late.side).toBe("há 10 min");
    expect(late.progress).toBe(0.95);
    expect(card({ ...base, estimateAt: null, plan: [] }).progress).toBeNull();
    expect(late.steps).toBeNull();
    expect(card({ ...base, plan: [] }).progress).toBeCloseTo(10 / 18, 3);
  });

  test("done: ready in its time, the task it closed, the steps' count, no bar", () => {
    const done = card({
      ...base,
      status: "done",
      state: null,
      finishedAt: "2026-11-27T12:07:00Z",
      resultMessageId: "m9",
    });
    expect(done).toEqual({
      title: "Pronto em 7 min",
      side: "Tarefa #97 fechada",
      progress: null,
      step: null,
      steps: "Passos · 4",
    });
  });

  test("waiting on a person: the line's words, the question as its step", () => {
    const asked = card({ ...base, state: "waiting_input", question: { text: "Qual período?", messageId: "m3" } });
    expect(asked.title).toBe("Aguardando resposta");
    expect(asked.step).toBe("Qual período?");
    expect(asked.progress).toBeNull();
  });
});
