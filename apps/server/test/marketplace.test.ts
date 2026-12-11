import { afterEach, describe, expect, test } from "bun:test";
import { browser, createTestServer, joinByInvitation, signUp, type TestServer } from "./harness";

/** Marketplace HTTP API tests (docs/adr/doug-0114-marketplace-bots-skills.md). */

let t: TestServer;
afterEach(() => t?.close());

async function createOrg(b: ReturnType<typeof browser>, name: string) {
  const res = await b("/api/app/organizations", { json: { name } });
  expect(res.status).toBe(201);
  return ((await res.json()) as { organization: { id: string } }).organization.id;
}

describe("marketplace routes", () => {
  test("lists catalog, imports bots and skills to target agents, publishes, deletes, and enforces auth", async () => {
    t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
    const owner = browser(t);
    await signUp(owner, "owner@example.com");
    const orgId = await createOrg(owner, "Acme");
    const base = `/api/app/organizations/${orgId}/marketplace`;

    // Unauthenticated request is rejected.
    const unauth = await t.app.request(`/api/app/organizations/${orgId}/marketplace`);
    expect(unauth.status).toBe(401);

    // GET catalog with locale and filters.
    const catRes = await owner(`${base}?locale=pt-BR`);
    expect(catRes.status).toBe(200);
    const catalog = (await catRes.json()) as {
      categories: string[];
      operations: { id: string }[];
      bots: { id: string; slug: string }[];
      skills: { id: string; slug: string }[];
      editableAgents: { id: string; handle: string; isRightHand: boolean }[];
      permissions: {
        canImportBots: boolean;
        canInstallTeamSkills: boolean;
        canPublish: boolean;
        canSendToFeed: boolean;
      };
    };
    expect(catalog.bots).toHaveLength(12);
    expect(catalog.operations.length).toBeGreaterThan(0);
    expect(catalog.skills).toHaveLength(23);
    expect(catalog.permissions).toEqual({
      canImportBots: true,
      canInstallTeamSkills: true,
      canPublish: true,
      canSendToFeed: false,
    });

    // POST bot import (1-click) and second import handle collision.
    const importBotRes = await owner(`${base}/bots/builtin-bot-maia/import`, { json: { locale: "pt-BR" } });
    expect(importBotRes.status).toBe(201);
    const botImported = (await importBotRes.json()) as {
      agent: { id: string; handle: string; name: string };
      skills: { id: string; name: string }[];
      knowledgeCount: number;
      renamedHandle: boolean;
      installId: string;
    };
    expect(botImported.agent.handle).toBe("maia");
    expect(botImported.renamedHandle).toBe(false);
    expect(botImported.skills.length).toBe(3);
    expect(botImported.knowledgeCount).toBeGreaterThanOrEqual(3);

    const dupImportRes = await owner(`${base}/bots/builtin-bot-maia/import`, { json: {} });
    expect(dupImportRes.status).toBe(201);
    const dupImported = (await dupImportRes.json()) as {
      agent: { id: string; handle: string };
      renamedHandle: boolean;
    };
    expect(dupImported.agent.handle).toBe("maia-2");
    expect(dupImported.renamedHandle).toBe(true);

    // POST skill import targeted at both imported bots, then idempotent repeat.
    const importSkillRes = await owner(`${base}/skills/builtin-skill-resumo-executivo/import`, {
      json: { agentIds: [botImported.agent.id, dupImported.agent.id] },
    });
    expect(importSkillRes.status).toBe(201);
    const skillImported = (await importSkillRes.json()) as {
      skill: { id: string; name: string };
      assignedAgentIds: string[];
      alreadyAssignedAgentIds: string[];
      created: boolean;
    };
    expect(skillImported.created).toBe(true);
    expect(skillImported.skill.name).toBe("resumo-executivo");
    expect(skillImported.assignedAgentIds.sort()).toEqual([botImported.agent.id, dupImported.agent.id].sort());
    expect(skillImported.alreadyAssignedAgentIds).toEqual([]);

    const repeatSkillRes = await owner(`${base}/skills/builtin-skill-resumo-executivo/import`, {
      json: { agentIds: [botImported.agent.id] },
    });
    expect(repeatSkillRes.status).toBe(201);
    expect(await repeatSkillRes.json()).toMatchObject({
      assignedAgentIds: [],
      alreadyAssignedAgentIds: [botImported.agent.id],
      created: false,
    });

    // POST publish bot and publish skill.
    const pubBotRes = await owner(`${base}/publish/bot`, {
      json: {
        agentId: botImported.agent.id,
        name: "Maia Custom",
        summary: "Workspace marketing specialist",
        category: "marketing",
        visibility: "org",
      },
    });
    expect(pubBotRes.status).toBe(201);
    const botListing = (await pubBotRes.json()) as { id: string; itemId: string; visibility: string };
    expect(botListing.visibility).toBe("org");

    const pubSkillRes = await owner(`${base}/publish/skill`, {
      json: {
        skillId: skillImported.skill.id,
        category: "productivity",
        visibility: "public",
      },
    });
    expect(pubSkillRes.status).toBe(201);
    const skillListing = (await pubSkillRes.json()) as { id: string; itemId: string; visibility: string };
    expect(skillListing.visibility).toBe("public");

    // Refuses publishing right-hand agent (400).
    const rightHand = catalog.editableAgents.find((a) => a.isRightHand);
    if (!rightHand) throw new Error("expected right hand");
    const refuseRh = await owner(`${base}/publish/bot`, { json: { agentId: rightHand.id } });
    expect(refuseRh.status).toBe(400);

    // Non-admin member CAN publish team skill (201), but cannot send skill to owner's agent (403).
    const member = await joinByInvitation(t, owner, orgId, "member@example.com");
    const memberPub = await member(`${base}/publish/skill`, { json: { skillId: skillImported.skill.id } });
    expect(memberPub.status).toBe(201);
    const memberSend = await member(`${base}/skills/builtin-skill-checklist-qa/import`, {
      json: { agentIds: [botImported.agent.id] },
    });
    expect(memberSend.status).toBe(403);

    // Unknown item returns 404, invalid custom handle returns 400, and custom flags work.
    const missingItem = await owner(`${base}/bots/builtin-bot-does-not-exist/import`, { json: {} });
    expect(missingItem.status).toBe(404);
    const badHandle = await owner(`${base}/bots/builtin-bot-vitor/import`, { json: { handle: "a" } });
    expect(badHandle.status).toBe(400);
    const customBotRes = await owner(`${base}/bots/builtin-bot-vitor/import`, {
      json: { name: "Vitor Custom", handle: "vitor-2", includeSkills: false, includeKnowledge: false },
    });
    expect(customBotRes.status).toBe(201);
    const customBot = (await customBotRes.json()) as {
      agent: { id: string; name: string; handle: string };
      skills: unknown[];
      knowledgeCount: number;
    };
    expect(customBot.agent).toMatchObject({ name: "Vitor Custom", handle: "vitor-2" });
    expect(customBot.skills).toEqual([]);
    expect(customBot.knowledgeCount).toBe(0);

    // Stranger from another org gets 403 on orgId, cannot delete owner's listing from their org,
    // sees `public` listings (not `org`-only), and cannot target owner's agent from their org (404).
    const stranger = browser(t);
    await signUp(stranger, "stranger@example.com");
    expect((await stranger(base)).status).toBe(403);
    const otherOrgId = await createOrg(stranger, "Other");
    const otherBase = `/api/app/organizations/${otherOrgId}/marketplace`;
    expect((await stranger(`${otherBase}/listings/${skillListing.id}`, { method: "DELETE" })).status).toBe(404);
    const otherCatalog = (await (await stranger(otherBase)).json()) as {
      bots: { id: string }[];
      skills: { id: string }[];
    };
    expect(otherCatalog.bots.some((b) => b.id === botListing.itemId)).toBe(false);
    expect(otherCatalog.skills.some((s) => s.id === skillListing.itemId)).toBe(true);
    expect((await stranger(`${otherBase}/bots/${botListing.itemId}/import`, { json: {} })).status).toBe(404);
    expect((await stranger(`${otherBase}/skills/${skillListing.itemId}/import`, { json: {} })).status).toBe(201);
    expect(
      (
        await stranger(`${otherBase}/skills/builtin-skill-checklist-qa/import`, {
          json: { agentIds: [botImported.agent.id] },
        })
      ).status,
    ).toBe(404);

    // Owner deletes listing (204) and second delete returns 404.
    const delRes = await owner(`${base}/listings/${botListing.id}`, { method: "DELETE" });
    expect(delRes.status).toBe(204);
    const delAgain = await owner(`${base}/listings/${botListing.id}`, { method: "DELETE" });
    expect(delAgain.status).toBe(404);
  });

  test("preview endpoint returns filtered snapshot and enforces seesAgentDetails and reserved author rules", async () => {
    t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
    const owner = browser(t);
    await signUp(owner, "owner@example.com");
    const orgId = await createOrg(owner, "Acme");
    const base = `/api/app/organizations/${orgId}/marketplace`;

    const botRes = await owner(`${base}/bots/builtin-bot-maia/import`, { json: { locale: "pt-BR" } });
    expect(botRes.status).toBe(201);
    const maia = ((await botRes.json()) as { agent: { id: string } }).agent;

    const previewRes = await owner(`${base}/publish-preview/bot/${maia.id}`);
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as {
      agentId: string;
      knowledge: unknown[];
      skills: { slug: string }[];
      skippedPrivateMemories: number;
    };
    expect(preview.agentId).toBe(maia.id);
    expect(preview.knowledge.length).toBeGreaterThanOrEqual(3);
    expect(preview.skills.map((s) => s.slug).sort()).toEqual([
      "auditoria-seo",
      "calendario-editorial",
      "copywriting-conversao",
    ]);
    expect(preview.skippedPrivateMemories).toBe(0);

    // Reserved curated author name is rejected with 400.
    const reservedRes = await owner(`${base}/publish/bot`, {
      json: { agentId: maia.id, authorName: "TALOS" },
    });
    expect(reservedRes.status).toBe(400);
    expect((await reservedRes.json()) as { error: { code: string } }).toMatchObject({
      error: { code: "marketplace.reserved_author" },
    });

    // A non-admin member CAN preview and publish a shared agent (`seesAgentDetails`),
    // while owner-only private agents stay forbidden (403).
    const member = await joinByInvitation(t, owner, orgId, "member@example.com");
    const memberPreview = await member(`${base}/publish-preview/bot/${maia.id}`);
    expect(memberPreview.status).toBe(200);
    const memberPublish = await member(`${base}/publish/bot`, {
      json: { agentId: maia.id, name: "Maia da Comunidade", visibility: "public" },
    });
    expect(memberPublish.status).toBe(201);

    const privRes = await owner(`/api/app/organizations/${orgId}/agents`, {
      json: { name: "Privado", handle: "privado", role: "Helper", audience: { mode: "owner", userIds: [] } },
    });
    expect(privRes.status).toBe(201);
    const privId = ((await privRes.json()) as { id: string }).id;
    expect((await member(`${base}/publish-preview/bot/${privId}`)).status).toBe(403);
    expect((await member(`${base}/publish/bot`, { json: { agentId: privId, visibility: "public" } })).status).toBe(403);
  });

  test("versioned listings, 3-way provenance/sync routes, auto-update toggle, and zero hash leaks on wire", async () => {
    t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
    const publisher = browser(t);
    await signUp(publisher, "pub@example.com");
    const orgA = await createOrg(publisher, "Publisher Co");

    const consumer = browser(t);
    await signUp(consumer, "con@example.com");
    const orgB = await createOrg(consumer, "Consumer Co");

    // Publisher creates a bot + team skill in orgA and publishes v1 publicly.
    const createBotRes = await publisher(`/api/app/organizations/${orgA}/agents`, {
      json: { name: "Ops Mentor", handle: "ops-mentor", role: "Ops Role v1", instructions: "Ops Instr v1" },
    });
    expect(createBotRes.status).toBe(201);
    const sourceAgentId = ((await createBotRes.json()) as { id: string }).id;

    const pubRes = await publisher(`/api/app/organizations/${orgA}/marketplace/publish/bot`, {
      json: {
        agentId: sourceAgentId,
        name: "Ops Mentor",
        summary: "Ops assistant",
        category: "operations",
        visibility: "public",
      },
    });
    expect(pubRes.status).toBe(201);
    const listingV1 = (await pubRes.json()) as { id: string; itemId: string; version: number };
    expect(listingV1.version).toBe(1);

    // Consumer imports into orgB and checks GET /agents & GET /agents/:id.
    const importRes = await consumer(`/api/app/organizations/${orgB}/marketplace/bots/${listingV1.itemId}/import`, {
      json: { autoUpdate: true },
    });
    expect(importRes.status).toBe(201);
    const installedAgentId = ((await importRes.json()) as { agent: { id: string } }).agent.id;

    const listAgentsRes = await consumer(`/api/app/organizations/${orgB}/agents`);
    expect(listAgentsRes.status).toBe(200);
    const listAgentsText = await listAgentsRes.text();
    expect(listAgentsText).not.toContain("releaseHash");
    expect(listAgentsText).not.toContain("partHashes");
    expect(listAgentsText).not.toContain("marketplaceSource");
    const listedAgents = JSON.parse(listAgentsText) as {
      agents: { id: string; marketplace: { status: string; installedVersion: number; autoUpdate: boolean } | null }[];
    };
    const importedView = listedAgents.agents.find((a) => a.id === installedAgentId);
    expect(importedView?.marketplace?.status).toBe("up_to_date");
    expect(importedView?.marketplace?.installedVersion).toBe(1);
    expect(importedView?.marketplace?.autoUpdate).toBe(true);

    // Consumer customizes name and instructions locally, keeping role unedited.
    const patchRes = await consumer(`/api/app/organizations/${orgB}/agents/${installedAgentId}`, {
      method: "PATCH",
      json: { name: "Custom Ops", instructions: "Custom Local Instructions" },
    });
    expect(patchRes.status).toBe(200);
    const patchedAgent = (await patchRes.json()) as { marketplace: { customizedParts: string[] } | null };
    expect(patchedAgent.marketplace?.customizedParts).toEqual(expect.arrayContaining(["name", "instructions"]));

    // Privacy check: a member without seesDetails sees `marketplace: null`.
    const memberB = await joinByInvitation(t, consumer, orgB, "viewer@example.com");
    await consumer(`/api/app/organizations/${orgB}/agents/${installedAgentId}`, {
      method: "PATCH",
      json: { audience: { mode: "owner", userIds: [] } },
    });
    const privListRes = await memberB(`/api/app/organizations/${orgB}/agents`);
    expect(privListRes.status).toBe(200);
    const privList = (await privListRes.json()) as { agents: { id: string; marketplace: unknown }[] };
    const privRow = privList.agents.find((a) => a.id === installedAgentId);
    expect(privRow ? privRow.marketplace : null).toBeNull();
    // Unauthorized member cannot sync or toggle auto-update.
    expect(
      (await memberB(`/api/app/organizations/${orgB}/marketplace/agents/${installedAgentId}/sync`, { json: {} }))
        .status,
    ).toBe(403);
    expect(
      (
        await memberB(`/api/app/organizations/${orgB}/marketplace/agents/${installedAgentId}/auto-update`, {
          method: "PUT",
          json: { autoUpdate: false },
        })
      ).status,
    ).toBe(403);

    // Toggle auto-update off as owner in orgB.
    const autoOffRes = await consumer(
      `/api/app/organizations/${orgB}/marketplace/agents/${installedAgentId}/auto-update`,
      {
        method: "PUT",
        json: { autoUpdate: false },
      },
    );
    expect(autoOffRes.status).toBe(200);
    const autoOffJson = (await autoOffRes.json()) as { marketplace: { autoUpdate: boolean } | null };
    expect(autoOffJson.marketplace?.autoUpdate).toBe(false);

    // Publisher updates source bot and publishes v2 listing version.
    await publisher(`/api/app/organizations/${orgA}/agents/${sourceAgentId}`, {
      method: "PATCH",
      json: { name: "Ops Mentor v2", role: "Ops Role v2", instructions: "Ops Instr v2" },
    });
    const pubV2Res = await publisher(`/api/app/organizations/${orgA}/marketplace/listings/${listingV1.id}/versions`, {
      json: { name: "Ops Mentor v2" },
    });
    expect(pubV2Res.status).toBe(200);
    expect(((await pubV2Res.json()) as { version: number }).version).toBe(2);

    // Consumer sees updateAvailable in catalog and agent detail.
    const catBRes = await consumer(`/api/app/organizations/${orgB}/marketplace`);
    expect(catBRes.status).toBe(200);
    const catB = (await catBRes.json()) as {
      bots: { id: string; version: number; installedVersion: number | null; updateAvailable: boolean }[];
    };
    const catEntry = catB.bots.find((b) => b.id === listingV1.itemId);
    expect(catEntry?.version).toBe(2);
    expect(catEntry?.installedVersion).toBe(1);
    expect(catEntry?.updateAvailable).toBe(true);

    const detailRes = await consumer(`/api/app/organizations/${orgB}/agents/${installedAgentId}`);
    expect(detailRes.status).toBe(200);
    const detailJson = (await detailRes.json()) as {
      marketplace: {
        status: string;
        latestVersion: number | null;
        pendingUpdateParts: string[];
        conflictingParts: string[];
      } | null;
    };
    expect(detailJson.marketplace?.status).toBe("update_available");
    expect(detailJson.marketplace?.latestVersion).toBe(2);
    expect(detailJson.marketplace?.pendingUpdateParts).toEqual(["description"]);
    expect(detailJson.marketplace?.conflictingParts).toEqual(expect.arrayContaining(["name", "instructions"]));

    // Explicit 3-way sync updates role while preserving custom name & instructions!
    const syncRes = await consumer(`/api/app/organizations/${orgB}/marketplace/agents/${installedAgentId}/sync`, {
      json: {},
    });
    expect(syncRes.status).toBe(200);
    const syncRaw = await syncRes.text();
    expect(syncRaw).not.toContain("releaseHash");
    expect(syncRaw).not.toContain("partHashes");
    const syncJson = JSON.parse(syncRaw) as {
      updated: boolean;
      fromVersion: number;
      toVersion: number;
      updatedParts: string[];
      keptCustomParts: string[];
      origin: { status: string; installedVersion: number };
    };
    expect(syncJson.updated).toBe(true);
    expect(syncJson.fromVersion).toBe(1);
    expect(syncJson.toVersion).toBe(2);
    expect(syncJson.updatedParts).toEqual(["description"]);
    expect(syncJson.keptCustomParts).toEqual(expect.arrayContaining(["name", "instructions"]));
    expect(syncJson.origin.status).toBe("up_to_date");

    const afterSyncDetail = (await (
      await consumer(`/api/app/organizations/${orgB}/agents/${installedAgentId}`)
    ).json()) as {
      name: string;
      role: string;
      instructions: string;
    };
    expect(afterSyncDetail.name).toBe("Custom Ops");
    expect(afterSyncDetail.role).toBe("Ops Role v2");
    expect(afterSyncDetail.instructions).toBe("Custom Local Instructions");

    // Standalone skill import + GET /skills provenance + skill auto-update + batch sync route.
    const skillImportRes = await consumer(
      `/api/app/organizations/${orgB}/marketplace/skills/builtin-skill-checklist-qa/import`,
      { json: { agentIds: [], autoUpdate: false } },
    );
    expect(skillImportRes.status).toBe(201);
    const installedSkillId = ((await skillImportRes.json()) as { skill: { id: string } }).skill.id;

    const skillsListRes = await consumer(`/api/app/organizations/${orgB}/skills`);
    expect(skillsListRes.status).toBe(200);
    const skillsText = await skillsListRes.text();
    expect(skillsText).not.toContain("releaseHash");
    expect(skillsText).not.toContain("partHashes");
    const skillsList = JSON.parse(skillsText) as {
      skills: { id: string; marketplace: { status: string; autoUpdate: boolean } | null }[];
    };
    expect(skillsList.skills.find((s) => s.id === installedSkillId)?.marketplace?.status).toBe("up_to_date");

    const skillAutoRes = await consumer(
      `/api/app/organizations/${orgB}/marketplace/skills/${installedSkillId}/auto-update`,
      { method: "PUT", json: { autoUpdate: true } },
    );
    expect(skillAutoRes.status).toBe(200);
    expect(
      ((await skillAutoRes.json()) as { marketplace: { autoUpdate: boolean } | null }).marketplace?.autoUpdate,
    ).toBe(true);

    const skillSyncRes = await consumer(`/api/app/organizations/${orgB}/marketplace/skills/${installedSkillId}/sync`, {
      json: {},
    });
    expect(skillSyncRes.status).toBe(200);

    const batchSyncRes = await consumer(`/api/app/organizations/${orgB}/marketplace/sync`, { json: {} });
    expect(batchSyncRes.status).toBe(200);
  });
});
