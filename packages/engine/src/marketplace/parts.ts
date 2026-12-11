import { schema } from "@talos/db";
import { sha256 } from "../crypto";
import { canonicalJson } from "../tools/json-schema";

/**
 * 3-way hash stamping and diff helpers for Marketplace bots and skills
 * (docs/adr/doug-0114-marketplace-bots-skills.md).
 *
 * Adapted from OpenMausBot's `r` (released) / `w` (written locally) part-hash pattern
 * (`server/package-parts.ts` and `server/org-library-releases.ts`, Apache-2.0).
 * Every hash is computed deterministically over `canonicalJson(value ?? null)` so key ordering never causes false diffs.
 */

export type MarketplaceBotPart = schema.MarketplaceBotPart;
export type MarketplaceSkillPart = schema.MarketplaceSkillPart;
export type MarketplacePartPair = schema.MarketplacePartPair;

export const MARKETPLACE_BOT_PARTS = schema.MARKETPLACE_BOT_PARTS;
export const MARKETPLACE_SKILL_PARTS = schema.MARKETPLACE_SKILL_PARTS;
export const CURATED_ITEM_VERSION = 1;

/** Deterministic SHA-256 hex digest of any JSON-serializable part value. */
export function partHash(value: unknown): string {
  return sha256(canonicalJson(value ?? null));
}

/** Builds a `{ r, w }` hash pair from the released value and the value written locally. */
export function pair(released: unknown, written: unknown): MarketplacePartPair {
  return { r: partHash(released), w: partHash(written) };
}

/** Whether the publisher changed this part compared to the `r` hash recorded at install/last sync. */
export function publisherChanged(stamp: MarketplacePartPair | undefined, released: unknown): boolean {
  return Boolean(stamp) && partHash(released) !== stamp?.r;
}

/** Whether the local workspace changed this part compared to the `w` hash recorded when we last wrote it. */
export function locallyEdited(stamp: MarketplacePartPair | undefined, current: unknown): boolean {
  return Boolean(stamp) && partHash(current) !== stamp?.w;
}

/**
 * 3-way merge rule: apply the new release value ONLY when the publisher changed it (`newHash !== r`) AND
 * the workspace did NOT edit it locally (`currentHash === w`).
 */
export function takesRelease(
  stamp: MarketplacePartPair | undefined,
  released: unknown,
  current: unknown,
): stamp is MarketplacePartPair {
  return publisherChanged(stamp, released) && !locallyEdited(stamp, current);
}

export function normalizeKnowledge(items: readonly schema.MarketplaceKnowledgeItem[]) {
  return items.map((item) => ({
    kind: item.kind,
    title: item.title ?? "",
    content: item.content ?? "",
    pinned: Boolean(item.pinned),
  }));
}

export function normalizeWrittenKnowledge(
  rows: ReadonlyArray<{ kind: string; title: string; content: string; pinned: boolean }>,
) {
  return rows.map((row) => ({
    kind: row.kind,
    title: row.title ?? "",
    content: row.content ?? "",
    pinned: Boolean(row.pinned),
  }));
}

export function normalizeBundledSkills(items: readonly schema.MarketplaceBundledSkill[]) {
  return [...items]
    .sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .map((skill) => ({
      slug: skill.slug,
      description: skill.description ?? "",
      body: skill.body ?? "",
    }));
}

export function botReleaseValues(bot: {
  name: string;
  role: string;
  instructions: string;
  skills: readonly schema.MarketplaceBundledSkill[];
  knowledge: readonly schema.MarketplaceKnowledgeItem[];
}): Record<MarketplaceBotPart, unknown> {
  return {
    name: bot.name ?? "",
    description: bot.role ?? "",
    instructions: bot.instructions ?? "",
    skills: normalizeBundledSkills(bot.skills),
    knowledge: normalizeKnowledge(bot.knowledge),
  };
}

export function skillReleaseValues(skill: {
  slug: string;
  description: string;
  body: string;
}): Record<MarketplaceSkillPart, unknown> {
  return {
    name: skill.slug,
    description: skill.description ?? "",
    instructions: skill.body ?? "",
  };
}

export function botReleaseHash(bot: Parameters<typeof botReleaseValues>[0]): string {
  return partHash(botReleaseValues(bot));
}

export function skillReleaseHash(skill: Parameters<typeof skillReleaseValues>[0]): string {
  return partHash(skillReleaseValues(skill));
}

/**
 * Sentinel value returned when any tracked marketplace-seeded knowledge row was edited, superseded, pinned/changed by
 * a person, archived, or deleted, guaranteeing `partHash(current) !== stamp.w`.
 */
export const KNOWLEDGE_MODIFIED_SENTINEL = { __marketplaceKnowledgeModified: true } as const;

export function currentTrackedKnowledgeValue(
  knowledgeItemIds: readonly string[],
  rowsById: ReadonlyMap<
    string,
    {
      id: string;
      kind: string;
      title: string;
      content: string;
      pinned: boolean;
      status: string;
      supersededBy: string | null;
      userControlled: boolean;
    }
  >,
): unknown {
  const ordered: { kind: string; title: string; content: string; pinned: boolean }[] = [];
  for (const id of knowledgeItemIds) {
    const row = rowsById.get(id);
    if (row?.status !== "active" || row.supersededBy !== null || row.userControlled) {
      return KNOWLEDGE_MODIFIED_SENTINEL;
    }
    ordered.push({
      kind: row.kind,
      title: row.title,
      content: row.content,
      pinned: row.pinned,
    });
  }
  return normalizeWrittenKnowledge(ordered);
}
