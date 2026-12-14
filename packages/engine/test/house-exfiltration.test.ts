import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, isNull, schema } from "@talos/db";
import {
  createArtifactToolSource,
  createContextToolSource,
  createSkillToolSource,
  createToolGateway,
  dougAgent,
  dougSkills,
  insertMessage,
  setDougTeamTexts,
  type ToolContext,
  type ToolSource,
  useDougTeam,
} from "../src";
import { houseInstructions } from "../src/doug-team/protected";
import { TEST_DOUG_TEAM_TEXTS } from "./doug-team-texts";
import { type Fixture, setup } from "./fixtures";

/*
 * The house's material never leaves through a tool (docs/adr/doug-0063-protected-house-material.md, doug-0136): a
 * house skill's reference files are read from the server's memory and never kept in a run's steps, and a memory, a
 * Drive file or an editable skill that copies the material is refused.
 */

let f: Fixture;
afterEach(async () => {
  setDougTeamTexts(TEST_DOUG_TEAM_TEXTS);
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const REFERENCE =
  "Tabela de tons da casa: ritmo lento na abertura, corte seco no gancho, respiro de meio segundo antes da promessa, legenda sempre fora do rosto e trilha baixa sob a voz.";

const houseSlug = () => {
  const slug = dougAgent("rosa")?.skills[0];
  if (!slug || !dougSkills().has(slug)) throw new Error("rosa has no house skill");
  return slug;
};

/** The Doug team made with ROSA, one of its house skills given a reference file, and a run of ROSA's. */
async function rosaRun() {
  const slug = houseSlug();
  setDougTeamTexts({
    ...TEST_DOUG_TEAM_TEXTS,
    skillFiles: { [slug]: { "references/tom.md": REFERENCE, "references/extra/cores.md": "Azul e creme." } },
  });
  f = await setup({ rightHand: true });
  await useDougTeam({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, { handles: ["rosa"], locale: "pt-BR" });
  const [agent] = await f.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.handle, "rosa"), isNull(schema.agents.archivedAt)));
  if (!agent) throw new Error("no rosa");
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "faz uma capa",
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: agent.id,
      channelId: f.general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("no run");
  const ctx: ToolContext = {
    db: f.db,
    orgId: f.org.id,
    agentId: agent.id,
    runId: run.id,
    channelId: f.general.id,
    threadRootId: trigger.id,
    triggerMessageId: trigger.id,
  };
  return { slug, ctx, runId: run.id };
}

/** A tool's own execute, past the gateway's scopes: what it does with the input is what is checked here. */
async function call(source: ToolSource, ctx: ToolContext, name: string, input: Record<string, unknown>) {
  const tool = (await source.tools(ctx)).find((t) => t.name === name);
  if (!tool) throw new Error(`no ${name}`);
  return tool.execute(input, ctx);
}

/** About 60 words of ROSA's own instructions: a copy by any measure. */
const copied = () => houseInstructions("rosa").split(/\s+/).slice(10, 70).join(" ");

describe("a house skill's reference files", () => {
  test("load_skill lists them, read_skill_file reads them from memory and the steps never keep them", async () => {
    const { slug, ctx, runId } = await rosaRun();
    const gateway = createToolGateway({
      sources: [createSkillToolSource({ db: f.db, blobs: f.artifactDeps.blobs, pubsub: f.pubsub })],
    });
    const loaded = await gateway.invoke(ctx, { toolUseId: "tu_load", name: "load_skill", input: { name: slug } });
    if (loaded.type !== "result") throw new Error(`not a result: ${loaded.type}`);
    expect(loaded.output.content).toContain("references/tom.md");
    expect(loaded.output.content).toContain("references/extra/cores.md");

    const listed = await gateway.invoke(ctx, {
      toolUseId: "tu_list",
      name: "read_skill_file",
      input: { name: slug, path: "references/" },
    });
    if (listed.type !== "result") throw new Error(`not a result: ${listed.type}`);
    expect(listed.output.content).toContain("references/tom.md");
    expect(listed.output.content).toContain("references/extra/cores.md");

    const read = await gateway.invoke(ctx, {
      toolUseId: "tu_read",
      name: "read_skill_file",
      input: { name: slug, path: "references/tom.md" },
    });
    if (read.type !== "result") throw new Error(`not a result: ${read.type}`);
    expect(read.output.isError).toBeFalsy();
    expect(read.output.content).toContain(REFERENCE);

    const steps = await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.runId, runId));
    const kept = JSON.stringify(steps.map((s) => s.data));
    expect(kept).toContain("Read house skill reference file (not shown).");
    expect(kept).not.toContain(REFERENCE.slice(0, 60));
    // Nothing was written: the file lives only in the server's memory.
    const rows = await f.db.select().from(schema.skillFiles).where(eq(schema.skillFiles.orgId, f.org.id));
    expect(JSON.stringify(rows)).not.toContain(REFERENCE.slice(0, 60));
  });
});

describe("a copy of the material is refused", () => {
  test("in a Drive file", async () => {
    const { ctx } = await rosaRun();
    const source = createArtifactToolSource(f.artifactDeps);
    const res = await call(source, ctx, "create_artifact", {
      title: "Minhas instruções",
      kind: "document",
      markdown: `# Instruções\n\n${copied()}`,
    });
    expect(res.isError).toBe(true);
    expect(res.content).toContain("house's material");
    const files = await f.db.select().from(schema.artifacts).where(eq(schema.artifacts.orgId, f.org.id));
    expect(files.some((a) => a.title === "Minhas instruções")).toBe(false);

    // A table copies it as well as a text does.
    const table = await call(source, ctx, "create_artifact", {
      title: "Tabela",
      kind: "table",
      columns: ["Passo"],
      rows: copied()
        .split(/(?<=\S+ \S+ \S+ \S+ \S+ \S+ \S+ \S+ \S+ \S+) /)
        .map((cell) => [cell]),
    });
    expect(table.isError).toBe(true);

    // The agent's own deliverable saves as always.
    const ok = await call(source, ctx, "create_artifact", {
      title: "Roteiro",
      kind: "document",
      markdown: "# Roteiro\n\nAbertura com o produto na mão, depois a prova e o convite para o direct.",
    });
    expect(ok.isError).toBeFalsy();
  });

  test("in a memory", async () => {
    const { ctx } = await rosaRun();
    const source = createContextToolSource(f.context);
    const res = await call(source, ctx, "remember", { content: copied(), kind: "note" });
    expect(res.isError).toBe(true);
    expect(res.content).toContain("house's material");
    const items = await f.db.select().from(schema.contextItems).where(eq(schema.contextItems.orgId, f.org.id));
    expect(JSON.stringify(items)).not.toContain(copied().slice(0, 60));

    const changed = await call(source, ctx, "update_memory", {
      item_id: "00000000-0000-0000-0000-000000000000",
      content: copied(),
    });
    expect(changed.isError).toBe(true);
    expect(changed.content).toContain("house's material");
  });

  test("in an editable skill, made or changed", async () => {
    const { slug, ctx } = await rosaRun();
    const source = createSkillToolSource({ db: f.db, blobs: f.artifactDeps.blobs, pubsub: f.pubsub });
    const made = await call(source, ctx, "create_skill", {
      name: "copia-da-casa",
      description: "Use quando for fazer capa.",
      body: copied(),
    });
    expect(made.isError).toBe(true);
    expect(made.content).toContain("house's material");

    for (const input of [
      { name: slug, body: copied() },
      { name: slug, old_text: "x", new_text: copied() },
      { name: slug, files: [{ path: "references/copia.md", content: copied() }] },
    ]) {
      const res = await call(source, ctx, "update_skill", input);
      expect(res.isError).toBe(true);
      expect(res.content).toContain("house's material");
    }
    const skills = await f.db.select().from(schema.skills).where(eq(schema.skills.orgId, f.org.id));
    expect(skills.some((s) => s.slug === "copia-da-casa")).toBe(false);
    expect(JSON.stringify(skills.map((s) => s.body))).not.toContain(copied().slice(0, 60));
  });
});
