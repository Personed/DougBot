import { STORAGE_KEYS, storage } from "./storage";

/*
 * The session tabs a person keeps open in each conversation, on this device (docs/adr/doug-0056-conversation-sessions.md,
 * addendum 2026-12-10): the server knows only which session is current, the tabs around it are the person's own.
 */

/** How many conversations keep their tabs: the ones used least recently are forgotten first. */
export const SESSION_TABS_CHANNELS = 60;

const keyOf = (userId: string, orgId: string) => `${STORAGE_KEYS.sessionTabs}.${userId}.${orgId}`;

function readAll(userId: string, orgId: string): Record<string, string[]> {
  try {
    const value: unknown = JSON.parse(storage.get(keyOf(userId, orgId)) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const out: Record<string, string[]> = {};
    for (const [channelId, keys] of Object.entries(value))
      if (Array.isArray(keys)) out[channelId] = keys.filter((k): k is string => typeof k === "string");
    return out;
  } catch {
    return {};
  }
}

/** The open tabs kept for a conversation, or null when none were kept. */
export function storedSessionTabs(userId: string, orgId: string, channelId: string): string[] | null {
  return readAll(userId, orgId)[channelId] ?? null;
}

/** Keeps a conversation's open tabs, as the most recently used conversation. */
export function storeSessionTabs(userId: string, orgId: string, channelId: string, keys: readonly string[]) {
  const all = readAll(userId, orgId);
  delete all[channelId];
  const entries = [...Object.entries(all), [channelId, [...keys]] as const].slice(-SESSION_TABS_CHANNELS);
  storage.set(keyOf(userId, orgId), JSON.stringify(Object.fromEntries(entries)));
}
