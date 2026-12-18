import { expect, test } from "bun:test";
import { hashKey, QueryClient, QueryObserver } from "@tanstack/react-query";
import {
  type ApiClient,
  ApiError,
  type Approval,
  type ArtifactDetail,
  type BlockState,
  type Choices,
  catchUpWorkspace,
  channelsQuery,
  conversationKept,
  keptLive,
  keys,
  MESSAGES_PAGE,
  type Message,
  type MessageCards,
  messagesQuery,
  notifyOncePerFrame,
  openConversation,
  type Poll,
  readBoot,
  rememberWorkspace,
  seedBoot,
  seedCards,
  unlessBooting,
  type WorkspaceBoot,
  withNewer,
} from "../src/index";

const msg = (id: string, createdAt: string, over: Partial<Message> = {}): Message => ({
  id,
  channelId: "c1",
  threadId: null,
  author: { type: "person", id: "u1" },
  body: id,
  mentionedAgentIds: [],
  agentRunId: null,
  meta: {},
  createdAt,
  ...over,
});

const bootPayload = (): WorkspaceBoot => ({
  parts: {
    channels: { status: 200, body: { channels: [{ id: "c1", name: "general" }] } },
    dms: { status: 200, body: { dms: [] } },
    agents: { status: 200, body: { agents: [{ id: "a1", name: "Doug" }] } },
    formerAgents: { status: 200, body: { agents: [] } },
    members: { status: 200, body: { members: [{ userId: "u1", role: "owner" }] } },
    roles: { status: 200, body: { roles: [{ id: "r1", name: "Owner" }], areas: [] } },
    agentStatus: { status: 200, body: { agents: [{ agentId: "a1", state: "idle" }] } },
    working: { status: 200, body: { runs: [] } },
    approvals: { status: 200, body: { approvals: [] } },
    notificationCount: { status: 200, body: { unread: 3, waiting: 1 } },
    unreadThreads: { status: 200, body: { count: 0 } },
    machineOutages: { status: 200, body: { outages: [] } },
    sidebarView: { status: 200, body: { view: { pinned: [] } } },
  },
});

test("seedBoot seeds all 13 caches including zero counts and invalidates missing or errored parts", () => {
  const qc = new QueryClient();
  const payload = bootPayload();
  payload.parts.roles = { status: 500, body: { error: { code: "boom", message: "fail" } } };
  qc.setQueryData(keys.roles("o1"), { roles: [{ id: "old" }] });

  seedBoot(qc, "o1", payload);

  expect(qc.getQueryData(keys.channels("o1"))).toEqual([{ id: "c1", name: "general" }]);
  expect(qc.getQueryData(keys.unreadThreads("o1"))).toBe(0);
  expect(qc.getQueryData(keys.working("o1"))).toEqual([]);
  expect(qc.getQueryData(keys.sidebarView("o1"))).toEqual({ pinned: [] });
  expect(qc.getQueryState(keys.roles("o1"))?.isInvalidated).toBe(true);
});

test("readBoot joins in-flight calls, holds unlessBooting while pending, and falls back on error", async () => {
  const qc = new QueryClient();
  qc.setQueryData(keys.me, { user: { id: "u1" }, organizations: [] });
  qc.setQueryData(keys.channels("o1"), [{ id: "old" }]);

  let resolveBoot: (v: WorkspaceBoot) => void = () => {};
  let calls = 0;
  const api = {
    orgs: {
      boot: () => {
        calls++;
        return new Promise<WorkspaceBoot>((r) => {
          resolveBoot = r;
        });
      },
    },
  } as unknown as ApiClient;

  const p1 = readBoot(qc, api, "o1");
  const p2 = readBoot(qc, api, "o1");
  expect(calls).toBe(1);
  expect(unlessBooting({ queryKey: keys.channels("o1") })).toBe(false);

  resolveBoot(bootPayload());
  expect(await Promise.all([p1, p2])).toEqual([true, true]);
  expect(unlessBooting({ queryKey: keys.channels("o1") })).toBe(true);
  expect(qc.getQueryData(keys.channels("o1"))).toEqual([{ id: "c1", name: "general" }]);

  // Fresh boot skips repeat calls unless forced.
  expect(await readBoot(qc, api, "o1")).toBe(true);
  expect(calls).toBe(1);

  // Forced failure invalidates all boot parts cleanly.
  const failing = { orgs: { boot: async () => Promise.reject(new Error("down")) } } as unknown as ApiClient;
  expect(await readBoot(qc, failing, "o1", { force: true })).toBe(false);
  expect(unlessBooting({ queryKey: keys.channels("o1") })).toBe(true);
  expect(qc.getQueryState(keys.channels("o1"))?.isInvalidated).toBe(true);
});

test("readBoot discards answer if cache cleared by sign-out while request was in flight", async () => {
  const qc = new QueryClient();
  qc.setQueryData(keys.me, { user: { id: "u1" }, organizations: [] });
  let resolveBoot: (v: WorkspaceBoot) => void = () => {};
  const api = {
    orgs: { boot: () => new Promise<WorkspaceBoot>((r) => (resolveBoot = r)) },
  } as unknown as ApiClient;

  const pending = readBoot(qc, api, "o1");
  qc.clear();
  resolveBoot(bootPayload());
  expect(await pending).toBe(false);
  expect(qc.getQueryData(keys.channels("o1"))).toBeUndefined();
});

test("seedCards seeds versioned/latest artifacts, polls, choices, blocks, and approvals", () => {
  const qc = new QueryClient();
  const cards: MessageCards = {
    artifacts: [{ id: "art1", kind: "file", title: "pic.png", version: 2, shownVersion: 2 } as ArtifactDetail],
    polls: [{ id: "p1", closesAt: null, closedAt: null, people: [], votes: [] } as unknown as Poll],
    choices: [{ id: "ch1", options: [], answer: null } as unknown as Choices],
    blocks: [{ id: "b1", version: 1, state: { step: 2 } } as unknown as BlockState],
    approvals: [{ id: "ap1", status: "pending" } as Approval],
  };

  seedCards(qc, "o1", cards);

  expect((qc.getQueryData(keys.artifact("o1", "art1", 2)) as ArtifactDetail).title).toBe("pic.png");
  expect((qc.getQueryData(keys.artifact("o1", "art1")) as ArtifactDetail).title).toBe("pic.png");
  expect((qc.getQueryData(keys.poll("o1", "p1")) as Poll).id).toBe("p1");
  expect((qc.getQueryData(keys.choices("o1", "ch1")) as Choices).id).toBe("ch1");
  expect((qc.getQueryData(keys.blockState("o1", "b1", 1)) as BlockState).state).toEqual({ step: 2 });
  expect((qc.getQueryData(keys.approval("o1", "ap1")) as Approval).id).toBe("ap1");
});

test("seedCards does not revive an artifact a direct read found gone or forbidden", () => {
  const qc = new QueryClient();
  const old = { id: "art1", kind: "block", title: "old", version: 2, shownVersion: 2 } as ArtifactDetail;
  const fresh = { ...old, title: "fresh" };
  qc.setQueryData(keys.artifact("o1", "art1", 2), old);
  qc.setQueryData(keys.artifact("o1", "art1"), old);
  for (const key of [keys.artifact("o1", "art1", 2), keys.artifact("o1", "art1")])
    qc.getQueryCache()
      .get(hashKey(key))
      ?.setState({ status: "error", error: new ApiError(404, "not_found", "missing"), fetchStatus: "idle" });

  seedCards(qc, "o1", {
    artifacts: [fresh],
    polls: [],
    choices: [],
    blocks: [],
    approvals: [],
  });

  expect((qc.getQueryData(keys.artifact("o1", "art1", 2)) as ArtifactDetail).title).toBe("old");
  expect((qc.getQueryData(keys.artifact("o1", "art1")) as ArtifactDetail).title).toBe("old");
  expect(qc.getQueryState(keys.artifact("o1", "art1", 2))?.status).toBe("error");
  expect(qc.getQueryState(keys.artifact("o1", "art1"))?.status).toBe("error");
});

test("withNewer merges incremental pages and keptLive gates incremental vs whole reads", async () => {
  const m1 = msg("m1", "2026-11-10T10:00:00.000Z");
  const m2 = msg("m2", "2026-11-10T10:02:00.000Z");
  const m2Edited = msg("m2", "2026-11-10T10:02:00.000Z", { body: "edited" });
  const m3 = msg("m3", "2026-11-10T10:03:00.000Z");
  expect(withNewer([m1, m2], [m2Edited, m3]).map((m) => [m.id, m.body])).toEqual([
    ["m1", "m1"],
    ["m2", "edited"],
    ["m3", "m3"],
  ]);

  const qc = new QueryClient();
  const asked: { after?: string; limit?: number }[] = [];
  const api = {
    chat: {
      messages: async (_o: string, _c: string, opts: { after?: string; limit?: number }) => {
        asked.push({ after: opts.after, limit: opts.limit });
        return opts.after ? [m3] : [m1, m2];
      },
    },
  } as unknown as ApiClient;

  const close = openConversation(qc, "o1", "c1");
  expect(keptLive(qc, "o1", "c1")).toBe(false);
  await qc.fetchQuery(messagesQuery(api, "o1", "c1"));
  expect(asked[0]).toEqual({ after: undefined, limit: MESSAGES_PAGE });
  expect(keptLive(qc, "o1", "c1")).toBe(true);

  await qc.fetchQuery({ ...messagesQuery(api, "o1", "c1"), staleTime: 0 });
  expect(asked[1]?.after).toBe("2026-11-10T10:01:00.000Z");
  expect(qc.getQueryData<Message[]>(keys.messages("o1", "c1"))?.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);

  // Closing removes live continuity so next read fetches whole page.
  close();
  expect(keptLive(qc, "o1", "c1")).toBe(false);
});

test("catchUpWorkspace reads boot, me, open conversations and what else is on screen, never a closed page", async () => {
  const qc = new QueryClient();
  let bootCalls = 0;
  let meCalls = 0;
  let openChatCalls = 0;
  let closedChatCalls = 0;
  const api = {
    account: { me: async () => (++meCalls, { user: { id: "u1" }, organizations: [] }) },
    orgs: {
      boot: async () => {
        bootCalls++;
        return bootPayload();
      },
    },
    chat: {
      messages: async (_o: string, ch: string) => {
        if (ch === "open") openChatCalls++;
        else closedChatCalls++;
        return [msg(`${ch}-1`, "2026-11-10T10:00:00.000Z", { channelId: ch })];
      },
    },
  } as unknown as ApiClient;

  rememberWorkspace(qc, api, "o1");
  qc.setQueryData(keys.me, { user: { id: "u1" }, organizations: [] });
  qc.setQueryData(keys.messages("o1", "open"), [msg("open-0", "2026-11-10T09:59:00.000Z", { channelId: "open" })]);
  qc.setQueryData(keys.messages("o1", "other"), [msg("other-0", "2026-11-10T09:59:00.000Z", { channelId: "other" })]);

  const close = openConversation(qc, "o1", "open");
  const meObs = new QueryObserver(qc, { queryKey: keys.me, queryFn: () => api.account.me() });
  const openObs = new QueryObserver(qc, messagesQuery(api, "o1", "open"));
  const otherObs = new QueryObserver(qc, messagesQuery(api, "o1", "other"));
  const unsub = [meObs.subscribe(() => {}), openObs.subscribe(() => {}), otherObs.subscribe(() => {})];

  // Something else on screen (a plan's limits) and something nobody is showing.
  let shownCalls = 0;
  let hiddenCalls = 0;
  qc.setQueryData(keys.limits("o1"), 0);
  const shownObs = new QueryObserver(qc, {
    queryKey: keys.limits("o1"),
    queryFn: async () => ++shownCalls,
    staleTime: Number.POSITIVE_INFINITY,
  });
  await qc.prefetchQuery({ queryKey: keys.people("o1"), queryFn: async () => ++hiddenCalls });
  unsub.push(shownObs.subscribe(() => {}));

  await catchUpWorkspace(qc, true);

  expect(shownCalls).toBe(1);
  expect(hiddenCalls).toBe(1);
  expect(qc.getQueryState(keys.people("o1"))?.isInvalidated).toBe(true);
  expect(bootCalls).toBe(1);
  expect(meCalls).toBeGreaterThanOrEqual(1);
  expect(openChatCalls).toBeGreaterThanOrEqual(1);
  expect(closedChatCalls).toBe(0);
  expect(qc.getQueryState(keys.messages("o1", "other"))?.isInvalidated).toBe(true);

  for (const fn of unsub) fn();
  close();
});

test("conversationKept and notifyOncePerFrame coalesce cache notifications", async () => {
  const qc = new QueryClient();
  qc.setQueryData(keys.messages("o1", "c1"), [msg("m1", "2026-11-10T10:00:00.000Z")]);
  expect(conversationKept(qc, "o1", "c1", "m1")).toBe(true);
  expect(conversationKept(qc, "o1", "c1", "m2")).toBe(false);
  expect(conversationKept(qc, "o1", "c1", "m1", true)).toBe(false);

  let rafCb: (() => void) | undefined;
  const scheduler = notifyOncePerFrame((cb) => {
    rafCb = cb;
    return 1;
  }, 500);
  const ran: number[] = [];
  scheduler(() => ran.push(1));
  scheduler(() => ran.push(2));
  expect(ran).toEqual([]);
  rafCb?.();
  expect(ran).toEqual([1, 2]);
});

test("channelsQuery preserves unlessBooting on mounted stale queries", () => {
  const opts = channelsQuery({} as ApiClient, "o1");
  expect(opts.refetchOnMount).toBe(unlessBooting);
});
