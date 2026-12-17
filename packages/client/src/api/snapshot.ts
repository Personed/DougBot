import { DIAGRAM_STATE_PREFIX } from "@talos/ui/blocks/spec";
import { type DehydratedState, dehydrate, hydrate, type Query, type QueryClient } from "@tanstack/react-query";
import { artifactRefs } from "../lib/artifacts";
import { readPendingBlockWrites } from "../lib/block-pending";
import { sendWaits } from "../lib/error-checks";
import { ME_HASH } from "./keys";
import { MISSIONS_WAITING_COUNT } from "./mission-keys";
import type { Artifact, BlockState, Me, Message } from "./types";

/**
 * A snapshot of the conversations on this device: opening the app shows the
 * last lists and recent chats at once, then they revalidate (the server stays
 * the source of truth; `SnapshotOptions.revalidate` controls when). Each app
 * brings its own storage (IndexedDB on the web, a synchronous key-value file on mobile).
 *
 * Only an allow-list is kept: the signed-in person, the conversation lists,
 * agents and people, the sidebar's tools and counts, and the latest messages
 * of the most recent chats. It belongs to one person: dropped when `me` leaves
 * the cache (`qc.clear()` on sign-out, sign-in or a 401), comes back as
 * someone else, or waits for its deletion.
 */
export interface SnapshotStorage {
  read(): Promise<string | null>;
  /** Synchronously reads the saved snapshot string when the storage supports it. */
  readNow?(): string | null;
  write(value: string): Promise<void>;
  remove(): Promise<void>;
}

/** Bump when a cached shape changes: older snapshots are ignored. */
export const SNAPSHOT_VERSION = 1;
/** Conversations kept, most recently updated first. */
export const SNAPSHOT_CHATS = 10;
/** Messages kept per conversation (the newest). */
export const SNAPSHOT_MESSAGES = 50;
/** Card/state queries retained for snapshot chats. */
const SNAPSHOT_CARDS = 40;
/** Older snapshots are ignored (the app loads from the server). */
export const SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** How long a conversation nobody shows stays in memory (`messagesQuery`, and what a snapshot brought back). */
export const CHAT_KEPT_MS = SNAPSHOT_MAX_AGE_MS;
/** A change's longest wait to be saved, unless the app asks for another (`SnapshotOptions.saveAfterMs`). */
const SAVE_DELAY_MS = 2_000;
/** A save that is due waits for a quiet moment of the thread, never longer than this. */
const IDLE_WAIT_MS = 5_000;

export interface SnapshotOptions {
  /**
   * How long after a change the next save runs; the changes in between ride along with it. A save serializes only
   * queries whose state changed since the last write (`written` cache), and runs at an idle moment or on `flush`.
   */
  saveAfterMs?: number;
  /**
   * How restored queries revalidate: `"all"` (default) marks every restored query invalidated on mount; `"stale"`
   * preserves timestamps so `staleTime` applies and `revalidateRestored()` invalidates the remainder once in view.
   */
  revalidate?: "all" | "stale";
}

type IdleCallbacks = {
  requestIdleCallback?: (run: () => void, options: { timeout: number }) => unknown;
  cancelIdleCallback?: (handle: unknown) => void;
};

/**
 * Runs `run` once the thread is idle (at the latest after `IDLE_WAIT_MS`) where the platform says when (a browser, the
 * phone), else on the next turn. Never at once, so the caller holds the returned cancel before `run` can start.
 */
function whenIdle(run: () => void): () => void {
  const idle = globalThis as unknown as IdleCallbacks;
  if (typeof idle.requestIdleCallback === "function") {
    try {
      const handle = idle.requestIdleCallback(run, { timeout: IDLE_WAIT_MS });
      return () => idle.cancelIdleCallback?.(handle);
    } catch {
      // A platform that has the call but can't serve it: the next turn instead.
    }
  }
  const timer = setTimeout(run, 0);
  return () => clearTimeout(timer);
}

/** Validated snapshot parsed from persisted storage (`readSnapshot`). */
export interface SavedSnapshot {
  v: number;
  savedAt: number;
  owner: string;
  state: DehydratedState;
}

/** Cached data (including older snapshots) need not have the shape of the current account response. */
function snapshotUser(data: unknown): Me["user"] | undefined {
  const user = (data as Partial<Me> | null | undefined)?.user;
  return typeof user?.id === "string" && user.id.trim() !== "" ? user : undefined;
}

/**
 * Parses and validates a saved snapshot string; returns `null` if missing, malformed, stale past `SNAPSHOT_MAX_AGE_MS`,
 * or belonging to an account pending deletion.
 */
export function readSnapshot(raw: string | null, now = Date.now()): SavedSnapshot | null {
  if (!raw) return null;
  let snapshot: SavedSnapshot;
  try {
    snapshot = JSON.parse(raw) as SavedSnapshot;
  } catch {
    return null;
  }
  if (!snapshot || snapshot.v !== SNAPSHOT_VERSION || !(now - snapshot.savedAt <= SNAPSHOT_MAX_AGE_MS)) return null;
  if (!Array.isArray(snapshot.state?.queries) || typeof snapshot.owner !== "string") return null;
  const saved = snapshot.state.queries.find((q) => q.queryHash === ME_HASH)?.state.data;
  if (snapshotUser(saved)?.deletion) return null;
  return snapshot;
}

/**
 * `["org", orgId, <list>]`: the lists the shell and the chat need right away. Where I put the sidebar's tools too, and
 * the overview with its count of the approvals waiting for me, so no tool moves in once the server answers; and how I
 * look at Tarefas, so the board doesn't open as the default and then turn into my list.
 */
const ORG_LISTS = new Set([
  "channels",
  "channel-categories",
  "dms",
  "agents",
  "members",
  "roles",
  "team",
  "detail",
  "sidebar-items",
  // The person's pins and categories: without them the list opened in its default order and then jumped to theirs.
  "sidebar-view",
  // What the day-one pins read (the agents' groups), so the same order shows before and after the server answers.
  "agent-groups",
  "overview",
  "issues-view",
  // The rail's pages and counts: Revisão's materials and the AI accounts' ring, so nothing pops in on the rail.
  "video-reviews",
  "ai-accounts",
]);
/**
 * `["org", orgId, <list>, <part>]`: the rail's other first-screen reads (the wallet's balance, the bell's count, the
 * WhatsApp numbers' count). Kept for the same reason as the lists above: they would pop in seconds after the rest.
 */
const ORG_PARTS = new Set(["wallet/view", "notifications/count", "whatsapp/overview"]);
/** `["org", orgId, "channel", channelId, <part>]`: kept for the chats in the snapshot. */
const CHAT_PARTS = new Set(["messages", "roster", "members"]);

const isCardKind = (kind: string) => kind === "block" || kind === "poll" || kind === "choices";
const isMe = (key: readonly unknown[]) => key.length === 1 && key[0] === "me";
const chatPart = (key: readonly unknown[]) =>
  key.length === 5 && key[0] === "org" && key[2] === "channel" && CHAT_PARTS.has(key[4] as string)
    ? { chat: `${key[1]}/${key[3]}`, part: key[4] as string }
    : null;
const isOrgList = (key: readonly unknown[]) =>
  key[0] === "org" &&
  typeof key[1] === "string" &&
  ((key.length === 3 && ORG_LISTS.has(key[2] as string)) ||
    (key.length === 4 && ORG_PARTS.has(`${key[2] as string}/${key[3] as string}`)));
/** `["org", orgId, "missions", "list", <query>]`: only the sidebar's count of the missions waiting for me. */
const WAITING_COUNT = JSON.stringify(MISSIONS_WAITING_COUNT);
const isWaitingCount = (key: readonly unknown[]) =>
  key.length === 5 && key[0] === "org" && key[2] === "missions" && key[3] === "list" && key[4] === WAITING_COUNT;
/** `["org", orgId, "dm", "agent" | "person", id]`: resolved DM channel IDs so reopening a DM skips the round-trip. */
const isDmLookup = (key: readonly unknown[]) =>
  key.length === 5 && key[0] === "org" && key[2] === "dm" && (key[3] === "agent" || key[3] === "person");
/** Always kept (a chat's parts only for the most recent chats). */
const isKept = (key: readonly unknown[]) => isMe(key) || isOrgList(key) || isWaitingCount(key) || isDmLookup(key);

const isBlockPending = (key: readonly unknown[]) =>
  key.length === 5 &&
  key[0] === "org" &&
  typeof key[1] === "string" &&
  key[2] === "block-pending" &&
  typeof key[3] === "string" &&
  typeof key[4] === "number";

/** A card's own reads: its artifact and the live answer/state. */
const isCardQuery = (key: readonly unknown[]) => {
  if (key[0] !== "org" || typeof key[1] !== "string") return false;
  if (key[2] === "artifacts") return key[3] === "one" && typeof key[4] === "string";
  return (key[2] === "polls" || key[2] === "choices" || key[2] === "blocks") && typeof key[3] === "string";
};

function cardQueries(loaded: Query[], chats: Query[]): Query[] {
  const ids = new Set(
    chats.flatMap((q) =>
      chatPart(q.queryKey)?.part === "messages" && Array.isArray(q.state.data)
        ? trimMessages(q.state.data as Message[]).flatMap((m) => artifactRefs(m.meta).map((r) => r.id))
        : [],
    ),
  );
  if (ids.size === 0) return [];
  // A diagram expanded into a canvas names that canvas only in the block's state, never in the message's artifact
  // list. Keep that canvas too, or an offline opening has the card but not the preview it was showing.
  const canvasIds = new Set(
    loaded.flatMap(({ queryKey: [org, , list, a], state }) => {
      if (org !== "org" || list !== "blocks" || !ids.has(a as string)) return [];
      const blockState = (state.data as BlockState | undefined)?.state;
      if (!blockState || typeof blockState !== "object" || Array.isArray(blockState)) return [];
      return Object.entries(blockState).flatMap(([key, value]) =>
        key.startsWith(DIAGRAM_STATE_PREFIX) && key.endsWith("--canvas") && typeof value === "string" ? [value] : [],
      );
    }),
  );
  return (
    loaded
      .filter(({ queryKey: [org, , list, a, b], state }) => {
        if (org !== "org") return false;
        if (list === "artifacts") {
          const kind = (state.data as Artifact).kind;
          return (
            a === "one" &&
            ((ids.has(b as string) && isCardKind(kind)) || (canvasIds.has(b as string) && kind === "canvas"))
          );
        }
        return (list === "polls" || list === "choices" || list === "blocks") && ids.has(a as string);
      })
      // An artifact, its live state and a diagram's canvas are three entries for one card.
      .slice(0, SNAPSHOT_CARDS * 3)
  );
}

/** The queries worth keeping: the allow-list, loaded, and only the chats most recently updated, plus their card states. */
export function pickSnapshotQueries(queries: Query[], chats = SNAPSHOT_CHATS): Query[] {
  // Data a network/proxy revalidation failed to refresh is still the snapshot's data: dropping it here would make
  // the next offline opening poorer than the screen that was just open. A pending entry with data is only
  // placeholder data, and the server's own refusal (gone/forbidden) is not something a restart may bring back.
  const loaded = queries.filter(
    (q) =>
      q.state.data != null && q.state.status !== "pending" && (q.state.status !== "error" || sendWaits(q.state.error)),
  );
  const recent = loaded
    .filter((q) => chatPart(q.queryKey)?.part === "messages")
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt)
    .slice(0, chats)
    .map((q) => chatPart(q.queryKey)?.chat);
  const kept = new Set(recent);
  const owner = snapshotUser(loaded.find((q) => isMe(q.queryKey))?.state.data)?.id;
  const picked = loaded.filter((q) => {
    if (isKept(q.queryKey)) return true;
    if (isBlockPending(q.queryKey)) {
      // Pending writes belong to their author, not to the chat reading cache or its card quota.
      const pending = readPendingBlockWrites(q.state.data);
      return pending.owner === owner && pending.writes.length > 0;
    }
    const c = chatPart(q.queryKey);
    return c !== null && kept.has(c.chat);
  });
  return [...picked, ...cardQueries(loaded, picked)];
}

/** A conversation's newest messages, without the ones still sending or that failed (they live in memory only). */
export const trimMessages = (list: Message[], max = SNAPSHOT_MESSAGES): Message[] =>
  list.filter((m) => !m.local).slice(-max);

function trimmed(q: DehydratedState["queries"][number]): DehydratedState["queries"][number] {
  // A failed refresh doesn't travel with the data it couldn't refresh: the next opening shows the data and tries
  // again. This also keeps an error object (often circular or empty once serialized) out of storage.
  const clean =
    q.state.data != null && q.state.status === "error"
      ? {
          ...q,
          state: {
            ...q.state,
            status: "success" as const,
            error: null,
            fetchFailureCount: 0,
            fetchFailureReason: null,
            fetchStatus: "idle" as const,
          },
        }
      : q;
  if (chatPart(clean.queryKey)?.part === "messages" && Array.isArray(clean.state.data))
    return { ...clean, state: { ...clean.state, data: trimMessages(clean.state.data as Message[]) } };
  return clean;
}

export function createSnapshot(qc: QueryClient, storage: SnapshotStorage, options: SnapshotOptions = {}) {
  const saveAfterMs = options.saveAfterMs ?? SAVE_DELAY_MS;
  const keepAges = options.revalidate === "stale";
  let owner: string | null = null;
  /** A save waiting for its time, then for a quiet moment (`whenIdle`). */
  let timer: ReturnType<typeof setTimeout> | null = null;
  let idle: (() => void) | null = null;
  /** Counts the wipes: a write that was on its way while one ran is taken back. */
  let wipes = 0;
  let dirty = true;
  let following = false;
  let saving: Promise<void> | null = null;
  let saveAgain = false;
  let written = new Map<string, { state: unknown; json: string }>();
  let restored = new Set<string>();

  const currentOwner = () => snapshotUser(qc.getQueryData(["me"]))?.id ?? null;

  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    idle?.();
    idle = null;
  };

  /** Serializes only queries whose state object changed since the last snapshot write. */
  const serialize = (who: string): string => {
    const picked = pickSnapshotQueries(qc.getQueryCache().getAll());
    const parts: string[] = [];
    const next = new Map<string, { state: unknown; json: string }>();
    const changed = new Map<string, unknown>();
    for (const q of picked) {
      if (next.has(q.queryHash) || changed.has(q.queryHash)) continue;
      const last = written.get(q.queryHash);
      if (last && last.state === q.state) {
        parts.push(last.json);
        next.set(q.queryHash, last);
      } else {
        changed.set(q.queryHash, q.state);
      }
    }
    if (changed.size > 0) {
      const state = dehydrate(qc, {
        shouldDehydrateQuery: (q) => changed.has(q.queryHash),
        // A request that waits for the network holds what it carries (a typed key, a header's value): never written.
        shouldDehydrateMutation: () => false,
      });
      for (const q of state.queries) {
        const json = JSON.stringify(trimmed(q));
        parts.push(json);
        next.set(q.queryHash, { state: changed.get(q.queryHash), json });
      }
    }
    written = next;
    return `{"v":${SNAPSHOT_VERSION},"savedAt":${Date.now()},"owner":${JSON.stringify(who)},"state":{"mutations":[],"queries":[${parts.join(",")}]}}`;
  };

  const saveOnce = async () => {
    dirty = false;
    const user = snapshotUser(qc.getQueryData(["me"]));
    if (!user) return;
    // Waiting for its deletion: the server alone says so at every opening, never a copy from disk whose session may
    // have ended since.
    if (user.deletion) return wipe();
    const who = user.id;
    owner = who;
    const text = serialize(who);
    const at = wipes;
    await storage.write(text).catch(() => {});
    // Signed out while it was being written: nothing of that person stays.
    if (wipes !== at) await storage.remove().catch(() => {});
  };

  /** Serialize writes, and coalesce updates that arrive while the disk is busy. */
  const save = (): Promise<void> => {
    if (saving) {
      saveAgain = true;
      return saving;
    }
    saving = (async () => {
      try {
        do {
          saveAgain = false;
          await saveOnce();
        } while (saveAgain);
      } finally {
        saving = null;
      }
    })();
    return saving;
  };

  /** Time for the save that waited: it runs at the thread's next quiet moment. */
  const due = () => {
    timer = null;
    idle = whenIdle(() => {
      idle = null;
      void save();
    });
  };

  const wipe = async () => {
    owner = null;
    wipes += 1;
    written = new Map();
    restored = new Set();
    cancel();
    await storage.remove().catch(() => {});
  };

  const put = (snapshot: SavedSnapshot) => {
    owner = snapshot.owner;
    if (keepAges) {
      hydrate(qc, snapshot.state, { defaultOptions: { queries: { gcTime: CHAT_KEPT_MS } } });
      for (const q of snapshot.state.queries) restored.add(q.queryHash);
      return;
    }
    // Show what was saved right away, then revalidate every restored query against the server on mount regardless of
    // its `staleTime` (a change saved right before a reload, or elsewhere, must never sit behind a fresh snapshot).
    // Kept as long as a read of it would be: by default they went five minutes after the app opened, so a chat opened
    // later had nothing to show, and the next save wrote the snapshot without it.
    hydrate(
      qc,
      {
        ...snapshot.state,
        queries: snapshot.state.queries.map((q) => ({ ...q, state: { ...q.state, isInvalidated: true } })),
      },
      { defaultOptions: { queries: { gcTime: CHAT_KEPT_MS } } },
    );
  };

  return {
    /** Puts the saved snapshot in the cache; false when there was none (or it was too old, or another version). */
    async restore(): Promise<boolean> {
      const raw = await storage.read().catch(() => null);
      const snapshot = readSnapshot(raw);
      if (!snapshot) {
        if (raw) await wipe();
        return false;
      }
      put(snapshot);
      return true;
    },

    /** Synchronously hydrates a snapshot parsed by `readSnapshot` before the first frame. */
    restoreSaved(snapshot: SavedSnapshot): void {
      put(snapshot);
    },

    /** Invalidates queries hydrated under `revalidate: "stale"` that have not been refetched since restore. */
    revalidateRestored(): Promise<void> {
      const hashes = restored;
      restored = new Set();
      if (hashes.size === 0) return Promise.resolve();
      return qc.invalidateQueries({ predicate: (q) => hashes.has(q.queryHash) }, { cancelRefetch: false });
    },

    /**
     * Saves after changes (`saveAfterMs` after the first one, at a quiet moment) and drops the snapshot with its owner.
     * Returns the stop.
     */
    start(): () => void {
      following = true;
      const off = qc.getQueryCache().subscribe((event) => {
        const q = event.query;
        if (q.queryHash === ME_HASH) {
          if (event.type === "removed") return void wipe();
          const who = currentOwner();
          if (event.type === "updated" && q.state.status === "success" && owner !== null && who !== owner) {
            // Signed out, or someone else on this device: nothing of the previous person stays.
            void wipe();
            if (who) void qc.resetQueries({ queryKey: ["org"] });
          }
        }
        if (event.type === "removed") restored.delete(q.queryHash);
        // Only new data is worth a save: a request starting, failing or marked stale changes nothing kept.
        if (event.type !== "updated" || (event.action.type !== "success" && event.action.type !== "setState")) return;
        if (event.action.type === "success" && !event.action.manual) restored.delete(q.queryHash);
        if (isBlockPending(q.queryKey)) {
          // Start writing now. An app can be killed or reloaded before the usual chat snapshot idle save.
          // Persist removals too, so acknowledged writes don't stay in the next snapshot.
          const pending = readPendingBlockWrites(q.state.data);
          if (pending.owner && pending.owner === currentOwner()) {
            cancel();
            void save();
          }
          return;
        }
        if (!isKept(q.queryKey) && !chatPart(q.queryKey) && !isCardQuery(q.queryKey)) return;
        dirty = true;
        if (!timer && !idle) timer = setTimeout(due, saveAfterMs);
      });
      return () => {
        following = false;
        off();
      };
    },

    /** Saves now (the page is being hidden or the app goes to the background) if anything kept changed. */
    flush: () => {
      cancel();
      return dirty || !following ? save() : (saving ?? Promise.resolve());
    },

    wipe,
  };
}
