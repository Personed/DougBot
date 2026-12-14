import { and, type Database, eq, inArray, isNull, schema, sql } from "@talos/db";
import type { Judge } from "../judge";
import { enqueueIndex } from "../search";
import { type ContextItem, changesPermissions, looksLikeSecret } from "./items";
import {
  ESSENTIAL_MEMORY_BUDGET_CHARS,
  MEMORY_ITEM_LIMIT,
  type MemoryReviewOperation,
  redactForReview,
} from "./memory-review-prompt";
import { heldByPersonRuleSkill } from "./skill-rules";

const { agents, contextItems } = schema;

/**
 * Atomic application of background memory review operations (docs/adr/doug-0096-memory-reviewer.md).
 *
 * Enforces every safeguard in code inside one transaction (`forget` -> `update` -> `add`):
 * - Aborts all writes if `agents.memory_review_epoch` changed since snapshot.
 * - Never touches items with `createdByKind === "person"`, `userControlled === true`, `kind === "rule"`,
 *   modified since `snapshot.readAt`, not present in `snapshot.shownIds`, or altered by secret redaction.
 * - Enforces active item cap (200) and `essential` character budget (8,000).
 * - Enforces Right Hand per-person DM isolation (`scopeType: "person"`, `reach: "here"`, ADR 0137).
 * - Enforces twins / separate-operation reach (`fact`/`decision` stay `reach: "here"`, ADR doug-0013 / doug-0035).
 */

export interface MemoryReviewSnapshot {
  orgId: string;
  agentId: string;
  channelId: string;
  epoch: number;
  readAt: Date;
  /** Ids that were actually shown in `<memories>` to the reviewer (prevents forgetting unseen items). */
  shownIds: ReadonlySet<string>;
  /** True when the agent is the workspace's Right Hand (ADR 0137). */
  isRightHand: boolean;
  /** The human user in a 1:1 DM (required for Right Hand person-scoped memories). */
  dmPersonId: string | null;
  /** Whether the reviewed chat contained untrusted outside content. */
  trust: "high" | "low";
  /** Source message ids that backed this review. */
  sourceIds: string[];
  /** Bodies of person-rule / chat-written skills that already own task rules so memory stays out. */
  personRuleBodies?: readonly string[];
}

export interface MemoryReviewChange {
  action: "added" | "updated" | "forgotten" | "not_changed";
  itemId?: string;
  text: string;
  previousText?: string;
  inclusion?: "essential" | "searchable";
  reason?: string;
}

export interface ApplyMemoryReviewResult {
  abortedByEpoch: boolean;
  changes: MemoryReviewChange[];
}

function normalizeForDedupe(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

function subjectKeyOf(text: string): string {
  const colon = text.indexOf(":");
  const head = colon > 0 && colon <= 60 ? text.slice(0, colon) : text.slice(0, 60);
  return normalizeForDedupe(head).slice(0, 80);
}

function isProtectedItem(item: ContextItem, readAt: Date): string | null {
  if (item.status !== "active" || item.supersededBy !== null) return "already_inactive";
  if (item.createdByKind === "person") return "person_written";
  if (item.userControlled) return "user_controlled";
  if (item.kind === "rule") return "rule";
  if (item.updatedAt.getTime() > readAt.getTime()) return "changed_since_read";
  if (redactForReview(item.content) !== item.content) return "redacted_content";
  return null;
}

export async function applyMemoryReview(
  deps: { db: Database; judge?: Judge },
  snapshot: MemoryReviewSnapshot,
  operations: readonly MemoryReviewOperation[],
): Promise<ApplyMemoryReviewResult> {
  if (operations.length === 0) return { abortedByEpoch: false, changes: [] };

  // Pre-filter updates and adds for secrets / redaction changes / permission changes before opening the transaction.
  const validOps: MemoryReviewOperation[] = [];
  for (const op of operations) {
    if (op.type === "forget") {
      validOps.push(op);
      continue;
    }
    const text = op.text.trim();
    if (!text) continue;
    if (looksLikeSecret(text) || redactForReview(text) !== text) continue;
    if (await changesPermissions(deps.judge, snapshot.orgId, text)) continue;
    validOps.push({ ...op, text });
  }
  if (validOps.length === 0) return { abortedByEpoch: false, changes: [] };

  const forgets = validOps.filter((o): o is Extract<MemoryReviewOperation, { type: "forget" }> => o.type === "forget");
  const updates = validOps.filter((o): o is Extract<MemoryReviewOperation, { type: "update" }> => o.type === "update");
  const adds = validOps.filter((o): o is Extract<MemoryReviewOperation, { type: "add" }> => o.type === "add");

  return deps.db.transaction(async (tx) => {
    const tdb = tx as unknown as Database;

    // Lock agent row and check review epoch (aborts everything if memories were cleared/reverted mid-review).
    const [agent] = await tdb
      .select({ id: agents.id, memoryReviewEpoch: agents.memoryReviewEpoch })
      .from(agents)
      .where(and(eq(agents.orgId, snapshot.orgId), eq(agents.id, snapshot.agentId)))
      .for("update");
    if (!agent || agent.memoryReviewEpoch !== snapshot.epoch) {
      return { abortedByEpoch: true, changes: [] };
    }

    // Load all currently active memories for this agent (scoped to person when Right Hand DM).
    const activeRows = await tdb
      .select()
      .from(contextItems)
      .where(
        and(
          eq(contextItems.orgId, snapshot.orgId),
          eq(contextItems.agentId, snapshot.agentId),
          eq(contextItems.status, "active"),
          isNull(contextItems.supersededBy),
          snapshot.isRightHand && snapshot.dmPersonId
            ? and(eq(contextItems.scopeType, "person"), eq(contextItems.scopeId, snapshot.dmPersonId))
            : sql`${contextItems.scopeType} <> 'person'`,
        ),
      );

    const activeById = new Map<string, ContextItem>(activeRows.map((r) => [r.id, r]));
    const normalizedTexts = new Set<string>(activeRows.map((r) => normalizeForDedupe(r.content)));
    let activeCount = activeRows.length;
    let essentialChars = activeRows
      .filter((r) => r.inclusion === "essential")
      .reduce((sum, r) => sum + r.content.length, 0);

    const changes: MemoryReviewChange[] = [];
    const touchedIds = new Set<string>();
    const now = new Date();
    const evidence = snapshot.sourceIds.slice(-3).map((ref) => ({
      type: "agent" as const,
      ref,
      agentId: snapshot.agentId,
      at: now.toISOString(),
    }));

    // 1. FORGET
    for (const op of forgets) {
      if (!snapshot.shownIds.has(op.memoryId)) continue;
      const item = activeById.get(op.memoryId);
      if (!item) continue;
      const blocked = isProtectedItem(item, snapshot.readAt);
      if (blocked) {
        changes.push({ action: "not_changed", itemId: item.id, text: item.content, reason: blocked });
        continue;
      }
      await tdb
        .update(contextItems)
        .set({ status: "archived", updatedAt: now })
        .where(and(eq(contextItems.id, item.id), eq(contextItems.orgId, snapshot.orgId)));
      activeById.delete(item.id);
      normalizedTexts.delete(normalizeForDedupe(item.content));
      activeCount = Math.max(0, activeCount - 1);
      if (item.inclusion === "essential") essentialChars = Math.max(0, essentialChars - item.content.length);
      touchedIds.add(item.id);
      changes.push({ action: "forgotten", itemId: item.id, text: item.content });
    }

    // 2. UPDATE
    for (const op of updates) {
      if (!snapshot.shownIds.has(op.memoryId)) continue;
      const item = activeById.get(op.memoryId);
      if (!item) continue;
      const blocked = isProtectedItem(item, snapshot.readAt);
      if (blocked) {
        changes.push({
          action: "not_changed",
          itemId: item.id,
          text: op.text,
          previousText: item.content,
          reason: blocked,
        });
        continue;
      }
      const prevNorm = normalizeForDedupe(item.content);
      const nextNorm = normalizeForDedupe(op.text);
      const currentInclusion: "essential" | "searchable" = item.inclusion === "essential" ? "essential" : "searchable";
      let nextInclusion: "essential" | "searchable" = op.inclusion ?? currentInclusion;
      if (prevNorm === nextNorm && nextInclusion === currentInclusion) continue;
      if (prevNorm !== nextNorm && normalizedTexts.has(nextNorm)) continue;

      // Enforce essential budget (8,000 chars): demote or refuse promotion if over budget.
      const prevEssentialLen = currentInclusion === "essential" ? item.content.length : 0;
      const candidateEssentialChars =
        essentialChars - prevEssentialLen + (nextInclusion === "essential" ? op.text.length : 0);
      if (nextInclusion === "essential" && candidateEssentialChars > ESSENTIAL_MEMORY_BUDGET_CHARS) {
        nextInclusion = "searchable";
      }

      const [updated] = await tdb
        .update(contextItems)
        .set({
          content: op.text,
          subjectKey: subjectKeyOf(op.text),
          inclusion: nextInclusion,
          version: item.version + 1,
          updatedAt: now,
        })
        .where(and(eq(contextItems.id, item.id), eq(contextItems.orgId, snapshot.orgId)))
        .returning();
      if (!updated) continue;

      activeById.set(updated.id, updated);
      normalizedTexts.delete(prevNorm);
      normalizedTexts.add(nextNorm);
      essentialChars = essentialChars - prevEssentialLen + (nextInclusion === "essential" ? updated.content.length : 0);
      touchedIds.add(updated.id);
      changes.push({
        action: "updated",
        itemId: updated.id,
        text: updated.content,
        previousText: item.content,
        inclusion: nextInclusion,
      });
    }

    // 3. ADD
    for (const op of adds) {
      if (activeCount >= MEMORY_ITEM_LIMIT) break;
      if (
        (op.kind === "preference" || op.kind === "lesson" || op.kind === undefined) &&
        snapshot.personRuleBodies?.length &&
        heldByPersonRuleSkill([op.text], snapshot.personRuleBodies)
      ) {
        continue;
      }
      const norm = normalizeForDedupe(op.text);
      if (normalizedTexts.has(norm)) continue;

      let inclusion: "essential" | "searchable" = op.inclusion;
      if (inclusion === "essential" && essentialChars + op.text.length > ESSENTIAL_MEMORY_BUDGET_CHARS) {
        inclusion = "searchable";
      }

      const kind = op.kind ?? "fact";
      // Right Hand DM isolation (ADR 0137): always person-scoped, restricted to that DM channel, never travels.
      const scopeType = snapshot.isRightHand && snapshot.dmPersonId ? "person" : "agent";
      const scopeId = snapshot.isRightHand && snapshot.dmPersonId ? snapshot.dmPersonId : snapshot.agentId;
      const channelIds = snapshot.isRightHand && snapshot.dmPersonId ? [snapshot.channelId] : [];
      // Twins & separate operation (ADR doug-0013, doug-0035): facts/decisions stay in this workspace (`reach: "here"`);
      // preferences/lessons follow craft rules (`reach: null`, still fenced by `separate-operation.ts`).
      const reach: "here" | null = scopeType === "person" || kind === "fact" || kind === "decision" ? "here" : null;

      const [inserted] = await tdb
        .insert(contextItems)
        .values({
          orgId: snapshot.orgId,
          kind,
          scopeType,
          scopeId,
          agentId: snapshot.agentId,
          subjectKey: subjectKeyOf(op.text),
          title: "",
          content: op.text,
          sourceIds: snapshot.sourceIds.slice(-5),
          channelIds,
          trust: snapshot.trust,
          verified: false,
          evidence,
          confidence: 0.75,
          relevance: inclusion === "essential" ? 0.9 : 0.65,
          inclusion,
          userControlled: false,
          reach,
          createdByKind: "job",
          createdById: null,
        })
        .returning();
      if (!inserted) continue;

      activeById.set(inserted.id, inserted);
      normalizedTexts.add(norm);
      activeCount++;
      if (inclusion === "essential") essentialChars += inserted.content.length;
      touchedIds.add(inserted.id);
      changes.push({
        action: "added",
        itemId: inserted.id,
        text: inserted.content,
        inclusion,
      });
    }

    // Re-index every added, updated or archived memory so `search_context` stays in sync.
    if (touchedIds.size > 0) {
      const ids = [...touchedIds];
      const existing = await tdb
        .select({ id: contextItems.id })
        .from(contextItems)
        .where(and(eq(contextItems.orgId, snapshot.orgId), inArray(contextItems.id, ids)));
      for (const row of existing) {
        await enqueueIndex(tdb, { orgId: snapshot.orgId, kind: "context_item", sourceId: row.id });
      }
    }

    return { abortedByEpoch: false, changes };
  });
}

/** Increments an agent's memory review epoch so any in-flight review discards its writes. */
export async function bumpMemoryReviewEpoch(db: Database, orgId: string, agentId: string): Promise<void> {
  await db
    .update(agents)
    .set({ memoryReviewEpoch: sql`${agents.memoryReviewEpoch} + 1` })
    .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId)));
}
