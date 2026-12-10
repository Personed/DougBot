import { afterEach, describe, expect, test } from "bun:test";
import { createFakeWhatsAppGateway } from "@dougbot/adapters";
import {
  browser,
  createTestServer,
  joinByInvitation,
  seedOrg,
  signUp,
  TEST_WHATSAPP_GATEWAY_KEY,
  type TestServer,
} from "./harness";

/** A WhatsApp group's autopilot over HTTP (docs/adr/doug-0161-whatsapp-group-autopilot.md). */

let t: TestServer | undefined;
afterEach(async () => {
  const current = t;
  t = undefined;
  await current?.close();
});

const GROUP = "120363041234567890@g.us";
const ANA = "5511999990000@s.whatsapp.net";

async function start() {
  const gateway = createFakeWhatsAppGateway();
  const server = await createTestServer({
    whatsapp: gateway,
    env: { WHATSAPP_HOOK_URL: "http://dougbot:3000", DOUGBOT_SECRET: "a-test-secret-that-is-long-enough-000" },
  });
  t = server;
  const owner = browser(server);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId } = await seedOrg(owner);
  const base = `/api/app/organizations/${orgId}/whatsapp`;
  const account = (await (await owner(`${base}/accounts`, { json: { label: "Comercial" } })).json()) as { id: string };
  const token = gateway.last("connect")?.token;
  const post = async (event: string, data: unknown) => {
    const res = await server.app.request(`/api/webhooks/whatsapp`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${TEST_WHATSAPP_GATEWAY_KEY}` },
      body: JSON.stringify({ event, data, instanceId: "instance-1", instanceToken: token }),
    });
    expect(res.status).toBe(200);
  };
  await post("Connected", { status: "open", jid: "5511911112222@s.whatsapp.net", pushName: "Loja" });
  let n = 0;
  const hears = (chat: string, text: string) =>
    post("Message", {
      Info: {
        Chat: chat,
        Sender: ANA,
        ID: `IN${++n}`,
        PushName: "Ana",
        IsGroup: chat.endsWith("@g.us"),
        Timestamp: new Date(Date.now() + n).toISOString(),
      },
      Message: { conversation: text },
    });
  await hears(GROUP, "bom dia");
  await hears(ANA, "oi");
  const { chats } = (await (await owner(`${base}/accounts/${account.id}/chats`)).json()) as {
    chats: { id: string; group: boolean }[];
  };
  const groupId = chats.find((c) => c.group)?.id as string;
  const dmId = chats.find((c) => !c.group)?.id as string;
  return { server, gateway, owner, orgId, agentId, base, account, groupId, dmId };
}

describe("a group's autopilot settings", () => {
  test("read by the number's people, changed only by who manages connectors, audited", async () => {
    const f = await start();
    const config = `${f.base}/chats/${f.groupId}/group-config`;
    const first = (await (await f.owner(config)).json()) as { configured: boolean; autopilotMode: string };
    expect([first.configured, first.autopilotMode]).toEqual([false, "off"]);

    const clara = await joinByInvitation(f.server, f.owner, f.orgId, "clara@example.com");
    // Not on the number: the group doesn't exist for her.
    expect((await clara(config)).status).toBe(404);
    const idOf = async (b: typeof clara) =>
      ((await (await b("/api/app/me")).json()) as { user: { id: string } }).user.id;
    const people = [await idOf(f.owner), await idOf(clara)];
    expect((await f.owner(`${f.base}/accounts/${f.account.id}`, { method: "PATCH", json: { people } })).status).toBe(
      200,
    );
    const hers = (await (await clara(config)).json()) as { canEdit: boolean };
    expect(hers.canEdit).toBe(false);
    expect((await clara(config, { method: "PUT", json: { autopilotMode: "autopilot" } })).status).toBe(403);

    const res = await f.owner(config, {
      method: "PUT",
      json: { autopilotMode: "autopilot", triggerMode: "session", agentId: f.agentId, instructions: "Só pedidos." },
    });
    expect(res.status).toBe(200);
    const set = (await res.json()) as { autopilotMode: string; linkedChannelId: string | null; instructions: string };
    expect(set.autopilotMode).toBe("autopilot");
    expect(set.linkedChannelId).not.toBeNull();
    expect(set.instructions).toBe("Só pedidos.");
    expect((await f.owner(config, { method: "PUT", json: { autopilotMode: "chaos" } })).status).toBe(400);
    expect((await f.owner(config, { method: "PUT", json: { allowedSenderJids: ["not a number"] } })).status).toBe(400);
    // A one-to-one conversation has no group settings.
    expect((await f.owner(`${f.base}/chats/${f.dmId}/group-config`)).status).toBe(400);
  }, 30_000);

  test("the group's members, each with the workspace person it is linked to", async () => {
    const f = await start();
    f.gateway.groups.set(GROUP, {
      jid: GROUP,
      subject: "Clientes VIP",
      description: "Pedidos",
      participants: [{ jid: ANA, lid: null, isAdmin: true, isSuperAdmin: false }],
    });
    const res = await f.owner(`${f.base}/chats/${f.groupId}/group-info`);
    expect(res.status).toBe(200);
    const info = (await res.json()) as {
      supported: boolean;
      subject: string;
      participants: { phone: string; isAdmin: boolean; member: unknown }[];
      config: { configured: boolean };
    };
    expect(info.supported).toBe(true);
    expect(info.subject).toBe("Clientes VIP");
    expect(info.participants).toEqual([
      { jid: ANA, lid: null, phone: "5511999990000", isAdmin: true, isSuperAdmin: false, member: null },
    ] as never);
    expect(info.config.configured).toBe(false);
  }, 30_000);
});
