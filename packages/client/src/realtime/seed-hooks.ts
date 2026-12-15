import type { ActiveRun, Message, OpenConsult } from "../api/types";

/** Optional realtime seed/reconciliation callbacks registered once realtime modules load. */
export interface RealtimeSeedHooks {
  reconcileRuns?: (channelId: string, runs: ActiveRun[], askedAt: number) => void;
  publishConsults?: (orgId: string, channelId: string, consults: OpenConsult[], askedAt: number) => void;
  seedMessages?: (channelId: string, messages: Message[]) => void;
}

const hooks: RealtimeSeedHooks = {};

/** Registers realtime hooks lazily when realtime modules are imported. */
export function registerRealtimeSeedHooks(next: Partial<RealtimeSeedHooks>): void {
  Object.assign(hooks, next);
}

/** Returns the currently registered realtime hooks (empty until realtime modules load). */
export function getRealtimeSeedHooks(): RealtimeSeedHooks {
  return hooks;
}
