import { afterEach, expect, test } from "bun:test";
import { createFakeWhatsAppGateway } from "@talos/adapters";
import {
  createOrganization,
  createWhatsAppAccount,
  getTenantWhatsAppStatus,
  handleWhatsAppEvent,
  pairTenantWhatsApp,
  reconnectWhatsAppAccount,
  type WhatsAppDeps,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const deps = (gateway = createFakeWhatsAppGateway()): WhatsAppDeps => ({
  db: f.db,
  gateway,
  keyWrappers: [f.keyWrapper],
  pubsub: f.pubsub,
  hookBase: "http://agentes:3000",
});
const event = (name: string, data: unknown) => ({ event: name, data, instanceId: "instance-1" });

test("tenant pairing creates one isolated whatsmeow session, binds the main agent and exposes QR/status states", async () => {
  f = await setup({ rightHand: true });
  const gateway = createFakeWhatsAppGateway();
  const d = deps(gateway);

  const first = await pairTenantWhatsApp(d, f.owner.id, f.org.id, { waitForQrMs: 0 });
  expect(first).toMatchObject({ tenantId: f.org.id, status: "PAIRING", qr: null });
  expect(first.account?.agentId).toBeTruthy();
  expect(first.account?.agentOn).toBe(true);
  expect(gateway.calls.filter((call) => call.op === "connect")).toHaveLength(1);

  // Pairing again while it is pending resumes the same tenant session instead of making another gateway instance.
  const again = await pairTenantWhatsApp(d, f.owner.id, f.org.id, { waitForQrMs: 0 });
  expect(again.account?.id).toBe(first.account?.id);
  expect(gateway.calls.filter((call) => call.op === "create")).toHaveLength(1);
  expect(gateway.calls.filter((call) => call.op === "connect")).toHaveLength(1);

  const token = gateway.last("connect")?.token as string;
  await handleWhatsAppEvent(d, token, event("QRCode", { qrcode: "data:image/png;base64,AA", code: "2@x" }));
  const pairing = await getTenantWhatsAppStatus(d, f.owner.id, f.org.id);
  expect(pairing).toMatchObject({ status: "PAIRING", qr: "data:image/png;base64,AA" });

  await handleWhatsAppEvent(d, token, event("Connected", { status: "open", jid: "5511911112222@s.whatsapp.net" }));
  const connected = await getTenantWhatsAppStatus(d, f.owner.id, f.org.id);
  expect(connected).toMatchObject({ status: "CONNECTED", qr: null, account: { phone: "5511911112222" } });
});

test("two tenants hold simultaneous sessions and QR events never cross organizations", async () => {
  f = await setup({ rightHand: true });
  const gateway = createFakeWhatsAppGateway();
  const d = deps(gateway);
  const { organization: other } = await createOrganization(f.db, f.owner.id, {
    name: "Beta",
    context: "Beta tenant.",
  });

  const first = await pairTenantWhatsApp(d, f.owner.id, f.org.id, { waitForQrMs: 0 });
  const second = await pairTenantWhatsApp(d, f.owner.id, other.id, { waitForQrMs: 0 });
  expect(second.tenantId).toBe(other.id);
  expect(second.account?.id).not.toBe(first.account?.id);
  const creates = gateway.calls.filter((call) => call.op === "create");
  expect(creates).toHaveLength(2);
  expect(new Set(creates.map((call) => call.token)).size).toBe(2);

  const [connectA, connectB] = gateway.calls.filter((call) => call.op === "connect");
  await handleWhatsAppEvent(d, connectA?.token as string, {
    event: "QRCode",
    data: { qrcode: "data:image/png;base64,AA", code: "2@a" },
    instanceId: "instance-1",
  });
  await handleWhatsAppEvent(d, connectB?.token as string, {
    event: "QRCode",
    data: { qrcode: "data:image/png;base64,BB", code: "2@b" },
    instanceId: "instance-2",
  });
  expect((await getTenantWhatsAppStatus(d, f.owner.id, f.org.id)).qr).toBe("data:image/png;base64,AA");
  expect((await getTenantWhatsAppStatus(d, f.owner.id, other.id)).qr).toBe("data:image/png;base64,BB");
});

test("a disconnected tenant session reconnects instead of replacing the account or its agent", async () => {
  f = await setup();
  const gateway = createFakeWhatsAppGateway();
  const d = deps(gateway);
  const account = await createWhatsAppAccount(d, f.owner.id, f.org.id, { label: "Comercial" });
  const token = gateway.last("connect")?.token as string;
  await handleWhatsAppEvent(d, token, event("QRCode", { qrcode: "data:image/png;base64,AA", code: "2@x" }));
  await handleWhatsAppEvent(d, token, event("QRTimeout", {}));
  const before = gateway.calls.filter((call) => call.op === "connect").length;
  const view = await pairTenantWhatsApp(d, f.owner.id, f.org.id, { waitForQrMs: 0 });
  expect(view).toMatchObject({ status: "PAIRING", account: { id: account.id } });
  expect(gateway.calls.filter((call) => call.op === "connect")).toHaveLength(before + 1);
  expect(gateway.calls.filter((call) => call.op === "create")).toHaveLength(1);

  await reconnectWhatsAppAccount(d, f.owner.id, f.org.id, account.id);
  expect(gateway.calls.filter((call) => call.op === "create")).toHaveLength(1);
});
