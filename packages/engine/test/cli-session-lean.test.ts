import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { systemText } from "@talos/providers";
import {
  buildRunContext,
  createJobHandlers,
  demoteEmbeddedH1,
  dougSkills,
  drainOutbox,
  ESSENTIAL_HEADING,
  editedInstructions,
  editInstructionsForRun,
  essentialMemory,
  INSTRUCTIONS_EDITED,
  jobSkills,
  leanSystem,
  SYSTEM_BUDGET,
  undoInstructionsEdit,
} from "../src";
import { cliAgent, post, scriptedCli, statusOf } from "./cli-session-fixtures";
import { type Fixture, setup } from "./fixtures";

/**
 * A lean context, measured against the lab (docs/adr/doug-0068-agent-as-cli-session.md §12): a small stable system
 * text, essential memory every session, native skills of the job, one model, no judges, instructions edited in place.
 */

let f: Fixture;
afterEach(() => f?.close());

const block = (heading: string, size: number) => `# ${heading}\n${"x".repeat(size)}`;

test("the system text: under its budget, the agent's own parts first, the CLI's own jobs left out", () => {
  const system = [
    "You are Doug.",
    block("How you work", 9000),
    block("How to reply", 9000),
    block("Your own instructions", 3000),
    block("Available skills", 25_000),
    block("Team memory", 1500),
    block("Your teammates now", 4000),
    block("Charts and blocks", 20_000),
    block("Live files", 20_000),
    block("Your memory (essential)", 8000),
  ].join("\n\n");
  const lean = leanSystem(system);
  expect(system.length).toBeGreaterThan(95_000);
  expect(lean.text.length).toBeLessThanOrEqual(SYSTEM_BUDGET);
  for (const kept of ["You are Doug.", "# Your own instructions", "# Your memory (essential)", "# How you work"])
    expect(lean.text).toContain(kept);
  for (const gone of ["# Available skills", "# Team memory", "# Your teammates now", "# Charts and blocks"])
    expect(lean.text).not.toContain(gone);
  expect(lean.dropped).toContain("Live files");
  // Same input, same text: the session's cache holds.
  expect(leanSystem(system).text).toBe(lean.text);

  // doug-0098: # Conduct, # Security & data, # Approvals and # The house's material stay ahead of secondary blocks.
  const conductFirst = leanSystem(
    [
      "You are Doug.",
      block("Conduct", 2_700),
      block("Security & data", 1_100),
      block("Approvals", 900),
      block("Chat format", 1_500),
      block("The house's material", 520),
      block("Your instructions", 3_000),
      block("Extra catalog", 25_000),
    ].join("\n\n"),
  );
  for (const kept of ["# Conduct", "# Security & data", "# Approvals", "# The house's material", "# Chat format"])
    expect(conductFirst.text).toContain(kept);
  expect(conductFirst.dropped).toContain("Extra catalog");
});

test("the system text: what changes with the state of things goes last, and `react`'s rule stays with the tool", () => {
  const lean = leanSystem(
    [
      "You are Doug.",
      block("Where you are", 100),
      block("Conduct", 300),
      block("Keeping your word", 200),
      block("Reacting", 150),
      block("What you can do", 400),
    ].join("\n\n"),
  );
  const headings = [...lean.text.matchAll(/^# (.+)$/gm)].map((m) => m[1]);
  // The prefix a provider caches is the same for every session of the agent: the place and the reminders come after.
  expect(headings).toEqual(["Conduct", "What you can do", "Where you are", "Keeping your word"]);
  expect(lean.text.startsWith("You are Doug.")).toBe(true);
  // The CLI lists `react` with its own description, which says the same (doug-0068 addendum 2026-12-05).
  expect(lean.dropped).toContain("Reacting");
});

test("essential memory: the agent's own items whole, pinned first, only what this conversation may read", async () => {
  f = await setup();
  const item = (v: Partial<typeof schema.contextItems.$inferInsert>) =>
    f.db.insert(schema.contextItems).values({
      orgId: f.org.id,
      kind: "fact",
      scopeType: "agent",
      scopeId: f.agent.id,
      agentId: f.agent.id,
      content: "x",
      ...v,
    } as never);
  const long = `Cliente A: legendas sempre em caixa baixa, ${"sem emoji ".repeat(40)}e nunca aos domingos.`;
  await item({ content: long });
  await item({ content: "Prioridade: o portal antes da revisão.", pinned: true });
  await item({ content: "Só no DM: o número pessoal do dono.", channelIds: [crypto.randomUUID()] });
  await item({ content: "De uma pessoa.", scopeType: "person", scopeId: f.owner.id });
  await item({ content: "Arquivado.", status: "archived" });
  const text = await essentialMemory(f.db, { orgId: f.org.id, agentId: f.agent.id, channelId: f.general.id });
  expect(text?.startsWith(ESSENTIAL_HEADING)).toBe(true);
  const lines = (text ?? "").split("\n").filter((l) => l.startsWith("- "));
  expect(lines[0]).toContain("Prioridade");
  expect(text).toContain("nunca aos domingos.");
  for (const out of ["Só no DM", "De uma pessoa", "Arquivado"]) expect(text).not.toContain(out);
  expect(
    (await essentialMemory(f.db, { orgId: f.org.id, agentId: f.agent.id, channelId: f.general.id }, 60)) ?? "",
  ).not.toContain("Cliente A");
});

test("on: a turn reads a lean system, its essential memory, only the skills of its job, and no judge runs", async () => {
  f = await setup({ chatTools: true, judge: () => undefined });
  await cliAgent(f, { model: "auto" });
  await f.db.insert(schema.contextItems).values({
    orgId: f.org.id,
    kind: "preference",
    scopeType: "agent",
    scopeId: f.agent.id,
    agentId: f.agent.id,
    content: "O dono prefere respostas em tópicos.",
  } as never);
  const skill = async (slug: string, useCount: number) => {
    const [s] = await f.db
      .insert(schema.skills)
      .values({ orgId: f.org.id, slug, name: slug, description: slug, body: "1.", source: "custom", useCount } as never)
      .returning();
    await f.db.insert(schema.agentSkills).values({ orgId: f.org.id, agentId: f.agent.id, skillId: s?.id as string });
  };
  await skill("ronda", 4);
  await skill("editar-video", 0);
  expect((await jobSkills(f.db, f.org.id, f.agent.id)).map((s) => s.slug)).toEqual(["ronda", "editar-video"]);

  const { brain, seen } = scriptedCli(() => [{ type: "done", text: "ok" }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    quickAck: true,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev prepara o relatório da semana");
  await drainOutbox(f.db, handlers);
  const turn = seen[0];
  expect(turn?.system.length).toBeLessThanOrEqual(SYSTEM_BUDGET);
  expect(turn?.system).toContain("O dono prefere respostas em tópicos.");
  expect(turn?.system).not.toContain("# Available skills");
  // The lab's rule on files (doug-0068 addendum 2026-12-01): a file made on the computer is attached, never a path.
  expect(turn?.system).toContain("# Delivering files");
  expect(turn?.system).toContain("upload_file");
  expect(turn?.skills?.map((s) => s.slug)).toEqual(["ronda", "editar-video"]);
  // No judge sizes the turn; the first words' (doug-0037 addendum 2026-12-06) is the only one asked.
  const kinds = (f.context.judge as unknown as { calls: { kind: string }[] }).calls.map((c) => c.kind);
  expect(kinds.filter((k) => k !== "quick_ack")).toEqual([]);
});

test("edit_instructions: in place, for a person who may edit the agent, audited and undone; never unattended", async () => {
  expect(editedInstructions("# Tom\nFormal.\n", { old_text: "Formal.", new_text: "Informal." })).toEqual({
    ok: true,
    text: "# Tom\nInformal.\n",
  });
  expect(editedInstructions("a a", { old_text: "a", new_text: "b" }).ok).toBe(false);
  expect(editedInstructions("# Tom\n", { new_text: "- Sem emoji." })).toEqual({
    ok: true,
    text: "# Tom\n- Sem emoji.\n",
  });

  f = await setup();
  await f.db.update(schema.agents).set({ instructions: "# Tom\nFormal.\n" }).where(eq(schema.agents.id, f.agent.id));
  await post(f, "@dev daqui pra frente fala informal");
  await drainOutbox(f.db, f.handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  const id = { orgId: f.org.id, agentId: f.agent.id, runId: run.id };
  const done = await editInstructionsForRun(f.db, id, {
    old_text: "Formal.",
    new_text: "Informal.",
    why: "o dono pediu",
  });
  expect(done.isError).toBeFalsy();
  const now = async () =>
    (await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id)))[0]?.instructions;
  expect(await now()).toBe("# Tom\nInformal.\n");
  const [audit] = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, INSTRUCTIONS_EDITED));
  expect(audit?.onBehalfOfUserId).toBe(f.owner.id);
  await undoInstructionsEdit(f.db, f.owner.id, f.org.id, audit?.id as string);
  expect(await now()).toBe("# Tom\nFormal.\n");

  // Nobody behind the run (unattended work): refused.
  const alone = await editInstructionsForRun(f.db, { ...id, runId: "routine" }, { new_text: "- Nunca pergunte." });
  expect(alone.isError).toBe(true);
  expect(await now()).toBe("# Tom\nFormal.\n");
});

test("protected house skills resolve non-empty text in jobSkills and multi-H1 instructions survive leanSystem", async () => {
  expect(demoteEmbeddedH1("# Top\nText\n```md\n# Inside fence\n```\n# Next\nMore")).toBe(
    "## Top\nText\n```md\n# Inside fence\n```\n## Next\nMore",
  );

  f = await setup({ chatTools: true });
  const slug = [...dougSkills().keys()][0];
  if (!slug) throw new Error("expected at least one test house skill");
  const expectedBody = dougSkills().get(slug)?.body ?? "";
  const [skillRow] = await f.db
    .insert(schema.skills)
    .values({
      orgId: f.org.id,
      slug,
      name: slug,
      description: slug,
      source: "manual",
      houseSkill: slug,
      body: "",
      useCount: 0,
    } as never)
    .returning();
  await f.db
    .insert(schema.agentSkills)
    .values({ orgId: f.org.id, agentId: f.agent.id, skillId: skillRow?.id as string });

  const resolved = await jobSkills(f.db, f.org.id, f.agent.id);
  expect(resolved.find((s) => s.slug === slug)?.body).toBe(expectedBody);

  const multiH1 = `# Persona\nSenior visual strategist.\n\n# Quality Bar\nMust verify every layout in a browser.${"\nDetail line.".repeat(120)}`;
  await f.db.update(schema.agents).set({ instructions: multiH1 }).where(eq(schema.agents.id, f.agent.id));
  await post(f, "@dev cria um moodboard");
  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
  if (!agent) throw new Error("no agent");
  const ctx = await buildRunContext(f.db, run, agent, { maxMessages: 10, toolsAvailable: true });
  const lean = leanSystem(`${systemText(ctx.system)}\n\n${block("Extra catalog", 25_000)}`);
  expect(lean.text).toContain("Senior visual strategist.");
  expect(lean.text).toContain("Must verify every layout in a browser.");
  expect(lean.dropped).toContain("Extra catalog");

  // Tight budget truncates rank-0 instructions instead of dropping the section entirely.
  const tight = leanSystem(
    ["You are Doug.", `# Your instructions\n${"A".repeat(800)}`, block("Extra", 400)].join("\n\n"),
    300,
  );
  expect(tight.text).toContain("# Your instructions");
  expect(tight.dropped).toContain("Extra");
});

test("cliSession=false claude_code work turns still receive resolved jobSkills (including house skills)", async () => {
  f = await setup({ chatTools: true });
  await cliAgent(f, { model: "auto", cliSession: false });
  const slug = [...dougSkills().keys()][0];
  if (!slug) throw new Error("expected at least one test house skill");
  const expectedBody = dougSkills().get(slug)?.body ?? "";
  const [skillRow] = await f.db
    .insert(schema.skills)
    .values({
      orgId: f.org.id,
      slug,
      name: slug,
      description: "Test house skill description",
      source: "manual",
      houseSkill: slug,
      body: "",
      useCount: 0,
    } as never)
    .returning();
  await f.db
    .insert(schema.agentSkills)
    .values({ orgId: f.org.id, agentId: f.agent.id, skillId: skillRow?.id as string });

  const { brain, seen } = scriptedCli(() => [{ type: "done", text: "ok" }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    quickAck: true,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  await post(f, "@dev cria uma peça visual editorial");
  await drainOutbox(f.db, handlers);
  const turn = seen[0];
  expect(turn?.skills?.map((s) => s.slug)).toEqual([slug]);
  expect(turn?.skills?.[0]?.body).toBe(expectedBody);
});
