import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, isNull, like, rowsOf, schema, sql } from "@talos/db";
import {
  carryOver,
  createAgentGroup,
  createFileArtifact,
  createOrganization,
  drainOutbox,
  enqueue,
  enqueueWaitingResets,
  getCommonInstructions,
  insertContextItem,
  insertMessage,
  listMachineRequests,
  ORG_RESET_JOB,
  type OutboxJob,
  orgUsageCaps,
  postPersonMessage,
  RESET_ERASES,
  RESET_KEEPS,
  RESET_KEEPS_JOBS,
  RESET_PARTIAL,
  RESET_STORED_FILES,
  RESET_TOMBSTONES,
  requestReset,
  resetWorkspace,
  scheduleDeletion,
  setAgentUsageCaps,
  setCommonInstructions,
  setDeletionHold,
  setUsageCaps,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

const count = async (table: string, orgId = f.org.id) =>
  Number(
    rowsOf<{ n: number }>(
      await f.db.execute(sql`select count(*)::int as n from ${sql.identifier(table)} where org_id = ${orgId}::uuid`),
    )[0]?.n,
  );

const resetDeps = () => ({ db: f.db, pubsub: f.pubsub, artifacts: f.artifactDeps, blobs: f.artifactDeps.blobs });

const orgMessages = async () =>
  Number(
    rowsOf<{ n: number }>(
      await f.db.execute(sql`select count(*)::int as n from messages where org_id = ${f.org.id}::uuid`),
    )[0]?.n,
  );

describe("workspace reset", () => {
  // Every table with `org_id`, the numbered migrations' and `EXTRA_COLUMNS`' alike (the test database runs both): a new
  // one fails here until it is put in one list, so a reset never leaves or takes it by accident.
  test("every tenant table is kept, partly kept, tombstoned or erased, once", async () => {
    f = await setup();
    const tables = rowsOf<{ name: string }>(
      await f.db.execute(sql`
        select distinct c.table_name as name from information_schema.columns c
        join information_schema.tables t on t.table_name = c.table_name and t.table_schema = 'public'
        where c.table_schema = 'public' and c.column_name = 'org_id' and t.table_type = 'BASE TABLE'
          and c.table_name not like 'messages\\_%'`),
    ).map((r) => r.name);
    const listed: string[] = [...RESET_KEEPS, ...RESET_PARTIAL, ...RESET_TOMBSTONES, ...RESET_ERASES];
    expect(new Set(listed).size).toBe(listed.length);
    expect({
      unlisted: tables.filter((t) => !listed.includes(t)).sort(),
      gone: listed.filter((t) => !tables.includes(t)),
    }).toEqual({ unlisted: [], gone: [] });
  });

  test("every erased table that names stored bytes has them collected", async () => {
    f = await setup();
    const erased: string[] = [...RESET_ERASES];
    const stored = rowsOf<{ name: string }>(
      await f.db.execute(sql`
        select distinct table_name as name from information_schema.columns
        where table_schema = 'public' and column_name in ('blob_key', 'storage_config_id')`),
    )
      .map((r) => r.name)
      .filter((name) => erased.includes(name));
    expect(stored.sort()).toEqual([...RESET_STORED_FILES].sort());
  });

  test("the jobs it keeps are jobs the server runs", async () => {
    f = await setup();
    for (const kind of RESET_KEEPS_JOBS) expect(f.handlers[kind]).toBeFunction();
  });

  test("jobs still waiting for what it erased go with it and do nothing if they ran; the kept ones stay", async () => {
    f = await setup();
    const msg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "oi",
    });
    const [run] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: msg.id,
        triggerMessageId: msg.id,
        trigger: "mention",
        hop: 1,
      })
      .returning();
    const [routine] = await f.db
      .insert(schema.routines)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        name: "Daily",
        prompt: "Look at the build.",
        target: { type: "channel", channelId: f.general.id },
        triggerType: "schedule",
        timezone: "UTC",
        createdByUserId: f.owner.id,
      })
      .returning();
    const [routineRun] = await f.db
      .insert(schema.routineRuns)
      .values({ orgId: f.org.id, routineId: routine?.id ?? "", at: new Date(), trigger: "schedule" })
      .returning();
    await f.db.insert(schema.diagramFlowProposals).values({
      id: Bun.randomUUIDv7(),
      orgId: f.org.id,
      artifactId: Bun.randomUUIDv7(),
      version: 1,
      revision: 0,
      name: "order",
      channelId: f.general.id,
      graphHash: "frozen",
      graph: {},
      stockArtifactId: Bun.randomUUIDv7(),
      agentId: f.agent.id,
      requestedBy: f.owner.id,
      approvalId: Bun.randomUUIDv7(),
    });
    const erased = {
      "agent_run.execute": { runId: run?.id },
      "message.posted": { messageId: msg.id },
      "routine.run": { routineRunId: routineRun?.id },
    };
    const later = new Date(Date.now() + 3600_000);
    for (const [kind, payload] of Object.entries(erased)) {
      await enqueue(f.db, { orgId: f.org.id, kind, payload, dedupeKey: `test:${kind}`, runAt: later });
    }
    await enqueue(f.db, { orgId: f.org.id, kind: "email.send", payload: {}, dedupeKey: "test:email", runAt: later });
    const jobs = await f.db.select().from(schema.outbox).where(like(schema.outbox.dedupeKey, "test:%"));

    await requestReset(f.db, f.owner.id, f.org.id);
    expect(await resetWorkspace(resetDeps(), f.org.id)).toBe(true);

    const left = await f.db.select().from(schema.outbox).where(like(schema.outbox.dedupeKey, "test:%"));
    expect(left.map((j) => j.kind)).toEqual(["email.send"]);
    const ctx = { finalAttempt: false, owned: async () => true, failed: () => {} };
    for (const job of jobs.filter((j: OutboxJob) => j.kind in erased)) await f.handlers[job.kind]?.(job, ctx);
    expect(await count("agent_runs")).toBe(0);
    expect(await count("routine_runs")).toBe(0);
    expect(await count("diagram_flow_proposals")).toBe(0);
    expect(await orgMessages()).toBe(0);
  });

  test("its messages go in batches, and a reset cut short after them finishes on its next run", async () => {
    f = await setup();
    await f.db.update(schema.agents).set({ deletedAt: new Date() }).where(eq(schema.agents.orgId, f.org.id));
    const more = await f.db
      .insert(schema.channels)
      .values([
        { orgId: f.org.id, name: "launch" },
        { orgId: f.org.id, name: "ops" },
      ])
      .returning();
    for (const channel of [f.general, ...more]) {
      for (let i = 0; i < 7; i++) {
        await insertMessage(f.db, {
          orgId: f.org.id,
          channelId: channel.id,
          author: { type: "person", userId: f.owner.id },
          body: `m${i}`,
        });
      }
    }
    expect(await orgMessages()).toBe(21);
    await requestReset(f.db, f.owner.id, f.org.id);
    // The transaction that erases the rest fails once the messages are gone, as a process dying there would leave it.
    await f.db.execute(sql`create trigger refuse_general before insert on channels
      begin select raise(abort, 'crash'); end`);
    const cut = await resetWorkspace(resetDeps(), f.org.id, { messageBatch: 3 }).catch((e: Error) => e.message);
    expect(cut).toContain('insert into "channels"');
    expect(await orgMessages()).toBe(0);
    expect(await count("channels")).toBe(3);
    const [waiting] = await f.db.select().from(schema.organizations).where(eq(schema.organizations.id, f.org.id));
    expect(waiting?.resetRequestedAt).not.toBeNull();
    await f.db.execute(sql`drop trigger refuse_general`);

    expect(await resetWorkspace(resetDeps(), f.org.id, { messageBatch: 3 })).toBe(true);
    const channels = await f.db.select().from(schema.channels).where(eq(schema.channels.orgId, f.org.id));
    expect(channels.map((c) => c.name)).toEqual(["general"]);
  });

  test("a hold placed while its messages go keeps the rest", async () => {
    f = await setup();
    for (let i = 0; i < 7; i++) {
      await insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        author: { type: "person", userId: f.owner.id },
        body: `m${i}`,
      });
    }
    await requestReset(f.db, f.owner.id, f.org.id);
    // The operator's hold lands right after the first batch.
    await f.db.execute(sql`create trigger hold_org after delete on messages
      begin update organizations set deletion_hold_at = pg_now() where id = ${sql.raw(`'${f.org.id}'`)}; end`);
    expect(await resetWorkspace(resetDeps(), f.org.id, { messageBatch: 3 })).toBe(false);
    expect(await orgMessages()).toBe(4);
    expect(await count("channels")).toBe(1);
  });

  test("the workspace's computer stays its own: no second one is asked for", async () => {
    f = await setup();
    await f.db.insert(schema.machineProvisioning).values({ orgId: f.org.id, state: "ready" });
    const asked = async () =>
      (await listMachineRequests(f.db, "external", { limit: 50 })).requests.some((r) => r.orgId === f.org.id);
    expect(await asked()).toBe(false);
    await requestReset(f.db, f.owner.id, f.org.id);
    expect(await resetWorkspace(resetDeps(), f.org.id)).toBe(true);
    expect(await asked()).toBe(false);
    const [org] = await f.db.select().from(schema.organizations).where(eq(schema.organizations.id, f.org.id));
    expect([org?.standing, org?.onboardingStep]).toEqual(["active", "workspace"]);
  });

  test("keeps the workspace, its people, AI accounts and usage, and starts it over", async () => {
    f = await setup({ rightHand: true });
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await setCommonInstructions(f.db, f.owner.id, f.org.id, "Always follow policy A.");
    await setUsageCaps(f.db, f.owner.id, f.org.id, {
      stops: "everything",
      workspace: { dailyUsd: 25, monthlyTokens: 500_000 },
    });
    await setAgentUsageCaps(f.db, f.owner.id, f.org.id, f.agent.id, {
      dailyTokens: 10_000,
    });
    await createAgentGroup({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      name: "Sales",
      instructions: "Always quote net price.",
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "oi" });
    const file = await createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "notes.txt",
      name: "notes.txt",
      bytes: new TextEncoder().encode("hello"),
      contentType: "text/plain",
      channelId: null,
    });
    await f.db.insert(schema.usageRecords).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      credentialId: f.credential.id,
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      requestedModel: "claude-sonnet-5-5",
      inputTokens: 10,
      outputTokens: 0,
      costNanoUsd: 5,
    });
    const stored = [...f.platformBlobs.objects.keys()];
    expect(stored.length).toBeGreaterThan(0);

    const { started } = await requestReset(f.db, f.owner.id, f.org.id);
    expect(started).toBe(true);
    await drainOutbox(f.db, f.handlers);

    const [org] = await f.db.select().from(schema.organizations).where(eq(schema.organizations.id, f.org.id));
    expect(org?.name).toBe("Acme");
    expect(org?.resetRequestedAt).toBeNull();
    expect(org?.onboardedAt).toBeNull();
    expect(org?.onboardingStep).toBe("workspace");
    expect(await count("organization_members")).toBe(2);
    expect(await count("provider_credentials")).toBe(1);
    expect(await count("usage_records")).toBe(1);
    expect(await count("artifacts")).toBe(0);
    expect(await count("artifact_versions")).toBe(0);
    expect(await count("agent_groups")).toBe(0);
    expect((await getCommonInstructions(f.db, f.owner.id, f.org.id)).instructions).toBe("");
    expect(await orgUsageCaps(f.db, f.org.id)).toEqual({
      stops: "everything",
      workspace: { dailyUsd: 25, monthlyTokens: 500_000 },
      agents: {},
    });
    for (const key of stored) expect(f.platformBlobs.objects.has(key)).toBe(false);
    expect(file.id).toBeTruthy();

    const live = await f.db
      .select({ handle: schema.agents.handle, builtin: schema.agents.builtin })
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, f.org.id), isNull(schema.agents.deletedAt)));
    expect(live).toEqual([{ handle: "talos", builtin: "right_hand" }]);
    const [dev] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    expect(dev?.deletedAt).not.toBeNull();

    const channels = await f.db.select().from(schema.channels).where(eq(schema.channels.orgId, f.org.id));
    expect(channels.map((c) => c.name)).toEqual(["general"]);
    expect(channels[0]?.createdByUserId).toBe(f.owner.id);
    const members = await f.db
      .select({ userId: schema.channelMembers.userId })
      .from(schema.channelMembers)
      .where(and(eq(schema.channelMembers.channelId, channels[0]?.id ?? ""), isNull(schema.channelMembers.agentId)));
    expect(members.map((m) => m.userId).sort()).toEqual([f.owner.id, bia.id].sort());
    expect(
      rowsOf<{ n: number }>(
        await f.db.execute(sql`select count(*)::int as n from messages where org_id = ${f.org.id}::uuid`),
      )[0]?.n,
    ).toBe(0);
    const audit = await f.db
      .select({ action: schema.auditLog.action })
      .from(schema.auditLog)
      .where(eq(schema.auditLog.orgId, f.org.id));
    expect(audit.map((a) => a.action)).toContain("organization.reset");
  });

  test("running it again erases nothing made after it", async () => {
    f = await setup({ rightHand: true });
    await requestReset(f.db, f.owner.id, f.org.id);
    expect(await resetWorkspace(resetDeps(), f.org.id)).toBe(true);
    const [general] = await f.db.select().from(schema.channels).where(eq(schema.channels.orgId, f.org.id));
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, general?.id ?? "", { body: "new" });
    expect(await resetWorkspace(resetDeps(), f.org.id)).toBe(false);
    await drainOutbox(f.db, { [ORG_RESET_JOB]: () => resetWorkspace(resetDeps(), f.org.id).then(() => undefined) });
    expect(await count("channels")).toBe(1);
    expect(
      rowsOf<{ n: number }>(
        await f.db.execute(sql`select count(*)::int as n from messages where org_id = ${f.org.id}::uuid`),
      )[0]?.n,
    ).toBe(1);
  });

  test("only an owner, never while it is being deleted, and once at a time", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    expect(await requestReset(f.db, bia.id, f.org.id).catch((e) => e.code)).toBe("forbidden");
    const first = await requestReset(f.db, f.owner.id, f.org.id);
    const again = await requestReset(f.db, f.owner.id, f.org.id);
    expect(again).toEqual({ startedAt: first.startedAt, started: false });
    await resetWorkspace(resetDeps(), f.org.id);
    await scheduleDeletion({ db: f.db }, f.owner.id, f.org.id, "owner");
    expect(await requestReset(f.db, f.owner.id, f.org.id).catch((e) => e.code)).toBe("org.deleting");
  });

  test("waits while the operator holds the workspace, and the hourly tick takes it once the hold lifts", async () => {
    f = await setup();
    await setDeletionHold(f.db, f.org.id, { held: true, reason: "legal" });
    await requestReset(f.db, f.owner.id, f.org.id);
    expect(await resetWorkspace(resetDeps(), f.org.id)).toBe(false);
    expect(await count("channels")).toBeGreaterThan(0);
    const [held] = await f.db.select().from(schema.organizations).where(eq(schema.organizations.id, f.org.id));
    expect(held?.resetRequestedAt).not.toBeNull();
    const later = new Date(Date.now() + 3600_000);
    expect(await enqueueWaitingResets(f.db, later)).toBe(0);

    await setDeletionHold(f.db, f.org.id, { held: false, reason: null });
    expect(await enqueueWaitingResets(f.db, later)).toBe(1);
    await drainOutbox(f.db, { [ORG_RESET_JOB]: () => resetWorkspace(resetDeps(), f.org.id).then(() => undefined) });
    const [done] = await f.db.select().from(schema.organizations).where(eq(schema.organizations.id, f.org.id));
    expect(done?.resetRequestedAt).toBeNull();
  });
});

/*
 * This instance's own tables (ADR 0201, addendum 2026-11-20): what a reset keeps of them, what it takes out of a kept
 * row, and what it erases.
 */
describe("workspace reset, this instance's own", () => {
  test("a WhatsApp number stays connected with no agent on it; its conversations go", async () => {
    f = await setup();
    const [number] = await f.db
      .insert(schema.whatsappAccounts)
      .values({
        orgId: f.org.id,
        label: "Comercial",
        status: "connected",
        instanceId: "i-1",
        tokenCiphertext: "c",
        wrappedDataKey: "k",
        kekId: "kek",
        hookHash: "h-1",
        agentId: f.agent.id,
        agentOn: true,
      })
      .returning();
    if (!number) throw new Error("no number");
    const [chat] = await f.db
      .insert(schema.whatsappChats)
      .values({ orgId: f.org.id, accountId: number.id, jid: "5511999999999@s.whatsapp.net", name: "Ana" })
      .returning();
    await f.db.insert(schema.whatsappMessages).values({
      orgId: f.org.id,
      accountId: number.id,
      chatId: chat?.id ?? "",
      waId: "w1",
      fromMe: false,
      senderJid: "5511999999999@s.whatsapp.net",
      body: "oi",
      status: "received",
      at: new Date(),
    });
    await requestReset(f.db, f.owner.id, f.org.id);
    expect(await resetWorkspace(resetDeps(), f.org.id)).toBe(true);
    const [kept] = await f.db.select().from(schema.whatsappAccounts).where(eq(schema.whatsappAccounts.id, number.id));
    expect([kept?.status, kept?.agentId, kept?.agentOn]).toEqual(["connected", null, false]);
    expect(await count("whatsapp_chats")).toBe(0);
    expect(await count("whatsapp_messages")).toBe(0);
  });

  test("the approval portal keeps its clients and their links; posts, the board and the files' bytes go", async () => {
    f = await setup();
    const [client] = await f.db
      .insert(schema.portalClients)
      .values({ orgId: f.org.id, client: "aurora", name: "Padaria Aurora" })
      .returning();
    await f.db
      .insert(schema.portalClientLinks)
      .values({ orgId: f.org.id, clientId: client?.id ?? "", tokenHash: "hash" });
    const [post] = await f.db
      .insert(schema.portalPosts)
      .values({ orgId: f.org.id, client: "aurora", title: "Lançamento" })
      .returning();
    const store = await f.artifactDeps.blobs.forConfig(f.org.id, null);
    await store.put("portal/post-1.png", new Uint8Array([1, 2, 3]), { contentType: "image/png" });
    await f.db.insert(schema.portalPostFiles).values({
      orgId: f.org.id,
      postId: post?.id ?? "",
      name: "post.png",
      contentType: "image/png",
      blobKey: "portal/post-1.png",
    });
    await f.db.insert(schema.portalCards).values({ orgId: f.org.id, client: "aurora", title: "Próximo post" });
    await requestReset(f.db, f.owner.id, f.org.id);
    expect(await resetWorkspace(resetDeps(), f.org.id)).toBe(true);
    expect(await count("portal_clients")).toBe(1);
    expect(await count("portal_client_links")).toBe(1);
    expect(await count("portal_posts")).toBe(0);
    expect(await count("portal_post_files")).toBe(0);
    expect(await count("portal_cards")).toBe(0);
    expect(await store.get("portal/post-1.png")).toBeNull();
  });

  test("the Doug team goes, so the onboarding makes one again; the separate operation stays", async () => {
    f = await setup({ rightHand: true });
    await f.db.execute(
      sql`insert into organization_settings (org_id) values (${f.org.id}::uuid) on conflict do nothing`,
    );
    await f.db
      .update(schema.organizationSettings)
      .set({
        dougTeam: { cardId: "c", agents: {}, rightHand: true } as never,
        separateOperation: true,
        keptNames: ["Aurora"],
        walletOff: ["jev"],
      })
      .where(eq(schema.organizationSettings.orgId, f.org.id));
    await requestReset(f.db, f.owner.id, f.org.id);
    expect(await resetWorkspace(resetDeps(), f.org.id)).toBe(true);
    const [settings] = await f.db
      .select()
      .from(schema.organizationSettings)
      .where(eq(schema.organizationSettings.orgId, f.org.id));
    expect([settings?.dougTeam, settings?.separateOperation, settings?.keptNames]).toEqual([null, true, ["Aurora"]]);
    // A setting: the Doug Wallet services switched off stay off (docs/adr/doug-0135-doug-wallet.md §9).
    expect(settings?.walletOff).toEqual(["jev"]);
  });

  test("an agent's copy in another workspace stays as it was", async () => {
    f = await setup();
    const { organization: second } = await createOrganization(f.db, f.owner.id, { name: "Second" });
    const skills = { db: f.db, blobs: f.artifactDeps.blobs };
    const carry = {
      connectors: { db: f.db, keyWrappers: [f.keyWrapper], publicUrl: "https://chat.example.com", oauthApps: {} },
      skills: () => skills,
    };
    const out = await carryOver(carry, f.owner.id, second.id, { agentIds: [f.agent.id] });
    const copyId = out.agents[0]?.id ?? "";
    await insertContextItem(f.db, {
      orgId: second.id,
      kind: "lesson",
      scopeType: "agent",
      scopeId: copyId,
      agentId: copyId,
      content: "Clients approve copy before design starts.",
      createdByKind: "person",
      createdById: f.owner.id,
    });
    const [before] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, copyId));
    await requestReset(f.db, f.owner.id, f.org.id);
    expect(await resetWorkspace(resetDeps(), f.org.id)).toBe(true);
    const [after] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, copyId));
    expect(after?.deletedAt).toBeNull();
    expect([after?.handle, after?.instructions, after?.model]).toEqual([
      before?.handle,
      before?.instructions,
      before?.model,
    ]);
    expect(await count("context_items", second.id)).toBe(1);
    // A group of one is no group: the copy is on its own now, and nothing syncs into it from the tombstone.
    expect(after?.twinId).toBeNull();
    const [gone] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    expect([gone?.deletedAt !== null, gone?.twinId]).toEqual([true, null]);
  });

  test("the month's house-voice sessions stay: a reset doesn't refill the voice's credits", async () => {
    f = await setup();
    await f.db
      .insert(schema.liveVoiceSessions)
      .values({ orgId: f.org.id, kind: "call", voice: "marin", engine: "house", credits: 40, endedAt: new Date() });
    await requestReset(f.db, f.owner.id, f.org.id);
    expect(await resetWorkspace(resetDeps(), f.org.id)).toBe(true);
    expect(await count("live_voice_sessions")).toBe(1);
  });
});
