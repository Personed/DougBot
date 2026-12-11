import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  addContextItemByPerson,
  changedText,
  editContextItem,
  insertContextItem,
  proposeFromItem,
  retrieveForRun,
  setMemoryReviewSettings,
  withStructuredRule,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

describe("structured instruction edits, end of ## Learned, and essential recall", () => {
  test("withStructuredRule and changedText place rules in place without ever creating ## Learned", () => {
    const base = ["# Estilo", "- Responda em português.", "", "## Entregas", "- Sempre incluir links."].join("\n");

    // Matching existing section (accent-insensitive).
    const underExisting = changedText(base, "Evite jargões técnicos.", undefined, "Entregas");
    expect(underExisting).toContain("## Entregas\n- Sempre incluir links.\n- Evite jargões técnicos.");
    expect(underExisting).not.toContain("## Learned");

    // New named section creates a clean heading.
    const newSection = changedText(base, "Use tabelas curtas.", undefined, "Relatórios");
    expect(newSection).toContain("## Relatórios\n- Use tabelas curtas.");
    expect(newSection).not.toContain("## Learned");

    // Explicit "Learned" section is refused and never creates ## Learned.
    const noLearned = withStructuredRule(base, "Nunca usar jargão.", "Learned");
    expect(noLearned).not.toContain("## Learned");
    expect(noLearned).toContain("- Nunca usar jargão.");

    // Exact replacement and removal still work.
    const replaced = changedText(base, "- Sempre incluir links e resumo.", "- Sempre incluir links.");
    expect(replaced).toContain("- Sempre incluir links e resumo.");
    const removed = changedText(base, "", "- Sempre incluir links.");
    expect(removed).not.toContain("Sempre incluir links");
  });

  test("proposeFromItem is disabled when memory_review_interval > 0", async () => {
    f = await setup();
    await setMemoryReviewSettings(f.db, f.owner.id, f.org.id, { interval: 20, skillLearning: "automatic" });
    const item = await insertContextItem(f.db, {
      orgId: f.org.id,
      kind: "preference",
      scopeType: "agent",
      scopeId: f.agent.id,
      agentId: f.agent.id,
      content: "Sempre entregar resumo executivo primeiro.",
      trust: "high",
      evidence: [{ type: "human", ref: f.owner.id, at: new Date().toISOString() }],
      confidence: 0.95,
      createdByKind: "job",
    });
    await f.db
      .update(schema.contextItems)
      .set({ recurrence: 3, relevance: 0.9 })
      .where(eq(schema.contextItems.id, item.id));
    const [fresh] = await f.db.select().from(schema.contextItems).where(eq(schema.contextItems.id, item.id));
    expect(await proposeFromItem({ db: f.db }, fresh!)).toBeNull();
  });

  test("retrieveForRun with reviewActive injects full essential memories without 240-char truncation or holdout", async () => {
    f = await setup();
    const longEssential = `Contexto essencial do projeto: ${"detalhe importante ".repeat(20)}fim.`;
    expect(longEssential.length).toBeGreaterThan(300);

    const essentialItem = await insertContextItem(f.db, {
      orgId: f.org.id,
      kind: "fact",
      scopeType: "agent",
      scopeId: f.agent.id,
      agentId: f.agent.id,
      content: longEssential,
      inclusion: "essential",
      createdByKind: "job",
    });
    const searchableItem = await insertContextItem(f.db, {
      orgId: f.org.id,
      kind: "fact",
      scopeType: "agent",
      scopeId: f.agent.id,
      agentId: f.agent.id,
      content: "Fato pesquisável sobre faturamento trimestral que não bate com a pergunta atual.",
      inclusion: "searchable",
      createdByKind: "job",
    });

    const res = await retrieveForRun(f.context, {
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      text: "olá tudo bem",
      reviewActive: true,
      withOwn: false,
    });

    expect(res.itemIds).toContain(essentialItem.id);
    // Essential memory is injected whole without the 240-char "[more with expand]" truncation.
    expect(res.text).toContain(longEssential);
    expect(res.text).not.toContain("[more with expand]");
    // Unrelated searchable memory stays out of core injection.
    expect(res.itemIds).not.toContain(searchableItem.id);
  });

  test("human additions and inclusion/pin edits mark userControlled = true", async () => {
    f = await setup();
    const added = await addContextItemByPerson(f.db, f.owner.id, f.org.id, {
      kind: "fact",
      agentId: f.agent.id,
      content: "Fato escrito por pessoa",
      inclusion: "essential",
    });
    expect(added.userControlled).toBe(true);
    expect(added.inclusion).toBe("essential");

    const autoItem = await insertContextItem(f.db, {
      orgId: f.org.id,
      kind: "fact",
      scopeType: "agent",
      scopeId: f.agent.id,
      agentId: f.agent.id,
      content: "Fato automático",
      inclusion: "searchable",
      createdByKind: "job",
    });
    expect(autoItem.userControlled).toBe(false);

    const toggled = await editContextItem(f.db, f.owner.id, f.org.id, autoItem.id, { inclusion: "essential" });
    expect(toggled.inclusion).toBe("essential");
    expect(toggled.userControlled).toBe(true);
  });
});
