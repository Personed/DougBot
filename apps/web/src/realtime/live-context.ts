import type {
  AgentQuestion,
  ConnectionStatus,
  ConsultsState,
  MemoryUpdate,
  RealtimeConnection,
  ReceiptsState,
  SecretRequest,
  StreamsState,
  TypingState,
} from "@talos/client";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { StreamsStore } from "./context";

/** `O Theo só responde a Walter.` per channel: only for me, never stored. */
export interface LiveNotice {
  key: string;
  agentId: string;
  threadId: string | null;
  messageId: string;
  /** `channel.agents_denied` (this channel's exceptions, ADR 0134) or the agent's audience, with what words it. */
  code?: string;
  params?: Record<string, unknown>;
}

export interface LiveMemoryCard {
  key: string;
  agentId: string;
  threadId: string;
  update: MemoryUpdate;
}

/** Live state shared by the channel and the sidebar: runs, receipts and who is typing. */
export interface LiveState {
  streams: StreamsState;
  receipts: ReceiptsState;
  typing: TypingState;
  /** Latest state of agent questions (answered elsewhere, or by us). */
  questions: Record<string, AgentQuestion>;
  /** Latest state of secret requests (answered here or elsewhere; ADR 0027). */
  secrets: Record<string, SecretRequest>;
  /** `memory.updated` cards per channel (live; they aren't in the message list). */
  memory: Record<string, LiveMemoryCard[]>;
  /** `O Theo só responde a Walter.` per channel: only for me, never stored. */
  notices: Record<string, LiveNotice[]>;
  /** Stopped runs someone continued (`run.continued`, or our own "Continuar"): run id -> the new run's id. */
  continued: Record<string, string | null>;
  /** Agents asking other agents right now (`agent.consulting` / `agent.consulted`), by the asking run. */
  consults: ConsultsState;
}

export const EMPTY_LIVE_STATE: LiveState = {
  streams: { runs: {}, finished: {} },
  receipts: {},
  typing: {},
  questions: {},
  secrets: {},
  memory: {},
  notices: {},
  continued: {},
  consults: {},
};

export interface RealtimeValue {
  connection: RealtimeConnection | null;
  streams: StreamsStore;
}

export const RealtimeContext = createContext<RealtimeValue | null>(null);

export interface BridgeStoreHandle {
  store: StreamsStore;
  attach: (real: StreamsStore | null) => void;
}

/**
 * Stable StreamsStore facade used before the heavy `realtime/context` runtime chunk mounts.
 * Delegates `get`/`subscribe` seamlessly, forwards mutations once attached, and requests runtime load on demand.
 */
export function createBridgeStore(onDemand: () => void): BridgeStoreHandle {
  let real: StreamsStore | null = null;
  let unsubReal: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const pending: Array<(s: StreamsStore) => void> = [];
  const notify = () => {
    for (const l of listeners) l();
  };

  const attach = (next: StreamsStore | null) => {
    unsubReal?.();
    unsubReal = null;
    real = next;
    if (next) {
      unsubReal = next.subscribe(notify);
      const queued = pending.splice(0, pending.length);
      for (const run of queued) run(next);
    }
    notify();
  };

  const store = new Proxy(
    {
      get: () => (real ? real.get() : EMPTY_LIVE_STATE),
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      sweep: () => (real ? real.sweep() : []),
    } as unknown as StreamsStore,
    {
      get(target, prop, receiver) {
        if (Reflect.has(target, prop)) return Reflect.get(target, prop, receiver);
        return (...args: unknown[]) => {
          onDemand();
          if (real) {
            const fn = real[prop as keyof StreamsStore];
            if (typeof fn === "function") return (fn as (...a: unknown[]) => unknown)(...args);
          } else {
            pending.push((s) => {
              const fn = s[prop as keyof StreamsStore];
              if (typeof fn === "function") (fn as (...a: unknown[]) => unknown)(...args);
            });
          }
          return undefined;
        };
      },
    },
  );

  return { store, attach };
}

let quietBridge: StreamsStore | null = null;
const getQuietStore = () => {
  quietBridge ??= createBridgeStore(() => {}).store;
  return quietBridge;
};

export function useRealtime() {
  const value = useContext(RealtimeContext);
  if (!value) throw new Error("useRealtime must be used inside RealtimeProvider");
  return value;
}

/** The workspace's socket, for what listens to its person's own events (a voice room's signals, ADR doug-0006). */
export const useRealtimeConnection = () => useContext(RealtimeContext)?.connection ?? null;

export function useLiveStore() {
  return useRealtime().streams;
}

function shallowEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  }
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const ka = Object.keys(ra);
  const kb = Object.keys(rb);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && Object.is(ra[k], rb[k]));
}

/**
 * Subscribes to a slice of the live store; re-renders only when that slice
 * changes (`isEqual`), so a streaming delta re-renders the streaming row, not
 * the whole timeline.
 */
export function useLive<T>(select: (state: LiveState) => T, isEqual: (a: T, b: T) => boolean = Object.is): T {
  const store = useContext(RealtimeContext)?.streams ?? getQuietStore();
  const selectRef = useRef(select);
  selectRef.current = select;
  const [value, setValue] = useState(() => select(store.get()));
  const valueRef = useRef(value);
  valueRef.current = value;
  const derived = select(store.get());
  const changed = !isEqual(value, derived) && !shallowEqual(value, derived);
  const derivedRef = useRef(derived);
  const changedRevRef = useRef(0);
  if (changed) {
    derivedRef.current = derived;
    changedRevRef.current += 1;
  }
  const changedRev = changedRevRef.current;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the selector and isEqual are read through refs
  useEffect(() => {
    const check = () => {
      const next = selectRef.current(store.get());
      // As the render's check: a selector that builds a new array of the same items re-renders nothing per delta.
      if (!isEqual(valueRef.current, next) && !shallowEqual(valueRef.current, next)) {
        valueRef.current = next;
        setValue(() => next);
      }
    };
    check();
    return store.subscribe(check);
  }, [store]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: derived value is held in derivedRef
  useEffect(() => {
    if (!changed) return;
    const next = derivedRef.current;
    if (!isEqual(valueRef.current, next) && !shallowEqual(valueRef.current, next)) {
      valueRef.current = next;
      setValue(() => next);
    }
  }, [changed, changedRev]);
  return changed ? derived : value;
}

export function useStreams<T>(select: (state: StreamsState) => T, isEqual?: (a: T, b: T) => boolean): T {
  return useLive((s) => select(s.streams), isEqual);
}

export function useConnectionStatus(): ConnectionStatus {
  const { connection } = useRealtime();
  const [status, setStatus] = useState<ConnectionStatus>(connection?.status ?? "idle");
  useEffect(() => {
    if (!connection) {
      setStatus("idle");
      return;
    }
    setStatus(connection.status);
    return connection.onStatus(setStatus);
  }, [connection]);
  return status;
}
