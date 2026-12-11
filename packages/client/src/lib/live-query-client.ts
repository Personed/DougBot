import {
  type InvalidateOptions,
  type InvalidateQueryFilters,
  notifyManager,
  type Query,
  QueryClient,
  type QueryClientConfig,
} from "@tanstack/react-query";

/** `["org", orgId, "channel", channelId, "messages" | "thread", …]`: what a conversation on screen is made of. */
const isMessageList = (q: Query) =>
  q.queryKey[0] === "org" &&
  q.queryKey[2] === "channel" &&
  (q.queryKey[4] === "messages" || q.queryKey[4] === "thread");

/** Queries already set to be read again when their first read lands. */
const waiting = new WeakSet<Query>();

/**
 * Lists one server read answers together (the workspace's `GET …/boot`). Back in front, those due a read are asked in
 * that one read instead of one request each; `read` says whether it answered them, and when it didn't each list reads
 * on its own as before.
 */
export interface FocusGroup {
  has(query: Query): boolean;
  read(): Promise<boolean>;
}

/** A group reads together only when this many of its lists are due: one alone reads on its own, cheaper than all. */
export const FOCUS_GROUP_MIN = 2;

/**
 * A QueryClient whose invalidations hold for a list's first read still in flight. TanStack hands such a read's promise
 * to the refetch an invalidation asks for (it cancels a read only when the query already has data), and that read's
 * answer then clears the invalidation, though the server may have answered before the change: an event landing during
 * a first read was lost until something else read the list again (my own `member.status` while the people loaded left
 * me offline). Here that query is read again once its first read lands.
 */
export class LiveQueryClient extends QueryClient {
  private focusGroup: FocusGroup | null = null;

  constructor(config?: QueryClientConfig) {
    super(config);
    // Back in front: TanStack asks each query whose observers want it (`refetchOnWindowFocus`). The lists of the focus
    // group go together instead (`groupFocusReads`).
    const cache = this.getQueryCache();
    const each = cache.onFocus.bind(cache);
    cache.onFocus = () => (this.focusGroup ? this.focusedTogether(this.focusGroup) : each());
  }

  /** The lists back-in-front reads ask together, or none (each asks on its own again). */
  groupFocusReads(group: FocusGroup | null): void {
    this.focusGroup = group;
  }

  override invalidateQueries(filters?: InvalidateQueryFilters, options?: InvalidateOptions): Promise<void> {
    this.readAgainOnceLanded(
      this.getQueryCache()
        .findAll(filters)
        .filter((q) => q.state.data === undefined),
    );
    return super.invalidateQueries(filters, options);
  }

  /**
   * Everything is read again, the conversation on screen first (a reconnect, the app back from the background). A read
   * of its messages already on its way is shown when it lands, and read again after: starting it over threw away an
   * answer almost there, which on a slow network doubled the wait.
   */
  refreshAll(): void {
    this.readAgainOnceLanded(this.getQueryCache().findAll({ predicate: isMessageList }));
    void super.invalidateQueries({ predicate: isMessageList }, { cancelRefetch: false });
    void this.invalidateQueries({ predicate: (q) => !isMessageList(q) });
  }

  /** The app came to the front: the conversation on screen asks before every other list does (`onFocus` asks them all). */
  refreshOpenChat(): void {
    void this.refetchQueries({ type: "active", stale: true, predicate: isMessageList }, { cancelRefetch: false });
  }

  private focusedTogether(group: FocusGroup) {
    const due: Query[] = [];
    notifyManager.batch(() => {
      for (const query of this.getQueryCache().getAll()) {
        if (group.has(query) && query.observers.some((o) => o.shouldFetchOnWindowFocus())) due.push(query);
        else query.onFocus();
      }
      if (due.length < FOCUS_GROUP_MIN) for (const query of due.splice(0)) query.onFocus();
    });
    if (due.length === 0) return;
    // One read for them all; one that fails leaves each to read on its own, as it would have.
    void group.read().then(
      (read) => {
        if (!read) for (const query of due) query.onFocus();
      },
      () => {
        for (const query of due) query.onFocus();
      },
    );
  }

  private readAgainOnceLanded(queries: Query[]) {
    const cache = this.getQueryCache();
    for (const query of queries) {
      if (query.state.fetchStatus === "idle" || waiting.has(query)) continue;
      waiting.add(query);
      const off = cache.subscribe((e) => {
        if (e.query !== query || (e.type !== "removed" && query.state.fetchStatus !== "idle")) return;
        off();
        waiting.delete(query);
        if (e.type !== "removed") void super.invalidateQueries({ queryKey: query.queryKey, exact: true });
      });
    }
  }
}
