import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { insertContextItem, insertMessage, setAgentAudience, setAgentEditors } from "@talos/engine";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
afterEach(() => t.close());

test("memory-review settings routes: defaults, owner update, member 403, invalid interval 400, and OpenAPI", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const bia = await joinByInvitation(t, owner, orgId, "bia@example.com");
  const org = `/api/app/organizations/${orgId}`;

  const initial = await owner(`${org}/memory-review`);
  expect(initial.status).toBe(200);
  expect(await initial.json()).toEqual({ interval: 0, skillLearning: "automatic", canEdit: true });

  const badInterval = await owner(`${org}/memory-review`, { method: "PUT", json: { interval: 15 } });
  expect(badInterval.status).toBe(400);

  const memberPut = await bia(`${org}/memory-review`, { method: "PUT", json: { interval: 20 } });
  expect(memberPut.status).toBe(403);

  const updated = await owner(`${org}/memory-review`, {
    method: "PUT",
    json: { interval: 20, skillLearning: "ask" },
  });
  expect(updated.status).toBe(200);
  expect(await updated.json()).toEqual({ interval: 20, skillLearning: "ask", canEdit: true });

  const after = await owner(`${org}/memory-review`);
  expect(await after.json()).toEqual({ interval: 20, skillLearning: "ask", canEdit: true });

  const doc = (await (await owner("/api/openapi.json")).json()) as {
    components: { schemas: Record<string, unknown> };
  };
  expect(doc.components.schemas.MemoryReviewSettings).toBeDefined();
  expect(doc.components.schemas.SkillSuggestionSaveResult).toBeDefined();
});

test("PATCH memory inclusion sets inclusion and userControlled and exposes them in GET", async () => {
  t = await createTestServer();
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const org = `/api/app/organizations/${orgId}`;

  const agent = (await (await owner(`${org}/agents`, { json: { name: "Ada", handle: "ada" } })).json()) as {
    id: string;
  };

  const item = await insertContextItem(t.db, {
    orgId,
    agentId: agent.id,
    scopeType: "agent",
    scopeId: agent.id,
    kind: "fact",
    title: "Deploy note",
    content: "Deploy runs on Fridays at 14:00 BRT.",
    inclusion: "searchable",
    userControlled: false,
    createdByKind: "job",
  });

  const patched = await owner(`${org}/memories/${item.id}`, {
    method: "PATCH",
    json: { inclusion: "essential" },
  });
  expect(patched.status).toBe(200);
  const body = (await patched.json()) as { inclusion: string; userControlled: boolean };
  expect(body.inclusion).toBe("essential");
  expect(body.userControlled).toBe(true);

  const list = (await (await owner(`${org}/agents/${agent.id}/memories`)).json()) as {
    memories: { id: string; inclusion: string; userControlled: boolean }[];
  };
  const found = list.memories.find((m) => m.id === item.id);
  expect(found?.inclusion).toBe("essential");
  expect(found?.userControlled).toBe(true);
});

test("skill-suggestions save is idempotent and dismiss marks pending card dismissed", async () => {
  t = await createTestServer({
    reply: () => ({
      chunks: [
        JSON.stringify({
          description: "Exports the weekly KPI PDF report",
          instructions:
            "# Weekly KPI PDF\n\n1. Fetch numbers from Postgres.\n2. Render PDF with the company template.\n3. Verify totals before sending.",
        }),
      ],
    }),
  });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId } = await seedOrg(owner);
  const org = `/api/app/organizations/${orgId}`;

  const dm = (await (await owner(`${org}/dms`, { json: { agentId } })).json()) as { channelId: string };

  const suggestionMsg = await insertMessage(t.db, {
    orgId,
    channelId: dm.channelId,
    author: { type: "agent", agentId, runId: null, hop: 0, stretchId: null },
    body: "Salvar skill export-pdf-report?",
    meta: {
      memoryReview: true,
      skillSuggestion: {
        action: "create",
        name: "export-pdf-report",
        lesson: "Exporta o relatório semanal em PDF conferindo os totais.",
        status: "pending",
      },
    },
  });

  const save1 = await owner(`${org}/agents/${agentId}/skill-suggestions/${suggestionMsg.id}/save`, { json: {} });
  expect(save1.status).toBe(200);
  const saved1 = (await save1.json()) as {
    alreadySaved: boolean;
    action: string;
    skillId: string;
    slug: string;
    revision: number;
  };
  expect(saved1.alreadySaved).toBe(false);
  expect(saved1.action).toBe("created");
  expect(saved1.slug).toBe("export-pdf-report");
  expect(saved1.revision).toBe(1);

  // Calling save again is idempotent and does not recreate the skill.
  const save2 = await owner(`${org}/agents/${agentId}/skill-suggestions/${suggestionMsg.id}/save`, { json: {} });
  expect(save2.status).toBe(200);
  const saved2 = (await save2.json()) as { alreadySaved: boolean; skillId: string };
  expect(saved2.alreadySaved).toBe(true);
  expect(saved2.skillId).toBe(saved1.skillId);

  // Second pending card can be dismissed cleanly.
  const dismissMsg = await insertMessage(t.db, {
    orgId,
    channelId: dm.channelId,
    author: { type: "agent", agentId, runId: null, hop: 0, stretchId: null },
    body: "Salvar skill other-skill?",
    meta: {
      memoryReview: true,
      skillSuggestion: {
        action: "create",
        name: "other-skill",
        lesson: "Passo a passo alternativo.",
        status: "pending",
      },
    },
  });
  const dismissed = await owner(`${org}/agents/${agentId}/skill-suggestions/${dismissMsg.id}/dismiss`, { json: {} });
  expect(dismissed.status).toBe(200);
  expect(await dismissed.json()).toEqual({ dismissed: true });

  const [reloaded] = await t.db.select().from(schema.messages).where(eq(schema.messages.id, dismissMsg.id));
  const reloadedMeta = reloaded?.meta as { skillSuggestion?: { status?: string } } | undefined;
  expect(reloadedMeta?.skillSuggestion?.status).toBe("dismissed");
});

test("skill-suggestions save and dismiss enforce agent edit rights, message author, and org boundaries", async () => {
  let modelCalls = 0;
  t = await createTestServer({
    env: { ALLOW_SIGNUP: "true" },
    reply: () => {
      modelCalls++;
      return {
        chunks: [
          JSON.stringify({
            description: "Publishes the weekly metrics report",
            instructions:
              "# Weekly metrics\n\n1. Query weekly numbers.\n2. Format totals cleanly.\n3. Post the summary.",
          }),
        ],
      };
    },
  });

  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId, agentId, credentialId } = await seedOrg(owner);
  const org = `/api/app/organizations/${orgId}`;

  const [ownerUser] = await t.db.select().from(schema.users).where(eq(schema.users.email, "owner@example.com"));
  if (!ownerUser) throw new Error("ownerUser missing");
  const ownerId = ownerUser.id;

  // Make `agentId` private to owner (audience = owner), and create a second agent owned by owner.
  await setAgentAudience(t.db, ownerId, orgId, agentId, { mode: "owner", userIds: [] });
  const otherAgent = (await (
    await owner(`${org}/agents`, {
      json: { name: "Ops", handle: "ops", model: "claude-sonnet-5-5", credentialId, monthlyBudgetUsd: 50 },
    })
  ).json()) as { id: string };

  // Ordinary member (`bia`), named editor (`carla`), and a member with `manage_agents` key alone (`diego`).
  const bia = await joinByInvitation(t, owner, orgId, "bia@example.com");
  const carla = await joinByInvitation(t, owner, orgId, "carla@example.com");
  const diego = await joinByInvitation(t, owner, orgId, "diego@example.com");
  const [carlaUser] = await t.db.select().from(schema.users).where(eq(schema.users.email, "carla@example.com"));
  const [diegoUser] = await t.db.select().from(schema.users).where(eq(schema.users.email, "diego@example.com"));
  if (!carlaUser || !diegoUser) throw new Error("invited users missing");

  await setAgentEditors(t.db, ownerId, orgId, agentId, { userIds: [carlaUser.id], roleIds: [] });
  const [manageRole] = await t.db
    .insert(schema.orgRoles)
    .values({ orgId, name: "Agent Managers", kind: "custom", permissions: ["manage_agents"] })
    .returning();
  if (!manageRole) throw new Error("manageRole insert failed");
  await t.db.insert(schema.organizationMemberRoles).values({ orgId, userId: diegoUser.id, roleId: manageRole.id });

  // Outsider with their own organization and agent.
  const outsider = browser(t);
  await signUp(outsider, "outsider@example.com");
  const otherOrg = await seedOrg(outsider);

  // Skill suggestion cards authored by `agentId` in shared `#general` (readable by bia, carla, diego, owner).
  const insertCard = (name: string) =>
    insertMessage(t.db, {
      orgId,
      channelId,
      author: { type: "agent", agentId, runId: null, hop: 0, stretchId: null },
      body: `Salvar skill ${name}?`,
      meta: {
        memoryReview: true,
        skillSuggestion: {
          action: "create",
          name,
          lesson: `Executa ${name} conferindo todos os totais.`,
          status: "pending",
        },
      },
    });
  const cardForEditorSave = await insertCard("editor-save-skill");
  const cardForEditorDismiss = await insertCard("editor-dismiss-skill");
  const cardForOwnerSave = await insertCard("owner-save-skill");
  const cardForOwnerDismiss = await insertCard("owner-dismiss-skill");
  const plainMsg = await insertMessage(t.db, {
    orgId,
    channelId,
    author: { type: "agent", agentId, runId: null, hop: 0, stretchId: null },
    body: "Mensagem normal no canal.",
  });

  // Reset counter after setup (seedOrg verifies provider credentials on creation).
  modelCalls = 0;

  // Ordinary member with channel read but no edit right gets 403 on both save and dismiss (and 0 LLM calls).
  expect(
    (await bia(`${org}/agents/${agentId}/skill-suggestions/${cardForEditorSave.id}/save`, { json: {} })).status,
  ).toBe(403);
  expect(
    (await bia(`${org}/agents/${agentId}/skill-suggestions/${cardForEditorDismiss.id}/dismiss`, { json: {} })).status,
  ).toBe(403);
  expect(modelCalls).toBe(0);

  // Workspace `manage_agents` key alone does not reach another person's private agent.
  expect(
    (await diego(`${org}/agents/${agentId}/skill-suggestions/${cardForEditorSave.id}/save`, { json: {} })).status,
  ).toBe(403);
  expect(
    (await diego(`${org}/agents/${agentId}/skill-suggestions/${cardForEditorDismiss.id}/dismiss`, { json: {} })).status,
  ).toBe(403);
  expect(modelCalls).toBe(0);

  // Message from another agent is refused (404), even for owner of the URL's agent.
  expect(
    (await owner(`${org}/agents/${otherAgent.id}/skill-suggestions/${cardForEditorSave.id}/save`, { json: {} })).status,
  ).toBe(404);
  expect(
    (await owner(`${org}/agents/${otherAgent.id}/skill-suggestions/${cardForEditorDismiss.id}/dismiss`, { json: {} }))
      .status,
  ).toBe(404);

  // Non-suggestion message from the same agent is refused (400).
  expect((await owner(`${org}/agents/${agentId}/skill-suggestions/${plainMsg.id}/save`, { json: {} })).status).toBe(
    400,
  );
  expect((await owner(`${org}/agents/${agentId}/skill-suggestions/${plainMsg.id}/dismiss`, { json: {} })).status).toBe(
    400,
  );

  // Another org is refused (403 on target org, 404 when reusing messageId on own org).
  expect(
    (await outsider(`${org}/agents/${agentId}/skill-suggestions/${cardForEditorSave.id}/save`, { json: {} })).status,
  ).toBe(403);
  expect(
    (await outsider(`${org}/agents/${agentId}/skill-suggestions/${cardForEditorDismiss.id}/dismiss`, { json: {} }))
      .status,
  ).toBe(403);
  expect(
    (
      await outsider(
        `/api/app/organizations/${otherOrg.orgId}/agents/${otherOrg.agentId}/skill-suggestions/${cardForEditorSave.id}/save`,
        { json: {} },
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await outsider(
        `/api/app/organizations/${otherOrg.orgId}/agents/${otherOrg.agentId}/skill-suggestions/${cardForEditorDismiss.id}/dismiss`,
        { json: {} },
      )
    ).status,
  ).toBe(404);
  expect(modelCalls).toBe(0);

  // Named editor can save and dismiss.
  const editorSave = await carla(`${org}/agents/${agentId}/skill-suggestions/${cardForEditorSave.id}/save`, {
    json: {},
  });
  expect(editorSave.status).toBe(200);
  expect(((await editorSave.json()) as { action: string }).action).toBe("created");
  expect(modelCalls).toBe(1);

  const editorDismiss = await carla(`${org}/agents/${agentId}/skill-suggestions/${cardForEditorDismiss.id}/dismiss`, {
    json: {},
  });
  expect(editorDismiss.status).toBe(200);
  expect(await editorDismiss.json()).toEqual({ dismissed: true });

  // Owner can save and dismiss.
  const ownerSave = await owner(`${org}/agents/${agentId}/skill-suggestions/${cardForOwnerSave.id}/save`, { json: {} });
  expect(ownerSave.status).toBe(200);
  expect(modelCalls).toBe(2);

  const ownerDismiss = await owner(`${org}/agents/${agentId}/skill-suggestions/${cardForOwnerDismiss.id}/dismiss`, {
    json: {},
  });
  expect(ownerDismiss.status).toBe(200);
  expect(await ownerDismiss.json()).toEqual({ dismissed: true });
});

test("memory-cleanup admin routes: propose -> latest -> apply -> revert and member 403", async () => {
  let archiveId = "";
  t = await createTestServer({
    env: { ALLOW_SIGNUP: "true" },
    reply: () => ({
      chunks: [
        JSON.stringify({
          archive: [{ itemId: archiveId, reason: "Duplicate legacy note" }],
          merge: [],
          promoteToSkill: [],
          rewriteInstructions: null,
        }),
      ],
    }),
  });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId } = await seedOrg(owner);
  const bia = await joinByInvitation(t, owner, orgId, "bia@example.com");
  const org = `/api/app/organizations/${orgId}`;

  const item = await insertContextItem(t.db, {
    orgId,
    agentId,
    scopeType: "agent",
    scopeId: agentId,
    kind: "fact",
    title: "Stale fact",
    content: "Old legacy note to archive.",
    inclusion: "searchable",
    userControlled: false,
    createdByKind: "job",
  });
  archiveId = item.id;

  expect((await bia(`${org}/agents/${agentId}/memory-cleanup/propose`, { json: {} })).status).toBe(403);
  expect((await bia(`${org}/agents/${agentId}/memory-cleanup/latest`)).status).toBe(403);

  const proposedRes = await owner(`${org}/agents/${agentId}/memory-cleanup/propose`, { json: {} });
  expect(proposedRes.status).toBe(200);
  const proposed = (await proposedRes.json()) as { id: string; status: string };
  expect(proposed.status).toBe("proposed");

  const latestRes = await owner(`${org}/agents/${agentId}/memory-cleanup/latest`);
  expect(latestRes.status).toBe(200);
  expect(((await latestRes.json()) as { proposal: { id: string } | null }).proposal?.id).toBe(proposed.id);

  const appliedRes = await owner(`${org}/memory-cleanup/${proposed.id}/apply`, { json: {} });
  expect(appliedRes.status).toBe(200);
  expect(((await appliedRes.json()) as { status: string }).status).toBe("applied");

  const revertedRes = await owner(`${org}/memory-cleanup/${proposed.id}/revert`, { json: {} });
  expect(revertedRes.status).toBe(200);
  expect(((await revertedRes.json()) as { status: string }).status).toBe("reverted");
});
