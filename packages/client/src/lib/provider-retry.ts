import type { TFunction } from "i18next";
import { workDuration } from "./long-work";

/**
 * A run whose provider failed the turn for now while its brain asks again (`agent.retrying`): the working line says
 * which attempt, how long it has been trying and, when the brain said how long it waits, the countdown to the next
 * try. Times are this device's clock: the server's `at` only orders events.
 */
export interface LiveRetry {
  attempt: number;
  /** When this device saw the first try fail. */
  since: number;
  /** When it saw the latest one. */
  at: number;
  /** How long the brain waits before the next try, when it says. */
  delayMs: number | null;
}

/** The retry after an `agent.retrying` event; `null` clears it. */
export function nextRetry(
  prev: LiveRetry | undefined,
  retry: { attempt: number; delayMs: number | null } | null,
  now: number,
): LiveRetry | undefined {
  if (!retry) return undefined;
  return { attempt: retry.attempt, since: prev?.since ?? now, at: now, delayMs: retry.delayMs };
}

/** Where a retry stands at `now`: how long it has been trying and the wait left for the next try (0 once due). */
export function retryNow(retry: LiveRetry, now: number): { attempt: number; elapsedMs: number; waitMs: number | null } {
  return {
    attempt: retry.attempt,
    elapsedMs: Math.max(0, now - retry.since),
    waitMs: retry.delayMs === null ? null : Math.max(0, retry.at + retry.delayMs - now),
  };
}

/** "Trying again in 12 s · attempt 2", or "Trying again · attempt 3 · for 40 s" once the try is due. */
export function retryWords(t: TFunction, retry: LiveRetry, now = Date.now()): string {
  const r = retryNow(retry, now);
  if (r.waitMs !== null && r.waitMs >= 1000)
    return t("chat.retry.next", { attempt: r.attempt, seconds: Math.ceil(r.waitMs / 1000) });
  const s = Math.max(1, Math.round(r.elapsedMs / 1000));
  const elapsed = s < 60 ? t("chat.work.seconds", { n: s }) : workDuration(t, r.elapsedMs);
  return t("chat.retry.trying", { attempt: r.attempt, elapsed });
}
