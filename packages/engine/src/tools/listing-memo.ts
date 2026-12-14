import { AsyncLocalStorage } from "node:async_hooks";

/**
 * One listing of an agent's tools asks every tool source at once (`createToolGateway`'s `allTools`), and many of them
 * read the same facts of the run: who is behind it, its mission, the workspace's computers, its sandbox settings.
 * Inside a listing each such read runs once and the sources share its answer; outside one, or once the listing ended,
 * every call reads as before. Only reads go through it, and only for the moment of one listing, so nothing it holds
 * can outlive a write that came after.
 */
interface ListingMemo {
  open: boolean;
  reads: Map<string, Promise<unknown>>;
}

const listing = new AsyncLocalStorage<ListingMemo>();

/** On unless a test turns it off, to compare with every read made apart (`test/context-same.test.ts`). */
let sharing = true;
export function shareListingReads(on = true) {
  sharing = on;
}

/** Runs `fn` (one listing) with the reads it makes shared by key. */
export async function withListingMemo<T>(fn: () => Promise<T>): Promise<T> {
  if (!sharing || listing.getStore()?.open) return fn();
  const memo: ListingMemo = { open: true, reads: new Map() };
  try {
    return await listing.run(memo, fn);
  } finally {
    memo.open = false;
    memo.reads.clear();
  }
}

/** `load()` once per key within the current listing; a plain `load()` anywhere else. */
export function onceInListing<T>(key: string, load: () => Promise<T>): Promise<T> {
  const memo = listing.getStore();
  if (!memo?.open) return load();
  const known = memo.reads.get(key);
  if (known) return known as Promise<T>;
  // A real promise: a query builder is a thenable that runs again on every `then`.
  const read = Promise.resolve(load());
  memo.reads.set(key, read);
  return read;
}
