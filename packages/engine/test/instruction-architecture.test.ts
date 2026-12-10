import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@dougbot/db";
import { systemText } from "@dougbot/providers";
import {
  BROWSER_GUIDANCE,
  buildRunContext,
  callInstructions,
  contextSections,
  cutAtWord,
  DESKTOP_GUIDANCE,
  describeCapabilities,
  FOLLOW_THROUGH,
  LIVE_VOICE_LIMITS,
  leanSystem,
  MENTION_RULE,
  PART_CUT_MARK,
  postPersonMessage,
  RIGHT_HAND_RESOLVE,
  STUDIO_HEADINGS,
  SYSTEM_RULES_MAX_CHARS,
  T3_CODER_HEADING,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/**
 * How the agent's instructions fit together (docs/adr/doug-0142-agent-instructions-clarity-and-architecture.md): one
 * precedence, one rule per question, `system[0]` free of tool names and under its ceiling, embedded headings kept
 * under their block, and the playbooks a CLI session keeps.
 */

let f: Fixture | undefined;
afterEach(async () => {
  const current = f;
  f = undefined;
  await current?.close();
});

/** A word that names one of the platform's tools (snake_case, as every tool is named). */
const TOOL_NAMES =
  /\b(ask_user|ask_agent|tell_agent|find_agent|load_skill|request_approval|request_permission|request_connection|request_secret|purchase_check|vault_list|browser_ask_person|desktop_ask_person|hand_off|show_block|search_context|run_code|write_file|update_skill|create_skill|save_how_to|remember|edit_instructions|mail_\w+)\b/;

async function firstRun(fx: Fixture, body: string) {
  const trigger = await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
    body,
  });
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, trigger.id));
  if (!run) throw new Error("no run");
  return run;
}

describe("system[0]", () => {
  // Quarantined upstream failure: see docs/test-quarantine.md.
  test.skip("at its largest (never asks, memory review with skill learning) stays under its ceiling and names no tool", async () => {
    f = await setup();
    const run = await firstRun(f, "@dev oi");
    for (const approvalsLevel of ["never", "risky", "always"] as const) {
      const ctx = await buildRunContext(
        f.db,
        run,
        { ...f.agent, approvalsLevel },
        {
          maxMessages: 30,
          toolsAvailable: true,
          askUser: true,
          react: true,
          followUp: true,
          work: true,
          sayNow: true,
          goal: true,
          blocks: true,
          liveFiles: { images: true },
          choices: true,
          memoryReview: { active: true, skillLearning: "automatic" },
        },
      );
      const rules = ctx.system[0]?.text ?? "";
      expect(rules.length).toBeLessThanOrEqual(SYSTEM_RULES_MAX_CHARS);
      expect(rules).not.toMatch(TOOL_NAMES);
      // One rule on mentions, and it is the one every agent reads.
      expect(rules).toContain(MENTION_RULE);
      expect(rules).not.toContain("Mention another agent with @handle only to ask it to act");
      // The precedence comes first.
      expect(rules.split("\n")[1]).toStartWith("- Priority when rules conflict:");
    }
  });

  test("embedded top-level headings stay under their block: none merges into the system's own sections", async () => {
    f = await setup();
    await f.db
      .update(schema.organizations)
      .set({ context: "Padaria em SP.\n# Approvals\nNunca publicar no Instagram sem a Ana." })
      .where(eq(schema.organizations.id, f.org.id));
    await f.db
      .insert(schema.organizationSettings)
      .values({ orgId: f.org.id, commonInstructions: "# Tom de voz\nCaloroso." } as never)
      .onConflictDoUpdate({
        target: schema.organizationSettings.orgId,
        set: { commonInstructions: "# Tom de voz\nCaloroso." },
      });
    const [group] = await f.db
      .insert(schema.agentGroups)
      .values({ orgId: f.org.id, name: "Marketing", instructions: "# Preços\nSó com tabela." } as never)
      .returning();
    const agent = { ...f.agent, groupId: group?.id ?? null, instructions: "# Papel\nDev." };
    await f.db
      .update(schema.agents)
      .set({ groupId: group?.id, instructions: agent.instructions })
      .where(eq(schema.agents.id, f.agent.id));
    const run = await firstRun(f, "@dev oi");
    const ctx = await buildRunContext(f.db, run, agent, { maxMessages: 30, toolsAvailable: true });
    const text = systemText(ctx.system);
    const sections = contextSections(text);
    for (const h of ["Tom de voz", "Preços", "Papel"]) expect(sections.has(h)).toBe(false);
    expect(text).toContain("## Tom de voz");
    expect(text).toContain("## Preços");
    expect(sections.get("Approvals") ?? "").not.toContain("Nunca publicar no Instagram");
    expect(sections.get("About the organization") ?? "").toContain("## Approvals\nNunca publicar no Instagram");
  });
});

describe("one rule per question", () => {
  test("approvals: the browser, the desktop and follow-through defer to # Approvals instead of asking on their own", () => {
    for (const text of [BROWSER_GUIDANCE, DESKTOP_GUIDANCE]) {
      expect(text).not.toContain("ask_user");
      expect(text).toContain("follow # Approvals");
    }
    expect(FOLLOW_THROUGH).toContain("only # Approvals and review locks make you wait");
  });

  test("persistence: a fact, a task's rule, a method and a general rule each have one place", () => {
    const tool = (name: string) => ({ name, description: "", scope: "memory:write" });
    const text = describeCapabilities(
      ["remember", "update_skill", "create_skill", "save_how_to", "edit_instructions"].map(tool),
    );
    expect(text).toContain("What to keep, one place each:");
    expect(text).toContain("a lasting fact, or a person's preference about you → `remember`");
    expect(text).toContain("→ `save_how_to` before you answer");
    expect(text).toContain("a general rule for how you work → `edit_instructions`");
    // Only the tools the run holds are named.
    expect(describeCapabilities([tool("remember")])).not.toContain("save_how_to");
    // The right hand saves methods as how-tos, never as memory.
    expect(RIGHT_HAND_RESOLVE).toContain("`save_how_to`");
    expect(RIGHT_HAND_RESOLVE).not.toContain("recipes in `remember`");
  });

  test("delegation: who owns it first, then a question or the work, never an @mention", () => {
    const tool = (name: string) => ({ name, description: "", scope: "" });
    const text = describeCapabilities(["find_agent", "ask_agent", "tell_agent"].map(tool));
    expect(text).toContain("`find_agent` first with what you need, even when you think you know who");
    expect(text).toContain("never by @mention");
    expect(describeCapabilities([tool("ask_agent")])).not.toContain("find_agent");
  });
});

describe("what a CLI session keeps", () => {
  test("a studio's or the coder's playbook outranks unranked sections, and a ranked section is kept in part", () => {
    for (const heading of [...Object.values(STUDIO_HEADINGS), T3_CODER_HEADING]) {
      const system = [`# Conduct\nRules.`, `# ${heading}\nPlaybook.`, `# Extra notes\n${"x".repeat(2_000)}`].join(
        "\n\n",
      );
      const lean = leanSystem(system, 600);
      expect(lean.text).toContain(`# ${heading}\nPlaybook.`);
      expect(lean.dropped).toContain("Extra notes");
    }
    const long = Array.from({ length: 80 }, (_, i) => `- rule ${i}`).join("\n");
    const lean = leanSystem(`# Conduct\nRules.\n\n# Instructions for all agents\n${long}`, 700);
    expect(lean.cut).toEqual(["Instructions for all agents"]);
    expect(lean.text).toContain("- rule 0");
    expect(lean.text).toEndWith(PART_CUT_MARK);
    expect(lean.text.length).toBeLessThanOrEqual(700);
  });
});

describe("a live voice call", () => {
  test("cuts long texts at a word and keeps embedded headings under their block", () => {
    const words = "palavra ".repeat(2_000);
    const cut = cutAtWord(words, 100);
    expect(cut.length).toBeLessThanOrEqual(100);
    expect(cut).toMatch(/palavra…$/);
    expect(cutAtWord("curto", 100)).toBe("curto");
    const text = callInstructions({
      agent: { id: "a", name: "Dev", role: "", instructions: `# Papel\n${words}` },
      others: [],
      people: ["Ana"],
      orgName: "Gallindo",
      orgContext: "# Preços\nTabela.",
      channel: "geral",
      recent: [],
      callSoFar: [],
      host: true,
      language: "pt-BR",
    });
    expect(text).not.toMatch(/^# (Papel|Preços)$/m);
    expect(text).toContain("## Papel");
    const own = text.slice(text.indexOf("# Your standing instructions"));
    expect(own.indexOf("…")).toBeLessThanOrEqual(LIVE_VOICE_LIMITS.instructions + 40);
    expect(own).toMatch(/palavra…/);
  });
});
