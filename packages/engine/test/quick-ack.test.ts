import { afterEach, expect, test } from "bun:test";
import { and, asc, eq, schema, sql } from "@talos/db";
import { createFakeJudge, createJobHandlers, drainOutbox, postPersonMessage } from "../src";
import {
  ACK_LINES,
  type AckKind,
  acceptedProposal,
  ackKind,
  ackLanguage,
  answersAgentQuestion,
  asksForImage,
  asksForWork,
  isGoAheadWord,
  isSmallTalk,
  pickAckLine,
} from "../src/quick-ack";
import { cliAgent, scriptedCli, statusOf } from "./cli-session-fixtures";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const judgeKinds = () => (f.context.judge as ReturnType<typeof createFakeJudge>).calls.map((c) => c.kind);

const agentMessages = () =>
  f.db
    .select()
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, f.org.id), eq(schema.messages.authorType, "agent")))
    .orderBy(asc(schema.messages.createdAt));

/** A run on `body` with the first words on; the fake judge says how much `body` asks for work. */
async function runOn(body: string, work: number) {
  f = await setup({
    contextTools: true,
    // The burst wait gives the judge's line time to go out before the first call, as on a server.
    quietMs: 300,
    judge: (kind) => (kind === "quick_ack" ? work : undefined),
    reply: () => ({ chunks: ["Pronto: o relatório de ontem está no Drive."] }),
  });
  const handlers = createJobHandlers({ ...f.jobDeps, quickAck: true });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
  await drainOutbox(f.db, handlers);
}

test("small talk: greetings, thanks, an ok or emoji alone; never a request or a file", () => {
  for (const s of ["oi", "Oi!", "bom dia", "valeu!!", "obrigado", "ok", "👍", "kkkk", "thanks", "tudo bem?", "@dev oi"])
    expect(isSmallTalk(s)).toBe(true);
  for (const s of ["oi, monta o relatório de ontem", "qual o status do pedido 123?", "abre o site da Acme"])
    expect(isSmallTalk(s)).toBe(false);
  expect(isSmallTalk("ok", { artifacts: [{ id: "a" }] })).toBe(false);
});

test("the line's language: the person's app language, else what the message looks like", () => {
  expect(ackLanguage("pt-BR", "check the logs")).toBe("pt");
  expect(ackLanguage("en", "olha os logs")).toBe("en");
  expect(ackLanguage(null, "você pode olhar os logs?")).toBe("pt");
  expect(ackLanguage(null, "can you check the logs?")).toBe("en");
});

test("an agent never says the same line twice in a row", () => {
  const lines = Array.from({ length: 40 }, () => pickAckLine("agent-1", "pt", "monta o relatório"));
  for (let i = 1; i < lines.length; i++) expect(lines[i]).not.toBe(lines[i - 1]);
});

test("the line fits what the message asks: a question about where hears where, never 'Bora, já faço'", () => {
  const cases: [string, AckKind][] = [
    ["onde eu pego essa chave do cloudflare", "where"],
    ["@dev você sabe onde fica o token da Vercel?", "where"],
    ["como eu configuro o DNS na Cloudflare?", "how"],
    ["me explica como funciona o webhook", "how"],
    ["como tá o pedido 123?", "question"],
    ["qual o status do pedido 123?", "question"],
    ["me diz quantos leads entraram hoje", "question"],
    ["me manda o link do drive", "bring"],
    ["você pode me passar a senha do wifi?", "bring"],
    ["olha esse print e me diz o que acha", "look"],
    ["dá uma olhada no site novo", "look"],
    ["procura fornecedores de embalagem em SP", "find"],
    ["cadê o contrato da Acme?", "find"],
    ["o site caiu, consegue ver?", "fix"],
    ["corrige o erro do login", "fix"],
    ["monta o relatório de vendas de ontem e salva no Drive", "make"],
    ["você pode criar 3 posts pro Instagram?", "make"],
    ["troca o título do post pra Black Friday", "change"],
    ["agenda uma reunião com a Ana amanhã às 10", "send"],
    ["manda um email pro João com a proposta", "send"],
    ["resume esse contrato pra mim", "read"],
    ["preciso da planilha de custos", "general"],
    ["faz um resumo da reunião de ontem", "read"],
    ["tira um print da home", "look"],
    ["quero um post sobre o lançamento", "general"],
    ["configura o domínio novo", "make"],
    ["where do I find the Stripe key?", "where"],
    ["how do I set up the webhook?", "how"],
    ["what's the status of order 123?", "question"],
    ["can you send me the report?", "bring"],
    ["fix the login bug", "fix"],
    ["summarize this thread", "read"],
    ["please create a landing page for the launch", "make"],
  ];
  for (const [body, kind] of cases) expect([body, ackKind(body)]).toEqual([body, kind]);
  for (let i = 0; i < 20; i++)
    expect(ACK_LINES.pt.where).toContain(pickAckLine("agent-2", "pt", "onde eu pego essa chave do cloudflare"));
  expect(ACK_LINES.pt.where).not.toContain("Bora, já faço.");
});

test("the lines: over a hundred, short, no em dash, no repeats within a kind", () => {
  const all = Object.values(ACK_LINES).flatMap((byKind) => Object.values(byKind).flat());
  expect(all.length).toBeGreaterThanOrEqual(100);
  for (const [language, byKind] of Object.entries(ACK_LINES))
    for (const [kind, lines] of Object.entries(byKind)) {
      expect([language, kind, lines.length >= 5]).toEqual([language, kind, true]);
      expect(new Set(lines).size).toBe(lines.length);
      for (const line of lines) {
        expect(line.length).toBeLessThanOrEqual(45);
        expect(line).not.toContain("—");
        expect(line).toMatch(/[.!]$/);
      }
    }
});

test("the judge: a yes at 0.6 or more; a late answer or a failure is a no", async () => {
  const input = { orgId: "o", agentId: "a", runId: "r", agent: { name: "Dev", role: "" }, message: "x", recent: [] };
  expect(
    await asksForWork(
      createFakeJudge(() => 0.6),
      input,
    ),
  ).toBe(true);
  expect(
    await asksForWork(
      createFakeJudge(() => 0.5),
      input,
    ),
  ).toBe(false);
  const slow = {
    name: "slow",
    ask: () => new Promise<never>(() => {}),
  };
  expect(await asksForWork(slow, { ...input, timeoutMs: 20 })).toBe(false);
  const broken = { name: "broken", ask: () => Promise.reject(new Error("off")) };
  expect(await asksForWork(broken, input)).toBe(false);
});

test("work: the agent's line goes out first, silent, then the answer; the run knows it already said it", async () => {
  await runOn("@dev monta o relatório de vendas de ontem e salva no Drive", 0.9);
  const [ack, answer, ...rest] = await agentMessages();
  expect(rest).toHaveLength(0);
  expect((ack?.meta as { ack?: { runId?: string } } | undefined)?.ack?.runId).toBe(answer?.agentRunId ?? "");
  expect(ack?.agentRunId).toBe(answer?.agentRunId ?? null);
  expect(answer?.body).toContain("relatório de ontem");
  // Silent: no notification and no routing for the line, only for the answer.
  const jobs = await f.db
    .select({ kind: schema.outbox.kind })
    .from(schema.outbox)
    .where(sql`${schema.outbox.payload}->>'messageId' = ${ack?.id ?? ""}`);
  expect(jobs.map((j) => j.kind)).not.toContain("notifications.message");
  // The model reads the line as said (a note of the turn), not as its own message in the history.
  const request = JSON.stringify(f.provider.calls[0]?.request);
  expect(request).toContain("You already answered");
  expect(request).toContain(ack?.body ?? "-");
  const history = JSON.stringify(f.provider.calls[0]?.request.messages);
  expect(history).not.toContain(`"${ack?.body}"`);
});

test("conversation: no line when the judge doesn't see work", async () => {
  await runOn("@dev o que você acha do nome Atlas?", 0.2);
  const messages = await agentMessages();
  expect(messages).toHaveLength(1);
  expect(JSON.stringify(f.provider.calls[0]?.request)).not.toContain("You already answered");
});

test("small talk asks no judge at all: no line, no tool groups, no work to size", async () => {
  await runOn("@dev oi", 1);
  expect(await agentMessages()).toHaveLength(1);
  expect(judgeKinds()).not.toContain("quick_ack");
  expect(judgeKinds()).not.toContain("tool_groups");
});

test("a yes to the agent's own question is the go-ahead for work, not small talk", () => {
  expect(answersAgentQuestion(["person: faz uma campanha de natal", "agent: Quer que eu crie os 3 posts?"])).toBe(true);
  expect(answersAgentQuestion(["agent: Prefere segunda ou terça？"])).toBe(true);
  expect(answersAgentQuestion(["agent: Pronto, os 3 posts estão no Drive."])).toBe(false);
  expect(answersAgentQuestion(["agent: Quer ajuda?", "person: oi"])).toBe(false);
  expect(answersAgentQuestion([])).toBe(false);
  // Only a yes or a no can answer it: a greeting or a thanks never reads the conversation.
  for (const yes of ["sim", "ok", "Fechado!", "isso", "@dev certo", "👍"]) expect(isGoAheadWord(yes)).toBe(true);
  for (const no of ["oi", "valeu", "obrigado", "bom dia", "kkk"]) expect(isGoAheadWord(no)).toBe(false);
  // The judge sizes the proposal it accepts, never the word.
  expect(acceptedProposal("sim", ["agent: Quer que eu crie os 3 posts?"])).toContain("crie os 3 posts");
  expect(acceptedProposal("sim", ["agent: Pronto."])).toBeNull();
});

test("a yes after the agent asked is sized like the work it starts: its judges are asked", async () => {
  let turn = 0;
  f = await setup({
    contextTools: true,
    toolsOnDemand: true,
    judge: () => undefined,
    reply: () => ({ chunks: [turn++ === 0 ? "Quer que eu crie os 3 posts da campanha?" : "Feito."] }),
  });
  const handlers = createJobHandlers({ ...f.jobDeps, quickAck: true });
  const say = async (body: string) => {
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
    await drainOutbox(f.db, handlers);
  };
  await say("@dev pensa numa campanha de natal");
  const before = judgeKinds().filter((k) => k === "tool_groups").length;
  await say("@dev sim");
  expect(judgeKinds().filter((k) => k === "tool_groups").length).toBeGreaterThan(before);
});

test("default off (doug-0098): no quick_ack judge call and no stock confirmation before the answer", async () => {
  f = await setup({
    contextTools: true,
    quietMs: 300,
    judge: (kind) => (kind === "quick_ack" ? 0.99 : undefined),
    reply: () => ({ chunks: ["Pronto: o relatório de ontem está no Drive."] }),
  });
  const handlers = createJobHandlers({ ...f.jobDeps });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev monta o relatório de vendas de ontem e salva no Drive",
  });
  await drainOutbox(f.db, handlers);
  const messages = await agentMessages();
  expect(messages).toHaveLength(1);
  expect(messages[0]?.body).toContain("relatório de ontem");
  expect(judgeKinds()).not.toContain("quick_ack");
});

/** A run on `body` by an agent that thinks as a CLI session (doug-0068), as every computer agent does in production. */
async function cliRunOn(body: string, work: number) {
  f = await setup({
    contextTools: true,
    quietMs: 300,
    judge: (kind) => (kind === "quick_ack" ? work : undefined),
  });
  await cliAgent(f);
  const { brain, seen } = scriptedCli(() => [{ type: "done", text: "Pronto: o relatório de ontem está no Drive." }]);
  const handlers = createJobHandlers({
    ...f.jobDeps,
    quickAck: true,
    brains: { claude_code: () => brain },
    machines: { status: async (id) => statusOf(id) },
  });
  const sent = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
  await drainOutbox(f.db, handlers);
  return { seen, sentAt: new Date(sent.createdAt) };
}

test("a CLI session hears the first words too: in about a second, silent, and its turn knows it said them", async () => {
  const { seen, sentAt } = await cliRunOn("@dev monta o relatório de vendas de ontem e salva no Drive", 0.9);
  const [ack, answer, ...rest] = await agentMessages();
  expect(rest).toHaveLength(0);
  expect((ack?.meta as { ack?: { runId?: string } } | undefined)?.ack?.runId).toBe(answer?.agentRunId ?? "");
  expect(answer?.body).toContain("relatório de ontem");
  expect((ack?.createdAt.getTime() ?? Number.POSITIVE_INFINITY) - sentAt.getTime()).toBeLessThan(1500);
  // The CLI reads the line in "# This turn", never as a message of the conversation.
  expect(seen[0]?.thisTurn).toContain("You already answered");
  expect(seen[0]?.thisTurn).toContain(ack?.body ?? "-");
  expect(judgeKinds()).toContain("quick_ack");
});

test("a CLI session: small talk gets no line and asks no judge", async () => {
  const { seen } = await cliRunOn("@dev oi", 1);
  expect(await agentMessages()).toHaveLength(1);
  expect(judgeKinds()).not.toContain("quick_ack");
  expect(seen[0]?.thisTurn ?? "").not.toContain("You already answered");
});

test("a request for a picture is read in code: made or changed, never read, fetched or asked about", () => {
  for (const body of [
    "gera uma imagem de um gato astronauta",
    "Doug, cria um logo pra minha padaria",
    "desenha um cachorro",
    "troca o fundo dessa foto por uma praia",
    "faz uma arte pro post de amanhã",
    "gera pra mim uma imagem do produto",
    "pode criar uma nova capa pro youtube?",
    "remove o fundo da imagem",
    "cria 3 imagens para o carrossel",
    "@doug faz uma foto profissional minha usando essa referência",
    "generate an image of a red car",
    "make a logo for my bakery",
  ])
    expect({ body, image: asksForImage(body) }).toEqual({ body, image: true });
  for (const body of [
    "analisa essa imagem",
    "qual a melhor imagem?",
    "me manda uma foto do produto",
    "monta uma apresentação com fotos",
    "cria um post para o instagram",
    "como eu gero uma imagem?",
    "manda a arte pro cliente",
    "olha essa foto",
    "cria uma tarefa pra revisar a arte",
    "oi",
  ])
    expect({ body, image: asksForImage(body) }).toEqual({ body, image: false });
});

test("the run a request for a picture starts says so as it starts, so the picture's wait shows at once", async () => {
  f = await setup({ reply: () => ({ chunks: ["Pronto."] }) });
  const events = f.listen(f.general.id);
  const post = (body: string) =>
    postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
  await post("@dev gera uma imagem de um gato astronauta");
  await drainOutbox(f.db, f.handlers);
  await post("@dev puxa os números do mês");
  await drainOutbox(f.db, f.handlers);
  const thinking = events.filter((e) => e.type === "agent.thinking" && e.runId) as { image?: true }[];
  expect(thinking.length).toBeGreaterThanOrEqual(2);
  expect(thinking[0]?.image).toBe(true);
  expect(thinking.at(-1)?.image).toBeUndefined();
});
