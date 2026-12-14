import { afterEach, describe, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  actionsFor,
  aiInspection,
  createSetupToolSource,
  createToolGateway,
  getAgent,
  INSPECT_AI_TOOL,
  listProposals,
  matchAiAccount,
  openPersonAgentDm,
  PROPOSE_SETTINGS_TOOL,
  postPersonMessage,
  RIGHT_HAND,
  settingsRows,
  type ToolContext,
  thinksWith,
  undoAgentAction,
  untilText,
  withModelInAccount,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/**
 * Changing agents' AI through the right hand (ADR 0137): an AI and its model are one row, checked against the brain
 * the agent moves to; any plan connected here is found by its name or its plan's; `inspect_ai` shows each account's
 * own reset; and only the agents named are on the card.
 */

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const CODEX = "0193aaaa-0000-4000-8000-0000000000c1";
const GEMINI = "0193aaaa-0000-4000-8000-0000000000a1";
const GO = "0193aaaa-0000-4000-8000-0000000000d1";

async function world() {
  f = await setup({ rightHand: true });
  const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
    name: "MacBook",
    exec: true,
  });
  await f.db
    .update(schema.machines)
    .set({
      protocol: MACHINE_PROTOCOL_VERSION,
      executors: {
        claude: { version: "2.1.304", loggedIn: true },
        codex: { version: "0.170.0" },
        detectedAt: new Date().toISOString(),
      },
    })
    .where(eq(schema.machines.id, machineId));
  await f.db.update(schema.agents).set({ ownerUserId: f.owner.id }).where(eq(schema.agents.id, f.agent.id));
  await f.db.insert(schema.machineAccounts).values({
    id: CODEX,
    orgId: f.org.id,
    machineId,
    kind: "codex",
    label: "ChatGPT do Walter",
    status: "active",
    createdBy: f.owner.id,
  });
  return { machineId };
}

async function lodiRun(fx: Fixture, userId: string, body: string): Promise<ToolContext> {
  const [lodi] = await fx.db
    .select()
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
  if (!lodi) throw new Error("no right hand");
  const dm = await openPersonAgentDm(fx.db, fx.org.id, userId, lodi.id);
  const trigger = await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, userId, fx.org.id, dm.id, { body });
  const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, trigger.id));
  if (!run) throw new Error("no run");
  return {
    db: fx.db,
    orgId: fx.org.id,
    agentId: lodi.id,
    runId: run.id,
    channelId: dm.id,
    threadRootId: run.threadRootId,
    triggerMessageId: trigger.id,
  };
}

const gatewayOf = (fx: Fixture) => createToolGateway({ sources: [createSetupToolSource({ pubsub: fx.pubsub })] });
async function call(fx: Fixture, ctx: ToolContext, name: string, input: Record<string, unknown>) {
  const res = await gatewayOf(fx).invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name, input });
  if (res.type !== "result") throw new Error(`not a result: ${res.type}`);
  return res.output;
}

async function newestCard(fx: Fixture) {
  const card = (
    await fx.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.orgId, fx.org.id))
      .orderBy(schema.messages.createdAt)
  )
    .filter((m) => (m.meta.actionCard as { kind?: string } | undefined)?.kind === "settings_proposal")
    .at(-1);
  if (!card) throw new Error("no card");
  const ids = (card.meta.actionCard as { proposalIds: string[] }).proposalIds;
  return { card, rows: await listProposals(fx.db, fx.owner.id, fx.org.id, { ids }) };
}

describe("an AI and its model for one agent are one change", () => {
  test("one row, the model checked against the plan it moves to, applied at once; Undo puts both back", async () => {
    await world();
    const ctx = await lodiRun(f, f.owner.id, "coloca o dev no meu ChatGPT, no gpt-6-astra");
    const out = await call(f, ctx, PROPOSE_SETTINGS_TOOL, {
      changes: [{ agent: "@dev", ai_account: "ChatGPT", model: "gpt-6-astra" }],
      reason: "pediu",
    });
    // Before, the model was checked against the API it leaves ("unknown model") and made a second row.
    expect(out.isError).toBeFalsy();
    expect(out.content).toContain("applied at once");
    const { card, rows } = await newestCard(f);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.settings?.map((l) => l.field)).toEqual(["ai_account"]);
    expect(rows[0]?.settings?.[0]?.label).toEqual({
      from: "API · claude-sonnet-5-5",
      to: "ChatGPT do Walter · gpt-6-astra",
    });
    expect(await getAgent(f.db, f.org.id, f.agent.id)).toMatchObject({
      brain: "codex",
      brainAccountId: CODEX,
      brainModel: "gpt-6-astra",
    });
    const [receipt] = (await actionsFor(f.db, f.org.id, [card.id])).get(card.id) ?? [];
    await undoAgentAction({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, receipt?.id ?? "");
    expect(await getAgent(f.db, f.org.id, f.agent.id)).toMatchObject({ brain: "model", model: "claude-sonnet-5-5" });
  });

  test("a model the new plan can't take is refused with its reason, nothing posted", async () => {
    await world();
    const ctx = await lodiRun(f, f.owner.id, "dev no chatgpt");
    const out = await call(f, ctx, PROPOSE_SETTINGS_TOOL, {
      changes: [{ agent: "@dev", ai_account: "ChatGPT do Walter", model: "GPT 6 Astra" }],
      reason: "pediu",
    });
    expect(out.isError).toBe(true);
    expect(out.content).toContain("That isn't a model name");
  });

  test('"model" puts it back on the API with its model, decided by who manages it', async () => {
    await world();
    await f.db
      .update(schema.agents)
      .set({ brain: "codex", brainAccountId: CODEX, brainModel: "gpt-6-astra" })
      .where(eq(schema.agents.id, f.agent.id));
    const ctx = await lodiRun(f, f.owner.id, "volta o dev pra API no opus");
    const out = await call(f, ctx, PROPOSE_SETTINGS_TOOL, {
      changes: [{ agent: "@dev", ai_account: "model", model: "claude-opus-5-5" }],
      reason: "pediu",
    });
    expect(out.content).toContain("applied at once");
    expect(await getAgent(f.db, f.org.id, f.agent.id)).toMatchObject({ brain: "model", model: "claude-opus-5-5" });
  });

  test("an account named that isn't there lists the ones that are", async () => {
    await world();
    const ctx = await lodiRun(f, f.owner.id, "dev no gemini");
    const out = await call(f, ctx, PROPOSE_SETTINGS_TOOL, {
      changes: [{ agent: "@dev", ai_account: "Gemini" }],
      reason: "pediu",
    });
    expect(out.isError).toBe(true);
    expect(out.content).toContain('No AI account "Gemini" is connected');
    expect(out.content).toContain('"ChatGPT do Walter" (ChatGPT)');
  });

  test("the lines fold into one, and one row is left per agent", () => {
    const folded = withModelInAccount([
      { field: "ai_account", to: { brain: "antigravity", accountId: GEMINI }, label: { to: "Gemini" } },
      { field: "model", to: "gemini-3-pro" },
      { field: "budget", to: 5 },
    ]);
    expect(folded).toEqual([
      {
        field: "ai_account",
        to: { brain: "antigravity", accountId: GEMINI, model: "gemini-3-pro" },
        label: { to: "Gemini · gemini-3-pro" },
      },
      { field: "budget", to: 5 },
    ]);
    // An AI and a model alone: one row (it was two, one per decider).
    const rows = settingsRows([
      { field: "ai_account", from: { brain: "model", accountId: null, model: "x" }, to: folded[0]?.to },
    ]);
    expect(rows).toHaveLength(1);
  });
});

describe("finding the AI a person names", () => {
  const owner = "u-owner";
  const accounts = [
    { id: CODEX, kind: "codex", label: "Trabalho", provider: null, createdBy: owner },
    { id: GEMINI, kind: "antigravity", label: "Pessoal", provider: null, createdBy: owner },
    { id: "g-2", kind: "antigravity", label: "Gemini da Bia", provider: null, createdBy: "u-bia" },
    { id: GO, kind: "opencode", label: "OpenCode Go", provider: "opencode", createdBy: owner },
    { id: "z-1", kind: "claude_code", label: "GLM Coding", provider: "zai", createdBy: owner },
  ];

  const picked = (wanted: string) => {
    const m = matchAiAccount(wanted, accounts, owner);
    return "account" in m ? m.account.id : m;
  };

  test("by its name, its plan's or its maker's, the agent owner's first; the API by 'model'", () => {
    expect(picked("Trabalho")).toBe(CODEX);
    expect(picked("chatgpt")).toBe(CODEX);
    // Two Gemini plans: the one the agent's owner may give.
    expect(picked("Gemini")).toBe(GEMINI);
    expect(picked("opencode go")).toBe(GO);
    expect(picked("Z.ai")).toBe("z-1");
    expect(matchAiAccount("API", accounts, owner)).toEqual({ api: true });
    expect(matchAiAccount("model", accounts, owner)).toEqual({ api: true });
  });

  test("several that answer are listed, never one picked; none lists what is there", () => {
    const both = matchAiAccount("Gemini", accounts, "u-someone-else");
    expect("error" in both && both.error).toContain("Several AI accounts match");
    expect("error" in both && both.error).toContain('"Gemini da Bia" (Gemini)');
    const none = matchAiAccount("Grok", accounts, owner);
    expect("error" in none && none.error).toContain('No AI account "Grok" is connected');
    expect("error" in none && none.error).toContain('"OpenCode Go" (OpenCode Go)');
  });
});

describe("inspect_ai", () => {
  test("each account with its owner's slot, its usage and its own reset; each agent's AI; nothing secret", async () => {
    const { machineId } = await world();
    const bia = await addMember(f.db, f.org.id, "member", "Bia");
    const now = Date.parse("2026-12-11T00:00:00Z");
    await f.db
      .update(schema.machineAccounts)
      .set({
        useOrder: 1,
        email: "walter@example.com",
        usage: {
          windows: [{ kind: "five_hour", usedPercent: 100, resetsAt: "2026-12-11T00:20:00Z" }],
          limited: true,
          source: "turn",
          at: "2026-12-10T23:50:00Z",
        },
      })
      .where(eq(schema.machineAccounts.id, CODEX));
    await f.db.insert(schema.machineAccounts).values({
      id: GO,
      orgId: f.org.id,
      machineId,
      kind: "opencode",
      label: "OpenCode Go",
      provider: "opencode",
      status: "active",
      createdBy: f.owner.id,
      useOrder: 2,
      usage: {
        windows: [{ kind: "five_hour", usedPercent: 100, resetsAt: "2026-12-11T03:10:00Z" }],
        source: "turn",
        at: "2026-12-10T23:55:00Z",
      },
    });
    await f.db
      .update(schema.agents)
      .set({ brain: "codex", brainAccountId: CODEX, brainModel: "gpt-6-astra" })
      .where(eq(schema.agents.id, f.agent.id));
    const text = await aiInspection(f.db, f.org.id, f.owner.id, now);
    const codex = text.split("\n").find((l) => l.startsWith('- "ChatGPT do Walter"')) ?? "";
    const go = text.split("\n").find((l) => l.startsWith('- "OpenCode Go"')) ?? "";
    expect(codex).toContain("Conta #1 (titular)");
    expect(codex).toContain("AT ITS LIMIT until 2026-12-11T00:20:00Z (in 20m)");
    expect(codex).toContain("agents on it: @dev");
    expect(go).toContain("Reserva #1");
    expect(go).toContain("2026-12-11T03:10:00Z (in 3h 10m)");
    // Each account's reset stays on its own line: the Go's 03:10 is never the ChatGPT's.
    expect(codex).not.toContain("03:10");
    expect(text).toContain(
      '- @dev (Dev): Codex on "ChatGPT do Walter" (ChatGPT, this person\'s Conta #1 (titular)), model gpt-6-astra',
    );
    expect(text).not.toContain("walter@example.com");
    // A member sees the accounts by name, never whose email.
    expect(await aiInspection(f.db, f.org.id, bia.id, now)).not.toContain("walter@example.com");
  });

  test("the right hand has it with its setup tools; no other agent does", async () => {
    await world();
    const ctx = await lodiRun(f, f.owner.id, "quais IAs temos?");
    const out = await call(f, ctx, INSPECT_AI_TOOL, {});
    expect(out.isError).toBeFalsy();
    expect(out.content).toContain("# AI accounts connected");
    const others = await createSetupToolSource({}).tools({ ...ctx, agentId: f.agent.id });
    expect(others.some((t) => t.name === INSPECT_AI_TOOL)).toBe(false);
  });
});

describe("the right hand's snapshot of the team", () => {
  test("says what each agent thinks with, not only a model", () => {
    const accounts = [{ id: CODEX, label: "Trabalho", kind: "codex", provider: null }];
    expect(
      thinksWith({ brain: "model", model: "claude-sonnet-5-5", brainModel: null, brainAccountId: null }, accounts),
    ).toBe("API, model claude-sonnet-5-5");
    expect(
      thinksWith({ brain: "codex", model: "claude-sonnet-5-5", brainModel: "gpt-6", brainAccountId: CODEX }, accounts),
    ).toBe('Codex on account "Trabalho" (ChatGPT), model gpt-6');
    expect(untilText("2026-12-11T03:10:00Z", Date.parse("2026-12-11T00:00:00Z"))).toBe("in 3h 10m");
  });
});
