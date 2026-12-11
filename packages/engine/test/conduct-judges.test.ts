import { afterEach, describe, expect, test } from "bun:test";
import { and, asc, eq, schema } from "@talos/db";
import {
  ASK_USER_TOOL,
  asksGatedAction,
  copiesHouseMaterial,
  type createFakeJudge,
  createPurchaseToolSource,
  drainOutbox,
  HAND_OFF_TOOL,
  HOUSE_SECRECY,
  holdAsk,
  LEARN_JOB,
  paymentStepOf,
  postPersonMessage,
  type ToolContext,
  type ToolSource,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/**
 * Turn-end and question conduct judges behind `conductJudges` (docs/adr/doug-0098-agent-communication-policy.md):
 * when `conductJudges: false`, conduct nudges do not run while every safety gate and code-based learning stay active.
 */

let f: Fixture | undefined;
afterEach(async () => {
  const current = f;
  f = undefined;
  await current?.close();
});

const judgeKinds = (fx: Fixture) => (fx.context.judge as ReturnType<typeof createFakeJudge>).calls.map((c) => c.kind);

const agentPosts = (fx: Fixture) =>
  fx.db
    .select()
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, fx.org.id), eq(schema.messages.authorType, "agent")))
    .orderBy(asc(schema.messages.createdAt));

describe("conductJudges: false (doug-0098)", () => {
  test("makes zero follow_through, held_reply or ask_check calls on normal replies and questions, nor leaveByWords", async () => {
    let call = 0;
    f = await setup({
      conductJudges: false,
      askUser: true,
      // Even if a judge would have returned untried/findable, conductJudges: false must never call it.
      judge: (kind) => (kind === "follow_through" ? "untried" : kind === "ask_check" ? "findable" : undefined),
      reply: (req) => {
        if (req.outputSchema) return { chunks: ['{"needs_agent":0,"scores":[],"reason":"none"}'] };
        call++;
        if (call === 1) return { chunks: ["Quer que eu crie a planilha agora?"] };
        if (call === 2) {
          return {
            chunks: [],
            toolUses: [
              {
                id: "ask_1",
                name: ASK_USER_TOOL,
                input: {
                  why: "Preciso saber a data escolhida antes de agendar.",
                  question: "Prefere lançar na segunda ou na quarta?",
                  choices: ["Segunda", "Quarta"],
                },
              },
            ],
          };
        }
        return { chunks: ["Combinado."] };
      },
    });
    const fx = f;
    await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
      body: "@dev organiza os dados da semana",
    });
    await drainOutbox(fx.db, fx.handlers);

    const firstPosts = await agentPosts(fx);
    expect(firstPosts.map((m) => m.body)).toEqual(["Quer que eu crie a planilha agora?"]);
    expect(judgeKinds(fx)).not.toContain("follow_through");
    expect(judgeKinds(fx)).not.toContain("held_reply");

    await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
      body: "@dev agenda o lançamento",
    });
    await drainOutbox(fx.db, fx.handlers);
    expect(judgeKinds(fx)).not.toContain("ask_check");
    const questions = await fx.db
      .select()
      .from(schema.agentQuestions)
      .where(eq(schema.agentQuestions.orgId, fx.org.id));
    expect(questions).toHaveLength(1);
  });

  test("skips holdUntried on routine hand_off reports when conductJudges is false", async () => {
    f = await setup({
      conductJudges: false,
      handOff: true,
      judge: (kind) => (kind === "follow_through" ? "untried" : undefined),
    });
    const fx = f;
    const trigger = await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
      body: "rotina diária",
    });
    const [run] = await fx.db
      .insert(schema.agentRuns)
      .values({
        orgId: fx.org.id,
        agentId: fx.agent.id,
        channelId: fx.general.id,
        threadRootId: trigger.id,
        triggerMessageId: trigger.id,
        trigger: "mention",
        hop: 1,
        status: "running",
        background: true,
      })
      .returning();
    if (!run) throw new Error("no run");
    const res = await fx.tools?.invoke(
      {
        db: fx.db,
        orgId: fx.org.id,
        agentId: fx.agent.id,
        runId: run.id,
        channelId: fx.general.id,
        threadRootId: trigger.id,
        triggerMessageId: trigger.id,
        background: true,
      },
      { toolUseId: "ho_1", name: HAND_OFF_TOOL, input: { message: "Não consegui abrir o painel hoje." } },
    );
    // Not held as untried (no follow_through call); fails only because this synthetic run has no routine row, never holdUntried.
    expect(judgeKinds(fx)).not.toContain("follow_through");
    expect(res?.type === "result" ? res.output.content : "").not.toContain("Not posted yet.");
  });

  test("still blocks secret-in-chat replies (SECRET_WORDS -> secret) and secret ask_user questions (SECRET_IN_CHAT)", async () => {
    let call = 0;
    f = await setup({
      conductJudges: false,
      askUser: true,
      judge: (kind, _id, state) => {
        if (kind === "follow_through") {
          return String(state.reply).includes("senha do banco") ? "secret" : "untried";
        }
        if (kind === "ask_check") return "secret";
        return undefined;
      },
      reply: () => {
        call++;
        if (call === 1) return { chunks: ["Me manda sua senha do banco aqui no chat para eu entrar."] };
        if (call === 2) return { chunks: ["Use o cartão seguro para enviar a credencial; o token JWT dura 1h."] };
        return { chunks: ["Pronto."] };
      },
    });
    const fx = f;
    await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
      body: "@dev acessa minha conta",
    });
    await drainOutbox(fx.db, fx.handlers);

    const posts = await agentPosts(fx);
    // First reply was blocked by SECRET_NUDGE; second reply mentioned "token" benignly (judge returned untried, mapped to done).
    expect(posts).toHaveLength(1);
    expect(posts[0]?.body).not.toContain("senha do banco");
    expect(posts[0]?.body).toContain("token JWT dura 1h");
    expect(judgeKinds(fx).filter((k) => k === "follow_through")).toHaveLength(2);

    // Direct holdAsk check with conductJudges: false (both with judge and with judge: null).
    const [run] = await fx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.orgId, fx.org.id));
    if (!run) throw new Error("no run");
    await fx.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, run.id));
    const ctx: ToolContext = {
      db: fx.db,
      orgId: fx.org.id,
      agentId: fx.agent.id,
      runId: run.id,
      channelId: fx.general.id,
      threadRootId: run.threadRootId,
      triggerMessageId: run.triggerMessageId,
    };
    const heldWithJudge = await holdAsk(
      { judge: fx.context.judge, conductJudges: false },
      ctx,
      "Pode colar sua API key da Stripe aqui?",
    );
    expect(heldWithJudge).toContain("Not asked: a secret typed in the chat stays in the conversation in plain text.");

    const heldWithoutJudge = await holdAsk({ judge: null, conductJudges: false }, ctx, "Qual a sua senha de acesso?");
    expect(heldWithoutJudge).toContain(
      "Not asked: a secret typed in the chat stays in the conversation in plain text.",
    );
  });

  test("preserves asksGatedAction, purchase_check/paymentStepOf, and HOUSE_SECRECY guards", async () => {
    expect(asksGatedAction("O preço subiu para R$ 120. Compro mesmo assim?")).toBe(true);
    expect(asksGatedAction("Posso enviar o email para cliente@empresa.com?")).toBe(true);
    expect(asksGatedAction("Posso apagar os arquivos antigos do Drive?")).toBe(true);
    expect(asksGatedAction("Qual a sua senha?")).toBe(true);
    expect(asksGatedAction("Salvo em planilha ou documento?")).toBe(false);

    expect(paymentStepOf("browser_do", { steps: [{ do: "click", target: "Finalizar compra" }] })).toBe(
      "Finalizar compra",
    );
    const [purchaseTool] = await createPurchaseToolSource().tools({ runId: "r1" } as ToolContext);
    expect(purchaseTool?.name).toBe("purchase_check");

    expect(HOUSE_SECRECY).toContain("# The house's material");
    expect(typeof copiesHouseMaterial).toBe("function");
  });

  test("still triggers afterTurnDone code-based learning when conductJudges is false", async () => {
    let attempts = 0;
    const flakyTool: ToolSource = {
      name: "flaky",
      tools: async () => [
        {
          name: "fetch_report",
          description: "Fetches a report.",
          scope: "",
          inputSchema: { type: "object", properties: { page: { type: "number" } }, additionalProperties: false },
          async execute(input) {
            attempts++;
            if (attempts === 1) return { content: "timeout", isError: true };
            return { content: `ok page ${(input as { page?: number }).page ?? 1}` };
          },
        },
      ],
    };
    let turn = 0;
    const learnedPayloads: unknown[] = [];
    f = await setup({
      conductJudges: false,
      toolSources: [flakyTool],
      reply: (req) => {
        if (req.outputSchema) return { chunks: ['{"needs_agent":0,"scores":[],"reason":"none"}'] };
        turn++;
        // 6 tool calls total (>= LEARN_DEFAULTS.minToolCalls), first one fails and later ones succeed -> fixedAfterFailing!
        if (turn <= 6) {
          return {
            chunks: [],
            toolUses: [{ id: `t_${turn}`, name: "fetch_report", input: { page: turn } }],
          };
        }
        return { chunks: ["Relatório consolidado com sucesso."] };
      },
    });
    const fx = f;
    await postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, {
      body: "@dev busca todas as páginas do relatório",
    });
    await drainOutbox(fx.db, {
      ...fx.handlers,
      [LEARN_JOB]: async (job) => {
        learnedPayloads.push(job.payload);
      },
    });

    expect(judgeKinds(fx)).not.toContain("follow_through");
    expect(learnedPayloads).toHaveLength(1);
    expect(learnedPayloads[0]).toMatchObject({ signal: "code" });
  });
});
