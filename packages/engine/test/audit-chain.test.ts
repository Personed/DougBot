import { afterEach, describe, expect, test } from "bun:test";
import { and, asc, eq, schema, sql } from "@talos/db";
import {
  actingFor,
  aiIncidentsOf,
  allowAuditPurge,
  annotateAudit,
  annotateTwinLoop,
  asPersonRequest,
  asRunWork,
  auditAnnotations,
  auditSigningKey,
  byHand,
  cancelMailboxApprovals,
  chainBackfill,
  createLocalKeyWrapper,
  fileTwinLoopIncidents,
  recordAudit,
  runAutomatically,
  setWorkspaceApprovalsLevel,
  signCheckpoints,
  TWIN_LOOP_NOTE,
  twinLoopIncident,
  verifyAuditChain,
  withAuditOperation,
} from "../src";
import { type Fixture, SECRET, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

/** The 2026-11-17 cleanup's bulk operation, in the twin loop's test. */
const CLEANUP_OP = "0193a1b2-0000-7000-8000-000000000001";

const keyWrapper = createLocalKeyWrapper(SECRET);
const keys = { keyWrapper, keyWrappers: [keyWrapper] };

const change = (fx: Fixture, action: string, details: Record<string, unknown> = {}) =>
  recordAudit(fx.db, {
    orgId: fx.org.id,
    actor: { type: "person", id: fx.owner.id },
    action,
    target: { type: "organization", id: fx.org.id },
    details,
  });

const rowsOf = (fx: Fixture) =>
  fx.db.select().from(schema.auditLog).where(eq(schema.auditLog.orgId, fx.org.id)).orderBy(asc(schema.auditLog.seq));

describe("the chain", () => {
  test("every row takes the next place and the hash of the one before", async () => {
    f = await setup();
    for (let i = 0; i < 5; i++) await change(f, "test.change", { i, at: new Date(0), skip: undefined });
    const rows = await rowsOf(f);
    expect(rows.map((r) => r.seq)).toEqual(rows.map((_, i) => i + 1));
    for (let i = 1; i < rows.length; i++) expect(rows[i]?.prevHash).toBe(rows[i - 1]?.hash ?? "");
    const integrity = await verifyAuditChain(f.db, f.org.id);
    expect(integrity).toMatchObject({ ok: true, checked: rows.length, headSeq: rows.length, unchained: 0 });
  });

  test("rows written at once in one workspace never fork the chain", async () => {
    f = await setup();
    await Promise.all(Array.from({ length: 20 }, (_, i) => change(f, "test.parallel", { i })));
    const integrity = await verifyAuditChain(f.db, f.org.id);
    expect(integrity.ok).toBe(true);
  });

  test("the database refuses to change or delete a row", async () => {
    f = await setup();
    await change(f, "test.kept");
    const forge = async () =>
      await f.db.update(schema.auditLog).set({ action: "test.forged" }).where(eq(schema.auditLog.orgId, f.org.id));
    const erase = async () => await f.db.delete(schema.auditLog).where(eq(schema.auditLog.orgId, f.org.id));
    await expect(forge()).rejects.toThrow();
    await expect(erase()).rejects.toThrow();
  });

  test("a row changed under the trigger (a purge) breaks verification at its place", async () => {
    f = await setup();
    for (let i = 0; i < 4; i++) await change(f, "test.change", { i });
    const [third] = await f.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.seq, 3)));
    await f.db.transaction(async (tx) => {
      await allowAuditPurge(tx, "test");
      await tx
        .update(schema.auditLog)
        .set({ details: { i: 99 } })
        .where(eq(schema.auditLog.id, third?.id ?? ""));
    });
    expect((await verifyAuditChain(f.db, f.org.id)).firstBreak).toEqual({ seq: 3, why: "hash" });
  });

  test("a deleted row leaves a gap", async () => {
    f = await setup();
    for (let i = 0; i < 4; i++) await change(f, "test.change", { i });
    await f.db.transaction(async (tx) => {
      await allowAuditPurge(tx, "test");
      await tx.delete(schema.auditLog).where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.seq, 2)));
    });
    expect((await verifyAuditChain(f.db, f.org.id)).firstBreak).toEqual({ seq: 2, why: "missing" });
  });

  test("rows written before the chain are chained once, in id order, then said so", async () => {
    f = await setup();
    await f.db.transaction(async (tx) => {
      await allowAuditPurge(tx, "test");
      await tx.delete(schema.auditLog).where(eq(schema.auditLog.orgId, f.org.id));
    });
    await f.db.insert(schema.auditLog).values(
      [1, 2, 3].map((i) => ({
        orgId: f.org.id,
        actorType: "person",
        actorId: f.owner.id,
        action: "test.old",
        targetType: "organization",
        targetId: f.org.id,
        details: { i },
      })),
    );
    expect(await chainBackfill(f.db, f.org.id)).toBe(3);
    expect(await chainBackfill(f.db, f.org.id)).toBe(0);
    const rows = await rowsOf(f);
    expect(rows.map((r) => r.action)).toEqual(["test.old", "test.old", "test.old", "audit.chain_started"]);
    expect((await verifyAuditChain(f.db, f.org.id)).ok).toBe(true);
  });
});

describe("the boot's chaining behind the server", () => {
  test("rows written while older ones wait still make one chain, the older after them", async () => {
    f = await setup();
    // Older rows, written before the chain (as a server upgraded mid-trail has), and newer ones chained meanwhile.
    await f.db.insert(schema.auditLog).values(
      [1, 2, 3].map((i) => ({
        orgId: f.org.id,
        actorType: "person",
        actorId: f.owner.id,
        action: "test.old",
        targetType: "organization",
        targetId: f.org.id,
        details: { i },
      })),
    );
    const before = (await verifyAuditChain(f.db, f.org.id)).headSeq;
    // Concurrently: the backfill and new writes (both take the workspace's lock).
    await Promise.all([
      chainBackfill(f.db, f.org.id),
      change(f, "test.new", { i: 1 }),
      change(f, "test.new", { i: 2 }),
    ]);
    await change(f, "test.new", { i: 3 });
    const whole = await verifyAuditChain(f.db, f.org.id);
    expect(whole).toMatchObject({ ok: true, unchained: 0, fromSeq: 1 });
    expect(whole.headSeq).toBe(before + 6);
    expect(whole.checked).toBe(whole.headSeq);
  });

  test("a check walks the latest rows unless the whole chain is asked for", async () => {
    f = await setup();
    for (let i = 0; i < 6; i++) await change(f, "test.change", { i });
    const all = await verifyAuditChain(f.db, f.org.id);
    const recent = await verifyAuditChain(f.db, f.org.id, { recent: 3 });
    expect(recent).toMatchObject({ ok: true, checked: 3, fromSeq: all.headSeq - 2, headSeq: all.headSeq });
    // A change before the stretch is not seen by it, and is by the whole walk.
    await f.db.transaction(async (tx) => {
      await allowAuditPurge(tx, "test");
      await tx.delete(schema.auditLog).where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.seq, 2)));
    });
    expect((await verifyAuditChain(f.db, f.org.id, { recent: 3 })).ok).toBe(true);
    expect((await verifyAuditChain(f.db, f.org.id)).firstBreak).toEqual({ seq: 2, why: "missing" });
  });
});

describe("checkpoints", () => {
  test("the head is signed with the server's key and checked against the chain", async () => {
    f = await setup();
    await change(f, "test.change");
    const sent: unknown[] = [];
    const signed = await signCheckpoints(f.db, { keys, sink: { send: async (c) => void sent.push(c) } });
    expect(signed).toBeGreaterThan(0);
    expect(sent.length).toBe(signed);
    // Signed again only a day later.
    expect(await signCheckpoints(f.db, { keys })).toBe(0);
    const key = await auditSigningKey(f.db, keys);
    const integrity = await verifyAuditChain(f.db, f.org.id, {}, { publicKey: key.publicKey });
    expect(integrity.ok).toBe(true);
    expect(integrity.checkpoints.length).toBe(1);
    expect(integrity.checkpoints[0]?.ok).toBe(true);
    // The tail cut off: the checkpoint no longer finds its hash.
    await f.db.transaction(async (tx) => {
      await allowAuditPurge(tx, "test");
      await tx.delete(schema.auditLog).where(eq(schema.auditLog.orgId, f.org.id));
    });
    const after = await verifyAuditChain(f.db, f.org.id, {}, { publicKey: key.publicKey });
    expect(after.ok).toBe(false);
  });

  test("the key is made once", async () => {
    f = await setup();
    const [a, b] = await Promise.all([auditSigningKey(f.db, keys), auditSigningKey(f.db, keys)]);
    expect((await auditSigningKey(f.db, keys)).keyId).toBe(a.keyId);
    expect([a.keyId, b.keyId]).toContain((await auditSigningKey(f.db, keys)).keyId);
  });
});

describe("who acted", () => {
  test("inside automatic work a person can't be the actor; actingFor names the system on their behalf", async () => {
    f = await setup();
    const work = { cause: { type: "job" as const, id: "job-1" } };
    await expect(runAutomatically(work, () => change(f, "test.bad"))).rejects.toThrow(/actingFor/);
    await runAutomatically(work, () =>
      recordAudit(f.db, {
        orgId: f.org.id,
        ...actingFor(f.owner.id),
        action: "test.good",
        target: { type: "organization", id: f.org.id },
      }),
    );
    const [row] = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "test.good"));
    expect(row).toMatchObject({
      actorType: "system",
      onBehalfOfUserId: f.owner.id,
      cause: { type: "job", id: "job-1" },
    });
    // Outside it, the person.
    expect(actingFor(f.owner.id)).toEqual({ actor: { type: "person", id: f.owner.id } });
  });

  test("a routine's work names the routine", async () => {
    f = await setup();
    const work = { cause: { type: "routine" as const, id: "r1" }, actor: { type: "routine" as const, id: "r1" } };
    expect(runAutomatically(work, () => actingFor("u1"))).toEqual({
      actor: { type: "routine", id: "r1" },
      onBehalfOfUserId: "u1",
    });
  });

  test("by hand only in the person's own request: a job holding their id acts on their behalf", () => {
    const job = { cause: { type: "job" as const, id: "account.delete" } };
    const system = { actor: { type: "system" as const, id: null }, onBehalfOfUserId: "u1" };
    // A job cancelling with the deleted person's id (deleteAccount → cancelMailboxApprovals): never their own act.
    expect(runAutomatically(job, () => byHand("u1", () => actingFor("u1")))).toEqual(system);
    // A job run inline from a request is not that request.
    expect(asPersonRequest("u1", () => runAutomatically(job, () => byHand("u1", () => actingFor("u1"))))).toEqual(
      system,
    );
    // Their own request reaching automatic work: theirs.
    expect(runAutomatically(job, () => asPersonRequest("u1", () => byHand("u1", () => actingFor("u1"))))).toEqual({
      actor: { type: "person", id: "u1" },
    });
    // Someone else's request is no hand of theirs.
    expect(runAutomatically(job, () => asPersonRequest("u2", () => byHand("u1", () => actingFor("u1"))))).toEqual(
      system,
    );
  });

  test("an account's deletion job cancels its approvals as the system on the person's behalf", async () => {
    f = await setup();
    const [conn] = await f.db
      .insert(schema.connectorConnections)
      .values({
        orgId: f.org.id,
        connector: "gmail",
        label: "Gmail",
        toolPrefix: "gmail",
        serverUrl: "https://gmail.example.com/mcp",
        authType: "none",
        ownerUserId: f.owner.id,
      })
      .returning();
    await f.db.insert(schema.approvals).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: crypto.randomUUID(),
      toolUseId: "toolu_1",
      tool: "gmail_send",
      scope: "",
      params: {},
      actionHash: "hash",
      title: "Send",
      connectionId: conn!.id,
      requestedByUserId: f.owner.id,
      expiresAt: new Date(Date.now() + 3600_000),
    });
    await runAutomatically({ cause: { type: "job", id: "account.delete" } }, () =>
      f.db.transaction((tx) => cancelMailboxApprovals(tx, f.org.id, f.owner.id, f.owner.id)),
    );
    const [row] = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "approval.canceled"));
    expect(row).toMatchObject({ actorType: "system", onBehalfOfUserId: f.owner.id });
  });
});

test("a run's rows name its agent, a routine's run its routine, on the person's behalf", async () => {
  f = await setup();
  const run = async () => {
    const [row] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: crypto.randomUUID(),
        triggerMessageId: crypto.randomUUID(),
        trigger: "mention",
        hop: 1,
      })
      .returning();
    return row!.id;
  };
  const job = { cause: { type: "job" as const, id: "j1" } };
  const plain = await run();
  expect(await runAutomatically(job, () => asRunWork(f.db, plain, async () => actingFor(f.owner.id)))).toEqual({
    actor: { type: "agent", id: f.agent.id },
    onBehalfOfUserId: f.owner.id,
  });
  const [routine] = await f.db
    .insert(schema.routines)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      name: "Ronda",
      prompt: "Olhe.",
      target: { type: "channel", channelId: f.general.id },
      triggerType: "schedule",
      timezone: "UTC",
      createdByUserId: f.owner.id,
    })
    .returning();
  const background = await run();
  await f.db
    .insert(schema.routineRuns)
    .values({ orgId: f.org.id, routineId: routine!.id, at: new Date(), trigger: "schedule", agentRunId: background });
  expect(await runAutomatically(job, () => asRunWork(f.db, background, async () => actingFor(null)))).toEqual({
    actor: { type: "routine", id: routine!.id },
    onBehalfOfUserId: null,
  });
  // Executed inline, outside automatic work: as it is.
  expect(await asRunWork(f.db, plain, async () => actingFor(f.owner.id))).toEqual({
    actor: { type: "person", id: f.owner.id },
  });
});

describe("operations and annotations", () => {
  test("rows inside an operation carry its id and one row says what it was", async () => {
    f = await setup();
    await f.db.transaction((tx) =>
      withAuditOperation(
        tx,
        { orgId: f.org.id, kind: "duplicate_cleanup", summary: "removed 3 duplicate copies" },
        async () => {
          for (let i = 0; i < 3; i++)
            await recordAudit(tx, {
              orgId: f.org.id,
              actor: { type: "system", id: null },
              action: "connector.disconnected",
              target: { type: "connector", id: `c${i}` },
            });
        },
      ),
    );
    const rows = await f.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, f.org.id), sql`${schema.auditLog.operationId} is not null`));
    expect(rows.length).toBe(4);
    const head = rows.find((r) => r.action === "audit.operation");
    expect(head?.details).toMatchObject({ kind: "duplicate_cleanup", count: 3 });
    expect(new Set(rows.map((r) => r.operationId)).size).toBe(1);
  });

  test("a workspace's approvals level for every agent is one operation, a row on each agent", async () => {
    f = await setup();
    await setWorkspaceApprovalsLevel(f.db, f.owner.id, f.org.id, "always", { everyAgent: true });
    const rows = await f.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.action, "agent.updated")));
    expect(rows.length).toBeGreaterThan(0);
    const ops = new Set(rows.map((r) => r.operationId));
    expect(ops.size).toBe(1);
    const [op] = await f.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.action, "audit.operation"), eq(schema.auditLog.targetId, [...ops][0] ?? "")));
    expect(op?.details).toMatchObject({ kind: "bulk_change", count: rows.length });
    expect(op).toMatchObject({ actorType: "person", actorId: f.owner.id });
  });

  test("an annotation covers its rows and is written once per key", async () => {
    f = await setup();
    await change(f, "test.a");
    const [a] = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "test.a"));
    const input = {
      orgId: f.org.id,
      actor: { type: "system" as const, id: null },
      note: "fixed",
      rows: { fromId: a?.id ?? "", toId: a?.id ?? "" },
      key: "k",
    };
    expect(await annotateAudit(f.db, input)).toBe(true);
    expect(await annotateAudit(f.db, input)).toBe(false);
    expect((await auditAnnotations(f.db, f.org.id)).map((n) => n.note)).toEqual(["fixed"]);
  });

  test("the 2026-11-17 twin loop: annotated once, filed as an incident", async () => {
    f = await setup();
    const at = (iso: string) => new Date(iso);
    await f.db.insert(schema.auditLog).values([
      {
        orgId: f.org.id,
        actorType: "person",
        actorId: f.owner.id,
        action: "connector.carried",
        targetType: "connector",
        targetId: "x",
        createdAt: at("2026-11-14T10:00:00Z"),
      },
      {
        orgId: f.org.id,
        actorType: "system",
        actorId: null,
        action: "connector.disconnected",
        targetType: "connector",
        targetId: "x",
        details: { reason: "duplicate copy from the carry loop (Epidemic Sound 2)" },
        operationId: CLEANUP_OP,
        createdAt: at("2026-11-17T12:00:00Z"),
      },
    ]);
    await chainBackfill(f.db, f.org.id);
    expect(await annotateTwinLoop(f.db)).toBe(1);
    expect(await annotateTwinLoop(f.db)).toBe(0);
    const notes = await auditAnnotations(f.db, f.org.id);
    expect(notes.length).toBe(2);
    expect(notes[0]?.note).toBe(TWIN_LOOP_NOTE);
    const incident = await twinLoopIncident(f.db, f.org.id);
    expect(incident?.rows.map((r) => r.count)).toEqual([1, 1]);

    // The boot step after the annotation (`apps/server/src/start.ts`): filed once in part 2's register, linked to the
    // two annotations and to the cleanup's operation, never to the loop's rows one by one.
    expect(await fileTwinLoopIncidents(f.db)).toBe(1);
    expect(await fileTwinLoopIncidents(f.db)).toBe(0);
    const register = await aiIncidentsOf(f.db, f.org.id);
    expect(register).toHaveLength(1);
    const [filed] = register;
    expect(filed).toMatchObject({ title: incident?.title, severity: "high", status: "closed", system: true });
    expect(filed?.cause).toStartWith("From 2026-11-12 to 2026-11-18 (UTC).");
    expect(filed?.cause).toContain("It wrote 2 audit rows in this workspace");
    expect(filed?.links.flatMap((l) => l.auditId ?? []).sort()).toEqual(notes.map((n) => n.id).sort());
    expect(filed?.links.flatMap((l) => l.operationId ?? [])).toEqual([CLEANUP_OP]);
    expect((await verifyAuditChain(f.db, f.org.id)).ok).toBe(true);
  });
});
