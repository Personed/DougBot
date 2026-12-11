import type { BrainIdleTier } from "@talos/adapters/machine-protocol";

/**
 * Bounded hold tracker for idle CLI sessions with background work (`docs/adr/doug-0095-idle-cli-sessions-and-process-cleanup.md` §2).
 * A missed task-end event or forgotten background terminal cannot pin a CLI process in memory forever:
 * - `WORK_HOLD_QUIET_MS` (30 min): max idle time without any change in held-work state;
 * - `WORK_HOLD_MAX_MS` (4 h): absolute ceiling from when the hold started, even if tasks keep changing;
 * - `WORK_HOLD_LOW_MEM_QUIET_MS` (10 min): quiet ceiling applied under `low` or `critical` memory pressure.
 */
export const WORK_HOLD_QUIET_MS = 30 * 60_000;
export const WORK_HOLD_MAX_MS = 4 * 3600_000;
export const WORK_HOLD_LOW_MEM_QUIET_MS = 10 * 60_000;

export class WorkHoldTracker {
  private state: { since: number; changedAt: number; key: string } | null = null;

  update(active: boolean, now: number, changedOrKey?: boolean | string): void {
    if (!active) {
      this.state = null;
      return;
    }
    const key = typeof changedOrKey === "string" ? changedOrKey : "";
    if (!this.state) {
      this.state = { since: now, changedAt: now, key };
      return;
    }
    if (changedOrKey === true || (typeof changedOrKey === "string" && this.state.key !== key)) {
      this.state.changedAt = now;
      if (typeof changedOrKey === "string") this.state.key = key;
    }
  }

  touch(now: number): void {
    if (this.state) this.state.changedAt = now;
  }

  isHeld(now: number, quietLimitMs = WORK_HOLD_QUIET_MS): boolean {
    if (!this.state) return false;
    if (now - this.state.since >= WORK_HOLD_MAX_MS) return false;
    if (now - this.state.changedAt >= quietLimitMs) return false;
    return true;
  }

  get active(): boolean {
    return this.state !== null;
  }

  clear(): void {
    this.state = null;
  }
}

export interface IdleCandidate {
  since: number;
  spare: boolean;
  tier?: BrainIdleTier;
}

/** Negative when `a` should close before `b`: non-`spare` first, `default` before `coding`, oldest `since` first. */
export function compareIdleCandidates(a: IdleCandidate, b: IdleCandidate): number {
  const aSpare = a.spare ? 1 : 0;
  const bSpare = b.spare ? 1 : 0;
  if (aSpare !== bSpare) return aSpare - bSpare;
  const aCoding = a.tier === "coding" ? 1 : 0;
  const bCoding = b.tier === "coding" ? 1 : 0;
  if (aCoding !== bCoding) return aCoding - bCoding;
  return a.since - b.since;
}
