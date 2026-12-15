import {
  type Agent,
  type AgentQuestion,
  inMainTimeline,
  type LiveConsult,
  type LiveRun,
  type Message,
  type MessageCard,
  type MessageConsultation,
  type MessagePin,
  type ReactionCount,
  type RunConsultation,
  type TypingWho,
} from "@talos/client";
import { agentProposalOf, costlyProposalOf, stretchCardOf } from "@talos/client/lib/action-cards";
import {
  type ActivityEntry,
  barEntries,
  type barWords,
  markedPieces,
  markInk,
  waitsForWords,
} from "@talos/client/lib/activity";
import { splitChannelRefs } from "@talos/client/lib/channel-refs";
import type { ChatStyle, ChatTextSize } from "@talos/client/lib/chat-look";
import type { RelayedAnswer } from "@talos/client/lib/consult-group";
import { consultsForLine } from "@talos/client/lib/consult-group";
import { agentsByAnyHandle } from "@talos/client/lib/directory";
import { type GenerationLook, generationLookOf } from "@talos/client/lib/generation-look";
import { loneIdRef, splitIdRefs } from "@talos/client/lib/id-refs";
import { issueWorkOf } from "@talos/client/lib/issues";
import { detailsAt, MENTION, plainLine, type TableAlign, tableAt } from "@talos/client/lib/markdown";
import { messageMediaOf } from "@talos/client/lib/media";
import { parseMessageLink } from "@talos/client/lib/message-links";
import {
  answeredNotices,
  isAgentOnlyNotice,
  isAnsweredNotice,
  isEventLine,
  isTalkerReply,
  type NoticeView,
  noticeOf,
  noticeView,
  settledNotices,
} from "@talos/client/lib/notices";
import { replyOf } from "@talos/client/lib/reply";
import { isRoutineCall, routineReplyOf } from "@talos/client/lib/routines";
import { secretRequestOf } from "@talos/client/lib/secret-requests";
import type { TableColumnKind } from "@talos/client/lib/table";
import { usagePauseCardOf } from "@talos/client/lib/usage-pause";
import { voiceOf } from "@talos/client/lib/voice";
import { type AgentColorName, gradientOf, mentionTone, mixHex } from "@talos/ui/agent/engine";
import { type AnswerDirective, parseAnswerDirective, shownWhileWriting } from "@talos/ui/answer/cards";
import { opensWithBigNumber } from "@talos/ui/markdown";
import type { TFunction } from "i18next";
import { agentLook, previewOf } from "../shared/logic";
import { continuesReply } from "./media";

/**
 * The conversation screen's pure rules: which messages it shows and how they
 * group, what each message carries (cards from `meta`), the working line,
 * reactions, pins, the slash commands and a small Markdown reader.
 */

export function approvalWaitsHere(
  waits: readonly LiveRun[],
  threadId: string | null,
  topIds: ReadonlySet<string>,
  keptBefore: ReadonlySet<string>,
): LiveRun[] {
  return waits.filter((run) => {
    if (keptBefore.has(run.runId)) return false;
    const flat = run.replyInThread === false && run.threadId === run.triggerMessageId;
    return threadId ? !flat && run.threadId === threadId : flat || inMainTimeline(run, topIds);
  });
}

// ── Layout ───────────────────────────────────────────────────────────────────

/** A message row's side inset, its avatar column and the gap to the words (MessageRow, LiveRows, the queue's turn). */
export const MSG_INSET = 16;
/** The redesign's face beside a reply (the mockups' `.bav.sm`): a 24-point tile, its words 10 after it. */
export const MSG_AVATAR = 24;
export const MSG_GAP = 10;
/** Where a message's words start: event lines, receipts and what hangs under a message line up there. */
export const MSG_TEXT = MSG_INSET + MSG_AVATAR + MSG_GAP;
/** A `bubbles` row's own padding at its start (`lookRows.bubblesRow`), symmetric with `BUBBLES_EDGE`. */
export const BUBBLES_INSET = 16;
/** The face beside a bubble: smaller than a plain row's, so the bubbles keep the width (people asked for less face). */
export const BUBBLES_FACE = 24;
/** The gap from a bubble's face to the bubble (`lookRows.bubblesRow`'s gap). */
export const BUBBLES_GAP = 10;
/** The room a conversation leaves at the edge of the screen, and at the other end of someone else's bubble (`lookRows.bubblesRow`). */
export const BUBBLES_EDGE = 16;
export const BUBBLES_END = 44;

/** How far a row's body stands in from the conversation's edges, at each end. */
export const ROW_BODY_INSET: Record<ChatStyle, { left: number; right: number }> = {
  left: { left: MSG_TEXT, right: 16 },
  comfortable: { left: MSG_TEXT, right: 16 },
  bubbles: { left: BUBBLES_INSET + BUBBLES_FACE + BUBBLES_GAP, right: BUBBLES_END },
  compact: { left: 74, right: 12 },
};

interface InsetLook {
  style: ChatStyle;
  /** `RowLook.faces`: false in a DM whose sides say who spoke. */
  faces: boolean;
}

/** `ROW_BODY_INSET` in a look: a row with no face starts its body at its own padding. */
export function rowBodyInset({ style, faces }: InsetLook) {
  const inset = ROW_BODY_INSET[style];
  return faces ? inset : { ...inset, left: style === "bubbles" ? BUBBLES_INSET : MSG_INSET };
}

/**
 * Where a quiet row starts (an event pill, a receipt's line, a stopped task, the browser's card): on the messages'
 * words, or where the rows show no face, at their bodies' start, as the web's `--thread-indent`.
 */
export const quietInset = (look: InsetLook) => (look.faces ? MSG_TEXT : rowBodyInset(look).left);

/**
 * A message's words per Tamanho do texto (`textSize`, packages/client/src/lib/chat-look.ts), in points, both systems
 * alike. The system's own text size (Dynamic Type, Android's font scale) multiplies them, up to `CHAT_TEXT_MAX_SCALE`.
 * `md`, the default, is the redesign's conversation (docs/adr/doug-0057-redesign-vidro-celular.md: 15.5 on 24, the
 * mockups' `.say`); the steps around it go two points each way, lines about 1.55 times the size.
 */
export const CHAT_TEXT: Record<ChatTextSize, { fontSize: number; lineHeight: number }> = {
  xs: { fontSize: 11.5, lineHeight: 18 },
  sm: { fontSize: 13.5, lineHeight: 21 },
  md: { fontSize: 15.5, lineHeight: 24 },
  lg: { fontSize: 17.5, lineHeight: 27 },
  xl: { fontSize: 19.5, lineHeight: 30 },
};
/**
 * How far the system's text size may grow a message's words and the name over them: every Android scale (up to 2) and
 * iOS's larger sizes up to its second accessibility one. Past it a row's column holds a word or two a line.
 */
export const CHAT_TEXT_MAX_SCALE = 2;
export type ChatText = (typeof CHAT_TEXT)[ChatTextSize];
/** The name over the words: a step under them, on a line that holds it (16 on 22 at the default). */
export const chatNameOf = (text: ChatText) => ({
  fontSize: text.fontSize - 1,
  lineHeight: text.lineHeight - 2,
});
/** The time beside the name, on its line: small and quiet (the mockups' 11.5 at the default), never under 10. */
export const chatTimeOf = (text: ChatText) => ({
  fontSize: Math.max(10, text.fontSize - 4),
  lineHeight: text.lineHeight - 2,
});
/** Code, inline or in its card: the mono face runs wide, so two points under the words (15 on 23 at the default). */
export const chatCodeOf = (text: ChatText) => ({
  fontSize: text.fontSize - 2,
  lineHeight: text.lineHeight - 1,
});
/**
 * A table's cell: its own variant's size moved by as many points as the step moves the words, so the default table
 * keeps its size and a larger step grows it with the words around it.
 */
export const chatCellOf = (cell: { fontSize?: number; lineHeight?: number }, text: ChatText) => {
  const by = text.fontSize - CHAT_TEXT.md.fontSize;
  return {
    fontSize: (cell.fontSize ?? text.fontSize) + by,
    lineHeight: (cell.lineHeight ?? text.lineHeight) + Math.round(by * 1.4),
  };
};

/**
 * A row in the list, `gap` under what shows above it. Its plate (a mention, a press) reaches past its content, and it
 * gives that room back, so the next row counts from what shows too.
 */
export const rowFrame = (block: number, gap: number) => ({
  paddingVertical: block,
  marginTop: gap - block,
  marginBottom: -block,
});

// ── Timeline ─────────────────────────────────────────────────────────────────

export const byTime = (a: Pick<Message, "createdAt" | "id">, b: Pick<Message, "createdAt" | "id">) =>
  a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt < b.createdAt ? -1 : 1;

/** Top-level messages plus loaded thread replies (agents answer inside the thread of the message that called them). */
export function mergeTimeline(topLevel: Message[], threads: (Message[] | undefined)[]): Message[] {
  const seen = new Map<string, Message>();
  for (const m of topLevel) seen.set(m.id, m);
  for (const list of threads) for (const m of list ?? []) seen.set(m.id, m);
  return [...seen.values()].sort(byTime);
}

export const GROUP_WINDOW_MS = 5 * 60_000;

/** Same author again within 5 minutes, nothing special in between: the row drops its name and avatar. */
export function groupsWith(prev: Pick<Message, "author" | "createdAt"> | null | undefined, m: Message) {
  if (!prev) return false;
  const gap = new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime();
  return prev.author.type === m.author.type && prev.author.id === m.author.id && gap >= 0 && gap < GROUP_WINDOW_MS;
}

const dayKey = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

export type ChatRow =
  | { kind: "day"; key: string; iso: string }
  | {
      kind: "message";
      key: string;
      message: Message;
      grouped: boolean;
      /** The next row groups under this one (with `grouped`, its place in the run: `runPosition`). */
      continued?: boolean;
      /** The message it groups under (what hangs under that one ends the run: `runAround`). */
      above?: Message;
      /** Another agent's words it passes on (`relayedAnswers`): quoted at its top, their own row folded away. */
      relay?: RelayedAnswer<Message>;
      /** A consulted agent's words no message of its asker quotes: its question's pair row in their place. */
      standIn?: RunConsultation;
    };

/** A row's key: an optimistic message keeps it when the server copy (same `clientId`) replaces it. */
export const messageKey = (m: Pick<Message, "id" | "clientId">) => (m.clientId ? `c:${m.clientId}` : m.id);

/** A message that stands on its own (cards, consultations): nothing groups under it and it never groups. */
export function standsAlone(m: Message) {
  const meta = m.meta ?? {};
  return Boolean(
    meta.approvalId ||
      meta.missionPlan ||
      meta.missionReview ||
      meta.missionDecision ||
      meta.missionSetup ||
      meta.missionStart ||
      meta.missionLink ||
      meta.threadStart ||
      meta.issueWork ||
      meta.issueTaken ||
      questionOf(meta) ||
      secretRequestOf(meta) ||
      consultationsOf(meta).length > 0 ||
      routineReplyOf(m) ||
      isEventLine(meta),
  );
}

/** An approval's card with no words of its own, right after its agent's own words (that agent, minutes apart). */
export function cardUnderWords(prev: Message | null, m: Message): boolean {
  return Boolean(
    prev &&
      m.meta?.approvalId &&
      !(m.body ?? "").trim() &&
      m.author.type === "agent" &&
      !standsAlone(prev) &&
      groupsWith(prev, m),
  );
}

/**
 * Day dividers and messages, oldest first (the list draws them newest at the bottom). What a routine
 * found, told by its agent, stands alone with its own header; the report it answers folds into it, and a
 * routine's call written as its creator is left out, like the web's `buildTimeline`. The sticker or GIF an agent
 * adds right after its own reply (ADR 0091) always groups under that reply, whatever the reply carries.
 */
export function buildRows(messages: Message[], hidden: (m: Message) => boolean = () => false): ChatRow[] {
  const rows: ChatRow[] = [];
  let lastDay = "";
  let prev: Message | null = null;
  const answered = answeredNotices(messages);
  // A return's line (the dock holds it), a mention its message's own line explains.
  const settled = settledNotices(messages);
  for (const m of [...messages].sort(byTime)) {
    if (
      hidden(m) ||
      settled.has(m.id) ||
      isRoutineCall(m) ||
      isAnsweredNotice(m, answered) ||
      isAgentOnlyNotice(m.meta)
    )
      continue;
    const day = dayKey(m.createdAt);
    if (day !== lastDay) {
      rows.push({ kind: "day", key: `day-${day}`, iso: m.createdAt });
      lastDay = day;
      prev = null;
    }
    // A fast reply while its task works keeps its header ("enquanto trabalha"), and a reply to a message starts its
    // own block under its quote, as on the web. An approval's card with no words of its own, right after its agent's
    // words, sits under them in their column (the mockups' card under "Só preciso de um ok seu:"); nothing groups under
    // a card.
    const grouped =
      !replyOf(m.meta) &&
      (continuesReply(prev, m) ||
        cardUnderWords(prev, m) ||
        (!standsAlone(m) && !(prev && standsAlone(prev)) && !isTalkerReply(m.meta) && groupsWith(prev, m)));
    const last = rows.at(-1);
    const above = grouped && last?.kind === "message" ? last : undefined;
    if (above) above.continued = true;
    rows.push({ kind: "message", key: messageKey(m), message: m, grouped, ...(above && { above: above.message }) });
    prev = m;
  }
  return rows;
}

/** The same fields holding the same values (each by reference). */
function shallowSame(a: object, b: object): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => (a as Record<string, unknown>)[k] === (b as Record<string, unknown>)[k]);
}

/**
 * `next` with each row that holds the same as the row under its key in `prev` swapped for that very row, and `prev`
 * itself when every row is: a list that compares its items by reference (Legend List) redraws only the rows that
 * changed, not every row each time the conversation's rows are rebuilt (a message arriving, an agent's run event).
 */
export function keepSameRows<T extends { key: string }>(prev: readonly T[], next: readonly T[]): readonly T[] {
  if (prev.length === 0) return next;
  const byKey = new Map(prev.map((r) => [r.key, r]));
  let changed = prev.length !== next.length;
  const out = next.map((r, i) => {
    const was = byKey.get(r.key);
    const kept = was !== undefined && shallowSame(was, r) ? was : r;
    if (kept !== prev[i]) changed = true;
    return kept;
  });
  return changed ? out : prev;
}

/** `prev` when `next` holds the same items in the same order (each by reference), else `next`: memos over it keep. */
export function sameItems<T>(prev: readonly T[], next: readonly T[]): readonly T[] {
  return prev.length === next.length && next.every((x, i) => x === prev[i]) ? prev : next;
}

// ── Automatic lines ──────────────────────────────────────────────────────────

/**
 * One quiet line instead of a voice (the web's `ChatNotices`): what reached an agent's conversation, as the shared
 * `noticeView` words it ("Rotina «X» entregou um relatório" while nobody answered it yet, "Infra respondeu"), with
 * what "Show" opens. A talker reply is never one: it shows as the agent's message (`noticeOf` leaves it out).
 */
export interface EventLineView extends NoticeView {
  kind: "notice";
  icon: "clock" | "agent" | "chat" | "check" | "bell" | "info" | "routines";
}

const NOTICE_ICON: Record<string, EventLineView["icon"]> = {
  routine_handoff: "routines",
  consult_reply: "agent",
  agent_note: "chat",
  wait_result: "check",
  wake_skipped: "info",
};

export function eventLineOf(
  m: Pick<Message, "body" | "meta">,
  names: { author: string; agentByHandle: (handle: string) => string | null },
): EventLineView | null {
  const view = noticeView(m, names);
  const kind = noticeOf(m.meta)?.kind ?? "";
  return view ? { ...view, kind: "notice", icon: NOTICE_ICON[kind] ?? "bell" } : null;
}

// ── What a message carries ───────────────────────────────────────────────────

const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown) => (typeof v === "string" ? v : "");

export const approvalIdOf = (meta: Message["meta"]) => str(meta?.approvalId) || null;

const STATUSES = new Set(["answered", "expired", "failed"]);

/** `meta.consulted`: the agents it asked before answering (bad entries left out). */
export function consultationsOf(meta: Message["meta"]): MessageConsultation[] {
  const list = meta?.consulted;
  if (!Array.isArray(list)) return [];
  return list.flatMap((v): MessageConsultation[] => {
    const o = obj(v);
    if (!o || !str(o.agentId)) return [];
    const raw = str(o.status);
    const status = (STATUSES.has(raw) ? raw : "failed") as MessageConsultation["status"];
    const answer = status === "answered" && str(o.answer).trim() ? str(o.answer) : null;
    return [
      {
        agentId: str(o.agentId),
        consultationId: str(o.consultationId) || `${str(o.agentId)}:${status}`,
        status: status === "answered" && !answer ? "failed" : status,
        question: str(o.question),
        answer,
      },
    ];
  });
}

/** `meta.missionReview` / `missionDecision` / `missionDelivery`: the card's id and mission. */
export function missionCardRef(
  meta: Message["meta"],
  key: "missionDecision" | "missionReview" | "missionDelivery",
): { id: string; missionId: string } | null {
  const p = obj(meta?.[key]);
  return p && str(p.id) && str(p.missionId) ? { id: str(p.id), missionId: str(p.missionId) } : null;
}

/** `meta.missionPlan`: the plan card (Começar / Mudar algo). */
export function missionPlanOf(meta: Message["meta"]): { missionId: string; title: string; goal: string } | null {
  const p = obj(meta?.missionPlan);
  return p && str(p.missionId) ? { missionId: str(p.missionId), title: str(p.title), goal: str(p.goal) } : null;
}

/** `meta.missionLink`: the mission an agent's reply proposed, whose thread lives elsewhere. */
export function missionLinkOf(meta: Message["meta"]): { missionId: string; threadId: string } | null {
  const p = obj(meta?.missionLink);
  return p && str(p.missionId) && str(p.threadId) ? { missionId: str(p.missionId), threadId: str(p.threadId) } : null;
}

/** `meta.work`: how many tools the run used (its saved tool block shows only when it used some). */
export function workStepsOf(meta: Message["meta"]): number | null {
  const w = obj(meta?.work);
  return w && typeof w.steps === "number" && w.steps > 0 ? w.steps : null;
}

/** `meta.artifacts`: the files on a message. */
function withLook(ref: unknown): { generation?: GenerationLook } {
  const generation = generationLookOf(ref);
  return generation ? { generation } : {};
}

export function artifactsOf(meta: Message["meta"]): {
  id: string;
  version?: number;
  title: string;
  deleted: boolean;
  width?: number;
  height?: number;
  generation?: GenerationLook;
}[] {
  const list = meta?.artifacts;
  if (!Array.isArray(list)) return [];
  return list.flatMap((r) => {
    const o = obj(r);
    if (!o || !str(o.id)) return [];
    return [
      {
        id: str(o.id),
        ...(typeof o.version === "number" ? { version: o.version } : {}),
        title: str(o.title),
        deleted: o.deleted === true,
        // A picture's size (when the server read it): its box has its shape before it loads.
        ...(typeof o.width === "number" && typeof o.height === "number" ? { width: o.width, height: o.height } : {}),
        // A generated picture: its frame from the first frame (ADR doug-0011).
        ...withLook(o),
      },
    ];
  });
}

/** `meta.question`: an agent's question (`ask_user`), with its choices and, once answered, the answer. */
export function questionOf(meta: Message["meta"]): AgentQuestion | null {
  const q = obj(meta?.question);
  if (!q || !str(q.id) || !str(q.text) || !str(q.agentId)) return null;
  const choices = Array.isArray(q.choices) ? q.choices.filter((c): c is string => typeof c === "string" && !!c) : [];
  return {
    id: str(q.id),
    agentId: str(q.agentId),
    channelId: str(q.channelId),
    threadId: str(q.threadId) || null,
    messageId: str(q.messageId) || null,
    text: str(q.text),
    choices: choices.length > 0 ? choices : null,
    status: q.status === "answered" ? "answered" : "open",
    answer: str(q.answer) || null,
    answeredByUserId: str(q.answeredByUserId) || null,
    answeredAt: str(q.answeredAt) || null,
    ...(str(q.requestedForUserId) ? { requestedForUserId: str(q.requestedForUserId) } : {}),
    ...(q.withdrawn === true ? { withdrawn: true as const } : {}),
    ...(q.dismissed === true ? { dismissed: true as const } : {}),
  };
}

/** A message the person never needs to read as text (the card says it all; a question's card repeats it). */
export const hidesBody = (m: Message) =>
  Boolean(
    approvalIdOf(m.meta) ||
      secretRequestOf(m.meta) ||
      agentProposalOf(m.meta) ||
      stretchCardOf(m.meta) ||
      costlyProposalOf(m.meta) ||
      usagePauseCardOf(m.meta) ||
      m.meta?.missionStart ||
      m.meta?.threadStart ||
      m.meta?.issueWork ||
      m.meta?.browserHandoff ||
      m.meta?.missionSetup ||
      // A voice message shows only what was typed beside it as text; its words are the player's.
      (voiceOf(m.meta) && !voiceOf(m.meta)?.text) ||
      questionOf(m.meta)?.text.trim() === m.body.trim(),
  );

// ── Live work ────────────────────────────────────────────────────────────────

/**
 * Who shows in the working line, as on the web's bar (`barEntries`): agents
 * asking another agent, then agents at work, one entry per agent even when it
 * has two runs (a provisional "thinking" row and the real run, or two tasks at
 * once), then the people typing or recording a voice message.
 */
export function workingEntries(
  runs: LiveRun[],
  consults: LiveConsult[],
  agentName: (id: string) => string,
  typing: TypingWho[] = [],
  personName: (id: string) => string | undefined = () => undefined,
): ActivityEntry[] {
  return barEntries(runs, typing, agentName, personName, consults);
}

/**
 * On mobile the working line sits inline right under the asking reply's pill (`ConsultPairRow`), so any asking
 * consultation or note whose pill is already near the end stays out of this line. Answered notes ("terminou…") and
 * asks scrolled farther up remain so the conversation never loses sign of them.
 */
export function mobileLineConsults<T extends Pick<LiveConsult, "runId" | "kind" | "status">>(
  consults: readonly T[],
  nearEnd: ReadonlySet<string>,
): T[] {
  return [
    ...consultsForLine(
      consults.filter((x) => x.kind !== "note" || x.status === "asking"),
      nearEnd,
    ),
    ...consults.filter((x) => x.kind === "note" && x.status !== "asking"),
  ];
}

/**
 * Still working (thinking, queued, running a tool or writing): what "Parar" stops, right away, also while
 * the words arrive. A guessed "pensando…" has no run to stop yet.
 */
export const stoppableInLine = (runs: LiveRun[]) =>
  runs.filter((r) => !r.provisional && (r.status === "thinking" || r.status === "queued" || r.status === "running"));

/**
 * What the line above the composer stops with its own "Parar" (the working line, or the requests' line while it
 * takes its place): the runs I may stop of the one agent at work here. With several, the line can't say whose (the
 * box's own stop stops them all).
 */
export function lineStops(entries: ActivityEntry[], runs: LiveRun[], canStop: (run: LiveRun) => boolean): LiveRun[] {
  const agents = entries.filter((e) => e.type === "agent");
  const solo = agents.length === 1 ? agents[0] : undefined;
  return solo ? stoppableInLine(runs).filter((r) => r.agentId === solo.id && canStop(r)) : [];
}

/**
 * The runs of one agent at work here at once (docs/adr/doug-0038-parallel-work.md: a separate request starts beside
 * a long task, up to three). A guess before its run has no run of its own yet, so it isn't counted.
 */
export const agentRunsAtWork = (runs: LiveRun[], agentId: string) =>
  runs.filter(
    (r) =>
      r.agentId === agentId &&
      !r.provisional &&
      (r.status === "thinking" || r.status === "queued" || r.status === "running"),
  );

/**
 * The one agent the working line speaks for: its run, for its step and its time. None with several agents (a question
 * it asks keeps its phrase in the line), nor with one agent on two things at once (doug-0038): the line can't say
 * whose step or time, so it says how many (`soloRunCount`), as the web's activity bar leaves them out.
 */
export function awayRun(entries: ActivityEntry[], runs: LiveRun[]): LiveRun | undefined {
  const agents = entries.filter((e) => e.type === "agent");
  const solo = agents.length === 1 ? agents[0] : undefined;
  if (!solo || agentRunsAtWork(runs, solo.id).length > 1) return undefined;
  return runs.find((r) => r.agentId === solo.id && r.status !== "failed");
}

/** How many things the one agent at work here does at once (0 with several agents or none). */
export function soloRunCount(entries: ActivityEntry[], runs: LiveRun[]): number {
  const agents = entries.filter((e) => e.type === "agent");
  const solo = agents.length === 1 ? agents[0] : undefined;
  return solo ? agentRunsAtWork(runs, solo.id).length : 0;
}

/**
 * Whether one "Parar" covers two runs of one agent (doug-0038): a tap then asks which, each choice stopping its own
 * run, never both by surprise. Several agents with one run each stop together, as before.
 */
export function stopNeedsChoice(runs: Pick<LiveRun, "agentId">[]): boolean {
  return new Set(runs.map((r) => r.agentId)).size < runs.length;
}

/**
 * What a run was asked, to tell two runs of one agent apart when stopping one: the message that started it, on one
 * line and short. Null when this conversation doesn't have it.
 */
export function runRequest(
  run: Pick<LiveRun, "triggerMessageId">,
  messages: Pick<Message, "id" | "body">[],
  max = 48,
): string | null {
  const id = run.triggerMessageId;
  const body = id ? messages.find((m) => m.id === id)?.body : undefined;
  const text = body ? plainLine(body, max * 2) : "";
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * Who may press "Parar" (the web's `useStopRun`): admins, the agent's owner,
 * or the person whose message started the run. The server checks it again.
 */
export function mayStopRun(
  run: Pick<LiveRun, "agentId" | "threadId" | "triggerMessageId">,
  who: { meId: string | null; manageAgents: boolean; agentOwnerId: string | null | undefined; messages: Message[] },
): boolean {
  if (who.manageAgents) return true;
  if (!who.meId) return false;
  if (who.agentOwnerId === who.meId) return true;
  const rootId = run.triggerMessageId ?? run.threadId;
  const root = who.messages.find((m) => m.id === rootId);
  return root?.author.type === "person" && root.author.id === who.meId;
}

/** Names in a sentence: in ink, or with the agent's face (shared with the web's `WorkingLine`). */
export const markName = markInk;

/**
 * Whether a return's words fit whole beside its sentence on the dock's line (widths in points, as laid out): they show
 * whole or not at all, never cut.
 */
export const aboutFits = (room: number, sentence: number, about: number) =>
  room > 0 && sentence > 0 && about > 0 && sentence + about <= room + 0.5;

/** A marked sentence split into plain and bold (name) pieces; a faced name carries its agent's id. */
export const markedParts = markedPieces;

/** How wide the working line's pieces that can end in "…" drew their text (`onTextLayout`). */
export interface LineDrawn {
  agents?: number;
  typers?: number;
  recorders?: number;
}

/** A piece only narrows: kept to what it drew, it can't draw wider, and a narrower room cuts it again. */
export const narrowDrawn = (drawn: LineDrawn, part: keyof LineDrawn, width: number): LineDrawn =>
  (drawn[part] ?? Number.POSITIVE_INFINITY) <= width ? drawn : { ...drawn, [part]: width };

/** Narrower than this, the agents' words cut short are a sliver ("A", "Th…"). */
export const AGENT_WORDS_MIN = 40;

/**
 * The widths the working line's pieces keep (whole points) while someone types or records: iOS keeps a cut text's
 * whole box, a gap before what follows, so each keeps to what it drew and the next piece comes right after its "…".
 * `agents: null` drops the agents' words, their " · " with them, when they'd be a sliver: who types keeps the room,
 * as on the web. Alone, the agents' words keep the line as it is (nothing follows them).
 */
export function lineFit(
  drawn: LineDrawn,
  someoneTypes: boolean,
): { agents?: number | null; typers?: number; recorders?: number } {
  if (!someoneTypes) return {};
  const whole = (width?: number) => (width === undefined ? undefined : Math.ceil(width));
  const sliver = drawn.agents !== undefined && drawn.agents < AGENT_WORDS_MIN;
  return {
    agents: sliver ? null : whole(drawn.agents),
    typers: whole(drawn.typers),
    recorders: whole(drawn.recorders),
  };
}

/** The working line's words in the pieces that give way in turn (`barWords`). */
export type LineWords = ReturnType<typeof barWords>;

/** How long the working line's phrase takes to turn (the web's `.ac-turn`). */
export const PHRASE_FADE_MS = 420;

/**
 * The working line's phrase as it turns, as on the web (TurnText): the one shown and the one leaving, the only two
 * drawn. `n` counts the turns: the phrase shown is the `n`th, the one leaving the one before it.
 */
export interface PhraseTurn {
  now: LineWords;
  was: LineWords | null;
  n: number;
  /** When the phrase shown came. */
  since: number;
}

/**
 * The phrase once the line's words are `words`, at `at`: new words turn it, the phrase shown leaving as they come in.
 * A phrase stays a whole crossfade first, so it has come all the way in before it leaves (it never flashes back to
 * full on its way out) and the one before it has gone; until then `wait` says how long, and the newest words come
 * when it ends (any in between never show).
 */
export function turnPhrase(shown: PhraseTurn, words: LineWords, at: number): { shown: PhraseTurn; wait: number } {
  if (words.join("") === shown.now.join("")) return { shown, wait: 0 };
  const wait = shown.since + PHRASE_FADE_MS - at;
  if (wait > 0) return { shown, wait };
  return { shown: { now: words, was: shown.now, n: shown.n + 1, since: at }, wait: 0 };
}

/**
 * The phrase still leaving at `at`: none under Reduce Motion, and none once its crossfade is over. A phrase that left
 * while Reduce Motion was on, or long ago, must not mount again when Reduce Motion is turned off: it would start whole,
 * over the phrase shown.
 */
export const leavingWords = (shown: PhraseTurn, reduced: boolean, at: number): LineWords | null =>
  !reduced && shown.was && at - shown.since < PHRASE_FADE_MS ? shown.was : null;

// ── Reactions ────────────────────────────────────────────────────────────────

/** The quick row in the long-press sheet. */
export const QUICK_REACTIONS = ["👍", "❤️", "😂", "🎉", "🙌", "👀"] as const;

/** `+1` / `-1` are stored by name (feedback to the agent); the pills show the emoji. */
const NAMED: Record<string, string> = { "+1": "👍", "-1": "👎" };
export const reactionEmoji = (reaction: string) => NAMED[reaction] ?? reaction;

/** What to send for an emoji: 👍 and 👎 go by name. */
export const reactionName = (emoji: string) => Object.entries(NAMED).find(([, e]) => e === emoji)?.[0] ?? emoji;

export interface ReactionPill {
  reaction: string;
  emoji: string;
  /** People who reacted (the count on the pill). */
  people: number;
  /** Agents who reacted (their faces on the pill). */
  agentIds: string[];
  mine: boolean;
}

/** People's pills show a count (mine outlined); an agent's reaction shows its face. */
export function reactionPills(reactions: ReactionCount[] | undefined, meId: string | null): ReactionPill[] {
  return (reactions ?? [])
    .map((r) => ({
      reaction: r.reaction,
      emoji: reactionEmoji(r.reaction),
      people: r.userIds.length,
      agentIds: r.agentIds ?? [],
      mine: meId ? r.userIds.includes(meId) : false,
    }))
    .filter((p) => p.people > 0 || p.agentIds.length > 0);
}

/**
 * My own bubble in this conversation: the brand's lime, never an agent's or the workspace's color (that made every
 * bubble blue, "sky" being the old engine's default agent color). `light` is the lime's wash with a lime rim (the
 * site's `--own-bubble`), `strong` the green itself with its own ink. `ink` null: the theme's words.
 */
export function ownBubble(
  tone: "light" | "strong",
  c: { bubble: string; bubbleEdge: string; green: string; greenInk: string },
): { fill: string; edge: string; ink: string | null } {
  return tone === "strong"
    ? { fill: c.green, edge: c.green, ink: c.greenInk }
    : { fill: c.bubble, edge: c.bubbleEdge, ink: null };
}

/** My bubble: a tint of the deep end of the color on the page (stronger on a dark page), or the color a step darker. */
export function bubbleFill(color: AgentColorName, tone: "light" | "strong", page: string, dark: boolean) {
  const deep = gradientOf(color)[1];
  return tone === "strong" ? mixHex(deep, "#000000", 0.18) : mixHex(page, deep, dark ? 0.3 : 0.2);
}

/**
 * A name's color in the bubbles: the deep end on a light page, the bright end on a dark one, each a step toward the
 * ink because amber, teal and an agent's own lighter colors are under AA on the bubble.
 */
export const nameInk = (color: AgentColorName, dark: boolean) => {
  const [top, deep] = gradientOf(color);
  return dark ? mixHex(top, "#ffffff", 0.15) : mixHex(deep, "#000000", 0.35);
};

/** What my row shows under its bubble (`MessageRow`'s foot, files and cards): it ends a run's look (`runAround`). */
export const hangsUnder = (
  m: Message,
  thread: boolean,
  reactions: ReactionCount[] | undefined,
  meId: string | null,
): boolean =>
  Boolean(m.local) ||
  thread ||
  Boolean(m.meta?.missionStart) ||
  reactionPills(reactions ?? m.reactions, meId).length > 0 ||
  artifactsOf(m.meta).length > 0 ||
  Boolean(messageMediaOf(m.meta)) ||
  Boolean(issueWorkOf(m.meta));

// ── Pins ─────────────────────────────────────────────────────────────────────

/** "Fixadas": one entry per message, the latest pin first (the server's order, kept even if events raced). */
export function orderPins(pins: MessagePin[]): MessagePin[] {
  const latest = new Map<string, MessagePin>();
  for (const p of pins) {
    const had = latest.get(p.messageId);
    if (!had || had.pinnedAt < p.pinnedAt) latest.set(p.messageId, p);
  }
  return [...latest.values()].sort((a, b) =>
    a.pinnedAt === b.pinnedAt
      ? b.message.createdAt.localeCompare(a.message.createdAt)
      : b.pinnedAt.localeCompare(a.pinnedAt),
  );
}

/**
 * Tapping a pin: go to it here when it lives in this timeline (this thread, or the main one), else open where it
 * lives (its thread, or the conversation's main timeline from a thread) at it.
 */
export function pinTarget(
  pin: Pick<MessagePin, "messageId" | "threadId">,
  threadId: string | null,
): { kind: "here"; messageId: string } | { kind: "open"; threadId: string | null; messageId: string } {
  const here = threadId ? pin.threadId === threadId || pin.messageId === threadId : !pin.threadId;
  return here
    ? { kind: "here", messageId: pin.messageId }
    : { kind: "open", threadId: pin.threadId, messageId: pin.messageId };
}

// ── Composer ─────────────────────────────────────────────────────────────────

/** Slash commands (English identifiers in every language). */
export const SLASH_COMMANDS = [
  "mission",
  "summary",
  "remind",
  "plan",
  "pause",
  "resume",
  "stop",
  "compact",
  "autocompact",
  "context",
  "skill",
  "reload-skills",
  "reload-plugins",
  "fast",
  "mcp",
  "watch",
  "model",
  "effort",
  "clear",
  "new",
  "nova",
  "side",
  "btw",
  "usage",
  "usage-limits",
  "cost",
  "goal",
  "bug",
  "feedback",
] as const;
export type SlashCommand = (typeof SLASH_COMMANDS)[number];

export function parseSlash(text: string): { command: SlashCommand; arg: string } | null {
  const m = /^\/([a-z][a-z-]*)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return null;
  const command = m[1] as SlashCommand;
  if (!SLASH_COMMANDS.includes(command)) return null;
  return { command, arg: (m[2] ?? "").trim() };
}

/** The title of a new thread from the message it starts at: its first words. */
export function threadTitleFrom(body: string, words = 6) {
  const text = previewOf(body);
  const cut = text.split(" ").slice(0, words).join(" ");
  return cut.replace(/[.,:;!?]+$/, "");
}

/** Faces of a thread link: distinct people and agents who wrote, up to `max`. */
export function threadFaces<T extends { type: string; id: string | null }>(participants: T[], max = 2): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const p of participants) {
    if (!p.id) continue;
    const k = `${p.type}:${p.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
    if (out.length === max) break;
  }
  return out;
}

// ── Markdown (what agents write) ─────────────────────────────────────────────

export type Inline =
  | { kind: "text" | "bold" | "italic" | "code" | "mention"; text: string }
  | { kind: "link"; text: string; href: string }
  /** An internal id (`splitIdRefs`, `code` when alone in a code span): the pill of what it names, or its text as written. */
  | { kind: "id"; text: string; id: string; code?: true }
  /** `#name` (`name` lower case): a channel link when it means a channel the viewer sees, else its text. */
  | { kind: "channel"; text: string; name: string };
export type Block =
  | { kind: "paragraph"; inline: Inline[] }
  | { kind: "heading"; inline: Inline[] }
  | { kind: "bullet"; inline: Inline[]; ordinal: string | null }
  | { kind: "quote"; inline: Inline[] }
  | { kind: "code"; lang: string; text: string }
  | { kind: "table"; header: Inline[][]; rows: Inline[][][]; align: TableAlign[] }
  /** Closed until tapped (the shared `detailsAt`, ADR 0147): `body` is Markdown of its own. */
  | { kind: "details"; summary: Inline[]; body: string }
  /** A line of its own `::card[…]`, `::map[…]` or `::images[…]` (docs/adr/doug-0054-rich-answers.md): what a search found. */
  | { kind: "answer"; directive: AnswerDirective }
  | { kind: "divider" };

/**
 * The room above a message's block by what it follows, the web's `.md--message` rhythm: 12 between blocks, a list's
 * items 6 apart and 8 under the sentence that opens them, a heading 20 under what it ends and 4 over what it opens.
 */
export const TEXT_RHYTHM = { block: 12, item: 6, intoList: 8, heading: 20, underHeading: 4 } as const;

/** `TEXT_RHYTHM` above a block of `kind` coming after one of `prev` (none: the text's first, nothing above it). */
export function blockGap(prev: Block["kind"] | undefined, kind: Block["kind"]): number {
  if (prev === undefined) return 0;
  if (kind === "heading") return TEXT_RHYTHM.heading;
  if (prev === "heading") return TEXT_RHYTHM.underHeading;
  if (kind === "bullet") return prev === "bullet" ? TEXT_RHYTHM.item : TEXT_RHYTHM.intoList;
  return TEXT_RHYTHM.block;
}

/** Widest a table's column gets at the default text size: a longer cell wraps inside it, at its words. */
export const TABLE_COL_MAX = 280;
/** Narrowest a column gets: a column that only counts the rows ("#") is about this wide. */
export const TABLE_COL_MIN = 32;
/** Points per letter of a column's first guess, until its cells have been measured as drawn. */
const TABLE_GUESS_PER_CHAR = 8.6;
/** A cell's horizontal padding (both sides), in the guess. */
const TABLE_CELL_PAD = 24;

const cellChars = (cell: Inline[]) => cell.reduce((n, s) => n + s.text.length, 0);

/**
 * Each column's width in a chat table: as wide as its widest cell as drawn (`drawn`, measured on a copy that never
 * wraps), a guess by letters until then, between the min and the max. The max grows with the person's text size
 * (up to twice), so a larger text still fits a few words per line. A point more than measured: rounding never wraps
 * a short cell that fits.
 */
export function tableColumnWidths(
  header: Inline[][],
  rows: Inline[][][],
  drawn: Readonly<Record<number, number>>,
  fontScale = 1,
): number[] {
  const scale = Math.min(2, Math.max(1, fontScale));
  const max = TABLE_COL_MAX * scale;
  return header.map((h, col) => {
    const guess =
      Math.max(cellChars(h), ...rows.map((r) => cellChars(r[col] ?? []))) * TABLE_GUESS_PER_CHAR * scale +
      TABLE_CELL_PAD;
    const natural = drawn[col] ?? guess;
    return Math.min(max, Math.max(TABLE_COL_MIN, Math.ceil(natural) + 1));
  });
}

/** A text column's narrowest, at the default text size, before a table too wide for its box scrolls. */
export const TABLE_TEXT_MIN = 120;
/** A link column's widest at the default text size (its site's name cut at its end past it), and its narrowest. */
export const TABLE_LINK_MAX = 176;
export const TABLE_LINK_MIN = 112;

/** `extra` points shared among `columns` in proportion to their widths, whole points, the last one taking what's left. */
function spread(widths: number[], columns: readonly number[], extra: number) {
  const base = columns.reduce((sum, i) => sum + (widths[i] ?? 0), 0);
  let left = extra;
  columns.forEach((i, at) => {
    const share = at === columns.length - 1 ? left : Math.floor((extra * (widths[i] ?? 0)) / Math.max(1, base));
    widths[i] = (widths[i] ?? 0) + share;
    left -= share;
  });
}

/**
 * A table's columns fitted to its box (`frame`): each column starts as wide as it was drawn (`natural`, from
 * `tableColumnWidths`), a link column at most `TABLE_LINK_MAX`. With room to spare, the text columns take it (every
 * column but a count when none holds text), so the rows run the box's whole width. Too wide, the text columns give
 * way first, their words wrapping down to `TABLE_TEXT_MIN`, then the links, cut at their end down to `TABLE_LINK_MIN`;
 * numbers, counts and short words never wrap. Only a table that still can't fit `scrolls`. The floors grow with the
 * person's text size, as the columns' widest does. No box yet (0): the drawn widths.
 */
export function fitTableColumns(
  natural: readonly number[],
  kinds: readonly TableColumnKind[],
  frame: number,
  fontScale = 1,
): { widths: number[]; scrolls: boolean } {
  const scale = Math.min(2, Math.max(1, fontScale));
  const widths = natural.map((w, i) => (kinds[i] === "link" ? Math.min(w, Math.round(TABLE_LINK_MAX * scale)) : w));
  if (frame <= 0) return { widths, scrolls: false };
  const all = widths.map((_, i) => i);
  const total = widths.reduce((sum, w) => sum + w, 0);
  if (total <= frame) {
    const text = all.filter((i) => kinds[i] === "text");
    spread(widths, text.length > 0 ? text : all.filter((i) => kinds[i] !== "index"), Math.floor(frame - total));
    return { widths, scrolls: false };
  }
  let over = Math.ceil(total - frame);
  for (const [kind, least] of [
    ["text", TABLE_TEXT_MIN],
    ["link", TABLE_LINK_MIN],
  ] as const) {
    const floor = Math.round(least * scale);
    const columns = all.filter((i) => kinds[i] === kind && (widths[i] ?? 0) > floor);
    const room = columns.reduce((sum, i) => sum + (widths[i] ?? 0) - floor, 0);
    if (room <= 0) continue;
    const take = Math.min(over, room);
    let taken = 0;
    columns.forEach((i, at) => {
      const own = (widths[i] ?? 0) - floor;
      const cut = at === columns.length - 1 ? Math.min(own, take - taken) : Math.floor((take * own) / room);
      widths[i] = (widths[i] ?? 0) - cut;
      taken += cut;
    });
    over -= taken;
    if (over <= 0) return { widths, scrolls: false };
  }
  return { widths, scrolls: true };
}

/**
 * A table's key for its measured columns (`kept-sizes.ts`): what its cells say and how (FNV-1a over each span's kind
 * and words, a mark between cells), so the same table finds its columns again when its row comes back.
 */
export function tableKey(header: Inline[][], rows: Inline[][][]): string {
  let hash = 0x811c9dc5;
  const mix = (code: number) => {
    hash = Math.imul(hash ^ code, 0x01000193);
  };
  const cell = (spans: Inline[]) => {
    for (const span of spans) {
      for (const ch of `${span.kind}:${span.text}`) mix(ch.codePointAt(0) ?? 0);
      mix(0x1e);
    }
    mix(0x1f);
  };
  for (const h of header) cell(h);
  for (const r of rows) for (const c of r) cell(c);
  return `${header.length}x${rows.length}:${(hash >>> 0).toString(36)}`;
}

/**
 * Whether a table's cells hold spans drawn wider once something loads after they mount: a file, message or id pill (an
 * icon until its query answers, then its title), a channel's name, a mention. Measured once at the icon, their column
 * stayed narrow and the title wrapped in it for the rest of the session; such a table keeps measuring.
 */
export function tableResolvesLate(header: Inline[][], rows: Inline[][][]): boolean {
  return [header, ...rows].some((r) =>
    r.some((cell) =>
      cell.some((s) => s.kind === "link" || s.kind === "id" || s.kind === "channel" || s.kind === "mention"),
    ),
  );
}

/** Which sides of a table scrolled sideways hide columns (`x`: the scroll, `frame`: the box, `total`: the table). */
export function tableHidden(x: number, frame: number, total: number): { left: boolean; right: boolean } {
  return { left: x > 1, right: frame > 0 && x + frame < total - 1 };
}

/**
 * A mentioned person's chip in their role's color (`memberRoleColor`, as their name shows in the bubbles); none for a
 * person with no colored role, whose chip takes a neutral plate.
 */
export function personMentionTint(roleColor: string | undefined, scheme: "light" | "dark") {
  if (!roleColor) return undefined;
  const tone = mentionTone(roleColor as AgentColorName, scheme === "dark");
  return { color: tone.ink, backgroundColor: tone.background };
}

/** A mentioned agent's chip in its own tone (`mentionTone`); none for a person or an unknown handle. */
export function mentionTint(
  handle: string,
  agents: readonly { handle: string; previousHandles?: string[]; appearance?: unknown }[],
  scheme: "light" | "dark",
) {
  const agent = agentsByAnyHandle(agents).get(handle.toLowerCase());
  if (!agent) return undefined;
  const tone = mentionTone(agentLook(agent).color, scheme === "dark");
  return { color: tone.ink, backgroundColor: tone.background };
}

/** Internal ids, then `#channel` references, then @mentions in the words between them. */
function mentions(text: string, out: Inline[], kind: "text" | "bold" | "italic") {
  for (const piece of splitIdRefs(text)) {
    if (piece.id !== undefined) {
      out.push({ kind: "id", text: piece.text, id: piece.id });
      continue;
    }
    for (const part of splitChannelRefs(piece.text)) {
      if (part.name === undefined) atMentions(part.text, out, kind);
      else out.push({ kind: "channel", text: part.text, name: part.name });
    }
  }
}

function atMentions(text: string, out: Inline[], kind: "text" | "bold" | "italic") {
  let last = 0;
  for (const match of text.matchAll(MENTION)) {
    const prefix = match[1] ?? "";
    const start = (match.index ?? 0) + prefix.length;
    if (start > last) out.push({ kind, text: text.slice(last, start) });
    out.push({ kind: "mention", text: `@${match[2] ?? ""}` });
    last = start + 1 + (match[2]?.length ?? 0);
  }
  if (last < text.length) out.push({ kind, text: text.slice(last) });
}

/** Only these open from a message; anything else stays plain text. */
const SAFE_HREF = /^(https?:\/\/|mailto:)/i;
/** A bare address ends before trailing punctuation, and before a ")" it did not open. */
function trimUrl(url: string) {
  let end = url.length;
  const count = (ch: string) => url.slice(0, end).split(ch).length - 1;
  while (end > 0) {
    const ch = url[end - 1] ?? "";
    if (/[.,;:!?'"]/.test(ch) || (ch === ")" && count("(") < count(")"))) end--;
    else break;
  }
  return url.slice(0, end);
}

/** Words under a mark, with their bare addresses still links (`**https://…**`), as on the web. */
function marked(text: string, out: Inline[], kind: "bold" | "italic") {
  const parts = text.split(/(\bhttps?:\/\/[^\s<>`]+)/);
  for (const [i, part] of parts.entries()) {
    const url = i % 2 ? trimUrl(part) : "";
    if (url) out.push({ kind: "link", text: url, href: url });
    mentions(part.slice(url.length), out, kind);
  }
}

/** Inline marks: `code`, [links](https://…) and bare https:// addresses, **bold**, *italic* / _italic_, @mentions. */
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  const re =
    /(`[^`\n]+`)|(!?\[([^\]]*)\]\(([^)\s]*)\))|(\bhttps?:\/\/[^\s<>`]+)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\b_[^_\n]+_\b)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    let tok = m[0];
    if (m[5]) tok = trimUrl(tok);
    if (at > last) mentions(text.slice(last, at), out, "text");
    if (m[1]) {
      const id = loneIdRef(tok.slice(1, -1));
      out.push(id ? { kind: "id", text: tok.slice(1, -1), id, code: true } : { kind: "code", text: tok.slice(1, -1) });
    } else if (m[2]) {
      // An image shows its words; a link to anything but the web, e-mail or a message here is just its words.
      const label = m[3] ?? "";
      const href = m[4] ?? "";
      if (!tok.startsWith("!") && (SAFE_HREF.test(href) || parseMessageLink(href)))
        out.push({ kind: "link", text: label || href, href });
      else mentions(label, out, "text");
    } else if (m[5]) out.push({ kind: "link", text: tok, href: tok });
    else if (m[6]) marked(tok.slice(2, -2), out, "bold");
    else marked(tok.slice(1, -1), out, "italic");
    last = at + tok.length;
  }
  if (last < text.length) mentions(text.slice(last), out, "text");
  return out.reduce<Inline[]>((acc, tok) => {
    const prev = acc[acc.length - 1];
    if (prev && prev.kind === tok.kind && (tok.kind === "text" || tok.kind === "bold" || tok.kind === "italic"))
      prev.text += tok.text;
    else if (tok.text) acc.push({ ...tok });
    return acc;
  }, []);
}

/**
 * Blocks: collapsed `<details>` (outside fenced code), then in the text around them fenced code (with its language),
 * tables (the web's rule: `tableAt` from the shared parser, so a table right under a sentence is still a table),
 * headings, lists, quotes and paragraphs (lines of a paragraph keep their breaks).
 */
export function parseBlocks(body: string): Block[] {
  const lines = body.split("\n");
  const out: Block[] = [];
  let from = 0;
  let fence = false;
  for (let n = 0; n < lines.length; n++) {
    if (/^\s*```/.test(lines[n] ?? "")) fence = !fence;
    const found = fence ? null : detailsAt(lines, n);
    if (!found) continue;
    out.push(...plainBlocks(lines.slice(from, n).join("\n")));
    out.push({ kind: "details", summary: parseInline(found.details.summary), body: found.details.body });
    from = found.next;
    n = found.next - 1;
  }
  if (from === 0) return plainBlocks(body);
  out.push(...plainBlocks(lines.slice(from).join("\n")));
  return out;
}

/** Texts whose blocks are kept, and the longest one kept (a longer one is parsed each time, never held). */
export const BLOCKS_KEPT = 400;
const BLOCKS_KEPT_CHARS = 20_000;
const blocksKept = new Map<string, Block[]>();

/**
 * `parseBlocks`, kept for the texts read lately (read only: nothing changes them). The conversation's list mounts a row
 * again each time it comes back into view, and each mount parsed its text again. Bounded: past `BLOCKS_KEPT` the text
 * read longest ago goes first.
 */
export function blocksOf(body: string): Block[] {
  const hit = blocksKept.get(body);
  if (hit) {
    blocksKept.delete(body);
    blocksKept.set(body, hit);
    return hit;
  }
  const blocks = parseBlocks(body);
  if (body.length > BLOCKS_KEPT_CHARS) return blocks;
  blocksKept.set(body, blocks);
  if (blocksKept.size > BLOCKS_KEPT) {
    const oldest = blocksKept.keys().next();
    if (!oldest.done) blocksKept.delete(oldest.value);
  }
  return blocks;
}

function plainBlocks(body: string): Block[] {
  const out: Block[] = [];
  const parts = body.split(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g);
  for (let i = 0; i < parts.length; i += 3) {
    const text = parts[i] ?? "";
    // The last part may hold a block without its closing fence: it runs to the end of the text, as code.
    const last = i + 3 >= parts.length;
    const open = last ? /```([a-zA-Z0-9_+-]*)\n([\s\S]*)$/.exec(text) : null;
    if (open) {
      textBlocks(text.slice(0, open.index), out);
      const code = (open[2] ?? "").replace(/`{1,2}$/, "").replace(/\n$/, "");
      out.push({ kind: "code", lang: open[1] ?? "", text: code });
    } else textBlocks(last ? text.replace(/```[a-zA-Z0-9_+-]*$/, "") : text, out); // a fence still opening
    if (i + 2 < parts.length)
      out.push({ kind: "code", lang: parts[i + 1] ?? "", text: (parts[i + 2] ?? "").replace(/\n$/, "") });
  }
  return out;
}

function textBlocks(chunk: string, out: Block[]) {
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push({ kind: "paragraph", inline: parseInline(para.join("\n")) });
    para = [];
  };
  const lines = chunk.split("\n");
  for (let n = 0; n < lines.length; n++) {
    // A card's, map's or pictures' line stands alone, ending the paragraph above it (docs/adr/doug-0054-rich-answers.md).
    const answer = parseAnswerDirective(lines[n] ?? "");
    if (answer) {
      flush();
      out.push({ kind: "answer", directive: answer });
      continue;
    }
    const table = tableAt(lines, n);
    if (table) {
      flush();
      const cells = (row: string[]) => row.map((c) => parseInline(c));
      out.push({
        kind: "table",
        header: cells(table.table.header),
        rows: table.table.rows.map(cells),
        align: table.table.align,
      });
      n = table.next - 1;
      continue;
    }
    const line = (lines[n] ?? "").trimEnd();
    if (!line.trim()) {
      flush();
      continue;
    }
    if (/^(?:[-*_]\s*){3,}$/.test(line.trim())) {
      flush();
      out.push({ kind: "divider" });
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    const bullet = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/.exec(line);
    const quote = /^>\s?(.*)$/.exec(line);
    if (heading) {
      flush();
      out.push({ kind: "heading", inline: parseInline(heading[1] ?? "") });
    } else if (bullet && opensWithBigNumber(lines, n)) {
      // "144. Tudo pronto." is a sentence, not the 144th item of a list.
      flush();
      para.push(line);
    } else if (bullet) {
      flush();
      out.push({ kind: "bullet", inline: parseInline(bullet[2] ?? ""), ordinal: bullet[1] ?? null });
    } else if (quote) {
      flush();
      out.push({ kind: "quote", inline: parseInline(quote[1] ?? "") });
    } else para.push(line);
  }
  flush();
}

/**
 * The day of the topmost row in view that has one (a day line, a message), for the floating date while the list
 * scrolls; null with none, and while the list's first row is in view: above it is the conversation's start (its
 * greeting, the setup card, the pins), which has no day for a date to float over. `prev` comes back unchanged while
 * the day is the same, so the screen's state only changes when the day does (a new timestamp per row reaching the top
 * would re-render the whole chat during a fling).
 */
export function dayInView(
  rows: readonly { index: number; item: { kind: string; iso?: string; message?: Pick<Message, "createdAt"> } }[],
  prev: string | null = null,
): string | null {
  if (rows.some((r) => r.index === 0)) return null;
  const top = [...rows]
    .sort((a, b) => a.index - b.index)
    .find(({ item }) => (item.kind === "day" && item.iso) || (item.kind === "message" && item.message));
  const next = top ? (top.item.kind === "day" ? (top.item.iso ?? null) : (top.item.message?.createdAt ?? null)) : null;
  return prev && next && dayKey(prev) === dayKey(next) ? prev : next;
}

/**
 * What seeing the end of a conversation marks read. A thread view marks only its thread: the channel's own timeline
 * isn't on screen, and reading the channel would clear its unread and mentions unseen.
 */
export const readMark = (channelId: string, threadId: string | null | undefined) =>
  threadId ? ({ kind: "thread", id: threadId } as const) : ({ kind: "channel", id: channelId } as const);

/**
 * A message link's pill before its message icon (the web's `MessageRef`): "#general ›", "@Ana ›" in a DM,
 * "#general › Thread ›" for a thread's reply.
 */
export const messageRefWords = (t: TFunction, card: MessageCard) =>
  `${card.kind === "dm" ? `@${card.name}` : `#${card.name}`}${card.threadId ? ` › ${t("messageRefs.thread")}` : ""} › `;

/**
 * A reply being written (docs/adr/doug-0054-rich-answers.md): its live run's words so far as the message they will
 * be, drawn where that message will land so nothing moves when it does. A card's line still being typed waits
 * (`shownWhileWriting`). Null while there is nothing to read yet, or once the run is past writing. No run id: the row
 * of a reply not posted yet has no reactions, tools or stop line of its own.
 */
export function draftMessageOf(run: LiveRun, threadId: string | null, now = Date.now()): Message | null {
  const text = run.draft?.text ?? "";
  if (!waitsForWords(run) || !text.trim()) return null;
  const body = shownWhileWriting(text);
  if (!body.trim()) return null;
  return {
    id: `live:${run.runId}`,
    channelId: run.channelId,
    threadId,
    author: { type: "agent", id: run.agentId },
    body,
    mentionedAgentIds: [],
    agentRunId: null,
    meta: {},
    createdAt: new Date(now).toISOString(),
  };
}

/** Two taps this close on a message are its double tap (the thumbs up), on its words or on a receipt under them. */
export const DOUBLE_TAP_MS = 300;

/** The arrival card's faces: a few agents first, then a few people. */
const ARRIVAL_AGENTS = 3;
const ARRIVAL_PEOPLE = 2;

/**
 * A newcomer's first #general (ADR 0090, 0184): the agents they talk to first, the ones pinned for them first (an
 * invitation's agents, in its order), then a few people; the agent "Conversar com" opens, the first of those; and the
 * channels they're in besides #general ("Você também está em #suporte").
 */
export function arrivalOf(args: {
  agents: readonly Pick<Agent, "id" | "canTalk">[];
  pinned: readonly string[];
  people: readonly { userId: string }[];
  meId: string;
  channels: readonly { name: string; isMember: boolean }[];
}) {
  const talks = args.agents.filter((a) => a.canTalk !== false);
  const first = args.pinned.flatMap((id) => talks.filter((a) => a.id === id));
  const order = [...first, ...talks.filter((a) => !args.pinned.includes(a.id))];
  return {
    agents: order.slice(0, ARRIVAL_AGENTS).map((a) => a.id),
    people: args.people
      .filter((p) => p.userId !== args.meId)
      .slice(0, ARRIVAL_PEOPLE)
      .map((p) => p.userId),
    host: order[0]?.id ?? null,
    alsoIn: args.channels.filter((c) => c.isMember && c.name !== "general").map((c) => `#${c.name}`),
  };
}

/**
 * Whether an agent's reply offers its files as options: only when it marked the one it would use (`suggest_file`,
 * `meta.pick`) among two or more it carries. Several files alone are a delivery (a video and its high-quality copy, a
 * contact sheet), never a choice: reading every reply with two files as one put "Usar a 1ª" under deliveries.
 */
export function offersOptions(meta: Message["meta"] | null | undefined): boolean {
  const m = meta as { artifacts?: unknown; pick?: { artifactId?: unknown } } | null | undefined;
  const files = Array.isArray(m?.artifacts) ? (m.artifacts as { id?: unknown }[]) : [];
  const pick = m?.pick?.artifactId;
  return files.length >= 2 && typeof pick === "string" && files.some((f) => f?.id === pick);
}

/**
 * The conversation's open offer: the newest agent message that offers its files as options (`offersOptions`) (options to pick from, the mockups'
 * covers) that no person has answered since. Only it shows "Usar a 1ª" and "Mudar algo": an older offer was answered.
 */
export function openPickOf(messages: readonly Pick<Message, "id" | "author" | "meta" | "createdAt">[]): string | null {
  const sorted = [...messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (let i = sorted.length - 1; i >= 0; i--) {
    const m = sorted[i] as (typeof sorted)[number];
    if (m.author.type === "person") return null;
    if (m.author.type === "agent" && offersOptions(m.meta)) return m.id;
  }
  return null;
}

/** The file an agent marked among its options (`meta.pick`, `suggest_file`); null: the apps take the first picture. */
export function pickOf(meta: Message["meta"] | null | undefined): string | null {
  const pick = meta?.pick as { artifactId?: unknown } | undefined;
  return typeof pick?.artifactId === "string" ? pick.artifactId : null;
}

/**
 * How many of a message's own files its proof says were saved in the Drive (docs/adr/doug-0040-proof-on-delivery.md,
 * `meta.proof` files): the "Salvei as 3 em Arquivos" line under its pictures.
 */
export function savedFilesOf(meta: Message["meta"] | null | undefined): number {
  const files = new Set(
    (Array.isArray(meta?.artifacts) ? (meta.artifacts as { id?: unknown }[]) : []).flatMap((a) =>
      typeof a?.id === "string" ? [a.id] : [],
    ),
  );
  const proof = Array.isArray(meta?.proof) ? (meta.proof as { kind?: unknown; ref?: unknown }[]) : [];
  return new Set(
    proof.filter((p) => p?.kind === "file" && typeof p.ref === "string" && files.has(p.ref)).map((p) => p.ref),
  ).size;
}

/**
 * Which voice, session and agent-only controls belong in a conversation: person-to-person audio calls stay in every
 * conversation a person can participate in, while AI live voice, Doug's phone calls, conversation sessions ("Nova
 * sessão" / "Sessões anteriores") and agent actions (mission, reminder, summary) only appear where a reachable agent
 * is present.
 */
export interface ConversationControls {
  hasAgents: boolean;
  callable: boolean;
  liveVoice: boolean;
  phoneCall: boolean;
  sessions: boolean;
  agentActions: boolean;
}

export function conversationControls(input: {
  isThread: boolean;
  dmType: "person" | "agent" | null;
  dmAgentTalkable: boolean;
  channelMember: boolean;
  channelAgentCount: number;
  hasRightHand: boolean;
}): ConversationControls {
  const { isThread, dmType, dmAgentTalkable, channelMember, channelAgentCount, hasRightHand } = input;
  const hasAgents = dmType === "agent" || (dmType === null && channelAgentCount > 0);
  const callable =
    !isThread && (dmType === "person" || (dmType === "agent" && dmAgentTalkable) || (dmType === null && channelMember));
  const liveVoice = !isThread && (dmType === "agent" ? dmAgentTalkable : hasAgents && channelMember);
  const agentActions = dmType === "agent" ? dmAgentTalkable : hasAgents;
  return {
    hasAgents,
    callable,
    liveVoice,
    phoneCall: liveVoice && hasRightHand,
    sessions: !isThread && (dmType === "agent" ? dmAgentTalkable : hasAgents),
    agentActions,
  };
}

/**
 * What a bubble leaves at the end of its last line for the time and the receipt's mark (the stamp sits over it, at the
 * bubble's corner): the time's own characters, drawn transparent, so the words' own text layout decides in one pass
 * whether they fit beside it or the line breaks, with no second wrap decision and no height measured before it. The
 * spaces are non-breaking so the time never splits; `marked` adds the mark's 12-point icon and its gap, `via` the
 * 14-point mark of where the message came in from (WhatsApp) before the time, and a last space covers the rounding of a
 * text size the person scaled (WhatsApp's bubbles leave their room the same way). A stamp with the mark alone (a DM's
 * bubble, which shows no time) passes an empty time.
 */
export function stampRoom(time: string, marked: boolean, via = false): string {
  const mark = "\u00A0\u00A0\u00A0\u00A0\u00A0";
  return `\u00A0\u00A0${via ? mark : ""}${time.replace(/\s/g, "\u00A0")}${marked ? mark : ""}\u00A0`;
}

/** Whether a text's last block is a line of text (the stamp's room sits at its end), not a card, a table or a fold. */
export function endsInText(body: string): boolean {
  const blocks = blocksOf(body);
  const kind = blocks[blocks.length - 1]?.kind;
  return kind === "paragraph" || kind === "heading" || kind === "bullet" || kind === "quote";
}
