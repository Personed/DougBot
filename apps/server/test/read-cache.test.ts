import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { enableCaches, setUserBlocked } from "@talos/engine";
import { pickEncoding, readCacheRule } from "../src/http/read-cache";
import { BOOT_PARTS } from "../src/routes/app/boot";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

// The read cache answers only while the server's caches are on, as in production.
let t: TestServer;
beforeEach(async () => {
  enableCaches(true);
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
});
afterEach(async () => {
  enableCaches(false);
  await t.close();
});

const cacheOf = (res: Response) => res.headers.get("x-cache");

describe("rules", () => {
  test("only the listed reads are kept, never secrets or exports", () => {
    const org = "/api/app/organizations/0b6c7a8e-9d3f-4b8e-8a6e-3a1c2d4e5f60";
    expect(readCacheRule("/api/instance")?.scope).toBe("public");
    expect(readCacheRule("/api/app/me")?.scope).toBe("user");
    expect(readCacheRule("/api/app/models")?.scope).toBe("user");
    expect(readCacheRule(`${org}/boot`)?.scope).toBe("org");
    expect(readCacheRule(`${org}/channels/abc/messages`)?.channelId).toBe("abc");
    expect(readCacheRule(`${org}/channels/abc/messages`)?.ttlMs).toBe(10_000);
    expect(readCacheRule(`${org}/vault/items`)).toBeNull();
    expect(readCacheRule(`${org}/secrets`)).toBeNull();
    expect(readCacheRule(`${org}/credentials`)).toBeNull();
    expect(readCacheRule(`${org}/audit/export`)).toBeNull();
    expect(readCacheRule(`${org}/audit`)).toBeNull();
    expect(readCacheRule(`${org}/artifacts`)).toBeNull();
    expect(readCacheRule("/api/app/device-accounts")).toBeNull();
  });

  test("encoding: zstd, then gzip, then none; a weight of 0 refuses", () => {
    expect(pickEncoding("gzip, deflate, br, zstd")).toBe("zstd");
    expect(pickEncoding("gzip")).toBe("gzip");
    expect(pickEncoding("zstd;q=0, gzip")).toBe("gzip");
    expect(pickEncoding("zstd;q=0, gzip;q=0")).toBe("identity");
    expect(pickEncoding("*")).toBe("zstd");
    expect(pickEncoding("*;q=0, gzip")).toBe("gzip");
    expect(pickEncoding(undefined)).toBe("identity");
  });
});

test("a second read is a HIT with the same body, and identical reads at once share one", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);

  const first = await owner("/api/app/me");
  expect(cacheOf(first)).toBe("MISS");
  const second = await owner("/api/app/me");
  expect(cacheOf(second)).toBe("HIT");
  expect(await second.json()).toEqual(await first.json());
  expect(second.headers.get("cache-control")).toBe("no-store");
  expect(second.headers.get("x-frame-options")).toBe("DENY");
  expect(second.headers.get("set-cookie")).toBeNull();

  const path = `/api/app/organizations/${orgId}/channels`;
  const together = await Promise.all(Array.from({ length: 6 }, () => owner(path)));
  const marks = together.map(cacheOf);
  expect(marks.filter((m) => m === "MISS")).toHaveLength(1);
  expect(marks.filter((m) => m?.startsWith("HIT"))).toHaveLength(5);
  expect(marks.some((m) => m === "HIT; singleflight")).toBe(true);
  const bodies = await Promise.all(together.map((r) => r.json()));
  for (const b of bodies) expect(b).toEqual(bodies[0]);
});

test("each person reads only their own: B never gets A's kept answers", async () => {
  const a = browser(t);
  await signUp(a, "a@example.com");
  const { orgId, channelId } = await seedOrg(a);
  await a(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, { json: { body: "só da A" } });
  const b = await joinByInvitation(t, a, orgId, "b@example.com");
  const stranger = browser(t);
  await signUp(stranger, "stranger@example.com");

  const paths = [
    "/api/app/me",
    `/api/app/organizations/${orgId}/channels`,
    `/api/app/organizations/${orgId}/dms`,
    `/api/app/organizations/${orgId}/me/sidebar/view`,
    `/api/app/organizations/${orgId}/channels/${channelId}/messages`,
    // Last: its parts are read through their own routes, so it keeps B's own answers for them too.
    `/api/app/organizations/${orgId}/boot`,
  ];
  for (const path of paths) {
    // A's read kept twice over, then B's: B's is a miss, answered by the route for B.
    await a(path);
    expect(cacheOf(await a(path))).toBe("HIT");
    const forB = await b(path);
    expect(cacheOf(forB)).toBe("MISS");
    if (path === "/api/app/me") {
      expect(((await forB.json()) as { user: { email: string } }).user.email).toBe("b@example.com");
    }
    // Someone outside the workspace: refused by the route, never served from what A or B read.
    if (path !== "/api/app/me") {
      const refused = await stranger(path);
      expect(refused.status).toBeGreaterThanOrEqual(400);
      expect(cacheOf(refused)).toBeNull();
      expect(cacheOf(await stranger(path))).toBeNull();
    }
  }
  // Nobody signed in: never a kept answer.
  const anonymous = await t.app.request(`/api/app/organizations/${orgId}/channels`);
  expect(anonymous.status).toBe(401);
  expect(cacheOf(anonymous)).toBeNull();
});

test("a write ends the reads it changed", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const org = `/api/app/organizations/${orgId}`;

  await owner(`${org}/channels`);
  expect(cacheOf(await owner(`${org}/channels`))).toBe("HIT");
  expect((await owner(`${org}/channels`, { json: { name: "marketing" } })).status).toBeLessThan(300);
  const channels = await owner(`${org}/channels`);
  expect(cacheOf(channels)).toBe("MISS");
  expect(JSON.stringify(await channels.json())).toContain("marketing");

  await owner(`${org}/channels/${channelId}/messages`);
  expect(cacheOf(await owner(`${org}/channels/${channelId}/messages`))).toBe("HIT");
  await owner(`${org}/channels/${channelId}/messages`, { json: { body: "mensagem nova" } });
  const messages = await owner(`${org}/channels/${channelId}/messages`);
  expect(cacheOf(messages)).toBe("MISS");
  expect(JSON.stringify(await messages.json())).toContain("mensagem nova");

  const viewed = (await (await owner(`${org}/me/sidebar/view`)).json()) as { view: { showAllAgents: boolean } };
  expect(cacheOf(await owner(`${org}/me/sidebar/view`))).toBe("HIT");
  const changed = { ...viewed.view, showAllAgents: !viewed.view.showAllAgents };
  expect((await owner(`${org}/me/sidebar/view`, { method: "PUT", json: { view: changed } })).status).toBe(200);
  const after = await owner(`${org}/me/sidebar/view`);
  expect(cacheOf(after)).toBe("MISS");
  expect(((await after.json()) as typeof viewed).view.showAllAgents).toBe(!viewed.view.showAllAgents);

  await owner("/api/app/me");
  expect(cacheOf(await owner("/api/app/me"))).toBe("HIT");
  expect((await owner("/api/app/me", { method: "PATCH", json: { locale: "en" } })).status).toBe(204);
  const me = await owner("/api/app/me");
  expect(cacheOf(me)).toBe("MISS");
  expect(((await me.json()) as { user: { locale: string } }).user.locale).toBe("en");

  // A change to the workspace reaches the person's own list of workspaces.
  await owner("/api/app/me");
  expect(cacheOf(await owner("/api/app/me"))).toBe("HIT");
  await owner(org, { method: "PATCH", json: { name: "Acme 2" } });
  const renamed = await owner("/api/app/me");
  expect(cacheOf(renamed)).toBe("MISS");
});

test("an event published by a worker or an agent ends the reads it changed", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const org = `/api/app/organizations/${orgId}`;
  const me = ((await (await owner("/api/app/me")).json()) as { user: { id: string } }).user.id;
  const pubsub = t.adapters.pubsub;

  const warm = async (path: string) => {
    await owner(path);
    expect(cacheOf(await owner(path))).toBe("HIT");
  };

  await warm(`${org}/agents`);
  await pubsub.publish(`org:${orgId}`, { type: "agent.updated" });
  expect(cacheOf(await owner(`${org}/agents`))).toBe("MISS");

  await warm(`${org}/approvals`);
  await pubsub.publish(`user:${orgId}:${me}`, { type: "approval.created" });
  expect(cacheOf(await owner(`${org}/approvals`))).toBe("MISS");

  // The channel's workspace learned from the reads that listed it.
  await warm(`${org}/channels`);
  await warm(`${org}/channels/${channelId}/messages`);
  await pubsub.publish("chat-activity", { type: "channel.activity", channelId });
  expect(cacheOf(await owner(`${org}/channels`))).toBe("MISS");
  expect(cacheOf(await owner(`${org}/channels/${channelId}/messages`))).toBe("MISS");

  await warm(`${org}/channels/${channelId}/messages`);
  await pubsub.publish(`channel:${channelId}`, { type: "message.created" });
  expect(cacheOf(await owner(`${org}/channels/${channelId}/messages`))).toBe("MISS");

  // What changes no read (a reply being written) leaves them.
  await warm(`${org}/channels/${channelId}/messages`);
  await pubsub.publish(`channel:${channelId}`, { type: "agent.draft" });
  expect(cacheOf(await owner(`${org}/channels/${channelId}/messages`))).toBe("HIT");
});

test("signing out, leaving and a blocked account end the kept session at once", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const kept = owner.cookie();
  const again = () => t.app.request("/api/app/me", { headers: { cookie: kept } });

  expect((await again()).status).toBe(200);
  expect((await again()).status).toBe(200);
  expect((await owner("/api/auth/sign-out", { json: {} })).status).toBe(200);
  expect((await again()).status).toBe(401);
  expect((await t.app.request(`/api/app/organizations/${orgId}/boot`, { headers: { cookie: kept } })).status).toBe(401);

  const member = browser(t);
  await signUp(member, "member@example.com");
  const memberId = ((await (await member("/api/app/me")).json()) as { user: { id: string } }).user.id;
  const own = await seedOrg(member);
  expect(cacheOf(await member(`/api/app/organizations/${own.orgId}/channels`))).toBe("MISS");
  expect(cacheOf(await member(`/api/app/organizations/${own.orgId}/channels`))).toBe("HIT");
  await setUserBlocked({ db: t.db, pubsub: t.adapters.pubsub }, memberId, { blocked: true, reason: null });
  expect((await member("/api/app/me")).status).toBe(401);
  expect((await member(`/api/app/organizations/${own.orgId}/channels`)).status).toBe(401);
});

test("never keeps a refusal or an error", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const missing = `/api/app/organizations/${crypto.randomUUID()}/channels`;
  for (let i = 0; i < 2; i++) {
    const res = await owner(missing);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(cacheOf(res)).toBeNull();
  }
  // A path no rule names passes untouched, whatever it answers.
  for (let i = 0; i < 2; i++) expect(cacheOf(await owner(`/api/app/organizations/${orgId}/vault/items`))).toBeNull();
});

test("a kept answer goes as zstd, gzip or plain, as the request takes it", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const path = `/api/app/organizations/${orgId}/boot`;
  const plain = await owner(path, { headers: { "accept-encoding": "identity" } });
  expect(cacheOf(plain)).toBe("MISS");
  expect(plain.headers.get("content-encoding")).toBeNull();
  const text = await plain.text();
  expect(text.length).toBeGreaterThan(1024);
  expect(plain.headers.get("vary")).toContain("Accept-Encoding");

  const zstd = await owner(path, { headers: { "accept-encoding": "gzip, zstd" } });
  expect(cacheOf(zstd)).toBe("HIT");
  expect(zstd.headers.get("content-encoding")).toBe("zstd");
  const zbytes = new Uint8Array(await zstd.arrayBuffer());
  expect(Number(zstd.headers.get("content-length"))).toBe(zbytes.byteLength);
  expect(new TextDecoder().decode(Bun.zstdDecompressSync(zbytes))).toBe(text);

  const gzip = await owner(path, { headers: { "accept-encoding": "zstd;q=0, gzip" } });
  expect(gzip.headers.get("content-encoding")).toBe("gzip");
  expect(new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(await gzip.arrayBuffer())))).toBe(text);

  const none = await owner(path);
  expect(none.headers.get("content-encoding")).toBeNull();
  expect(await none.text()).toBe(text);
});

test("…/boot with the cache on says what each part's own route says", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const stranger = browser(t);
  await signUp(stranger, "stranger@example.com");
  expect((await stranger(`/api/app/organizations/${orgId}/boot`)).status).toBe(404);
  expect((await stranger(`/api/app/organizations/${orgId}/boot`)).status).toBe(404);

  for (let round = 0; round < 2; round++) {
    const boot = (await (await owner(`/api/app/organizations/${orgId}/boot`)).json()) as {
      parts: Record<string, { status: number; body: unknown }>;
    };
    for (const name of Object.keys(BOOT_PARTS) as (keyof typeof BOOT_PARTS)[]) {
      const direct = await owner(`/api/app/organizations/${orgId}${BOOT_PARTS[name]}`);
      expect(boot.parts[name]?.status).toBe(direct.status);
      expect(boot.parts[name]?.body).toEqual(await direct.json());
    }
  }
});

test("READ_CACHE=off: every read comes from the database, none is kept", async () => {
  const off = await createTestServer({ env: { ALLOW_SIGNUP: "true", READ_CACHE: "off" } });
  try {
    const owner = browser(off);
    await signUp(owner, "off@example.com");
    const first = await owner("/api/app/me");
    const second = await owner("/api/app/me");
    expect(first.status).toBe(200);
    expect(cacheOf(first)).toBeNull();
    expect(cacheOf(second)).toBeNull();
  } finally {
    await off.close();
  }
});
