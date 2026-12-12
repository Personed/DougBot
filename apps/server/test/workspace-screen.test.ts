import { afterEach, expect, test } from "bun:test";
import { createFakeWhatsAppGateway } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import { createOrganization } from "@talos/engine";
import { browser, createTestServer, seedOrg, signUp, TEST_WHATSAPP_WEBHOOK_AUTH, type TestServer } from "./harness";

let t: TestServer | undefined;
afterEach(async () => {
  const current = t;
  t = undefined;
  await current?.close();
});

test("agent workspace endpoint answers a clean no-computer state for Tela", async () => {
  t = await createTestServer();
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId } = await seedOrg(owner);

  const res = await owner(`/api/app/organizations/${orgId}/agents/${agentId}/workspace`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    state: "no_computer",
    machine: null,
    files: [],
    latestScreenshot: null,
    terminal: [],
    filesError: null,
  });
  expect((await owner(`/api/app/organizations/${orgId}/agents/${agentId}/workspace/file?path=x.png`)).status).toBe(404);
});

test("tenant self-service WhatsApp routes infer the tenant, return QR and report status", async () => {
  const gateway = createFakeWhatsAppGateway();
  t = await createTestServer({
    whatsapp: gateway,
    env: { WHATSAPP_HOOK_URL: "http://agentes:3000", TALOS_SECRET: "a-test-secret-that-is-long-enough-000" },
  });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);

  expect(await (await owner("/api/whatsapp/status")).json()).toMatchObject({
    tenant_id: orgId,
    status: "DISCONNECTED",
    qr: null,
    account: null,
  });

  const pending = owner("/api/whatsapp/pair");
  for (let i = 0; i < 100 && !gateway.last("connect"); i++) await Bun.sleep(20);
  const token = gateway.last("connect")?.token;
  expect(token).toBeTruthy();
  const qr = await t.app.request("/api/webhooks/whatsapp", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: TEST_WHATSAPP_WEBHOOK_AUTH },
    body: JSON.stringify({
      event: "QRCode",
      data: { qrcode: "data:image/png;base64,AA", code: "2@x" },
      instanceId: "instance-1",
      instanceToken: token,
    }),
  });
  expect(qr.status).toBe(200);
  const paired = await pending;
  expect(paired.status).toBe(200);
  const view = (await paired.json()) as {
    tenant_id: string;
    status: string;
    qr: string | null;
    account: { id: string; agent_id: string | null; agent_on: boolean } | null;
  };
  expect(view).toMatchObject({ tenant_id: orgId, status: "PAIRING", qr: "data:image/png;base64,AA" });
  expect(view.account?.agent_id).toBeTruthy();
  expect(view.account?.agent_on).toBe(true);
  expect(await (await owner("/api/whatsapp/status")).json()).toMatchObject({
    status: "PAIRING",
    qr: "data:image/png;base64,AA",
    account: { id: view.account?.id },
  });

  // Someone with more than one workspace must name the tenant; the named workspace is still the only one visible.
  const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, "owner@example.com"));
  await createOrganization(t.db, user?.id as string, { name: "Other", context: "" });
  const ambiguous = await owner("/api/whatsapp/status");
  expect(ambiguous.status).toBe(400);
  expect(await (await owner(`/api/whatsapp/status?tenant_id=${orgId}`)).json()).toMatchObject({ tenant_id: orgId });
});
