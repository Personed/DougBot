import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  ComposioActionError,
  type ComposioRelayIdentity,
  ComposioRelayRefusedError,
  createComposioRelayClient,
  createFakeComposioClient,
  createFakeMailConnector,
  createMemoryRateLimiter,
  FAKE_COMPOSIO_SIGNATURE,
  MailAuthError,
  MailError,
} from "@talos/adapters";
import { type Database, eq, schema } from "@talos/db";
import { createTestDatabase } from "@talos/db/testing";
import { COMPOSIO_RELAY_FORWARD_JOB, createLocalKeyWrapper, setRelayInstallationBlocked } from "@talos/engine";
import { composioRelayRoutes } from "../src/routes/composio-relay";
import { createTestServer, type TestServer } from "./harness";

// TALOS's connector relay's HTTP side (docs/adr/doug-0072-connectors-via-talos.md): installations register on
// their own, every other call needs their credentials, and every refusal reads back as the direct client's error.

let db: Database;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await createTestDatabase());
});
afterEach(async () => {
  await close();
});

const ORG = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";

function relay() {
  const fake = createFakeComposioClient();
  const app = composioRelayRoutes({
    db,
    client: fake.client,
    rateLimiter: createMemoryRateLimiter(),
    keyWrappers: () => [createLocalKeyWrapper("relay-test-secret-".padEnd(48, "x"))],
    monthlyCap: 0,
  });
  const fetch = (async (input: string | URL | Request, init?: RequestInit) =>
    app.request(new URL(String(input)).pathname, init)) as typeof globalThis.fetch;
  let saved: ComposioRelayIdentity | null = null;
  const client = createComposioRelayClient({
    url: "https://relay.example",
    publicUrl: "https://self.example",
    fetch,
    credentials: {
      get: async () => saved,
      save: async (c) => {
        saved = c;
      },
      clear: async () => {
        saved = null;
      },
    },
  });
  return { fake, app, client, creds: () => saved };
}

describe("connector relay routes", () => {
  test("register, then every call needs the installation's credentials", async () => {
    const { app, client, creds } = relay();
    const res = await app.request("/instances", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ publicUrl: "https://self.example/anything", version: "1.0" }),
    });
    expect(res.status).toBe(201);
    const made = (await res.json()) as ComposioRelayIdentity;
    expect(made.webhookSecret.startsWith("whsec_")).toBe(true);
    const [row] = await db.select().from(schema.composioRelayInstallations);
    expect(row?.publicUrl).toBe("https://self.example");
    // Only the hash of its secret, and the webhook secret sealed.
    expect(row?.secretHash).not.toBe(made.secret);
    expect(row?.webhookSecret).not.toContain(made.webhookSecret);

    const call = (auth: string) =>
      app.request("/tools/list", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: auth },
        body: JSON.stringify({ toolkit: "instagram", version: "1" }),
      });
    expect((await call(`Bearer ${made.instanceId}.wrong`)).status).toBe(401);
    expect((await call("Bearer nope")).status).toBe(401);
    expect((await call(`Bearer ${made.instanceId}.${made.secret}`)).status).toBe(200);

    // The client registers by itself on first use.
    await client.listTools("instagram", "1");
    expect(creds()?.instanceId).toBeString();
  });

  test("refusals read back as the direct client's errors; a cut-off installation reads as refused", async () => {
    const { fake, client, creds } = relay();
    const userId = `org_${ORG}`;
    const link = await client.createConnectLink({
      toolkit: "instagram",
      userId,
      callbackUrl: "https://self.example/api/oauth/callback?state=s",
    });
    expect(fake.state.links[0]?.userId).toBe(`relay_${creds()?.instanceId}_${userId}`);
    fake.activate(link.connectedAccountId, "", null);
    const account = { connectedAccountId: link.connectedAccountId, userId, toolkit: "instagram" };

    fake.answer("INSTAGRAM_GET_USER_INFO", new ComposioActionError("Instagram: media not ready", true));
    const failed = await client.executeTool("INSTAGRAM_GET_USER_INFO", account, {}).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(ComposioActionError);
    expect((failed as ComposioActionError).retryable).toBe(true);

    fake.answer("INSTAGRAM_GET_USER_INFO", new MailAuthError("token revoked"));
    expect(await client.executeTool("INSTAGRAM_GET_USER_INFO", account, {}).catch((e: unknown) => e)).toBeInstanceOf(
      MailAuthError,
    );

    // An account the installation never made: refused, Composio never asked.
    const before = fake.state.executions.length;
    const stranger = await client
      .executeTool("INSTAGRAM_GET_USER_INFO", { ...account, connectedAccountId: "ca_other" }, {})
      .catch((e: unknown) => e);
    expect(stranger).toBeInstanceOf(MailError);
    expect(fake.state.executions.length).toBe(before);

    await setRelayInstallationBlocked({ db }, creds()?.instanceId ?? "", true);
    expect(await client.listTools("instagram", "1").catch((e: unknown) => e)).toBeInstanceOf(ComposioRelayRefusedError);
  });
});

describe("on the server", () => {
  let t: TestServer | null = null;
  afterEach(async () => {
    await t?.close();
    t = null;
  });

  const mailWith = (fake: ReturnType<typeof createFakeComposioClient>) => ({
    composio: { client: fake.client, connector: createFakeMailConnector().connector },
    imap: null,
  });
  const register = (server: TestServer) =>
    server.app.request("/api/composio-relay/v1/instances", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });

  test("served only with COMPOSIO_RELAY_SERVE on and the server's own Composio key", async () => {
    const fake = createFakeComposioClient();
    t = await createTestServer({
      env: { COMPOSIO_RELAY_SERVE: "on", COMPOSIO_API_KEY: "ck_test" },
      mail: mailWith(fake),
    });
    expect((await register(t)).status).toBe(201);
    await t.close();
    t = await createTestServer({ env: { COMPOSIO_RELAY_SERVE: "on" }, mail: mailWith(fake) });
    expect((await register(t)).status).toBe(404);
    await t.close();
    t = await createTestServer({ env: { COMPOSIO_API_KEY: "ck_test" }, mail: mailWith(fake) });
    expect((await register(t)).status).toBe(404);
  });

  test("Composio's webhook hands another installation's event on instead of reading it here", async () => {
    const fake = createFakeComposioClient();
    t = await createTestServer({
      env: { COMPOSIO_RELAY_SERVE: "on", COMPOSIO_API_KEY: "ck_test" },
      mail: mailWith(fake),
    });
    const made = (await (await register(t)).json()) as ComposioRelayIdentity;
    await t.db
      .update(schema.composioRelayInstallations)
      .set({ publicUrl: "https://self.example" })
      .where(eq(schema.composioRelayInstallations.id, made.instanceId));
    await t.db.insert(schema.composioRelayAccounts).values({
      connectedAccountId: "ca_theirs",
      installationId: made.instanceId,
      toolkit: "gmail",
      userId: "x",
    });
    const body = JSON.stringify({ type: "account.expired", connectedAccountId: "ca_theirs" });
    const res = await t.app.request("/api/webhooks/composio", {
      method: "POST",
      headers: { "content-type": "application/json", "webhook-signature": FAKE_COMPOSIO_SIGNATURE },
      body,
    });
    expect(res.status).toBe(202);
    const jobs = await t.db.select().from(schema.outbox).where(eq(schema.outbox.kind, COMPOSIO_RELAY_FORWARD_JOB));
    expect(jobs.map((j) => j.payload)).toEqual([{ installationId: made.instanceId, body }]);
  });
});
