import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { approvalWaitsIn, type ConversationSession, emptyStreams, reconcileRuns } from "@talos/client";
import type { ToolItem, ToolLine } from "@talos/client/lib/work";
import { bubbleGlass } from "../../src/features/chat/bubble-glass";
import { liveVoiceReady } from "../../src/features/chat/live-voice";
import {
  approvalWaitsHere,
  BUBBLES_FACE,
  BUBBLES_GAP,
  BUBBLES_INSET,
  MSG_TEXT,
  offersOptions,
  openPickOf,
  pickOf,
  savedFilesOf,
} from "../../src/features/chat/logic";
import {
  ALL_ID,
  afterSession,
  earlierSessions,
  heldRuns,
  inSessionView,
  localOf,
  localSessions,
  sessionFloor,
  sessionStart,
  withLocal,
  withLocalStart,
} from "../../src/features/chat/sessions-logic";
import { planTimeline, stepsTimeline } from "../../src/features/chat/steps-timeline";
import { contrast } from "../../src/features/portal/model";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

test("reopening a channel puts a flat approval wait in the main conversation, not in its trigger's thread", () => {
  const waits = approvalWaitsIn(
    reconcileRuns(emptyStreams, "c", [
      {
        runId: "flat",
        agentId: "a",
        channelId: "c",
        threadId: "root",
        triggerMessageId: "root",
        replyInThread: false,
        status: "waiting_approval",
      },
      {
        runId: "nested",
        agentId: "a",
        channelId: "c",
        threadId: "root",
        triggerMessageId: "reply",
        replyInThread: false,
        status: "waiting_approval",
      },
    ]),
    "c",
  );
  const top = new Set(["root"]);
  expect(approvalWaitsHere(waits, null, top, new Set()).map((r) => r.runId)).toEqual(["flat"]);
  expect(approvalWaitsHere(waits, "root", top, new Set()).map((r) => r.runId)).toEqual(["nested"]);
  expect(approvalWaitsHere(waits, null, top, new Set(["flat"]))).toEqual([]);
});

describe("Nova sessão (the redesign's pencil)", () => {
  const now = new Date("2026-11-21T10:00:00.000Z");

  test("a conversation with no boundary shows everything, and its list holds only the whole conversation", () => {
    const local = localOf(null, "o", "c");
    expect(local).toEqual({ starts: [], current: null });
    const list = localSessions(local);
    expect(list.map((s) => s.id)).toEqual([ALL_ID]);
    expect(sessionStart(list)).toBeNull();
    expect(earlierSessions(list)).toEqual([]);
  });

  test("the pencil starts a session now: the screen starts there, the whole conversation is an earlier one", () => {
    const started = withLocalStart(localOf(null, "o", "c"), now);
    const list = localSessions(started);
    expect(sessionStart(list)).toBe(now.toISOString());
    expect(earlierSessions(list).map((s) => s.id)).toEqual([ALL_ID]);
  });

  test("each conversation keeps its own boundaries in the one stored value", () => {
    const raw = withLocal(null, "o", "a", withLocalStart({ starts: [], current: null }, now));
    const both = withLocal(raw, "o", "b", { starts: [], current: null });
    expect(localOf(both, "o", "a").starts).toHaveLength(1);
    expect(localOf(both, "o", "b").starts).toHaveLength(0);
    expect(localOf("not json", "o", "a")).toEqual({ starts: [], current: null });
  });

  test("reopening an earlier session moves the screen's start back, newest earlier first", () => {
    const first = withLocalStart({ starts: [], current: null }, now);
    const second = withLocalStart(first, new Date(now.getTime() + 60_000));
    const back = { ...second, current: first.current };
    const list = localSessions(back);
    expect(sessionStart(list)).toBe(now.toISOString());
    expect(earlierSessions(list).map((s) => s.id)).toEqual([second.current, ALL_ID]);
    expect(sessionStart(localSessions({ ...second, current: ALL_ID }))).toBeNull();
  });

  test("the screen keeps the session's messages and mine still being sent", () => {
    const messages = [
      { id: "old", createdAt: "2026-11-21T09:00:00.000Z" },
      { id: "new", createdAt: "2026-11-21T10:05:00.000Z" },
      { id: "sending", createdAt: "2026-11-21T09:59:00.000Z", local: "pending" },
    ];
    expect(afterSession(messages, now.toISOString()).map((m) => m.id)).toEqual(["new", "sending"]);
    expect(afterSession(messages, null)).toBe(messages);
  });

  /** The server's current session, as `GET …/sessions` sends it. */
  const server = (over: Partial<ConversationSession>): ConversationSession =>
    ({
      id: "s-now",
      startedAt: "2026-11-21T12:00:00.000Z",
      endedAt: null,
      current: true,
      title: null,
      messages: 0,
      spans: [],
      heldRunIds: [],
      continuesId: null,
      ...over,
    }) as ConversationSession;
  const view = (current: ConversationSession) => ({ sessions: [], current });

  test("reopening an earlier session brings its messages back, agents' replies and cards included", () => {
    const messages = [
      { id: "before", createdAt: "2026-11-21T08:00:00.000Z" },
      { id: "earlier-ask", createdAt: "2026-11-21T09:00:00.000Z" },
      { id: "earlier-reply", createdAt: "2026-11-21T09:01:00.000Z", agentRunId: "r-old" },
      { id: "between", createdAt: "2026-11-21T11:00:00.000Z" },
      { id: "now", createdAt: "2026-11-21T12:05:00.000Z" },
      { id: "sending", createdAt: "2026-11-21T07:00:00.000Z", local: "pending" },
    ];
    // Reopened: a new current session that carries the earlier one's stretch (`spans`), as the server reopens.
    const reopened = server({ spans: [{ from: "2026-11-21T09:00:00.000Z", until: "2026-11-21T10:00:00.000Z" }] });
    expect(inSessionView(messages, view(reopened)).map((m) => m.id)).toEqual([
      "earlier-ask",
      "earlier-reply",
      "now",
      "sending",
    ]);
    // Older pages stop at the earliest stretch it carries.
    expect(sessionFloor(reopened)).toBe("2026-11-21T09:00:00.000Z");
  });

  test("after the pencil, a run that was working stays in the session before: its replies and working line too", () => {
    const fresh = server({ heldRunIds: ["r-report"] });
    const messages = [
      { id: "report", createdAt: "2026-11-21T12:10:00.000Z", agentRunId: "r-report" },
      { id: "new-ask", createdAt: "2026-11-21T12:11:00.000Z" },
      { id: "new-reply", createdAt: "2026-11-21T12:12:00.000Z", agentRunId: "r-new" },
    ];
    expect(inSessionView(messages, view(fresh)).map((m) => m.id)).toEqual(["new-ask", "new-reply"]);
    expect([...heldRuns(fresh)]).toEqual(["r-report"]);
    expect(heldRuns(null).size).toBe(0);
    // The screen leaves out the held runs' working lines, and filters with the shared rule.
    const screen = readFileSync(join(import.meta.dir, "../../src/features/chat/ChatScreen.tsx"), "utf8");
    expect(screen).toContain("runsHere.filter((r) => !keptBefore.has(r.runId))");
    expect(screen).toContain("inSessionView(mergeTimeline([...older, ...(top.data ?? [])], []), session.view)");
  });

  test("an agent's header says what it does while any run of its works here, one an earlier session keeps too", () => {
    // After the pencil Doug's report goes on in the session before (the server holds it): the new session shows no
    // working line for it, but the header keeps "montando o relatório"; reopened, the server holds nothing the session
    // carries, so its line is back too (#24's `openSession`).
    const screen = readFileSync(join(import.meta.dir, "../../src/features/chat/ChatScreen.tsx"), "utf8");
    expect(screen).toContain(
      "live.runs.filter((r) => (threadId ? inThreadTimeline(r, threadId) : inMainTimeline(r, topIds)))",
    );
    expect(screen).toContain("workingEntries(runsHere, lineConsults");
    expect(screen).toContain("const own = runsHere.find((r) => r.agentId === dmAgentId");
    expect(screen).toContain("working={Boolean(dmDoing)}");
  });

  test("an agent's card alone in its row stands where its words would, to the column's end (the mockups' card)", () => {
    // Every agent row takes the bare frame with symmetric 16pt margins (`bareRow`); DMs omit the side-avatar gutter
    // (`faces: facesShown(style, dm)`), while group rows keep a clean 10pt gap between the 24pt face and the bubble.
    expect(src("features/chat/MessageRow.tsx")).toContain("const agentFrame = bubbled && isAgent && !mentionsMe;");
    expect(src("features/chat/MessageRow.tsx")).toContain("agentFrame && lookRows.bareRow,");
    expect(src("features/chat/look.ts")).toContain("bareRow: { paddingLeft: 16, paddingRight: 16 },");
    expect(src("features/chat/look.ts")).toContain("faces: facesShown(style, dm)");
    expect(BUBBLES_INSET).toBe(16);
    expect(BUBBLES_GAP).toBe(10);
    expect(BUBBLES_INSET + BUBBLES_FACE + BUBBLES_GAP).toBe(50);
    expect(BUBBLES_INSET + BUBBLES_FACE + BUBBLES_GAP).toBe(MSG_TEXT);
  });

  test("on a server from before sessions the phone's own boundary still decides", () => {
    const messages = [
      { id: "old", createdAt: "2026-11-21T09:00:00.000Z" },
      { id: "new", createdAt: "2026-11-21T10:05:00.000Z" },
    ];
    const local = { sessions: localSessions(withLocalStart({ starts: [], current: null }, now)), current: null };
    expect(inSessionView(messages, local).map((m) => m.id)).toEqual(["new"]);
    expect(inSessionView(messages, null)).toEqual(messages);
  });
});

describe("a conversation that can't open", () => {
  test("its error and Tentar de novo show even while a run is live there, the retry centered under the words", () => {
    const screen = readFileSync(join(import.meta.dir, "../../src/features/chat/ChatScreen.tsx"), "utf8");
    // A thread's own messages failing to load count too, not only the conversation's.
    expect(screen).toContain(
      "const openFailed = isThread ? threadMessages.isError && !threadMessages.data : top.isError && !top.data;",
    );
    // A live working run used to keep the (empty) list "shown", so the error never appeared.
    expect(screen).toContain("const showList = !loading && !openFailed && !(rows.length === 0 && runs.length === 0);");
    expect(screen).toContain("title={dm?.with.name ?? (channel ? groupTitle(channel) : null)}");
    expect(screen).toContain('failedAct: { alignSelf: "center", marginTop: 4 }');
  });
});

describe("the steps sheet's timeline", () => {
  const line = (key: string, state: ToolLine["state"], count = 1) => ({ key, state, count }) as unknown as ToolLine;
  test("only the calls, in order: done, then the one running now", () => {
    const items: ToolItem[] = [
      { kind: "say", key: "s", text: "Vou ler os posts" },
      { kind: "call", key: "a", line: line("a", "done", 3) },
      { kind: "call", key: "b", line: line("b", "run") },
    ];
    const steps = stepsTimeline(
      items,
      (l) => `step ${l.key}`,
      (l) => (l.count > 1 ? `${l.count}x` : null),
    );
    expect(steps).toEqual([
      { key: "a", label: "step a", hint: "3x", state: "done" },
      { key: "b", label: "step b", hint: null, state: "now" },
    ]);
  });

  test("a failed or unconfirmed call does not get a completion check", () => {
    expect(
      stepsTimeline(
        [
          { kind: "call", key: "a", line: line("a", "fail") },
          { kind: "call", key: "b", line: line("b", "stop") },
        ],
        (l) => l.key,
      ).map((step) => step.state),
    ).toEqual(["fail", "stop"]);
  });
});

describe("the conversation's glass", () => {
  test("mine is bronze-washed in dark and light, flat; a bubble's rim is a border", () => {
    // One solid surface each (docs/adr/doug-0070-native-chrome.md, §5): mine a step lighter than theirs in dark.
    expect(bubbleGlass("dark", true).base).not.toBe(bubbleGlass("dark", false).base);
    expect(bubbleGlass("light", true).look.solid).toBe("#F8E7C9");
    for (const scheme of ["dark", "light"] as const)
      for (const mine of [true, false]) {
        const g = bubbleGlass(scheme, mine);
        expect(g.base).toMatch(/^#[0-9A-F]{6}$/i);
        expect(Object.values(g.look.rim).join(" ")).not.toMatch(/px|inset/);
      }
  });

  test("mine stands a step lighter than theirs on the dark stage, its words and time still AA", () => {
    // What the glass reads as under the time: the sheen's brightest end over the solid fill.
    const under = (hex: string) =>
      `#${[1, 3, 5]
        .map((i, k) => {
          const end = [210, 216, 222][k] ?? 0;
          return Math.round(Number.parseInt(hex.slice(i, i + 2), 16) * 0.93 + end * 0.07)
            .toString(16)
            .padStart(2, "0");
        })
        .join("")}`;
    const mine = bubbleGlass("dark", true);
    const theirs = bubbleGlass("dark", false);
    expect(contrast(mine.base, "#0A0A0A")).toBeGreaterThan(contrast(theirs.base, "#0A0A0A"));
    expect(contrast("#FAFAFA", under(mine.base))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(mine.stamp ?? "", under(mine.base))).toBeGreaterThanOrEqual(4.5);
    // The light theme keeps its pale green and the theme's own muted time.
    expect(bubbleGlass("light", true).base).toBe("#E6F5CB");
    expect(bubbleGlass("light", true).stamp).toBeNull();
  });

  test("live voice stops only where the server said it is off", () => {
    expect(liveVoiceReady({ state: "ok" })).toBe(true);
    expect(liveVoiceReady(undefined)).toBe(true);
    expect(liveVoiceReady({ state: "off" })).toBe(false);
  });

  test("no bar, pill or bubble of the conversation draws a box shadow or a blur of its own", () => {
    for (const file of [
      "features/chat/ChatTitle.tsx",
      "features/chat/bubble-glass.ts",
      "features/chat/StepsSheet.tsx",
    ]) {
      const text = src(file);
      expect(text).not.toMatch(/boxShadow/);
      expect(text).not.toMatch(/BlurView/);
    }
  });
});

describe("the steps sheet with a long work's plan (the passos mockup)", () => {
  test("done with its check, the step it is on, what comes next, each with what it found", () => {
    expect(
      planTimeline([
        { text: "Li os posts da semana", state: "done", detail: "18 posts em 3 contas" },
        { text: "Montando a planilha", state: "doing", detail: "Planilhas Google" },
        { text: "Te mostrar antes de enviar", state: "todo", detail: null },
      ]),
    ).toEqual([
      { key: "plan-0", label: "Li os posts da semana", hint: "18 posts em 3 contas", state: "done" },
      { key: "plan-1", label: "Montando a planilha", hint: "Planilhas Google", state: "now" },
      { key: "plan-2", label: "Te mostrar antes de enviar", hint: null, state: "next" },
    ]);
  });
});

describe("an agent's options (the grupo mockup's covers)", () => {
  const files = { artifacts: [{ id: "a" }, { id: "b" }, { id: "c" }] };
  const agent = (id: string, at: string, meta: Record<string, unknown> = {}) => ({
    id,
    author: { type: "agent" as const, id: "rosa", name: "Rosa" },
    meta,
    createdAt: at,
  });
  const person = (id: string, at: string) => ({
    id,
    author: { type: "person" as const, id: "ana", name: "Ana" },
    meta: {},
    createdAt: at,
  });

  test("the open offer is the newest agent message offering its files as options nobody answered", () => {
    const offer = { ...files, pick: { artifactId: "b" } };
    expect(openPickOf([person("p1", "1"), agent("m1", "2", offer), agent("m2", "3")])).toBe("m1");
    // A person answered: the offer is closed.
    expect(openPickOf([agent("m1", "2", offer), person("p2", "4")])).toBeNull();
    // One file is no offer.
    expect(openPickOf([agent("m1", "2", { artifacts: [{ id: "a" }], pick: { artifactId: "a" } })])).toBeNull();
    // Several files with no mark are a delivery (a video, its high-quality copy, a contact sheet), not options.
    expect(openPickOf([agent("m1", "2", files)])).toBeNull();
    expect(offersOptions(files)).toBe(false);
    expect(offersOptions(offer)).toBe(true);
    // A mark on a file the reply doesn't carry offers nothing.
    expect(offersOptions({ ...files, pick: { artifactId: "elsewhere" } })).toBe(false);
  });

  test("the marked file, and how many of its files the proof saved in the Drive", () => {
    expect(pickOf({ pick: { artifactId: "b" } })).toBe("b");
    expect(pickOf({})).toBeNull();
    const proof = [
      { kind: "file", ref: "a" },
      { kind: "file", ref: "b" },
      { kind: "file", ref: "b" },
      { kind: "file", ref: "elsewhere" },
      { kind: "task", ref: "c" },
    ];
    expect(savedFilesOf({ ...files, proof })).toBe(2);
    expect(savedFilesOf(files)).toBe(0);
  });
});
