import { afterEach, expect, test } from "bun:test";
import { EmailError } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(() => t.close());

async function owner(options: Parameters<typeof createTestServer>[0]) {
  t = await createTestServer(options);
  const ana = browser(t);
  await signUp(ana, "owner@example.com");
  const { orgId } = await seedOrg(ana);
  return (path: string, init?: Parameters<typeof ana>[1]) => ana(`/api/app/organizations/${orgId}${path}`, init);
}

type Batch = { results: { email: string; invitationId: string; url: string; delivery?: string }[] };

test("an invitation whose email the mail server refuses says so, when it is sent, sent again and listed", async () => {
  const api = await owner({ workers: true });
  const send = t.email.send;
  t.email.send = async () => {
    throw new EmailError("SMTP send failed: 535 Authentication failed", false, 535);
  };
  const batch = (await (await api("/invitations/batch", { json: { emails: ["bia@example.com"] } })).json()) as Batch;
  const [out] = batch.results;
  expect(out?.delivery).toBe("failed");
  // The link is there to hand over instead.
  expect(out?.url).toContain("/invite/");
  const resent = await api(`/invitations/${out?.invitationId}/resend`, { json: {} });
  expect(await resent.json()).toMatchObject({ delivery: "failed" });
  const listed = async () =>
    ((await (await api("/invitations/all")).json()) as { invitations: { delivery?: string }[] }).invitations[0];
  expect((await listed())?.delivery).toBe("failed");
  const pending = (await (await api("/invitations")).json()) as { invitations: { delivery?: string }[] };
  expect(pending.invitations[0]?.delivery).toBe("failed");

  // Once the server takes it, it reads as sent.
  t.email.send = send;
  const again = await api(`/invitations/${out?.invitationId}/resend`, { json: {} });
  expect(await again.json()).toMatchObject({ delivery: "sent" });
  expect((await listed())?.delivery).toBe("sent");
});

test("an email still being tried reads as not out, and one with no answer yet as on its way", async () => {
  const api = await owner({});
  t.email.send = async () => {
    throw new EmailError("SMTP send failed: connect ECONNREFUSED", true);
  };
  const batch = (await (await api("/invitations/batch", { json: { emails: ["bia@example.com"] } })).json()) as Batch;
  expect(batch.results[0]?.delivery).toBe("sending");
  await t.drain();
  const all = (await (await api("/invitations/all")).json()) as { invitations: { delivery?: string }[] };
  expect(all.invitations[0]?.delivery).toBe("retrying");
});

test("sent again while the first is still being tried, one email arrives when the mail server is back, not two", async () => {
  const api = await owner({});
  const send = t.email.send;
  t.email.send = async () => {
    throw new EmailError("SMTP send failed: connect ECONNREFUSED", true);
  };
  const batch = (await (await api("/invitations/batch", { json: { emails: ["bia@example.com"] } })).json()) as Batch;
  await t.drain();
  const sent: string[][] = [];
  t.email.send = async (message) => {
    sent.push([message.to].flat());
    return send.call(t.email, message);
  };
  await api(`/invitations/${batch.results[0]?.invitationId}/resend`, { json: {} });
  // Every retry falls due, the first sending's included.
  await t.db
    .update(schema.outbox)
    .set({ nextAttemptAt: new Date(0) })
    .where(eq(schema.outbox.status, "pending"));
  await t.drain();
  expect(sent.filter((to) => to.includes("bia@example.com"))).toHaveLength(1);
});

test("a server that sends no email says nothing about delivery", async () => {
  const api = await owner({ emailDelivers: false, workers: true });
  const batch = (await (await api("/invitations/batch", { json: { emails: ["bia@example.com"] } })).json()) as Batch;
  expect(batch.results[0]).not.toHaveProperty("delivery");
  const all = (await (await api("/invitations/all")).json()) as { invitations: object[] };
  expect(all.invitations[0]).not.toHaveProperty("delivery");
});

type Approval = { outcome: string; url?: string; emailed?: boolean; delivery?: string };

const refuse = () => {
  t.email.send = async () => {
    throw new EmailError("SMTP send failed: 535 Authentication failed", false, 535);
  };
};

/** A member suggests an address; the owner lets it in, which emails it an invitation (ADR 0090). */
async function approveSuggestion(options: Parameters<typeof createTestServer>[0], refused: boolean) {
  t = await createTestServer(options);
  const ana = browser(t);
  await signUp(ana, "owner@example.com");
  const { orgId } = await seedOrg(ana);
  const bia = await joinByInvitation(t, ana, orgId, "bia@example.com");
  await t.drain();
  if (refused) refuse();
  const org = `/api/app/organizations/${orgId}`;
  const suggested = await bia(`${org}/join-requests/suggest`, { json: { email: "nova@example.com" } });
  const { id } = (await suggested.json()) as { id: string };
  return (await (await ana(`${org}/join-requests/${id}/approve`, { json: {} })).json()) as Approval;
}

/** A confirmed account asks through the workspace's link; the owner lets it join, which emails it the news. */
async function approveAccount(options: Parameters<typeof createTestServer>[0], refused: boolean) {
  t = await createTestServer({ ...options, env: { ALLOW_SIGNUP: "true" } });
  const ana = browser(t);
  await signUp(ana, "owner@example.com");
  const { orgId } = await seedOrg(ana);
  const org = `/api/app/organizations/${orgId}`;
  const { url } = (await (await ana(`${org}/invite-links`, { json: {} })).json()) as { url: string };
  const bia = browser(t);
  await signUp(bia, "bia@example.com");
  await t.db.update(schema.users).set({ emailVerified: true }).where(eq(schema.users.email, "bia@example.com"));
  await bia(`/api/app/invitations/${url.split("/invite/")[1]}/requests`, { json: {} });
  const { requests } = (await (await ana(`${org}/join-requests`)).json()) as { requests: { id: string }[] };
  await t.drain();
  if (refused) refuse();
  const res = await ana(`${org}/join-requests/${requests[0]?.id}/approve`, { json: {} });
  return { orgId, body: (await res.json()) as Approval };
}

test("approving a suggestion whose invitation the mail server refuses says so, with the link", async () => {
  const body = await approveSuggestion({ workers: true }, true);
  expect(body).toMatchObject({ outcome: "invited", emailed: true, delivery: "failed" });
  expect(body.url).toContain("/invite/");
});

test("approving a suggestion whose invitation goes says nothing more", async () => {
  const body = await approveSuggestion({ workers: true }, false);
  expect(body).toMatchObject({ outcome: "invited", emailed: true });
  expect(body).not.toHaveProperty("delivery");
});

test("letting someone join says when the email telling them didn't go, with the workspace's address", async () => {
  const { orgId, body } = await approveAccount({ workers: true }, true);
  expect(body).toMatchObject({ outcome: "joined", delivery: "failed" });
  expect(body.url).toEndWith(`/org/${orgId}`);
  expect(body).not.toHaveProperty("emailed");
});

test("letting someone join on a server that sends no email gives the address to tell them by hand", async () => {
  const { orgId, body } = await approveAccount({ workers: true, emailDelivers: false }, false);
  expect(body).toMatchObject({ outcome: "joined", emailed: false });
  expect(body.url).toEndWith(`/org/${orgId}`);
  expect(body).not.toHaveProperty("delivery");
});

test("letting someone join, with the email gone, answers only that", async () => {
  const { body } = await approveAccount({ workers: true }, false);
  expect(body).toEqual({ outcome: "joined" });
});
