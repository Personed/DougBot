import { and, type Database, eq, inArray, isNull, schema, sql } from "@talos/db";
import { editsAgent } from "../audience";
import { recordAudit } from "../audit";
import { actingFor } from "../audit-chain";
import { caches } from "../cache";
import { insertContextItem, looksLikeSecret } from "../context/items";
import { ForbiddenError, NotFoundError, ValidationError } from "../errors";
import { publishAgentsChanged } from "../events";
import { can, getMembership, type Membership, requirePermission } from "../organizations";
import { enqueue } from "../outbox";
import { isRightHand } from "../right-hand";
import { enqueueIndex } from "../search";
import { SKILL_LIMITS, SKILL_NAME, type SkillDeps, saveSkill, skillsOf, writeSkillVersion } from "../skills";
import { openOrg } from "../standing";
import { feedItemKey } from "./feed-keys";
import {
  evaluateBotOrigin,
  evaluateSkillOrigin,
  type LatestBotRelease,
  type LatestSkillRelease,
  latestBotFromFeed,
  latestBotFromListing,
  latestSkillFromFeed,
  latestSkillFromListing,
  resolveLatestBotForStamp,
  resolveLatestSkillForStamp,
} from "./origin";
import {
  botReleaseHash,
  botReleaseValues,
  currentTrackedKnowledgeValue,
  locallyEdited,
  normalizeBundledSkills,
  normalizeWrittenKnowledge,
  pair,
  partHash,
  publisherChanged,
  skillReleaseHash,
  skillReleaseValues,
} from "./parts";
import {
  ALLOWED_KNOWLEDGE_KINDS,
  collectPublishableBotSnapshot,
  defaultAuthorName,
  isBotPayload,
  isSkillPayload,
  listingSummary,
  type MarketplaceDeps,
  normalizeCategory,
  normalizeTags,
  UUID_RE,
  validatePublishAuthor,
} from "./service";
import type {
  MarketplaceAgentSyncResult,
  MarketplaceAppearance,
  MarketplaceBotPayload,
  MarketplaceBundledSkill,
  MarketplaceListingSummary,
  MarketplaceOrgSyncResult,
  MarketplaceOriginView,
  MarketplaceSkillPayload,
  MarketplaceSkillSyncResult,
  PublishListingVersionInput,
} from "./types";

/**
 * Marketplace versioning & 3-way hash sync engine (docs/adr/doug-0114-marketplace-bots-skills.md).
 *
 * Adapted from OpenMausBot's 3-way release updater (`server/org-library-releases.ts`, Apache-2.0):
 * updates only parts changed by the publisher (`newHash !== r`) that the workspace did not edit locally
 * (`currentHash === w`), leaving customized parts, disabled skills, and deleted skills intact across releases.
 */

export const MARKETPLACE_SYNC_LISTING_JOB = "marketplace.sync_listing";
/** A listing that went to the Marketplace feed sends its new version there too (docs/adr/doug-0151-marketplace-feed.md). */
export const MARKETPLACE_FEED_SUBMIT_JOB = "marketplace.feed_submit";

const {
  agents,
  agentSkills,
  contextItems,
  marketplaceFeedRemote,
  marketplaceInstalls,
  marketplaceListings,
  organizations,
  skills,
} = schema;

type AgentRow = typeof agents.$inferSelect;
type SkillRow = typeof skills.$inferSelect;

/**
 * Publishes a new version (`version + 1`) of an existing Marketplace listing owned by `orgId` and enqueues
 * automatic 3-way sync (`marketplace.sync_listing`) for installs that have `autoUpdate` enabled.
 */
export async function publishMarketplaceListingVersion(
  db: Database,
  actorId: string,
  orgId: string,
  listingId: string,
  input: PublishListingVersionInput = {},
): Promise<MarketplaceListingSummary> {
  const membership = await requirePermission(db, actorId, orgId, "read");
  if (!UUID_RE.test(listingId)) throw new NotFoundError("Marketplace listing not found");

  const [listing] = await db
    .select()
    .from(marketplaceListings)
    .where(and(eq(marketplaceListings.id, listingId), eq(marketplaceListings.orgId, orgId)));
  if (!listing) throw new NotFoundError("Marketplace listing not found");

  if (!can(membership, "manage_agents") && listing.createdByUserId !== actorId) {
    throw new ForbiddenError("Only the publisher or an agent manager can publish a new version");
  }

  let nextName = listing.name;
  let nextSummary = listing.summary;
  let nextDescription = listing.description;
  const nextCategory = input.category !== undefined ? normalizeCategory(input.category) : listing.category;
  const nextTags = input.tags !== undefined ? normalizeTags(input.tags) : listing.tags;
  const nextVisibility =
    input.visibility !== undefined ? (input.visibility === "public" ? "public" : "org") : listing.visibility;
  const rawAuthor = input.authorName !== undefined ? validatePublishAuthor(input.authorName) : undefined;
  const nextAuthorName = rawAuthor || listing.authorName || (await defaultAuthorName(db, actorId, orgId));

  let nextPayload: MarketplaceBotPayload | MarketplaceSkillPayload;
  let nextReleaseHash: string;
  let nextSourceAgentId = listing.sourceAgentId;
  let nextSourceSkillId = listing.sourceSkillId;

  if (listing.kind === "bot") {
    const agentId = input.agentId ?? listing.sourceAgentId;
    if (!agentId) {
      throw new ValidationError("No source bot available to publish a new version", "marketplace.source_missing");
    }
    const {
      agent,
      knowledge,
      skills: bundledSkills,
    } = await collectPublishableBotSnapshot(db, actorId, orgId, agentId);
    nextSourceAgentId = agent.id;
    nextName = input.name?.trim() || agent.name;
    nextSummary = input.summary?.trim() || agent.role || listing.summary || nextName;
    nextDescription = input.description?.trim() || listing.description || nextSummary;

    if (
      looksLikeSecret(
        `${nextName}\n${agent.role}\n${nextSummary}\n${nextDescription}\n${nextTags.join(" ")}\n${nextAuthorName}`,
      )
    ) {
      throw new ValidationError("Listing details appear to contain a secret", "marketplace.contains_secret");
    }

    nextPayload = {
      handle: agent.handle,
      role: agent.role,
      instructions: agent.instructions,
      appearance: (agent.appearance as MarketplaceAppearance | null) ?? null,
      knowledge,
      skills: bundledSkills,
    };
    nextReleaseHash = botReleaseHash({
      name: nextName,
      role: agent.role,
      instructions: agent.instructions,
      skills: bundledSkills,
      knowledge,
    });
  } else {
    const skillId = input.skillId ?? listing.sourceSkillId;
    if (!skillId) {
      throw new ValidationError("No source skill available to publish a new version", "marketplace.source_missing");
    }
    const [skill] = await db
      .select()
      .from(skills)
      .where(and(eq(skills.id, skillId), eq(skills.orgId, orgId), isNull(skills.deletedAt)));
    if (!skill) throw new NotFoundError("Skill not found");
    if (skill.houseSkill !== null) {
      throw new ValidationError(
        "Protected house skills cannot be published to the marketplace",
        "marketplace.protected_house",
      );
    }
    if (skill.ownerUserId !== null && skill.ownerUserId !== actorId) {
      throw new ValidationError(
        "Another person's personal skill cannot be published to the marketplace",
        "marketplace.personal_skill",
      );
    }
    if (
      looksLikeSecret(`${skill.name}\n${skill.description}\n${skill.body}\n${JSON.stringify(skill.metadata ?? {})}`)
    ) {
      throw new ValidationError("Skill content appears to contain a secret", "marketplace.contains_secret");
    }

    nextSourceSkillId = skill.id;
    nextName = input.name?.trim() || listing.name || skill.name;
    nextSummary = input.summary?.trim() || skill.description;
    nextDescription = input.description?.trim() || skill.description;
    if (looksLikeSecret(`${nextName}\n${nextSummary}\n${nextDescription}\n${nextTags.join(" ")}\n${nextAuthorName}`)) {
      throw new ValidationError("Listing details appear to contain a secret", "marketplace.contains_secret");
    }

    nextPayload = {
      slug: skill.slug,
      description: skill.description,
      body: skill.body,
      metadata: skill.metadata,
    };
    nextReleaseHash = skillReleaseHash({
      slug: skill.slug,
      description: skill.description,
      body: skill.body,
    });
  }

  const [updated] = await db
    .update(marketplaceListings)
    .set({
      name: nextName,
      summary: nextSummary,
      description: nextDescription,
      category: nextCategory,
      tags: nextTags,
      visibility: nextVisibility,
      authorName: nextAuthorName,
      payload: nextPayload,
      sourceAgentId: nextSourceAgentId,
      sourceSkillId: nextSourceSkillId,
      version: sql`${marketplaceListings.version} + 1`,
      releaseHash: nextReleaseHash,
      updatedAt: new Date(),
    })
    .where(and(eq(marketplaceListings.id, listing.id), eq(marketplaceListings.orgId, orgId)))
    .returning();
  if (!updated) throw new Error("marketplace listing update returned nothing");

  await recordAudit(db, {
    orgId,
    ...actingFor(actorId),
    action: "marketplace.version_published",
    target: { type: "marketplace_listing", id: updated.id },
    details: {
      kind: updated.kind,
      slug: updated.slug,
      version: updated.version,
      visibility: updated.visibility,
    },
  });

  await enqueue(db, {
    orgId,
    kind: MARKETPLACE_SYNC_LISTING_JOB,
    payload: { listingId: updated.id },
    dedupeKey: `marketplace-sync:${updated.id}:v${updated.version}`,
  });
  if (updated.feedKey) {
    await enqueue(db, {
      orgId,
      kind: MARKETPLACE_FEED_SUBMIT_JOB,
      payload: { listingId: updated.id },
      dedupeKey: `marketplace-feed-submit:${updated.id}:v${updated.version}`,
    });
  }

  return listingSummary(updated);
}

interface SyncSkillParams {
  deps: MarketplaceDeps;
  orgId: string;
  skillRow: SkillRow;
  latest: LatestSkillRelease;
  actorId: string | null;
}

async function applySkillThreeWaySync({
  deps,
  orgId,
  skillRow,
  latest,
  actorId,
}: SyncSkillParams): Promise<
  MarketplaceSkillSyncResult & { nextStamp: schema.SkillMarketplaceStamp; skill: SkillRow }
> {
  const { db } = deps;
  const stamp = skillRow.marketplaceSource;
  if (!stamp || skillRow.houseSkill !== null) {
    throw new ValidationError("This skill cannot be synced from the Marketplace");
  }

  const released = skillReleaseValues(latest);
  const needsCheck = latest.version !== stamp.version || latest.releaseHash !== stamp.releaseHash;
  if (!needsCheck) {
    return {
      skillId: skillRow.id,
      updated: false,
      fromVersion: stamp.version,
      toVersion: latest.version,
      updatedParts: [],
      keptCustomParts: [],
      origin: evaluateSkillOrigin(skillRow, stamp, latest),
      nextStamp: stamp,
      skill: skillRow,
    };
  }

  const nextParts: Record<schema.MarketplaceSkillPart, schema.MarketplacePartPair> = { ...stamp.parts };
  const updatedParts: schema.MarketplaceSkillPart[] = [];
  const keptCustomParts: schema.MarketplaceSkillPart[] = [];

  if (publisherChanged(nextParts.name, released.name) && skillRow.name !== latest.slug) {
    keptCustomParts.push("name");
  }

  let nextDescription = skillRow.description;
  if (publisherChanged(nextParts.description, released.description)) {
    const candidate = latest.description.trim();
    const valid = candidate.length >= 1 && candidate.length <= 1024 && !looksLikeSecret(candidate);
    if (!locallyEdited(nextParts.description, skillRow.description) && valid) {
      nextDescription = candidate;
      nextParts.description = pair(released.description, candidate);
      updatedParts.push("description");
    } else if (partHash(skillRow.description) !== partHash(released.description)) {
      keptCustomParts.push("description");
    }
  }

  let nextBody = skillRow.body;
  if (publisherChanged(nextParts.instructions, released.instructions)) {
    const candidate = latest.body;
    const valid = candidate.length <= SKILL_LIMITS.bodyChars && !looksLikeSecret(candidate);
    if (!locallyEdited(nextParts.instructions, skillRow.body) && valid) {
      nextBody = candidate;
      nextParts.instructions = pair(released.instructions, candidate);
      updatedParts.push("instructions");
    } else if (partHash(skillRow.body) !== partHash(released.instructions)) {
      keptCustomParts.push("instructions");
    }
  }

  const nowDate = new Date();
  const nowIso = nowDate.toISOString();
  let currentRow = skillRow;
  if (updatedParts.length > 0) {
    currentRow = await writeSkillVersion(db, skillRow, { description: nextDescription, body: nextBody });
  }

  const nextStamp: schema.SkillMarketplaceStamp = {
    ...stamp,
    sourceName: latest.sourceName,
    authorName: latest.authorName,
    visibility: latest.visibility,
    version: latest.version,
    releaseHash: latest.releaseHash,
    parts: nextParts,
    syncedAt: nowIso,
    lastSync: {
      at: nowIso,
      fromVersion: stamp.version,
      toVersion: latest.version,
      updatedParts,
      keptCustomParts,
    },
  };

  const [savedRow] = await db
    .update(skills)
    .set({ marketplaceSource: nextStamp, updatedAt: nowDate })
    .where(and(eq(skills.id, currentRow.id), eq(skills.orgId, orgId)))
    .returning();
  const finalRow = savedRow ?? { ...currentRow, marketplaceSource: nextStamp };

  await db
    .update(marketplaceInstalls)
    .set({
      version: latest.version,
      releaseHash: latest.releaseHash,
      partHashes: {
        name: nextParts.name,
        description: nextParts.description,
        instructions: nextParts.instructions,
      },
      syncedAt: nowDate,
    })
    .where(and(eq(marketplaceInstalls.orgId, orgId), eq(marketplaceInstalls.skillId, finalRow.id)));

  await recordAudit(db, {
    orgId,
    actor: actorId ? { type: "person", id: actorId } : { type: "system", id: MARKETPLACE_SYNC_LISTING_JOB },
    action: "marketplace.skill_synced",
    target: { type: "skill", id: finalRow.id },
    details: {
      itemId: stamp.itemKey,
      fromVersion: stamp.version,
      toVersion: latest.version,
      updatedParts,
      keptCustomParts,
    },
  });
  await publishAgentsChanged(deps.pubsub, orgId);

  return {
    skillId: finalRow.id,
    updated: updatedParts.length > 0 || stamp.version !== latest.version,
    fromVersion: stamp.version,
    toVersion: latest.version,
    updatedParts,
    keptCustomParts,
    origin: evaluateSkillOrigin(finalRow, nextStamp, latest),
    nextStamp,
    skill: finalRow,
  };
}

interface SyncBotParams {
  deps: MarketplaceDeps;
  orgId: string;
  agent: AgentRow;
  latest: LatestBotRelease;
  actorId: string | null;
  membership: Membership | null;
}

async function applyBotThreeWaySync({
  deps,
  orgId,
  agent,
  latest,
  actorId,
  membership,
}: SyncBotParams): Promise<MarketplaceAgentSyncResult> {
  const { db } = deps;
  const stamp = agent.marketplaceSource;
  if (!stamp || isRightHand(agent) || agent.houseTemplate !== null) {
    throw new ValidationError("This agent cannot be synced from the Marketplace");
  }

  const released = botReleaseValues(latest);
  const needsCheck = latest.version !== stamp.version || latest.releaseHash !== stamp.releaseHash;

  const loadKnowledgeAndSkills = async () => {
    const [kRows, sRows] = await Promise.all([
      stamp.knowledgeItemIds.length > 0
        ? db
            .select()
            .from(contextItems)
            .where(and(eq(contextItems.orgId, orgId), inArray(contextItems.id, stamp.knowledgeItemIds)))
        : Promise.resolve([] as (typeof contextItems.$inferSelect)[]),
      db
        .select({
          enabled: agentSkills.enabled,
          skill: skills,
        })
        .from(agentSkills)
        .innerJoin(skills, eq(skills.id, agentSkills.skillId))
        .where(and(eq(agentSkills.orgId, orgId), eq(agentSkills.agentId, agent.id))),
    ]);
    return { kRows, sRows };
  };

  if (!needsCheck) {
    const { kRows, sRows } = await loadKnowledgeAndSkills();
    const kById = new Map(kRows.map((r) => [r.id, r]));
    const attachedSnap = sRows.map((r) => ({
      skillId: r.skill.id,
      slug: r.skill.slug,
      description: r.skill.description,
      body: r.skill.body,
      enabled: r.enabled,
      deletedAt: r.skill.deletedAt,
      marketplaceSource: r.skill.marketplaceSource,
    }));
    return {
      agentId: agent.id,
      updated: false,
      fromVersion: stamp.version,
      toVersion: latest.version,
      updatedParts: [],
      keptCustomParts: [],
      addedSkills: [],
      preservedDisabledSkills: [],
      origin: evaluateBotOrigin(agent, stamp, latest, kById, attachedSnap),
    };
  }

  const nowDate = new Date();
  const nowIso = nowDate.toISOString();
  const nextParts: Record<schema.MarketplaceBotPart, schema.MarketplacePartPair> = { ...stamp.parts };
  const nextBundledSkills: Record<string, schema.MarketplaceBundledSkillStamp> = { ...stamp.bundledSkills };
  let nextKnowledgeIds = [...stamp.knowledgeItemIds];
  const updatedParts: schema.MarketplaceBotPart[] = [];
  const keptCustomParts: schema.MarketplaceBotPart[] = [];
  const addedSkills: string[] = [];
  const preservedDisabledSkills: string[] = [];

  const agentSet: Partial<Pick<AgentRow, "name" | "role" | "instructions">> = {};

  // 1. Name
  if (publisherChanged(nextParts.name, released.name)) {
    const candidate = latest.name.trim().slice(0, 80);
    if (!locallyEdited(nextParts.name, agent.name) && candidate.length > 0 && !looksLikeSecret(candidate)) {
      agentSet.name = candidate;
      nextParts.name = pair(released.name, candidate);
      updatedParts.push("name");
    } else if (partHash(agent.name) !== partHash(released.name)) {
      keptCustomParts.push("name");
    }
  }

  // 2. Description (agent.role)
  if (publisherChanged(nextParts.description, released.description)) {
    const candidate = latest.role.slice(0, 200);
    if (!locallyEdited(nextParts.description, agent.role) && !looksLikeSecret(candidate)) {
      agentSet.role = candidate;
      nextParts.description = pair(released.description, candidate);
      updatedParts.push("description");
    } else if (partHash(agent.role) !== partHash(released.description)) {
      keptCustomParts.push("description");
    }
  }

  // 3. Instructions
  if (publisherChanged(nextParts.instructions, released.instructions)) {
    const candidate = latest.instructions.slice(0, 50_000);
    if (!locallyEdited(nextParts.instructions, agent.instructions) && !looksLikeSecret(candidate)) {
      agentSet.instructions = candidate;
      nextParts.instructions = pair(released.instructions, candidate);
      updatedParts.push("instructions");
    } else if (partHash(agent.instructions) !== partHash(released.instructions)) {
      keptCustomParts.push("instructions");
    }
  }

  const { kRows: initialKnowledgeRows, sRows: initialSkillRows } = await loadKnowledgeAndSkills();

  // 4. Knowledge
  let finalKnowledgeRows = initialKnowledgeRows;
  if (publisherChanged(nextParts.knowledge, released.knowledge)) {
    const kById = new Map(initialKnowledgeRows.map((r) => [r.id, r]));
    const currentKnowledge = currentTrackedKnowledgeValue(stamp.knowledgeItemIds, kById);
    if (stamp.includeKnowledge === false) {
      keptCustomParts.push("knowledge");
    } else if (!locallyEdited(nextParts.knowledge, currentKnowledge)) {
      const safeItems = latest.knowledge.filter(
        (item) =>
          ALLOWED_KNOWLEDGE_KINDS.has(item.kind) &&
          item.content.trim().length > 0 &&
          !looksLikeSecret(`${item.title}\n${item.content}`),
      );
      const insertedRows: (typeof contextItems.$inferSelect)[] = [];
      await db.transaction(async (tx) => {
        if (stamp.knowledgeItemIds.length > 0) {
          await tx
            .delete(contextItems)
            .where(and(eq(contextItems.orgId, orgId), inArray(contextItems.id, stamp.knowledgeItemIds)));
          for (const oldId of stamp.knowledgeItemIds) {
            await enqueueIndex(tx, { orgId, kind: "context_item", sourceId: oldId });
          }
        }
        for (const item of safeItems) {
          const kind = item.kind === "rule" ? "lesson" : item.kind;
          const inserted = await insertContextItem(tx, {
            orgId,
            kind,
            scopeType: "agent",
            scopeId: agent.id,
            agentId: agent.id,
            subject: item.title.trim() || item.content.slice(0, 120),
            title: item.title,
            content: item.content,
            pinned: item.pinned ?? false,
            trust: "high",
            evidence: [{ type: "app", ref: stamp.itemKey, at: nowIso }],
            confidence: stamp.source === "builtin" ? 0.95 : 0.85,
            createdByKind: "job",
            createdById: actorId ?? stamp.installedByUserId ?? agent.ownerUserId,
          });
          insertedRows.push(inserted);
        }
      });
      nextKnowledgeIds = insertedRows.map((r) => r.id);
      nextParts.knowledge = pair(released.knowledge, normalizeWrittenKnowledge(insertedRows));
      finalKnowledgeRows = insertedRows;
      updatedParts.push("knowledge");
    } else {
      keptCustomParts.push("knowledge");
    }
  }

  // 5. Skills (per-skill 3-way merge, preserving disabled/removed skills)
  const activeBySlug = new Map<string, { enabled: boolean; skill: SkillRow }>();
  const anyBySlug = new Map<string, { enabled: boolean; skill: SkillRow }>();
  for (const row of initialSkillRows) {
    if (!anyBySlug.has(row.skill.slug)) anyBySlug.set(row.skill.slug, row);
    if (row.skill.deletedAt === null) activeBySlug.set(row.skill.slug, row);
  }

  const effectiveActor = actorId ?? stamp.installedByUserId ?? agent.ownerUserId;
  const effectiveMembership = membership ?? (effectiveActor ? await getMembership(db, effectiveActor, orgId) : null);
  const canManage = effectiveMembership ? can(effectiveMembership, "manage_agents") : false;
  const skillDeps: SkillDeps = { db, blobs: deps.blobs, pubsub: deps.pubsub };

  let skillsUpdated = false;
  let skillsKeptCustom = false;
  const attachedReleased: MarketplaceBundledSkill[] = [];

  for (const bundled of latest.skills) {
    if (!SKILL_NAME.test(bundled.slug) || bundled.slug.length > 64) continue;
    const skillSecret = looksLikeSecret(
      `${bundled.slug}\n${bundled.description}\n${bundled.body}\n${JSON.stringify(bundled.metadata ?? {})}`,
    );
    const active = activeBySlug.get(bundled.slug);
    if (active) {
      if (!active.enabled) {
        preservedDisabledSkills.push(bundled.slug);
        skillsKeptCustom = true;
        continue;
      }
      if (active.skill.marketplaceSource?.itemKey === stamp.itemKey && active.skill.houseSkill === null) {
        const prevSkillStamp = active.skill.marketplaceSource;
        const prevBundledStamp = stamp.bundledSkills[bundled.slug];
        const sLatest: LatestSkillRelease = {
          itemKey: latest.itemKey,
          listingId: latest.listingId,
          source: latest.source,
          sourceName: latest.sourceName,
          authorName: latest.authorName,
          visibility: latest.visibility,
          version: latest.version,
          releaseHash: skillReleaseHash(bundled),
          slug: bundled.slug,
          description: bundled.description,
          body: bundled.body,
          metadata: bundled.metadata,
        };
        if (!skillSecret) {
          const sRes = await applySkillThreeWaySync({
            deps,
            orgId,
            skillRow: active.skill,
            latest: sLatest,
            actorId: actorId ?? effectiveActor,
          });
          const finalDesc = sRes.skill.description;
          const finalBody = sRes.skill.body;
          const updatedBySibling = Boolean(
            prevSkillStamp.version === latest.version &&
              prevSkillStamp.releaseHash === sLatest.releaseHash &&
              prevBundledStamp &&
              (prevBundledStamp.description.w !== partHash(finalDesc) ||
                prevBundledStamp.instructions.w !== partHash(finalBody)) &&
              !locallyEdited(sRes.nextStamp.parts.description, finalDesc) &&
              !locallyEdited(sRes.nextStamp.parts.instructions, finalBody),
          );
          if (sRes.updatedParts.length > 0 || updatedBySibling) skillsUpdated = true;
          if (
            sRes.keptCustomParts.length > 0 ||
            locallyEdited(sRes.nextStamp.parts.description, finalDesc) ||
            locallyEdited(sRes.nextStamp.parts.instructions, finalBody)
          ) {
            skillsKeptCustom = true;
          }
          nextBundledSkills[bundled.slug] = {
            skillId: active.skill.id,
            description: sRes.nextStamp.parts.description,
            instructions: sRes.nextStamp.parts.instructions,
          };
          attachedReleased.push({
            slug: bundled.slug,
            name: bundled.slug,
            description: finalDesc,
            body: finalBody,
          });
        }
      }
      continue;
    }

    // Skill is not active on this agent: check if it was disabled or deleted/detached earlier.
    const prior = anyBySlug.get(bundled.slug);
    if (prior && !prior.enabled) {
      preservedDisabledSkills.push(bundled.slug);
      skillsKeptCustom = true;
      continue;
    }
    if (stamp.releasedSkillSlugs.includes(bundled.slug)) {
      skillsKeptCustom = true;
      continue;
    }
    if (stamp.includeSkills === false || skillSecret) {
      if (stamp.includeSkills === false) skillsKeptCustom = true;
      continue;
    }

    // Brand-new skill in this release: attach it safely (without overwriting an unrelated team skill).
    const [teamRow] = await db
      .select()
      .from(skills)
      .where(and(eq(skills.orgId, orgId), eq(skills.slug, bundled.slug), skillsOf(null), isNull(skills.deletedAt)));

    let targetSkillId: string | null = null;
    if (teamRow) {
      targetSkillId = teamRow.id;
      attachedReleased.push({
        slug: teamRow.slug,
        name: teamRow.name,
        description: teamRow.description,
        body: teamRow.body,
      });
    } else if (effectiveActor && effectiveMembership) {
      const owner = canManage ? null : effectiveActor;
      const [personalExisting] =
        owner !== null
          ? await db
              .select()
              .from(skills)
              .where(
                and(eq(skills.orgId, orgId), eq(skills.slug, bundled.slug), skillsOf(owner), isNull(skills.deletedAt)),
              )
          : [undefined];

      if (personalExisting) {
        targetSkillId = personalExisting.id;
        attachedReleased.push({
          slug: personalExisting.slug,
          name: personalExisting.name,
          description: personalExisting.description,
          body: personalExisting.body,
        });
      } else {
        const detail = await saveSkill(skillDeps, effectiveActor, orgId, {
          name: bundled.slug,
          description: bundled.description,
          body: bundled.body,
          metadata: { ...(bundled.metadata ?? {}), marketplaceBot: stamp.itemKey },
          source: "manual",
          owner,
          resetDeletedAssignments: true,
          ...(owner ? { autoEnablePersonal: false } : {}),
        });
        const newSkillStamp: schema.SkillMarketplaceStamp = {
          stampVersion: 1,
          itemKey: stamp.itemKey,
          listingId: stamp.listingId,
          sourceKind: "bot_bundle",
          bundledSlug: bundled.slug,
          source: latest.source,
          sourceName: latest.sourceName,
          authorName: latest.authorName,
          visibility: latest.visibility,
          version: latest.version,
          releaseHash: skillReleaseHash(bundled),
          ...(stamp.locale ? { locale: stamp.locale } : {}),
          autoUpdate: stamp.autoUpdate,
          parts: {
            name: pair(bundled.slug, detail.name),
            description: pair(bundled.description, detail.description),
            instructions: pair(bundled.body, detail.body),
          },
          installedAt: nowIso,
          syncedAt: nowIso,
        };
        await db.update(skills).set({ marketplaceSource: newSkillStamp }).where(eq(skills.id, detail.id));
        nextBundledSkills[bundled.slug] = {
          skillId: detail.id,
          description: newSkillStamp.parts.description,
          instructions: newSkillStamp.parts.instructions,
        };
        attachedReleased.push({
          slug: detail.name,
          name: detail.name,
          description: detail.description,
          body: detail.body,
        });
        targetSkillId = detail.id;
      }
    }

    if (targetSkillId) {
      const [existingEdge] = await db
        .select({ enabled: agentSkills.enabled })
        .from(agentSkills)
        .where(and(eq(agentSkills.agentId, agent.id), eq(agentSkills.skillId, targetSkillId)));
      if (existingEdge && !existingEdge.enabled) {
        preservedDisabledSkills.push(bundled.slug);
        skillsKeptCustom = true;
      } else if (!existingEdge) {
        await db
          .insert(agentSkills)
          .values({ orgId, agentId: agent.id, skillId: targetSkillId, enabled: true })
          .onConflictDoNothing();
        addedSkills.push(bundled.slug);
        skillsUpdated = true;
      }
    }
  }

  for (const [slug, bStamp] of Object.entries(stamp.bundledSkills)) {
    const active = activeBySlug.get(slug);
    if (!active?.enabled) {
      skillsKeptCustom = true;
    } else if (
      active.skill.marketplaceSource?.itemKey !== stamp.itemKey &&
      (locallyEdited(bStamp.description, active.skill.description) ||
        locallyEdited(bStamp.instructions, active.skill.body))
    ) {
      skillsKeptCustom = true;
    }
  }

  if (skillsUpdated) updatedParts.push("skills");
  if (skillsKeptCustom && publisherChanged(nextParts.skills, released.skills)) {
    keptCustomParts.push("skills");
  }
  if (!skillsKeptCustom && publisherChanged(nextParts.skills, released.skills)) {
    nextParts.skills = pair(released.skills, normalizeBundledSkills(attachedReleased));
  }

  const nextReleasedSkillSlugs = [...new Set([...stamp.releasedSkillSlugs, ...latest.skills.map((s) => s.slug)])];

  const nextStamp: schema.AgentMarketplaceStamp = {
    ...stamp,
    sourceName: latest.sourceName,
    authorName: latest.authorName,
    visibility: latest.visibility,
    version: latest.version,
    releaseHash: latest.releaseHash,
    parts: nextParts,
    releasedSkillSlugs: nextReleasedSkillSlugs,
    bundledSkills: nextBundledSkills,
    knowledgeItemIds: nextKnowledgeIds,
    syncedAt: nowIso,
    lastSync: {
      at: nowIso,
      fromVersion: stamp.version,
      toVersion: latest.version,
      updatedParts,
      keptCustomParts,
      addedSkills,
      preservedDisabledSkills,
    },
  };

  const [updatedAgent] = await db
    .update(agents)
    .set({
      ...agentSet,
      marketplaceSource: nextStamp,
      updatedAt: nowDate,
    })
    .where(and(eq(agents.id, agent.id), eq(agents.orgId, orgId)))
    .returning();
  caches.agents.delete(`${orgId}:${agent.id}`);
  caches.agents.delete(`${orgId}:team`);

  await db
    .update(marketplaceInstalls)
    .set({
      version: latest.version,
      releaseHash: latest.releaseHash,
      partHashes: nextParts,
      syncedAt: nowDate,
    })
    .where(and(eq(marketplaceInstalls.orgId, orgId), eq(marketplaceInstalls.agentId, agent.id)));

  await recordAudit(db, {
    orgId,
    actor: actorId ? { type: "person", id: actorId } : { type: "system", id: MARKETPLACE_SYNC_LISTING_JOB },
    action: "marketplace.bot_synced",
    target: { type: "agent", id: agent.id },
    details: {
      itemId: stamp.itemKey,
      fromVersion: stamp.version,
      toVersion: latest.version,
      updatedParts,
      keptCustomParts,
      addedSkills,
      preservedDisabledSkills,
    },
  });
  await publishAgentsChanged(deps.pubsub, orgId);

  const finalAgent = updatedAgent ?? { ...agent, ...agentSet, marketplaceSource: nextStamp };
  const [, refreshedSkills] = await Promise.all([
    Promise.resolve(finalKnowledgeRows),
    db
      .select({ enabled: agentSkills.enabled, skill: skills })
      .from(agentSkills)
      .innerJoin(skills, eq(skills.id, agentSkills.skillId))
      .where(and(eq(agentSkills.orgId, orgId), eq(agentSkills.agentId, agent.id))),
  ]);
  const finalKnowledgeMap = new Map(finalKnowledgeRows.map((r) => [r.id, r]));
  const finalSkillsSnap = refreshedSkills.map((r) => ({
    skillId: r.skill.id,
    slug: r.skill.slug,
    description: r.skill.description,
    body: r.skill.body,
    enabled: r.enabled,
    deletedAt: r.skill.deletedAt,
    marketplaceSource: r.skill.marketplaceSource,
  }));

  return {
    agentId: agent.id,
    updated: updatedParts.length > 0 || addedSkills.length > 0 || stamp.version !== latest.version,
    fromVersion: stamp.version,
    toVersion: latest.version,
    updatedParts,
    keptCustomParts,
    addedSkills,
    preservedDisabledSkills,
    origin: evaluateBotOrigin(finalAgent, nextStamp, latest, finalKnowledgeMap, finalSkillsSnap),
  };
}

/** Explicitly synchronizes a Marketplace-installed agent with the latest release using 3-way hash merging. */
export async function syncMarketplaceAgent(
  deps: MarketplaceDeps,
  actorId: string,
  orgId: string,
  agentId: string,
): Promise<MarketplaceAgentSyncResult> {
  const { db } = deps;
  const membership = await requirePermission(db, actorId, orgId, "read");
  if (!UUID_RE.test(agentId)) throw new NotFoundError("Agent not found");

  const [agent] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId), isNull(agents.deletedAt), isNull(agents.archivedAt)));
  if (!agent) throw new NotFoundError("Agent not found");

  if (!editsAgent(agent, actorId, membership)) {
    throw new ForbiddenError("Only who can edit the agent can sync its Marketplace updates");
  }
  const stamp = agent.marketplaceSource;
  if (!stamp) {
    throw new ValidationError("This agent was not installed from the Marketplace", "marketplace.not_installed");
  }

  const latest = await resolveLatestBotForStamp(db, orgId, stamp);
  if (!latest) {
    throw new NotFoundError("The original Marketplace listing is no longer available");
  }

  return applyBotThreeWaySync({ deps, orgId, agent, latest, actorId, membership });
}

/** Explicitly synchronizes a Marketplace-installed skill with the latest release using 3-way hash merging. */
export async function syncMarketplaceSkill(
  deps: MarketplaceDeps,
  actorId: string,
  orgId: string,
  skillId: string,
): Promise<MarketplaceSkillSyncResult> {
  const { db } = deps;
  const membership = await requirePermission(db, actorId, orgId, "read");
  if (!UUID_RE.test(skillId)) throw new NotFoundError("Skill not found");

  const [skillRow] = await db
    .select()
    .from(skills)
    .where(and(eq(skills.id, skillId), eq(skills.orgId, orgId), isNull(skills.deletedAt)));
  if (!skillRow) throw new NotFoundError("Skill not found");

  if (skillRow.ownerUserId) {
    if (skillRow.ownerUserId !== actorId) throw new NotFoundError("Skill not found");
  } else if (!can(membership, "manage_agents")) {
    throw new ForbiddenError("Only people who manage agents can sync team skills");
  }

  const stamp = skillRow.marketplaceSource;
  if (!stamp) {
    throw new ValidationError("This skill was not installed from the Marketplace", "marketplace.not_installed");
  }

  const latest = await resolveLatestSkillForStamp(db, orgId, stamp, skillRow.slug);
  if (!latest) {
    throw new NotFoundError("The original Marketplace listing is no longer available");
  }

  const res = await applySkillThreeWaySync({ deps, orgId, skillRow, latest, actorId });
  return {
    skillId: res.skillId,
    updated: res.updated,
    fromVersion: res.fromVersion,
    toVersion: res.toVersion,
    updatedParts: res.updatedParts,
    keptCustomParts: res.keptCustomParts,
    origin: res.origin,
  };
}

/** Safely syncs all editable Marketplace agents and skills in `orgId` that have an available update. */
export async function syncOrgMarketplaceInstalls(
  deps: MarketplaceDeps,
  actorId: string,
  orgId: string,
): Promise<MarketplaceOrgSyncResult> {
  const { db } = deps;
  const membership = await requirePermission(db, actorId, orgId, "read");
  const canManage = can(membership, "manage_agents");

  const [agentRows, skillRows] = await Promise.all([
    db
      .select()
      .from(agents)
      .where(and(eq(agents.orgId, orgId), isNull(agents.deletedAt), isNull(agents.archivedAt))),
    db
      .select()
      .from(skills)
      .where(and(eq(skills.orgId, orgId), isNull(skills.deletedAt))),
  ]);

  const syncedAgents: MarketplaceAgentSyncResult[] = [];
  for (const agent of agentRows) {
    const stamp = agent.marketplaceSource;
    if (!stamp || !editsAgent(agent, actorId, membership)) continue;
    const latest = await resolveLatestBotForStamp(db, orgId, stamp);
    if (!latest || (latest.version === stamp.version && latest.releaseHash === stamp.releaseHash)) continue;
    syncedAgents.push(await applyBotThreeWaySync({ deps, orgId, agent, latest, actorId, membership }));
  }

  const syncedSkills: MarketplaceSkillSyncResult[] = [];
  for (const skillRow of skillRows) {
    const stamp = skillRow.marketplaceSource;
    if (stamp?.sourceKind !== "skill") continue;
    if (skillRow.ownerUserId ? skillRow.ownerUserId !== actorId : !canManage) continue;
    const latest = await resolveLatestSkillForStamp(db, orgId, stamp, skillRow.slug);
    if (!latest || (latest.version === stamp.version && latest.releaseHash === stamp.releaseHash)) continue;
    const res = await applySkillThreeWaySync({ deps, orgId, skillRow, latest, actorId });
    syncedSkills.push({
      skillId: res.skillId,
      updated: res.updated,
      fromVersion: res.fromVersion,
      toVersion: res.toVersion,
      updatedParts: res.updatedParts,
      keptCustomParts: res.keptCustomParts,
      origin: res.origin,
    });
  }

  return { agents: syncedAgents, skills: syncedSkills };
}

/** Toggles automatic Marketplace 3-way updates on an installed agent. */
export async function setMarketplaceAgentAutoUpdate(
  db: Database,
  actorId: string,
  orgId: string,
  agentId: string,
  enabled: boolean,
): Promise<MarketplaceOriginView | null> {
  const membership = await requirePermission(db, actorId, orgId, "read");
  if (!UUID_RE.test(agentId)) throw new NotFoundError("Agent not found");
  const [agent] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.id, agentId), eq(agents.orgId, orgId), isNull(agents.deletedAt), isNull(agents.archivedAt)));
  if (!agent) throw new NotFoundError("Agent not found");
  if (!editsAgent(agent, actorId, membership)) {
    throw new ForbiddenError("Only who can edit the agent changes its auto-update setting");
  }
  const stamp = agent.marketplaceSource;
  if (!stamp)
    throw new ValidationError("This agent was not installed from the Marketplace", "marketplace.not_installed");

  const nextStamp: schema.AgentMarketplaceStamp = { ...stamp, autoUpdate: enabled };
  const [updated] = await db
    .update(agents)
    .set({ marketplaceSource: nextStamp, updatedAt: new Date() })
    .where(and(eq(agents.id, agent.id), eq(agents.orgId, orgId)))
    .returning();
  caches.agents.delete(`${orgId}:${agent.id}`);
  caches.agents.delete(`${orgId}:team`);

  const target = updated ?? { ...agent, marketplaceSource: nextStamp };
  const latest = await resolveLatestBotForStamp(db, orgId, nextStamp);
  const [kRows, sRows] = await Promise.all([
    nextStamp.knowledgeItemIds.length > 0
      ? db
          .select()
          .from(contextItems)
          .where(and(eq(contextItems.orgId, orgId), inArray(contextItems.id, nextStamp.knowledgeItemIds)))
      : Promise.resolve([]),
    db
      .select({ enabled: agentSkills.enabled, skill: skills })
      .from(agentSkills)
      .innerJoin(skills, eq(skills.id, agentSkills.skillId))
      .where(and(eq(agentSkills.orgId, orgId), eq(agentSkills.agentId, target.id))),
  ]);
  return evaluateBotOrigin(
    target,
    nextStamp,
    latest,
    new Map(kRows.map((r) => [r.id, r])),
    sRows.map((r) => ({
      skillId: r.skill.id,
      slug: r.skill.slug,
      description: r.skill.description,
      body: r.skill.body,
      enabled: r.enabled,
      deletedAt: r.skill.deletedAt,
      marketplaceSource: r.skill.marketplaceSource,
    })),
  );
}

/** Toggles automatic Marketplace 3-way updates on an installed skill. */
export async function setMarketplaceSkillAutoUpdate(
  db: Database,
  actorId: string,
  orgId: string,
  skillId: string,
  enabled: boolean,
): Promise<MarketplaceOriginView | null> {
  const membership = await requirePermission(db, actorId, orgId, "read");
  if (!UUID_RE.test(skillId)) throw new NotFoundError("Skill not found");
  const [skillRow] = await db
    .select()
    .from(skills)
    .where(and(eq(skills.id, skillId), eq(skills.orgId, orgId), isNull(skills.deletedAt)));
  if (!skillRow) throw new NotFoundError("Skill not found");

  if (skillRow.ownerUserId) {
    if (skillRow.ownerUserId !== actorId) throw new NotFoundError("Skill not found");
  } else if (!can(membership, "manage_agents")) {
    throw new ForbiddenError("Only people who manage agents can change skill auto-update");
  }

  const stamp = skillRow.marketplaceSource;
  if (!stamp)
    throw new ValidationError("This skill was not installed from the Marketplace", "marketplace.not_installed");

  const nextStamp: schema.SkillMarketplaceStamp = { ...stamp, autoUpdate: enabled };
  const [updated] = await db
    .update(skills)
    .set({ marketplaceSource: nextStamp, updatedAt: new Date() })
    .where(and(eq(skills.id, skillRow.id), eq(skills.orgId, orgId)))
    .returning();
  const target = updated ?? { ...skillRow, marketplaceSource: nextStamp };
  const latest = await resolveLatestSkillForStamp(db, orgId, nextStamp, target.slug);
  return evaluateSkillOrigin(target, nextStamp, latest);
}

/**
 * Outbox worker job `marketplace.sync_listing`: automatically propagates a newly published listing version
 * via 3-way hash merge to all active installs across open workspaces with `autoUpdate` enabled.
 */
export async function runMarketplaceListingSync(
  deps: MarketplaceDeps,
  listingId: string,
): Promise<{ syncedAgents: number; syncedSkills: number }> {
  const { db } = deps;
  if (!UUID_RE.test(listingId)) return { syncedAgents: 0, syncedSkills: 0 };

  const [listing] = await db.select().from(marketplaceListings).where(eq(marketplaceListings.id, listingId));
  if (!listing) return { syncedAgents: 0, syncedSkills: 0 };

  let syncedAgents = 0;
  let syncedSkills = 0;

  if (listing.kind === "bot" && isBotPayload(listing.payload)) {
    const latest = latestBotFromListing(listing);
    if (!latest) return { syncedAgents: 0, syncedSkills: 0 };

    const candidates = await db
      .select({ agent: agents })
      .from(agents)
      .innerJoin(organizations, eq(organizations.id, agents.orgId))
      .where(
        and(
          openOrg,
          isNull(agents.deletedAt),
          isNull(agents.archivedAt),
          sql`${agents.marketplaceSource}->>'listingId' = ${listingId}`,
          listing.visibility === "public" || listing.shareId ? undefined : eq(agents.orgId, listing.orgId),
        ),
      );

    for (const { agent } of candidates) {
      const stamp = agent.marketplaceSource;
      if (!stamp || stamp.autoUpdate === false) continue;
      if (stamp.version === latest.version && stamp.releaseHash === latest.releaseHash) continue;
      try {
        const res = await applyBotThreeWaySync({
          deps,
          orgId: agent.orgId,
          agent,
          latest,
          actorId: null,
          membership: null,
        });
        if (res.updated) syncedAgents += 1;
      } catch (error) {
        console.warn("[marketplace] background bot sync failed", { agentId: agent.id, error });
      }
    }
  } else if (listing.kind === "skill" && isSkillPayload(listing.payload)) {
    const latest = latestSkillFromListing(listing);
    if (!latest) return { syncedAgents: 0, syncedSkills: 0 };

    const candidates = await db
      .select({ skill: skills })
      .from(skills)
      .innerJoin(organizations, eq(organizations.id, skills.orgId))
      .where(
        and(
          openOrg,
          isNull(skills.deletedAt),
          sql`${skills.marketplaceSource}->>'listingId' = ${listingId}`,
          listing.visibility === "public" || listing.shareId ? undefined : eq(skills.orgId, listing.orgId),
        ),
      );

    for (const { skill } of candidates) {
      const stamp = skill.marketplaceSource;
      if (stamp?.sourceKind !== "skill" || stamp.autoUpdate === false) continue;
      if (stamp.version === latest.version && stamp.releaseHash === latest.releaseHash) continue;
      try {
        const res = await applySkillThreeWaySync({
          deps,
          orgId: skill.orgId,
          skillRow: skill,
          latest,
          actorId: null,
        });
        if (res.updated) syncedSkills += 1;
      } catch (error) {
        console.warn("[marketplace] background skill sync failed", { skillId: skill.id, error });
      }
    }
  }

  return { syncedAgents, syncedSkills };
}

/**
 * A feed item's new version reaching what was installed from it (docs/adr/doug-0151-marketplace-feed.md): the same
 * 3-way merge as a listing's, in every open workspace, for installs with `autoUpdate`. Run after the feed was read.
 */
export async function runMarketplaceFeedItemSync(
  deps: MarketplaceDeps,
  feedId: string,
): Promise<{ syncedAgents: number; syncedSkills: number }> {
  const { db } = deps;
  if (!UUID_RE.test(feedId)) return { syncedAgents: 0, syncedSkills: 0 };
  const [item] = await db.select().from(marketplaceFeedRemote).where(eq(marketplaceFeedRemote.id, feedId));
  if (!item) return { syncedAgents: 0, syncedSkills: 0 };
  const itemKey = feedItemKey(item.id);
  let syncedAgents = 0;
  let syncedSkills = 0;

  if (item.kind === "bot") {
    const latest = latestBotFromFeed(item);
    if (!latest) return { syncedAgents, syncedSkills };
    const candidates = await db
      .select({ agent: agents })
      .from(agents)
      .innerJoin(organizations, eq(organizations.id, agents.orgId))
      .where(
        and(
          openOrg,
          isNull(agents.deletedAt),
          isNull(agents.archivedAt),
          sql`${agents.marketplaceSource}->>'itemKey' = ${itemKey}`,
        ),
      );
    for (const { agent } of candidates) {
      const stamp = agent.marketplaceSource;
      if (!stamp || stamp.autoUpdate === false) continue;
      if (stamp.version === latest.version && stamp.releaseHash === latest.releaseHash) continue;
      try {
        const res = await applyBotThreeWaySync({
          deps,
          orgId: agent.orgId,
          agent,
          latest,
          actorId: null,
          membership: null,
        });
        if (res.updated) syncedAgents += 1;
      } catch (error) {
        console.warn("[marketplace] background feed bot sync failed", { agentId: agent.id, error });
      }
    }
  } else {
    const latest = latestSkillFromFeed(item);
    if (!latest) return { syncedAgents, syncedSkills };
    const candidates = await db
      .select({ skill: skills })
      .from(skills)
      .innerJoin(organizations, eq(organizations.id, skills.orgId))
      .where(and(openOrg, isNull(skills.deletedAt), sql`${skills.marketplaceSource}->>'itemKey' = ${itemKey}`));
    for (const { skill } of candidates) {
      const stamp = skill.marketplaceSource;
      if (stamp?.sourceKind !== "skill" || stamp.autoUpdate === false) continue;
      if (stamp.version === latest.version && stamp.releaseHash === latest.releaseHash) continue;
      try {
        const res = await applySkillThreeWaySync({ deps, orgId: skill.orgId, skillRow: skill, latest, actorId: null });
        if (res.updated) syncedSkills += 1;
      } catch (error) {
        console.warn("[marketplace] background feed skill sync failed", { skillId: skill.id, error });
      }
    }
  }
  return { syncedAgents, syncedSkills };
}
