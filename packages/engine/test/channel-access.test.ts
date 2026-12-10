import { afterEach, describe, expect, test } from "bun:test";
import { and, countQueries, type Database, eq, rowsOf, schema, sql } from "@dougbot/db";
import {
  createChannel,
  createIssue,
  ForbiddenError,
  NotFoundError,
  openDm,
  openFileConversation,
  openTaskConversation,
  requireChannelAccess,
} from "../src";
import { arraySqlValue, MEMBER_ROLE_IDS, type Membership } from "../src/organizations";
import {
  channelOverridesSql,
  channelPermissions,
  memberKeysSql,
  memberRankSql,
  parseOverrides,
  resolvePermissions,
} from "../src/permissions";
import { accountInUse, readRefusal, STANDING_COLUMNS } from "../src/standing";
import {
  channelReaderSql,
  channelReadersOfKindSql,
  channelReadersSql,
  fileConversationReaderSql,
  memberConversationReaderSql,
  taskReaderSql,
} from "../src/task-access";
import { addMember, type Fixture, setup } from "./fixtures";
import { makeLiveFile } from "./live-fixtures";

/**
 * `requireChannelAccess` reads a channel in one statement and a task's or a live file's conversation in two: the rules
 * of those two conversations, in the statement every channel runs, were set up on every read and never run.
 */

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const { channels, channelMembers, organizationMembers, organizations, users } = schema;

/** The check as one statement, as it was: what the two statements must answer. */
async function oneStatement(db: Database, userId: string, orgId: string, channelId: string) {
  const [row] = await db
    .select({
      role: organizationMembers.role,
      keys: memberKeysSql({ orgId: organizationMembers.orgId, userId: organizationMembers.userId }),
      rank: memberRankSql({ orgId: organizationMembers.orgId, userId: organizationMembers.userId }),
      roleIds: MEMBER_ROLE_IDS,
      orgName: organizations.name,
      standing: STANDING_COLUMNS,
      channel: channels,
      memberId: channelMembers.id,
      overrides: channelOverridesSql(organizationMembers.orgId, sql`${channelId}::uuid`, organizationMembers.userId),
      taskReader: sql<boolean>`${channels.kind} = 'task' and ${taskReaderSql(sql`${channelId}::uuid`, sql`${userId}::text`)}`,
      fileReader: sql<boolean>`${channels.kind} = 'file' and ${fileConversationReaderSql(sql`${channelId}::uuid`, sql`${userId}::text`)}`,
    })
    .from(organizationMembers)
    .innerJoin(organizations, eq(organizations.id, organizationMembers.orgId))
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .leftJoin(channels, and(eq(channels.id, channelId), eq(channels.orgId, orgId)))
    .leftJoin(
      channelMembers,
      and(eq(channelMembers.channelId, channelId), eq(channelMembers.orgId, orgId), eq(channelMembers.userId, userId)),
    )
    .where(and(eq(organizationMembers.userId, userId), eq(organizationMembers.orgId, orgId), accountInUse));
  if (!row) throw new ForbiddenError("You are not a member of this organization");
  const closed = readRefusal(row.standing);
  if (closed) throw closed;
  const channel = row.channel;
  if (!channel || channel.archivedAt) throw new NotFoundError("Channel not found");
  const permissions = resolvePermissions(row.role === "owner", arraySqlValue(row.keys));
  const reads = row.memberId || (channel.kind === "channel" && permissions.has("administrator"));
  const conversationReader =
    channel.kind === "task"
      ? row.taskReader === true || (row.taskReader as unknown) === 1 || String(row.taskReader) === "t"
      : row.fileReader === true || (row.fileReader as unknown) === 1 || String(row.fileReader) === "t";
  if (channel.kind === "task" || channel.kind === "file" ? !conversationReader : !reads)
    throw new ForbiddenError("Join this channel first");
  const workspace: Membership = {
    orgId,
    orgName: row.orgName,
    role: row.role,
    permissions,
    rank: row.rank,
    roleIds: arraySqlValue(row.roleIds),
    standing: row.standing,
  };
  const membership = {
    ...workspace,
    permissions: channelPermissions(workspace.permissions, parseOverrides(row.overrides)),
  };
  return { channel, membership, workspace };
}

/** What a check answered, comparable: the channel and both memberships, or the refusal. */
async function answerOf(check: () => ReturnType<typeof requireChannelAccess>) {
  const plain = (m: Membership) => ({ ...m, permissions: [...m.permissions].sort() });
  try {
    const { channel, membership, workspace } = await check();
    return { channel, membership: plain(membership), workspace: plain(workspace) };
  } catch (error) {
    return { refused: (error as Error).constructor.name, message: (error as Error).message };
  }
}

/** Every kind of channel, and who reads each: members, an administrator, people outside, nobody. */
async function places() {
  const deps = { db: f.db, pubsub: f.pubsub };
  const admin = await addMember(f.db, f.org.id, "admin", "Ana");
  const bia = await addMember(f.db, f.org.id, "member", "Bia");
  const caio = await addMember(f.db, f.org.id, "member", "Caio");
  const owner = { type: "person" as const, userId: f.owner.id };
  const secret = await createChannel(f.db, f.owner.id, f.org.id, { name: "secreto", visibility: "private" });
  await f.db.insert(channelMembers).values({ orgId: f.org.id, channelId: secret.id, userId: bia.id });
  const old = await createChannel(f.db, f.owner.id, f.org.id, { name: "antigo" });
  await f.db.update(channels).set({ archivedAt: new Date() }).where(eq(channels.id, old.id));
  const dm = await openDm(f.db, f.owner.id, f.org.id, { userId: bia.id });

  const openTask = await createIssue(deps, owner, f.org.id, { title: "Do time" });
  const secretTask = await createIssue(deps, owner, f.org.id, { title: "Do secreto", channelId: secret.id });
  const caioTask = await createIssue(deps, owner, f.org.id, { title: "Só do Caio" });
  await f.db
    .update(schema.issues)
    .set({ restricted: true, audienceUserIds: [caio.id] })
    .where(eq(schema.issues.id, caioTask.id));
  const task = async (id: string) => (await openTaskConversation(f.db, owner, f.org.id, id)).channelId;

  const sheet = await makeLiveFile(f, "spreadsheet", { title: "Salários", channelId: secret.id });
  const drive = await makeLiveFile(f, "spreadsheet", { title: "Do time" });
  const trashed = await makeLiveFile(f, "spreadsheet", { title: "Lixo" });
  const file = async (id: string) => (await openFileConversation(f.artifactDeps, f.owner.id, f.org.id, id)).channelId;
  const trashedConversation = await file(trashed.id);
  await f.db.update(schema.artifacts).set({ deletedAt: new Date() }).where(eq(schema.artifacts.id, trashed.id));

  return {
    people: { owner: f.owner.id, admin: admin.id, bia: bia.id, caio: caio.id, nobody: "nobody" },
    channels: {
      general: f.general.id,
      secret: secret.id,
      archived: old.id,
      dm: dm.id,
      openTask: await task(openTask.id),
      secretTask: await task(secretTask.id),
      caioTask: await task(caioTask.id),
      secretFile: await file(sheet.id),
      driveFile: await file(drive.id),
      trashedFile: trashedConversation,
      missing: crypto.randomUUID(),
    },
  };
}

describe("reading a channel (requireChannelAccess)", () => {
  test("answers what the one statement answered, for every kind of channel and everyone", async () => {
    f = await setup();
    const { people, channels: here } = await places();
    const seen: string[] = [];
    for (const [who, userId] of Object.entries(people)) {
      for (const [where, channelId] of Object.entries(here)) {
        const now = await answerOf(() => requireChannelAccess(f.db, userId, f.org.id, channelId));
        expect({ who, where, ...now }).toEqual({
          who,
          where,
          ...(await answerOf(() => oneStatement(f.db, userId, f.org.id, channelId))),
        });
        seen.push(`${who}:${where}:${"refused" in now ? now.refused : "reads"}`);
      }
    }
    // The cases worth having: each conversation read by someone and refused to someone.
    for (const reads of [
      "bia:secret",
      "admin:secret",
      "bia:dm",
      "caio:openTask",
      "bia:secretTask",
      "caio:caioTask",
      "admin:caioTask",
      "bia:secretFile",
      "caio:driveFile",
    ])
      expect(seen).toContain(`${reads}:reads`);
    for (const refused of [
      "caio:secret:ForbiddenError",
      "admin:dm:ForbiddenError",
      "caio:secretTask:ForbiddenError",
      "bia:caioTask:ForbiddenError",
      "caio:secretFile:ForbiddenError",
      "owner:trashedFile:ForbiddenError",
      "owner:archived:NotFoundError",
      "owner:missing:NotFoundError",
      "nobody:general:ForbiddenError",
    ])
      expect(seen).toContain(refused);
  });

  test("one statement for a channel or a DM, a second only for a task's or a live file's conversation", async () => {
    f = await setup();
    const { people, channels: here } = await places();
    const statements = async (userId: string, channelId: string) =>
      (await countQueries(() => requireChannelAccess(f.db, userId, f.org.id, channelId).catch(() => undefined)))
        .queries;
    expect(await statements(people.bia, here.general)).toBe(1);
    expect(await statements(people.bia, here.secret)).toBe(1);
    expect(await statements(people.bia, here.dm)).toBe(1);
    expect(await statements(people.caio, here.secret)).toBe(1);
    expect(await statements(people.nobody, here.general)).toBe(1);
    expect(await statements(people.owner, here.missing)).toBe(1);
    expect(await statements(people.bia, here.secretTask)).toBe(2);
    expect(await statements(people.caio, here.secretTask)).toBe(2);
    expect(await statements(people.bia, here.secretFile)).toBe(2);
    expect(await statements(people.owner, here.trashedFile)).toBe(2);
  });
});

describe("who reads a conversation, by its kind's rule (the run's context)", () => {
  const holds = (v: unknown) => v === true || v === "t";

  test("a conversation's readers by its kind's rule are those of every kind's rule", async () => {
    f = await setup();
    const { channels: here } = await places();
    const org = sql`${f.org.id}::uuid`;
    for (const [where, channelId] of Object.entries(here)) {
      if (where === "missing") continue;
      const [row] = await f.db.select({ kind: channels.kind }).from(channels).where(eq(channels.id, channelId));
      const kind = row?.kind as string;
      const readers = async (subquery: ReturnType<typeof sql>) =>
        rowsOf<{ user_id: string }>(await f.db.execute(sql`select r.user_id from ${subquery} r order by 1`)).map(
          (r) => r.user_id,
        );
      const every = await readers(channelReadersSql(org, sql`${channelId}::uuid`));
      expect({
        where,
        kind,
        readers: await readers(channelReadersOfKindSql(org, sql`${channelId}::uuid`, kind)),
      }).toEqual({ where, kind, readers: every });
    }
  });

  test("where a person is a member, members and a channel's administrators read it, as every kind's rule says", async () => {
    f = await setup();
    const { people, channels: here } = await places();
    let compared = 0;
    for (const [where, channelId] of Object.entries(here)) {
      if (where === "missing") continue;
      const [members] = rowsOf<{ n: number }>(
        await f.db.execute(
          sql`select count(*)::int as n from channel_members where channel_id = ${channelId}::uuid and user_id is not null`,
        ),
      );
      for (const [who, userId] of Object.entries(people)) {
        const [row] = rowsOf<{ member: unknown; every: unknown }>(
          await f.db.execute(sql`select ${memberConversationReaderSql("c", sql`${userId}::text`)} as member,
            ${channelReaderSql(sql`c.id`, sql`${userId}::text`)} as every
            from channels c where c.id = ${channelId}::uuid`),
        );
        // People are members of channels and DMs alone: there the two rules say the same.
        if ((members?.n ?? 0) > 0) {
          expect({ where, who, reads: holds(row?.member) }).toEqual({ where, who, reads: holds(row?.every) });
          compared++;
        }
        // Anywhere else it is never wider.
        if (holds(row?.member)) expect({ where, who, every: holds(row?.every) }).toEqual({ where, who, every: true });
      }
    }
    // The general channel, the private one, the archived one and the DM, for everyone.
    expect(compared).toBe(4 * Object.keys(people).length);
  });
});
