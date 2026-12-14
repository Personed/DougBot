import { afterEach, beforeEach, expect, test } from "bun:test";
import { schema } from "@talos/db";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, reply: () => ({ chunks: ["ok"] }) });
});
afterEach(() => t.close());

interface Thread {
  id: string;
  title: string | null;
  state: string;
  context: { count: number; moved: boolean } | null;
}

test("threads API: sign-in and same-origin; from a range, list, move, close, archive is read only", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}${path}`, init);
  const post = async (body: string, threadId?: string) => {
    const res = await api(`/channels/${channelId}/messages`, { json: { body, ...(threadId ? { threadId } : {}) } });
    return (await res.json()) as { id: string };
  };
  const a = await post("Onboarding is too long");
  const b = await post("Cut step 3");

  const anon = browser(t);
  expect((await anon(`/api/app/organizations/${orgId}/threads`)).status).toBe(401);
  const range = { channelId, firstMessageId: a.id, lastMessageId: b.id };
  expect((await api("/threads", { json: range, origin: "https://evil.example" })).status).toBe(403);
  const stranger = browser(t);
  await signUp(stranger, "stranger@example.com");
  expect((await stranger(`/api/app/organizations/${orgId}/threads`)).status).toBe(403);

  const created = await api("/threads", { json: range });
  expect(created.status).toBe(201);
  const thread = (await created.json()) as Thread;
  expect(thread).toMatchObject({ title: "Onboarding is too long", state: "open", context: { count: 2, moved: false } });

  const list = (await (await api("/threads")).json()) as { threads: Thread[]; nextCursor: string | null };
  expect(list.threads.map((x) => x.id)).toEqual([thread.id]);
  expect(list.nextCursor).toBeNull();
  const inChannel = (await (await api(`/channels/${channelId}/threads`)).json()) as { threads: Thread[] };
  expect(inChannel.threads.map((x) => x.id)).toEqual([thread.id]);
  expect((await api("/threads?tab=nope")).status).toBe(400);
  expect((await api("/threads?cursor=bad")).status).toBe(400);

  const moved = await api(`/threads/${thread.id}/move`, { json: {} });
  expect(moved.status).toBe(200);
  expect(((await moved.json()) as Thread).context?.moved).toBe(true);
  const top = (await (await api(`/channels/${channelId}/messages`)).json()) as { messages: { id: string }[] };
  expect(top.messages.map((m) => m.id)).toEqual([thread.id]);
  expect((await api(`/threads/${thread.id}/return`, { json: {} })).status).toBe(200);

  const renamed = await api(`/threads/${thread.id}`, { method: "PATCH", json: { title: "Lighter onboarding" } });
  expect(((await renamed.json()) as Thread).title).toBe("Lighter onboarding");

  await post("still talking", thread.id);
  const closed = await api(`/threads/${thread.id}/close`, { json: {} });
  expect(((await closed.json()) as Thread).state).toBe("closed");
  const archived = await api(`/threads/${thread.id}/archive`, { json: {} });
  expect(((await archived.json()) as Thread).state).toBe("archived");
  const late = await api(`/channels/${channelId}/messages`, { json: { body: "late", threadId: thread.id } });
  expect(late.status).toBe(409);
  expect(((await late.json()) as { error: { code: string } }).error.code).toBe("thread.archived");
  const tabs = (await (await api("/threads?tab=archived")).json()) as { threads: Thread[] };
  expect(tabs.threads.map((x) => x.id)).toEqual([thread.id]);
  const back = await api(`/threads/${thread.id}/unarchive`, { json: {} });
  expect(((await back.json()) as Thread).state).toBe("closed");
  expect(((await (await api(`/threads/${thread.id}`)).json()) as Thread).state).toBe("closed");
});

test("unread-threads returns both followed unread replies count and waiting count (mentions / questions / approvals)", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const bia = await joinByInvitation(t, owner, orgId, "bia@example.com");
  const membersRes = (await (await owner(`/api/app/organizations/${orgId}/members`)).json()) as {
    members: { email: string; handle: string }[];
  };
  const ownerHandle = membersRes.members.find((m) => m.email === "owner@example.com")?.handle;
  if (!ownerHandle) throw new Error("missing owner handle");

  const unread = async () =>
    (await (await owner(`/api/app/organizations/${orgId}/unread-threads`)).json()) as {
      count: number;
      waiting: number;
    };
  expect(await unread()).toEqual({ count: 0, waiting: 0 });

  // Owner starts a thread (follows it); Bia posts a plain reply (unread, not waiting on owner).
  const root = (await (
    await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, { json: { body: "Checklist" } })
  ).json()) as { id: string };
  await bia(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, {
    json: { body: "looking now", threadId: root.id },
  });
  expect(await unread()).toEqual({ count: 1, waiting: 0 });

  // Mentioning owner in the thread makes it wait on owner.
  await bia(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, {
    json: { body: `@${ownerHandle} please approve`, threadId: root.id },
  });
  expect(await unread()).toEqual({ count: 1, waiting: 1 });
});

test("channel unread threads span pages and a confirmed batch reads only that person's snapshot", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const bia = await joinByInvitation(t, owner, orgId, "bia@example.com");
  const userId = async (client: typeof owner) =>
    ((await (await client("/api/app/me")).json()) as { user: { id: string } }).user.id;
  const authorUserId = await userId(owner);
  const otherId = await userId(bia);
  const base = `/api/app/organizations/${orgId}`;
  const other = (await (
    await owner(`${base}/channels`, { json: { name: "other", visibility: "private" } })
  ).json()) as { id: string };
  const path = `${base}/channels/${channelId}/threads`;
  const otherPath = `${base}/channels/${other.id}/threads`;
  const list = async (client = owner, url = `${path}?unreadOnly=true`) => {
    const response = await client(url);
    expect(response.status).toBe(200);
    return (await response.json()) as {
      threads: { id: string; unread: number }[];
      nextCursor: string | null;
      readThrough: string;
    };
  };
  const ids = Array.from({ length: 101 }, () => Bun.randomUUIDv7()).sort();
  const oldest = ids[0];
  const newest = ids[100];
  if (!oldest || !newest) throw new Error("Missing test topics");
  const message = { orgId, channelId, authorType: "person" as const, authorUserId, body: "Topic" };
  await t.db.insert(schema.messages).values(ids.map((id) => ({ ...message, id })));
  await t.db.insert(schema.messages).values(
    ids.map((threadId) => ({
      ...message,
      threadId,
      authorUserId: threadId === newest || threadId === oldest ? otherId : authorUserId,
    })),
  );
  const first = await list(owner, `${path}?limit=100`);
  expect(first.threads).toHaveLength(100);
  if (!first.nextCursor) throw new Error("Missing next page");
  const tail = await list(owner, `${path}?unreadOnly=true&cursor=${encodeURIComponent(first.nextCursor)}`);
  expect(tail.threads.map((item) => item.id)).toEqual([oldest]);
  expect((await list()).threads.map((item) => item.id)).toEqual([newest, oldest]);
  expect((await owner(`${base}/threads/${newest}/read`, { json: {} })).status).toBe(204);
  expect((await list()).threads.map((item) => item.id)).toEqual([oldest]);

  const outside = Bun.randomUUIDv7();
  await t.db.insert(schema.messages).values({ ...message, id: outside, channelId: other.id });
  await t.db.insert(schema.messages).values([
    { ...message, threadId: oldest },
    { ...message, channelId: other.id, threadId: outside, authorType: "agent", authorUserId: null },
    { ...message, threadId: newest, authorUserId: otherId },
  ]);
  const snapshot = await list();
  expect(snapshot.threads).toHaveLength(2);
  const json = { ids: [newest, oldest, outside], through: snapshot.readThrough };
  expect((await bia(`${otherPath}/read`, { json })).status).toBe(403);
  expect((await owner(`${path}/read`, { json, origin: "https://evil.example" })).status).toBe(403);
  expect((await owner(`${path}/read`, { json: { ...json, ids } })).status).toBe(400);
  await t.db.insert(schema.messages).values({ ...message, threadId: oldest, authorUserId: otherId });
  expect((await owner(`${path}/read`, { json })).status).toBe(204);
  expect((await list()).threads).toMatchObject([{ id: oldest, unread: 1 }]);
  expect((await list(bia)).threads).toMatchObject([{ id: oldest, unread: 1 }]);
  expect((await list(owner, `${otherPath}?unreadOnly=true`)).threads).toMatchObject([{ id: outside, unread: 1 }]);
  expect((await owner(`${path}/read`, { json: { ...json, through: (await list()).readThrough } })).status).toBe(204);
  expect((await list()).threads).toEqual([]);
});
