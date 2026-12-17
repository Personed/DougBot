import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import type { ModelRequest } from "@talos/providers";
import { type BlockSpec, compileBlock, dryRunBlock, parseBlockSpec, viewBlock } from "@talos/ui/blocks/spec";
import {
  addChannelMember,
  BLOCK_MANUAL,
  buildRunContext,
  closePoll,
  createArtifact,
  createBlockToolSource,
  createConversationArtifact,
  drainOutbox,
  enqueue,
  getArtifact,
  getPoll,
  insertMessage,
  keepBlock,
  listArtifacts,
  listMessages,
  POLL_CLOSE_JOB,
  postPersonMessage,
  replyToBlock,
  type ToolContext,
  toolKind,
  updateArtifact,
  ValidationError,
  validateContent,
  votePoll,
  withPersonFacts,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const last = (req: ModelRequest) => JSON.stringify(req.messages.at(-1)?.content);
const person = (userId: string) => ({ type: "person" as const, userId });

const BLOCK = '<ac-slider name="x" label="X" min="0" max="10"></ac-slider>';
const SPEC: BlockSpec = {
  data: { custo: 40 },
  compute: { margem: "(preco - custo) / preco * 100" },
  parts: [
    { type: "slider", name: "preco", label: "Preço", min: 50, max: 200, step: 10, value: 100, format: "brl" },
    { type: "stat", label: "Margem", value: "margem", format: "pct" },
  ],
  send: { label: "Usar este preço", text: "Usar {preco:brl}." },
};

/** What the agent's last tool call answered, as the model read it. */
let toolResult = "";

function agent(req: ModelRequest) {
  const text = last(req);
  if (text.includes("tool_result")) {
    toolResult = text;
    return { chunks: ["Mexe aí."] };
  }
  if (text.includes("errado")) {
    return {
      chunks: [],
      toolUses: [
        {
          name: "show_block",
          input: { title: "Preço", spec: { parts: [{ type: "stat", label: "X", value: "lucro" }] } },
        },
      ],
    };
  }
  if (text.includes("monta")) {
    return {
      chunks: [],
      toolUses: [{ name: "show_block", input: { title: "Preço", spec: SPEC, html: BLOCK } }],
    };
  }
  if (text.includes("simula")) {
    return {
      chunks: [],
      toolUses: [{ name: "show_block", input: { title: "Simulador", subtitle: "Dados de hoje", html: BLOCK } }],
    };
  }
  if (text.includes("vota")) {
    return {
      chunks: [],
      toolUses: [{ name: "start_poll", input: { question: "Qual data?", options: ["Terça", "Sexta"] } }],
    };
  }
  return { chunks: ["ok"] };
}

const ask = async (body: string) => {
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
  await drainOutbox(f.db, f.handlers);
  const [row] = await f.db.select().from(schema.artifacts);
  if (!row) throw new Error("nothing shown");
  return row;
};

const factsOf = async (id: string) =>
  withPersonFacts(f.db, f.owner.id, f.org.id, [await getArtifact(f.artifactDeps, person(f.owner.id), f.org.id, id)]);

test("a block goes to the trash only once it is in the Drive", async () => {
  f = await setup({ blockTools: true, reply: agent });
  const row = await ask("@dev simula");
  expect((await factsOf(row.id))[0]?.canDelete).toBe(false);
  await keepBlock(f.artifactDeps, f.owner.id, f.org.id, row.id);
  expect((await factsOf(row.id))[0]?.canDelete).toBe(true);
});

describe("the prompt", () => {
  test("the manual describes blocks as parts and formulas the app draws, and a page only as the way out", () => {
    for (const part of [
      '"type":"slider"',
      '"type":"card"',
      '"type":"result"',
      '"type":"actions"',
      '"type":"ideas"',
      '"type":"hooks"',
      '"type":"slides"',
      '"type":"schedule_grid"',
      '"type":"art_review"',
      '"type":"ad_preview"',
      '"type":"channel_draft"',
      '"type":"meeting_actions"',
      '"type":"scope_builder"',
      '"type":"compare"',
      '"type":"checklist"',
      '"type":"references"',
      '"say"',
      "draw",
      "send",
    ])
      expect(BLOCK_MANUAL).toContain(part);
    expect(BLOCK_MANUAL).toContain("you write no HTML, CSS or colors");
    expect(BLOCK_MANUAL).toContain("runs only when a person presses it");
    expect(BLOCK_MANUAL).toContain("“what is the total?” in text");
    expect(BLOCK_MANUAL).toContain("show_sector_card for a sector summary when available");
    expect(BLOCK_MANUAL).toContain("its block_id for “change it to 8%”");
    expect(BLOCK_MANUAL).toContain("Declare each name once across data, state, compute and inputs.");
    expect(BLOCK_MANUAL).toContain("offer an alternative using permitted data");
    expect(BLOCK_MANUAL).toContain("Correct a validation error once, then use text.");
    expect(BLOCK_MANUAL.length).toBeLessThan(9500);
  });

  test("the manual's BRL centavos formula follows the reader's decimal separator", () => {
    const formula = BLOCK_MANUAL.match(/Display [^:\n]+: (fmt[^\n]+?)\. Guard hidden inputs\./)?.[1];
    if (!formula) throw new Error("No BRL display formula in the block manual");
    const compiled = compileBlock(
      parseBlockSpec({
        data: { total: 120050 },
        compute: { money: formula },
        parts: [{ type: "stat", label: "Total", value: "money" }],
        send: { label: "Confirm", text: "{money}" },
      }),
    );
    for (const [locale, money] of [
      ["en", "R$ 1,200.50"],
      ["pt-BR", "R$ 1.200,50"],
    ] as const) {
      const view = viewBlock(compiled, {}, { locale, thousand: "k" });
      expect(view.errors).toEqual([]);
      expect(view.parts[0]).toMatchObject({ items: [{ text: money }] });
      expect(view.send?.text).toBe(money);
    }
  });

  test("the manual's examples are accepted by the parser and evaluator", () => {
    const examples = BLOCK_MANUAL.split("\n").filter(
      (line) => line.startsWith('{"data":') || line.startsWith('{"parts":'),
    );
    expect(examples).toHaveLength(2);
    for (const example of examples) expect(dryRunBlock(parseBlockSpec(JSON.parse(example)))).toEqual([]);
  });

  test("show_block is short and says to show one unprompted; the manual comes with a call without html", async () => {
    f = await setup();
    const tools = await createBlockToolSource(f.artifactDeps).tools({} as ToolContext);
    const show = tools.find((t) => t.name === "show_block");
    if (!show) throw new Error("no show_block");
    expect(show.description.length).toBeLessThan(800);
    expect(show.description).toContain("Use it on your own whenever using something beats reading about it");
    expect(show.description).toContain("Showing a block does not authorize an external action.");
    expect(show.description).toContain("explain the limit and provide a safe text alternative");
    expect(show.description).not.toContain("<ac-slider");
    const manual = await show.execute({ title: "Planos" }, {} as ToolContext);
    expect(manual.content).toBe(BLOCK_MANUAL);
    expect(manual.isError).toBeUndefined();
  });

  test("pilots science writes independently, preserving history through rollback and reactivation", async () => {
    f = await setup();
    const actor = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id };
    const content = {
      kind: "block" as const,
      spec: {
        parts: [
          {
            type: "note" as const,
            text: "",
            science: {
              summary: "Reta",
              steps: ["Leia os pontos."],
              formula: "2*x+1",
              domain: { label: "x", unit: "1" as const, min: -1, max: 1, step: 1 },
              output: { label: "y", unit: "1" as const, precision: 0 },
              parameters: [],
            },
          },
        ],
      },
    };
    const pilot = { ...f.artifactDeps, blockPilot: { science: new Set([f.org.id]), solid: new Set<string>() } };
    const blocked = { ...pilot, blockPilot: { ...pilot.blockPilot, science: new Set<string>([crypto.randomUUID()]) } };
    const show = (await createBlockToolSource(pilot).tools({ orgId: f.org.id } as ToolContext)).find(
      (tool) => tool.name === "show_block",
    );
    if (!show) throw new Error("no show_block");
    expect((await show.execute({ title: "Reta" }, { orgId: f.org.id } as ToolContext)).content).toContain(
      "Science: use",
    );
    expect((await show.execute({ title: "Reta" }, { orgId: crypto.randomUUID() } as ToolContext)).content).toBe(
      BLOCK_MANUAL,
    );
    await expect(createConversationArtifact(blocked, actor, f.org.id, { title: "Reta", content })).rejects.toThrow(
      "not enabled",
    );
    const artifact = await createConversationArtifact(pilot, actor, f.org.id, { title: "Reta", content });
    await expect(updateArtifact(blocked, actor, f.org.id, artifact.id, { content })).rejects.toThrow("not enabled");
    const read = await getArtifact(blocked, person(f.owner.id), f.org.id, artifact.id);
    expect(read.version).toBe(1);
    expect(read.content.kind === "block" && read.content.spec?.parts[0]).toMatchObject({
      text: expect.stringContaining("(1; 3)"),
    });
    const next = await updateArtifact(pilot, actor, f.org.id, artifact.id, { content, baseVersion: 1 });
    expect(next.version).toBe(2);
  });

  test("reverses solid writes independently without changing saved notes or ordinary blocks", async () => {
    f = await setup();
    const orgId = f.org.id;
    const actor = { type: "agent" as const, agentId: f.agent.id, channelId: f.general.id };
    const deps = (science: boolean, solid: boolean) => ({
      ...f.artifactDeps,
      blockPilot: { science: new Set(science ? [orgId] : []), solid: new Set(solid ? [orgId] : []) },
    });
    const dimension = (name: string, value: number) => ({
      name,
      label: name,
      unit: "cm" as const,
      min: 1,
      max: 12,
      step: 1,
      value,
    });
    const input = {
      title: "Volume",
      content: {
        kind: "block" as const,
        spec: {
          parts: [
            {
              type: "note" as const,
              text: "",
              solid: {
                shape: "cuboid" as const,
                description: "Bloco de exemplo",
                dimensions: [dimension("width", 1), dimension("height", 2), dimension("depth", 3)],
                camera: { yaw: 30, pitch: 20 },
                points: [],
              },
            },
          ],
        },
      },
    } satisfies Parameters<typeof createConversationArtifact>[3];

    const solidOnly = deps(false, true);
    const scienceOnly = deps(true, false);
    const saved = await createConversationArtifact(solidOnly, actor, orgId, input);
    // The same editor can still read the saved version, but the disabled capability cannot replace it.
    await expect(createConversationArtifact(scienceOnly, actor, orgId, input)).rejects.toThrow("not enabled");
    await expect(
      updateArtifact(scienceOnly, actor, orgId, saved.id, { content: input.content, baseVersion: 1 }),
    ).rejects.toThrow("not enabled");
    const rolledBack = await getArtifact(scienceOnly, person(f.owner.id), orgId, saved.id);
    expect(rolledBack.version).toBe(1);
    expect(rolledBack.content.kind === "block" && rolledBack.content.spec?.parts[0]).toMatchObject({
      text: expect.stringContaining("1 × 2 × 3 cm → 6 cm³"),
    });
    const ordinary = await createConversationArtifact(deps(false, false), actor, orgId, {
      title: "Total",
      content: { kind: "block", spec: { parts: [{ type: "stat", label: "Total", value: "1" }] } },
    });
    expect(ordinary.version).toBe(1);

    const fresh = await updateArtifact(solidOnly, actor, orgId, saved.id, { content: input.content, baseVersion: 1 });
    expect(fresh.version).toBe(2);
    const old = await getArtifact(deps(false, false), person(f.owner.id), orgId, saved.id, 1);
    expect(old.content).toEqual(rolledBack.content);
  });

  test("says when to show a block on the tool itself, only where the tools are and never in a routine's run", async () => {
    f = await setup({ blockTools: true, reply: () => ({ chunks: ["ok"] }) });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, f.handlers);
    const personReq = f.provider.calls[0]?.request;
    const showDef = personReq?.tools?.find((t) => t.name === "show_block");
    expect(showDef?.description).toContain(
      "Plain numbers stay a table or a chart, reports and documents stay files, and a question with plain choices is ask_choices.",
    );

    // A routine's background run never lists show_block or start_poll, and system[0] stays static across flags (ADR doug-0098).
    const trigger = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "confere os números",
    });
    const [bgRun] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: trigger.id,
        triggerMessageId: trigger.id,
        trigger: "router",
        hop: 1,
        background: true,
      })
      .returning();
    if (!bgRun) throw new Error("no background run");
    await enqueue(f.db, {
      orgId: f.org.id,
      kind: "agent_run.execute",
      payload: { runId: bgRun.id },
      dedupeKey: `agent_run.execute:${bgRun.id}`,
    });
    await drainOutbox(f.db, f.handlers);
    const routineReq = f.provider.calls.filter((c) => !c.request.outputSchema).at(-1)?.request;
    expect(routineReq).toBeDefined();
    expect((routineReq?.tools ?? []).map((t) => t.name)).not.toContain("show_block");
    expect((routineReq?.tools ?? []).map((t) => t.name)).not.toContain("start_poll");

    const [withBlocks, withoutBlocks, inRoutine] = await Promise.all([
      buildRunContext(f.db, bgRun, f.agent, { maxMessages: 30, toolsAvailable: true, blocks: true }),
      buildRunContext(f.db, bgRun, f.agent, { maxMessages: 30, toolsAvailable: true }),
      buildRunContext(f.db, bgRun, f.agent, { maxMessages: 30, toolsAvailable: true, blocks: true, routine: true }),
    ]);
    expect(withBlocks.system[0]?.text).toBe(withoutBlocks.system[0]?.text);
    expect(withBlocks.system[0]?.text).toBe(inRoutine.system[0]?.text);
    await f.close();

    f = await setup({ reply: () => ({ chunks: ["ok"] }) });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    await drainOutbox(f.db, f.handlers);
    expect(f.provider.calls[0]?.request.tools?.map((t) => t.name) ?? []).not.toContain("show_block");
  });

  test("ask_choices is offered only when a person is behind the run, and keeps a computer session going", async () => {
    f = await setup();
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
    const [run] = await f.db.select().from(schema.agentRuns);
    if (!run) throw new Error("no run");
    const bgTrigger = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "rotina",
    });
    const [bgRun] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: bgTrigger.id,
        triggerMessageId: bgTrigger.id,
        trigger: "router",
        hop: 1,
        background: true,
      })
      .returning();
    if (!bgRun) throw new Error("no background run");
    const source = createBlockToolSource(f.artifactDeps);
    const toolsFor = (runId: string) =>
      source.tools({
        db: f.db,
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: run.triggerMessageId,
        triggerMessageId: run.triggerMessageId,
        runId,
        hop: 1,
        scopes: new Set(),
      } as ToolContext);
    expect((await toolsFor(run.id)).map((t) => t.name)).toContain("ask_choices");
    expect((await toolsFor(bgRun.id)).map((t) => t.name)).not.toContain("ask_choices");

    const context = (choices: boolean) =>
      buildRunContext(f.db, run, f.agent, { maxMessages: 30, toolsAvailable: true, choices });
    const [person, agentAsks] = await Promise.all([context(true), context(false)]);
    expect(person.system[0]?.text).toBe(agentAsks.system[0]?.text);
    expect(person.sessionPrompt).toEqual(agentAsks.sessionPrompt);
  });
});

describe("live blocks", () => {
  test("an agent shows one with no scope of its own, in its reply and out of the Drive", async () => {
    f = await setup({ blockTools: true, reply: agent });
    const row = await ask("@dev simula o desconto");
    expect(row).toMatchObject({ kind: "block", inDrive: false, untrusted: true, channelId: f.general.id });
    const reply = (await listMessages(f.db, f.owner.id, f.org.id, f.general.id)).at(-1);
    expect(reply?.meta.artifacts).toEqual([{ id: row.id, version: 1, title: row.title }]);
    const shown = await getArtifact(f.artifactDeps, person(f.owner.id), f.org.id, row.id);
    expect(shown.content).toEqual({ kind: "block", html: BLOCK, subtitle: "Dados de hoje" });
    expect(await listArtifacts(f.db, person(f.owner.id), f.org.id)).toEqual([]);
  });

  test("a person keeps one, and it joins the Drive", async () => {
    f = await setup({ blockTools: true, reply: agent });
    const row = await ask("@dev simula o desconto");
    const kept = await keepBlock(f.artifactDeps, f.owner.id, f.org.id, row.id);
    expect(kept.inDrive).toBe(true);
    expect((await listArtifacts(f.db, person(f.owner.id), f.org.id)).map((a) => a.id)).toEqual([row.id]);
  });

  test("what comes back is the person's own message, to the agent that made the block", async () => {
    f = await setup({ blockTools: true, reply: agent });
    const row = await ask("@dev simula o desconto");
    const message = await replyToBlock({ ...f.artifactDeps, pubsub: f.pubsub }, f.owner.id, f.org.id, row.id, {
      text: "Usar 15%",
    });
    expect(message.body).toBe("@dev Usar 15%");
    expect(message.author).toMatchObject({ type: "person", id: f.owner.id });
    expect(message.meta.blockReply).toEqual({ id: row.id, title: "Simulador" });
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, message.id));
    expect(run?.agentId).toBe(f.agent.id);
  });

  test("nobody outside can answer one, and a file is not a block", async () => {
    f = await setup({ blockTools: true, reply: agent });
    const row = await ask("@dev simula o desconto");
    const deps = { ...f.artifactDeps, pubsub: f.pubsub };
    await expect(replyToBlock(deps, f.owner.id, f.org.id, row.id, { text: "  " })).rejects.toThrow(ValidationError);
    const doc = await createArtifact(f.artifactDeps, person(f.owner.id), f.org.id, {
      title: "Doc",
      content: { kind: "document", markdown: "a" },
    });
    await expect(replyToBlock(deps, f.owner.id, f.org.id, doc.id, { text: "oi" })).rejects.toThrow("Block not found");
  });

  test("an agent describes one in parts: kept as its spec, never run as a page", async () => {
    f = await setup({ blockTools: true, reply: agent });
    const row = await ask("@dev monta um simulador de preço");
    const shown = await getArtifact(f.artifactDeps, person(f.owner.id), f.org.id, row.id);
    // Sent with both, the parts win: a page would wait for a click.
    expect(shown.content).toEqual({ kind: "block", spec: SPEC });
  });

  test("a spec that reads a value it doesn't have comes back to the agent, saying where", async () => {
    f = await setup({ blockTools: true, reply: agent });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev monta um errado",
    });
    await drainOutbox(f.db, f.handlers);
    expect(await f.db.select().from(schema.artifacts)).toEqual([]);
    expect(toolResult).toContain('parts[0].value: there is no value \\"lucro\\"');
  });

  test("a spec is checked like any content: its parts, its formulas on its own data, and both kinds at once", () => {
    expect(validateContent({ kind: "block", spec: SPEC, subtitle: " Hoje " })).toEqual({
      kind: "block",
      spec: SPEC,
      subtitle: "Hoje",
    });
    expect(() => validateContent({ kind: "block", spec: { parts: [{ type: "script" }] } })).toThrow(ValidationError);
    expect(() =>
      validateContent({
        kind: "block",
        spec: { data: { n: 1 }, parts: [{ type: "stat", label: "X", value: "sum(n)" }] },
      }),
    ).toThrow("sum() needs a list");
    expect(() => validateContent({ kind: "block", spec: SPEC, html: BLOCK })).toThrow("a spec or html, not both");
  });

  test("it can't be made as a file", () => {
    expect(() => validateContent({ kind: "block", html: " " })).toThrow(ValidationError);
    expect(() => validateContent({ kind: "block", html: "x".repeat(200_001) })).toThrow("too large");
  });

  test("it speaks only in its own conversation, so a routine's room refuses it", () => {
    for (const name of ["show_block", "start_poll"]) expect(toolKind({ name, scope: "" })).toEqual({ kind: "here" });
  });
});

describe("polls", () => {
  const twoPeople = async () => {
    f = await setup({ blockTools: true, reply: agent });
    const ana = await addMember(f.db, f.org.id, "member", "Ana");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: ana.id });
    return ana;
  };

  test("everyone sees the marks, a person changes theirs, and the last one in closes it", async () => {
    const ana = await twoPeople();
    const row = await ask("@dev vota a data");
    expect(row).toMatchObject({ kind: "poll", inDrive: false });
    const events = f.listen(f.general.id);

    await votePoll(f.artifactDeps, f.owner.id, f.org.id, row.id, [0]);
    const changed = await votePoll(f.artifactDeps, f.owner.id, f.org.id, row.id, [1]);
    expect(changed.votes).toEqual([{ userId: f.owner.id, option: 1 }]);
    expect(changed.closedAt).toBeNull();
    await Bun.sleep(5);
    expect(events.some((e) => e.type === "poll.updated")).toBe(true);

    const closed = await votePoll(f.artifactDeps, ana.id, f.org.id, row.id, [1]);
    expect(closed.closedAt).not.toBeNull();
    await expect(votePoll(f.artifactDeps, ana.id, f.org.id, row.id, [0])).rejects.toThrow("This poll has closed");

    const notes = await f.db.select().from(schema.messages);
    const notice = notes.map((m) => m.meta as { notice?: { kind: string; text: string } }).find((m) => m.notice);
    expect(notice?.notice?.kind).toBe("poll_result");
    expect(notice?.notice?.text).toContain("- Sexta: 2");
    expect(notice?.notice?.text).toContain("2 of 2 people answered");
  });

  test("one choice unless the agent asked for many; only options that exist; empty takes it back", async () => {
    await twoPeople();
    const row = await ask("@dev vota a data");
    await expect(votePoll(f.artifactDeps, f.owner.id, f.org.id, row.id, [0, 1])).rejects.toThrow("one option");
    await expect(votePoll(f.artifactDeps, f.owner.id, f.org.id, row.id, [2])).rejects.toThrow("no such option");
    await votePoll(f.artifactDeps, f.owner.id, f.org.id, row.id, [0]);
    expect((await votePoll(f.artifactDeps, f.owner.id, f.org.id, row.id, [])).votes).toEqual([]);
  });

  test("its time closes it, once, through the outbox", async () => {
    await twoPeople();
    const row = await ask("@dev vota a data");
    const [job] = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, POLL_CLOSE_JOB));
    expect(job?.payload).toEqual({ artifactId: row.id });
    expect(job?.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 23 * 3600_000);
    expect(await closePoll(f.artifactDeps, f.org.id, row.id)).not.toBeNull();
    expect(await closePoll(f.artifactDeps, f.org.id, row.id)).toBeNull();
    expect((await getPoll(f.artifactDeps, f.owner.id, f.org.id, row.id)).closedAt).not.toBeNull();
  });
});
