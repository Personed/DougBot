import { serialQueue } from "../serial";
import {
  AGENT_IDLE_CLOSE_KEY,
  AGENT_MUTE_TABS_KEY,
  DEFAULT_SETTINGS,
  parseAgentIdleClose,
  parseToggle,
  readStorageKey,
} from "../settings";
import { recordEvent } from "./diagnostics";

/**
 * Lifecycle manager for tabs opened by agents (never user-lent tabs!).
 *
 * - Persists tracked agent tabs in `chrome.storage.local` with `lastUsedAt` and `mutedByUs`.
 * - Auto-forgets a tab if the user claims it (pins it or drags it out of its agent group).
 * - Periodically closes idle agent tabs after the configured interval (default 30 min, configurable).
 * - Never closes the user's last browser window (opens a fresh blank tab first if needed).
 * - Respects mute preference: only unmutes tabs that this extension itself muted.
 */

export const CLEANUP_ALARM = "talos-tab-cleanup";
const STORAGE_KEY = "trackedAgentTabs";

export interface TrackedTab {
  tabId: number;
  lastUsedAt: number;
  groupId: number;
  mutedByUs: boolean;
}

const serialize = serialQueue();
const tracked = new Map<number, TrackedTab>();
let restored: Promise<void> | undefined;
let onChange: (() => void) | null = null;

export function setTabCleanupChangeHandler(handler: () => void) {
  onChange = handler;
}

/** Pure decision helper exported for unit tests. */
export function selectExpiredTabs(
  entries: Iterable<TrackedTab>,
  idleMinutes: number,
  now: number,
  busyTabIds: ReadonlySet<number>,
): number[] {
  if (idleMinutes <= 0) return [];
  const cutoff = now - idleMinutes * 60_000;
  const expired: number[] = [];
  for (const entry of entries) {
    if (busyTabIds.has(entry.tabId)) continue;
    if (entry.lastUsedAt <= cutoff) expired.push(entry.tabId);
  }
  return expired;
}

/** Pure decision helper exported for unit tests: true when the user claimed an agent tab. */
export function wasClaimedByUser(
  entry: TrackedTab,
  change: { pinned?: boolean; groupId?: number },
  tabGroupNone: number,
): boolean {
  if (change.pinned === true) return true;
  if (change.groupId !== undefined && entry.groupId !== tabGroupNone && change.groupId !== entry.groupId) {
    return true;
  }
  return false;
}

function persist() {
  const list = Array.from(tracked.values());
  return serialize(async () => {
    await chrome.storage.local.set({ [STORAGE_KEY]: list }).catch(() => undefined);
  });
}

export function restore(): Promise<void> {
  restored ??= (async () => {
    const raw = await readStorageKey(STORAGE_KEY);
    if (!Array.isArray(raw)) return;
    let changed = false;
    for (const item of raw) {
      if (!item || typeof item !== "object") {
        changed = true;
        continue;
      }
      const t = item as Partial<TrackedTab>;
      if (typeof t.tabId !== "number" || typeof t.lastUsedAt !== "number") {
        changed = true;
        continue;
      }
      const existing = await chrome.tabs.get(t.tabId).catch(() => undefined);
      if (!existing) {
        changed = true;
        continue;
      }
      tracked.set(t.tabId, {
        tabId: t.tabId,
        lastUsedAt: t.lastUsedAt,
        groupId: typeof t.groupId === "number" ? t.groupId : chrome.tabGroups.TAB_GROUP_ID_NONE,
        mutedByUs: t.mutedByUs === true,
      });
    }
    if (changed) await persist();
  })();
  return restored;
}

export async function trackAgentTab(tabId: number, groupId = chrome.tabGroups.TAB_GROUP_ID_NONE): Promise<void> {
  await restore();
  const shouldMute = parseToggle(await readStorageKey(AGENT_MUTE_TABS_KEY), DEFAULT_SETTINGS.agentMuteTabs) === "on";
  let mutedByUs = false;
  if (shouldMute) {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (tab && !tab.mutedInfo?.muted) {
      await chrome.tabs.update(tabId, { muted: true, autoDiscardable: false }).catch(() => undefined);
      mutedByUs = true;
    } else {
      await chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => undefined);
    }
  } else {
    await chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => undefined);
  }
  tracked.set(tabId, {
    tabId,
    lastUsedAt: Date.now(),
    groupId,
    mutedByUs,
  });
  recordEvent("tabs.tracked", { tabId, groupId, mutedByUs });
  await persist();
  onChange?.();
}

export async function updateTrackedGroup(tabId: number, groupId: number): Promise<void> {
  await restore();
  const entry = tracked.get(tabId);
  if (!entry) return;
  entry.groupId = groupId;
  entry.lastUsedAt = Date.now();
  await persist();
}

export async function touchAgentTab(tabId: number): Promise<void> {
  await restore();
  const entry = tracked.get(tabId);
  if (!entry) return;
  entry.lastUsedAt = Date.now();
  await persist();
}

export async function forgetAgentTab(tabId: number): Promise<void> {
  await restore();
  if (!tracked.delete(tabId)) return;
  await persist();
  onChange?.();
}

export async function isTracked(tabId: number): Promise<boolean> {
  await restore();
  return tracked.has(tabId);
}

export function trackedCount(): number {
  return tracked.size;
}

export function trackedTabIds(): number[] {
  return Array.from(tracked.keys());
}

/** Applies mute/unmute setting changes safely without overriding user-set mutes. */
export async function syncMuteSetting(muteOn: boolean): Promise<void> {
  await restore();
  let changed = false;
  for (const entry of tracked.values()) {
    const tab = await chrome.tabs.get(entry.tabId).catch(() => undefined);
    if (!tab) continue;
    if (muteOn) {
      if (!tab.mutedInfo?.muted) {
        await chrome.tabs.update(entry.tabId, { muted: true }).catch(() => undefined);
        entry.mutedByUs = true;
        changed = true;
      }
    } else if (entry.mutedByUs) {
      if (tab.mutedInfo?.muted) {
        await chrome.tabs.update(entry.tabId, { muted: false }).catch(() => undefined);
      }
      entry.mutedByUs = false;
      changed = true;
    }
  }
  if (changed) await persist();
}

/** Never closes the browser's last open window when sweeping agent tabs. */
async function safeRemoveTabs(tabIds: number[]): Promise<number> {
  if (tabIds.length === 0) return 0;
  const toRemove = new Set(tabIds);
  const windows = await chrome.windows.getAll({ populate: true, windowTypes: ["normal"] }).catch(() => []);
  const remainingNormalTabs = windows.reduce(
    (sum, win) => sum + (win.tabs?.filter((t) => t.id !== undefined && !toRemove.has(t.id)).length ?? 0),
    0,
  );
  if (remainingNormalTabs === 0 && windows.length > 0) {
    const targetWinId = windows[0]?.id;
    if (targetWinId !== undefined) {
      await chrome.tabs.create({ windowId: targetWinId, url: "chrome://newtab", active: true }).catch(() => undefined);
    }
  }
  let closed = 0;
  for (const tabId of toRemove) {
    const removed = await chrome.tabs
      .remove(tabId)
      .then(() => true)
      .catch(() => false);
    if (removed) closed++;
    tracked.delete(tabId);
  }
  await persist();
  onChange?.();
  return closed;
}

export async function sweepIdleTabs(busyTabIds: ReadonlySet<number>): Promise<number> {
  await restore();
  if (tracked.size === 0) return 0;
  const idleMinutes = parseAgentIdleClose(await readStorageKey(AGENT_IDLE_CLOSE_KEY));
  const expired = selectExpiredTabs(tracked.values(), idleMinutes, Date.now(), busyTabIds);
  if (expired.length === 0) return 0;
  const closed = await safeRemoveTabs(expired);
  if (closed > 0) recordEvent("tabs.idleClosed", { count: closed, idleMinutes });
  return closed;
}

export async function closeAllAgentTabs(): Promise<number> {
  await restore();
  const ids = Array.from(tracked.keys());
  const closed = await safeRemoveTabs(ids);
  recordEvent("tabs.closedAll", { count: closed });
  return closed;
}

export function installTabCleanupListeners(getBusyTabIds: () => ReadonlySet<number>) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    if (!tracked.delete(tabId)) return;
    void persist();
    onChange?.();
  });

  chrome.tabs.onUpdated.addListener((tabId, change) => {
    const entry = tracked.get(tabId);
    if (!entry) return;
    if (wasClaimedByUser(entry, change, chrome.tabGroups.TAB_GROUP_ID_NONE)) {
      tracked.delete(tabId);
      recordEvent("tabs.claimedByUser", { tabId });
      void persist();
      onChange?.();
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (AGENT_MUTE_TABS_KEY in changes) {
      const muteOn = parseToggle(changes[AGENT_MUTE_TABS_KEY]?.newValue, DEFAULT_SETTINGS.agentMuteTabs) === "on";
      void syncMuteSetting(muteOn);
    }
  });

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === CLEANUP_ALARM) {
      void sweepIdleTabs(getBusyTabIds());
    }
  });

  chrome.runtime.onStartup.addListener(() => {
    tracked.clear();
    void chrome.storage.local.remove(STORAGE_KEY).catch(() => undefined);
  });

  void chrome.alarms.get(CLEANUP_ALARM).then((existing) => {
    if (!existing) {
      void chrome.alarms.create(CLEANUP_ALARM, { periodInMinutes: 5 }).catch(() => undefined);
    }
  });

  void restore();
}
