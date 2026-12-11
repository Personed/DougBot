import { and, type Database, desc, eq, inArray, isNull, schema, sql } from "@talos/db";
import { z } from "zod";
import { getAgent } from "../agents";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { ConflictError, NotFoundError, ValidationError } from "../errors";
import { requirePermission } from "../organizations";
import { enqueueIndex } from "../search";
import { type ContextItem, insertContextItem } from "./items";
import { extractJsonObject, redactForReview } from "./memory-review-prompt";
import { resolveReviewModel } from "./review-model";
import type { ContextDeps } from "./summaries";

const { agents, contextItems, memoryCleanupProposals } = schema;

/**
 * One-time, two-phase, reversible memory cleanup (docs/adr/doug-0096-memory-reviewer.md).
 * Phase 1 (`proposeMemoryCleanup`) is strictly read-only on `context_items` and `agents`.
 * Phase 2 (`applyMemoryCleanup`) runs only after an explicit owner/admin decision, storing a
 * complete snapshot so `revertMemoryCleanup` restores every item and `agents.instructions`
 * byte-for-byte.
 */

const CLEANUP_BATCH_SIZE = 80;
const LEARNED_HEADING_RE = /^##\s+Learned\b/m;

export interface CleanupArchiveOp {
  itemId: string;
  reason: string;
}

export interface CleanupMergeOp {
  sourceIds: string[];
  content: string;
  inclusion: "essential" | "searchable";
  kind?: "fact" | "decision" | "lesson" | "preference";
}

export interface CleanupPromoteSkillCandidate {
  itemIds: string[];
  name: string;
  description: string;
  reason: string;
}

export interface CleanupInstructionsRewrite {
  before: string;
  after: string;
  summary: string;
}

export interface MemoryCleanupPlan {
  archive: CleanupArchiveOp[];
  merge: CleanupMergeOp[];
  promoteToSkill: CleanupPromoteSkillCandidate[];
  rewriteInstructions: CleanupInstructionsRewrite | null;
}

export interface MemoryCleanupSnapshotItem {
  id: string;
  status: ContextItem["status"];
  supersededBy: string | null;
  inclusion: "essential" | "searchable";
  updatedAt: string;
}

export interface MemoryCleanupSnapshot {
  items: MemoryCleanupSnapshotItem[];
  createdItemIds: string[];
  previousInstructions: string | null;
}

export interface MemoryCleanupProposalRow {
  id: string;
  orgId: string;
  agentId: string;
  status: "proposed" | "applied" | "reverted" | "dismissed";
  plan: MemoryCleanupPlan;
  snapshot: MemoryCleanupSnapshot | null;
  decidedBy: string | null;
  createdAt: Date;
  appliedAt: Date | null;
  revertedAt: Date | null;
}

const cleanupOutputSchema = z.object({
  archive: z
    .array(
      z.object({
        itemId: z.string().min(1),
        reason: z.string().min(1).max(300),
      }),
    )
    .optional(),
  merge: z
    .array(
      z.object({
        sourceIds: z.array(z.string().min(1)).min(2).max(20),
        content: z.string().min(1).max(2000),
        inclusion: z.enum(["essential", "searchable"]).default("searchable"),
        kind: z.enum(["fact", "decision", "lesson", "preference"]).optional(),
      }),
    )
    .optional(),
  promoteToSkill: z
    .array(
      z.object({
        itemIds: z.array(z.string().min(1)).min(1).max(10),
        name: z.string().min(1).max(80),
        description: z.string().min(1).max(300),
        reason: z.string().min(1).max(300),
      }),
    )
    .optional(),
  rewriteInstructions: z
    .object({
      after: z.string().min(1).max(40_000),
      summary: z.string().min(1).max(400),
    })
    .nullable()
    .optional(),
});

function isProtectedItem(item: Pick<ContextItem, "createdByKind" | "userControlled" | "kind">): boolean {
  return item.createdByKind === "person" || item.userControlled === true || item.kind === "rule";
}

function cleanupPrompt(
  agentName: string,
  items: { id: string; kind: string; inclusion: string; content: string }[],
  instructionsWithLearned: string | null,
): string {
  const lines = [
    `You are proposing a ONE-TIME cleanup of legacy memories for agent "${redactForReview(agentName)}".`,
    "You ONLY propose a plan; a human owner/admin will inspect and approve it before anything changes.",
    "Rules:",
    "- Archive obsolete, duplicate noise, or stale temporary notes in `archive`.",
    "- Merge overlapping memories about the same subject into one concise memory in `merge` (2+ `sourceIds`, classify `inclusion` as `essential` or `searchable`).",
    "- List legacy how-to / procedural notes that should become a reusable skill in `promoteToSkill` (do NOT archive them if you only want them promoted, or include them in `archive` only if superseded).",
    "- Never output secrets, API keys, passwords, or personal credentials.",
    instructionsWithLearned !== null
      ? "- The agent's instructions currently contain a legacy `## Learned` section. In `rewriteInstructions`, fold the still-valid rules into the existing structured headings (or a concise topical heading) and REMOVE the `## Learned` section completely without losing valid rules."
      : "- Set `rewriteInstructions` to null.",
    'Answer ONLY a JSON object: {"archive":[{"itemId":"...","reason":"..."}],"merge":[{"sourceIds":["...","..."],"content":"...","inclusion":"essential|searchable","kind":"fact|decision|lesson|preference"}],"promoteToSkill":[{"itemIds":["..."],"name":"...","description":"...","reason":"..."}],"rewriteInstructions":null|{"after":"...","summary":"..."}}',
    "<legacy_memories>",
    JSON.stringify(items),
    "</legacy_memories>",
  ];
  if (instructionsWithLearned !== null) {
    lines.push("<current_instructions>", redactForReview(instructionsWithLearned), "</current_instructions>");
  }
  return lines.join("\n");
}

function toRow(row: typeof memoryCleanupProposals.$inferSelect): MemoryCleanupProposalRow {
  return {
    id: row.id,
    orgId: row.orgId,
    agentId: row.agentId,
    status: row.status,
    plan: row.plan as unknown as MemoryCleanupPlan,
    snapshot: (row.snapshot as unknown as MemoryCleanupSnapshot | null) ?? null,
    decidedBy: row.decidedBy ?? null,
    createdAt: row.createdAt,
    appliedAt: row.appliedAt ?? null,
    revertedAt: row.revertedAt ?? null,
  };
}

/**
 * Phase 1 (read-only): analyses an agent's active non-human memories and optional `## Learned`
 * instructions block, and saves a `proposed` cleanup plan without mutating `context_items` or `agents`.
 */
export async function proposeMemoryCleanup(
  deps: ContextDeps,
  actorId: string,
  orgId: string,
  agentId: string,
): Promise<MemoryCleanupProposalRow> {
  const { db, gateway } = deps;
  await requirePermission(db, actorId, orgId, "administrator");

  const agent = await getAgent(db, orgId, agentId);
  if (!agent || agent.deletedAt) throw new NotFoundError("Agent not found");

  const resolved = await resolveReviewModel(deps, agent);
  if (!resolved) throw new ValidationError("No model available to generate a memory cleanup proposal");

  const activeItems = await db
    .select()
    .from(contextItems)
    .where(
      and(
        eq(contextItems.orgId, orgId),
        eq(contextItems.agentId, agentId),
        eq(contextItems.status, "active"),
        isNull(contextItems.supersededBy),
      ),
    )
    .orderBy(desc(contextItems.updatedAt));

  // Protected items (written/controlled by a person, or rules) are never eligible to be archived or merged.
  const eligible = activeItems.filter((i) => !isProtectedItem(i));
  const eligibleById = new Map(eligible.map((i) => [i.id, i]));

  const hasLegacyLearned = agent.houseTemplate === null && LEARNED_HEADING_RE.test(agent.instructions);
  const instructionsInput = hasLegacyLearned ? agent.instructions : null;

  const plan: MemoryCleanupPlan = {
    archive: [],
    merge: [],
    promoteToSkill: [],
    rewriteInstructions: null,
  };

  const claimedIds = new Set<string>();
  const batches: ContextItem[][] = [];
  for (let i = 0; i < eligible.length; i += CLEANUP_BATCH_SIZE) {
    batches.push(eligible.slice(i, i + CLEANUP_BATCH_SIZE));
  }
  if (batches.length === 0 && instructionsInput !== null) {
    batches.push([]);
  }

  for (let idx = 0; idx < batches.length; idx++) {
    const batch = batches[idx] ?? [];
    const includeInstructions = idx === 0 ? instructionsInput : null;
    const promptItems = batch.map((item) => ({
      id: item.id,
      kind: item.kind,
      inclusion: item.inclusion ?? "searchable",
      content: redactForReview(item.content),
    }));

    const res = await gateway.completeForAgent({
      orgId,
      agentId,
      agent,
      model: resolved.model,
      credentialId: resolved.credentialId,
      kind: "summary",
      system: "You propose safe, reversible memory cleanup plans in JSON. Never use tools.",
      messages: [{ role: "user", content: cleanupPrompt(agent.name, promptItems, includeInstructions) }],
      maxTokens: 4096,
    });

    const raw = extractJsonObject(res.text);
    const parsed = raw ? cleanupOutputSchema.safeParse(raw) : null;
    if (!parsed?.success) continue;

    for (const m of parsed.data.merge ?? []) {
      const uniqueSources = [...new Set(m.sourceIds)].filter((id) => eligibleById.has(id) && !claimedIds.has(id));
      if (uniqueSources.length < 2) continue;
      const content = m.content.trim();
      if (!content || redactForReview(content) !== content) continue;
      for (const id of uniqueSources) claimedIds.add(id);
      plan.merge.push({
        sourceIds: uniqueSources,
        content,
        inclusion: m.inclusion,
        kind: m.kind,
      });
    }

    for (const a of parsed.data.archive ?? []) {
      if (!eligibleById.has(a.itemId) || claimedIds.has(a.itemId)) continue;
      claimedIds.add(a.itemId);
      plan.archive.push({ itemId: a.itemId, reason: a.reason.trim() });
    }

    for (const p of parsed.data.promoteToSkill ?? []) {
      const validIds = [...new Set(p.itemIds)].filter((id) => eligibleById.has(id));
      if (validIds.length === 0) continue;
      plan.promoteToSkill.push({
        itemIds: validIds,
        name: p.name.trim(),
        description: p.description.trim(),
        reason: p.reason.trim(),
      });
    }

    if (includeInstructions !== null && parsed.data.rewriteInstructions && !plan.rewriteInstructions) {
      const after = parsed.data.rewriteInstructions.after.trim();
      if (
        after.length > 0 &&
        !LEARNED_HEADING_RE.test(after) &&
        redactForReview(after) === after &&
        after !== includeInstructions
      ) {
        plan.rewriteInstructions = {
          before: includeInstructions,
          after,
          summary: parsed.data.rewriteInstructions.summary.trim(),
        };
      }
    }
  }

  const [created] = await db
    .insert(memoryCleanupProposals)
    .values({
      orgId,
      agentId,
      status: "proposed",
      plan: plan as unknown as Record<string, unknown>,
      snapshot: null,
    })
    .returning();
  if (!created) throw new Error("Failed to save memory cleanup proposal");

  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: "memory_cleanup.proposed",
    target: { type: "agent", id: agentId },
    details: {
      proposalId: created.id,
      archiveCount: plan.archive.length,
      mergeCount: plan.merge.length,
      promoteCount: plan.promoteToSkill.length,
      rewritesInstructions: Boolean(plan.rewriteInstructions),
    },
  });

  return toRow(created);
}

/** Reads the most recent cleanup proposal for an agent (owners/admins). */
export async function latestMemoryCleanupProposal(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
): Promise<MemoryCleanupProposalRow | null> {
  await requirePermission(db, actorId, orgId, "administrator");
  const [row] = await db
    .select()
    .from(memoryCleanupProposals)
    .where(and(eq(memoryCleanupProposals.orgId, orgId), eq(memoryCleanupProposals.agentId, agentId)))
    .orderBy(desc(memoryCleanupProposals.createdAt))
    .limit(1);
  return row ? toRow(row) : null;
}

/**
 * Phase 2 (explicit owner/admin apply): applies a `proposed` cleanup plan in a single transaction,
 * recording a full snapshot so it can be reverted byte-for-byte.
 */
export async function applyMemoryCleanup(
  db: Database,
  actorId: string,
  orgId: string,
  proposalId: string,
): Promise<MemoryCleanupProposalRow> {
  await requirePermission(db, actorId, orgId, "administrator");

  const [proposal] = await db
    .select()
    .from(memoryCleanupProposals)
    .where(and(eq(memoryCleanupProposals.orgId, orgId), eq(memoryCleanupProposals.id, proposalId)));
  if (!proposal) throw new NotFoundError("Cleanup proposal not found");
  if (proposal.status !== "proposed") {
    throw new ConflictError(`Cleanup proposal cannot be applied in status "${proposal.status}"`);
  }

  const plan = proposal.plan as unknown as MemoryCleanupPlan;
  const touchedIds: string[] = [];

  const updated = await db.transaction(async (tx) => {
    const [agent] = await tx
      .select()
      .from(agents)
      .where(and(eq(agents.orgId, orgId), eq(agents.id, proposal.agentId)));
    if (!agent || agent.deletedAt) throw new NotFoundError("Agent not found");

    const targetIds = [
      ...new Set([...(plan.archive ?? []).map((a) => a.itemId), ...(plan.merge ?? []).flatMap((m) => m.sourceIds)]),
    ];

    const currentRows = targetIds.length
      ? await tx
          .select()
          .from(contextItems)
          .where(
            and(
              eq(contextItems.orgId, orgId),
              eq(contextItems.agentId, proposal.agentId),
              inArray(contextItems.id, targetIds),
            ),
          )
      : [];
    const byId = new Map(currentRows.map((r) => [r.id, r]));

    const snapshotItems: MemoryCleanupSnapshotItem[] = [];
    const createdItemIds: string[] = [];
    const now = new Date();
    const consumed = new Set<string>();

    const eligibleNow = (id: string): ContextItem | null => {
      if (consumed.has(id)) return null;
      const row = byId.get(id);
      if (!row) return null;
      if (row.status !== "active" || row.supersededBy !== null) return null;
      if (isProtectedItem(row)) return null;
      return row;
    };

    const recordSnapshot = (row: ContextItem) => {
      snapshotItems.push({
        id: row.id,
        status: row.status,
        supersededBy: row.supersededBy ?? null,
        inclusion: row.inclusion === "essential" ? "essential" : "searchable",
        updatedAt: row.updatedAt.toISOString(),
      });
    };

    for (const a of plan.archive ?? []) {
      const row = eligibleNow(a.itemId);
      if (!row) continue;
      consumed.add(row.id);
      recordSnapshot(row);
      await tx.update(contextItems).set({ status: "archived", updatedAt: now }).where(eq(contextItems.id, row.id));
      touchedIds.push(row.id);
    }

    for (const m of plan.merge ?? []) {
      const sources = m.sourceIds.map(eligibleNow).filter((r): r is ContextItem => r !== null);
      if (sources.length < 2) continue;
      const content = m.content.trim();
      if (!content || redactForReview(content) !== content) continue;

      for (const s of sources) {
        consumed.add(s.id);
        recordSnapshot(s);
      }

      const first = sources[0]!;
      const channelIds = [...new Set(sources.flatMap((s) => s.channelIds))];
      const sourceIds = [...new Set(sources.flatMap((s) => s.sourceIds))];
      const kind =
        m.kind ??
        (first.kind === "fact" || first.kind === "decision" || first.kind === "lesson" || first.kind === "preference"
          ? first.kind
          : "fact");
      const stayLocal =
        sources.some((s) => s.reach === "here" || s.scopeType === "person") || kind === "fact" || kind === "decision";

      const merged = await insertContextItem(tx, {
        orgId,
        agentId: proposal.agentId,
        scopeType: first.scopeType as "thread" | "channel" | "org" | "agent" | "entity" | "person",
        scopeId: first.scopeId,
        kind,
        title: content.slice(0, 120),
        content,
        inclusion: m.inclusion,
        userControlled: false,
        reach: stayLocal ? "here" : null,
        channelIds,
        sourceIds,
        createdByKind: "job",
        createdById: null,
      });
      createdItemIds.push(merged.id);
      touchedIds.push(merged.id);

      const srcIds = sources.map((s) => s.id);
      await tx
        .update(contextItems)
        .set({ status: "archived", supersededBy: merged.id, updatedAt: now })
        .where(inArray(contextItems.id, srcIds));
      touchedIds.push(...srcIds);
    }

    let previousInstructions: string | null = null;
    if (
      plan.rewriteInstructions &&
      agent.houseTemplate === null &&
      agent.instructions === plan.rewriteInstructions.before &&
      !LEARNED_HEADING_RE.test(plan.rewriteInstructions.after) &&
      redactForReview(plan.rewriteInstructions.after) === plan.rewriteInstructions.after
    ) {
      previousInstructions = agent.instructions;
      await tx
        .update(agents)
        .set({
          instructions: plan.rewriteInstructions.after,
          memoryReviewEpoch: sql`${agents.memoryReviewEpoch} + 1`,
          updatedAt: now,
        })
        .where(eq(agents.id, agent.id));
    } else {
      await tx
        .update(agents)
        .set({
          memoryReviewEpoch: sql`${agents.memoryReviewEpoch} + 1`,
          updatedAt: now,
        })
        .where(eq(agents.id, agent.id));
    }

    const snapshot: MemoryCleanupSnapshot = {
      items: snapshotItems,
      createdItemIds,
      previousInstructions,
    };

    const [saved] = await tx
      .update(memoryCleanupProposals)
      .set({
        status: "applied",
        snapshot: snapshot as unknown as Record<string, unknown>,
        decidedBy: actorId,
        appliedAt: now,
      })
      .where(and(eq(memoryCleanupProposals.id, proposalId), eq(memoryCleanupProposals.status, "proposed")))
      .returning();
    if (!saved) throw new ConflictError("Cleanup proposal was already decided");

    await recordAudit(tx, {
      orgId,
      ...actingFor(actorId),
      action: "memory_cleanup.applied",
      target: { type: "agent", id: proposal.agentId },
      details: {
        proposalId,
        archivedOrMergedSources: snapshotItems.length,
        createdMergedItems: createdItemIds.length,
        rewroteInstructions: previousInstructions !== null,
      },
    });

    return saved;
  });

  for (const id of [...new Set(touchedIds)]) {
    await enqueueIndex(db, { orgId, kind: "context_item", sourceId: id }).catch(() => {});
  }

  return toRow(updated);
}

/**
 * Reverts an applied cleanup proposal byte-for-byte from its stored snapshot: restores every
 * archived/superseded source item, archives merged items created during apply, and restores
 * `agents.instructions` if it was rewritten.
 */
export async function revertMemoryCleanup(
  db: Database,
  actorId: string,
  orgId: string,
  proposalId: string,
): Promise<MemoryCleanupProposalRow> {
  await requirePermission(db, actorId, orgId, "administrator");

  const [proposal] = await db
    .select()
    .from(memoryCleanupProposals)
    .where(and(eq(memoryCleanupProposals.orgId, orgId), eq(memoryCleanupProposals.id, proposalId)));
  if (!proposal) throw new NotFoundError("Cleanup proposal not found");
  if (proposal.status !== "applied" || !proposal.snapshot) {
    throw new ConflictError(`Cleanup proposal cannot be reverted in status "${proposal.status}"`);
  }

  const snapshot = proposal.snapshot as unknown as MemoryCleanupSnapshot;
  const touchedIds: string[] = [];

  const updated = await db.transaction(async (tx) => {
    const now = new Date();

    for (const item of snapshot.items ?? []) {
      await tx
        .update(contextItems)
        .set({
          status: item.status,
          supersededBy: item.supersededBy,
          inclusion: item.inclusion,
          updatedAt: new Date(item.updatedAt),
        })
        .where(and(eq(contextItems.orgId, orgId), eq(contextItems.id, item.id)));
      touchedIds.push(item.id);
    }

    if ((snapshot.createdItemIds ?? []).length > 0) {
      await tx
        .update(contextItems)
        .set({ status: "archived", updatedAt: now })
        .where(and(eq(contextItems.orgId, orgId), inArray(contextItems.id, snapshot.createdItemIds)));
      touchedIds.push(...snapshot.createdItemIds);
    }

    if (snapshot.previousInstructions !== null) {
      await tx
        .update(agents)
        .set({
          instructions: snapshot.previousInstructions,
          memoryReviewEpoch: sql`${agents.memoryReviewEpoch} + 1`,
          updatedAt: now,
        })
        .where(and(eq(agents.orgId, orgId), eq(agents.id, proposal.agentId)));
    } else {
      await tx
        .update(agents)
        .set({
          memoryReviewEpoch: sql`${agents.memoryReviewEpoch} + 1`,
          updatedAt: now,
        })
        .where(and(eq(agents.orgId, orgId), eq(agents.id, proposal.agentId)));
    }

    const [saved] = await tx
      .update(memoryCleanupProposals)
      .set({
        status: "reverted",
        revertedAt: now,
      })
      .where(and(eq(memoryCleanupProposals.id, proposalId), eq(memoryCleanupProposals.status, "applied")))
      .returning();
    if (!saved) throw new ConflictError("Cleanup proposal was already reverted");

    await recordAudit(tx, {
      orgId,
      ...actingFor(actorId),
      action: "memory_cleanup.reverted",
      target: { type: "agent", id: proposal.agentId },
      details: {
        proposalId,
        restoredItems: snapshot.items.length,
        archivedMergedItems: snapshot.createdItemIds.length,
        restoredInstructions: snapshot.previousInstructions !== null,
      },
    });

    return saved;
  });

  for (const id of [...new Set(touchedIds)]) {
    await enqueueIndex(db, { orgId, kind: "context_item", sourceId: id }).catch(() => {});
  }

  return toRow(updated);
}
