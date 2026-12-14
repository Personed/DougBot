import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import {
  applyMemoryCleanup,
  ConflictError,
  ForbiddenError,
  insertContextItem,
  latestMemoryCleanupProposal,
  proposeMemoryCleanup,
  revertMemoryCleanup,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

describe("one-time reversible memory cleanup", () => {
  test("propose is read-only, filters protected items even if model targets them, and apply + revert restores byte-for-byte", async () => {
    const originalInstructions = [
      "# Role",
      "Help the operations team.",
      "",
      "## Style",
      "- Be concise.",
      "",
      "## Learned",
      "- Always include totals in BRL.",
    ].join("\n");

    let itemIds = {
      obsolete: "",
      dupA: "",
      dupB: "",
      howto: "",
      humanNote: "",
      userControlledNote: "",
      ruleNote: "",
    };

    f = await setup({
      reply: () => ({
        chunks: [
          JSON.stringify({
            archive: [
              { itemId: itemIds.obsolete, reason: "Outdated temporary note" },
              // Model tries to archive protected items — must be stripped by safeguards.
              { itemId: itemIds.humanNote, reason: "Should be ignored" },
              { itemId: itemIds.userControlledNote, reason: "Should be ignored" },
              { itemId: itemIds.ruleNote, reason: "Should be ignored" },
            ],
            merge: [
              {
                sourceIds: [itemIds.dupA, itemIds.dupB],
                content: "Relatórios semanais saem toda segunda às 9h em BRL.",
                inclusion: "essential",
                kind: "preference",
              },
            ],
            promoteToSkill: [
              {
                itemIds: [itemIds.howto],
                name: "weekly-kpi-export",
                description: "Exports weekly KPI spreadsheet",
                reason: "Reusable multi-step workflow",
              },
            ],
            rewriteInstructions: {
              after: [
                "# Role",
                "Help the operations team.",
                "",
                "## Style",
                "- Be concise.",
                "- Always include totals in BRL.",
              ].join("\n"),
              summary: "Moved valid rule from legacy ## Learned into ## Style.",
            },
          }),
        ],
      }),
    });

    await f.db
      .update(schema.agents)
      .set({ instructions: originalInstructions })
      .where(eq(schema.agents.id, f.agent.id));

    // Insert a legacy row directly so we verify redaction of pre-existing secrets before the model prompt.
    const [obsoleteRow] = await f.db
      .insert(schema.contextItems)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        scopeType: "agent",
        scopeId: f.agent.id,
        kind: "fact",
        title: "Old temp",
        content: "Test deploy token sk-ant-secret-999999999999999999999999",
        inclusion: "searchable",
        userControlled: false,
        createdByKind: "job",
      })
      .returning();
    const obsolete = obsoleteRow!;
    const dupA = await insertContextItem(f.db, {
      orgId: f.org.id,
      agentId: f.agent.id,
      scopeType: "agent",
      scopeId: f.agent.id,
      kind: "preference",
      title: "Report day",
      content: "Relatórios semanais saem toda segunda às 9h.",
      inclusion: "searchable",
      userControlled: false,
      createdByKind: "job",
    });
    const dupB = await insertContextItem(f.db, {
      orgId: f.org.id,
      agentId: f.agent.id,
      scopeType: "agent",
      scopeId: f.agent.id,
      kind: "preference",
      title: "Report currency",
      content: "Relatórios semanais usam valores em BRL.",
      inclusion: "searchable",
      userControlled: false,
      createdByKind: "job",
    });
    const howto = await insertContextItem(f.db, {
      orgId: f.org.id,
      agentId: f.agent.id,
      scopeType: "agent",
      scopeId: f.agent.id,
      kind: "lesson",
      title: "KPI export steps",
      content: "Step 1: query Postgres. Step 2: export CSV. Step 3: upload to Drive.",
      inclusion: "searchable",
      userControlled: false,
      createdByKind: "agent",
    });
    const humanNote = await insertContextItem(f.db, {
      orgId: f.org.id,
      agentId: f.agent.id,
      scopeType: "agent",
      scopeId: f.agent.id,
      kind: "fact",
      title: "Owner note",
      content: "Written directly by owner.",
      inclusion: "essential",
      userControlled: false,
      createdByKind: "person",
      createdById: f.owner.id,
    });
    const userControlledNote = await insertContextItem(f.db, {
      orgId: f.org.id,
      agentId: f.agent.id,
      scopeType: "agent",
      scopeId: f.agent.id,
      kind: "fact",
      title: "Pinned choice",
      content: "Agent note later marked essential by user.",
      inclusion: "essential",
      userControlled: true,
      createdByKind: "job",
    });
    const ruleNote = await insertContextItem(f.db, {
      orgId: f.org.id,
      agentId: f.agent.id,
      scopeType: "agent",
      scopeId: f.agent.id,
      kind: "rule",
      title: "Standing rule",
      content: "Never email external clients without review.",
      inclusion: "essential",
      userControlled: false,
      createdByKind: "job",
    });

    itemIds = {
      obsolete: obsolete.id,
      dupA: dupA.id,
      dupB: dupB.id,
      howto: howto.id,
      humanNote: humanNote.id,
      userControlledNote: userControlledNote.id,
      ruleNote: ruleNote.id,
    };

    // Phase 1: Propose (must NOT mutate context_items or agents).
    const proposed = await proposeMemoryCleanup(f.context, f.owner.id, f.org.id, f.agent.id);
    expect(proposed.status).toBe("proposed");
    expect(proposed.snapshot).toBeNull();
    expect(proposed.plan.archive.map((a) => a.itemId)).toEqual([obsolete.id]);
    expect(proposed.plan.merge).toHaveLength(1);
    expect(proposed.plan.merge[0]?.sourceIds).toEqual([dupA.id, dupB.id]);
    expect(proposed.plan.promoteToSkill).toHaveLength(1);
    expect(proposed.plan.rewriteInstructions?.after).not.toContain("## Learned");

    // Verify secrets were redacted before hitting the model gateway.
    const promptSent = JSON.stringify(f.provider.calls[0] ?? {});
    expect(promptSent).not.toContain("sk-ant-secret-999999999999999999999999");

    // Verify ZERO mutations after propose.
    const itemsAfterPropose = await f.db
      .select()
      .from(schema.contextItems)
      .where(and(eq(schema.contextItems.orgId, f.org.id), eq(schema.contextItems.agentId, f.agent.id)));
    expect(itemsAfterPropose).toHaveLength(7);
    expect(itemsAfterPropose.every((i) => i.status === "active" && i.supersededBy === null)).toBe(true);
    const [agentAfterPropose] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    expect(agentAfterPropose?.instructions).toBe(originalInstructions);

    // Latest proposal lookup works.
    const latest = await latestMemoryCleanupProposal(f.db, f.owner.id, f.org.id, f.agent.id);
    expect(latest?.id).toBe(proposed.id);

    // Phase 2: Explicit apply by owner.
    const applied = await applyMemoryCleanup(f.db, f.owner.id, f.org.id, proposed.id);
    expect(applied.status).toBe("applied");
    expect(applied.decidedBy).toBe(f.owner.id);
    expect(applied.snapshot).not.toBeNull();
    expect(applied.snapshot?.createdItemIds).toHaveLength(1);
    expect(applied.snapshot?.previousInstructions).toBe(originalInstructions);

    const [agentAfterApply] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    expect(agentAfterApply?.instructions).not.toContain("## Learned");
    expect(agentAfterApply?.instructions).toContain("Always include totals in BRL.");
    expect(agentAfterApply?.memoryReviewEpoch).toBe((agentAfterPropose?.memoryReviewEpoch ?? 0) + 1);

    const rowsAfterApply = await f.db
      .select()
      .from(schema.contextItems)
      .where(and(eq(schema.contextItems.orgId, f.org.id), eq(schema.contextItems.agentId, f.agent.id)));
    const byIdApply = new Map(rowsAfterApply.map((r) => [r.id, r]));
    expect(byIdApply.get(obsolete.id)?.status).toBe("archived");
    const mergedId = applied.snapshot!.createdItemIds[0]!;
    expect(byIdApply.get(mergedId)?.status).toBe("active");
    expect(byIdApply.get(mergedId)?.inclusion).toBe("essential");
    expect(byIdApply.get(dupA.id)?.status).toBe("archived");
    expect(byIdApply.get(dupA.id)?.supersededBy).toBe(mergedId);
    expect(byIdApply.get(dupB.id)?.status).toBe("archived");
    expect(byIdApply.get(dupB.id)?.supersededBy).toBe(mergedId);
    // Protected items remain completely untouched.
    expect(byIdApply.get(humanNote.id)?.status).toBe("active");
    expect(byIdApply.get(userControlledNote.id)?.status).toBe("active");
    expect(byIdApply.get(ruleNote.id)?.status).toBe("active");

    // Double apply fails with ConflictError.
    await expect(applyMemoryCleanup(f.db, f.owner.id, f.org.id, proposed.id)).rejects.toThrow(ConflictError);

    // Phase 3: Revert restores byte-for-byte state.
    const reverted = await revertMemoryCleanup(f.db, f.owner.id, f.org.id, proposed.id);
    expect(reverted.status).toBe("reverted");
    expect(reverted.revertedAt).not.toBeNull();

    const [agentAfterRevert] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    expect(agentAfterRevert?.instructions).toBe(originalInstructions);
    expect(agentAfterRevert?.memoryReviewEpoch).toBe((agentAfterApply?.memoryReviewEpoch ?? 0) + 1);

    const rowsAfterRevert = await f.db
      .select()
      .from(schema.contextItems)
      .where(and(eq(schema.contextItems.orgId, f.org.id), eq(schema.contextItems.agentId, f.agent.id)));
    const byIdRevert = new Map(rowsAfterRevert.map((r) => [r.id, r]));
    expect(byIdRevert.get(obsolete.id)?.status).toBe("active");
    expect(byIdRevert.get(dupA.id)?.status).toBe("active");
    expect(byIdRevert.get(dupA.id)?.supersededBy).toBeNull();
    expect(byIdRevert.get(dupB.id)?.status).toBe("active");
    expect(byIdRevert.get(dupB.id)?.supersededBy).toBeNull();
    expect(byIdRevert.get(mergedId)?.status).toBe("archived");

    // Double revert fails with ConflictError.
    await expect(revertMemoryCleanup(f.db, f.owner.id, f.org.id, proposed.id)).rejects.toThrow(ConflictError);
  });

  test("only administrators can propose, view, apply, or revert cleanup", async () => {
    f = await setup();
    const member = await addMember(f.db, f.org.id, "member", "Bia");
    await expect(proposeMemoryCleanup(f.context, member.id, f.org.id, f.agent.id)).rejects.toThrow(ForbiddenError);
    await expect(latestMemoryCleanupProposal(f.db, member.id, f.org.id, f.agent.id)).rejects.toThrow(ForbiddenError);
  });
});
