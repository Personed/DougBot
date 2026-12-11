import { afterEach, expect, test } from "bun:test";
import { createBugInvites } from "@talos/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(async () => {
  const current = t;
  t = undefined as unknown as TestServer;
  await current?.close();
});

test("bug reports: no desk, no route", async () => {
  t = await createTestServer();
  const ana = browser(t);
  expect((await ana("/api/app/bug-reports")).status).toBe(401);
  await signUp(ana, "ana@example.com");
  expect((await ana("/api/app/bug-reports")).status).toBe(404);
  expect((await ana("/api/app/bug-reports", { json: {} })).status).toBe(404);
});

test("bug reports: someone from outside comes in through an invitation, then opens one and gets their DM with the agent", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId } = await seedOrg(owner);
  // The operator points the desk at that workspace and its agent (`BUG_REPORTS_ORG_ID`, `BUG_REPORTS_AGENT_ID`).
  Object.assign(t.config, { BUG_REPORTS_ORG_ID: orgId, BUG_REPORTS_AGENT_ID: agentId });

  const zeca = browser(t);
  await signUp(zeca, "zeca@example.com");
  expect(await (await zeca("/api/app/bug-reports")).json()).toEqual({
    agent: { id: agentId, name: "Dev", handle: "dev" },
    workspace: { id: orgId, name: "Acme" },
    member: false,
    channelId: null,
    voice: false,
  });

  const [invite] = await createBugInvites(t.db, { orgId, agentId }, ["Zeca"]);
  const bad = await zeca("/api/app/bug-reports/invites/claim", { json: { token: "not-the-invitation" } });
  expect(bad.status).toBe(404);
  const claimed = await zeca("/api/app/bug-reports/invites/claim", { json: { token: invite?.token } });
  expect(await claimed.json()).toEqual({ outcome: "joined" });
  // The same link opened by someone else: spent.
  const rita = browser(t);
  await signUp(rita, "rita@example.com");
  const spent = await rita("/api/app/bug-reports/invites/claim", { json: { token: invite?.token } });
  expect(spent.status).toBe(409);

  const opened = await zeca("/api/app/bug-reports", { json: {} });
  expect(opened.status).toBe(200);
  const { channelId, ...rest } = (await opened.json()) as { channelId: string; orgId: string; agentId: string };
  expect(rest).toEqual({ orgId, agentId });
  expect(await (await zeca("/api/app/bug-reports")).json()).toMatchObject({ member: true, channelId });
  // For Zeca the workspace is only the page: it isn't among his workspaces; its owner keeps it.
  const orgsOf = async (b: typeof zeca) =>
    ((await (await b("/api/app/me")).json()) as { organizations: { id: string }[] }).organizations.map((o) => o.id);
  expect(await orgsOf(zeca)).not.toContain(orgId);
  expect(await orgsOf(owner)).toContain(orgId);

  // The report goes to that DM, as any message does, and only Zeca and the agent are in it.
  const posted = await zeca(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, {
    json: { body: "The send button does nothing on Safari" },
  });
  expect(posted.status).toBe(201);
  expect((await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages`)).status).toBe(403);

  // Who else is on (addendum "who else is on"): Rita, by her own invitation, sees Zeca and what he works on; asking
  // puts her on his list. Without an invitation, nothing.
  expect((await rita("/api/app/bug-reports/now")).status).toBe(403);
  const [second] = await createBugInvites(t.db, { orgId, agentId }, ["Rita"]);
  await rita("/api/app/bug-reports/invites/claim", { json: { token: second?.token } });
  expect(await (await zeca("/api/app/bug-reports/now")).json()).toMatchObject({ peers: [] });
  expect(await (await rita("/api/app/bug-reports/now")).json()).toMatchObject({
    peers: [{ title: "The send button does nothing on Safari", working: expect.any(Boolean) }],
  });
  expect(((await (await zeca("/api/app/bug-reports/now")).json()) as { peers: unknown[] }).peers).toHaveLength(1);
});

test("bug reports: on a closed server, the invitation itself opens sign-up for whoever brings it", async () => {
  t = await createTestServer();
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId } = await seedOrg(owner);
  Object.assign(t.config, { BUG_REPORTS_ORG_ID: orgId, BUG_REPORTS_AGENT_ID: agentId });
  const [invite] = await createBugInvites(t.db, { orgId, agentId }, ["Zeca"]);
  const token = invite?.token ?? "";

  const zeca = browser(t);
  const options = async (access?: string) =>
    (await (
      await zeca("/api/app/sign-in-options", { json: { email: "zeca@example.com", ...(access ? { access } : {}) } })
    ).json()) as {
      canSignUp: boolean;
    };
  expect((await options()).canSignUp).toBe(false);
  expect((await options(token)).canSignUp).toBe(true);
  const body = { json: { email: "zeca@example.com", password: "correct horse battery", name: "Zeca" } };
  expect((await zeca("/api/auth/sign-up/email", body)).status).toBe(403);
  expect((await zeca("/api/auth/sign-up/email", { ...body, headers: { "x-early-access": token } })).status).toBe(200);
  const claimed = await zeca("/api/app/bug-reports/invites/claim", { json: { token } });
  expect(await claimed.json()).toEqual({ outcome: "joined" });
  // Spent, it opens nothing more.
  const rita = browser(t);
  const again = await rita("/api/auth/sign-up/email", {
    json: { email: "rita@example.com", password: "correct horse battery", name: "Rita" },
    headers: { "x-early-access": token },
  });
  expect(again.status).toBe(403);
});

test("bug reports: open to anyone, a new Google or password account on a closed server comes in without an invitation", async () => {
  t = await createTestServer();
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId } = await seedOrg(owner);
  Object.assign(t.config, { BUG_REPORTS_ORG_ID: orgId, BUG_REPORTS_AGENT_ID: agentId });
  const bia = browser(t);
  const body = { json: { email: "bia@example.com", password: "correct horse battery", name: "Bia" } };
  expect((await bia("/api/auth/sign-up/email", body)).status).toBe(403);
  expect((await bia("/api/auth/sign-up/email", { ...body, headers: { "x-early-access": "reportabug" } })).status).toBe(
    200,
  );
  expect(await (await bia("/api/app/bug-reports/enter", { json: {} })).json()).toEqual({ outcome: "joined" });
  expect(await (await bia("/api/app/bug-reports")).json()).toMatchObject({ member: true });
  expect((await bia("/api/app/bug-reports", { json: {} })).status).toBe(200);
});
