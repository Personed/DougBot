import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, isNull, schema } from "@talos/db";
import {
  applyMemoryReview,
  bumpMemoryReviewEpoch,
  ESSENTIAL_MEMORY_BUDGET_CHARS,
  MEMORY_ITEM_LIMIT,
  parseMemoryReviewOutput,
  redactForReview,
  revisionKeepsSkill,
  selectReviewedMemories,
  writerCanRevise,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

async function seedMemory(fixture: Fixture, overrides: Partial<typeof schema.contextItems.$inferInsert> = {}) {
  const [row] = await fixture.db
    .insert(schema.contextItems)
    .values({
      orgId: fixture.org.id,
      kind: "fact",
      scopeType: "agent",
      scopeId: fixture.agent.id,
      agentId: fixture.agent.id,
      subjectKey: "k",
      title: "",
      content: "Default memory",
      inclusion: "searchable",
      userControlled: false,
      createdByKind: "job",
      ...overrides,
    })
    .returning();
  if (!row) throw new Error("memory seed failed");
  return row;
}

describe("memory review prompts, guards, and atomic apply", () => {
  test("protects person-written, userControlled, rule, concurrently modified, unseen, and redacted items", async () => {
    f = await setup();
    const personItem = await seedMemory(f, { content: "Manual fact", createdByKind: "person" });
    const controlledItem = await seedMemory(f, { content: "Pinned choice", userControlled: true });
    const ruleItem = await seedMemory(f, { content: "Always reply in pt-BR", kind: "rule" });
    const concurrentItem = await seedMemory(f, { content: "Will change" });
    const unseenItem = await seedMemory(f, { content: "Not shown in snapshot" });
    const secretItem = await seedMemory(f, { content: "Old token sk-ant-secretvalue1234567890" });
    const editableItem = await seedMemory(f, { content: "Editable fact" });

    const readAt = new Date();
    // Simulate concurrent human edit after snapshot readAt.
    await f.db
      .update(schema.contextItems)
      .set({ content: "Edited concurrently", updatedAt: new Date(readAt.getTime() + 5_000) })
      .where(eq(schema.contextItems.id, concurrentItem.id));

    const shownIds = new Set([
      personItem.id,
      controlledItem.id,
      ruleItem.id,
      concurrentItem.id,
      secretItem.id,
      editableItem.id,
    ]);

    const res = await applyMemoryReview(
      { db: f.db, judge: f.context.judge },
      {
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        epoch: 0,
        readAt,
        shownIds,
        isRightHand: false,
        dmPersonId: null,
        trust: "high",
        sourceIds: [],
      },
      [
        { type: "forget", memoryId: personItem.id },
        { type: "update", memoryId: controlledItem.id, text: "Overwritten" },
        { type: "forget", memoryId: ruleItem.id },
        { type: "update", memoryId: concurrentItem.id, text: "Stale write" },
        { type: "forget", memoryId: unseenItem.id },
        { type: "update", memoryId: secretItem.id, text: "Cleaned" },
        { type: "update", memoryId: editableItem.id, text: "Updated editable fact", inclusion: "essential" },
        { type: "add", text: "Leaks token ghp_abcdefghijklmnopqrstuvwxyz1234", inclusion: "searchable" },
        { type: "add", text: "Project deploys on Fridays", inclusion: "searchable", kind: "fact" },
        { type: "add", text: "Prefers concise bullet lists", inclusion: "essential", kind: "preference" },
      ],
    );

    expect(res.abortedByEpoch).toBe(false);
    const byReason = res.changes.filter((c) => c.action === "not_changed").map((c) => c.reason);
    expect(byReason).toContain("person_written");
    expect(byReason).toContain("user_controlled");
    expect(byReason).toContain("rule");
    expect(byReason).toContain("changed_since_read");
    expect(byReason).toContain("redacted_content");

    // Protected & unseen rows remain active and untouched.
    const rows = await f.db
      .select()
      .from(schema.contextItems)
      .where(and(eq(schema.contextItems.orgId, f.org.id), eq(schema.contextItems.status, "active")));
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(personItem.id)?.content).toBe("Manual fact");
    expect(byId.get(controlledItem.id)?.content).toBe("Pinned choice");
    expect(byId.get(ruleItem.id)?.content).toBe("Always reply in pt-BR");
    expect(byId.get(concurrentItem.id)?.content).toBe("Edited concurrently");
    expect(byId.get(unseenItem.id)?.content).toBe("Not shown in snapshot");
    expect(byId.get(secretItem.id)?.content).toBe("Old token sk-ant-secretvalue1234567890");
    expect(byId.get(editableItem.id)?.content).toBe("Updated editable fact");
    expect(byId.get(editableItem.id)?.inclusion).toBe("essential");

    // New items respect twins reach: fact -> "here", preference -> null; secret add rejected.
    const factAdded = rows.find((r) => r.content === "Project deploys on Fridays");
    const prefAdded = rows.find((r) => r.content === "Prefers concise bullet lists");
    expect(factAdded?.reach).toBe("here");
    expect(prefAdded?.reach).toBeNull();
    expect(rows.some((r) => r.content.includes("ghp_"))).toBe(false);
  });

  test("aborts all writes atomically if memory_review_epoch changed during review", async () => {
    f = await setup();
    const item = await seedMemory(f, { content: "Keep me" });
    const readAt = new Date(Date.now() + 1_000);
    await bumpMemoryReviewEpoch(f.db, f.org.id, f.agent.id);

    const res = await applyMemoryReview(
      { db: f.db, judge: f.context.judge },
      {
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        epoch: 0,
        readAt,
        shownIds: new Set([item.id]),
        isRightHand: false,
        dmPersonId: null,
        trust: "high",
        sourceIds: [],
      },
      [
        { type: "forget", memoryId: item.id },
        { type: "add", text: "Should not be inserted", inclusion: "searchable" },
      ],
    );

    expect(res.abortedByEpoch).toBe(true);
    expect(res.changes).toEqual([]);
    const active = await f.db
      .select()
      .from(schema.contextItems)
      .where(and(eq(schema.contextItems.orgId, f.org.id), eq(schema.contextItems.status, "active")));
    expect(active).toHaveLength(1);
    expect(active[0]?.id).toBe(item.id);
  });

  test("enforces essential 8 KB budget, 200-item cap (forget frees room for add), and Right Hand DM isolation", async () => {
    f = await setup();
    // Fill essential budget near 8,000 chars.
    await seedMemory(f, { content: "a".repeat(ESSENTIAL_MEMORY_BUDGET_CHARS - 10), inclusion: "essential" });

    const res = await applyMemoryReview(
      { db: f.db, judge: f.context.judge },
      {
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        epoch: 0,
        readAt: new Date(Date.now() + 1_000),
        shownIds: new Set(),
        isRightHand: true,
        dmPersonId: f.owner.id,
        trust: "high",
        sourceIds: [],
      },
      [{ type: "add", text: "Private DM fact for Ana only", inclusion: "essential", kind: "fact" }],
    );

    expect(res.changes).toHaveLength(1);
    const [saved] = await f.db
      .select()
      .from(schema.contextItems)
      .where(
        and(eq(schema.contextItems.orgId, f.org.id), eq(schema.contextItems.content, "Private DM fact for Ana only")),
      );
    // Right Hand DM isolation: person-scoped, restricted to DM channel, reach "here".
    expect(saved?.scopeType).toBe("person");
    expect(saved?.scopeId).toBe(f.owner.id);
    expect(saved?.channelIds).toEqual([f.general.id]);
    expect(saved?.reach).toBe("here");

    // Non-Right Hand essential budget demotion check:
    const demoted = await applyMemoryReview(
      { db: f.db, judge: f.context.judge },
      {
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        epoch: 0,
        readAt: new Date(Date.now() + 1_000),
        shownIds: new Set(),
        isRightHand: false,
        dmPersonId: null,
        trust: "high",
        sourceIds: [],
      },
      [{ type: "add", text: "Too large for remaining 10 essential chars", inclusion: "essential" }],
    );
    expect(demoted.changes[0]?.inclusion).toBe("searchable");

    // 200 active item cap: seed up to 200, verify forget makes room for add.
    const current = await f.db
      .select({ id: schema.contextItems.id })
      .from(schema.contextItems)
      .where(
        and(
          eq(schema.contextItems.orgId, f.org.id),
          eq(schema.contextItems.agentId, f.agent.id),
          eq(schema.contextItems.status, "active"),
          isNull(schema.contextItems.supersededBy),
        ),
      );
    // Exclude the person-scoped row when counting agent-scoped active items.
    const toInsert = MEMORY_ITEM_LIMIT - (current.length - 1);
    const seededIds: string[] = [];
    for (let i = 0; i < toInsert; i++) {
      const row = await seedMemory(f, { content: `Bulk item ${i}` });
      seededIds.push(row.id);
    }
    const capped = await applyMemoryReview(
      { db: f.db, judge: f.context.judge },
      {
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        epoch: 0,
        readAt: new Date(Date.now() + 1_000),
        shownIds: new Set([seededIds[0]!]),
        isRightHand: false,
        dmPersonId: null,
        trust: "high",
        sourceIds: [],
      },
      [
        { type: "forget", memoryId: seededIds[0]! },
        { type: "add", text: "Fits after forget", inclusion: "searchable" },
        { type: "add", text: "Exceeds 200 cap", inclusion: "searchable" },
      ],
    );
    expect(capped.changes.map((c) => `${c.action}:${c.text}`)).toEqual([
      "forgotten:Bulk item 0",
      "added:Fits after forget",
    ]);
  });

  test("multilingual pt-BR overlap ranking, revisionKeepsSkill accent guard, and resilient JSON parsing", () => {
    const now = new Date();
    const older = new Date(now.getTime() - 10_000);
    const { shown, notShown } = selectReviewedMemories(
      [
        {
          id: "1",
          text: "Configuração do relatório financeiro",
          kind: "fact",
          inclusion: "searchable",
          origin: "auto",
          userControlled: false,
          updatedAt: older,
        },
        {
          id: "2",
          text: "Outro assunto qualquer sem relação",
          kind: "fact",
          inclusion: "searchable",
          origin: "auto",
          userControlled: false,
          updatedAt: now,
        },
        {
          id: "3",
          text: "Memória essencial sempre visível",
          kind: "fact",
          inclusion: "essential",
          origin: "auto",
          userControlled: false,
          updatedAt: older,
        },
      ],
      [{ id: "m1", author: "user", text: "Preciso ajustar a configuracao do relatorio hoje", createdAt: now }],
      45,
    );
    expect(shown.map((s) => s.id)).toEqual(["1", "3"]);
    expect(notShown).toBe(1);

    // pt-BR skill losing >10 accented letters (e.g. translated or stripped) is rejected.
    const ptBefore =
      "1. Conferir a configuração da operação, validação, atualização, produção, aprovação, publicação, revisão, coleção, proteção, solução, função, direção, versão e atenção antes da emissão do relatório.";
    const translated =
      "1. Check the operation config, validation, update, production, approval, publication, review, collection, protection, solution, function, direction, version and attention before issuing the report.";
    expect(revisionKeepsSkill(ptBefore, translated)).toBe(false);
    expect(revisionKeepsSkill(ptBefore, `${ptBefore}\n2. Enviar notificação.`)).toBe(true);
    expect(writerCanRevise("x".repeat(10_000))).toBe(true);
    expect(writerCanRevise("x".repeat(10_001))).toBe(false);

    // Invalid skill suggestion is discarded without losing valid memory operations.
    const parsed = parseMemoryReviewOutput(
      '```json\n{"skill":{"action":"invalid"},"operations":[{"type":"add","text":"Usa bun test","inclusion":"searchable"}]}\n```',
    );
    expect(parsed?.operations).toEqual([{ type: "add", text: "Usa bun test", inclusion: "searchable" }]);
    expect(parsed?.skill).toBeNull();

    // Redaction masks credentials cleanly.
    expect(redactForReview("Use key sk-ant-secretvalue1234567890")).not.toContain("sk-ant-secretvalue");
  });
});
