import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import type { ModelRequest } from "@talos/providers";
import { systemText } from "@talos/providers";
import {
  blockStateNotes,
  buildRunContext,
  CHESS_STUDIO_HEADING,
  CHESS_STUDIO_PLAYBOOK,
  createAgent,
  creativeStudioPlaybook,
  drainOutbox,
  ensureRightHand,
  getArtifact,
  insertMessage,
  isChessStrategistAgent,
  NEW_AGENT_DEFAULTS,
  openPersonAgentDm,
  postPersonMessage,
  RIGHT_HAND,
  replyToBlock,
  setBlockState,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as never;
  await current?.close();
});

const last = (req: ModelRequest) => JSON.stringify(req.messages.at(-1)?.content);

describe("CHESS creative studio engine integration (ADR doug-0138)", () => {
  test("isChessStrategistAgent matches houseTemplate 'chess' and @chess handle only", () => {
    expect(isChessStrategistAgent({ handle: "chess" })).toBe(true);
    expect(isChessStrategistAgent({ handle: "CHESS" })).toBe(true);
    expect(isChessStrategistAgent({ handle: "estrategista", houseTemplate: "chess" })).toBe(true);
    expect(isChessStrategistAgent({ handle: "rosa", houseTemplate: "rosa" })).toBe(false);
    expect(isChessStrategistAgent({ handle: "dev" })).toBe(false);
    expect(isChessStrategistAgent(null)).toBe(false);
  });

  test("buildRunContext injects CHESS_STUDIO_PLAYBOOK in system[2] for interactive CHESS runs without changing system[0] or system[1]", async () => {
    f = await setup();
    const chess = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      {
        name: "CHESS",
        handle: "chess",
        role: "Estrategista de marketing",
        instructions: "Crie estratégias com tese.",
      },
      NEW_AGENT_DEFAULTS,
    );
    const other = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      {
        name: "ROSA",
        handle: "rosa",
        role: "Diretora de arte",
        instructions: "Desenhe criativos.",
      },
      NEW_AGENT_DEFAULTS,
    );
    const chessHouse = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      {
        name: "Estrategista",
        handle: "estrategista",
        role: "Marketing",
        instructions: "Planeje campanhas.",
      },
      NEW_AGENT_DEFAULTS,
    );
    await f.db.update(schema.agents).set({ houseTemplate: "chess" }).where(eq(schema.agents.id, chessHouse.id));
    const [reloadedChessHouse] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, chessHouse.id));
    if (!reloadedChessHouse) throw new Error("missing chessHouse");

    await ensureRightHand(f.db, f.org.id);
    const [rh] = await f.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
    if (!rh) throw new Error("missing right hand");
    const dm = await openPersonAgentDm(f.db, f.org.id, f.owner.id, chess.id);
    const trigger = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: dm.id,
      author: { type: "person", userId: f.owner.id },
      body: "Me traz ideias de post para essa semana",
    });
    const [run] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: chess.id,
        channelId: dm.id,
        threadRootId: trigger.id,
        triggerMessageId: trigger.id,
        trigger: "dm",
        hop: 1,
      })
      .returning();
    if (!run) throw new Error("missing run");

    const chessCtx = await buildRunContext(f.db, run, chess, { maxMessages: 10, toolsAvailable: true });
    const chessHouseCtx = await buildRunContext(f.db, run, reloadedChessHouse, {
      maxMessages: 10,
      toolsAvailable: true,
    });
    const chessRoutineCtx = await buildRunContext(f.db, run, chess, {
      maxMessages: 10,
      toolsAvailable: true,
      routine: true,
    });
    const otherCtx = await buildRunContext(f.db, run, f.agent, { maxMessages: 10, toolsAvailable: true });
    const rhCtx = await buildRunContext(f.db, run, rh, { maxMessages: 10, toolsAvailable: true });

    // system[0] and system[1] stay identical across agents/flags to preserve prompt caching
    expect(chessCtx.system[0]?.text).toBe(otherCtx.system[0]?.text);
    expect(chessCtx.system[1]?.text).toBe(otherCtx.system[1]?.text);
    expect(chessCtx.system[1]?.text).toBe(chessRoutineCtx.system[1]?.text);

    // system[2] includes playbook for interactive CHESS runs with tools, never routines/others/right-hand
    expect(chessCtx.system[2]?.text).toContain(`# ${CHESS_STUDIO_HEADING}`);
    expect(chessCtx.system[2]?.text).toContain(CHESS_STUDIO_PLAYBOOK.slice(0, 80));
    expect(chessHouseCtx.system[2]?.text).toContain(`# ${CHESS_STUDIO_HEADING}`);
    expect(systemText(chessRoutineCtx.system)).not.toContain(`# ${CHESS_STUDIO_HEADING}`);
    expect(systemText(otherCtx.system)).not.toContain(`# ${CHESS_STUDIO_HEADING}`);
    expect(systemText(rhCtx.system)).not.toContain(`# ${CHESS_STUDIO_HEADING}`);

    // Specialist studio playbooks cover rosa, sony, mark, jev and return empty for non-studio handles
    expect(creativeStudioPlaybook(other)).toContain("art_review");
    expect(creativeStudioPlaybook({ handle: "sony" })).toContain("reviewable");
    expect(creativeStudioPlaybook({ handle: "mark" })).toContain("ad_preview");
    expect(creativeStudioPlaybook({ handle: "jev" })).toContain("scope_builder");
    expect(creativeStudioPlaybook({ handle: "dev" })).toBe("");
  });

  test("end-to-end show_block studio carousel + shared hook switch & slide edits reach next turn", async () => {
    const seenToolResults: string[] = [];
    f = await setup({
      blockTools: true,
      reply: (req) => {
        const text = last(req);
        if (text.includes("tool_result")) {
          seenToolResults.push(text);
          return { chunks: ["Montei a peça no estúdio."] };
        }
        if (text.includes("carrossel")) {
          return {
            chunks: [],
            toolUses: [
              {
                name: "show_block",
                input: {
                  title: "Carrossel Cold Brew",
                  spec: {
                    parts: [
                      { type: "tags", items: ["Carrossel · 6 lâminas", "Topo"] },
                      {
                        type: "hooks",
                        name: "gancho",
                        items: [
                          { angle: "Contraintuitivo", text: "Café gelado não é café velho.", recommended: true },
                          { angle: "Curiosidade", text: "Por que 16h a frio tiram o amargor?" },
                        ],
                      },
                      {
                        type: "slides",
                        editable: true,
                        preview: "instagram",
                        items: [
                          { tag: "Capa", title: "{gancho}", art: "copo macro" },
                          { tag: "Mito", title: "Expresso + gelo oxida", art: "antes/depois" },
                        ],
                      },
                      {
                        type: "copy",
                        label: "Legenda",
                        editable: true,
                        preview: "instagram",
                        text: "{gancho}\n\nSem choque térmico.",
                      },
                      {
                        type: "actions",
                        buttons: [{ label: "Mandar pra Rosa", say: "Aprovado com gancho: {gancho}", primary: true }],
                      },
                    ],
                  },
                },
              },
            ],
          };
        }
        return { chunks: ["Encaminhando para Rosa."] };
      },
    });

    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev monta o carrossel de cold brew",
    });
    await drainOutbox(f.db, f.handlers);

    const [blockRow] = await f.db.select().from(schema.artifacts);
    if (!blockRow) throw new Error("block not created");
    const detail = await getArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, blockRow.id);
    expect(detail.content.kind).toBe("block");

    // Client selects hook B and edits slide 1 in shared block state
    await setBlockState(f.artifactDeps, f.owner.id, f.org.id, blockRow.id, {
      version: 1,
      values: {
        gancho: "Por que 16h a frio tiram o amargor?",
        slides_parts_2: { "1": { title: "Expresso quente + gelo oxida" } },
      },
    });

    const msgs = await f.db.select().from(schema.messages).where(eq(schema.messages.channelId, f.general.id));
    const notes = await blockStateNotes(f.db, f.org.id, msgs);
    const agentBlockMsg = msgs.find((m) => Array.isArray(m.meta?.artifacts));
    if (!agentBlockMsg) throw new Error("missing message with block artifact");
    const stateNote = notes.get(agentBlockMsg.id);
    expect(stateNote).toContain("Por que 16h a frio tiram o amargor?");
    expect(stateNote).toContain("Expresso quente + gelo oxida");

    // Person clicks handoff button carrying updated hook + inline edits
    const handoff = await replyToBlock({ ...f.artifactDeps, pubsub: f.pubsub }, f.owner.id, f.org.id, blockRow.id, {
      text: 'Aprovado com gancho: Por que 16h a frio tiram o amargor? (Edições aplicadas no bloco: Lâmina 02: "Expresso quente + gelo oxida")',
    });
    expect(handoff.body).toContain("Por que 16h a frio tiram o amargor?");
    expect(handoff.body).toContain("Expresso quente + gelo oxida");
  });
});
