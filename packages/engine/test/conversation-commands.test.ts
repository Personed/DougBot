import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, isNull, schema } from "@talos/db";
import { compactConversationNow, getConversationContextStatus, postPersonMessage, startSession } from "../src";
import { addUser, type Fixture, setup } from "./fixtures";

let f: Fixture | undefined;

afterEach(async () => {
  await f?.close();
  f = undefined;
});

describe("conversation /context and /compact commands", () => {
  test("rejects non-members and returns nothing_to_compact with fewer than two messages", async () => {
    f = await setup();
    const outsider = await addUser(f.db, "outsider");

    await expect(getConversationContextStatus(f.db, outsider.id, f.org.id, f.general.id)).rejects.toThrow();
    await expect(
      compactConversationNow({ db: f.db, context: f.context }, outsider.id, f.org.id, f.general.id),
    ).rejects.toThrow();

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "only one message",
    });

    const res = await compactConversationNow({ db: f.db, context: f.context }, f.owner.id, f.org.id, f.general.id);
    expect(res.mode).toBe("nothing_to_compact");
    expect(res.messageCount).toBe(1);
    expect(res.summaryId).toBeNull();
  });

  test("summarizes API-brain channel messages without hiding visible channel history", async () => {
    f = await setup();
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "First message in channel",
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "Second message in channel",
    });

    const compactRes = await compactConversationNow(
      { db: f.db, context: f.context },
      f.owner.id,
      f.org.id,
      f.general.id,
    );
    expect(compactRes.mode).toBe("summarized");
    expect(compactRes.summaryId).toBeTruthy();
    expect(compactRes.messageCount).toBe(2);

    const status = await getConversationContextStatus(f.db, f.owner.id, f.org.id, f.general.id);
    expect(status.conversation.messageCount).toBe(2);
    if (!compactRes.summaryId) throw new Error("expected summaryId");
    expect(status.conversation.summary?.id).toBe(compactRes.summaryId);

    const visible = await f.db
      .select({ id: schema.messages.id })
      .from(schema.messages)
      .where(and(eq(schema.messages.channelId, f.general.id), isNull(schema.messages.deletedAt)));
    expect(visible.length).toBe(2);
  });

  test("summarizes thread with custom instructions and surfaces summary in thread context status", async () => {
    f = await setup();
    const root = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "Thread root question",
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "Follow-up reply with migration details",
      threadId: root.id,
    });

    const res = await compactConversationNow({ db: f.db, context: f.context }, f.owner.id, f.org.id, f.general.id, {
      threadId: root.id,
      instructions: "focus on Postgres migrations",
    });
    expect(res.mode).toBe("summarized");
    expect(res.instructions).toBe("focus on Postgres migrations");
    expect(res.summaryId).toBeTruthy();

    const status = await getConversationContextStatus(f.db, f.owner.id, f.org.id, f.general.id, {
      threadId: root.id,
    });
    expect(status.threadId).toBe(root.id);
    if (!res.summaryId) throw new Error("expected summaryId");
    expect(status.conversation.summary?.id).toBe(res.summaryId);
  });

  test("schedules manual compaction + instructions on active computer brain session and reports occupancy", async () => {
    f = await setup();
    await f.db
      .update(schema.agents)
      .set({ brain: "claude_code", autoCompact: false, contextTokens: 200_000 })
      .where(eq(schema.agents.id, f.agent.id));

    const sessionId = `bs-${crypto.randomUUID()}`;
    await f.db.insert(schema.brainSessions).values({
      id: sessionId,
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: null,
      provider: "claude_code",
      lastUsedTokens: 120_000,
      contextWindow: 200_000,
      compactionPending: false,
      compactionInstructions: null,
      compactionStoppedReason: null,
      ineffectiveCompactions: 0,
      failedCompactions: 0,
    });

    const before = await getConversationContextStatus(f.db, f.owner.id, f.org.id, f.general.id);
    expect(before.agent?.autoCompact).toBe(false);
    expect(before.agent?.contextTokens).toBe(200_000);
    expect(before.session?.id).toBe(sessionId);
    expect(before.session?.percent).toBe(60);
    expect(before.session?.compactionPending).toBe(false);

    const scheduled = await compactConversationNow(
      { db: f.db, context: f.context },
      f.owner.id,
      f.org.id,
      f.general.id,
      { instructions: "preserve stacktraces" },
    );
    expect(scheduled.mode).toBe("scheduled");
    expect(scheduled.sessionId).toBe(sessionId);
    expect(scheduled.provider).toBe("claude_code");
    expect(scheduled.instructions).toBe("preserve stacktraces");

    const after = await getConversationContextStatus(f.db, f.owner.id, f.org.id, f.general.id);
    expect(after.session?.compactionPending).toBe(true);
    expect(after.session?.compactionInstructions).toBe("preserve stacktraces");
  });

  test("startSession (/new) zeroes /context metrics and makes /compact treat the fresh session as empty", async () => {
    f = await setup();
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "Old session message one",
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "Old session message two",
    });
    const oldCompact = await compactConversationNow(
      { db: f.db, context: f.context },
      f.owner.id,
      f.org.id,
      f.general.id,
    );
    expect(oldCompact.mode).toBe("summarized");

    await f.db.update(schema.agents).set({ brain: "claude_code" }).where(eq(schema.agents.id, f.agent.id));
    await f.db.insert(schema.brainSessions).values({
      id: `bs-${crypto.randomUUID()}`,
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: null,
      provider: "claude_code",
      lastUsedTokens: 90_000,
      contextWindow: 200_000,
      compactionPending: false,
      compactionInstructions: null,
      compactionStoppedReason: null,
      ineffectiveCompactions: 0,
      failedCompactions: 0,
      updatedAt: new Date(Date.now() - 10_000),
    });

    await Bun.sleep(5);
    await startSession(f.db, f.owner.id, f.org.id, f.general.id);

    const status = await getConversationContextStatus(f.db, f.owner.id, f.org.id, f.general.id);
    expect(status.conversation.messageCount).toBe(0);
    expect(status.conversation.summary).toBeNull();
    expect(status.session).toBeNull();

    const freshCompact = await compactConversationNow(
      { db: f.db, context: f.context },
      f.owner.id,
      f.org.id,
      f.general.id,
    );
    expect(freshCompact.mode).toBe("nothing_to_compact");
  });
});
