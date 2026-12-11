/**
 * The Threads entry's marks (`GET …/unread-threads`): threads I follow with an unread reply (a dot), and threads that
 * wait on me (a red count). A server older than `waiting` counts none waiting.
 */
export interface UnreadThreads {
  count: number;
  waiting: number;
}

export const unreadThreadsOf = (body: { count?: unknown; waiting?: unknown }): UnreadThreads => ({
  count: Number(body.count ?? 0),
  waiting: Number(body.waiting ?? 0),
});
