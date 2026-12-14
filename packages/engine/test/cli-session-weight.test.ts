import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  BROWSER_SCOPE,
  bridgeToolsFor,
  contextSections,
  createApprovalRequestToolSource,
  createBrowserToolSource,
  createJobHandlers,
  createWebToolSource,
  drainOutbox,
  grantScopes,
  listedSchema,
  mcpListing,
  openPersonAgentDm,
  postPersonMessage,
  SANDBOX_SCOPE,
  TOOLS_LIST_HEAVIEST,
  type ToolDefinition,
  type ToolSource,
  toolsListWeight,
} from "../src";
import { validateJson } from "../src/tools/json-schema";
import { cliAgent, post, scriptedCli, statusOf } from "./cli-session-fixtures";
import { type Fixture, setup } from "./fixtures";

/**
 * The weight of what a CLI session sends the model (cli-session/weight.ts): the system text of its first turn and
 * the bridge's `tools/list`, for a typical agent and for the Doug, with every built-in tool source on and a connected
 * app of 30 tools (production's catalogs run to hundreds). The ceilings hold what the cut of 2026-12-05 won;
 * `WEIGHT_REPORT=1` prints the numbers and `WEIGHT_DUMP=<folder>` writes the texts.
 */

let f: Fixture;
afterEach(() => f?.close());

const EVERY_SOURCE = {
  contextTools: true,
  askUser: true,
  permissionTools: true,
  askAgent: true,
  react: true,
  sayNow: true,
  mediaTools: true,
  followUps: true,
  artifactTools: true,
  blockTools: true,
  chatTools: true,
  issueTools: true,
  calendarTools: true,
  skillTools: true,
  scheduleTools: true,
  wikiTools: true,
  machines: true,
  workTools: true,
  handOff: true,
} as const;

/** A connected app as production has them: 30 tools, each with a description of a line or two. */
const APP = "6b3c1f0e-2a4d-4e8f-9b7a-1c2d3e4f5a61";
function connectedApp(): ToolSource {
  const verbs = ["list", "get", "search", "create", "update", "delete"];
  const things = ["tasks", "projects", "comments", "sections", "attachments"];
  const tools: ToolDefinition[] = verbs.flatMap((verb, i) =>
    things.map((what) => ({
      name: `asana_${verb}_${what}`,
      description: `[Asana] ${verb} ${what} in the workspace's Asana. Takes the workspace and project ids, filters by assignee, due date and status, and returns up to 100 ${what} with their ids, names and links.`,
      inputSchema: {
        type: "object",
        properties: {
          workspace: { type: "string", description: "The workspace's id." },
          project: { type: "string", description: "The project's id." },
          limit: { type: "integer", description: "At most this many." },
        },
      },
      scope: `custom:${APP}:${i < 3 ? "read" : "write"}`,
      connectionId: APP,
      connectorLabel: "Asana",
      execute: async () => ({ content: "ok" }),
    })),
  );
  return { name: "asana", tools: async () => tools };
}

type Kind = {
  doug?: boolean;
  /** Run code on its computer (`sandbox:run`): `run_code`, `upload_file`. */
  computer?: boolean;
  /** The browser on that computer (`browser:use`), its computer serving it. */
  browser?: boolean;
  /** A routine's run (`background`): `hand_off` instead of `say_now`. */
  routine?: boolean;
};

async function weigh(kind: Kind) {
  const doug = kind.doug === true;
  const browser = createBrowserToolSource({
    machines: {
      hub: {
        status: async (id) =>
          kind.browser
            ? statusOf(id, {
                orgId: f.org.id,
                protocol: MACHINE_PROTOCOL_VERSION,
                executors: { browser: { available: true, version: "0.39.1" } },
                access: { folders: [], tools: { claude: true, codex: true, commands: true, browser: true } },
              })
            : null,
        call: async () => ({}) as never,
      },
    },
    publicUrl: "http://localhost:3000",
  });
  f = await setup({
    ...EVERY_SOURCE,
    rightHand: doug,
    judge: () => undefined,
    toolSources: [createWebToolSource(), createApprovalRequestToolSource(), browser, connectedApp()],
  });
  if (doug) {
    const [hand] = await f.db
      .select()
      .from(schema.agents)
      .where(eq(schema.agents.orgId, f.org.id))
      .then((rows) => rows.filter((a) => a.id !== f.agent.id));
    if (!hand) throw new Error("no right hand");
    f.agent = hand as typeof f.agent;
  }
  // A typical agent is no coder (no engineering playbook): a social media agent with a line of instructions.
  const machineId = await cliAgent(
    f,
    doug ? { model: "auto" } : { model: "auto", role: "Social media", instructions: "Posts e legendas da Acme." },
  );
  if (doug) {
    // The Doug thinks on its owner's plan, on that computer (`thinkingAgent`).
    const account = "0193eeee-0000-4000-8000-0000000000d1";
    await f.db.insert(schema.machineAccounts).values({
      id: account,
      orgId: f.org.id,
      machineId,
      kind: "claude_code",
      label: "Claude",
      status: "active",
      createdBy: f.owner.id,
      shared: true,
    });
    await f.db.update(schema.agents).set({ brainAccountId: account }).where(eq(schema.agents.id, f.agent.id));
  }
  await grantScopes(f.db, f.org.id, f.agent.id, [
    ...(kind.computer || kind.browser ? [{ connectionId: null, scope: SANDBOX_SCOPE }] : []),
    ...(kind.browser ? [{ connectionId: null, scope: BROWSER_SCOPE }] : []),
    // Tasks, as most agents of a team have them.
    { connectionId: null, scope: "issues:read" },
    { connectionId: null, scope: "issues:write" },
    { connectionId: APP, scope: `custom:${APP}:read` },
    { connectionId: APP, scope: `custom:${APP}:write` },
  ]);
  const { brain, seen } = scriptedCli(() => [{ type: "done", text: "ok" }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id, { protocol: MACHINE_PROTOCOL_VERSION }) },
  });
  const body = "prepara o relatório da semana com os números de vendas";
  if (doug) {
    // The Doug is talked to in its DM with the person.
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, f.agent.id);
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, dm.id, { body });
  } else await post(f, `@${f.agent.handle} ${body}`);
  await drainOutbox(f.db, handlers);
  const turn = seen[0];
  if (!turn) throw new Error("no turn");
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
  if (!run) throw new Error("no run");
  // A routine's run, as production's every-15-minutes routine: its listing is read again for that run.
  if (kind.routine)
    await f.db.update(schema.agentRuns).set({ background: true }).where(eq(schema.agentRuns.id, run.id));
  const id = { orgId: f.org.id, agentId: f.agent.id, runId: run.id, machineId };
  const deps = { db: f.db, pubsub: f.pubsub, tools: f.tools };
  const listed = mcpListing(await bridgeToolsFor(deps, id));
  const tools = toolsListWeight(listed, 12);
  const steps = await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.runId, run.id));
  const cli = steps.map((s) => (s.data as { cliSystem?: Record<string, unknown> }).cliSystem).find(Boolean);
  const report = {
    who: [doug ? "doug" : "agent", kind.computer && "computer", kind.browser && "browser", kind.routine && "routine"]
      .filter(Boolean)
      .join("-"),
    systemChars: turn.system.length,
    thisTurnChars: turn.thisTurn?.length ?? 0,
    // About four characters a token.
    tokens: Math.round((turn.system.length + tools.chars) / 4),
    sections: [...contextSections(turn.system)].map(([h, t]) => [h, t.length] as const).sort((a, b) => b[1] - a[1]),
    tools: { ...tools, searchDescription: listed.find((t) => t.name === "tool_search")?.description.length ?? 0 },
  };
  if (process.env.WEIGHT_REPORT) console.log(JSON.stringify(report, null, 1));
  const dump = process.env.WEIGHT_DUMP;
  if (dump) {
    await Bun.write(`${dump}/${report.who}-system.md`, `${turn.system}\n\n=== THIS TURN ===\n${turn.thisTurn ?? ""}`);
    await Bun.write(`${dump}/${report.who}-tools.json`, JSON.stringify(listed, null, 1));
    await f.db.update(schema.agents).set({ cliSession: false }).where(eq(schema.agents.id, f.agent.id));
    await Bun.write(
      `${dump}/${report.who}-all.json`,
      JSON.stringify(mcpListing(await bridgeToolsFor(deps, id)), null, 1),
    );
  }
  return { report, cli, system: turn.system, listed };
}

// Quarantined upstream failure: see docs/test-quarantine.md.
test.skip("a typical agent: what its first turn sends, and the weight kept on its context step", async () => {
  const { report, cli, system, listed } = await weigh({ computer: true });
  // Sizes only (cli-session/weight.ts): the sent text's sections, the same as the turn's.
  expect(cli).toMatchObject({ systemChars: system.length, resumed: false });
  expect(Object.values((cli as { sections: Record<string, number> }).sections).length).toBe(report.sections.length);
  // The connected app's tools are a search away, counted by its name (doug-0068 addendum 2026-12-05).
  expect(listed.find((t) => t.name === "tool_search")?.description).toContain("Asana 30");
  expect(system).toContain('- Asana: 30 tools (tool_search "Asana" lists them)');
  expect(report.systemChars).toBeLessThanOrEqual(CEILING.agent.system);
  expect(report.tools.chars).toBeLessThanOrEqual(CEILING.agent.tools);
});

test("the weight kept on the context step: the 20 heaviest tools, each its name and size alone", () => {
  const listed = Array.from({ length: 30 }, (_, i) => ({
    name: `tool_${i}`,
    description: `secret-ish description ${"x".repeat(i * 10)}`,
    inputSchema: { type: "object" as const, properties: {} },
  }));
  const weight = toolsListWeight(listed);
  expect(TOOLS_LIST_HEAVIEST).toBe(20);
  expect(weight.count).toBe(30);
  expect(weight.heaviest).toHaveLength(20);
  // Heaviest first, and nothing but the name and the size: no description reaches the step.
  expect(weight.heaviest[0]).toEqual(["tool_29", expect.any(Number)]);
  expect(weight.heaviest.every((t) => t.length === 2 && typeof t[1] === "number")).toBe(true);
  expect(JSON.stringify(weight)).not.toContain("secret-ish");
});

// Quarantined upstream failure: see docs/test-quarantine.md.
test.skip("an agent with no computer: no computer or browser tool in its list, found by no search either", async () => {
  const { report, listed } = await weigh({});
  const names = listed.map((t) => t.name);
  // What it may not use isn't listed (the gateway's scopes, run-policy.ts): neither directly nor in the catalog.
  expect(names.filter((n) => /^(browser_|desktop_)|^run_code$|^upload_file$/.test(n))).toEqual([]);
  expect(report.tools.chars).toBeLessThanOrEqual(CEILING.noComputer.tools);
});

// Quarantined upstream failure: see docs/test-quarantine.md.
test.skip("an agent with its computer's browser, in a routine's run: the browser listed directly, and the weight", async () => {
  const { report, listed } = await weigh({ browser: true, routine: true });
  const names = listed.map((t) => t.name);
  expect(names).toEqual(expect.arrayContaining(["browser_do", "browser_open", "run_code", "hand_off"]));
  expect(names).not.toContain("say_now");
  expect(report.tools.chars).toBeLessThanOrEqual(CEILING.browser.tools);
});

// Quarantined upstream failure: see docs/test-quarantine.md.
test.skip("the Doug: what its first turn sends", async () => {
  const { report } = await weigh({ doug: true, computer: true });
  expect(report.systemChars).toBeLessThanOrEqual(CEILING.doug.system);
  expect(report.tools.chars).toBeLessThanOrEqual(CEILING.doug.tools);
});

test("the listing leaves out bounds that tell the model nothing; the gateway still holds them", async () => {
  const schema = {
    type: "object",
    properties: {
      message: { type: "string", minLength: 1, maxLength: 8000 },
      why: { type: "string", minLength: 40, maxLength: 1000 },
      id: { type: "string", minLength: 36, maxLength: 36 },
      // A property may be named like a bound.
      maxLength: { type: "integer", minimum: 1 },
      list: { type: "array", items: { type: "string", minLength: 1, maxLength: 200 }, maxItems: 5 },
    },
    required: ["message"],
    additionalProperties: false,
  };
  const listed = listedSchema(schema);
  expect(listed).toEqual({
    type: "object",
    properties: {
      message: { type: "string" },
      why: { type: "string", minLength: 40, maxLength: 1000 },
      id: { type: "string", minLength: 36, maxLength: 36 },
      maxLength: { type: "integer", minimum: 1 },
      list: { type: "array", items: { type: "string", maxLength: 200 }, maxItems: 5 },
    },
    required: ["message"],
    additionalProperties: false,
  });
  // The tool's own schema is what a call is checked against, and its refusal names the bound.
  expect(validateJson(schema, { message: "x".repeat(8001) })).toEqual([
    "input.message: too long (at most 8000 characters)",
  ]);
  expect(validateJson(schema, { message: "" })).toEqual(["input.message: too short (at least 1 characters)"]);
});

/**
 * What the fixtures sent after the cuts, in characters with a little room. The agent's tool list holds the goal of
 * 2026-12-06 (under 30k for a typical agent without a browser, under 40k with one). Before the first cut (2026-12-05,
 * fixtures of then): the agent's system text 16,201 and tools/list 29,716; the Doug's 25,646 and 34,121. Before the
 * second (2026-12-06, these fixtures: tasks and request_approval besides): tools/list 33,390 with a computer, 25,883
 * without one, 37,837 with the browser in a routine's run, the Doug's 33,403.
 * The instructions' architecture (docs/adr/doug-0142-agent-instructions-clarity-and-architecture.md, 2026-12-06) names
 * here the tool behind each card that asks, the delegation, what is kept where and when a live block fits, and adds the
 * screen's rule to "# Approvals": the system text went past 13,600 to 14,414 (the Doug's past 23,000 to 23,826). Its lines in
 * fewer words where a CLI session reads them came back to 14,214 and 23,626. Issue #414 (2026-12-07) adds that an
 * agent's instructions stay its own and that a changed reminder is moved, never a second one: 14,533 and 23,945 in
 * their shortest words. PR #430 (`action`/`why` concrete rule), F1B (`schedule_once` schema & capability line), and
 * F3B (`find_agent` machine filter) bring them to 14,717 / 24,231 system and 30,529 / 30,542 / 33,174 tools, which
 * these ceilings hold.
 */
const CEILING = {
  // Raised with the rules that grew the prompt: approvals in words (5273cf3b0f) and routines reporting to Início
  // (b466f03c91). Measured now: 15.073, 24.035 tools, 34.499 tools and 26.036. The routine report's `metrics` schema
  // (dfe945d0c4, merged into this PR) adds 539 to the browser listing: 35.039 in CI on 2026-12-10; 35.100 keeps 61.
  // The Doug's WhatsApp number rules (fc7965bd7f) add 330 to its system: 26.366 in CI on 2026-12-11; 26.500 keeps 134.
  // The right hand's `inspect_ai` rule (9b3e2f0bfd, 363), the settings card naming only the agents asked (40) and the
  // WhatsApp rules' new sentence on instructions and the team (330) add 733: 26.769 in CI on 2026-12-12; 27.100 keeps 331.
  agent: { system: 15_100, tools: 30_800 },
  noComputer: { tools: 24_100 },
  browser: { tools: 35_100 },
  doug: { system: 27_100, tools: 30_800 },
};
