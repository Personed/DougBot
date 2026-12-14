import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import type { ApiClient } from "../api/client";
import { useApi } from "../api/context";
import { keys } from "../api/keys";
import { latestOfTab, reopenedLocally, sessionRootKey } from "../lib/session-tabs";
import {
  type CompactConversationInput,
  type ConversationSession,
  isPhoneCallActive,
  type PhoneCallRequest,
} from "./types";

/*
 * "Nova sessão" (docs/adr/doug-0056-conversation-sessions.md) and "Me ligue" / "Ligar para alguém"
 * (docs/adr/doug-0055-redesign-vidro.md) in the apps. The web and the phone app read the same hooks.
 */

/** The sessions' query keys: the realtime event `conversation.session` refreshes `list` (web and phone). */
export const sessionKeys = {
  list: (orgId: string, channelId: string) => ["org", orgId, "channel", channelId, "sessions"] as const,
  messages: (orgId: string, channelId: string, sessionId: string) =>
    ["org", orgId, "channel", channelId, "sessions", sessionId, "messages"] as const,
  /** The session a switch of tab shows before the server answered: outside `list`, so reading it again keeps it. */
  shown: (orgId: string, channelId: string) => ["org", orgId, "channel", channelId, "session-shown"] as const,
  contextStatus: (orgId: string, channelId: string, threadId?: string | null, agentId?: string | null) =>
    ["org", orgId, "channel", channelId, "context-status", threadId ?? null, agentId ?? null] as const,
};
export const callKeys = {
  ready: (orgId: string) => ["org", orgId, "phone-calls", "ready"] as const,
  one: (orgId: string, callId: string) => ["org", orgId, "phone-calls", callId] as const,
  callerId: (orgId: string) => ["org", orgId, "phone-caller-id"] as const,
  myNumber: ["account", "phone"] as const,
};

function sessionsOf(api: ApiClient): NonNullable<ApiClient["sessions"]> {
  if (!api.sessions) throw new Error("This server has no sessions");
  return api.sessions;
}
function callsOf(api: ApiClient): NonNullable<ApiClient["phoneCalls"]> {
  if (!api.phoneCalls) throw new Error("This server has no phone calls");
  return api.phoneCalls;
}

/**
 * A conversation's sessions, the current one first; empty while it never had a new one. A switch of tab on its way is
 * already in front (`switchSession`): the list read again meanwhile doesn't take it back.
 */
export function useSessions(orgId: string, channelId: string | null | undefined) {
  const api = useApi();
  const query = useQuery({
    queryKey: sessionKeys.list(orgId, channelId ?? ""),
    queryFn: async () => (await sessionsOf(api).list(orgId, channelId ?? "")).sessions,
    enabled: Boolean(orgId && channelId && api.sessions),
    staleTime: 30_000,
  });
  const shown = useQuery<ConversationSession | null>({
    queryKey: sessionKeys.shown(orgId, channelId ?? ""),
    queryFn: () => null,
    enabled: false,
    initialData: null,
    staleTime: Number.POSITIVE_INFINITY,
  }).data;
  const data = useMemo(() => (shown && query.data ? withCurrent(shown)(query.data) : query.data), [shown, query.data]);
  return shown ? { ...query, data } : query;
}

/** The current session of a conversation, or null when it never had a boundary. */
export function useCurrentSession(orgId: string, channelId: string | null | undefined) {
  const sessions = useSessions(orgId, channelId).data;
  return sessions?.find((s) => s.current) ?? null;
}

/** One earlier session's messages (its read-only view). `first`: the conversation's first. */
export function useSessionMessages(orgId: string, channelId: string, sessionId: string | null, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: sessionKeys.messages(orgId, channelId, sessionId ?? ""),
    queryFn: async () => (await sessionsOf(api).messages(orgId, channelId, sessionId ?? "first")).messages,
    enabled: enabled && Boolean(orgId && channelId && sessionId !== undefined && api.sessions),
  });
}

/** The list with a session the server just started in front, current, and the one it closed ended. */
export const withCurrent =
  (session: ConversationSession) =>
  (list: ConversationSession[] | undefined): ConversationSession[] | undefined =>
    // A conversation's first boundary: the list read again brings the first session with it, which this one closed.
    !list || list.length === 0
      ? list
      : [
          session,
          ...list
            .filter((s) => s.id !== session.id)
            .map((s) => (s.current ? { ...s, current: false, endedAt: s.endedAt ?? session.startedAt } : s)),
        ];

/*
 * Switching tabs at the speed of a click (docs/adr/doug-0056-conversation-sessions.md, addendum 2026-12-11): the tab
 * gone to is shown at once (`reopenedLocally`, kept under `sessionKeys.shown`) and the server is asked behind it. A
 * conversation's switches go to the server one at a time, in order, and one passed by a later click before its turn
 * is never sent: clicking through five tabs asks for the last one only.
 */
interface Lane {
  seq: number;
  tail: Promise<unknown>;
}
const lanes = new WeakMap<QueryClient, Map<string, Lane>>();

function laneOf(qc: QueryClient, orgId: string, channelId: string): Lane {
  const byChannel = lanes.get(qc) ?? new Map<string, Lane>();
  lanes.set(qc, byChannel);
  const key = `${orgId}:${channelId}`;
  const lane = byChannel.get(key) ?? { seq: 0, tail: Promise.resolve() };
  byChannel.set(key, lane);
  return lane;
}

/**
 * Runs `work` in the conversation's turn, `shown` in front until the last switch asked for is answered. `work` gets
 * the list as the server last said it and returns the session it made, or null when there was nothing to ask.
 */
function inLane(
  qc: QueryClient,
  orgId: string,
  channelId: string,
  shown: ConversationSession | null,
  work: (list: ConversationSession[]) => Promise<ConversationSession | null>,
): Promise<ConversationSession | null> {
  const lane = laneOf(qc, orgId, channelId);
  const seq = ++lane.seq;
  const listKey = sessionKeys.list(orgId, channelId);
  const shownKey = sessionKeys.shown(orgId, channelId);
  if (shown) qc.setQueryData(shownKey, shown);
  const run = lane.tail.then(async () => {
    try {
      // Passed by a later click before its turn: nothing to ask.
      if (seq !== lane.seq && shown) return null;
      const session = await work(qc.getQueryData<ConversationSession[]>(listKey) ?? []);
      if (session) qc.setQueryData(listKey, withCurrent(session));
      return session;
    } finally {
      if (seq === lane.seq) {
        qc.setQueryData(shownKey, null);
        void qc.invalidateQueries({ queryKey: listKey });
      }
    }
  });
  lane.tail = run.catch(() => {});
  return run;
}

/** "Nova sessão": the screen empties and the agent starts fresh. */
export function useStartSession(orgId: string, channelId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async () => ({
      session: await inLane(
        qc,
        orgId,
        channelId,
        null,
        async () => (await sessionsOf(api).start(orgId, channelId)).session ?? null,
      ),
    }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["org", orgId, "channel", channelId, "context-status"] }),
  });
}

/**
 * Reopens an earlier session (`first` for the conversation's first) to go on with it: its tab is in front at once,
 * the server's new session takes its place when it answers. Which session the server reopens is decided in its turn,
 * from the tab's latest session then: a tab left and gone back to before the first answer carries what it said since.
 */
export function useReopenSession(orgId: string, channelId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (sessionId: string | null) => {
      const listKey = sessionKeys.list(orgId, channelId);
      const server = qc.getQueryData<ConversationSession[]>(listKey) ?? [];
      const target = server.find((s) => s.id === sessionId);
      if (!target) throw new Error("Session not found");
      const root = sessionRootKey(target, server);
      const now = new Date().toISOString();
      const shown = target.current ? target : reopenedLocally(server, latestOfTab(server, root) ?? target, now);
      const session = await inLane(qc, orgId, channelId, shown, async (list) => {
        const latest = latestOfTab(list, root);
        if (!latest || latest.current) return null;
        return (await sessionsOf(api).reopen(orgId, channelId, latest.id ?? "first")).session ?? null;
      });
      // The carried messages may be older than the latest page: read the conversation again.
      if (session) void qc.invalidateQueries({ queryKey: keys.messages(orgId, channelId) });
      return { session };
    },
  });
}

/**
 * Names a session's tab (docs/adr/doug-0056-conversation-sessions.md, addendum 2026-12-11): the new name shows on the
 * tab at once and stays if the server takes it; blank gives the tab back its first line.
 */
export function useRenameSession(orgId: string, channelId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const key = sessionKeys.list(orgId, channelId);
  const shownKey = sessionKeys.shown(orgId, channelId);
  return useMutation({
    mutationFn: ({ sessionId, title }: { sessionId: string | null; title: string }) => {
      const sessions = sessionsOf(api);
      if (!sessions.rename) throw new Error("This server can't name tabs");
      // A tab shown before the server answered (`reopenedLocally`) is named by the session it reopens: the same tab.
      const shown = qc.getQueryData<ConversationSession | null>(shownKey);
      const id = shown?.pending && shown.id === sessionId ? shown.continuesId : sessionId;
      return sessions.rename(orgId, channelId, id ?? "first", title);
    },
    onMutate: async ({ sessionId, title }) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<ConversationSession[]>(key);
      const name = title.replace(/\s+/g, " ").trim() || null;
      if (before)
        qc.setQueryData<ConversationSession[]>(
          key,
          before.map((s) => (s.id === sessionId ? { ...s, name } : s)),
        );
      const shown = qc.getQueryData<ConversationSession | null>(shownKey);
      if (shown?.id === sessionId) qc.setQueryData(shownKey, { ...shown, name });
      return { before };
    },
    onError: (_error, _input, context) => {
      if (context?.before) qc.setQueryData(key, context.before);
    },
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
}

/** Live context window occupancy, compaction settings and durable summary metadata (`/context`). */
export function useContextStatus(
  orgId: string,
  channelId: string | null | undefined,
  opts: { threadId?: string | null; agentId?: string | null } = {},
  enabled = true,
) {
  const api = useApi();
  return useQuery({
    queryKey: sessionKeys.contextStatus(orgId, channelId ?? "", opts.threadId, opts.agentId),
    queryFn: async () => {
      const fn = sessionsOf(api).contextStatus;
      if (!fn) throw new Error("This server does not expose context status");
      return fn(orgId, channelId ?? "", opts);
    },
    enabled: Boolean(enabled && orgId && channelId && api.sessions?.contextStatus),
    staleTime: 10_000,
  });
}

/** Triggers manual context compaction (`/compact [instructions]`) and refreshes `/context`. */
export function useCompactConversation(orgId: string, channelId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input?: CompactConversationInput) => {
      const fn = sessionsOf(api).compact;
      if (!fn) throw new Error("This server does not support /compact");
      return fn(orgId, channelId, input);
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["org", orgId, "channel", channelId, "context-status"] }),
  });
}

/** Whether the Doug here can call for me, and my own number. */
export function usePhoneCallReadiness(orgId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: callKeys.ready(orgId),
    queryFn: () => callsOf(api).ready(orgId),
    enabled: enabled && Boolean(orgId && api.phoneCalls),
    staleTime: 60_000,
  });
}

/** Asks the Doug for a call; my number, given once, is kept (the readiness reads it again). */
export function useRequestPhoneCall(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: PhoneCallRequest) => callsOf(api).request(orgId, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: callKeys.ready(orgId) }),
  });
}

/** One call, updated live over WebSocket and polled while active as a fallback. */
export function usePhoneCall(orgId: string, callId: string | null) {
  const api = useApi();
  return useQuery({
    queryKey: callKeys.one(orgId, callId ?? ""),
    queryFn: () => callsOf(api).get(orgId, callId ?? ""),
    enabled: Boolean(orgId && callId && api.phoneCalls),
    refetchInterval: (q) => (!q.state.data || isPhoneCallActive(q.state.data.status) ? 4000 : false),
  });
}

/** Hangs up an active phone call cleanly. */
export function useEndPhoneCall(orgId: string, callId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => {
      const end = callsOf(api).end;
      if (!end) throw new Error("This server doesn't support ending phone calls");
      return end(orgId, callId);
    },
    onSuccess: (call) => qc.setQueryData(callKeys.one(orgId, callId), call),
  });
}

/** Takes over an active phone call live (in-app PCM relay or phone bridge). */
export function useTakeOverPhoneCall(orgId: string, callId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input?: { mode?: "relay" | "phone"; sampleRate?: number }) => {
      const takeOver = callsOf(api).takeOver;
      if (!takeOver) throw new Error("This server doesn't support taking over phone calls");
      return takeOver(orgId, callId, input);
    },
    onSuccess: (res) => qc.setQueryData(callKeys.one(orgId, callId), res.call),
  });
}

/** My own phone number and Verified Caller ID status for this workspace's line. */
export function usePhoneCallerId(orgId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: callKeys.callerId(orgId),
    queryFn: () => {
      const callerId = callsOf(api).callerId;
      if (!callerId) throw new Error("This server doesn't support caller ID verification");
      return callerId(orgId);
    },
    enabled: enabled && Boolean(orgId && api.phoneCalls?.callerId),
  });
}

/** Starts 1-step Caller ID verification for the user's own number. */
export function useVerifyCallerId(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (number: string) => {
      const verify = callsOf(api).verifyCallerId;
      if (!verify) throw new Error("This server doesn't support caller ID verification");
      return verify(orgId, number);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: callKeys.callerId(orgId) });
      void qc.invalidateQueries({ queryKey: callKeys.ready(orgId) });
    },
  });
}

/** Enables or disables calling with the user's verified number on eligible calls. */
export function useSetUseCallerId(orgId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) => {
      const setUse = callsOf(api).setUseCallerId;
      if (!setUse) throw new Error("This server doesn't support caller ID preferences");
      return setUse(enabled);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: callKeys.callerId(orgId) });
      void qc.invalidateQueries({ queryKey: callKeys.ready(orgId) });
    },
  });
}
