import type { AppNotification, WaitingItem } from "../api/types";

/**
 * What waits on me in this conversation with its card not on the loaded timeline (older than what is loaded, or in
 * one of its threads): the cards that are loaded speak for themselves. In a thread's view, only that thread's.
 * `since`: where the current session starts (docs/adr/doug-0056-conversation-sessions.md): what an earlier session
 * left waiting is behind "Sessões anteriores" and in Decisões, not "aqui".
 */
export function waitingAway(
  items: readonly WaitingItem[] | undefined,
  channelId: string,
  threadId: string | null,
  loaded: ReadonlySet<string>,
  since: string | null = null,
): WaitingItem[] {
  return (items ?? []).filter(
    (i) =>
      i.source.channelId === channelId &&
      typeof i.source.messageId === "string" &&
      !loaded.has(i.source.messageId) &&
      (threadId === null || i.source.threadId === threadId) &&
      (since === null || i.since >= since),
  );
}

/** A waiting item as the inbox row it is a view of, for what opens a notification. */
export const waitingNotification = (item: WaitingItem): AppNotification => ({
  id: item.id,
  kind: item.kind,
  waiting: true,
  actors: item.asker ? [item.asker] : [],
  count: 1,
  source: item.source,
  latest: {},
  readAt: null,
  doneAt: null,
  snoozedUntil: null,
  createdAt: item.since,
  updatedAt: item.since,
});
