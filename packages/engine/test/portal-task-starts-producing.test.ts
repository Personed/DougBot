import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { createFakeApprovalPortal } from "@talos/adapters";
import { asc, eq, schema, sql } from "@talos/db";
import { systemText } from "@talos/providers";
import type { ToolSource } from "../src";
import {
  askAgentToImplement,
  buildRunContext,
  createIssue,
  drainOutbox,
  ensureRightHand,
  insertMessage,
  issueStartLine,
  issueWorkBrief,
  linksIn,
  localDay,
  openDm,
  openTasksBrief,
  portalAgentWork,
  portalTaskOf,
  SAY_NOW_TOOL,
  shiftDay,
  startPortalAgent,
  syncPortalTasks,
  watchPortalDates,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/**
 * An agent put on a portal card starts producing the piece, and says so first
 * (docs/adr/doug-0107-portal-task-starts-producing.md): what its brief hands it, where the first line may go, the day
 * line that doesn't speak over its work, the language of the start, and what a second conversation of the agent reads
 * about the task its other session is on.
 */

setDefaultTimeout(30_000);

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const person = (userId: string) => ({ type: "person" as const, userId });
const deps = () => ({ db: f.db, pubsub: f.pubsub });

const DRIVE_EVENT = "https://drive.example/folders/event-photos?usp=sharing";
const DRIVE_HOUSE = "https://drive.example/folders/house-photos";
const CAROUSEL = [
  `${DRIVE_EVENT}`,
  "",
  "## Carrossel Acme: 6 slides (formato 4:5, vertical)",
  "### Slide 1: Capa",
  "- **Imagem:** `15-2X5A2107.jpg` (fotos da casa)",
  "### Links",
  `- **Drive imagens do evento:** ${DRIVE_EVENT}`,
  `- **Drive fotos da casa:** ${DRIVE_HOUSE}.`,
  `Mais [uma pasta](${DRIVE_HOUSE}) e acabou.`,
].join("\n");

/** A card of the portal with its task, the agent first on it. */
async function cardWithAgent(over: { type?: "reel" | "carousel" | "image" | "story"; produceOn?: string } = {}) {
  const portal = createFakeApprovalPortal();
  const card = await portal.createCard("acme", {
    title: "Carrossel premiação",
    type: over.type ?? "image",
    produceOn: over.produceOn ?? "2026-12-01",
    description: CAROUSEL,
    members: [f.agent.id],
  });
  await syncPortalTasks(deps(), portal, f.org.id);
  const task = await portalTaskOf(f.db, f.org.id, card.id);
  if (!task) throw new Error("no task");
  return { portal, card, task };
}

describe("an agent put on a card, from the person's click to the first line", () => {
  test("it reads the card's material, says what it starts with in the task's conversation, and nothing speaks over it", async () => {
    const noon = new Date("2026-11-14T15:00:00Z");
    const line = "Comecei: baixando as fotos dos dois links, 6 lâminas.";
    const done = "Pronto: as 6 lâminas estão na revisão.";
    // What the task's conversation held while the agent worked (the line, and the day line the right hand could add).
    let whileWorking: string[] = [];
    const download: ToolSource = {
      name: "download",
      tools: async () => [
        {
          name: "download",
          description: "Downloads the material of a link.",
          scope: "",
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
          async execute() {
            // The portal's tick comes by, on the card's day, with the agent at work on it.
            await watchPortalDates(deps(), f.org.id, noon);
            whileWorking = (await f.db.select().from(schema.messages))
              .filter((m) => m.authorType === "agent" && m.channelId === roomId)
              .map((m) => m.body);
            return { content: "download: ok" };
          },
        },
      ],
    };
    let roomId = "";
    f = await setup({
      sayNow: true,
      toolSources: [download],
      reply: (_request, call) =>
        call === 1
          ? {
              chunks: [],
              toolUses: [
                { id: "toolu_download", name: "download", input: {} },
                { id: "toolu_say_now", name: SAY_NOW_TOOL, input: { text: line } },
              ],
            }
          : { chunks: [done] },
    });
    await ensureRightHand(f.db, f.org.id);
    const portal = createFakeApprovalPortal();
    const card = await portal.createCard("acme", {
      title: "Carrossel premiação",
      type: "carousel",
      produceOn: localDay("UTC", noon).day,
      description: CAROUSEL,
      members: [f.agent.id],
    });
    await syncPortalTasks(deps(), portal, f.org.id);
    expect(await startPortalAgent(deps(), f.owner.id, f.org.id, card.id, f.agent.id)).toBe(true);
    const task = await portalTaskOf(f.db, f.org.id, card.id);
    roomId = task?.conversationChannelId ?? "";
    await drainOutbox(f.db, f.handlers);

    // What the model was handed: the card's brief, the links to open, and the way to start.
    const system = systemText(f.provider.calls[0]?.request.system ?? "");
    expect(system).toContain("# Your task: issue #1");
    expect(system).toContain("Make it now. The card is the order");
    expect(system).toContain(`  - ${DRIVE_EVENT}`);
    expect(system).toContain(`  - ${DRIVE_HOUSE}`);
    expect(system).toContain("Production day:");

    // The first thing the task's conversation heard from the agent is what it starts with, out before the work.
    expect(whileWorking).toEqual([line]);
    const said = (await f.db.select().from(schema.messages).orderBy(asc(schema.messages.createdAt))).filter(
      (m) => m.channelId === roomId && m.authorType === "agent",
    );
    expect(said.map((m) => m.body)).toEqual([line, done]);
    expect(said[0]?.meta).toMatchObject({ sayNow: { runId: expect.any(String) } });
    // The day line wasn't said over it, then or after.
    expect((await f.db.select().from(schema.messages)).filter((m) => m.body.includes("é para hoje"))).toEqual([]);
  });
});

describe("what the card's brief hands the agent", () => {
  test("the addresses of a description, each once, without the sentence's punctuation", () => {
    expect(linksIn(CAROUSEL)).toEqual([DRIVE_EVENT, DRIVE_HOUSE]);
    expect(linksIn("Veja https://a.example/x, depois (https://b.example/y). Nada em http://c")).toEqual([
      "https://a.example/x",
      "https://b.example/y",
      "http://c",
    ]);
    expect(linksIn("sem endereço nenhum")).toEqual([]);
    expect(linksIn(`https://a.example/${"x".repeat(400)}`)).toEqual([]);
    expect(linksIn(Array.from({ length: 20 }, (_, i) => `https://a.example/${i}`).join(" "), 3)).toHaveLength(3);
  });

  test("a card to make: start now from its material, say what you start with, and deliver it to the right review", async () => {
    f = await setup();
    const { task } = await cardWithAgent();
    const brief = (await issueWorkBrief(f.db, f.org.id, task.id)) ?? "";
    // What the post is: its client, type and the day it is for.
    expect(brief).toContain('a post for the client "acme"');
    expect(brief).toContain("type: image");
    expect(brief).toContain("Production day: 2026-12-01.");
    // The order: the description is the brief, the links are the material, and nothing is asked that the card says.
    expect(brief).toContain("## Description");
    expect(brief).toContain("- Make it now. The card is the order");
    expect(brief).toContain("Open every link yourself");
    expect(brief).toContain("Don't ask the person for what the card already gives you");
    expect(brief).toContain(`  - ${DRIVE_EVENT}`);
    expect(brief).toContain(`  - ${DRIVE_HOUSE}\n`);
    // The first move is a line that names the work, then progress at each step.
    expect(brief).toContain("Your first move, in the same response as your first work call");
    expect(brief).toContain("`say_now`");
    expect(brief).toContain("`comment_issue`");
    // A picture or a carousel goes to the design review, naming this card; never the video one.
    expect(brief).toContain('with `send_design_for_review` naming this card (`card`: "c-000000000001")');
    // An approval only saves it on the card: uploading to the client is always manual (doug-0162).
    expect(brief).toContain("an approval only saves the piece on this card");
    expect(brief).not.toContain("by itself");
    expect(brief).not.toContain("with `send_for_review`");
    // The stage and the status follow the portal; the client's words are never here.
    expect(brief).toContain("never set them yourself");
  });

  test("a reel goes to the video review, and a card the client already has is not an order to start", async () => {
    f = await setup();
    const { task } = await cardWithAgent({ type: "reel" });
    const reel = (await issueWorkBrief(f.db, f.org.id, task.id)) ?? "";
    expect(reel).toContain("type: reel");
    expect(reel).toContain(
      'send it for the team\'s review with `send_for_review` naming this card (`card`: "c-000000000001")',
    );
    expect(reel).not.toContain("send_design_for_review");

    // One the client is reading, or one asking for a change: the agent isn't told to begin from scratch.
    for (const stage of ["approval", "adjusting"]) {
      await f.db
        .update(schema.issues)
        .set({
          source: sql`jsonb_set(${schema.issues.source}, '{synced,card,stage}', ${JSON.stringify(stage)}::jsonb)`,
        })
        .where(eq(schema.issues.id, task.id));
      const brief = (await issueWorkBrief(f.db, f.org.id, task.id)) ?? "";
      expect(brief).toContain(`stage: ${stage}`);
      expect(brief).not.toContain("Make it now");
      expect(brief).not.toContain("Your first move");
      expect(brief).not.toContain("Links on the card");
    }

    // Called into the conversation of a task someone else has: it answers, it doesn't begin the piece.
    const called = (await issueWorkBrief(f.db, f.org.id, task.id, { asked: false })) ?? "";
    expect(called).not.toContain("Make it now");
  });

  test("the card's files are named, a line each cut short, never the client's words", async () => {
    f = await setup();
    const { task } = await cardWithAgent();
    const files = [
      { id: "f1", name: "foto-da-casa.png" },
      { id: "f2", name: `com\nquebra   de linha ${"x".repeat(200)}.png` },
    ];
    await f.db
      .update(schema.issues)
      .set({ source: sql`jsonb_set(${schema.issues.source}, '{synced,card,files}', ${JSON.stringify(files)}::jsonb)` })
      .where(eq(schema.issues.id, task.id));
    const brief = (await issueWorkBrief(f.db, f.org.id, task.id)) ?? "";
    const line = brief.split("\n").find((l) => l.startsWith("- Files already on the card")) ?? "";
    expect(line).toContain("(open each with `read_artifact`): foto-da-casa.png (artifact f1), com quebra de linha");
    expect(line.length).toBeLessThan(200);
  });
});

describe("the line that starts the work, in the person's language", () => {
  test("a person who reads Portuguese is asked in Portuguese, one who reads English in English, and the apps still word it by the code", async () => {
    f = await setup();
    const issue = await createIssue(deps(), person(f.owner.id), f.org.id, { title: "Relatório" });
    expect(issueStartLine("pt-BR", 7)).toBe("Pode fazer a tarefa #7.");
    expect(issueStartLine("en", 7)).toBe("Please implement issue #7.");
    // A language the server has words for; one it has none for falls back to English per key.
    expect(issueStartLine("es", 7)).toContain("#7");
    expect(issueStartLine("es", 7)).not.toContain("{{");

    await askAgentToImplement(deps(), f.owner.id, f.org.id, issue.id, f.agent.id);
    const starts = async () =>
      (await f.db.select().from(schema.messages)).filter((m) => m.meta.issueWorkStart === true);
    expect((await starts()).map((m) => m.body)).toEqual(["Pode fazer a tarefa #1."]);
    expect((await starts())[0]?.meta).toMatchObject({ bodyCode: "issue_work_start", bodyParams: { number: 1 } });

    // The same person reading English asks in English.
    await f.db.update(schema.users).set({ locale: "en" }).where(eq(schema.users.id, f.owner.id));
    const second = await createIssue(deps(), person(f.owner.id), f.org.id, { title: "Outro" });
    await askAgentToImplement(deps(), f.owner.id, f.org.id, second.id, f.agent.id);
    expect((await starts()).map((m) => m.body)).toContain("Please implement issue #2.");
  });
});

describe("the day line doesn't speak over an agent at work", () => {
  const noon = new Date("2026-11-14T15:00:00Z");
  const today = localDay("UTC", noon).day;

  test("an agent making the post isn't told it is for today; one not started is, and the day after is said to both", async () => {
    f = await setup();
    await ensureRightHand(f.db, f.org.id);
    const portal = createFakeApprovalPortal();
    const making = await portal.createCard("acme", { title: "Reel no ar", produceOn: today, members: [f.agent.id] });
    const idle = await portal.createCard("acme", { title: "Reel parado", produceOn: today, members: [f.agent.id] });
    await syncPortalTasks(deps(), portal, f.org.id);

    // The person put the agent on the first card: it started on the task and is at work on it now.
    expect(await startPortalAgent(deps(), f.owner.id, f.org.id, making.id, f.agent.id)).toBe(true);
    const makingTask = await portalTaskOf(f.db, f.org.id, making.id);
    const idleTask = await portalTaskOf(f.db, f.org.id, idle.id);
    expect((await portalAgentWork(f.db, f.org.id)).get(makingTask?.id ?? "")).toMatchObject({ state: "working" });
    expect((await portalAgentWork(f.db, f.org.id)).get(idleTask?.id ?? "")).toBeUndefined();

    // A task's conversation is made when something is first said in it: read each room when asked.
    const lineIn = async (cardId: string, text: string) => {
      const room = (await portalTaskOf(f.db, f.org.id, cardId))?.conversationChannelId;
      return (await f.db.select().from(schema.messages)).filter((m) => m.channelId === room && m.body.includes(text));
    };

    // Only the post nobody is making is told it is for today, once; the one being made is marked, so it isn't said later.
    expect(await watchPortalDates(deps(), f.org.id, noon)).toBe(1);
    expect(await watchPortalDates(deps(), f.org.id, noon)).toBe(0);
    expect(await lineIn(making.id, "é para hoje")).toEqual([]);
    expect((await lineIn(idle.id, "é para hoje")).map((m) => m.body)).toEqual(['"Reel parado" é para hoje.']);
    const marked = await portalTaskOf(f.db, f.org.id, making.id);
    expect((marked?.source as { nudged?: string } | undefined)?.nudged).toBe(`${today}:today`);

    // The day after, a post that still isn't up is late for both: that one is news whoever is on it.
    const next = new Date("2026-11-15T15:00:00Z");
    await syncPortalTasks(deps(), portal, f.org.id);
    expect(await watchPortalDates(deps(), f.org.id, next)).toBe(2);
    expect(shiftDay(today, 1)).toBe("2026-11-15");
    expect((await lineIn(making.id, "era para ontem")).map((m) => m.body)).toEqual([
      '"Reel no ar" era para ontem e ainda não subiu para aprovação.',
    ]);
    expect((await lineIn(idle.id, "era para ontem")).map((m) => m.body)).toEqual([
      '"Reel parado" era para ontem e ainda não subiu para aprovação.',
    ]);
  });
});

describe("a second conversation of the agent reads where its other session is", () => {
  test("the task an agent is already on in its own conversation says so from a channel, and not from there", async () => {
    f = await setup();
    const issue = await createIssue(deps(), person(f.owner.id), f.org.id, {
      title: "Carrossel premiação",
      description: "Seis lâminas.",
    });
    const asked = await askAgentToImplement(deps(), f.owner.id, f.org.id, issue.id, f.agent.id);
    const room = asked.conversation?.channelId ?? "";
    const [runOfTask] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.issueId, issue.id));
    expect(runOfTask?.channelId).toBe(room);
    const brief = (channelId: string) => openTasksBrief(f.db, f.org.id, f.agent.id, channelId, true);

    // The person writes to the agent in #general: another session of it is on the task, in the task's own conversation.
    const fromChannel = (await brief(f.general.id)) ?? "";
    expect(fromChannel).toContain("#1 Carrossel premiação");
    expect(fromChannel).toContain("a session of yours is on it now, in its own conversation");
    expect(fromChannel).toContain("A session of yours is already on the tasks marked so");
    expect(fromChannel).toContain("what they write in the task's own conversation reaches that session at once");
    // Said once, under the list.
    expect(fromChannel.split("A session of yours is already on").length).toBe(2);
    // From the task's own conversation it is this very session: nothing to say.
    expect(await brief(room)).not.toContain("a session of yours");

    // What the second conversation's run reads: its person writes in the channel while the first session works.
    const asking = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "subi uma task para você produzir hoje",
    });
    const [second] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: asking.id,
        triggerMessageId: asking.id,
        trigger: "router",
        hop: 0,
        status: "running",
        startedAt: new Date(),
      })
      .returning();
    if (!second) throw new Error("no run");
    const context = await buildRunContext(f.db, second, f.agent, { maxMessages: 30, toolsAvailable: true });
    const read = context.system.map((block) => block.text).join("\n");
    expect(read).toContain("# Your open tasks");
    expect(read).toContain("#1 Carrossel premiação");
    expect(read).toContain("a session of yours is on it now, in its own conversation");

    // A run that ended is no session; a live one in some other conversation is "another conversation".
    await f.db
      .update(schema.agentRuns)
      .set({ status: "done", finishedAt: new Date() })
      .where(eq(schema.agentRuns.id, runOfTask?.id ?? ""));
    expect(await brief(f.general.id)).not.toContain("a session of yours");
    const trigger = Bun.randomUUIDv7();
    await f.db.insert(schema.agentRuns).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: trigger,
      triggerMessageId: trigger,
      trigger: "mention",
      hop: 0,
      status: "running",
      issueId: issue.id,
    });
    const dm = await openDm(f.db, f.owner.id, f.org.id, { agentId: f.agent.id });
    expect(await brief(dm.id)).toContain("a session of yours is on it now, in another conversation");
    // A routine's run (background) is no session of the person's conversation.
    await f.db.update(schema.agentRuns).set({ background: true }).where(eq(schema.agentRuns.issueId, issue.id));
    expect(await brief(dm.id)).not.toContain("a session of yours");
  });
});
