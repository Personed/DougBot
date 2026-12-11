/**
 * Pure transparency-gate, late-joiner repost window, and local `notes stop` matcher
 * (docs/adr/doug-0126-meeting-bot.md). Chat text stays inside `meeting-bot`; only
 * `stop_requested` ever leaves the container.
 */

export interface ObservedParticipant {
  id: string | null;
  name: string;
}

export const LATE_JOIN_DELAY_MS = 10_000;
export const REPOST_COOLDOWN_MS = 60_000;
export const UNREADABLE_LIST_REPOST_MS = 5 * 60_000;
export const CHAT_LOST_TIMEOUT_MS = 30_000;

/** Exact match for `notes stop`, ignoring case, surrounding whitespace, and optional leading `@`. */
export function isStopCommand(rawText: string, sessionCode: string): boolean {
  if (rawText.includes(sessionCode)) return false;
  const normalized = rawText.trim().toLowerCase().replace(/^@+/, "").replace(/\s+/g, " ");
  return normalized === "notes stop";
}

/**
 * Computes the single repost timestamp for late joiners (`max(arrival + 10 s, lastNotice + 60 s)`),
 * guaranteeing at most 60 s before a late joiner sees the notice.
 */
export function nextLateJoinRepostAt(firstArrivalMs: number, lastNoticeMs: number): number {
  return Math.max(firstArrivalMs + LATE_JOIN_DELAY_MS, lastNoticeMs + REPOST_COOLDOWN_MS);
}

/**
 * Tracks whether a genuinely new participant joined:
 * 1. Prefer platform `id` when present;
 * 2. Otherwise track `name -> maxCountSeen` (two "João"s count as two people);
 * 3. If the roster is unreadable (`participants === null`), fall back to totalCount increase.
 */
export class ParticipantTracker {
  private seenIds = new Set<string>();
  private maxNameCounts = new Map<string, number>();
  private maxTotalCount = 0;

  seed(participants: ObservedParticipant[] | null, totalCount: number) {
    this.maxTotalCount = Math.max(this.maxTotalCount, totalCount);
    if (!participants) return;
    const counts = new Map<string, number>();
    for (const p of participants) {
      if (p.id) this.seenIds.add(p.id);
      const key = p.name.trim().toLowerCase();
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    for (const [k, c] of counts) {
      this.maxNameCounts.set(k, Math.max(this.maxNameCounts.get(k) ?? 0, c));
    }
  }

  /** Returns true if at least one newly arrived participant was observed in this snapshot. */
  observe(participants: ObservedParticipant[] | null, totalCount: number): boolean {
    let hasNew = false;
    if (!participants) {
      if (totalCount > this.maxTotalCount) {
        this.maxTotalCount = totalCount;
        return true;
      }
      return false;
    }

    const counts = new Map<string, number>();
    for (const p of participants) {
      if (p.id) {
        if (!this.seenIds.has(p.id)) {
          this.seenIds.add(p.id);
          hasNew = true;
        }
      } else {
        const key = p.name.trim().toLowerCase();
        if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    for (const [k, c] of counts) {
      const prev = this.maxNameCounts.get(k) ?? 0;
      if (c > prev) {
        this.maxNameCounts.set(k, c);
        hasNew = true;
      }
    }
    if (totalCount > this.maxTotalCount) {
      this.maxTotalCount = totalCount;
      hasNew = true;
    }
    return hasNew;
  }
}
