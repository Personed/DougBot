import type { Message } from "../api/types";

/*
 * A conversation's sessions (docs/adr/doug-0056-conversation-sessions.md) and a person's phone calls through their
 * Doug (docs/adr/doug-0055-redesign-vidro.md), as `GET …/sessions` and `…/phone-calls` send them.
 */

export interface SessionSpan {
  from: string;
  until: string;
  /** Runs held from the session before: their messages inside the stretch are not the carried session's. */
  skip?: string[];
  /** Runs the carried session closed with still at work: their messages after `until` came back with it. */
  late?: string[];
}

/** Whether a message is in a carried stretch: inside it and not a held run's, or a late reply of one of its runs. */
export function inSpan(message: { createdAt: string; agentRunId?: string | null }, span: SessionSpan): boolean {
  const run = message.agentRunId ?? null;
  if (message.createdAt >= span.until) return Boolean(run && span.late?.includes(run));
  return message.createdAt >= span.from && !(run && span.skip?.includes(run));
}

export interface ConversationSession {
  /** Null: the conversation's first session, before any "Nova sessão". */
  id: string | null;
  startedAt: string;
  endedAt: string | null;
  current: boolean;
  /** The first thing a person said in it; null while nobody wrote. */
  title: string | null;
  /** The name a person gave its tab, shown before any other (`sessionTitle`). Optional for older servers. */
  name?: string | null;
  messages: number;
  /** What a reopened session carries from the one it reopened. */
  spans: SessionSpan[];
  /** Runs at work when it started: they and their messages stay in the session before. */
  heldRunIds: string[];
  continuesId: string | null;
  /** Who started it with the pencil; null for the first session. Optional for older servers. */
  startedBy?: { id: string; name: string } | null;
  /** A closed session's compaction ("Sessões anteriores"); null for the current one. Optional for older servers. */
  summary?: SessionSummary | null;
  /** Shown before the server answered a switch of tab (`reopenedLocally`): its id is not one the server knows. */
  pending?: boolean;
}

/** What a closed session left: its summary, decisions, what is still open and its files. `pending` while written. */
export interface SessionSummary {
  status: "pending" | "done" | "empty" | "failed";
  title: string | null;
  text: string | null;
  decisions: string[];
  openItems: string[];
  files: string[];
}

/** A session's name in a list: its summary's title once written, else the first thing a person said in it. */
/** A tab's name a person gives, this long at most (the server's `SESSION_TITLE_MAX`). */
export const SESSION_TITLE_MAX = 80;

export const sessionTitle = (s: Pick<ConversationSession, "title" | "summary" | "name">) =>
  s.name || ((s.summary?.status === "done" ? s.summary.title : null) ?? s.title);

export interface SessionMessages {
  messages: Message[];
}

export type CallTarget = "me" | "other";

export type PhoneLineSource = "none" | "house" | "owner";

export type PhoneCallStatus = "calling" | "live" | "taken_over" | "wrapping_up" | "ended" | "failed";

export const isPhoneCallActive = (s: PhoneCallStatus) =>
  s === "calling" || s === "live" || s === "taken_over" || s === "wrapping_up";

export interface PhoneCallReadiness {
  /** `ready`: the Doug can call now; `no_line`: no owner connected a line and no house line exists; `not_allowed`: owners and admins ask. */
  state: "ready" | "no_line" | "not_allowed";
  /** This person can connect a custom line (an owner). */
  canSetUp: boolean;
  source?: PhoneLineSource;
  fromNumber?: string;
  myNumber: string | null;
  myNumberVerified?: boolean;
  useMyNumber?: boolean;
  canVerifyNumber?: boolean;
  canTakeOver?: boolean;
  canEndCall?: boolean;
}

export interface PhoneCallLineItem {
  who: "agent" | "person" | "owner";
  text: string;
  at?: string;
}

export interface PhoneCall {
  id: string;
  to: string;
  fromNumber?: string | null;
  name?: string | null;
  status: PhoneCallStatus;
  seconds: number | null;
  lines: PhoneCallLineItem[];
  createdAt: string;
  answeredAt?: string | null;
  takenOverBy?: string | null;
  takenOverAt?: string | null;
  hasRecording?: boolean;
  canEnd?: boolean;
  canTakeOver?: boolean;
  endedAt: string | null;
}

export interface PhoneCallerIdProfile {
  number: string | null;
  verified: boolean;
  useAsCallerId: boolean;
  pending: { number: string; code: string; expiresAt: string } | null;
}

export interface PhoneVerifyStart {
  number: string;
  code: string;
  expiresAt: string;
}

export type PhoneTakeOverResult =
  | { transport: "relay"; ticket: string; path: string; sampleRate: number; call: PhoneCall }
  | { transport: "phone"; to: string; call: PhoneCall };

export interface PhoneCallRequest {
  target: CallTarget;
  /** `me`: once, then kept on the account. `other`: required. */
  to?: string | null;
  name?: string | null;
  about?: string | null;
  /** Where the call's card goes; default: the person's DM with the Doug. */
  channelId?: string | null;
}

/** A call card's message (`meta.phoneCall`). */
export interface PhoneCallMeta {
  id: string;
  target: CallTarget;
  to: string;
  name: string | null;
}

export const phoneCallOf = (meta: Record<string, unknown> | null | undefined): PhoneCallMeta | null => {
  const p = meta?.phoneCall as Partial<PhoneCallMeta> | undefined;
  return p && typeof p.id === "string" && typeof p.to === "string"
    ? { id: p.id, target: p.target === "me" ? "me" : "other", to: p.to, name: p.name ?? null }
    : null;
};

/**
 * Whether a message belongs on screen in the current session: inside a stretch it carries (a reopened session comes
 * back whole, its agents' replies and cards included), or inside its own stretch and not a reply of a run that stayed
 * in the session before. With no session (never a boundary) everything does.
 */
export function inCurrentSession(
  message: Pick<Message, "createdAt"> & { agentRunId?: string | null },
  current: ConversationSession | null | undefined,
): boolean {
  if (!current) return true;
  const at = message.createdAt;
  if (current.spans.some((s) => inSpan(message, s))) return true;
  if (at < current.startedAt) return false;
  return !(message.agentRunId && current.heldRunIds.includes(message.agentRunId));
}

/**
 * The runs that stayed in the session before the pencil (`heldRunIds`, docs/adr/doug-0056-conversation-sessions.md):
 * their working line and live text belong to that session with their reply, so the current one never draws them. The
 * web and the phone read this one set.
 */
export const heldRunsOf = (current: Pick<ConversationSession, "heldRunIds"> | null | undefined): ReadonlySet<string> =>
  new Set(current?.heldRunIds ?? []);

/** A run that stayed in an earlier session and answered after the pencil: where the current session says so. */
export interface LateReply {
  runId: string;
  /** The agent that answered (the message's author). */
  agentId: string | null;
  /** Its first message after the pencil: "Ver" opens the session there. */
  messageId: string;
  createdAt: string;
}

/**
 * The runs held in the session before that answered after the pencil (docs/adr/doug-0056-conversation-sessions.md,
 * addendum 2026-11-22): their messages are that session's, so the current one leaves them out (`inCurrentSession`) and
 * says once per run, where its first one landed, "<Agente> respondeu na sessão anterior · Ver". Oldest first.
 */
export function lateRepliesIn(
  messages: readonly (Pick<Message, "id" | "createdAt" | "threadId" | "author"> & {
    agentRunId?: string | null;
    meta?: Record<string, unknown>;
  })[],
  current: ConversationSession | null | undefined,
): LateReply[] {
  if (!current || current.heldRunIds.length === 0) return [];
  const seen = new Set<string>();
  const out: LateReply[] = [];
  for (const m of [...messages].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const runId = m.agentRunId;
    if (!runId || m.threadId || seen.has(runId) || m.author.type !== "agent") continue;
    if (m.meta?.notice || m.meta?.ack) continue;
    if (m.createdAt < current.startedAt || !current.heldRunIds.includes(runId) || inCurrentSession(m, current))
      continue;
    seen.add(runId);
    out.push({ runId, agentId: m.author.id, messageId: m.id, createdAt: m.createdAt });
  }
  return out;
}

/**
 * The session a held run belongs to (the one it started in): the earliest session that doesn't hold it while the one
 * after it does. Null when none of the list says (the run is the current session's own).
 */
export function sessionOfRun(
  sessions: readonly Pick<ConversationSession, "id" | "startedAt" | "heldRunIds">[],
  runId: string,
): Pick<ConversationSession, "id" | "startedAt" | "heldRunIds"> | null {
  const ordered = [...sessions].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  for (const [i, s] of ordered.entries()) {
    const next = ordered[i + 1];
    if (next?.heldRunIds.includes(runId) && !s.heldRunIds.includes(runId)) return s;
  }
  return null;
}

/**
 * The sessions as threads: a session someone went on with later (reopened) is that later one now, so only the latest
 * of each chain is listed, and going back to a conversation never shows it twice.
 */
export function latestOfChains(sessions: readonly ConversationSession[]): ConversationSession[] {
  const goneOn = new Set<string>();
  for (const s of sessions) {
    if (s.continuesId) goneOn.add(s.continuesId);
    // The first session has no id: a session that carries a stretch from the beginning went on with it, also when the
    // row that reopened it first rolled past the list's end.
    if (s.spans.some((span) => new Date(span.from).getTime() === 0)) goneOn.add("first");
  }
  return sessions.filter((s) => !goneOn.has(s.id ?? "first"));
}

export interface ConversationContextStatus {
  channelId: string;
  channelKind: string;
  threadId: string | null;
  agent: {
    id: string;
    name: string;
    handle: string;
    brain: string;
    model: string | null;
    autoCompact: boolean;
    contextTokens: number | null;
  } | null;
  session: {
    id: string;
    provider: string;
    compactionMode: "native" | "events" | "handoff" | "unsupported";
    usedTokens: number | null;
    windowTokens: number | null;
    effectiveWindowTokens: number | null;
    percent: number | null;
    compactionPending: boolean;
    compactionStoppedReason: "ineffective" | "failed" | null;
    compactionInstructions: string | null;
    updatedAt: string;
  } | null;
  conversation: {
    messageCount: number;
    summary: {
      id: string;
      content: string;
      coversUntil: string | null;
      updatedAt: string;
    } | null;
  };
}

export interface CompactConversationInput {
  threadId?: string | null;
  agentId?: string | null;
  instructions?: string | null;
}

export interface CompactConversationResult {
  mode: "scheduled" | "summarized" | "nothing_to_compact" | "unavailable";
  sessionId: string | null;
  provider: string | null;
  agentId: string | null;
  instructions: string | null;
  messageCount: number | null;
  summaryId: string | null;
  summaryPreview: string | null;
}
