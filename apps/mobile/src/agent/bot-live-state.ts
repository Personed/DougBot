/**
 * Mobile live bot state store (docs/adr/doug-0083-bot-alive.md).
 *
 * Bridges active channel `StreamsState` (`apps/mobile/src/features/chat/live.ts`) to every mounted `AgentFace` on the
 * phone using `@talos/client`'s `botStateIn` and `createFinishTracker` (4000 ms `terminou` celebration hop).
 *
 * `useAgentLiveBotState` returns a single primitive string via `useSyncExternalStore`, so a run update for one agent
 * never triggers re-renders on any other agent's face in a 200-row conversation list or chat timeline.
 */
import { type BotKitState, botStateIn, createFinishTracker, type RunBotState, type StreamsState } from "@talos/client";
import { useSyncExternalStore } from "react";

const channelStreams = new Map<string, StreamsState>();
/** Last known `botStateIn` per `(channelId, agentId)` so transitions out of work trigger `terminou`. */
const lastChannelAgentState = new Map<string, Map<string, RunBotState>>();
const listeners = new Set<() => void>();
const finishTracker = createFinishTracker();

const notify = () => {
  for (const l of listeners) l();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  const stopFinish = finishTracker.subscribe(listener);
  return () => {
    listeners.delete(listener);
    stopFinish();
  };
};

const BOT_RANK: Record<RunBotState, number> = { pensando: 1, trabalhando: 2, pedindo: 3 };

/** Reads an agent's active run state from the published channel streams (optionally scoped to one channel). */
export function liveRunBotStateOf(agentId: string, channelId?: string): RunBotState | null {
  if (channelId) {
    const s = channelStreams.get(channelId);
    return s ? botStateIn(s, agentId, channelId) : null;
  }
  let best: RunBotState | null = null;
  for (const [cid, s] of channelStreams.entries()) {
    const state = botStateIn(s, agentId, cid);
    if (state && (!best || BOT_RANK[state] > BOT_RANK[best])) best = state;
  }
  return best;
}

/** Publishes a channel's latest `StreamsState` and tracks finish transitions for the celebration hop (`terminou`). */
export function publishChannelStreams(channelId: string, streams: StreamsState, now = Date.now()): void {
  const prevByAgent = lastChannelAgentState.get(channelId) ?? new Map<string, RunBotState>();
  const nextByAgent = new Map<string, RunBotState>();
  const agentIds = new Set<string>(prevByAgent.keys());
  for (const r of Object.values(streams.runs)) {
    if (r.channelId === channelId) agentIds.add(r.agentId);
  }
  for (const agentId of agentIds) {
    const prev = prevByAgent.get(agentId) ?? null;
    const next = botStateIn(streams, agentId, channelId);
    if (next) nextByAgent.set(agentId, next);
    finishTracker.onTransition(agentId, prev, next, now);
  }
  channelStreams.set(channelId, streams);
  lastChannelAgentState.set(channelId, nextByAgent);
  notify();
}

/** Removes a channel's streams when its screen unmounts (without triggering false celebration hops). */
export function clearChannelStreams(channelId: string): void {
  if (!channelStreams.has(channelId)) return;
  channelStreams.delete(channelId);
  lastChannelAgentState.delete(channelId);
  notify();
}

/** Marks an agent as having just finished a reply (shared 4 s celebration window). */
export function markAgentFinished(agentId: string, now = Date.now()): void {
  finishTracker.markFinished(agentId, now);
}

/** Snapshot of an agent's live run or celebration state (`""` when neither). */
function snapshotOf(agentId: string | null | undefined, channelId?: string): BotKitState | "" {
  if (!agentId) return "";
  const run = liveRunBotStateOf(agentId, channelId);
  if (run) return run;
  return finishTracker.isFinished(agentId) ? "terminou" : "";
}

/**
 * React hook returning the agent's live run state (`pensando` / `trabalhando` / `pedindo`), recent finish
 * celebration (`terminou`), or `null` when idle. Only re-renders when THIS agent's derived state string changes.
 */
export function useAgentLiveBotState(agentId: string | null | undefined, channelId?: string): BotKitState | null {
  const value = useSyncExternalStore<BotKitState | "">(
    subscribe,
    () => snapshotOf(agentId, channelId),
    () => "",
  );
  return value === "" ? null : value;
}

/** Resets all published streams and celebration timers (tests). */
export function resetBotLiveState(): void {
  channelStreams.clear();
  lastChannelAgentState.clear();
  finishTracker.reset();
  notify();
}
