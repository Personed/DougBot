import { afterEach, beforeEach, expect, test } from "bun:test";
import { userTopic } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import { callTab, TabLinkError, tabLinkOf } from "@talos/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

/**
 * The person's own browser for their agents (docs/adr/doug-0079-person-browser.md): the panel's link, kept by the app
 * in it, and a call that goes to the person as a user event and comes back with the panel's answer.
 */

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
});
afterEach(async () => {
  await t.close();
});

const userIdOf = async (email: string) =>
  (await t.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email)))[0]?.id as string;

test("a call reaches the person's panel and comes back with its answer, only from that person", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId } = await seedOrg(owner);
  const userId = await userIdOf("owner@example.com");
  const stranger = browser(t);
  await signUp(stranger, "zed@example.com");

  expect(await tabLinkOf(t.db, orgId, userId)).toBeNull();
  const linkId = "panel-123456";
  expect(
    (
      await owner(`/api/app/organizations/${orgId}/tab-link`, {
        method: "PUT",
        json: { linkId, allowed: true, mode: "auto" },
      })
    ).status,
  ).toBe(204);
  expect(
    (await stranger(`/api/app/organizations/${orgId}/tab-link`, { method: "PUT", json: { linkId, allowed: true } }))
      .status,
  ).toBe(403);
  const link = await tabLinkOf(t.db, orgId, userId);
  expect(link).toEqual({ linkId, allowed: true, mode: "auto" });
  // A model picked in the panel drives with its own steps; "Doug Automático" is the default.
  expect(
    (
      await owner(`/api/app/organizations/${orgId}/tab-link`, {
        method: "PUT",
        json: { linkId, allowed: true, mode: "auto", driver: "agent" },
      })
    ).status,
  ).toBe(204);
  expect(await tabLinkOf(t.db, orgId, userId)).toEqual({ linkId, allowed: true, mode: "auto", driver: "agent" });
  await owner(`/api/app/organizations/${orgId}/tab-link`, {
    method: "PUT",
    json: { linkId, allowed: true, mode: "auto", driver: "doug" },
  });
  expect(await tabLinkOf(t.db, orgId, userId)).toEqual({ linkId, allowed: true, mode: "auto" });

  const pubsub = t.adapters.pubsub;
  // The app in the panel: hears the call, a stranger's answer is refused, the person's is taken.
  const off = pubsub.subscribe(userTopic(orgId, userId), (event) => {
    if (event.type !== "tab.call") return;
    expect(event.linkId).toBe(linkId);
    expect((event.call as { op: string }).op).toBe("look");
    const id = event.id as string;
    void (async () => {
      const reply = {
        ok: true,
        look: { snapshot: '- button "Save" [ref=e1]', url: "https://shop.example/cart", title: "Cart" },
      };
      expect((await stranger(`/api/app/organizations/${orgId}/tab-calls/${id}`, { json: { reply } })).status).toBe(404);
      expect((await owner(`/api/app/organizations/${orgId}/tab-calls/${id}`)).status).toBe(200);
      expect((await owner(`/api/app/organizations/${orgId}/tab-calls/${id}`, { json: { reply } })).status).toBe(204);
      // Answered once.
      expect((await owner(`/api/app/organizations/${orgId}/tab-calls/${id}`, { json: { reply } })).status).toBe(404);
    })();
  });
  const out = await callTab(
    { db: t.db, pubsub },
    {
      orgId,
      userId,
      link: link as NonNullable<typeof link>,
      call: { agent: { id: agentId, name: "Dev" }, op: "look" },
      timeoutMs: 5000,
    },
  );
  off();
  expect(out.look?.url).toBe("https://shop.example/cart");
  expect(out.look?.snapshot).toContain('button "Save"');

  // Parar in the panel: the call says so in the agent's words.
  const off2 = pubsub.subscribe(userTopic(orgId, userId), (event) => {
    if (event.type !== "tab.call") return;
    void owner(`/api/app/organizations/${orgId}/tab-calls/${event.id as string}`, {
      json: { reply: { ok: false, error: "stopped", code: "stopped" } },
    });
  });
  const stopped = await callTab(
    { db: t.db, pubsub },
    {
      orgId,
      userId,
      link: link as NonNullable<typeof link>,
      call: { agent: { id: agentId, name: "Dev" }, op: "look" },
      timeoutMs: 5000,
    },
  ).catch((e: unknown) => e);
  off2();
  expect(stopped).toBeInstanceOf(TabLinkError);
  expect((stopped as TabLinkError).code).toBe("stopped");

  // "Aprovar envios": the person's no comes back in the panel's words, the step not done.
  const off3 = pubsub.subscribe(userTopic(orgId, userId), (event) => {
    if (event.type !== "tab.call") return;
    void owner(`/api/app/organizations/${orgId}/tab-calls/${event.id as string}`, {
      json: { reply: { ok: false, code: "declined", error: 'The person said no to "Enviar mensagem"' } },
    });
  });
  const declined = await callTab(
    { db: t.db, pubsub },
    {
      orgId,
      userId,
      link: link as NonNullable<typeof link>,
      call: { agent: { id: agentId, name: "Dev" }, op: "look" },
      timeoutMs: 5000,
    },
  ).catch((e: unknown) => e);
  off3();
  expect(String((declined as Error).message)).toContain("said no");

  // A panel that says no mode is in "Aprovar envios".
  await owner(`/api/app/organizations/${orgId}/tab-link`, { method: "PUT", json: { linkId, allowed: false } });
  expect((await tabLinkOf(t.db, orgId, userId))?.mode).toBe("approve");
  await owner(`/api/app/organizations/${orgId}/tab-link`, {
    method: "PUT",
    json: { linkId, allowed: true, mode: "auto" },
  });

  // Nobody answers: a timeout the agent reads.
  const late = await callTab(
    { db: t.db, pubsub },
    {
      orgId,
      userId,
      link: link as NonNullable<typeof link>,
      call: { agent: { id: agentId, name: "Dev" }, op: "look" },
      timeoutMs: 200,
    },
  ).catch((e: unknown) => e);
  expect((late as TabLinkError).code).toBe("timeout");

  // The panel closed: no link.
  expect((await owner(`/api/app/organizations/${orgId}/tab-link`, { method: "DELETE", json: { linkId } })).status).toBe(
    204,
  );
  expect(await tabLinkOf(t.db, orgId, userId)).toBeNull();
});

test("the panel's sessions: a message from a panel starts one, its replies stay in it, only its person lists them", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId } = await seedOrg(owner);
  const stranger = browser(t);
  await signUp(stranger, "zed@example.com");
  const dm = await owner(`/api/app/organizations/${orgId}/dms`, { method: "POST", json: { agentId } });
  const { channelId } = (await dm.json()) as { channelId: string };
  const linkId = crypto.randomUUID();
  const first = await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, {
    method: "POST",
    json: {
      body: "Teste o checkout",
      clientId: crypto.randomUUID(),
      fromBrowser: true,
      tabLink: linkId,
      panelSession: true,
    },
  });
  expect(first.status).toBe(201);
  const root = (await first.json()) as { id: string; threadId: string | null; meta: Record<string, unknown> };
  expect(root.threadId).toBeNull();
  expect(root.meta).toMatchObject({ fromBrowser: true, tabLink: linkId, panelSession: true });
  const next = await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, {
    method: "POST",
    json: {
      body: "E o carrinho",
      clientId: crypto.randomUUID(),
      fromBrowser: true,
      tabLink: linkId,
      threadId: root.id,
    },
  });
  expect(next.status).toBe(201);
  expect(((await next.json()) as { threadId: string }).threadId).toBe(root.id);

  const listed = await owner(`/api/app/organizations/${orgId}/panel-sessions`);
  expect(listed.status).toBe(200);
  const { sessions } = (await listed.json()) as { sessions: { id: string; agentId: string; tabLink: string }[] };
  expect(sessions.map((s) => s.id)).toEqual([root.id]);
  expect(sessions[0]).toMatchObject({ agentId, tabLink: linkId });
  expect((await stranger(`/api/app/organizations/${orgId}/panel-sessions`)).status).toBe(403);
});
