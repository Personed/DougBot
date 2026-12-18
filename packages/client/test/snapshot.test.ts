import { expect, test } from "bun:test";
import { hashKey, MutationObserver, onlineManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  ApiError,
  type Artifact,
  createSnapshot,
  keys,
  type Me,
  type Message,
  MISSIONS_WAITING_COUNT,
  pickSnapshotQueries,
  readSnapshot,
  SNAPSHOT_MAX_AGE_MS,
  SNAPSHOT_VERSION,
  type SnapshotStorage,
} from "../src/index";
import { recentConversations } from "../src/lib/recent";

const memory = () => {
  let value: string | null = null;
  const store: SnapshotStorage & { value: () => string | null } = {
    read: async () => value,
    write: async (v) => {
      value = v;
    },
    remove: async () => {
      value = null;
    },
    value: () => value,
  };
  return store;
};

const me = (id: string): Me => ({ user: { id, name: id, email: `${id}@acme.test` } as Me["user"], organizations: [] });

const msg = (id: string, over: Partial<Message> = {}): Message => ({
  id,
  channelId: "c1",
  threadId: null,
  author: { type: "person", id: "u1" },
  body: id,
  mentionedAgentIds: [],
  agentRunId: null,
  meta: {},
  createdAt: "2026-10-21T10:00:00.000Z",
  ...over,
});

const tick = () => new Promise((r) => setTimeout(r, 0));

test("keeps the lists and the latest messages of a chat, without anything off the list or still sending", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  qc.setQueryData(keys.channels("o1"), [{ id: "c1" }]);
  qc.setQueryData(keys.sidebarItems("o1"), { wiki: "always" });
  qc.setQueryData(keys.overview("o1"), { approvalsWaitingForMe: 2 });
  const waiting = keys.missionList("o1", JSON.stringify(MISSIONS_WAITING_COUNT));
  qc.setQueryData(waiting, { missions: [], counts: { waitingYou: 1 } });
  const missoes = keys.missionList("o1", JSON.stringify({ status: "open" }));
  qc.setQueryData(missoes, { missions: [], counts: { waitingYou: 1 } });
  qc.setQueryData(keys.credentials("o1"), [{ id: "secret" }]);
  const many = Array.from({ length: 60 }, (_, i) => msg(`m${i}`));
  qc.setQueryData(keys.messages("o1", "c1"), [...many, msg("local", { local: "pending" })]);
  await createSnapshot(qc, store).flush();

  const next = new QueryClient();
  expect(await createSnapshot(next, store).restore()).toBe(true);
  expect(next.getQueryData<Me>(keys.me)?.user.id).toBe("u1");
  expect(next.getQueryData(keys.channels("o1"))).toEqual([{ id: "c1" }]);
  // Where I put the sidebar's tools and the counts that list one "when there's something": none moves in when the
  // server answers. The Missões tab's lists aren't kept.
  expect(next.getQueryData(keys.sidebarItems("o1"))).toEqual({ wiki: "always" });
  expect(next.getQueryData(keys.overview("o1"))).toEqual({ approvalsWaitingForMe: 2 });
  expect(next.getQueryData(waiting)).toEqual({ missions: [], counts: { waitingYou: 1 } });
  expect(next.getQueryData(missoes)).toBeUndefined();
  expect(next.getQueryData(keys.credentials("o1"))).toBeUndefined();
  const kept = next.getQueryData<Message[]>(keys.messages("o1", "c1")) ?? [];
  expect(kept).toHaveLength(50);
  expect(kept[0]?.id).toBe("m10");
  expect(kept.at(-1)?.id).toBe("m59");
});

test("a request that waits for the network isn't kept: what it carries stays in memory", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  onlineManager.setOnline(false);
  try {
    const connect = new MutationObserver(qc, { mutationFn: async (_typed: { apiKey: string }) => null });
    void connect.mutate({ apiKey: "fake-typed-key" }).catch(() => {});
    await tick();
    expect(connect.getCurrentResult().isPaused).toBe(true);
    await createSnapshot(qc, store).flush();
    expect(store.value()).toContain("u1");
    expect(store.value()).not.toContain("fake-typed-key");
  } finally {
    onlineManager.setOnline(true);
  }
});

test("keeps only this person's unconfirmed block edits even after their chat leaves the snapshot", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  const pending = keys.blockPending("o1", "b1", 1);
  const write = { id: "req-1", values: { price: 100 }, sending: true };
  qc.setQueryData(
    keys.messages("o1", "old"),
    [msg("m1", { meta: { artifacts: [{ id: "b1", version: 1, kind: "block" }] } })],
    { updatedAt: 1_000 },
  );
  for (let i = 0; i < 10; i++) {
    qc.setQueryData(keys.messages("o1", `new${i}`), [msg(`m${i}`)], { updatedAt: 2_000 + i });
  }
  qc.setQueryData(pending, { owner: "u1", writes: [write] });
  qc.setQueryData(keys.blockPending("o1", "empty", 1), { owner: "u1", writes: [] });
  qc.setQueryData(keys.blockPending("o1", "other", 1), {
    owner: "u2",
    writes: [{ id: "req-other", values: { price: 200 } }],
  });
  await createSnapshot(qc, store).flush();

  const next = new QueryClient();
  expect(await createSnapshot(next, store).restore()).toBe(true);
  expect(next.getQueryData(keys.messages("o1", "old"))).toBeUndefined();
  expect(next.getQueryData(pending)).toEqual({ owner: "u1", writes: [write] });
  expect(next.getQueryData(keys.blockPending("o1", "empty", 1))).toBeUndefined();
  expect(next.getQueryData(keys.blockPending("o1", "other", 1))).toBeUndefined();
});

test("starts saving an edit immediately without a background event or waiting for chat idle", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  const snapshot = createSnapshot(qc, store, { saveAfterMs: 60_000 });
  const stop = snapshot.start();
  const pending = keys.blockPending("o1", "b1", 1);
  const write = { id: "req-1", values: { price: 100 } };
  try {
    qc.setQueryData(pending, { owner: "u1", writes: [write] });
    const next = new QueryClient();
    expect(await createSnapshot(next, store).restore()).toBe(true);
    expect(next.getQueryData(pending)).toEqual({ owner: "u1", writes: [write] });
  } finally {
    stop();
    await snapshot.wipe();
  }
});

test("a burst of pending edits cannot overwrite a newer saved edit with a late old write", async () => {
  const qc = new QueryClient();
  const store = memory();
  const writes: (() => Promise<void>)[] = [];
  const slowStore: SnapshotStorage = {
    ...store,
    write: (value) =>
      new Promise<void>((resolve) => {
        writes.push(async () => {
          await store.write(value);
          resolve();
        });
      }),
  };
  const snapshot = createSnapshot(qc, slowStore, { saveAfterMs: 60_000 });
  qc.setQueryData(keys.me, me("u1"));
  const stop = snapshot.start();
  const key = keys.blockPending("o1", "b1", 1);
  try {
    for (const price of [100, 110, 120]) {
      qc.setQueryData(key, { owner: "u1", writes: [{ id: "req-1", values: { price } }] });
    }
    expect(writes).toHaveLength(1);
    await writes.shift()?.();
    await tick();
    expect(writes).toHaveLength(1);
    await writes.shift()?.();
    const next = new QueryClient();
    expect(await createSnapshot(next, slowStore).restore()).toBe(true);
    expect(next.getQueryData(key)).toEqual({ owner: "u1", writes: [{ id: "req-1", values: { price: 120 } }] });
  } finally {
    stop();
    await snapshot.wipe();
  }
});

test("a restored edit disappears from the disk snapshot when finally acknowledged", async () => {
  const store = memory();
  const first = new QueryClient();
  first.setQueryData(keys.me, me("u1"));
  const key = keys.blockPending("o1", "b1", 1);
  first.setQueryData(key, { owner: "u1", writes: [{ id: "req-1", values: { price: 100 }, sending: true }] });
  await createSnapshot(first, store).flush();

  const second = new QueryClient();
  const restored = createSnapshot(second, store);
  expect(await restored.restore()).toBe(true);
  const stop = restored.start();
  try {
    second.setQueryData(key, { owner: "u1", writes: [] });
    const next = new QueryClient();
    expect(await createSnapshot(next, store).restore()).toBe(true);
    expect(next.getQueryData(key)).toBeUndefined();
  } finally {
    stop();
    await restored.wipe();
  }
});

test("only the most recently updated chats are kept, with their roster", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  for (let i = 0; i < 12; i++) {
    qc.setQueryData(keys.messages("o1", `c${i}`), [msg(`m${i}`)], { updatedAt: 1_000 + i });
    qc.setQueryData(keys.roster("o1", `c${i}`), [], { updatedAt: 1_000 + i });
  }
  await createSnapshot(qc, store).flush();

  const next = new QueryClient();
  await createSnapshot(next, store).restore();
  expect(next.getQueryData(keys.messages("o1", "c11"))).toBeDefined();
  expect(next.getQueryData(keys.roster("o1", "c2"))).toBeDefined();
  expect(next.getQueryData(keys.messages("o1", "c1"))).toBeUndefined();
  expect(next.getQueryData(keys.roster("o1", "c1"))).toBeUndefined();
});

test.each([
  ["generic data", [{ name: "carregando" }]],
  ["missing user", {}],
  ["missing id", { user: {} }],
  ["numeric id", { user: { id: 123 } }],
  ["blank id", { user: { id: " " } }],
])("unconfirmed block edits are not retained without a usable account identity (%s)", async (_label, partial) => {
  const qc = new QueryClient();
  const store = memory();
  const key = keys.blockPending("o1", "b1", 1);
  qc.setQueryData(keys.me, partial);
  qc.setQueryData(key, { owner: "u1", writes: [{ id: "req-1", values: { price: 100 } }] });
  expect(pickSnapshotQueries(qc.getQueryCache().getAll()).some((q) => q.queryHash === hashKey(key))).toBe(false);
  await createSnapshot(qc, store).flush();
  expect(store.value()).toBeNull();
});

test("nothing is saved without a signed-in person", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.channels("o1"), [{ id: "c1" }]);
  await createSnapshot(qc, store).flush();
  expect(store.value()).toBeNull();
});

test("clearing the cache (sign-out, sign-in, 401) drops the snapshot", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  const snapshot = createSnapshot(qc, store);
  const stop = snapshot.start();
  await snapshot.flush();
  expect(store.value()).not.toBeNull();
  qc.clear();
  await tick();
  expect(store.value()).toBeNull();
  stop();
});

test("an account waiting for its deletion is never kept: its screen is the server's to say, and what was saved goes", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  const snapshot = createSnapshot(qc, store);
  await snapshot.flush();
  expect(store.value()).not.toBeNull();
  const waiting = me("u1");
  waiting.user.deletion = { dueAt: "2026-11-18T10:00:00.000Z", requestedAt: "2026-11-11T10:00:00.000Z" };
  qc.setQueryData(keys.me, waiting);
  await snapshot.flush();
  expect(store.value()).toBeNull();
});

test("a saved account that waits for its deletion isn't put back: the snapshot goes", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  await createSnapshot(qc, store).flush();
  const saved = JSON.parse(store.value() ?? "");
  saved.state.queries[0].state.data.user.deletion = {
    dueAt: "2026-11-18T10:00:00.000Z",
    requestedAt: "2026-11-11T10:00:00.000Z",
  };
  await store.write(JSON.stringify(saved));

  const next = new QueryClient();
  expect(await createSnapshot(next, store).restore()).toBe(false);
  expect(next.getQueryData(keys.me)).toBeUndefined();
  expect(store.value()).toBeNull();
});

test("someone else on this device: the snapshot and the previous person's workspace data go", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  qc.setQueryData(keys.channels("o1"), [{ id: "c1" }]);
  await createSnapshot(qc, store).flush();

  const next = new QueryClient();
  const snapshot = createSnapshot(next, store);
  const stop = snapshot.start();
  await snapshot.restore();
  next.setQueryData(keys.me, me("u2"));
  await tick();
  expect(store.value()).toBeNull();
  expect(next.getQueryData(keys.channels("o1"))).toBeUndefined();
  stop();
});

test("an old or other-version snapshot is ignored and dropped", async () => {
  const store = memory();
  const state = { mutations: [], queries: [] };
  await store.write(JSON.stringify({ v: SNAPSHOT_VERSION + 1, savedAt: Date.now(), owner: "u1", state }));
  expect(await createSnapshot(new QueryClient(), store).restore()).toBe(false);
  expect(store.value()).toBeNull();

  const savedAt = Date.now() - SNAPSHOT_MAX_AGE_MS - 1;
  await store.write(JSON.stringify({ v: SNAPSHOT_VERSION, savedAt, owner: "u1", state }));
  expect(await createSnapshot(new QueryClient(), store).restore()).toBe(false);
  expect(store.value()).toBeNull();
});

test("recent conversations: unread first, then the latest activity, channels I'm in and DMs", () => {
  const channel = (id: string, at: string, over: object = {}) =>
    ({ id, isMember: true, unreadCount: 0, lastMessage: { createdAt: at }, ...over }) as never;
  const dm = (channelId: string, at: string, unread = 0) =>
    ({ channelId, unread, lastMessage: { createdAt: at } }) as never;
  const ids = recentConversations(
    [
      channel("old", "2026-10-01T00:00:00Z"),
      channel("new", "2026-10-20T00:00:00Z"),
      channel("unread", "2026-09-01T00:00:00Z", { unreadCount: 3 }),
      channel("notMine", "2026-10-21T00:00:00Z", { isMember: false }),
      channel("empty", "", { lastMessage: null }),
    ],
    [dm("dm", "2026-10-19T00:00:00Z")],
    3,
  );
  expect(ids).toEqual(["unread", "new", "dm"]);
});

test("saves `saveAfterMs` after the first change, once for the changes in between", async () => {
  const qc = new QueryClient();
  let writes = 0;
  const store = memory();
  const counted: SnapshotStorage = {
    ...store,
    write: async (v) => {
      writes++;
      await store.write(v);
    },
  };
  qc.setQueryData(keys.me, me("u1"));
  const snapshot = createSnapshot(qc, counted, { saveAfterMs: 20 });
  const stop = snapshot.start();
  qc.setQueryData(keys.channels("o1"), [{ id: "c1" }]);
  qc.setQueryData(keys.channels("o1"), [{ id: "c1" }, { id: "c2" }]);
  await new Promise((r) => setTimeout(r, 5));
  expect(writes).toBe(0);
  await new Promise((r) => setTimeout(r, 60));
  expect(writes).toBe(1);
  expect(store.value()).toContain("c2");
  stop();
});

test("an unconfirmed live block edit asks for a snapshot save", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  const stop = createSnapshot(qc, store, { saveAfterMs: 1 }).start();
  qc.setQueryData(keys.blockPending("o1", "b1", 1), {
    owner: "u1",
    writes: [{ id: "req-1", values: { price: 100 } }],
  });
  await new Promise((r) => setTimeout(r, 30));
  expect(store.value()).not.toBeNull();
  stop();
});

test("a card arriving after its conversation asks for a snapshot save", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  qc.setQueryData(keys.messages("o1", "c1"), [
    msg("m1", { meta: { artifacts: [{ id: "b1", version: 1, kind: "block" }] } }),
  ]);
  const stop = createSnapshot(qc, store, { saveAfterMs: 1 }).start();
  qc.setQueryData(keys.artifact("o1", "b1", 1), { id: "b1", kind: "block" } as Artifact);
  await new Promise((r) => setTimeout(r, 30));
  expect(store.value()).toContain("b1");
  stop();
});

test("data whose revalidation failed offline still goes in the next snapshot", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  qc.setQueryData(keys.channels("o1"), [{ id: "c1" }]);
  const query = qc.getQueryCache().get(hashKey(keys.channels("o1")));
  query?.setState({ status: "error", error: new TypeError("offline"), fetchStatus: "idle" });
  await createSnapshot(qc, store).flush();

  const next = new QueryClient();
  expect(await createSnapshot(next, store).restore()).toBe(true);
  expect(next.getQueryData(keys.channels("o1"))).toEqual([{ id: "c1" }]);
  expect(next.getQueryState(keys.channels("o1"))?.status).toBe("success");
});

test("data the server itself refused does not come back after a restart", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  qc.setQueryData(keys.channels("o1"), [{ id: "secret-channel" }]);
  const query = qc.getQueryCache().get(hashKey(keys.channels("o1")));
  query?.setState({ status: "error", error: new ApiError(403, "forbidden", "Forbidden"), fetchStatus: "idle" });
  await createSnapshot(qc, store).flush();

  const next = new QueryClient();
  await createSnapshot(next, store).restore();
  expect(next.getQueryData(keys.channels("o1"))).toBeUndefined();
  expect(store.value()).not.toContain("secret-channel");
});

test("a diagram's canvas artifact goes in the snapshot with its block", async () => {
  const qc = new QueryClient();
  const store = memory();
  qc.setQueryData(keys.me, me("u1"));
  qc.setQueryData(keys.messages("o1", "c1"), [
    msg("m1", { meta: { artifacts: [{ id: "b1", version: 1, kind: "block" }] } }),
  ]);
  qc.setQueryData(keys.artifact("o1", "b1", 1), { id: "b1", kind: "block" } as Artifact);
  qc.setQueryData(keys.blockState("o1", "b1", 1), {
    id: "b1",
    version: 1,
    state: { "_diagram_processo--canvas": "canvas1" },
    changes: {},
    rev: 1,
  });
  qc.setQueryData(keys.artifact("o1", "canvas1"), { id: "canvas1", kind: "canvas" } as Artifact);
  await createSnapshot(qc, store).flush();

  const next = new QueryClient();
  expect(await createSnapshot(next, store).restore()).toBe(true);
  expect(next.getQueryData(keys.artifact("o1", "b1", 1))).toMatchObject({ id: "b1" });
  expect(next.getQueryData(keys.blockState("o1", "b1", 1))).toMatchObject({
    state: { "_diagram_processo--canvas": "canvas1" },
  });
  expect(next.getQueryData(keys.artifact("o1", "canvas1"))).toMatchObject({ id: "canvas1" });
});

test("with no idle callback on the platform (Hermes may lack it), a due save still runs", async () => {
  const g = globalThis as { requestIdleCallback?: unknown };
  const before = g.requestIdleCallback;
  g.requestIdleCallback = undefined;
  try {
    const qc = new QueryClient();
    const store = memory();
    qc.setQueryData(keys.me, me("u1"));
    const stop = createSnapshot(qc, store, { saveAfterMs: 1 }).start();
    qc.setQueryData(keys.channels("o1"), [{ id: "c1" }]);
    await new Promise((r) => setTimeout(r, 30));
    expect(store.value()).not.toBeNull();
    stop();
  } finally {
    g.requestIdleCallback = before;
  }
});

test("a sign-out while a save is being written leaves nothing behind", async () => {
  const qc = new QueryClient();
  const store = memory();
  let release: () => void = () => {};
  const slow: SnapshotStorage = {
    ...store,
    write: async (v) => {
      await new Promise<void>((r) => {
        release = r;
      });
      await store.write(v);
    },
  };
  qc.setQueryData(keys.me, me("u1"));
  const snapshot = createSnapshot(qc, slow);
  const saving = snapshot.flush();
  await tick();
  await snapshot.wipe();
  release();
  await saving;
  expect(store.value()).toBeNull();
});

test("restored snapshot queries show immediately and still revalidate on mount inside staleTime", async () => {
  const qc = new QueryClient();
  const store = memory();
  const staleAgent = { id: "a1", brain: { kind: "claude_code", model: "Opus 5.5" } };
  const freshAgent = { id: "a1", brain: { kind: "claude_code", model: "Fable 5.2" } };
  qc.setQueryData(keys.me, me("u1"));
  qc.setQueryData(keys.agents("o1"), [staleAgent]);
  await createSnapshot(qc, store).flush();

  const next = new QueryClient();
  expect(await createSnapshot(next, store).restore()).toBe(true);
  // Instant paint from the snapshot, marked stale so mounted queries revalidate right away.
  expect(next.getQueryData(keys.agents("o1"))).toEqual([staleAgent]);
  expect(next.getQueryState(keys.agents("o1"))?.isInvalidated).toBe(true);

  let fetches = 0;
  const obs = new QueryObserver(next, {
    queryKey: keys.agents("o1"),
    queryFn: async () => {
      fetches++;
      return [freshAgent];
    },
    staleTime: 30_000,
  });
  const unsub = obs.subscribe(() => {});
  await new Promise((r) => setTimeout(r, 20));
  unsub();

  expect(fetches).toBe(1);
  expect(next.getQueryData(keys.agents("o1"))).toEqual([freshAgent]);
});

test("readSnapshot, restoreSaved, revalidateRestored, and dirty flush gating", async () => {
  const qc = new QueryClient();
  const store = memory();
  let writes = 0;
  const counted: SnapshotStorage = {
    ...store,
    write: async (v) => {
      writes++;
      await store.write(v);
    },
  };
  qc.setQueryData(keys.me, me("u1"));
  qc.setQueryData(keys.channels("o1"), [{ id: "c1" }]);
  const snap = createSnapshot(qc, counted, { revalidate: "stale" });
  const stop = snap.start();

  // First flush writes cleanly; second flush with no changes skips writing.
  await snap.flush();
  expect(writes).toBe(1);
  await snap.flush();
  expect(writes).toBe(1);

  qc.setQueryData(keys.channels("o1"), [{ id: "c1" }, { id: "c2" }]);
  await snap.flush();
  expect(writes).toBe(2);
  stop();

  const parsed = readSnapshot(store.value());
  expect(parsed).not.toBeNull();
  expect(readSnapshot("not-json")).toBeNull();
  expect(
    readSnapshot(JSON.stringify({ v: SNAPSHOT_VERSION, savedAt: 0, owner: "u1", state: { queries: [] } })),
  ).toBeNull();

  const next = new QueryClient();
  const nextSnap = createSnapshot(next, store, { revalidate: "stale" });
  if (parsed) nextSnap.restoreSaved(parsed);
  expect(next.getQueryData(keys.channels("o1"))).toEqual([{ id: "c1" }, { id: "c2" }]);
  expect(next.getQueryState(keys.channels("o1"))?.isInvalidated).toBe(false);

  await nextSnap.revalidateRestored();
  expect(next.getQueryState(keys.channels("o1"))?.isInvalidated).toBe(true);
});
