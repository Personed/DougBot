/**
 * Shared bot avatar state resolution and celebration tracking for web and mobile
 * (docs/adr/doug-0083-bot-alive.md, docs/adr/doug-0084-avatar-motion.md).
 *
 * Pure, DOM-free and React-Native-free so both apps derive the exact same kit state (`ok`, `pensando`, `trabalhando`,
 * `pedindo`, `terminou`, `dormindo`) from live runs (`botStateOfRun`/`botStateIn`), presence, and explicit modes.
 */
import type { RunBotState } from "../realtime/streams";

export type BotKitState = "ok" | "pensando" | "trabalhando" | "pedindo" | "terminou" | "dormindo";

/** The states an agent's photo is animated in (docs/adr/doug-0167-animated-agent-pictures.md). */
export type PhotoMoodKey = "idle" | "working" | "waiting" | "sleeping";

/** Which animated photo a face in `estado` shows; the web's twin is `photoMoodOf` in packages/ui's Avatar. */
export function photoMoodOfState(estado: BotKitState): PhotoMoodKey {
  if (estado === "trabalhando") return "working";
  if (estado === "pedindo") return "waiting";
  if (estado === "dormindo") return "sleeping";
  return "idle";
}

/**
 * How long a face holds `terminou` after a run finishes: a hair over the avatar kit's 3.87 s celebration turn
 * (`DONE_TURN_S`) so the turn is never cut short.
 */
export const FINISHED_HOLD_MS = 4000;

export interface FinishTracker {
  /** Records that `agentId` just finished a reply; notifies listeners and schedules expiry. */
  markFinished(agentId: string, now?: number): void;
  /** Whether `agentId` is currently within its celebration window. */
  isFinished(agentId: string, now?: number): boolean;
  /**
   * Tracks a transition of an agent's run state (`prev` → `next`): leaving `pensando` or `trabalhando` back to idle
   * triggers celebration; leaving `pedindo` (a wait that ended) does not.
   */
  onTransition(agentId: string, prev: RunBotState | null, next: RunBotState | null, now?: number): boolean;
  /** Subscribes to celebration state changes (compatible with `useSyncExternalStore`). */
  subscribe(listener: () => void): () => void;
  /** Clears all pending timers and entries (tests / sign-out). */
  reset(): void;
}

/**
 * Shared celebration tracker: when a run finishes in one place (a chat, a list, a header), every mounted face of that
 * agent celebrates together, including a reply's message row that mounts right as the live row disappears.
 */
export function createFinishTracker(holdMs = FINISHED_HOLD_MS): FinishTracker {
  const finishedUntil = new Map<string, number>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const l of listeners) l();
  };

  const markFinished = (agentId: string, now = Date.now()) => {
    const until = now + holdMs;
    finishedUntil.set(agentId, until);
    const prevTimer = timers.get(agentId);
    if (prevTimer !== undefined) clearTimeout(prevTimer);
    notify();
    const timer = setTimeout(() => {
      timers.delete(agentId);
      if ((finishedUntil.get(agentId) ?? 0) <= Date.now()) {
        finishedUntil.delete(agentId);
        notify();
      }
    }, holdMs + 20);
    timers.set(agentId, timer);
  };

  return {
    markFinished,
    isFinished(agentId, now = Date.now()) {
      const until = finishedUntil.get(agentId);
      if (until === undefined) return false;
      if (until <= now) {
        finishedUntil.delete(agentId);
        return false;
      }
      return true;
    },
    onTransition(agentId, prev, next, now = Date.now()) {
      if (prev !== null && prev !== "pedindo" && next === null) {
        markFinished(agentId, now);
        return true;
      }
      return false;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    reset() {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      finishedUntil.clear();
      notify();
    },
  };
}

export interface ResolveBotStateInput {
  /** Explicit kit state override (wins over everything except `bodyless`). */
  estado?: BotKitState | undefined;
  /** Away on a routine (`bodyless`): dimmed sleeping state. */
  bodyless?: boolean | undefined;
  /** Explicit held expression (sign-in, hello, celebration). */
  expression?: string | undefined;
  /** Live run state from `botStateOfRun`/`botStateIn`. */
  runState?: RunBotState | null | undefined;
  /** Whether the agent just finished a reply (within `FINISHED_HOLD_MS`). */
  finished?: boolean | undefined;
  /** Legacy/explicit mobile mode (`idle`, `run`, `think`, `rest`, `sleep`). */
  mode?: "idle" | "run" | "think" | "rest" | "sleep" | undefined;
  /** Live agent presence (`online`, `working`, `waiting`, `out`, `offline`, `busy`). */
  presence?: string | null | undefined;
  /** Whether the agent is waiting on the person's approval/answer. */
  waiting?: boolean | undefined;
  /** Out of office / paused. */
  asleep?: boolean | undefined;
}

/**
 * Resolves the avatar kit 0.3 state from live runs, celebration, presence, and explicit props.
 * Matches the web's `AgentAvatar` + `Avatar` precedence so an agent shows the exact same expression everywhere.
 */
export function resolveBotState(input: ResolveBotStateInput): BotKitState {
  if (input.bodyless) return "dormindo";
  if (input.estado) return input.estado;
  if (input.expression === "happy" || input.expression === "star" || input.expression === "heart") return "terminou";
  if (input.expression === "surprised") return "pedindo";
  if (input.expression === "closed") return "trabalhando";
  if (input.runState) return input.runState;
  const asks = input.waiting === true || input.presence === "waiting";
  if (input.finished && !asks) return "terminou";
  if (input.mode === "run") return "trabalhando";
  if (input.mode === "think") return "pensando";
  if (input.mode === "sleep") return "dormindo";
  if (asks) return "pedindo";
  if (input.presence === "working" || input.presence === "busy") return "trabalhando";
  if (input.asleep || input.presence === "offline" || input.presence === "out") return "dormindo";
  return "ok";
}

/** Whether a kit state represents active work (priority boost in the live avatar budget). */
export function isWorkingBotState(estado: BotKitState): boolean {
  return estado === "pensando" || estado === "trabalhando" || estado === "pedindo" || estado === "terminou";
}
