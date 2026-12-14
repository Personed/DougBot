import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { type Database, ensureMessagePartitions, rowsOf, schema, sql } from "../src";
import { createTestDatabase } from "./pglite";

let db: Database;
let close: () => Promise<void>;
beforeEach(async () => {
  ({ db, close } = await createTestDatabase());
});
afterEach(() => close());

async function seed() {
  const [org] = await db.insert(schema.organizations).values({ name: "Acme" }).returning();
  if (!org) throw new Error("no org");
  const [channel] = await db.insert(schema.channels).values({ orgId: org.id, name: "general" }).returning();
  if (!channel) throw new Error("no channel");
  return { org, channel };
}

describe("migrations", () => {
  test("pgvector is enabled", async () => {
    const rows = rowsOf<{ d: number }>(await db.execute(sql`select pg_vector_distance('[1,2,3]', '[1,2,4]') as d`));
    expect(Number(rows[0]?.d)).toBeCloseTo(1);
  });

  test("every tenant-owned table has org_id", async () => {
    const rows = rowsOf<{ table_name: string }>(
      await db.execute(sql`
        select t.name as table_name from sqlite_master t
        where t.type = 'table'
          and t.name not like 'messages\\_%'
          and t.name not like 'sqlite_%'
          and t.name not like '%drizzle%'
          and substr(t.name, 1, 3) <> 'pg_'
          and t.name not like 'information\_schema\_%'
          and t.name not in ('users', 'sessions', 'accounts', 'verifications', 'organizations', 'waitlist_entries', 'partner_waitlist_entries', 'company_requests', 'push_devices', 'instance_telemetry', 'instance_server_update', 'instance_secrets', 'instance_push', 'push_relay_instances', 'composio_relay_installations', 'composio_relay_accounts', 'composio_relay_triggers', 'composio_relay_usage_days', 'instance_composio_relay', 'jev_relay_trials', 'instance_jev_trial', 'jev_thresholds', 'signup_settings', 'claude_auth_settings', 'early_access_invitations', 'oauth_app_clients', 'connector_sign_ins', 'agent_twins', 'phone_lines', 'person_phones', 'wallet_relay_installations', 'instance_wallet_relay', 'instance_house_key', 'wallet_charges', 'wallet_relay_ai_charges', 'wallet_relay_sessions', 'wallet_relay_holds', 'marketplace_feed_submissions', 'marketplace_feed_items', 'marketplace_feed_remote', 'instance_marketplace_feed', 'instance_media_catalog', 'agent_mail_relay_installations', 'agent_mail_relay_workspaces', 'agent_mail_relay_addresses', 'agent_mail_relay_inbox', 'instance_agent_mail_relay', 'wallet_relay_phone_calls', 'wallet_relay_phone_events', 'wallet_relay_phone_verifications')
          and not exists (
            select 1 from pragma_table_info(t.name) c
            where c.name = 'org_id'
          )`),
    );
    expect(rows.map((r) => r.table_name)).toEqual([]);
  });
});

describe("agents", () => {
  test("a new agent asks only for what is risky", async () => {
    const { org } = await seed();
    const [agent] = await db
      .insert(schema.agents)
      .values({ orgId: org.id, name: "Dev", handle: "dev", model: "claude-sonnet-5-5" })
      .returning();
    expect(agent?.approvalsLevel).toBe("risky");
    const rows = rowsOf<{ is_notnull: number }>(
      await db.execute(sql`
        select c."notnull" as is_notnull from pragma_table_info('agents') c
        where c.name = 'approvals_level'`),
    );
    expect(rows[0]?.is_notnull).toBe(1);
  });
});

describe("messages storage", () => {
  test("messages is one indexed table; SQLite needs no PostgreSQL partitions", async () => {
    const tables = rowsOf<{ name: string }>(
      await db.execute(
        sql`select name from sqlite_master where type = 'table' and name in ('messages', 'messages_default')`,
      ),
    );
    expect(tables.map((row) => row.name)).toEqual(["messages"]);
    const indexes = rowsOf<{ name: string }>(
      await db.execute(sql`select name from sqlite_master where type = 'index' and tbl_name = 'messages'`),
    ).map((row) => row.name);
    expect(indexes).toContain("messages_channel_id_created_at_idx");
    expect(indexes).toContain("messages_channel_id_thread_id_created_at_idx");
  });

  test("ensureMessagePartitions is a no-op on embedded SQLite", async () => {
    expect(await ensureMessagePartitions(db)).toBe(0);
    expect(await ensureMessagePartitions(db, 3)).toBe(0);
  });

  test("current and far-off rows share the same indexed table", async () => {
    const { org, channel } = await seed();
    const base = { orgId: org.id, channelId: channel.id, authorType: "person" as const, body: "hi" };
    await db.insert(schema.messages).values([{ ...base }, { ...base, createdAt: new Date("2001-01-01T00:00:00Z") }]);
    const rows = rowsOf<{ n: number }>(await db.execute(sql`select count(*) as n from messages`));
    expect(Number(rows[0]?.n)).toBe(2);
  });

  test("message ids are time-ordered UUIDv7", async () => {
    const { org, channel } = await seed();
    const base = { orgId: org.id, channelId: channel.id, authorType: "person" as const, body: "x" };
    const [a] = await db.insert(schema.messages).values(base).returning();
    const [b] = await db.insert(schema.messages).values(base).returning();
    expect(a?.id.at(14)).toBe("7");
    expect((a?.id ?? "") < (b?.id ?? "")).toBe(true);
  });
});

describe("whatsapp tenant ownership", () => {
  test("cross-tenant account, chat, message, quick-reply and group references are rejected", async () => {
    const { org: orgA } = await seed();
    const [orgB] = await db.insert(schema.organizations).values({ name: "Other" }).returning();
    if (!orgB) throw new Error("no second org");
    const agentOf = async (orgId: string, handle: string) => {
      const [agent] = await db
        .insert(schema.agents)
        .values({ orgId, name: handle, handle, model: "claude-sonnet-5-5" })
        .returning();
      if (!agent) throw new Error("no agent");
      return agent;
    };
    const accountOf = async (orgId: string, agentId: string | null, instanceId: string) => {
      const [account] = await db
        .insert(schema.whatsappAccounts)
        .values({
          orgId,
          agentId,
          label: instanceId,
          instanceId,
          tokenCiphertext: `cipher-${instanceId}`,
          wrappedDataKey: `wrapped-${instanceId}`,
          kekId: `kek-${instanceId}`,
          hookHash: `hook-${instanceId}`,
        })
        .returning();
      if (!account) throw new Error("no account");
      return account;
    };
    const agentA = await agentOf(orgA.id, "agent-a");
    const agentB = await agentOf(orgB.id, "agent-b");
    await expect(
      Promise.resolve(
        db.insert(schema.whatsappAccounts).values({
          orgId: orgA.id,
          agentId: agentB.id,
          label: "cross",
          instanceId: "cross",
          tokenCiphertext: "cipher-cross",
          wrappedDataKey: "wrapped-cross",
          kekId: "kek-cross",
          hookHash: "hook-cross",
        }),
      ),
    ).rejects.toThrow();

    const accountA = await accountOf(orgA.id, agentA.id, "account-a");
    const accountB = await accountOf(orgB.id, agentB.id, "account-b");
    await expect(
      Promise.resolve(
        db.insert(schema.whatsappChats).values({ orgId: orgA.id, accountId: accountB.id, jid: "x@s.whatsapp.net" }),
      ),
    ).rejects.toThrow();
    const [chatA] = await db
      .insert(schema.whatsappChats)
      .values({ orgId: orgA.id, accountId: accountA.id, jid: "a@s.whatsapp.net" })
      .returning();
    if (!chatA) throw new Error("no chat");
    const message = {
      orgId: orgA.id,
      accountId: accountA.id,
      chatId: chatA.id,
      waId: "wa-1",
      fromMe: false,
      senderJid: "a@s.whatsapp.net",
      status: "received" as const,
      at: new Date(),
    };
    await expect(
      Promise.resolve(db.insert(schema.whatsappMessages).values({ ...message, accountId: accountB.id })),
    ).rejects.toThrow();
    await expect(
      Promise.resolve(
        db.insert(schema.whatsappMessages).values({ ...message, waId: "wa-2", sentByAgentId: agentB.id }),
      ),
    ).rejects.toThrow();
    await db.insert(schema.whatsappMessages).values({ ...message, waId: "wa-3", sentByAgentId: agentA.id });

    await expect(
      Promise.resolve(
        db
          .insert(schema.whatsappQuickReplies)
          .values({ orgId: orgA.id, accountId: accountB.id, shortcut: "x", body: "x" }),
      ),
    ).rejects.toThrow();
    await expect(
      Promise.resolve(
        db
          .insert(schema.whatsappGroupConfigs)
          .values({ orgId: orgA.id, accountId: accountA.id, chatId: chatA.id, agentId: agentB.id }),
      ),
    ).rejects.toThrow();
    await db
      .insert(schema.whatsappGroupConfigs)
      .values({ orgId: orgA.id, accountId: accountA.id, chatId: chatA.id, agentId: agentA.id });
  });

  test("an explicit account share allows the shared workspace's bindings and agent attribution only", async () => {
    const { org: orgA } = await seed();
    const [orgB] = await db.insert(schema.organizations).values({ name: "Shared" }).returning();
    const [orgC] = await db.insert(schema.organizations).values({ name: "Unshared" }).returning();
    if (!orgB || !orgC) throw new Error("no orgs");
    const agentOf = async (orgId: string, handle: string) => {
      const [agent] = await db
        .insert(schema.agents)
        .values({ orgId, name: handle, handle, model: "claude-sonnet-5-5" })
        .returning();
      if (!agent) throw new Error("no agent");
      return agent;
    };
    const agentA = await agentOf(orgA.id, "agent-a");
    const agentB = await agentOf(orgB.id, "agent-b");
    const agentC = await agentOf(orgC.id, "agent-c");
    const [account] = await db
      .insert(schema.whatsappAccounts)
      .values({
        orgId: orgA.id,
        agentId: agentA.id,
        label: "shared",
        instanceId: "shared",
        tokenCiphertext: "cipher-shared",
        wrappedDataKey: "wrapped-shared",
        kekId: "kek-shared",
        hookHash: "hook-shared",
      })
      .returning();
    if (!account) throw new Error("no account");
    const [chat] = await db
      .insert(schema.whatsappChats)
      .values({ orgId: orgA.id, accountId: account.id, jid: "group@g.us", group: true })
      .returning();
    if (!chat) throw new Error("no chat");

    await expect(
      Promise.resolve(
        db.insert(schema.whatsappGroupConfigs).values({
          orgId: orgB.id,
          accountId: account.id,
          chatId: chat.id,
          agentId: agentB.id,
        }),
      ),
    ).rejects.toThrow();
    await db.insert(schema.whatsappAccountShares).values({ accountId: account.id, orgId: orgB.id });
    await db.insert(schema.whatsappGroupConfigs).values({
      orgId: orgB.id,
      accountId: account.id,
      chatId: chat.id,
      agentId: agentB.id,
    });
    await db.insert(schema.whatsappMessages).values({
      orgId: orgA.id,
      accountId: account.id,
      chatId: chat.id,
      waId: "wa-shared-agent",
      fromMe: true,
      senderJid: "me@s.whatsapp.net",
      status: "sent",
      sentByAgentId: agentB.id,
      at: new Date(),
    });
    await expect(
      Promise.resolve(
        db.insert(schema.whatsappMessages).values({
          orgId: orgA.id,
          accountId: account.id,
          chatId: chat.id,
          waId: "wa-unshared-agent",
          fromMe: true,
          senderJid: "me@s.whatsapp.net",
          status: "sent",
          sentByAgentId: agentC.id,
          at: new Date(),
        }),
      ),
    ).rejects.toThrow();
  });
});

describe("constraints", () => {
  test("a message author is either a person, an agent, or an integration app", async () => {
    const { org, channel } = await seed();
    const [agent] = await db
      .insert(schema.agents)
      .values({ orgId: org.id, name: "Dev", handle: "dev", model: "claude-sonnet-5-5" })
      .returning();
    const [user] = await db
      .insert(schema.users)
      .values({ id: "app-test-user", email: "app-test@example.com", name: "App Test" })
      .returning();
    if (!user) throw new Error("no user");
    await expect(
      Promise.resolve(
        db.insert(schema.messages).values({
          orgId: org.id,
          channelId: channel.id,
          authorType: "person",
          authorAgentId: agent?.id,
          body: "x",
        }),
      ),
    ).rejects.toThrow();
    await expect(
      Promise.resolve(
        db.insert(schema.messages).values({
          orgId: org.id,
          channelId: channel.id,
          authorType: "app",
          authorUserId: user.id,
          body: "x",
        }),
      ),
    ).rejects.toThrow();
    await expect(
      Promise.resolve(
        db.insert(schema.messages).values({
          orgId: org.id,
          channelId: channel.id,
          authorType: "app",
          authorAgentId: agent?.id,
          body: "x",
        }),
      ),
    ).rejects.toThrow();
    const [appMessage] = await db
      .insert(schema.messages)
      .values({
        orgId: org.id,
        channelId: channel.id,
        authorType: "app",
        origin: "integration",
        body: "hello from app",
      })
      .returning();
    expect(appMessage?.authorType).toBe("app");
    expect(appMessage?.origin).toBe("integration");

    const [defaultOrigin] = await db
      .insert(schema.messages)
      .values({
        orgId: org.id,
        channelId: channel.id,
        authorType: "person",
        authorUserId: user.id,
        body: "legacy",
      })
      .returning();
    expect(defaultOrigin?.origin).toBe("unknown");
  });

  test("a channel member is exactly one of person or agent", async () => {
    const { org, channel } = await seed();
    await expect(
      Promise.resolve(db.insert(schema.channelMembers).values({ orgId: org.id, channelId: channel.id })),
    ).rejects.toThrow();
  });

  test("a channel membership can't cross organizations", async () => {
    const { channel } = await seed();
    const [other] = await db.insert(schema.organizations).values({ name: "Other" }).returning();
    const [agent] = await db
      .insert(schema.agents)
      .values({ orgId: other?.id ?? "", name: "Spy", handle: "spy", model: "claude-sonnet-5-5" })
      .returning();
    await expect(
      Promise.resolve(
        db.insert(schema.channelMembers).values({ orgId: other?.id ?? "", channelId: channel.id, agentId: agent?.id }),
      ),
    ).rejects.toThrow();
  });
});
