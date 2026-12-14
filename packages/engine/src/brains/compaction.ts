import { type BrainCompactionStatus, type BrainCompactionTrigger, SESSION_COMPACTION_PROTOCOL } from "@talos/adapters";
import { and, desc, type Executor, eq, isNull, schema } from "@talos/db";
import type { BrainKind } from "./types";

/**
 * Pre-turn context compaction state machine, safety brakes and `brain_sessions` persistence
 * (docs/adr/doug-0093-stable-cli-session.md).
 *
 * Rules:
 * - Missing usage is `null`, never coerced to `0`.
 * - Unknown context window is `null`, never guessed to a fixed ceiling.
 * - Pre-turn trigger: `lastUsedTokens + ceil(inputChars / 4) >= 0.8 * window` (or `compactionPending` from retries),
 *   guarded by minimum growth `max(1024, floor(window * 0.05))` since the last compaction.
 * - Brakes: 2 consecutive compactions leaving >= 70% pause auto-compaction (`context_compaction_ineffective`, resets
 *   below 70%); 2 consecutive failures/timeouts pause auto-compaction (`context_compaction_stopped`, resets on
 *   successful compaction or occupancy < 80%).
 * - Provider retries: on the 3rd retry in a turn, emit `provider_retrying` once; if occupancy >= 50% and the provider
 *   supports requested compaction or handoff, mark `compactionPending = true` for the next turn.
 */

export const CONTEXT_COMPACTION_THRESHOLD = 0.8;
export const INEFFECTIVE_COMPACTION_SHARE = 0.7;
export const INEFFECTIVE_COMPACTION_LIMIT = 2;
export const FAILED_COMPACTION_LIMIT = 2;
export const RETRY_COMPACTION_SHARE = 0.5;
export const RETRY_NOTICE_ATTEMPTS = 3;
export const CHARACTERS_PER_TOKEN = 4;
export const DEFAULT_COMPACTION_TIMEOUT_MS = 120_000;

export const minimumGrowth = (window: number): number => Math.max(1024, Math.floor(window * 0.05));

export type CompactionMode = "native" | "events" | "handoff" | "unsupported";
export type CompactionStoppedReason = "ineffective" | "failed" | null;
export type CompactionBrakeNoticeKind = "context_compaction_ineffective" | "context_compaction_stopped";

export type BrainSessionRow = typeof schema.brainSessions.$inferSelect;

export interface CompactionState {
  lastUsedTokens: number | null;
  contextWindow: number | null;
  compactionPending: boolean;
  compactionInstructions: string | null;
  compactionStoppedReason: CompactionStoppedReason;
  ineffectiveCompactions: number;
  failedCompactions: number;
  lastCompactedTokens: number | null;
}

export const EMPTY_COMPACTION_STATE: CompactionState = {
  lastUsedTokens: null,
  contextWindow: null,
  compactionPending: false,
  compactionInstructions: null,
  compactionStoppedReason: null,
  ineffectiveCompactions: 0,
  failedCompactions: 0,
  lastCompactedTokens: null,
};

/** Provider ownership table for pre-turn compaction (docs/adr/doug-0093-stable-cli-session.md §5). */
export function compactionModeOf(kind: BrainKind, protocol: number | null | undefined): CompactionMode {
  if (kind === "claude_code") return "native";
  if (kind === "codex") return (protocol ?? 0) >= SESSION_COMPACTION_PROTOCOL ? "events" : "unsupported";
  if (kind === "antigravity") return "handoff";
  return "unsupported";
}

/**
 * Real window to judge occupancy against: when the user explicitly configured `agents.context_tokens`, take the
 * smaller of the provider's reported window and that limit; otherwise use only the reported window (null if unknown).
 */
export function effectiveWindow(
  sessionWindow: number | null | undefined,
  explicitAgentLimit: number | null | undefined,
): number | null {
  const reported =
    typeof sessionWindow === "number" && Number.isFinite(sessionWindow) && sessionWindow > 0
      ? Math.round(sessionWindow)
      : null;
  const limit =
    typeof explicitAgentLimit === "number" && Number.isFinite(explicitAgentLimit) && explicitAgentLimit > 0
      ? Math.round(explicitAgentLimit)
      : null;
  if (reported !== null && limit !== null) return Math.min(reported, limit);
  return reported ?? limit;
}

export interface PreTurnCompactionPlan {
  action: "none" | "compact_first" | "rotate_handoff";
  estimatedTokens: number | null;
  window: number | null;
}

/** Decides whether to compact (or rotate via handoff) before sending the turn's input. */
export function planPreTurnCompaction(
  state: CompactionState,
  mode: CompactionMode,
  inputText: string,
  explicitAgentLimit?: number | null,
  options?: { autoCompact?: boolean },
): PreTurnCompactionPlan {
  const window = effectiveWindow(state.contextWindow, explicitAgentLimit);
  if (mode === "unsupported") {
    return { action: "none", estimatedTokens: null, window };
  }
  const action = mode === "handoff" ? "rotate_handoff" : "compact_first";
  // Explicit/pending compaction runs even when auto-compaction is turned off or a brake was hit.
  if (state.compactionPending) {
    return { action, estimatedTokens: state.lastUsedTokens, window };
  }
  if (options?.autoCompact === false || mode === "native") {
    return { action: "none", estimatedTokens: null, window };
  }
  if (state.compactionStoppedReason !== null) {
    return { action: "none", estimatedTokens: null, window };
  }
  if (state.lastUsedTokens === null || window === null) {
    return { action: "none", estimatedTokens: null, window };
  }
  if (state.lastCompactedTokens !== null && state.lastUsedTokens < state.lastCompactedTokens + minimumGrowth(window)) {
    return { action: "none", estimatedTokens: state.lastUsedTokens, window };
  }
  const estimatedInput = Math.ceil(inputText.length / CHARACTERS_PER_TOKEN);
  const estimatedTokens = state.lastUsedTokens + estimatedInput;
  if (estimatedTokens / window >= CONTEXT_COMPACTION_THRESHOLD) {
    return { action, estimatedTokens, window };
  }
  return { action: "none", estimatedTokens, window };
}

export interface CompactionOutcome {
  next: CompactionState;
  notice?: { kind: CompactionBrakeNoticeKind; percent?: number };
  /** True when compaction completed without reporting post-compaction token usage (evaluate on next `usage`). */
  awaitingPostCompactionUsage?: boolean;
}

/** Folds a runner `compaction` event into the session's compaction state and brake counters. */
export function onCompactionResult(
  state: CompactionState,
  event: {
    status: BrainCompactionStatus;
    trigger?: BrainCompactionTrigger;
    usedTokens?: number;
    contextWindow?: number;
    reason?: string;
  },
  explicitAgentLimit?: number | null,
): CompactionOutcome {
  if (event.status === "started") return { next: state };
  if (event.status === "unsupported") {
    return { next: { ...state, compactionPending: false, compactionInstructions: null } };
  }
  if (event.status === "failed" || event.status === "timed_out") {
    const failedCompactions = state.failedCompactions + 1;
    const stoppedNow = failedCompactions >= FAILED_COMPACTION_LIMIT;
    const next: CompactionState = {
      ...state,
      compactionPending: false,
      compactionInstructions: null,
      failedCompactions,
      lastCompactedTokens: state.lastUsedTokens,
      compactionStoppedReason: stoppedNow ? "failed" : state.compactionStoppedReason,
    };
    return {
      next,
      ...(failedCompactions === FAILED_COMPACTION_LIMIT ? { notice: { kind: "context_compaction_stopped" } } : {}),
    };
  }
  // status === "completed"
  const contextWindow =
    typeof event.contextWindow === "number" && Number.isFinite(event.contextWindow) && event.contextWindow > 0
      ? Math.round(event.contextWindow)
      : state.contextWindow;
  const used =
    typeof event.usedTokens === "number" && Number.isFinite(event.usedTokens) && event.usedTokens >= 0
      ? Math.round(event.usedTokens)
      : null;
  const clearedFailed = state.compactionStoppedReason === "failed" ? null : state.compactionStoppedReason;
  if (used === null) {
    return {
      next: {
        ...state,
        contextWindow,
        compactionPending: false,
        compactionInstructions: null,
        failedCompactions: 0,
        compactionStoppedReason: clearedFailed,
        lastCompactedTokens: state.lastUsedTokens,
      },
      awaitingPostCompactionUsage: true,
    };
  }
  const window = effectiveWindow(contextWindow, explicitAgentLimit);
  let ineffectiveCompactions = state.ineffectiveCompactions;
  let compactionStoppedReason = clearedFailed;
  let notice: CompactionOutcome["notice"];
  if (window !== null) {
    const share = used / window;
    if (share >= INEFFECTIVE_COMPACTION_SHARE) {
      ineffectiveCompactions += 1;
      if (ineffectiveCompactions >= INEFFECTIVE_COMPACTION_LIMIT) {
        compactionStoppedReason = "ineffective";
        if (ineffectiveCompactions === INEFFECTIVE_COMPACTION_LIMIT) {
          notice = { kind: "context_compaction_ineffective", percent: Math.round(share * 100) };
        }
      }
    } else {
      ineffectiveCompactions = 0;
      compactionStoppedReason = null;
    }
  }
  return {
    next: {
      lastUsedTokens: used,
      contextWindow,
      compactionPending: false,
      compactionInstructions: null,
      compactionStoppedReason,
      ineffectiveCompactions,
      failedCompactions: 0,
      lastCompactedTokens: used,
    },
    ...(notice ? { notice } : {}),
  };
}

/**
 * Folds real per-call usage (`lastContextTokens` and `contextWindow`) into the session budget.
 * Never overwrites `lastUsedTokens` with 0 when absent. Evaluates post-compaction brake when a native compaction
 * completed without reporting `usedTokens`.
 */
export function onUsageObserved(
  state: CompactionState,
  usage: { lastContextTokens?: number | null; contextWindow?: number | null },
  explicitAgentLimit?: number | null,
  awaitingPostCompactionUsage = false,
): { next: CompactionState; notice?: { kind: CompactionBrakeNoticeKind; percent?: number } } {
  const contextWindow =
    typeof usage.contextWindow === "number" && Number.isFinite(usage.contextWindow) && usage.contextWindow > 0
      ? Math.round(usage.contextWindow)
      : state.contextWindow;
  const used =
    typeof usage.lastContextTokens === "number" &&
    Number.isFinite(usage.lastContextTokens) &&
    usage.lastContextTokens > 0
      ? Math.round(usage.lastContextTokens)
      : null;
  if (used === null) {
    return { next: contextWindow === state.contextWindow ? state : { ...state, contextWindow } };
  }
  const window = effectiveWindow(contextWindow, explicitAgentLimit);
  let ineffectiveCompactions = state.ineffectiveCompactions;
  let failedCompactions = state.failedCompactions;
  let compactionStoppedReason = state.compactionStoppedReason;
  let lastCompactedTokens = state.lastCompactedTokens;
  let notice: { kind: CompactionBrakeNoticeKind; percent?: number } | undefined;

  if (awaitingPostCompactionUsage) {
    lastCompactedTokens = used;
    if (window !== null) {
      const share = used / window;
      if (share >= INEFFECTIVE_COMPACTION_SHARE) {
        ineffectiveCompactions += 1;
        if (ineffectiveCompactions >= INEFFECTIVE_COMPACTION_LIMIT) {
          compactionStoppedReason = "ineffective";
          if (ineffectiveCompactions === INEFFECTIVE_COMPACTION_LIMIT) {
            notice = { kind: "context_compaction_ineffective", percent: Math.round(share * 100) };
          }
        }
      } else {
        ineffectiveCompactions = 0;
        if (compactionStoppedReason === "ineffective") compactionStoppedReason = null;
      }
    }
  }

  if (window !== null) {
    const share = used / window;
    if (share < INEFFECTIVE_COMPACTION_SHARE) {
      ineffectiveCompactions = 0;
      if (compactionStoppedReason === "ineffective") compactionStoppedReason = null;
    }
    if (share < CONTEXT_COMPACTION_THRESHOLD) {
      failedCompactions = 0;
      if (compactionStoppedReason === "failed") compactionStoppedReason = null;
      if (!awaitingPostCompactionUsage) lastCompactedTokens = null;
    }
  }

  return {
    next: {
      lastUsedTokens: used,
      contextWindow,
      compactionPending: state.compactionPending,
      compactionInstructions: state.compactionInstructions,
      compactionStoppedReason,
      ineffectiveCompactions,
      failedCompactions,
      lastCompactedTokens,
    },
    ...(notice ? { notice } : {}),
  };
}

/**
 * Handles a provider retry event in the current turn. On the 3rd retry (deduplicated via `alreadyNoticed`), returns
 * `notify: true`; when occupancy is >= 50% and the provider supports pre-turn compaction or handoff, sets
 * `compactionPending = true` for the next turn.
 */
export function onProviderRetry(
  state: CompactionState,
  attempt: number,
  mode: CompactionMode,
  explicitAgentLimit: number | null | undefined,
  alreadyNoticed: boolean,
): { next: CompactionState; notify: boolean; largeContext: boolean } {
  if (attempt < RETRY_NOTICE_ATTEMPTS || alreadyNoticed) {
    return { next: state, notify: false, largeContext: false };
  }
  const window = effectiveWindow(state.contextWindow, explicitAgentLimit);
  const large =
    state.lastUsedTokens !== null && window !== null && state.lastUsedTokens / window >= RETRY_COMPACTION_SHARE;
  const canSchedule = (mode === "events" || mode === "handoff") && state.compactionStoppedReason === null;
  const schedule = large && canSchedule;
  return {
    next: schedule ? { ...state, compactionPending: true } : state,
    notify: true,
    largeContext: schedule,
  };
}

export function compactionStateOf(row: BrainSessionRow | null | undefined): CompactionState {
  if (!row) return { ...EMPTY_COMPACTION_STATE };
  return {
    lastUsedTokens: row.lastUsedTokens ?? null,
    contextWindow: row.contextWindow ?? null,
    compactionPending: row.compactionPending === true,
    compactionInstructions: row.compactionInstructions ?? null,
    compactionStoppedReason: row.compactionStoppedReason ?? null,
    ineffectiveCompactions: row.ineffectiveCompactions ?? 0,
    failedCompactions: row.failedCompactions ?? 0,
    lastCompactedTokens: row.lastCompactedTokens ?? null,
  };
}

/** Loads a `brain_sessions` row by its session id (scoped to `orgId`). */
export async function loadBrainSession(
  db: Executor,
  orgId: string,
  sessionId: string,
): Promise<BrainSessionRow | null> {
  const [row] = await db
    .select()
    .from(schema.brainSessions)
    .where(and(eq(schema.brainSessions.orgId, orgId), eq(schema.brainSessions.id, sessionId)))
    .limit(1);
  return row ?? null;
}

/** Loads the most recently updated `brain_sessions` row for a conversation/thread (and optional agent). */
export async function loadLatestConversationBrainSession(
  db: Executor,
  orgId: string,
  channelId: string,
  opts: { threadRootId?: string | null; agentId?: string | null } = {},
): Promise<BrainSessionRow | null> {
  const [row] = await db
    .select()
    .from(schema.brainSessions)
    .where(
      and(
        eq(schema.brainSessions.orgId, orgId),
        eq(schema.brainSessions.channelId, channelId),
        opts.threadRootId
          ? eq(schema.brainSessions.threadRootId, opts.threadRootId)
          : isNull(schema.brainSessions.threadRootId),
        ...(opts.agentId ? [eq(schema.brainSessions.agentId, opts.agentId)] : []),
      ),
    )
    .orderBy(desc(schema.brainSessions.updatedAt))
    .limit(1);
  return row ?? null;
}

/** Ensures a `brain_sessions` row exists for this session id, preserving any existing budget telemetry. */
export async function ensureBrainSession(
  db: Executor,
  input: {
    id: string;
    orgId: string;
    agentId: string;
    channelId: string;
    threadRootId: string | null;
    provider: string;
    machineId: string | null;
    accountId: string | null;
    pinnedModel?: string | null;
    standingKey?: string | null;
  },
  now = new Date(),
): Promise<BrainSessionRow> {
  const { brainSessions } = schema;
  const [row] = await db
    .insert(brainSessions)
    .values({
      id: input.id,
      orgId: input.orgId,
      agentId: input.agentId,
      channelId: input.channelId,
      threadRootId: input.threadRootId,
      provider: input.provider,
      machineId: input.machineId,
      accountId: input.accountId,
      pinnedModel: input.pinnedModel ?? null,
      standingKey: input.standingKey ?? null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: brainSessions.id,
      set: {
        updatedAt: now,
        ...(input.pinnedModel !== undefined ? { pinnedModel: input.pinnedModel } : {}),
        ...(input.standingKey !== undefined ? { standingKey: input.standingKey } : {}),
      },
    })
    .returning();
  if (!row) throw new Error("brain_sessions upsert returned nothing");
  return row;
}

/** Persists updated compaction budget and brake counters for a session. */
export async function saveBrainSessionBudget(
  db: Executor,
  orgId: string,
  sessionId: string,
  state: CompactionState,
  now = new Date(),
): Promise<void> {
  await db
    .update(schema.brainSessions)
    .set({
      lastUsedTokens: state.lastUsedTokens,
      contextWindow: state.contextWindow,
      compactionPending: state.compactionPending,
      compactionInstructions: state.compactionInstructions,
      compactionStoppedReason: state.compactionStoppedReason,
      ineffectiveCompactions: state.ineffectiveCompactions,
      failedCompactions: state.failedCompactions,
      lastCompactedTokens: state.lastCompactedTokens,
      updatedAt: now,
    })
    .where(and(eq(schema.brainSessions.orgId, orgId), eq(schema.brainSessions.id, sessionId)));
}
