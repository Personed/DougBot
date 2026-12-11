import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  addChannelMember,
  blockPerson,
  ForbiddenError,
  listBlocked,
  listNotifications,
  NotFoundError,
  notify,
  openDm,
  postPersonMessage,
  reportMessage,
  unblockPerson,
  ValidationError,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const deps = () => ({ db: f.db, pubsub: f.pubsub });

async function twoMembers() {
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  const caio = await addMember(f.db, f.org.id, "member", "caio");
  for (const u of [bia, caio]) await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: u.id });
  return { bia, caio };
}

const SUPPORT = { to: "ops@example.com", publicUrl: "https://example.com", clientCode: null, version: "1.0.0" };

test("a report is kept once per person and message, audited, and mailed to whoever runs the server", async () => {
  f = await setup();
  const { bia, caio } = await twoMembers();
  const m = await postPersonMessage(deps(), caio.id, f.org.id, f.general.id, { body: "buy my pills" });
  const first = await reportMessage({ db: f.db, support: SUPPORT }, bia.id, f.org.id, f.general.id, m.id, {
    reason: "spam",
    note: "  ads  ",
  });
  const again = await reportMessage({ db: f.db, support: SUPPORT }, bia.id, f.org.id, f.general.id, m.id, {
    reason: "harassment",
  });
  expect(first).toEqual({ reported: true });
  expect(again).toEqual({ reported: false });
  const rows = await f.db.select().from(schema.contentReports);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ reason: "spam", note: "ads", authorType: "person", authorId: caio.id });
  const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "message.reported"));
  expect(audit).toHaveLength(1);
  const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "email.send"));
  expect(jobs.filter((j) => JSON.stringify(j.payload).includes("report:"))).toHaveLength(1);
  // Another person's report of the same message is theirs.
  await reportMessage({ db: f.db }, f.owner.id, f.org.id, f.general.id, m.id, { reason: "other" });
  expect(await f.db.select().from(schema.contentReports)).toHaveLength(2);
});

test("a report refuses your own message, an unknown reason and a conversation you can't read", async () => {
  f = await setup();
  const { bia, caio } = await twoMembers();
  const m = await postPersonMessage(deps(), caio.id, f.org.id, f.general.id, { body: "hi" });
  await expect(
    reportMessage({ db: f.db }, caio.id, f.org.id, f.general.id, m.id, { reason: "spam" }),
  ).rejects.toBeInstanceOf(ValidationError);
  await expect(
    reportMessage({ db: f.db }, bia.id, f.org.id, f.general.id, m.id, { reason: "nope" as never }),
  ).rejects.toBeInstanceOf(ValidationError);
  const dm = await openDm(f.db, f.owner.id, f.org.id, { userId: caio.id });
  const secret = await postPersonMessage(deps(), f.owner.id, f.org.id, dm.id, { body: "private" });
  await expect(
    reportMessage({ db: f.db }, bia.id, f.org.id, dm.id, secret.id, { reason: "spam" }),
  ).rejects.toBeInstanceOf(ForbiddenError);
  await expect(
    reportMessage({ db: f.db }, bia.id, f.org.id, f.general.id, secret.id, { reason: "spam" }),
  ).rejects.toBeInstanceOf(NotFoundError);
});

test("a block closes the DM both ways, and the blocker hears nothing from the blocked", async () => {
  f = await setup();
  const { bia, caio } = await twoMembers();
  const dm = await openDm(f.db, bia.id, f.org.id, { userId: caio.id });
  await postPersonMessage(deps(), caio.id, f.org.id, dm.id, { body: "hello" });
  await blockPerson(f.db, bia.id, f.org.id, caio.id);
  await blockPerson(f.db, bia.id, f.org.id, caio.id); // idempotent
  expect((await listBlocked(f.db, bia.id, f.org.id)).map((b) => b.userId)).toEqual([caio.id]);
  // Continuing: refused for the blocked and for the blocker.
  await expect(postPersonMessage(deps(), caio.id, f.org.id, dm.id, { body: "please" })).rejects.toMatchObject({
    code: "block.dm",
  });
  await expect(postPersonMessage(deps(), bia.id, f.org.id, dm.id, { body: "no" })).rejects.toMatchObject({
    code: "block.dm",
  });
  // Starting one with someone who has none yet.
  await expect(openDm(f.db, caio.id, f.org.id, { userId: bia.id })).resolves.toBeDefined();
  const other = await addMember(f.db, f.org.id, "member", "dani");
  await blockPerson(f.db, other.id, f.org.id, caio.id);
  await expect(openDm(f.db, caio.id, f.org.id, { userId: other.id })).rejects.toMatchObject({ code: "block.dm" });
  // Notifications: what caio does reaches the others, not bia.
  await notify(deps(), {
    orgId: f.org.id,
    userIds: [bia.id, other.id, f.owner.id],
    kind: "mention",
    groupKey: "block-test",
    actor: { type: "user", id: caio.id },
    source: { channelId: f.general.id },
  });
  const heard = async (id: string) => (await listNotifications(deps(), id, f.org.id, {})).items.length;
  expect([await heard(bia.id), await heard(other.id), await heard(f.owner.id)]).toEqual([0, 0, 1]);
  // Unblocking opens everything again.
  await unblockPerson(f.db, bia.id, f.org.id, caio.id);
  expect(await listBlocked(f.db, bia.id, f.org.id)).toEqual([]);
  await expect(postPersonMessage(deps(), caio.id, f.org.id, dm.id, { body: "back" })).resolves.toBeDefined();
});

test("you can't block yourself or someone outside the workspace", async () => {
  f = await setup();
  const { bia } = await twoMembers();
  await expect(blockPerson(f.db, bia.id, f.org.id, bia.id)).rejects.toBeInstanceOf(ValidationError);
  await expect(blockPerson(f.db, bia.id, f.org.id, "nobody")).rejects.toBeInstanceOf(NotFoundError);
});
