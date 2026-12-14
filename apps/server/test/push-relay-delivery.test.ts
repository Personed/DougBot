import { afterEach, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { FCM_URL, type fcmMessage, GOOGLE_TOKEN_URL } from "@talos/adapters";
import { testConfig } from "@talos/config";
import { eq, schema } from "@talos/db";
import { notify, relayCredentials, sha256 } from "@talos/engine";
import { checkAndroidPushRelay } from "../scripts/check-push-relay";
import { browser, createTestServer, ORIGIN, seedOrg, signUp, type TestServer } from "./harness";

const site = "https://dougbot.app";
const base = `${site}/api/push-relay/v1`;
const token = `android:APA91b${"x".repeat(140)}`;
const account = {
  type: "service_account",
  project_id: "relay-test",
  client_email: "push@relay-test.iam.gserviceaccount.com",
  private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }),
};
const relayEnv = {
  PUBLIC_URL: site,
  PUSH_RELAY_SERVE: "on",
  FIREBASE_SERVICE_ACCOUNT: Buffer.from(JSON.stringify(account)).toString("base64"),
};

const servers: TestServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});

async function start(pushFetch: typeof fetch, env: Record<string, string> = {}) {
  const server = await createTestServer({ env, pushFetch });
  servers.push(server);
  return server;
}

function transport(handle: (request: Request) => Response | Promise<Response>): typeof fetch {
  return (async (input, init) => handle(new Request(String(input), init))) as typeof fetch;
}

async function registerPhone(server: TestServer) {
  const owner = browser(server);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId, channelId } = await seedOrg(owner);
  await server.drain();
  const response = await owner("/api/app/push/devices", {
    origin: null,
    headers: { "x-agentes-client": "mobile" },
    json: { token, platform: "android", locale: "pt-BR" },
  });
  expect(response.status).toBe(204);
  const [device] = await server.db.select().from(schema.pushDevices);
  if (!device) throw new Error("Phone was not registered");
  const userId = device.userId;
  async function mention(text: string) {
    const [notice] = await notify(
      { db: server.db, pubsub: server.adapters.pubsub },
      {
        orgId,
        userIds: [userId],
        kind: "mention",
        groupKey: crypto.randomUUID(),
        actor: { type: "agent", id: agentId },
        source: { channelId },
        latest: { text },
      },
    );
    if (!notice) throw new Error("No mention");
    await server.drain();
    const [job] = await server.db
      .select()
      .from(schema.outbox)
      .where(eq(schema.outbox.dedupeKey, `push.send:${notice.id}`));
    return { job, notificationId: notice.id };
  }
  return { orgId, channelId, userId, mention };
}

test("the deployment check rejects disabled, APNs-only and unusable Android configurations before any request", async () => {
  const requests: string[] = [];
  const http = transport((request) => {
    requests.push(request.url);
    return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
  });
  const config = testConfig(relayEnv);
  expect(await checkAndroidPushRelay({ ...config, SERVER_ROLE: "worker" }, http)).toContain("worker");
  expect(await checkAndroidPushRelay({ ...config, PUSH_RELAY_SERVE: "off" }, http)).toContain("PUSH_RELAY_SERVE");
  expect(await checkAndroidPushRelay({ ...config, PUBLIC_URL: "http://localhost" }, http)).toContain("HTTPS");
  const apple = testConfig({
    PUSH_RELAY_SERVE: "on",
    PUBLIC_URL: site,
    APNS_KEY: generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }),
    APNS_KEY_ID: "ABC123DEFG",
    APNS_TEAM_ID: "XYZ987WVUT",
  });
  expect(await checkAndroidPushRelay(apple, http)).toContain("FIREBASE_SERVICE_ACCOUNT");
  const broken = testConfig({
    ...relayEnv,
    FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ ...account, private_key: apple.APNS_KEY }),
  });
  expect(await checkAndroidPushRelay(broken, http)).toContain("RSA signing key");
  expect(requests).toEqual([]);
});

test("the deployment check distinguishes a missing route from a proxy error, redirect or other 401", async () => {
  const config = testConfig(relayEnv);
  const missing = () => new Response(null, { status: 404 });
  expect(await checkAndroidPushRelay(config, transport(missing))).toContain(
    "local API: expected 401 unauthorized, got HTTP 404",
  );
  for (const status of [404, 302, 401, 200]) {
    const http = transport((request) =>
      request.url === `${base}/send`
        ? Response.json({ error: { code: "login_required" } }, { status })
        : Response.json({ error: { code: "unauthorized" } }, { status: 401 }),
    );
    expect(await checkAndroidPushRelay(config, http)).toContain("check PUBLIC_URL and proxy");
  }
});

test("direct without Firebase and off even with Firebase never fall back to the relay", async () => {
  const calls: string[] = [];
  const http = transport((request) => {
    calls.push(request.url);
    return new Response(null, { status: 404 });
  });
  const direct = await start(http, { PUSH_SENDER: "direct" });
  const off = await start(http, { PUSH_SENDER: "off", FIREBASE_SERVICE_ACCOUNT: relayEnv.FIREBASE_SERVICE_ACCOUNT });
  for (const server of [direct, off]) {
    const results = await server.adapters.push?.send([
      { platform: "android", to: token, title: "Mention", body: "Private message", data: {} },
    ]);
    expect(results).toMatchObject([{ ok: false, skipped: true, unregistered: false }]);
    expect((await server.app.request("/api/push-relay/v1/send", { method: "POST" })).status).toBe(404);
  }
  expect(calls).toEqual([]);
});

test("a missing relay fails registration with 404, without losing the device or storing credentials", async () => {
  const calls: string[] = [];
  const installation = await start(
    transport((request) => {
      calls.push(request.url);
      return new Response(null, { status: 404 });
    }),
  );
  const phone = await registerPhone(installation);
  expect((await installation.app.request("/api/push-relay/v1/send", { method: "POST" })).status).toBe(404);
  const { job } = await phone.mention("Check the relay");
  expect(job).toMatchObject({ status: "failed", lastErrorStatus: 404 });
  expect(calls).toEqual([`${base}/instances`]);
  expect(await installation.db.select().from(schema.instancePush)).toHaveLength(0);
  expect(await installation.db.select().from(schema.pushDevices)).toHaveLength(1);
});

test("auto: device → outbox → installation → relay → FCM, including retry and unregistration", async () => {
  const google: string[] = [];
  const sent: ReturnType<typeof fcmMessage>[] = [];
  const relay = await start(
    transport(async (request) => {
      google.push(request.url);
      if (request.url === GOOGLE_TOKEN_URL) return Response.json({ access_token: "local-access" });
      if (request.headers.get("authorization") !== "Bearer local-access") return new Response(null, { status: 401 });
      sent.push((await request.json()) as ReturnType<typeof fcmMessage>);
      if (sent.length === 1) return new Response(null, { status: 503 });
      if (sent.length === 2) return Response.json({ name: "projects/relay-test/messages/1" });
      return Response.json({ error: { details: [{ errorCode: "UNREGISTERED" }] } }, { status: 404 });
    }),
    relayEnv,
  );
  const probes: unknown[] = [];
  const check = await checkAndroidPushRelay(
    relay.config,
    transport(async (request) => {
      probes.push({
        url: request.url,
        method: request.method,
        authorized: request.headers.has("authorization"),
        redirect: request.redirect,
        body: await request.clone().json(),
      });
      return relay.app.request(request);
    }),
  );
  expect(check).toBeNull();
  const probe = { method: "POST", authorized: false, redirect: "manual", body: { messages: [] } };
  expect(probes).toEqual([
    { ...probe, url: "http://127.0.0.1:3000/api/push-relay/v1/send" },
    { ...probe, url: `${base}/send` },
  ]);
  const calls: string[] = [];
  const installation = await start(
    transport((request) => {
      calls.push(request.url);
      return relay.app.request(request);
    }),
  );
  const phone = await registerPhone(installation);
  expect(await relay.db.select().from(schema.pushRelayInstances)).toHaveLength(0);
  expect(calls).toEqual([]);
  expect(google).toEqual([]);

  const { job, notificationId } = await phone.mention("Please review");
  expect(job).toMatchObject({ status: "pending", attempts: 1 });
  expect(await installation.db.select().from(schema.pushDevices)).toHaveLength(1);
  expect(calls).toEqual([`${base}/instances`, `${base}/send`]);
  const saved = await relayCredentials(installation.db, () => [installation.adapters.keyWrapper], base).get();
  if (!saved) throw new Error("No installation credentials");
  const [local] = await installation.db.select().from(schema.instancePush);
  expect(local?.relaySecret?.includes(saved.secret)).toBe(false);
  const [registered] = await relay.db.select().from(schema.pushRelayInstances);
  expect(registered).toMatchObject({ id: saved.instanceId, secretHash: sha256(saved.secret), sent: 1 });
  expect(JSON.stringify(registered)).not.toContain(token);
  expect(JSON.stringify(registered)).not.toContain("Please review");

  await installation.db
    .update(schema.outbox)
    .set({ nextAttemptAt: new Date(0) })
    .where(eq(schema.outbox.kind, "push.send"));
  await installation.drain();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
  expect(sent[1]?.message).toMatchObject({ token, data: { channelId: "default", message: "Please review" } });
  expect(JSON.parse(sent[1]?.message.data.body ?? "{}")).toMatchObject({
    kind: "mention",
    orgId: phone.orgId,
    channelId: phone.channelId,
    user: phone.userId,
    server: ORIGIN,
    notificationId,
  });
  const [retried] = await installation.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "push.send"));
  expect(retried).toMatchObject({ status: "done", attempts: 2 });
  await phone.mention("No longer registered");
  expect(await installation.db.select().from(schema.pushDevices)).toHaveLength(0);
  expect(calls).toEqual([`${base}/instances`, `${base}/send`, `${base}/send`, `${base}/send`]);
  const send = `${FCM_URL}/v1/projects/relay-test/messages:send`;
  expect(google).toEqual([GOOGLE_TOKEN_URL, send, send, send]);
});
