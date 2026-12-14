import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import {
  createAgent,
  createOrganization,
  deleteMarketplaceListing,
  drainOutbox,
  ForbiddenError,
  getAgent,
  importMarketplaceBot,
  importMarketplaceSkill,
  insertContextItem,
  listMarketplaceCatalog,
  listSkills,
  locallyEdited,
  type MarketplaceDeps,
  marketplaceOriginForAgent,
  marketplaceOriginForSkill,
  pair,
  partHash,
  publishBotToMarketplace,
  publisherChanged,
  publishMarketplaceListingVersion,
  publishSkillToMarketplace,
  saveSkill,
  setAgentSkills,
  setMarketplaceAgentAutoUpdate,
  setMarketplaceSkillAutoUpdate,
  syncMarketplaceAgent,
  syncMarketplaceSkill,
  syncOrgMarketplaceInstalls,
  takesRelease,
  updateAgent,
  updateSkill,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture | undefined;
afterEach(async () => {
  await f?.close();
  f = undefined;
});

const mpDeps = (fx: Fixture): MarketplaceDeps => ({
  db: fx.db,
  blobs: fx.artifactDeps.blobs,
  pubsub: fx.pubsub,
});

const skillDeps = (fx: Fixture) => ({
  db: fx.db,
  blobs: fx.artifactDeps.blobs,
  pubsub: fx.pubsub,
});

describe("marketplace 3-way part hash helpers", () => {
  test("computes deterministic canonical hashes and evaluates takesRelease accurately", () => {
    const a = partHash({ z: 1, a: [2, { c: true, b: false }] });
    const b = partHash({ a: [2, { b: false, c: true }], z: 1 });
    expect(a).toBe(b);

    const v1Pair = pair("Original instructions", "Original instructions");
    expect(publisherChanged(v1Pair, "Original instructions")).toBe(false);
    expect(publisherChanged(v1Pair, "Updated v2 instructions")).toBe(true);
    expect(locallyEdited(v1Pair, "Original instructions")).toBe(false);
    expect(locallyEdited(v1Pair, "Custom local instructions")).toBe(true);

    // Takes release only when BOTH publisher changed (new !== r) AND local is unedited (curr === w).
    expect(takesRelease(v1Pair, "Original instructions", "Original instructions")).toBe(false);
    expect(takesRelease(v1Pair, "Updated v2 instructions", "Original instructions")).toBe(true);
    expect(takesRelease(v1Pair, "Updated v2 instructions", "Custom local instructions")).toBe(false);

    // When local reverts back to `w`, future publisher release applies safely.
    expect(takesRelease(v1Pair, "Updated v3 instructions", "Original instructions")).toBe(true);
  });
});

describe("marketplace 3-way provenance stamping & sync", () => {
  test("stamps provenance on bot & skill imports including custom name and partial flags", async () => {
    f = await setup();

    const imported = await importMarketplaceBot(mpDeps(f), f.owner.id, f.org.id, "builtin-bot-maia", {
      name: "Maia Customizada",
      includeSkills: false,
      includeKnowledge: false,
      locale: "pt-BR",
    });

    const stamp = imported.agent.marketplaceSource;
    expect(stamp).toBeTruthy();
    expect(stamp?.itemKey).toBe("builtin-bot-maia");
    expect(stamp?.version).toBe(1);
    expect(stamp?.autoUpdate).toBe(true);
    expect(stamp?.includeSkills).toBe(false);
    expect(stamp?.includeKnowledge).toBe(false);

    const origin = await marketplaceOriginForAgent(f.db, f.org.id, imported.agent);
    expect(origin?.status).toBe("up_to_date");
    expect(origin?.installedVersion).toBe(1);
    expect(origin?.customizedParts).toContain("name");
    expect(origin?.customizedParts).toContain("skills");
    expect(origin?.customizedParts).toContain("knowledge");

    const standalone = await importMarketplaceSkill(mpDeps(f), f.owner.id, f.org.id, "builtin-skill-resumo-executivo", {
      agentIds: [f.agent.id],
      autoUpdate: false,
    });
    expect(standalone.skill.marketplace?.status).toBe("up_to_date");
    expect(standalone.skill.marketplace?.autoUpdate).toBe(false);

    const [standaloneRow] = await f.db.select().from(schema.skills).where(eq(schema.skills.id, standalone.skill.id));
    expect(standaloneRow?.marketplaceSource?.sourceKind).toBe("skill");
    expect(standaloneRow?.marketplaceSource?.autoUpdate).toBe(false);

    if (!standaloneRow) throw new Error("Expected standalone skill row");
    const sOrigin = await marketplaceOriginForSkill(f.db, f.org.id, standaloneRow);
    expect(sOrigin?.status).toBe("up_to_date");
    expect(sOrigin?.autoUpdate).toBe(false);
  });

  test("clean v1 -> v2 update updates untouched parts while sparing unrelated workspace skills & memories", async () => {
    const fx = await setup();
    f = fx;

    const sourceAgent = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      {
        name: "Release Bot",
        handle: "relbot",
        role: "Initial Role v1",
        instructions: "Instructions v1",
      },
      { model: "claude-sonnet-5-5" },
    );
    const skillAlpha = await saveSkill(skillDeps(f), f.owner.id, f.org.id, {
      name: "skill-alpha",
      description: "Alpha desc v1",
      body: "Alpha body v1",
      metadata: {},
      source: "manual",
    });
    const unrelatedSkill = await saveSkill(skillDeps(f), f.owner.id, f.org.id, {
      name: "workspace-local-skill",
      description: "Workspace private tool",
      body: "Do not touch workspace skill",
      metadata: {},
      source: "manual",
    });
    await setAgentSkills(f.db, f.owner.id, f.org.id, sourceAgent.id, [{ skillId: skillAlpha.id, enabled: true }]);
    await f.db.transaction(async (tx) => {
      await insertContextItem(tx, {
        orgId: fx.org.id,
        kind: "lesson",
        scopeType: "agent",
        scopeId: sourceAgent.id,
        agentId: sourceAgent.id,
        title: "Rule v1",
        content: "Knowledge content v1",
        pinned: true,
        createdByKind: "person",
        createdById: fx.owner.id,
      });
    });

    const listing = await publishBotToMarketplace(f.db, f.owner.id, f.org.id, {
      agentId: sourceAgent.id,
      name: "Release Bot",
      summary: "Published bot",
      category: "operations",
      visibility: "public",
    });
    expect(listing.version).toBe(1);

    // Import into second workspace cleanly.
    const { organization: orgB } = await createOrganization(f.db, f.owner.id, { name: "Org B" });
    const preExistingSkillB = await saveSkill(skillDeps(f), f.owner.id, orgB.id, {
      name: "unrelated-org-skill",
      description: "Org B own skill",
      body: "Keep Org B body",
      metadata: {},
      source: "manual",
    });
    const imported = await importMarketplaceBot(mpDeps(f), f.owner.id, orgB.id, listing.itemId, {
      autoUpdate: false,
    });

    // Add local memory + unrelated skill to imported bot in Org B.
    let localMemoryId = "";
    await f.db.transaction(async (tx) => {
      const m = await insertContextItem(tx, {
        orgId: orgB.id,
        kind: "fact",
        scopeType: "agent",
        scopeId: imported.agent.id,
        agentId: imported.agent.id,
        title: "Local office note",
        content: "Local Wi-Fi is Corp-5G",
        createdByKind: "person",
        createdById: fx.owner.id,
      });
      localMemoryId = m.id;
    });
    await setAgentSkills(f.db, f.owner.id, orgB.id, imported.agent.id, [
      { skillId: preExistingSkillB.id, enabled: true },
    ]);

    // Update source bot in Org A and publish v2.
    await updateAgent(f.db, f.owner.id, f.org.id, sourceAgent.id, {
      name: "Release Bot Pro",
      role: "Role v2",
      instructions: "Instructions v2",
    });
    await updateSkill(skillDeps(f), f.owner.id, f.org.id, skillAlpha.id, {
      description: "Alpha desc v2",
      body: "Alpha body v2",
    });
    await f.db
      .update(schema.contextItems)
      .set({ content: "Knowledge content v2", title: "Rule v2" })
      .where(and(eq(schema.contextItems.orgId, f.org.id), eq(schema.contextItems.agentId, sourceAgent.id)));

    const v2Listing = await publishMarketplaceListingVersion(f.db, f.owner.id, f.org.id, listing.id, {
      name: "Release Bot Pro",
    });
    expect(v2Listing.version).toBe(2);

    const beforeOrigin = await marketplaceOriginForAgent(f.db, orgB.id, imported.agent);
    expect(beforeOrigin?.status).toBe("update_available");
    expect(beforeOrigin?.latestVersion).toBe(2);

    const syncRes = await syncMarketplaceAgent(mpDeps(f), f.owner.id, orgB.id, imported.agent.id);
    expect(syncRes.updated).toBe(true);
    expect(syncRes.fromVersion).toBe(1);
    expect(syncRes.toVersion).toBe(2);
    expect(syncRes.updatedParts).toEqual(
      expect.arrayContaining(["name", "description", "instructions", "knowledge", "skills"]),
    );
    expect(syncRes.keptCustomParts).toEqual([]);
    expect(syncRes.origin.status).toBe("up_to_date");

    const updatedAgent = await getAgent(f.db, orgB.id, imported.agent.id);
    expect(updatedAgent?.name).toBe("Release Bot Pro");
    expect(updatedAgent?.role).toBe("Role v2");
    expect(updatedAgent?.instructions).toBe("Instructions v2");
    expect(updatedAgent?.marketplaceSource?.version).toBe(2);

    // Local memory and unrelated skills are untouched.
    const [localMem] = await f.db.select().from(schema.contextItems).where(eq(schema.contextItems.id, localMemoryId));
    expect(localMem?.content).toBe("Local Wi-Fi is Corp-5G");
    const [keptSkill] = await f.db.select().from(schema.skills).where(eq(schema.skills.id, preExistingSkillB.id));
    expect(keptSkill?.body).toBe("Keep Org B body");
    expect(unrelatedSkill.name).toBe("workspace-local-skill");
  });

  test("preserves local customizations across v1 -> v2 -> v3 and clears conflict if reverted to w", async () => {
    const fx = await setup();
    f = fx;

    const src = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Evolving Bot", handle: "evolv", role: "Role v1", instructions: "Instructions v1" },
      { model: "claude-sonnet-5-5" },
    );
    await f.db.transaction(async (tx) => {
      await insertContextItem(tx, {
        orgId: fx.org.id,
        kind: "lesson",
        scopeType: "agent",
        scopeId: src.id,
        agentId: src.id,
        title: "Policy",
        content: "Knowledge v1",
        createdByKind: "person",
        createdById: fx.owner.id,
      });
    });
    const listing = await publishBotToMarketplace(f.db, f.owner.id, f.org.id, {
      agentId: src.id,
      name: "Evolving Bot",
      category: "engineering",
      visibility: "public",
    });

    const { organization: orgB } = await createOrganization(f.db, f.owner.id, { name: "Consumer Org" });
    const imported = await importMarketplaceBot(mpDeps(f), f.owner.id, orgB.id, listing.itemId, {
      autoUpdate: false,
    });

    // Customize name, instructions, and seeded knowledge locally (keep role unedited).
    await updateAgent(f.db, f.owner.id, orgB.id, imported.agent.id, {
      name: "My Custom Name",
      instructions: "My Custom Instructions",
    });
    const kId = imported.agent.marketplaceSource?.knowledgeItemIds[0];
    if (!kId) throw new Error("Expected seeded knowledge item id");
    await f.db
      .update(schema.contextItems)
      .set({ content: "Local custom knowledge" })
      .where(eq(schema.contextItems.id, kId));

    // Publisher releases v2 changing EVERYTHING.
    await updateAgent(f.db, f.owner.id, f.org.id, src.id, {
      name: "Upstream Name v2",
      role: "Upstream Role v2",
      instructions: "Upstream Instructions v2",
    });
    await f.db
      .update(schema.contextItems)
      .set({ content: "Upstream Knowledge v2" })
      .where(and(eq(schema.contextItems.orgId, f.org.id), eq(schema.contextItems.agentId, src.id)));
    await publishMarketplaceListingVersion(f.db, f.owner.id, f.org.id, listing.id, { name: "Upstream Name v2" });

    // Check origin preview before sync.
    const editedRow = await getAgent(f.db, orgB.id, imported.agent.id);
    if (!editedRow) throw new Error("Expected imported agent");
    const previewOrigin = await marketplaceOriginForAgent(f.db, orgB.id, editedRow);
    expect(previewOrigin?.customizedParts).toEqual(expect.arrayContaining(["name", "instructions", "knowledge"]));
    expect(previewOrigin?.pendingUpdateParts).toEqual(["description"]);
    expect(previewOrigin?.conflictingParts).toEqual(expect.arrayContaining(["name", "instructions", "knowledge"]));

    // Sync v1 -> v2: updates ONLY `description` (`role`), keeps custom name/instructions/knowledge!
    const resV2 = await syncMarketplaceAgent(mpDeps(f), f.owner.id, orgB.id, imported.agent.id);
    expect(resV2.updatedParts).toEqual(["description"]);
    expect(resV2.keptCustomParts).toEqual(expect.arrayContaining(["name", "instructions", "knowledge"]));

    const afterV2 = await getAgent(f.db, orgB.id, imported.agent.id);
    if (!afterV2) throw new Error("Expected synced v2 agent");
    expect(afterV2.name).toBe("My Custom Name");
    expect(afterV2.role).toBe("Upstream Role v2");
    expect(afterV2.instructions).toBe("My Custom Instructions");
    const [kAfterV2] = await f.db.select().from(schema.contextItems).where(eq(schema.contextItems.id, kId));
    expect(kAfterV2?.content).toBe("Local custom knowledge");

    // Crucially: old `{ r, w }` pairs stay intact for customized parts!
    expect(afterV2.marketplaceSource?.parts.instructions.w).toBe(partHash("Instructions v1"));
    expect(afterV2.marketplaceSource?.parts.description.w).toBe(partHash("Upstream Role v2"));

    // Publisher releases v3 changing role and instructions again.
    await updateAgent(f.db, f.owner.id, f.org.id, src.id, {
      role: "Upstream Role v3",
      instructions: "Upstream Instructions v3",
    });
    await publishMarketplaceListingVersion(f.db, f.owner.id, f.org.id, listing.id, { name: "Upstream Name v2" });

    const resV3 = await syncMarketplaceAgent(mpDeps(f), f.owner.id, orgB.id, imported.agent.id);
    expect(resV3.updatedParts).toEqual(["description"]);
    expect(resV3.keptCustomParts).toEqual(expect.arrayContaining(["name", "instructions", "knowledge"]));
    const afterV3 = await getAgent(f.db, orgB.id, imported.agent.id);
    if (!afterV3) throw new Error("Expected synced v3 agent");
    expect(afterV3.role).toBe("Upstream Role v3");
    expect(afterV3.instructions).toBe("My Custom Instructions");

    // If the workspace reverts instructions back to `w` ("Instructions v1") and v4 ships, instructions sync cleanly!
    await updateAgent(f.db, f.owner.id, orgB.id, imported.agent.id, { instructions: "Instructions v1" });
    await updateAgent(f.db, f.owner.id, f.org.id, src.id, { instructions: "Upstream Instructions v4" });
    await publishMarketplaceListingVersion(f.db, f.owner.id, f.org.id, listing.id, { name: "Upstream Name v2" });

    const resV4 = await syncMarketplaceAgent(mpDeps(f), f.owner.id, orgB.id, imported.agent.id);
    expect(resV4.updatedParts).toContain("instructions");
    const afterV4 = await getAgent(f.db, orgB.id, imported.agent.id);
    expect(afterV4?.instructions).toBe("Upstream Instructions v4");
  });

  test("never re-enables disabled skills or revives removed skills, while adding genuinely new v2 skills safely", async () => {
    f = await setup();

    const src = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Skilled Bot", handle: "skilled", role: "Helper", instructions: "Help" },
      { model: "claude-sonnet-5-5" },
    );
    const sKeep = await saveSkill(skillDeps(f), f.owner.id, f.org.id, {
      name: "skill-keep",
      description: "Keep v1",
      body: "Keep body v1",
      metadata: {},
      source: "manual",
    });
    const sTurnOff = await saveSkill(skillDeps(f), f.owner.id, f.org.id, {
      name: "skill-turn-off",
      description: "TurnOff v1",
      body: "TurnOff body v1",
      metadata: {},
      source: "manual",
    });
    const sDetach = await saveSkill(skillDeps(f), f.owner.id, f.org.id, {
      name: "skill-detach",
      description: "Detach v1",
      body: "Detach body v1",
      metadata: {},
      source: "manual",
    });
    await setAgentSkills(f.db, f.owner.id, f.org.id, src.id, [
      { skillId: sKeep.id, enabled: true },
      { skillId: sTurnOff.id, enabled: true },
      { skillId: sDetach.id, enabled: true },
    ]);

    const listing = await publishBotToMarketplace(f.db, f.owner.id, f.org.id, {
      agentId: src.id,
      category: "productivity",
      visibility: "public",
    });

    const { organization: orgB } = await createOrganization(f.db, f.owner.id, { name: "Org Skills" });
    // Pre-existing unrelated team skill matching a skill that v2 will introduce.
    const preExistingNewSlug = await saveSkill(skillDeps(f), f.owner.id, orgB.id, {
      name: "skill-new-v2",
      description: "OrgB custom existing skill",
      body: "OrgB custom body stays intact",
      metadata: {},
      source: "manual",
    });

    const imported = await importMarketplaceBot(mpDeps(f), f.owner.id, orgB.id, listing.itemId, {
      autoUpdate: false,
    });
    const skillsB = await listSkills(f.db, f.owner.id, orgB.id);
    const bTurnOff = skillsB.find((s) => s.name === "skill-turn-off");
    const bDetach = skillsB.find((s) => s.name === "skill-detach");
    const bKeep = skillsB.find((s) => s.name === "skill-keep");
    if (!bTurnOff || !bDetach || !bKeep) throw new Error("Expected bundled skills in org B");

    // Disable `skill-turn-off` and delete edge for `skill-detach`.
    await setAgentSkills(f.db, f.owner.id, orgB.id, imported.agent.id, [{ skillId: bTurnOff.id, enabled: false }]);
    await f.db
      .delete(schema.agentSkills)
      .where(and(eq(schema.agentSkills.agentId, imported.agent.id), eq(schema.agentSkills.skillId, bDetach.id)));

    // Publisher updates all 3 v1 skills AND adds `skill-new-v2` and `skill-brand-new`.
    await updateSkill(skillDeps(f), f.owner.id, f.org.id, sKeep.id, { body: "Keep body v2" });
    await updateSkill(skillDeps(f), f.owner.id, f.org.id, sTurnOff.id, { body: "TurnOff body v2" });
    await updateSkill(skillDeps(f), f.owner.id, f.org.id, sDetach.id, { body: "Detach body v2" });
    const sNewBrand = await saveSkill(skillDeps(f), f.owner.id, f.org.id, {
      name: "skill-brand-new",
      description: "New in v2",
      body: "Brand new v2 body",
      metadata: {},
      source: "manual",
    });
    const sNewColliding = await saveSkill(skillDeps(f), f.owner.id, f.org.id, {
      name: "skill-new-v2",
      description: "Upstream colliding",
      body: "Upstream should not clobber",
      metadata: {},
      source: "manual",
    });
    await setAgentSkills(f.db, f.owner.id, f.org.id, src.id, [
      { skillId: sNewBrand.id, enabled: true },
      { skillId: sNewColliding.id, enabled: true },
    ]);
    await publishMarketplaceListingVersion(f.db, f.owner.id, f.org.id, listing.id);

    const syncRes = await syncMarketplaceAgent(mpDeps(f), f.owner.id, orgB.id, imported.agent.id);
    expect(syncRes.preservedDisabledSkills).toContain("skill-turn-off");
    expect(syncRes.addedSkills).toEqual(expect.arrayContaining(["skill-brand-new", "skill-new-v2"]));

    // Check `agent_skills` state on imported agent.
    const edges = await f.db
      .select({ skillId: schema.agentSkills.skillId, enabled: schema.agentSkills.enabled, slug: schema.skills.slug })
      .from(schema.agentSkills)
      .innerJoin(schema.skills, eq(schema.skills.id, schema.agentSkills.skillId))
      .where(and(eq(schema.agentSkills.orgId, orgB.id), eq(schema.agentSkills.agentId, imported.agent.id)));
    const bySlug = new Map(edges.map((e) => [e.slug, e]));

    expect(bySlug.get("skill-turn-off")?.enabled).toBe(false);
    expect(bySlug.has("skill-detach")).toBe(false);
    expect(bySlug.get("skill-brand-new")?.enabled).toBe(true);
    expect(bySlug.get("skill-new-v2")?.enabled).toBe(true);

    const [keepAfter] = await f.db.select().from(schema.skills).where(eq(schema.skills.id, bKeep.id));
    expect(keepAfter?.body).toBe("Keep body v2");
    const [turnOffAfter] = await f.db.select().from(schema.skills).where(eq(schema.skills.id, bTurnOff.id));
    expect(turnOffAfter?.body).toBe("TurnOff body v1");
    const [preExistingAfter] = await f.db
      .select()
      .from(schema.skills)
      .where(eq(schema.skills.id, preExistingNewSlug.id));
    expect(preExistingAfter?.body).toBe("OrgB custom body stays intact");
  });

  test("converges sibling bots sharing a workspace skill cleanly across releases", async () => {
    f = await setup();

    const src = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Twin Src", handle: "twinsrc", role: "Role v1", instructions: "Instr" },
      { model: "claude-sonnet-5-5" },
    );
    const sharedSkill = await saveSkill(skillDeps(f), f.owner.id, f.org.id, {
      name: "shared-bundle",
      description: "Shared v1",
      body: "Shared body v1",
      metadata: {},
      source: "manual",
    });
    await setAgentSkills(f.db, f.owner.id, f.org.id, src.id, [{ skillId: sharedSkill.id, enabled: true }]);
    const listing = await publishBotToMarketplace(f.db, f.owner.id, f.org.id, {
      agentId: src.id,
      category: "sales",
      visibility: "public",
    });

    const { organization: orgB } = await createOrganization(f.db, f.owner.id, { name: "Sibling Org" });
    const botA = await importMarketplaceBot(mpDeps(f), f.owner.id, orgB.id, listing.itemId, {
      name: "Bot A",
      autoUpdate: false,
    });
    const botB = await importMarketplaceBot(mpDeps(f), f.owner.id, orgB.id, listing.itemId, {
      name: "Bot B",
      autoUpdate: false,
    });

    // Release v2 updating shared skill.
    await updateSkill(skillDeps(f), f.owner.id, f.org.id, sharedSkill.id, { body: "Shared body v2" });
    await publishMarketplaceListingVersion(f.db, f.owner.id, f.org.id, listing.id);

    const syncA = await syncMarketplaceAgent(mpDeps(f), f.owner.id, orgB.id, botA.agent.id);
    expect(syncA.updatedParts).toContain("skills");

    // Bot B also syncs cleanly against the already-upgraded workspace skill without false customization!
    const syncB = await syncMarketplaceAgent(mpDeps(f), f.owner.id, orgB.id, botB.agent.id);
    expect(syncB.updatedParts).toContain("skills");
    expect(syncB.origin.customizedParts).not.toContain("skills");
    expect(syncB.origin.status).toBe("up_to_date");
  });

  test("standalone skill 3-way sync preserves custom body while updating description", async () => {
    f = await setup();

    const s = await saveSkill(skillDeps(f), f.owner.id, f.org.id, {
      name: "standalone-mp",
      description: "Standalone v1",
      body: "Body v1",
      metadata: {},
      source: "manual",
    });
    const listing = await publishSkillToMarketplace(f.db, f.owner.id, f.org.id, {
      skillId: s.id,
      category: "data",
      visibility: "public",
    });

    const { organization: orgB } = await createOrganization(f.db, f.owner.id, { name: "Skill Org" });
    const installed = await importMarketplaceSkill(mpDeps(f), f.owner.id, orgB.id, listing.itemId, {
      autoUpdate: false,
    });

    // Customize ONLY body locally.
    await updateSkill(skillDeps(f), f.owner.id, orgB.id, installed.skill.id, {
      body: "Org B custom body",
    });

    // Publish v2 updating both description and body.
    await updateSkill(skillDeps(f), f.owner.id, f.org.id, s.id, {
      description: "Standalone v2",
      body: "Body v2",
    });
    await publishMarketplaceListingVersion(f.db, f.owner.id, f.org.id, listing.id);

    const res = await syncMarketplaceSkill(mpDeps(f), f.owner.id, orgB.id, installed.skill.id);
    expect(res.updatedParts).toEqual(["description"]);
    expect(res.keptCustomParts).toEqual(["instructions"]);
    expect(res.origin.customizedParts).toEqual(["instructions"]);
    expect(res.origin.lastSync?.keptCustomParts).toEqual(["instructions"]);

    const [row] = await f.db.select().from(schema.skills).where(eq(schema.skills.id, installed.skill.id));
    expect(row?.description).toBe("Standalone v2");
    expect(row?.body).toBe("Org B custom body");
    expect(row?.version).toBe(3); // writeSkillVersion bumped version safely
  });

  test("background outbox worker auto-syncs autoUpdate=true installs and respects autoUpdate=false and org visibility", async () => {
    f = await setup();

    const src = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Auto Bot", handle: "autobot", role: "Role v1", instructions: "Instr v1" },
      { model: "claude-sonnet-5-5" },
    );
    const pubListing = await publishBotToMarketplace(f.db, f.owner.id, f.org.id, {
      agentId: src.id,
      category: "support",
      visibility: "public",
    });
    const orgListing = await publishBotToMarketplace(f.db, f.owner.id, f.org.id, {
      agentId: src.id,
      name: "Org Private Auto Bot",
      category: "support",
      visibility: "org",
    });

    const { organization: orgB } = await createOrganization(f.db, f.owner.id, { name: "Auto Org B" });
    const { organization: orgClosed } = await createOrganization(f.db, f.owner.id, { name: "Closed Org" });

    const autoBotB = await importMarketplaceBot(mpDeps(f), f.owner.id, orgB.id, pubListing.itemId, {
      autoUpdate: true,
    });
    const manualBotB = await importMarketplaceBot(mpDeps(f), f.owner.id, orgB.id, pubListing.itemId, {
      name: "Manual Override",
      autoUpdate: false,
    });
    const closedOrgBot = await importMarketplaceBot(mpDeps(f), f.owner.id, orgClosed.id, pubListing.itemId, {
      autoUpdate: true,
    });
    await f.db
      .update(schema.organizations)
      .set({ deletionDueAt: new Date() })
      .where(eq(schema.organizations.id, orgClosed.id));

    // Also toggle autoUpdate on then off to verify persistence helper.
    const turnedOff = await setMarketplaceAgentAutoUpdate(f.db, f.owner.id, orgB.id, manualBotB.agent.id, false);
    expect(turnedOff?.autoUpdate).toBe(false);

    // Publish v2 for `pubListing`.
    await updateAgent(f.db, f.owner.id, f.org.id, src.id, { role: "Role v2", instructions: "Instr v2" });
    await publishMarketplaceListingVersion(f.db, f.owner.id, f.org.id, pubListing.id, { name: "Auto Bot" });

    await drainOutbox(f.db, f.handlers);

    const aAuto = await getAgent(f.db, orgB.id, autoBotB.agent.id);
    const aManual = await getAgent(f.db, orgB.id, manualBotB.agent.id);
    const aClosed = await getAgent(f.db, orgClosed.id, closedOrgBot.agent.id);

    expect(aAuto?.role).toBe("Role v2");
    expect(aAuto?.instructions).toBe("Instr v2");
    expect(aAuto?.marketplaceSource?.version).toBe(2);

    // Manual autoUpdate=false and closed org stays at v1.
    expect(aManual?.role).toBe("Role v1");
    expect(aManual?.marketplaceSource?.version).toBe(1);
    expect(aClosed?.role).toBe("Role v1");
    expect(aClosed?.marketplaceSource?.version).toBe(1);

    // Private listing only exists inside owning org.
    expect(orgListing.visibility).toBe("org");

    // Batch org sync catches manualBotB now!
    const batchRes = await syncOrgMarketplaceInstalls(mpDeps(f), f.owner.id, orgB.id);
    expect(batchRes.agents.map((a) => a.agentId)).toEqual([manualBotB.agent.id]);
    const aManualAfter = await getAgent(f.db, orgB.id, manualBotB.agent.id);
    expect(aManualAfter?.role).toBe("Role v2");
  });

  test("handles source_removed, auto-update toggle on skills, secret scan on v2, and permission guardrails", async () => {
    f = await setup();

    const src = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "Temp Listing", handle: "templst", role: "Role", instructions: "Clean instr" },
      { model: "claude-sonnet-5-5" },
    );
    const listing = await publishBotToMarketplace(f.db, f.owner.id, f.org.id, {
      agentId: src.id,
      category: "productivity",
      visibility: "org",
    });
    const imported = await importMarketplaceBot(mpDeps(f), f.owner.id, f.org.id, listing.itemId, {
      autoUpdate: false,
    });
    const member = await addMember(f.db, f.org.id, "member", "carol");

    // Non-editor member cannot sync or toggle auto-update on another person's agent.
    await expect(syncMarketplaceAgent(mpDeps(f), member.id, f.org.id, imported.agent.id)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(
      setMarketplaceAgentAutoUpdate(f.db, member.id, f.org.id, imported.agent.id, true),
    ).rejects.toBeInstanceOf(ForbiddenError);

    // Non-author regular member cannot publish a new version of owner's listing.
    await expect(publishMarketplaceListingVersion(f.db, member.id, f.org.id, listing.id)).rejects.toBeInstanceOf(
      ForbiddenError,
    );

    // Secret in source blocks publishing v2.
    await updateAgent(f.db, f.owner.id, f.org.id, src.id, {
      instructions: "Use key sk-ant-api03-1234567890abcdef1234567890abcdef",
    });
    await expect(publishMarketplaceListingVersion(f.db, f.owner.id, f.org.id, listing.id)).rejects.toMatchObject({
      code: "marketplace.contains_secret",
    });

    // Non-marketplace agent/skill returns marketplace.not_installed.
    await expect(syncMarketplaceAgent(mpDeps(f), f.owner.id, f.org.id, f.agent.id)).rejects.toMatchObject({
      code: "marketplace.not_installed",
    });

    const cat = await listMarketplaceCatalog(f.db, f.owner.id, f.org.id);
    expect(cat.bots.some((b) => b.id === listing.itemId && b.canPublishVersion)).toBe(true);

    // Deleting source listing flips agent origin status to `source_removed` while preserving local agent.
    await deleteMarketplaceListing(f.db, f.owner.id, f.org.id, listing.id);
    const afterRemove = await marketplaceOriginForAgent(f.db, f.org.id, imported.agent);
    expect(afterRemove?.status).toBe("source_removed");
    expect(afterRemove?.latestVersion).toBeNull();

    // Skill auto-update toggle also works and rejects non-marketplace skills.
    const soloSkill = await importMarketplaceSkill(mpDeps(f), f.owner.id, f.org.id, "builtin-skill-checklist-qa", {});
    const toggledSkill = await setMarketplaceSkillAutoUpdate(f.db, f.owner.id, f.org.id, soloSkill.skill.id, false);
    expect(toggledSkill?.autoUpdate).toBe(false);
  });
});
