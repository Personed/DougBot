import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(() => t.close());

test("channel-lead settings and PATCH channel policies: permissions, validation, backwards-compat, OpenAPI", async () => {
  t = await createTestServer();
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId, agentId } = await seedOrg(owner);
  const member = await joinByInvitation(t, owner, orgId, "bia@example.com");
  const org = `/api/app/organizations/${orgId}`;

  // 1. GET/PUT /channel-lead defaults to off; plain member gets 403; owner can switch and audit is recorded.
  expect((await member(`${org}/channel-lead`)).status).toBe(403);
  expect((await member(`${org}/channel-lead`, { method: "PUT", json: { mode: "explicit" } })).status).toBe(403);

  const init = await owner(`${org}/channel-lead`);
  expect(init.status).toBe(200);
  expect(await init.json()).toEqual({ mode: "off", canEdit: true });

  expect((await owner(`${org}/channel-lead`, { method: "PUT", json: { mode: "bogus" } })).status).toBe(400);

  const turnedOn = await owner(`${org}/channel-lead`, { method: "PUT", json: { mode: "doug_default" } });
  expect(turnedOn.status).toBe(200);
  expect(await turnedOn.json()).toEqual({ mode: "doug_default", canEdit: true });

  // 2. Create a second agent NOT in #general to test member-only validation.
  const otherRes = await owner(`${org}/agents`, {
    json: { name: "Outsider", handle: "outsider", role: "External", instructions: "Helps outside." },
  });
  expect(otherRes.status).toBe(201);
  const { id: outsiderId } = (await otherRes.json()) as { id: string };

  // Non-member cannot be explicit lead or channel browser agent.
  expect(
    (
      await owner(`${org}/channels/${channelId}`, {
        method: "PATCH",
        json: { leadMode: "agent", leadAgentId: outsiderId },
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await owner(`${org}/channels/${channelId}`, {
        method: "PATCH",
        json: { browserMode: "agent", browserAgentId: outsiderId },
      })
    ).status,
  ).toBe(400);

  // Member agent succeeds for both leadMode='agent' and browserMode='agent', plus isolated=true.
  const updated = await owner(`${org}/channels/${channelId}`, {
    method: "PATCH",
    json: {
      leadMode: "agent",
      leadAgentId: agentId,
      isolated: true,
      browserMode: "agent",
      browserAgentId: agentId,
    },
  });
  expect(updated.status).toBe(200);
  expect(await updated.json()).toMatchObject({
    id: channelId,
    leadMode: "agent",
    leadAgentId: agentId,
    isolated: true,
    browserMode: "agent",
    browserAgentId: agentId,
  });

  // 3. Backwards-compatible PATCH omitting policy fields keeps every policy unchanged!
  const topicOnly = await owner(`${org}/channels/${channelId}`, {
    method: "PATCH",
    json: { topic: "Daily standup" },
  });
  expect(topicOnly.status).toBe(200);
  expect(await topicOnly.json()).toMatchObject({
    topic: "Daily standup",
    leadMode: "agent",
    leadAgentId: agentId,
    isolated: true,
    browserMode: "agent",
    browserAgentId: agentId,
  });

  // 4. GET /channels exposes all new fields cleanly.
  const listed = (await (await owner(`${org}/channels`)).json()) as {
    channels: {
      id: string;
      leadMode?: string;
      leadAgentId?: string | null;
      isolated?: boolean;
      browserMode?: string;
      browserAgentId?: string | null;
    }[];
  };
  expect(listed.channels.find((c) => c.id === channelId)).toMatchObject({
    leadMode: "agent",
    leadAgentId: agentId,
    isolated: true,
    browserMode: "agent",
    browserAgentId: agentId,
  });

  // 5. Switching modes away from 'agent' clears agent IDs cleanly.
  const cleared = await owner(`${org}/channels/${channelId}`, {
    method: "PATCH",
    json: { leadMode: "none", browserMode: "none" },
  });
  expect(cleared.status).toBe(200);
  expect(await cleared.json()).toMatchObject({
    leadMode: "none",
    leadAgentId: null,
    browserMode: "none",
    browserAgentId: null,
  });

  // Audit log recorded both org mode change and channel policy updates.
  const audits = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.orgId, orgId));
  expect(audits.some((a) => a.action === "organization.channel_lead_mode_changed")).toBe(true);
  expect(audits.some((a) => a.action === "channel.policies_updated")).toBe(true);

  // OpenAPI exposes /app/organizations/{orgId}/channel-lead.
  const doc = (await (await t.app.request("/api/openapi.json")).json()) as {
    paths: Record<string, Record<string, unknown>>;
  };
  expect(Object.keys(doc.paths["/app/organizations/{orgId}/channel-lead"] ?? {}).sort()).toEqual(["get", "put"]);
});
