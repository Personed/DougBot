import { afterEach, expect, test } from "bun:test";
import { createFakeWhatsAppGateway } from "@dougbot/adapters";
import {
  createWhatsAppAccount,
  handleWhatsAppEvent,
  listWhatsAppAccounts,
  reconnectWhatsAppAccount,
  type WhatsAppDeps,
} from "../src";
import { type Fixture, setup } from "./fixtures";

// A QR code nobody reads in time leaves the number "disconnected", so a new code can be asked.

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const event = (name: string, data: unknown) => ({ event: name, data, instanceId: "instance-1" });

test("a code nobody read in time: disconnected, no code, and reconnecting asks the gateway again", async () => {
  f = await setup();
  const gateway = createFakeWhatsAppGateway();
  const deps: WhatsAppDeps = {
    db: f.db,
    gateway,
    keyWrappers: [f.keyWrapper],
    pubsub: f.pubsub,
    hookBase: "http://agentes:3000",
  };
  const account = await createWhatsAppAccount(deps, f.owner.id, f.org.id, { label: "Comercial" });
  const secret = () => (gateway.last("connect")?.token ?? "") as string;
  await handleWhatsAppEvent(deps, secret(), event("QRCode", { qrcode: "data:image/png;base64,AA", code: "2@x" }));
  await handleWhatsAppEvent(deps, secret(), event("QRTimeout", {}));
  let { accounts } = await listWhatsAppAccounts(deps, f.owner.id, f.org.id);
  expect([accounts[0]?.status, accounts[0]?.qr]).toEqual(["disconnected", null]);
  const before = gateway.calls.filter((c) => c.op === "connect").length;
  await reconnectWhatsAppAccount(deps, f.owner.id, f.org.id, account.id);
  expect(gateway.calls.filter((c) => c.op === "connect").length).toBe(before + 1);
  ({ accounts } = await listWhatsAppAccounts(deps, f.owner.id, f.org.id));
  expect(accounts[0]?.status).toBe("pending");
});
