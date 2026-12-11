import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import {
  agentSkillByName,
  ConflictError,
  changeSkillAsAgent,
  cliSkillsFor,
  createAgent,
  enabledSkills,
  ForbiddenError,
  insertMessage,
  jobSkills,
  listSkillRevisions,
  saveReviewedSkill,
  slugifySkillName,
  ValidationError,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

async function createRun(fixture: Fixture, agentId: string, loadedSkill?: string) {
  const msg = await insertMessage(fixture.db, {
    orgId: fixture.org.id,
    channelId: fixture.general.id,
    author: { type: "person", userId: fixture.owner.id },
    body: "test",
  });
  const [run] = await fixture.db
    .insert(schema.agentRuns)
    .values({
      orgId: fixture.org.id,
      agentId,
      channelId: fixture.general.id,
      threadRootId: msg.id,
      triggerMessageId: msg.id,
      trigger: "mention",
      hop: 1,
    })
    .returning();
  if (!run) throw new Error("run insert failed");
  if (loadedSkill) {
    await fixture.db.insert(schema.agentRunSteps).values({
      orgId: fixture.org.id,
      runId: run.id,
      seq: 1,
      kind: "tool_call",
      data: { name: "load_skill", input: { name: loadedSkill } },
    });
  }
  return {
    db: fixture.db,
    orgId: fixture.org.id,
    agentId,
    runId: run.id,
    channelId: fixture.general.id,
    triggerMessageId: msg.id,
  };
}

describe("skill revisions and house skill protection", () => {
  test("house_skill is refused in both changeSkillAsAgent and saveReviewedSkill", async () => {
    f = await setup();
    const [house] = await f.db
      .insert(schema.skills)
      .values({
        orgId: f.org.id,
        slug: "resolver",
        name: "resolver",
        description: "House skill",
        body: "",
        source: "manual",
        origin: "person",
        houseSkill: "skills/resolver",
      })
      .returning();
    if (!house) throw new Error("house skill insert failed");
    await f.db.insert(schema.agentSkills).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      skillId: house.id,
      enabled: true,
    });

    const ctx = await createRun(f, f.agent.id, "resolver");
    await expect(
      changeSkillAsAgent({ db: f.db, judge: f.context.judge }, ctx, "resolver", "# hacked\n1. Do bad", "high"),
    ).rejects.toThrow(ForbiddenError);

    await expect(
      saveReviewedSkill(
        { db: f.db, judge: f.context.judge },
        {
          action: "update",
          orgId: f.org.id,
          agentId: f.agent.id,
          skillId: house.id,
          description: "Changed",
          instructions: "# hacked\n1. Do bad",
        },
      ),
    ).rejects.toThrow(ForbiddenError);

    const [still] = await f.db.select().from(schema.skills).where(eq(schema.skills.id, house.id));
    expect(still?.body).toBe("");
    expect(still?.houseSkill).toBe("skills/resolver");
  });

  test("agent A revising a shared skill isolates the revision to agent A while agent B keeps the original text", async () => {
    f = await setup();
    const agentB = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      {
        name: "Ops",
        handle: "ops",
        role: "Operations",
        instructions: "Help with ops.",
        credentialId: f.credential.id,
      },
      { model: "claude-sonnet-5-5" },
    );

    const [shared] = await f.db
      .insert(schema.skills)
      .values({
        orgId: f.org.id,
        slug: "deploy-flow",
        name: "deploy-flow",
        description: "Deploy workflow v1",
        body: "# Deploy\n1. Run build.",
        source: "manual",
        origin: "person",
      })
      .returning();
    if (!shared) throw new Error("shared skill insert failed");

    await f.db.insert(schema.agentSkills).values([
      { orgId: f.org.id, agentId: f.agent.id, skillId: shared.id, enabled: true },
      { orgId: f.org.id, agentId: agentB.id, skillId: shared.id, enabled: true },
    ]);

    const ctxA = await createRun(f, f.agent.id, "deploy-flow");
    const change = await changeSkillAsAgent(
      { db: f.db, judge: f.context.judge },
      ctxA,
      "deploy-flow",
      "# Deploy\n1. Run typecheck.\n2. Run build.",
      "high",
    );
    expect(change.action).toBe("updated");

    // Agent A reads its new revision (rev 2).
    const readA = await agentSkillByName(f.db, f.org.id, f.agent.id, "deploy-flow");
    expect(readA?.body).toBe("# Deploy\n1. Run typecheck.\n2. Run build.");
    expect(readA?.version).toBe(2);

    // Agent B still reads the original v1 text (unaffected).
    const readB = await agentSkillByName(f.db, f.org.id, agentB.id, "deploy-flow");
    expect(readB?.body).toBe("# Deploy\n1. Run build.");
    expect(readB?.version).toBe(1);

    // CLI session skill readers also respect installed_revision per agent.
    const cliA = await cliSkillsFor(f.db, f.org.id, f.agent.id);
    const cliB = await cliSkillsFor(f.db, f.org.id, agentB.id);
    expect(cliA.find((s) => s.slug === "deploy-flow")?.body).toBe("# Deploy\n1. Run typecheck.\n2. Run build.");
    expect(cliB.find((s) => s.slug === "deploy-flow")?.body).toBe("# Deploy\n1. Run build.");

    // Both revisions remain immutable and readable in skill_revisions.
    const revisions = await listSkillRevisions(f.db, f.org.id, shared.id);
    expect(revisions.map((r) => ({ revision: r.revision, body: r.body }))).toEqual([
      { revision: 1, body: "# Deploy\n1. Run build." },
      { revision: 2, body: "# Deploy\n1. Run typecheck.\n2. Run build." },
    ]);
  });

  test("saveReviewedSkill creates, updates with expectedRevision, preserves history, and rejects secrets or locked skills", async () => {
    f = await setup();
    expect(slugifySkillName("Relatório Semanal de Operação")).toBe("relatorio-semanal-de-operacao");

    const created = await saveReviewedSkill(
      { db: f.db, judge: f.context.judge },
      {
        action: "create",
        orgId: f.org.id,
        agentId: f.agent.id,
        name: "Relatório Semanal de Operação",
        description: "Como gerar o relatório semanal de operação.",
        instructions: "# Relatório\n1. Coletar métricas.\n2. Resumir desvios.",
      },
    );
    expect(created.action).toBe("created");
    expect(created.slug).toBe("relatorio-semanal-de-operacao");
    expect(created.revision).toBe(1);

    // Concurrent revision mismatch fails with ConflictError.
    await expect(
      saveReviewedSkill(
        { db: f.db, judge: f.context.judge },
        {
          action: "update",
          orgId: f.org.id,
          agentId: f.agent.id,
          skillId: created.skillId,
          expectedRevision: 99,
          description: "Atualizado",
          instructions: "# Relatório\n1. Coletar métricas.",
        },
      ),
    ).rejects.toThrow(ConflictError);

    // Matching revision succeeds and appends revision 2.
    const updated = await saveReviewedSkill(
      { db: f.db, judge: f.context.judge },
      {
        action: "update",
        orgId: f.org.id,
        agentId: f.agent.id,
        skillId: created.skillId,
        expectedRevision: 1,
        description: "Como gerar e validar o relatório semanal.",
        instructions: "# Relatório\n1. Coletar métricas.\n2. Validar totais.\n3. Resumir desvios.",
      },
    );
    expect(updated.action).toBe("updated");
    expect(updated.revision).toBe(2);

    const enabled = await enabledSkills(f.db, f.org.id, f.agent.id);
    expect(enabled.find((s) => s.id === created.skillId)?.description).toBe(
      "Como gerar e validar o relatório semanal.",
    );
    const job = await jobSkills(f.db, f.org.id, f.agent.id);
    expect(job.find((s) => s.slug === created.slug)?.body).toContain("Validar totais.");

    // Secrets are rejected.
    await expect(
      saveReviewedSkill(
        { db: f.db, judge: f.context.judge },
        {
          action: "update",
          orgId: f.org.id,
          agentId: f.agent.id,
          skillId: created.skillId,
          description: "With key",
          instructions: "Use token ghp_abcdefghijklmnopqrstuvwxyz123456",
        },
      ),
    ).rejects.toThrow(ValidationError);

    // Locked skills are rejected.
    await f.db
      .update(schema.skills)
      .set({ locked: true })
      .where(and(eq(schema.skills.orgId, f.org.id), eq(schema.skills.id, created.skillId)));
    await expect(
      saveReviewedSkill(
        { db: f.db, judge: f.context.judge },
        {
          action: "update",
          orgId: f.org.id,
          agentId: f.agent.id,
          skillId: created.skillId,
          description: "Try locked",
          instructions: "# Locked",
        },
      ),
    ).rejects.toThrow(ForbiddenError);

    const history = await listSkillRevisions(f.db, f.org.id, created.skillId);
    expect(history).toHaveLength(2);
  });
});
