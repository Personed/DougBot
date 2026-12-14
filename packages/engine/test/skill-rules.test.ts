import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import { systemText } from "@talos/providers";
import { inOrder, replyFormatProblem } from "../eval/learned-skill-scorer";
import {
  acceptedSkillSuggestion,
  addRunStep,
  agentSkillByName,
  applyMemoryReview,
  buildRunContext,
  changeSkillAsAgent,
  createAgent,
  createSkillAsAgent,
  decayAgentSkills,
  decideProposal,
  drainOutbox,
  enabledSkills,
  heldByPersonRuleSkill,
  holdsPersonRules,
  insertMessage,
  jobSkills,
  LEARNED_SKILLS_HEADING,
  learnRun,
  listProposals,
  markPersonRulesMetadata,
  openDm,
  patchSkillBody,
  personalSkillsOn,
  personRuleSkillFor,
  postPersonMessage,
  type ReviewSkillEntry,
  recordReviewTurn,
  runMemoryReviewJob,
  SKILL_ARCHIVE_AFTER_DAYS,
  sameTask,
  saveSkill,
  setMemoryReviewSettings,
  setSkillLocked,
  skillsPromptBlock,
  skillUpdateVerdict,
  type ToolContext,
  withReviewNote,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

const openFixtures: Fixture[] = [];
async function trackSetup(options?: Parameters<typeof setup>[0]) {
  const f = await setup(options);
  openFixtures.push(f);
  return f;
}

afterEach(async () => {
  while (openFixtures.length > 0) {
    await openFixtures.pop()?.close();
  }
});

async function personRun(
  f: Fixture,
  opts: {
    body?: string;
    userId?: string;
    channelId?: string;
    background?: boolean;
    authorType?: "person" | "agent";
    status?: "running" | "done";
  } = {},
) {
  const channelId = opts.channelId ?? f.general.id;
  const msg = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    author:
      opts.authorType === "agent"
        ? { type: "agent", agentId: f.agent.id, runId: crypto.randomUUID(), hop: 1 }
        : { type: "person", userId: opts.userId ?? f.owner.id },
    body: opts.body ?? "@dev regra da tarefa",
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId,
      threadRootId: msg.id,
      triggerMessageId: msg.id,
      trigger: "mention",
      hop: 1,
      background: opts.background ?? false,
      status: opts.status ?? "running",
    })
    .returning();
  if (!run) throw new Error("no run");
  return { msg, run };
}

async function invokeTool(
  f: Fixture,
  run: { id: string; channelId: string; triggerMessageId: string | null },
  name: string,
  input: Record<string, unknown>,
) {
  const ctx: ToolContext = {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: run.channelId,
    threadRootId: run.triggerMessageId ?? run.id,
    triggerMessageId: run.triggerMessageId ?? run.id,
  };
  const r = await f.tools?.invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name, input });
  if (r?.type !== "result") throw new Error(`expected tool result, got ${r?.type}`);
  return r.output;
}

describe("skill-rules pure helpers (ADR 0133)", () => {
  test("patchSkillBody replaces exact unique passage and rejects missing/ambiguous/identical/empty", () => {
    const body = "# Status\n## Sections\n1. Summary first.\n2. Risks last.\n\n## Pitfalls\n- Keep bullets short.";
    const ok = patchSkillBody(body, "2. Risks last.", "2. Blockers next.\n3. Risks last.");
    expect("body" in ok).toBe(true);
    if ("body" in ok) {
      expect(ok.body).toContain("1. Summary first.");
      expect(ok.body).toContain("2. Blockers next.\n3. Risks last.");
      expect(ok.body).toContain("- Keep bullets short.");
    }

    expect(patchSkillBody(body, "", "x")).toEqual({
      error: "patch needs old_text: the exact passage of the skill body to replace.",
    });
    expect(patchSkillBody(body, "1. Summary first.", "1. Summary first.")).toEqual({
      error: "old_text and new_text are the same: nothing would change.",
    });
    const missing = patchSkillBody(body, "Not in body", "x");
    expect("error" in missing && missing.error).toContain("old_text is not in the current skill body");

    const dupBody = "# Rules\n- Keep short.\n\n## Notes\n- Keep short.";
    const amb = patchSkillBody(dupBody, "- Keep short.", "- Stay brief.");
    expect("error" in amb && amb.error).toContain("appears 2 times");

    const wiped = patchSkillBody("Only line", "Only line", "   ");
    expect(wiped).toEqual({ error: "Patched skill body cannot be empty." });
  });

  test("sameTask and personRuleSkillFor normalize EN & PT-BR plurals, accents, and Use when clauses", () => {
    expect(
      sameTask(
        { name: "relatorios-semanais", description: "Use quando montar relatórios semanais." },
        { name: "relatorio-semanal-formato", description: "Use quando escrever relatorio semanal." },
      ),
    ).toBe(true);

    expect(
      sameTask(
        { name: "reunioes-ata", description: "Use quando resumir reuniões." },
        { name: "reuniao-ata", description: "Use quando gerar atas de reuniao." },
      ),
    ).toBe(true);

    expect(
      sameTask(
        { name: "pr-summary-task", description: "Use when summarizing pull requests in chat." },
        { name: "release-changelog", description: "Use when summarizing pull requests in chat." },
      ),
    ).toBe(true);

    expect(
      sameTask(
        { name: "weekly-report", description: "Use when writing weekly status." },
        { name: "deploy-checklist", description: "Use when deploying workers." },
      ),
    ).toBe(false);

    const existing = [
      {
        slug: "plain-deploy",
        name: "plain-deploy",
        description: "Use when deploying workers.",
        metadata: {},
      },
      {
        slug: "weekly-status",
        name: "weekly-status",
        description: "Use when writing weekly status updates.",
        metadata: markPersonRulesMetadata({}),
      },
    ];
    expect(
      personRuleSkillFor({ name: "weekly-status-format", description: "Use when sending weekly status." }, existing),
    ).toEqual({ slug: "weekly-status", name: "weekly-status" });
    expect(
      personRuleSkillFor({ name: "deploy-workers-rule", description: "Use when deploying workers." }, existing),
    ).toBeNull();
  });

  test("withReviewNote creates or appends ## Review notes without mutating existing rules and caps length", () => {
    const base = "1. Lead with Summary.\n2. End with Next steps.";
    const first = withReviewNote(base, "Watch   for   rate   limits");
    expect(first).toBe(`${base}\n\n## Review notes\n\n- Watch for rate limits\n`);

    const second = withReviewNote(first, "A".repeat(300));
    expect(second.startsWith(`${base}\n\n## Review notes\n\n- Watch for rate limits\n- `)).toBe(true);
    const lines = second.trimEnd().split("\n");
    expect(lines.at(-1)?.length).toBe(2 + 240);
  });

  test("heldByPersonRuleSkill catches EN/PT-BR overlap while sparing short or unrelated facts", () => {
    const skillBodies = [
      "1. Sempre começar com Resumo em duas linhas.\n2. Listar Bloqueios por último com dono e prazo.",
      "Always include Risk Score and rollback command in deploy updates.",
    ];
    expect(
      heldByPersonRuleSkill(
        ["Começar respostas de status com Resumo em duas linhas e listar Bloqueios por último com dono e prazo."],
        skillBodies,
      ),
    ).toBe(true);
    expect(heldByPersonRuleSkill(["User wants rollback command and Risk Score in deploy updates."], skillBodies)).toBe(
      true,
    );
    expect(heldByPersonRuleSkill(["Prefers dark mode in editor."], skillBodies)).toBe(false);
    expect(heldByPersonRuleSkill(["Short note"], skillBodies)).toBe(false);
  });

  test("skillUpdateVerdict enforces house, ownership, locked, personal, editsAgent, reviewMode, and trust", () => {
    const base = {
      houseSkill: false,
      origin: "agent" as const,
      isOwnAgentSkill: true,
      locked: false,
      personalOwnerId: null,
      trust: "high" as const,
      person: "u1",
      ownTyped: "u1",
      canEditAgent: true,
      canManageSkills: false,
      agentsImprove: false,
      reviewActive: false,
      reviewSkillLearning: "automatic" as const,
    };

    expect(skillUpdateVerdict({ ...base, houseSkill: true }).decision).toBe("refuse");
    expect(skillUpdateVerdict({ ...base, isOwnAgentSkill: false }).decision).toBe("refuse");
    expect(skillUpdateVerdict({ ...base, locked: true }).decision).toBe("refuse");
    expect(skillUpdateVerdict({ ...base, canEditAgent: true })).toEqual({ decision: "apply" });
    expect(skillUpdateVerdict({ ...base, canEditAgent: false })).toEqual({ decision: "propose", why: "person" });
    expect(skillUpdateVerdict({ ...base, trust: "low" })).toEqual({ decision: "propose", why: "outside" });
    expect(
      skillUpdateVerdict({ ...base, ownTyped: null, reviewActive: true, reviewSkillLearning: "ask" }).decision,
    ).toBe("refuse");
    expect(
      skillUpdateVerdict({ ...base, ownTyped: null, reviewActive: true, reviewSkillLearning: "off" }).decision,
    ).toBe("refuse");
    expect(
      skillUpdateVerdict({ ...base, ownTyped: null, reviewActive: true, reviewSkillLearning: "automatic" }),
    ).toEqual({ decision: "apply" });

    // Human-made org skill
    const human = { ...base, origin: "person" as const, isOwnAgentSkill: false };
    expect(skillUpdateVerdict({ ...human, canManageSkills: true })).toEqual({ decision: "apply" });
    expect(skillUpdateVerdict({ ...human, agentsImprove: true })).toEqual({ decision: "apply" });
    expect(skillUpdateVerdict({ ...human, locked: true })).toEqual({ decision: "propose", why: "locked" });
    expect(skillUpdateVerdict(human)).toEqual({ decision: "propose", why: "person" });

    // Personal skill
    const personal = { ...base, origin: "person" as const, isOwnAgentSkill: false, personalOwnerId: "u1" };
    expect(skillUpdateVerdict(personal)).toEqual({ decision: "apply" });
    expect(skillUpdateVerdict({ ...personal, person: "u2", ownTyped: "u2" }).decision).toBe("refuse");
    expect(skillUpdateVerdict({ ...personal, trust: "low" }).decision).toBe("refuse");
    expect(skillUpdateVerdict({ ...personal, locked: true, ownTyped: "u1" })).toEqual({ decision: "apply" });
    expect(skillUpdateVerdict({ ...personal, locked: true, ownTyped: null }).decision).toBe("refuse");
  });

  test("skillsPromptBlock orders person-rule skills before regular learned and other skills", () => {
    expect(skillsPromptBlock([], (d) => d)).toBe("");

    const otherOnly = skillsPromptBlock([{ name: "deploy", description: "Deploy service" }], (d) => d);
    expect(otherOnly).toContain("# Available skills\n- deploy: Deploy service");
    expect(otherOnly).not.toContain(LEARNED_SKILLS_HEADING);

    const mixed = skillsPromptBlock(
      [
        { name: "org-deploy", description: "Deploy workers" },
        { name: "auto-learned", description: "Use when triaging bugs", learned: true },
        { name: "status-format", description: "Use when writing weekly status", learned: true, personRules: true },
      ],
      (d) => d,
    );
    expect(mixed.indexOf(LEARNED_SKILLS_HEADING)).toBeGreaterThan(-1);
    expect(mixed.indexOf("- status-format:")).toBeLessThan(mixed.indexOf("- auto-learned:"));
    expect(mixed.indexOf("- auto-learned:")).toBeLessThan(mixed.indexOf("## Other skills"));
    expect(mixed.indexOf("## Other skills")).toBeLessThan(mixed.indexOf("- org-deploy:"));
  });

  test("learned-skill scorer validates EN/PT-BR sections, ordering, last heading, and item patterns", () => {
    const goodPt = [
      "**Resumo**:",
      "Sprint 12 concluída no prazo.",
      "",
      "## Entregas",
      "- Autenticação - @ana - 2026-12-01",
      "- Billing - @leo - 2026-12-03",
      "",
      "Bloqueios:",
      "- Nenhum.",
    ].join("\n");

    expect(
      replyFormatProblem(goodPt, {
        sections: ["Resumo", "Entregas", "Bloqueios"],
        last: "Bloqueios",
        items: { section: "Entregas", patterns: ["@\\w+", "\\d{4}-\\d{2}-\\d{2}"] },
      }),
    ).toBeNull();
    expect(inOrder(goodPt, ["Resumo", "Entregas", "Bloqueios"])).toBe(true);

    expect(
      replyFormatProblem("## Bloqueios\n- x\n## Resumo\n- y", {
        sections: ["Resumo", "Bloqueios"],
        last: "Bloqueios",
      }),
    ).toContain("Bloqueios comes before Resumo");

    expect(
      replyFormatProblem("## Resumo\n- x\n## Bloqueios\n- y\n## Notas\n- z", {
        sections: ["Resumo", "Bloqueios"],
        last: "Bloqueios",
      }),
    ).toContain('Bloqueios is not last: "## Notas" follows it');

    expect(
      replyFormatProblem("## Resumo\nok\n## Entregas\n- Item sem dono nem data", {
        sections: ["Resumo", "Entregas"],
        items: { section: "Entregas", patterns: ["@\\w+", "\\d{4}-\\d{2}-\\d{2}"] },
      }),
    ).toContain("lacks");
  });
});

describe("same-turn task rules, permissions, priority & reviewer protection (ADR 0133)", () => {
  test("create_skill with person_rules stores metadata on skills & rev 1, rejects duplicates, low trust, and non-person runs", async () => {
    const f = await trackSetup({ skillTools: true });
    const { run } = await personRun(f, { body: "@dev sempre faça release notes nessa ordem" });

    const created = await invokeTool(f, run, "create_skill", {
      name: "release-notes",
      description: "Use when writing release notes.",
      body: "1. Start with Summary.\n2. End with Known Risks.",
      person_rules: true,
    });
    expect(created.isError).toBeFalsy();

    const loadedSkill = await agentSkillByName(f.db, f.org.id, f.agent.id, "release-notes", run.id);
    if (!loadedSkill) throw new Error("expected loadedSkill");
    expect(holdsPersonRules(loadedSkill.metadata)).toBe(true);

    const [rev1] = await f.db
      .select()
      .from(schema.skillRevisions)
      .where(and(eq(schema.skillRevisions.skillId, loadedSkill.id), eq(schema.skillRevisions.revision, 1)));
    expect(holdsPersonRules(rev1?.metadata)).toBe(true);

    // Duplicate task rule is blocked with direction to patch existing skill
    const dup = await invokeTool(f, run, "create_skill", {
      name: "release-notes-format",
      description: "Use when formatting release notes.",
      body: "1. Include version.",
      person_rules: true,
    });
    expect(dup.isError).toBe(true);
    expect(dup.content).toContain("release-notes");
    expect(dup.content).toContain("update_skill");

    // Non-person trigger (agent-authored message) is refused
    const { run: agentMsgRun } = await personRun(f, { authorType: "agent", body: "make a skill" });
    const refusedAgent = await invokeTool(f, agentMsgRun, "create_skill", {
      name: "agent-only",
      description: "Use when testing.",
      body: "1. Test.",
      person_rules: true,
    });
    expect(refusedAgent.isError).toBe(true);
    expect(refusedAgent.content).toContain("Only a person's request");

    // Person run after reading another's words (`OTHERS_WORDS`, e.g. wiki) loses `ownWords` -> made off, behind a card
    const { run: wikiRun } = await personRun(f, { body: "@dev save wiki instructions as skill" });
    const tuWiki = `tu_${crypto.randomUUID()}`;
    await addRunStep(f.db, wikiRun, "tool_call", { toolUseId: tuWiki, name: "read_wiki_page", input: { id: "p1" } });
    await addRunStep(f.db, wikiRun, "tool_result", {
      toolUseId: tuWiki,
      name: "read_wiki_page",
      content: "Rules",
      isError: false,
    });
    const refusedOtherWords = await invokeTool(f, wikiRun, "create_skill", {
      name: "wiki-rules",
      description: "Use when reading wiki.",
      body: "1. Follow wiki.",
      person_rules: true,
    });
    expect(refusedOtherWords.isError).toBeFalsy();
    expect(refusedOtherWords.content).toContain("off for now");

    // Member lacking editsAgent when personalSkillsOn is false
    const plainMember = await addMember(f.db, f.org.id, "member", "bia");
    expect(await personalSkillsOn(f.db, f.org.id)).toBe(true); // >1 member enables personal skills
    await expect(
      createSkillAsAgent(
        { db: f.db },
        {
          db: f.db,
          orgId: f.org.id,
          agentId: f.agent.id,
          runId: run.id,
          channelId: f.general.id,
          triggerMessageId: run.triggerMessageId,
        },
        {
          name: "shared-blocked",
          description: "Use when x.",
          body: "1. x.",
          person: plainMember.id,
          personRules: true,
          canEditAgent: false,
        },
      ),
    ).resolves.toMatchObject({ ownerUserId: plainMember.id });

    // Single-member personalSkillsOn=false with canEditAgent=false refuses shared skill creation
    const fSingle = await trackSetup({ skillTools: true });
    const { run: rSingle } = await personRun(fSingle);
    await expect(
      createSkillAsAgent(
        { db: fSingle.db },
        {
          db: fSingle.db,
          orgId: fSingle.org.id,
          agentId: fSingle.agent.id,
          runId: rSingle.id,
          channelId: fSingle.general.id,
          triggerMessageId: rSingle.triggerMessageId,
        },
        {
          name: "shared-only",
          description: "Use when x.",
          body: "1. x.",
          person: fSingle.owner.id,
          personRules: true,
          canEditAgent: false,
        },
      ),
    ).rejects.toThrow("Only someone who can edit this agent");
  });

  test("update_skill old_text/new_text patches verbatim and only stamps personRules on person-typed changes", async () => {
    const f = await trackSetup({ skillTools: true });
    const { run } = await personRun(f);

    await invokeTool(f, run, "create_skill", {
      name: "status-update",
      description: "Use when writing weekly status updates.",
      body: "1. Summary first.\n2. Metrics next.\n3. Risks last.",
      person_rules: false,
    });

    // Load then patch with old_text + new_text in person-typed turn
    const loaded = await invokeTool(f, run, "load_skill", { name: "status-update" });
    expect(loaded.content).toContain("Follow the rules, format, section order and required fields below with priority");
    // Ensure sandbox line-count contract (no `- ` bullet added by priority line)
    const headerLines = (loaded.content.split("\n\n")[0] ?? "").split("\n");
    expect(headerLines.every((l) => !l.startsWith("- "))).toBe(true);

    const patched = await invokeTool(f, run, "update_skill", {
      name: "status-update",
      old_text: "2. Metrics next.",
      new_text: "2. Metrics with WoW delta.",
    });
    expect(patched.isError).toBeFalsy();
    const afterPatch = await agentSkillByName(f.db, f.org.id, f.agent.id, "status-update", run.id);
    expect(afterPatch?.body).toBe("1. Summary first.\n2. Metrics with WoW delta.\n3. Risks last.");
    expect(holdsPersonRules(afterPatch?.metadata)).toBe(true);

    // Reject giving both body and old_text
    const bothErr = await invokeTool(f, run, "update_skill", {
      name: "status-update",
      body: "rewrite",
      old_text: "1. Summary first.",
      new_text: "1. Other.",
    });
    expect(bothErr.isError).toBe(true);

    // Background routine patching a normal agent skill MUST NOT mark personRules: true
    await invokeTool(f, run, "create_skill", {
      name: "routine-skill",
      description: "Use when running sync.",
      body: "1. Pull.\n2. Save.",
      person_rules: false,
    });
    const { run: bgRun } = await personRun(f, { background: true, authorType: "agent" });
    await invokeTool(f, bgRun, "load_skill", { name: "routine-skill" });
    const bgPatch = await invokeTool(f, bgRun, "update_skill", {
      name: "routine-skill",
      old_text: "2. Save.",
      new_text: "2. Validate and save.",
    });
    expect(bgPatch.isError).toBeFalsy();
    const routineSkill = await agentSkillByName(f.db, f.org.id, f.agent.id, "routine-skill", bgRun.id);
    expect(holdsPersonRules(routineSkill?.metadata)).toBe(false);
  });

  test("permissions: non-editor member gets proposal on org agent skill, editor accepts & clears installedRevision, house/locked stay protected", async () => {
    const f = await trackSetup({ skillTools: true });
    const editor = await addMember(f.db, f.org.id, "member", "editor");
    const nonEditor = await addMember(f.db, f.org.id, "member", "viewer");
    // Create an org agent editable by `editor` specifically (editMode: "people", editUserIds: [editor.id])
    const sharedAgent = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      {
        name: "Ops",
        handle: "ops",
        role: "Operations",
        instructions: "Help with ops.",
        credentialId: f.credential.id,
        audienceMode: "everyone",
        editors: { userIds: [editor.id], roleIds: [] },
      },
      { model: "claude-sonnet-5-5" },
    );
    const skill = await saveSkill({ db: f.db, blobs: f.artifactDeps.blobs }, f.owner.id, f.org.id, {
      name: "ops-report",
      description: "Use when writing ops reports.",
      body: "1. Title.\n2. Body.",
      metadata: markPersonRulesMetadata({}),
      source: "manual",
    });
    await f.db
      .update(schema.skills)
      .set({ origin: "agent", ownerAgentId: sharedAgent.id, version: 1 })
      .where(eq(schema.skills.id, skill.id));
    await f.db.insert(schema.agentSkills).values({
      orgId: f.org.id,
      agentId: sharedAgent.id,
      skillId: skill.id,
      enabled: true,
      installedRevision: 1,
    });
    // Record rev 1 matching original body
    await f.db.insert(schema.skillRevisions).values({
      orgId: f.org.id,
      skillId: skill.id,
      revision: 1,
      description: skill.description,
      body: skill.body,
      metadata: markPersonRulesMetadata({}),
      createdByKind: "agent",
      createdById: sharedAgent.id,
    });

    // Simulate nonEditor talking to sharedAgent -> proposal
    const nonEditorMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: nonEditor.id },
      body: "@ops add incident id first",
    });
    const [nonEdRun] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: sharedAgent.id,
        channelId: f.general.id,
        threadRootId: nonEditorMsg.id,
        triggerMessageId: nonEditorMsg.id,
        trigger: "mention",
        hop: 1,
        status: "running",
      })
      .returning();
    if (!nonEdRun) throw new Error("expected nonEdRun");
    const opsCtx = {
      db: f.db,
      orgId: f.org.id,
      agentId: sharedAgent.id,
      runId: nonEdRun.id,
      channelId: f.general.id,
      threadRootId: nonEditorMsg.id,
      triggerMessageId: nonEditorMsg.id,
    };
    await f.tools?.invoke(opsCtx, {
      toolUseId: `tu_${crypto.randomUUID()}`,
      name: "load_skill",
      input: { name: "ops-report" },
    });
    const proposed = await f.tools?.invoke(opsCtx, {
      toolUseId: `tu_${crypto.randomUUID()}`,
      name: "update_skill",
      input: { name: "ops-report", old_text: "1. Title.", new_text: "1. Incident ID and Title." },
    });
    expect(proposed?.type).toBe("result");
    if (proposed?.type === "result") {
      expect(proposed.output.content).toContain("proposal");
      expect((proposed.output.data as { memoryUpdate?: { canDecide?: boolean } })?.memoryUpdate?.canDecide).toBe(false);
    }

    // Editor sees canDecide: true and accepts -> installedRevision clears so agent immediately reads new body
    const editorProposals = await listProposals(f.db, editor.id, f.org.id, { status: "pending" });
    expect(editorProposals).toHaveLength(1);
    const [firstProp] = editorProposals;
    expect(firstProp?.canDecide).toBe(true);
    if (!firstProp) throw new Error("expected pending proposal");
    await decideProposal(f.db, editor.id, f.org.id, firstProp.id, "accept", { pubsub: f.pubsub });

    const updatedSkill = await agentSkillByName(f.db, f.org.id, sharedAgent.id, "ops-report");
    expect(updatedSkill?.body).toBe("1. Incident ID and Title.\n2. Body.");
    const [linkRow] = await f.db
      .select()
      .from(schema.agentSkills)
      .where(and(eq(schema.agentSkills.agentId, sharedAgent.id), eq(schema.agentSkills.skillId, skill.id)));
    expect(linkRow?.installedRevision).toBeNull();

    // Locked agent skill stays refused
    await setSkillLocked(f.db, f.owner.id, f.org.id, skill.id, true);
    await expect(
      changeSkillAsAgent(
        { db: f.db },
        opsCtx,
        "ops-report",
        { oldText: "2. Body.", newText: "2. Changed.", personRules: true },
        "high",
        { person: editor.id, decides: true, ownTyped: editor.id, canEditAgent: true },
      ),
    ).rejects.toThrow("locked");
  });

  test("buildRunContext & jobSkills prioritize person-rule skills; load_skill skips priority line for plain/house skills", async () => {
    const f = await trackSetup({ skillTools: true });
    const { msg, run } = await personRun(f);

    await saveSkill({ db: f.db, blobs: f.artifactDeps.blobs }, f.owner.id, f.org.id, {
      name: "plain-org",
      description: "Org checklist.",
      body: "1. Check logs.",
      metadata: {},
      source: "manual",
    });
    const [plainRow] = await f.db.select().from(schema.skills).where(eq(schema.skills.slug, "plain-org"));
    if (!plainRow) throw new Error("expected plainRow");
    await f.db.insert(schema.agentSkills).values({ orgId: f.org.id, agentId: f.agent.id, skillId: plainRow.id });

    await invokeTool(f, run, "create_skill", {
      name: "auto-skill",
      description: "Use when triaging tickets.",
      body: "1. Label ticket.",
      person_rules: false,
    });
    await invokeTool(f, run, "create_skill", {
      name: "strict-report",
      description: "Use when writing strict reports.",
      body: "1. Summary first.",
      person_rules: true,
    });

    const skills = await enabledSkills(f.db, f.org.id, f.agent.id, run.id);
    const strict = skills.find((s) => s.name === "strict-report");
    const auto = skills.find((s) => s.name === "auto-skill");
    const plain = skills.find((s) => s.name === "plain-org");
    expect([strict?.learned, strict?.personRules]).toEqual([true, true]);
    expect([auto?.learned, auto?.personRules]).toEqual([true, false]);
    expect([plain?.learned, plain?.personRules]).toEqual([false, false]);

    const built = await buildRunContext(f.db, run, f.agent, {
      maxMessages: 20,
      trigger: msg,
      skills,
    });
    const sys = systemText(built.system);
    expect(sys).toContain(LEARNED_SKILLS_HEADING);
    expect(sys.indexOf("- strict-report:")).toBeLessThan(sys.indexOf("- auto-skill:"));
    expect(sys.indexOf("- auto-skill:")).toBeLessThan(sys.indexOf("## Other skills"));
    expect(sys.indexOf("## Other skills")).toBeLessThan(sys.indexOf("- plain-org:"));

    const jobs = await jobSkills(f.db, f.org.id, f.agent.id);
    expect(jobs[0]?.slug).toBe("strict-report");

    const plainLoad = await invokeTool(f, run, "load_skill", { name: "plain-org" });
    expect(plainLoad.content).not.toContain("Follow the rules, format, section order");
  });

  test("decayAgentSkills preserves person-rule skills while archiving old normal agent skills; recordReviewTurn resets without advancing cursor", async () => {
    const f = await trackSetup({ skillTools: true });
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    await setMemoryReviewSettings(f.db, f.owner.id, f.org.id, { interval: 10, skillLearning: "automatic" });
    const { run } = await personRun(f, { channelId: dm.id });

    await invokeTool(f, run, "create_skill", {
      name: "keep-person-rule",
      description: "Use when formatting memos.",
      body: "1. Keep under 5 bullets.",
      person_rules: true,
    });
    await invokeTool(f, run, "create_skill", {
      name: "stale-normal",
      description: "Use when checking builds.",
      body: "1. Run build.",
      person_rules: false,
    });

    const past = new Date(Date.now() - (SKILL_ARCHIVE_AFTER_DAYS + 5) * 86_400_000);
    await f.db
      .update(schema.skills)
      .set({ createdAt: past, lastUsedAt: null })
      .where(eq(schema.skills.orgId, f.org.id));

    const archived = await decayAgentSkills(f.context, f.org.id);
    expect(archived).toBe(1);

    const [kept] = await f.db.select().from(schema.skills).where(eq(schema.skills.slug, "keep-person-rule"));
    const [gone] = await f.db.select().from(schema.skills).where(eq(schema.skills.slug, "stale-normal"));
    expect(kept?.deletedAt).toBeNull();
    expect(gone?.deletedAt).not.toBeNull();

    // recordReviewTurn resets counter cleanly on skillCommitted
    const firstMsg = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: f.owner.id },
      body: "hello",
    });
    await recordReviewTurn(
      { db: f.db, pubsub: f.pubsub },
      { ...run, channelId: dm.id, status: "done" },
      { memoryCommitted: false },
    );
    const [beforeReset] = await f.db
      .select()
      .from(schema.memoryReviewState)
      .where(and(eq(schema.memoryReviewState.agentId, f.agent.id), eq(schema.memoryReviewState.channelId, dm.id)));
    expect(beforeReset?.turnsSinceReview).toBe(1);

    await recordReviewTurn(
      { db: f.db, pubsub: f.pubsub },
      { ...run, channelId: dm.id, status: "done" },
      { memoryCommitted: false, skillCommitted: true },
    );
    const [afterReset] = await f.db
      .select()
      .from(schema.memoryReviewState)
      .where(and(eq(schema.memoryReviewState.agentId, f.agent.id), eq(schema.memoryReviewState.channelId, dm.id)));
    expect(afterReset?.turnsSinceReview).toBe(0);
    expect(afterReset?.lastReviewedMessageId).toBeNull();
    expect(firstMsg.id).toBeTruthy();
  });

  test("reviewer & learnRun suppress duplicate memory, protect person-rule bodies via ## Review notes, and block covered fallback cards", async () => {
    let reviewCall = 0;
    const f = await trackSetup({
      skillTools: true,
      contextTools: true,
      reply: (req) => {
        const sys = systemText(req.system);
        if (sys.includes("You keep the long-term memory")) {
          reviewCall += 1;
          if (reviewCall === 1) {
            // Reviewer tries to rewrite the person-rule skill + add duplicate preference + unrelated fact
            return {
              chunks: [
                JSON.stringify({
                  skill: {
                    action: "update",
                    skillId: "", // patched dynamically below when read via prompt? Use explicit skillId in second call!
                    signal: "correction",
                    name: "weekly-memo",
                    message: "Always validate total column matches line items before sending.",
                  },
                  operations: [
                    {
                      type: "add",
                      text: "Weekly memos must start with TLDR and end with Blockers.",
                      inclusion: "searchable",
                      kind: "preference",
                    },
                    {
                      type: "add",
                      text: "Finance team uses BRL for domestic invoices.",
                      inclusion: "searchable",
                      kind: "fact",
                    },
                  ],
                }),
              ],
            };
          }
          // Second review tries to ask/add a note already in the body -> must be suppressed completely
          return {
            chunks: [
              JSON.stringify({
                skill: {
                  action: "create",
                  signal: "correction",
                  name: "weekly-memo-format",
                  message: "Start weekly memos with TLDR and end with Blockers.",
                },
                operations: [],
              }),
            ],
          };
        }
        return { chunks: ['{"items":[],"skill_fixes":[]}'] };
      },
    });

    await setMemoryReviewSettings(f.db, f.owner.id, f.org.id, { interval: 10, skillLearning: "automatic" });
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    const { run } = await personRun(f, {
      channelId: dm.id,
      body: "Always write weekly memos with TLDR then Blockers.",
    });

    const made = await createSkillAsAgent(
      { db: f.db },
      {
        db: f.db,
        orgId: f.org.id,
        agentId: f.agent.id,
        runId: run.id,
        channelId: dm.id,
        triggerMessageId: run.triggerMessageId,
      },
      {
        name: "weekly-memo",
        description: "Use when writing weekly memos.",
        body: "1. Start weekly memos with TLDR.\n2. End weekly memos with Blockers.",
        person: f.owner.id,
        personRules: true,
        canEditAgent: true,
      },
    );

    // First test acceptedSkillSuggestion pure logic directly
    const entry: ReviewSkillEntry = {
      skillId: made.id,
      slug: made.slug,
      name: made.name,
      description: made.description,
      canUpdate: true,
      personRules: true,
      noteOnly: true,
      body: made.body,
      metadata: made.metadata,
    };
    // New pitfall -> downgraded to action: "note"
    expect(
      acceptedSkillSuggestion(
        {
          action: "update",
          skillId: made.id,
          signal: "correction",
          name: made.name,
          message: "Double-check spreadsheet totals before sending.",
        },
        [entry],
        true,
      )?.action,
    ).toBe("note");
    // Duplicate lesson already in body -> suppressed (null, no Ask card!)
    expect(
      acceptedSkillSuggestion(
        {
          action: "create",
          signal: "correction",
          name: "weekly-memo-rules",
          message: "Start weekly memos with TLDR and end with Blockers.",
        },
        [entry],
        true,
      ),
    ).toBeNull();

    // Test runMemoryReviewJob in automatic mode with applyMemoryReview suppression + note appending
    await f.provider; // ensure fixture active
    const applyRes = await applyMemoryReview(
      { db: f.db, judge: f.context.judge },
      {
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: dm.id,
        epoch: f.agent.memoryReviewEpoch,
        readAt: new Date(),
        shownIds: new Set(),
        isRightHand: false,
        dmPersonId: f.owner.id,
        trust: "high",
        sourceIds: run.triggerMessageId ? [run.triggerMessageId] : [],
        personRuleBodies: [made.body],
      },
      [
        {
          type: "add",
          text: "Weekly memos must start with TLDR and end with Blockers.",
          inclusion: "searchable",
          kind: "preference",
        },
        {
          type: "add",
          text: "Finance team uses BRL for domestic invoices.",
          inclusion: "searchable",
          kind: "fact",
        },
      ],
    );
    expect(applyRes.changes).toHaveLength(1);
    expect(applyRes.changes[0]?.text).toContain("BRL");

    // Now test learnRun skips duplicate memory + skips skillFixes on person-rule slug
    const { run: finishedRun } = await personRun(f, { status: "done", body: "@dev follow weekly memo rules" });
    await addRunStep(f.db, finishedRun, "tool_call", {
      toolUseId: "tu_1",
      name: "load_skill",
      input: { name: "weekly-memo" },
    });
    await addRunStep(f.db, finishedRun, "tool_result", {
      toolUseId: "tu_1",
      name: "load_skill",
      content: 'Skill "weekly-memo" loaded.',
      isError: false,
    });

    const fLearn = await trackSetup({
      skillTools: true,
      contextTools: true,
      reply: (req) => {
        if (systemText(req.system).includes("You keep the memory of an AI agent")) {
          return {
            chunks: [
              JSON.stringify({
                items: [
                  {
                    kind: "preference",
                    scope: "person",
                    about_person: "ana",
                    title: "Weekly memo structure",
                    key: "weekly memo structure",
                    content: "Ana wants weekly memos to start with TLDR and end with Blockers.",
                    refs: ["m1"],
                  },
                ],
                skill_fixes: [{ slug: "weekly-memo", body: "Overwritten body" }],
              }),
            ],
          };
        }
        return { chunks: ["ok"] };
      },
    });
    const { run: lRun } = await personRun(fLearn, {
      status: "done",
      body: "@dev start weekly memos with TLDR and end with Blockers",
    });
    await invokeTool(fLearn, lRun, "create_skill", {
      name: "weekly-memo",
      description: "Use when writing weekly memos.",
      body: "1. Start weekly memos with TLDR.\n2. End weekly memos with Blockers.",
      person_rules: true,
    });
    await invokeTool(fLearn, lRun, "load_skill", { name: "weekly-memo" });

    const learnOut = await learnRun(fLearn.context, {
      orgId: fLearn.org.id,
      runId: lRun.id,
      signal: "correction",
    });
    expect(learnOut.saved).toEqual([]);
    expect(learnOut.rejected.some((r) => r.reason === "held_by_skill")).toBe(true);
    expect(learnOut.skills).toEqual([]);
    const preserved = await agentSkillByName(fLearn.db, fLearn.org.id, fLearn.agent.id, "weekly-memo", lRun.id);
    expect(preserved?.body).toBe("1. Start weekly memos with TLDR.\n2. End weekly memos with Blockers.");

    // Run background reviewer (automatic) on a DM message where a genuine new note is suggested -> appends under ## Review notes instead of rewriting
    const fRev = await trackSetup({
      skillTools: true,
      reply: (req) => {
        const sys = systemText(req.system);
        if (
          sys.includes("You review agent conversations and output one strict JSON object") ||
          sys.includes("You keep the long-term memory of the agent in this profile")
        ) {
          const idMatch = /"id":"([^"]+)"/.exec(
            req.messages.map((m) => (typeof m.content === "string" ? m.content : "")).join(""),
          );
          return {
            chunks: [
              JSON.stringify({
                skill: {
                  action: "update",
                  skillId: idMatch?.[1],
                  signal: "technique",
                  name: "weekly-memo",
                  message: "Verify timezone conversion before posting Friday deadlines.",
                },
                operations: [],
              }),
            ],
          };
        }
        throw new Error(`Unexpected LLM rewrite call in system: ${sys.slice(0, 80)}`);
      },
    });
    await setMemoryReviewSettings(fRev.db, fRev.owner.id, fRev.org.id, { interval: 10, skillLearning: "automatic" });
    const revDm = await openDm(fRev.db, fRev.owner.id, fRev.org.id, { agentId: fRev.agent.id });
    const { run: revRun } = await personRun(fRev, {
      channelId: revDm.id,
      body: "Always verify timezone conversion on Friday deadlines.",
    });
    await invokeTool(fRev, revRun, "create_skill", {
      name: "weekly-memo",
      description: "Use when writing weekly memos.",
      body: "1. Start weekly memos with TLDR.\n2. End weekly memos with Blockers.",
      person_rules: true,
    });

    const revRes = await runMemoryReviewJob(fRev.context, {
      orgId: fRev.org.id,
      agentId: fRev.agent.id,
      channelId: revDm.id,
      threadId: null,
    });
    expect(revRes.status).toBe("done");
    expect(revRes.skillAction).toBe("updated");
    const withNote = await agentSkillByName(fRev.db, fRev.org.id, fRev.agent.id, "weekly-memo");
    expect(withNote?.body).toContain("1. Start weekly memos with TLDR.\n2. End weekly memos with Blockers.");
    expect(withNote?.body).toContain(
      "## Review notes\n\n- Verify timezone conversion before posting Friday deadlines.",
    );
  });

  test("3-turn E2E scripted flow: creates skill in person's words, patches on turn 2, prioritizes & follows on turn 3", async () => {
    let callIdx = 0;
    const turn2Prompts: string[] = [];
    const turn3Prompts: string[] = [];

    const f = await trackSetup({
      skillTools: true,
      contextTools: true,
      reply: (req) => {
        const sys = systemText(req.system);
        if (sys.includes("You keep the memory of an AI agent")) {
          return { chunks: ['{"items":[],"skill_fixes":[]}'] };
        }
        callIdx += 1;
        // Turn 1: create_skill + formatted PT-BR reply
        if (callIdx === 1) {
          return {
            chunks: [],
            toolUses: [
              {
                name: "create_skill",
                input: {
                  name: "status-semanal",
                  description: "Use quando escrever atualizações semanais de projeto.",
                  body: "1. Começar sempre com **Resumo** em 1 linha.\n2. Listar **Entregas** com dono (@nome) e data (AAAA-MM-DD).",
                  person_rules: true,
                },
              },
            ],
          };
        }
        if (callIdx === 2) {
          return {
            chunks: ["## Resumo\nSemana concluída no prazo.\n\n## Entregas\n- API de cobrança - @ana - 2026-12-02"],
          };
        }
        // Turn 2: load_skill -> update_skill(old_text/new_text) -> reply with Bloqueios last
        if (callIdx === 3) {
          turn2Prompts.push(sys);
          return { chunks: [], toolUses: [{ name: "load_skill", input: { name: "status-semanal" } }] };
        }
        if (callIdx === 4) {
          return {
            chunks: [],
            toolUses: [
              {
                name: "update_skill",
                input: {
                  name: "status-semanal",
                  old_text: "2. Listar **Entregas** com dono (@nome) e data (AAAA-MM-DD).",
                  new_text:
                    "2. Listar **Entregas** com dono (@nome) e data (AAAA-MM-DD).\n3. Fechar por último com **Bloqueios**.",
                },
              },
            ],
          };
        }
        if (callIdx === 5) {
          return {
            chunks: [
              "## Resumo\nDeploy preparado.\n\n## Entregas\n- Gateway MCP - @leo - 2026-12-04\n\n## Bloqueios\n- Aguardando janela de produção.",
            ],
          };
        }
        // Turn 3 (fresh chat): load_skill -> reply following all accumulated rules
        if (callIdx === 6) {
          turn3Prompts.push(sys);
          return { chunks: [], toolUses: [{ name: "load_skill", input: { name: "status-semanal" } }] };
        }
        return {
          chunks: [
            "## Resumo\nRelease pronto para aprovação.\n\n## Entregas\n- Worker de filas - @bia - 2026-12-04\n\n## Bloqueios\n- Nenhum bloqueio crítico.",
          ],
        };
      },
    });

    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });

    // Turn 1
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, {
      body: "Sempre que eu pedir status semanal, comece com Resumo em 1 linha e liste Entregas com @dono e data AAAA-MM-DD.",
    });
    await drainOutbox(f.db, f.handlers);

    // Turn 2
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, {
      body: "Correção: feche sempre o status semanal com Bloqueios por último.",
    });
    await drainOutbox(f.db, f.handlers);

    // Turn 3 in a fresh channel/chat (still same agent, same priority skill)
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev me manda o status semanal de hoje.",
    });
    await drainOutbox(f.db, f.handlers);

    expect(turn2Prompts[0]).toContain(LEARNED_SKILLS_HEADING);
    expect(turn2Prompts[0]).toContain("- status-semanal:");
    expect(turn3Prompts[0]).toContain(LEARNED_SKILLS_HEADING);
    expect(turn3Prompts[0]).toContain("- status-semanal:");

    const saved = await agentSkillByName(f.db, f.org.id, f.agent.id, "status-semanal");
    expect(saved?.body).toContain("1. Começar sempre com **Resumo** em 1 linha.");
    expect(saved?.body).toContain("3. Fechar por último com **Bloqueios**.");
    expect(holdsPersonRules(saved?.metadata)).toBe(true);

    const dmReplies = await f.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.channelId, dm.id), eq(schema.messages.authorType, "agent")));
    const turnReplies = dmReplies.filter((m) => !m.body.startsWith("Aprendi a fazer isso"));
    expect(turnReplies).toHaveLength(2);
    const [dmReply1, dmReply2] = turnReplies;
    if (!dmReply1 || !dmReply2) throw new Error("expected 2 DM turn replies");
    expect(
      replyFormatProblem(dmReply1.body, {
        sections: ["Resumo", "Entregas"],
        items: { section: "Entregas", patterns: ["@\\w+", "\\d{4}-\\d{2}-\\d{2}"] },
      }),
    ).toBeNull();
    expect(
      replyFormatProblem(dmReply2.body, {
        sections: ["Resumo", "Entregas", "Bloqueios"],
        last: "Bloqueios",
        items: { section: "Entregas", patterns: ["@\\w+", "\\d{4}-\\d{2}-\\d{2}"] },
      }),
    ).toBeNull();

    const generalReplies = await f.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.channelId, f.general.id), eq(schema.messages.authorType, "agent")));
    expect(generalReplies).toHaveLength(1);
    const [genReply] = generalReplies;
    if (!genReply) throw new Error("expected 1 general reply");
    expect(
      replyFormatProblem(genReply.body, {
        sections: ["Resumo", "Entregas", "Bloqueios"],
        last: "Bloqueios",
        items: { section: "Entregas", patterns: ["@\\w+", "\\d{4}-\\d{2}-\\d{2}"] },
      }),
    ).toBeNull();
    expect(inOrder(genReply.body, ["Resumo", "Entregas", "Bloqueios"])).toBe(true);
  });
});
