/**
 * A content block's next step, measured (docs/adr/doug-0152-jev-content-pipeline.md): the way before it (the person
 * answers a block, the agent takes a turn) against the pipeline (Jev's suggestion, one confirmation, the card), on
 * PGlite with the installation's own approval portal, Jev's judgments kept by `withJudgmentLog`, the app's HTTP routes
 * and the tasks and agents a card starts. Every number below comes from an operation this script runs.
 *
 * What stands in: Jev is a fake judge that reads the questions it is asked (no network), and the agents' model is the
 * fake provider, which answers in text and calls no tool. So "before" measures what the platform itself does when a
 * person answers a block: a card made by an agent's own tool call would be the model's doing, not the platform's.
 *
 * Run: `bun run packages/engine/eval/content-pipeline-qa.ts`. Exits 0 when the score is at least 9.5 out of 10 and
 * every check holds, else 1, listing the checks that failed.
 */

import { createMemoryBlobStore } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import { pipelineWords } from "@talos/ui/blocks/pipeline";
import type { BlockPart, BlockSpec } from "@talos/ui/blocks/spec";
import {
  addChannelMember,
  approveBlockPipeline,
  type BlockPipelineExecuteInput,
  type BlockPipelinePlan,
  blockStateText,
  CONTENT_PIPELINE_JUDGE_KIND,
  type ContentPipelineDeps,
  createAgent,
  createChannel,
  createConversationArtifact,
  createCredential,
  createEmbeddedApprovalPortal,
  createFakeJudge,
  createFileArtifact,
  createOrganization,
  drainOutbox,
  executeBlockPipeline,
  forgetPipelineDecisions,
  getBlockState,
  insertMessage,
  type Judge,
  type JudgeAnswer,
  type JudgeQuestion,
  orchestrateBlockNextStep,
  portalTaskRefs,
  replyToBlock,
  setBlockState,
  upsertPortalClient,
  withJudgmentLog,
} from "../src";
import { addMember, addUser, everyoneWithout, setup } from "../test/fixtures";

type Fixture = Awaited<ReturnType<typeof setup>>;

const PUBLIC_URL = "https://acme.example";
const SECRET = "test-secret-".padEnd(48, "x");
/** Wednesday of the week the "Semana 15 a 21 dez" list covers. */
const NOW = new Date("2026-12-16T12:00:00Z");
const PASS_SCORE = 9.5;
const PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);
const MP4 = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);

// ── What is measured ────────────────────────────────────────────────────────────────────────────────────────────

const DIMENSIONS = {
  Q1: "Carrossel Copy -> Aprovar -> JEV -> Rosa + Lista Semanal + Edições Inline",
  Q2: "Reels/Vídeo Roteiro -> JEV -> Sony + Card reel",
  Q3: "Continuidade do Card (carrossel pronto -> MESMO card -> Portal do Cliente)",
  Q4: "Revisão de Corte de Vídeo (timeline reviewable) -> Anexar no Card",
  Q5: "Autonomia Multi-Equipe sem Hardcoding (equipe sem Rosa/Sony)",
  Q6: "Multi-Cliente, Listas Semanais, Nova Lista Inline, Datas Reais e Isolamento Financeiro",
  Q7: "Cobertura de Formatos (schedule_grid, ad_preview, poster, ideas, channel_draft) e exclusão de não-conteúdo",
  Q8: "Idempotência, Concorrência, Permissões, Anti-Spoofing e Resiliência do JEV",
  Q9: "Telemetria JEV (jev_judgments), Continuidade no Prompt (blockStateText) e Rotas HTTP",
  Q10: "Paridade de Linguagem e Performance (sem ; e —, latência p50/p95, 100% das edições)",
} as const;
type Dim = keyof typeof DIMENSIONS;

interface Check {
  dim: Dim;
  name: string;
  ok: boolean;
  detail?: string;
}
const checks: Check[] = [];
const ops: Record<string, number[]> = {};
/** Every recommendation's words the pipeline produced in this run, for the language checks. */
const producedWords: string[] = [];
const editsSeen = { kept: 0, total: 0 };

const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
function check(dim: Dim, name: string, ok: boolean, detail?: unknown) {
  checks.push({ dim, name, ok, ...(ok || detail === undefined ? {} : { detail: show(detail).slice(0, 300) }) });
  return ok;
}
const same = (dim: Dim, name: string, actual: unknown, expected: unknown) =>
  check(dim, name, show(actual) === show(expected), { expected, actual });

async function timed<T>(op: string, run: () => Promise<T>): Promise<T> {
  const started = performance.now();
  try {
    return await run();
  } finally {
    const list = ops[op] ?? [];
    list.push(performance.now() - started);
    ops[op] = list;
  }
}

/** What a call threw, by its error's name and code, or that it didn't throw. */
async function thrown(run: () => Promise<unknown>): Promise<{ name: string; code?: string } | null> {
  try {
    await run();
    return null;
  } catch (error) {
    const e = error as { name?: string; code?: string };
    return { name: e.name ?? "Error", ...(e.code ? { code: e.code } : {}) };
  }
}

function keepWords(plan: BlockPipelinePlan) {
  const r = plan.recommendation;
  producedWords.push(r.headline, r.reason, r.ctaLabel, ...(r.secondaryLabel ? [r.secondaryLabel] : []));
  producedWords.push(...plan.steps.map((s) => s.label));
}

const percentile = (values: number[], p: number) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] ?? 0;
};
const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;

// ── The studio ──────────────────────────────────────────────────────────────────────────────────────────────────

const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const DOMAIN: Record<string, RegExp> = {
  carousel: /design|arte|carross|visual/,
  image: /design|arte|visual/,
  story: /design|arte|visual/,
  reel: /video|reel|edicao|editor/,
  ad: /trafego|anuncio|\bads\b|midia paga/,
};

/** The stand-in for Jev: it answers from what each question and its state say, with a confidence of 0.92. */
function readingJev(
  kind: string,
  id: string,
  state: Record<string, unknown>,
  question: JudgeQuestion,
): number | JudgeAnswer | undefined {
  if (kind !== CONTENT_PIPELINE_JUDGE_KIND) return undefined;
  if (question.type === "noul") return 0.9;
  if (question.type !== "choice") return undefined;
  const criteria = Object.entries(question.criteria ?? {}) as [string, string][];
  const answer = (choice: string): JudgeAnswer => ({ choice, probabilities: { [choice]: 0.92 }, confidence: 0.92 });
  const contentKind = String(state.content_kind);
  if (id === "next_action") {
    if (state.current_stage === "review") {
      if (!state.linked_card) return answer("create_card_only");
      return answer(Number(state.attachable_files_count) > 0 ? "attach_to_card" : "send_to_client_portal");
    }
    if (contentKind === "schedule" || contentKind === "ideas") return answer("batch_schedule_cards");
    return answer("handoff_and_card");
  }
  if (id === "target_agent") {
    const words = DOMAIN[contentKind];
    const fit = words && criteria.find(([key, text]) => key !== "none" && words.test(plain(text)));
    return answer(fit ? fit[0] : "none");
  }
  if (id === "target_client") {
    const where = plain(String(state.channel_name ?? ""));
    const fit = criteria.find(([key]) => key !== "none" && where.includes(key));
    return answer(fit ? fit[0] : "none");
  }
  if (id === "target_list") {
    const fit = criteria.find(([, text]) => text.includes("(this week)"));
    return answer(fit ? fit[0] : "none");
  }
  return undefined;
}

function jevJudge(db: Fixture["db"]) {
  const inner = createFakeJudge(readingJev);
  const named: Judge = { name: "jev", ask: (request) => inner.ask(request) };
  return { judge: withJudgmentLog(named, db), calls: inner.calls };
}

const brain = { model: "claude-sonnet-5-5" } as const;

async function studio(options: { judge?: "jev" | "none" | Judge; team?: "doug" | "custom" } = {}) {
  const t = await setup({ reply: () => ({ chunks: ["Fechado! Para qual cliente e qual semana vai esse post?"] }) });
  const portal = createEmbeddedApprovalPortal({
    db: t.db,
    blobs: createMemoryBlobStore(),
    publicUrl: PUBLIC_URL,
    secret: SECRET,
  });
  const clients = { db: t.db, publicUrl: PUBLIC_URL, secret: SECRET };
  await upsertPortalClient(clients, t.org.id, { name: "Café Aurora", client: "cafe-aurora" }, t.owner.id);
  await upsertPortalClient(clients, t.org.id, { name: "Padaria Sol", client: "padaria-sol" }, t.owner.id);
  const thisWeek = await portal.createList("cafe-aurora", "Semana 15 a 21 dez", "plan", {
    from: "2026-12-15",
    to: "2026-12-21",
  });
  await portal.createList("cafe-aurora", "Semana 2", "plan", { from: "2026-12-22", to: "2026-12-28" });
  const materials = await portal.createList("cafe-aurora", "Materiais da marca", "materials");
  const finance = await portal.createList("cafe-aurora", "Financeiro", "finance");
  await portal.createList("padaria-sol", "Semana do pão", "plan", { from: "2026-12-15", to: "2026-12-21" });
  const agent = (name: string, handle: string, role: string) =>
    createAgent(t.db, t.owner.id, t.org.id, { name, handle, role, credentialId: t.credential.id }, brain);
  const team =
    options.team === "custom"
      ? {
          writer: await agent("Bruno", "redator-bruno", "Redator e estrategista"),
          designer: await agent("Ana", "designer-ana", "Designer gráfica e carrosséis"),
          editor: await agent("Lucas", "editor-lucas", "Editor de vídeos e Reels"),
          ads: null,
        }
      : {
          writer: await agent("CHESS", "chess", "Estrategista de conteúdo"),
          designer: await agent("Rosa", "rosa", "Designer e direção de arte"),
          editor: await agent("Sony", "sony", "Editor de vídeo e Reels"),
          ads: await agent("Mark", "mark", "Gestor de tráfego e anúncios"),
        };
  const channel = await createChannel(t.db, t.owner.id, t.org.id, { name: "cafe-aurora", topic: "Posts do Café" });
  for (const a of [team.writer, team.designer, team.editor, team.ads]) {
    if (a) await addChannelMember(t.db, t.owner.id, t.org.id, channel.id, { agentId: a.id });
  }
  const jev = jevJudge(t.db);
  const judge =
    options.judge === "none"
      ? undefined
      : options.judge === undefined || options.judge === "jev"
        ? jev.judge
        : options.judge;
  const deps: ContentPipelineDeps = { ...t.artifactDeps, pubsub: t.pubsub, portal, judge, now: () => NOW };
  return { t, portal, deps, jev, team, channel, lists: { thisWeek, materials, finance } };
}
type Studio = Awaited<ReturnType<typeof studio>>;

/** One scenario on a fresh database, closed whatever happens; an unexpected error fails the dimension's run. */
async function scenario(dim: Dim, options: Parameters<typeof studio>[0], run: (s: Studio) => Promise<void>) {
  let s: Studio | null = null;
  try {
    s = await studio(options);
    await run(s);
    check(dim, "scenario ran to the end", true);
  } catch (error) {
    check(dim, "scenario ran to the end", false, error instanceof Error ? `${error.name}: ${error.message}` : error);
  } finally {
    forgetPipelineDecisions();
    await s?.t.close();
  }
}

async function showBlock(
  t: Fixture,
  orgId: string,
  agentId: string,
  channelId: string,
  title: string,
  parts: BlockPart[],
  files: { id: string; title: string }[] = [],
) {
  const a = await createConversationArtifact(
    t.artifactDeps,
    { type: "agent", agentId, channelId, runId: null },
    orgId,
    {
      title,
      content: { kind: "block", spec: { parts } as BlockSpec },
    },
  );
  await insertMessage(t.db, {
    orgId,
    channelId,
    author: { type: "agent", agentId, runId: null, hop: 0, stretchId: null },
    body: title,
    meta: {
      artifacts: [
        { id: a.id, version: a.version, title: a.title },
        ...files.map((x) => ({ id: x.id, version: 1, title: x.title })),
      ],
    },
  });
  return a;
}

async function agentFile(t: Fixture, agentId: string, channelId: string, name: string) {
  const video = name.endsWith(".mp4");
  return createFileArtifact(t.artifactDeps, { type: "agent", agentId, channelId, runId: null }, t.org.id, {
    title: name,
    name,
    bytes: video ? MP4 : PNG,
    contentType: video ? "video/mp4" : "image/png",
  });
}

const approve = (s: Studio, artifactId: string, label: string, key = "approve-0001", userId = s.t.owner.id) =>
  timed("approve", () =>
    approveBlockPipeline(s.deps, userId, s.t.org.id, artifactId, { version: 1, clientRequestId: key, label }),
  ).then((r) => {
    keepWords(r.plan);
    return r;
  });
const plan = (s: Studio, artifactId: string, refresh = false) =>
  timed("plan", () => orchestrateBlockNextStep(s.deps, s.t.owner.id, s.t.org.id, artifactId, { refresh })).then((p) => {
    keepWords(p);
    return p;
  });
const execute = (s: Studio, artifactId: string, input: BlockPipelineExecuteInput, userId = s.t.owner.id) =>
  timed("execute", () => executeBlockPipeline(s.deps, userId, s.t.org.id, artifactId, input)).then((r) => {
    keepWords(r.plan);
    return r;
  });
const fromRecommendation = (p: BlockPipelinePlan, clientRequestId: string): BlockPipelineExecuteInput => ({
  version: 1,
  clientRequestId,
  action: p.recommendation.action,
  agentId: p.recommendation.agentId,
  client: p.recommendation.client,
  listId: p.recommendation.listId,
});

// ── The blocks ──────────────────────────────────────────────────────────────────────────────────────────────────

const CAROUSEL: BlockPart[] = [
  { type: "tags", items: ["Carrossel", "Instagram"] },
  {
    type: "hooks",
    name: "gancho",
    items: [
      { angle: "Dor", text: "Seu café esfria antes da reunião?", recommended: true },
      { angle: "Curiosidade", text: "O segredo do espresso perfeito" },
    ],
  },
  {
    type: "slides",
    name: "laminas",
    editable: true,
    account: "@cafeaurora",
    items: [
      { tag: "Capa", title: "{gancho}", text: "Arraste para o lado", art: "Foto da xícara em close" },
      { title: "Grão certo", text: "Arábica do Sul de Minas", art: "Mão segurando grãos" },
      { tag: "CTA", title: "Peça já", text: "Link na bio", art: "Logo sobre fundo creme" },
    ],
  },
  { type: "copy", name: "legenda", editable: true, preview: "instagram", text: "Legenda original do post" },
  { type: "actions", buttons: [{ label: "Aprovar e mandar pra Rosa", say: "Aprovado", primary: true }] },
];
const CAROUSEL_EDITS = {
  gancho: "O segredo do espresso perfeito",
  laminas: {
    "1": { title: "Grão do Cerrado", text: "Torra média, notas de chocolate", art: "Close nos grãos, luz quente" },
  },
  legenda: "Legenda editada pela Ana ☕ com o link da loja",
};
/** The edits, and the art cues the person left alone: all of them must reach the card. */
const CAROUSEL_WORDS = [
  "O segredo do espresso perfeito",
  "Grão do Cerrado",
  "Torra média, notas de chocolate",
  "Close nos grãos, luz quente",
  "Legenda editada pela Ana ☕ com o link da loja",
  "Foto da xícara em close",
  "Logo sobre fundo creme",
];
const REEL: BlockPart[] = [
  { type: "tags", items: ["Reels"] },
  {
    type: "timeline",
    name: "roteiro",
    pace: "rápido",
    items: [
      { time: "0:00", stage: "Gancho", text: "Você moe o café na hora?", note: "close no moedor" },
      { time: "0:05", text: "Água fervendo queima o grão", screen: "92 graus" },
      { time: "0:12", stage: "CTA", text: "Salva para a próxima" },
    ],
  },
  { type: "copy", text: "Três erros no seu espresso" },
];
const ART_REVIEW: BlockPart[] = [
  { type: "tags", items: ["Carrossel"] },
  {
    type: "art_review",
    name: "arte",
    account: "@cafeaurora",
    variants: [
      { id: "a", label: "Escura", title: "O segredo do espresso perfeito", tone: "dark" },
      { id: "b", label: "Clara", title: "O segredo do espresso perfeito", tone: "light" },
    ],
  },
];
const CUT_REVIEW: BlockPart[] = [
  {
    type: "timeline",
    name: "corte",
    reviewable: true,
    items: [
      { time: "0:00", text: "Você moe o café na hora?" },
      { time: "0:05", text: "Água fervendo queima o grão" },
    ],
  },
];

/** The carousel shown, edited, approved and made Rosa's card: what Q1 measures and Q3 starts from. */
async function carouselToCard(s: Studio, dim: Dim) {
  const { t } = s;
  const block = await showBlock(t, t.org.id, s.team.writer.id, s.channel.id, "Carrossel do café", CAROUSEL);
  await setBlockState(t.artifactDeps, t.owner.id, t.org.id, block.id, { version: 1, values: CAROUSEL_EDITS });
  const runsBefore = await agentRunCount(t);
  const approved = await approve(s, block.id, "Aprovar e mandar pra Rosa");
  const done = await execute(s, block.id, fromRecommendation(approved.plan, "execute-0001"));
  const cards = await s.portal.cards("cafe-aurora");
  const card = cards.find((c) => c.id === done.execution.cardId);
  const kept = CAROUSEL_WORDS.filter((w) => card?.description.includes(w) || card?.caption.includes(w));
  editsSeen.kept += kept.length;
  editsSeen.total += CAROUSEL_WORDS.length;
  if (dim === "Q1") {
    same(dim, "recommendation: handoff_and_card", approved.plan.recommendation.action, "handoff_and_card");
    same(dim, "producer picked: @rosa", approved.plan.recommendation.agentHandle, "rosa");
    same(dim, "client picked: cafe-aurora", approved.plan.recommendation.client, "cafe-aurora");
    same(dim, "week picked: Semana 15 a 21 dez", approved.plan.recommendation.listName, "Semana 15 a 21 dez");
    same(dim, "decided by Jev", approved.plan.recommendation.source, "jev");
    same(dim, "exactly one card made", cards.length, 1);
    same(dim, "card in this week's list", card?.list, s.lists.thisWeek.id);
    same(
      dim,
      "card is a carousel, in production with Rosa",
      [card?.type, card?.state, card?.members],
      ["carousel", "doing", [s.team.designer.id]],
    );
    same(dim, "card's caption is the edited one", card?.caption, CAROUSEL_EDITS.legenda);
    same(
      dim,
      "100% of inline edits and art cues on the card",
      `${kept.length}/${CAROUSEL_WORDS.length}`,
      `${CAROUSEL_WORDS.length}/${CAROUSEL_WORDS.length}`,
    );
    const task = card ? (await portalTaskRefs(t.db, t.org.id)).get(card.id) : undefined;
    check(dim, "a task linked to the card", !!task && done.execution.taskId === task.id, done.execution);
    const rosaSaid = await t.db
      .select({ meta: schema.messages.meta })
      .from(schema.messages)
      .where(and(eq(schema.messages.orgId, t.org.id), eq(schema.messages.authorAgentId, s.team.designer.id)));
    check(
      dim,
      "Rosa started: her line to the person",
      rosaSaid.some((m) => "portalReceived" in (m.meta ?? {})),
    );
    const pipe = done.block.state._pipeline as Record<string, unknown> | undefined;
    check(
      dim,
      "block keeps card, client, list, task and producer",
      pipe?.cardId === card?.id &&
        pipe?.agentName === "Rosa" &&
        pipe?.listName === "Semana 15 a 21 dez" &&
        pipe?.awaitingNextStep === false,
      pipe,
    );
    same(dim, "agent turns run before the card existed", runsBefore, 0);
  }
  return { block, approved, done, card };
}

const agentRunCount = async (t: Fixture) =>
  (await t.db.select({ id: schema.agentRuns.id }).from(schema.agentRuns)).length;

// ── BEFORE: answering a block the way it was, one turn of its agent ─────────────────────────────────────────────

const before: Record<string, unknown> = {};

async function measureBefore() {
  let s: Studio | null = null;
  try {
    s = await studio();
    const { t } = s;
    const block = await showBlock(t, t.org.id, s.team.writer.id, s.channel.id, "Carrossel do café", CAROUSEL);
    await setBlockState(t.artifactDeps, t.owner.id, t.org.id, block.id, { version: 1, values: CAROUSEL_EDITS });
    const callsBefore = t.provider.calls.length;
    const started = performance.now();
    // The person's one click: the button's words go back to CHESS as their message.
    const sent = await replyToBlock({ ...t.artifactDeps, pubsub: t.pubsub }, t.owner.id, t.org.id, block.id, {
      text: "Aprovado, pode mandar pra Rosa",
    });
    await drainOutbox(t.db, t.handlers);
    const elapsed = performance.now() - started;
    const runs = await t.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, s.team.writer.id));
    const cardsAfterCopy = await s.portal.cards();
    const tasks = await t.db
      .select({ id: schema.issues.id })
      .from(schema.issues)
      .where(eq(schema.issues.orgId, t.org.id));
    // The finished art answered the same way: nothing ties it to a card.
    const slide = await agentFile(t, s.team.designer.id, s.channel.id, "carrossel-01.png");
    const review = await showBlock(t, t.org.id, s.team.designer.id, s.channel.id, "Carrossel pronto", ART_REVIEW, [
      slide,
    ]);
    await replyToBlock({ ...t.artifactDeps, pubsub: t.pubsub }, t.owner.id, t.org.id, review.id, { text: "Aprovado" });
    await drainOutbox(t.db, t.handlers);
    const cardsAfterArt = await s.portal.cards();
    const posts = await t.db.select().from(schema.portalPosts).where(eq(schema.portalPosts.orgId, t.org.id));
    const editsOnCards = CAROUSEL_WORDS.filter((w) => cardsAfterArt.some((c) => c.description.includes(w))).length;
    Object.assign(before, {
      clicks: 1,
      replyPosted: sent.body.length > 0,
      agentRunsStarted: runs.length,
      modelCalls: t.provider.calls.length - callsBefore,
      cardsMadeByPlatform: cardsAfterCopy.length,
      tasksMadeByPlatform: tasks.length,
      cardContinuityPct: cardsAfterArt.length > 0 ? 100 : 0,
      clientPostsMade: posts.length,
      inlineEditsOnCardPct: Math.round((editsOnCards / CAROUSEL_WORDS.length) * 100),
      formatsToCard: 0,
      msToEndOfAgentTurn: round(elapsed),
    });
  } catch (error) {
    before.error = error instanceof Error ? error.message : String(error);
  } finally {
    forgetPipelineDecisions();
    await s?.t.close();
  }
}

// ── AFTER: the pipeline, dimension by dimension ─────────────────────────────────────────────────────────────────

const after: Record<string, unknown> = {};

async function q1() {
  await scenario("Q1", {}, async (s) => {
    const runsBefore = await agentRunCount(s.t);
    const started = performance.now();
    const { card } = await carouselToCard(s, "Q1");
    Object.assign(after, {
      clicks: 2,
      msApproveToCard: round(performance.now() - started),
      agentRunsBeforeCard: runsBefore,
      judgeCalls: s.jev.calls.filter((c) => c.kind === CONTENT_PIPELINE_JUDGE_KIND).length,
      cardsMadeByPlatform: card ? 1 : 0,
    });
  });
}

async function q2() {
  await scenario("Q2", {}, async (s) => {
    const { t } = s;
    const reels = await createChannel(t.db, t.owner.id, t.org.id, { name: "cafe-aurora-reels" });
    const block = await showBlock(t, t.org.id, s.team.writer.id, reels.id, "Reels: erros no espresso", REEL);
    const approved = await approve(s, block.id, "Aprovar roteiro");
    same("Q2", "producer picked: @sony (not Rosa)", approved.plan.recommendation.agentHandle, "sony");
    same(
      "Q2",
      "steps read as a reel's",
      approved.plan.steps.map((x) => x.label),
      ["Roteiro", "Edição", "Revisão", "Gestão"],
    );
    const done = await execute(s, block.id, fromRecommendation(approved.plan, "execute-reel-01"));
    const [card] = await s.portal.cards("cafe-aurora");
    same(
      "Q2",
      "a `reel` card with Sony in this week's list",
      [card?.type, card?.members, card?.list],
      ["reel", [s.team.editor.id], s.lists.thisWeek.id],
    );
    check(
      "Q2",
      "the script's beats on the card",
      !!card?.description.includes("[0:05] Água fervendo queima o grão | Tela: 92 graus"),
    );
    const sonySaid = await t.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.authorAgentId, s.team.editor.id));
    check("Q2", "Sony started on the task", sonySaid.length > 0 && !!done.execution.taskId);
  });
}

async function q3() {
  await scenario("Q3", {}, async (s) => {
    const { t } = s;
    const { done } = await carouselToCard(s, "Q3");
    const cardId = done.execution.cardId as string;
    const slides = [
      await agentFile(t, s.team.designer.id, s.channel.id, "carrossel-01.png"),
      await agentFile(t, s.team.designer.id, s.channel.id, "carrossel-02.png"),
    ];
    const review = await showBlock(
      t,
      t.org.id,
      s.team.designer.id,
      s.channel.id,
      "Carrossel pronto",
      ART_REVIEW,
      slides,
    );
    const p = await plan(s, review.id);
    same("Q3", "the art finds the copy's card on its own", p.linkedCard?.id, cardId);
    same(
      "Q3",
      "suggests attaching to that card",
      [p.recommendation.action, p.recommendation.cardId],
      ["attach_to_card", cardId],
    );
    const picked = p.options.attachableFiles.filter((x) => x.preselected).map((x) => x.id);
    same("Q3", "Rosa's PNGs come preselected", [...picked].sort(), slides.map((x) => x.id).sort());
    const attached = await execute(s, review.id, {
      version: 1,
      clientRequestId: "attach-000001",
      action: "attach_to_card",
      artifactIds: picked,
    });
    const cards = await s.portal.cards();
    same("Q3", "still exactly one card, now with the files", [cards.length, cards[0]?.files.length], [1, 2]);
    same(
      "Q3",
      "plan answered after attaching offers the client's approval",
      attached.plan.recommendation.action,
      "send_to_client_portal",
    );
    const fresh = await plan(s, review.id);
    same("Q3", "plan read again offers the client's approval", fresh.recommendation.action, "send_to_client_portal");
    const sent = await execute(s, review.id, {
      version: 1,
      clientRequestId: "send-0000001",
      action: "send_to_client_portal",
    });
    const posts = await t.db.select().from(schema.portalPosts).where(eq(schema.portalPosts.orgId, t.org.id));
    same(
      "Q3",
      "one client post, tied to the same card",
      posts.map((x) => [x.id, x.card]),
      [[sent.execution.postId, cardId]],
    );
    same("Q3", "no second card after sending", (await s.portal.cards()).length, 1);
    after.cardContinuityPct = posts[0]?.card === cardId && cards.length === 1 ? 100 : 0;
    after.clientPostsMade = posts.length;
  });
}

async function q4() {
  await scenario("Q4", {}, async (s) => {
    const { t } = s;
    const reels = await createChannel(t.db, t.owner.id, t.org.id, { name: "cafe-aurora-reels" });
    const script = await showBlock(t, t.org.id, s.team.writer.id, reels.id, "Reels: erros no espresso", REEL);
    const approved = await approve(s, script.id, "Aprovar roteiro");
    const made = await execute(s, script.id, fromRecommendation(approved.plan, "execute-reel-01"));
    const cut = await agentFile(t, s.team.editor.id, reels.id, "corte-final.mp4");
    const review = await showBlock(t, t.org.id, s.team.editor.id, reels.id, "Corte final", CUT_REVIEW, [cut]);
    const p = await plan(s, review.id);
    same("Q4", "a cut's review is a reel in review", [p.contentKind, p.stage], ["reel", "review"]);
    same("Q4", "finds the reel's card", p.linkedCard?.id, made.execution.cardId);
    same(
      "Q4",
      "suggests attaching, the MP4 preselected",
      [p.recommendation.action, p.options.attachableFiles.find((x) => x.id === cut.id)?.preselected],
      ["attach_to_card", true],
    );
    await execute(s, review.id, {
      version: 1,
      clientRequestId: "attach-cut-01",
      action: "attach_to_card",
      artifactIds: [cut.id],
    });
    const cards = await s.portal.cards();
    same("Q4", "one card holding the MP4", [cards.length, cards[0]?.files.map((x) => x.id)], [1, [cut.id]]);
  });
}

async function q5() {
  for (const judged of ["jev", "none"] as const) {
    await scenario("Q5", { team: "custom", judge: judged }, async (s) => {
      const { t } = s;
      const carousel = await showBlock(t, t.org.id, s.team.writer.id, s.channel.id, "Carrossel do café", CAROUSEL);
      const reel = await showBlock(t, t.org.id, s.team.writer.id, s.channel.id, "Reels do espresso", REEL);
      const a = (await approve(s, carousel.id, "Aprovar copy")).plan.recommendation;
      const b = (await approve(s, reel.id, "Aprovar roteiro", "approve-0002")).plan.recommendation;
      const by = judged === "jev" ? "Jev" : "rules alone";
      same("Q5", `carousel to @designer-ana (${by})`, a.agentHandle, "designer-ana");
      same("Q5", `reels to @editor-lucas (${by})`, b.agentHandle, "editor-lucas");
      same("Q5", `decided by ${by}`, a.source, judged === "jev" ? "jev" : "rules");
    });
  }
}

async function q6() {
  await scenario("Q6", {}, async (s) => {
    const { t } = s;
    const block = await showBlock(t, t.org.id, s.team.writer.id, s.channel.id, "Carrossel do café", CAROUSEL);
    const p = await plan(s, block.id);
    same(
      "Q6",
      "#cafe-aurora names its client among two",
      [p.options.clients.length, p.recommendation.client],
      [2, "cafe-aurora"],
    );
    const all = Object.values(p.options.listsByClient).flat();
    check(
      "Q6",
      "materials and finance lists never offered",
      !all.some((l) => l.id === s.lists.materials.id || l.id === s.lists.finance.id),
      all.map((l) => l.name),
    );
    same("Q6", "this week first", p.options.listsByClient["cafe-aurora"]?.[0]?.isCurrentWeek, true);
    const badDay = await thrown(() =>
      execute(s, block.id, {
        version: 1,
        clientRequestId: "bad-day-00001",
        action: "create_card_only",
        client: "cafe-aurora",
        produceOn: "2027-02-30",
      }),
    );
    same("Q6", "2027-02-30 refused", badDay?.name, "ValidationError");
    const financeList = await thrown(() =>
      execute(s, block.id, {
        version: 1,
        clientRequestId: "finance-00001",
        action: "create_card_only",
        client: "cafe-aurora",
        listId: s.lists.finance.id,
      }),
    );
    same("Q6", "a card can't go in the finance list", financeList?.name, "NotFoundError");
    const done = await execute(s, block.id, {
      version: 1,
      clientRequestId: "new-week-0001",
      action: "handoff_and_card",
      agentId: s.team.designer.id,
      client: "cafe-aurora",
      newListName: "Semana 22 a 28 dez",
      newListWeek: { from: "2026-12-22", to: "2026-12-28" },
    });
    const made = (await s.portal.lists("cafe-aurora")).find((l) => l.name === "Semana 22 a 28 dez");
    const [card] = await s.portal.cards("cafe-aurora");
    same(
      "Q6",
      "a new plan week made inline holds the card",
      [made?.kind, made?.week, card?.list === made?.id, done.execution.listName],
      ["plan", { from: "2026-12-22", to: "2026-12-28" }, true, "Semana 22 a 28 dez"],
    );
  });
}

async function q7() {
  await scenario("Q7", {}, async (s) => {
    const { t } = s;
    const formats: Record<string, boolean> = {};
    const grid = await showBlock(t, t.org.id, s.team.writer.id, s.channel.id, "Grade da semana", [
      {
        type: "schedule_grid",
        name: "grade",
        items: [
          { id: "a", day: "2026-12-17", title: "Carrossel dos grãos", format: "Carrossel", owner: "Rosa" },
          { id: "b", day: "2026-12-18", title: "Reels do barista", format: "Reels", owner: "Sony" },
          { id: "c", day: "2026-12-19", title: "Story da promoção", format: "Story" },
        ],
      },
    ]);
    const g = await approve(s, grid.id, "Jogar no cronograma");
    same("Q7", "schedule_grid: batch suggested", g.plan.recommendation.action, "batch_schedule_cards");
    const batch = await execute(s, grid.id, {
      version: 1,
      clientRequestId: "batch-000001",
      action: "batch_schedule_cards",
      client: "cafe-aurora",
      listId: s.lists.thisWeek.id,
    });
    const cards = await s.portal.cards("cafe-aurora");
    same(
      "Q7",
      "schedule_grid: one card per post, each with its owner",
      cards.map((c) => [c.title, c.type, c.members]).sort(),
      [
        ["Carrossel dos grãos", "carousel", [s.team.designer.id]],
        ["Reels do barista", "reel", [s.team.editor.id]],
        ["Story da promoção", "story", []],
      ],
    );
    formats.schedule_grid = (batch.execution.createdCards?.length ?? 0) === 3;

    const adChannel = await createChannel(t.db, t.owner.id, t.org.id, { name: "cafe-aurora-ads" });
    const ad = await showBlock(t, t.org.id, s.team.writer.id, adChannel.id, "Anúncio de dezembro", [
      { type: "ad_preview", platform: "meta", account: "@cafeaurora", headline: "Leve 2, pague 1", cta: "Comprar" },
    ]);
    const a = await approve(s, ad.id, "Aprovar anúncio");
    formats.ad_preview = same(
      "Q7",
      "ad_preview: to @mark",
      [a.plan.contentKind, a.plan.recommendation.agentHandle],
      ["ad", "mark"],
    );

    const posterChannel = await createChannel(t.db, t.owner.id, t.org.id, { name: "cafe-aurora-arte" });
    const poster = await showBlock(t, t.org.id, s.team.writer.id, posterChannel.id, "Cold brew chegou", [
      { type: "poster", eyebrow: "Novidade", title: "Cold brew chegou", art: "Copo suado no balcão" },
    ]);
    await approve(s, poster.id, "Aprovar arte");
    await execute(s, poster.id, {
      version: 1,
      clientRequestId: "poster-000001",
      action: "create_card_only",
      client: "cafe-aurora",
      listId: s.lists.thisWeek.id,
    });
    const posterCard = (await s.portal.cards("cafe-aurora")).find((c) => c.title === "Cold brew chegou");
    formats.poster = same("Q7", "poster: an `image` card", posterCard?.type, "image");

    const ideasChannel = await createChannel(t.db, t.owner.id, t.org.id, { name: "cafe-aurora-ideias" });
    const ideas = await showBlock(t, t.org.id, s.team.writer.id, ideasChannel.id, "Ideias de dezembro", [
      {
        type: "ideas",
        name: "ideias",
        items: [
          { id: "i1", format: "Carrossel", title: "Mitos do café", selected: true },
          { id: "i2", format: "Reels", title: "Bastidores da torra", selected: true },
        ],
      },
    ]);
    const ip = await plan(s, ideas.id);
    formats.ideas = same(
      "Q7",
      "ideas: batch suggested",
      [ip.contentKind, ip.recommendation.action],
      ["ideas", "batch_schedule_cards"],
    );

    const draftChannel = await createChannel(t.db, t.owner.id, t.org.id, { name: "cafe-aurora-email" });
    const draft = await showBlock(t, t.org.id, s.team.writer.id, draftChannel.id, "E-mail de dezembro", [
      { type: "channel_draft", channel: "email", subject: "Novidades", text: "Olá, segue a programação." },
    ]);
    const dp = await plan(s, draft.id);
    formats.channel_draft = check(
      "Q7",
      "channel_draft: content with a step",
      dp.applicable && dp.contentKind === "channel_draft" && dp.recommendation.action !== "none",
      dp.recommendation,
    );

    const reels = await createChannel(t.db, t.owner.id, t.org.id, { name: "cafe-aurora-reels" });
    const reel = await showBlock(t, t.org.id, s.team.writer.id, reels.id, "Reels: erros no espresso", REEL);
    formats.timeline = (await plan(s, reel.id)).recommendation.agentHandle === "sony";
    const carousel = await showBlock(t, t.org.id, s.team.writer.id, s.channel.id, "Carrossel", CAROUSEL);
    formats.slides = (await plan(s, carousel.id)).recommendation.agentHandle === "rosa";

    const judgeCalls = s.jev.calls.length;
    const calc = await showBlock(t, t.org.id, s.team.writer.id, s.channel.id, "Margem do café", [
      { type: "slider", name: "preco", label: "Preço", min: 0, max: 100, value: 50 },
      { type: "stat", label: "Margem", value: "preco * 0.4" },
    ]);
    const cp = await plan(s, calc.id);
    same(
      "Q7",
      "a calculator is not content, and Jev isn't asked",
      [cp.applicable, cp.recommendation.action, s.jev.calls.length - judgeCalls],
      [false, "none", 0],
    );
    after.formatsToCard = Object.values(formats).filter(Boolean).length;
    after.formatsTried = Object.keys(formats).length;
  });
}

async function q8() {
  await scenario("Q8", {}, async (s) => {
    const { t } = s;
    const block = await showBlock(t, t.org.id, s.team.writer.id, s.channel.id, "Carrossel do café", CAROUSEL);
    const input: BlockPipelineExecuteInput = {
      version: 1,
      clientRequestId: "repeat-press-01",
      action: "handoff_and_card",
      agentId: s.team.designer.id,
      client: "cafe-aurora",
      listId: s.lists.thisWeek.id,
    };
    const first = await execute(s, block.id, input);
    const again = await execute(s, block.id, input);
    same(
      "Q8",
      "a repeated press answers deduplicated, one card",
      [first.deduplicated, again.deduplicated, (await s.portal.cards()).length],
      [false, true, 1],
    );

    const same1 = await showBlock(t, t.org.id, s.team.writer.id, s.channel.id, "Carrossel 2", CAROUSEL);
    const twice = await Promise.allSettled([
      execute(s, same1.id, { ...input, clientRequestId: "double-click-01" }),
      execute(s, same1.id, { ...input, clientRequestId: "double-click-01" }),
    ]);
    const made = (await s.portal.cards()).length - 1;
    same("Q8", "the same request pressed twice at once makes one card", made, 1);
    after.concurrentDuplicates = made - 1;
    after.concurrentDedupAnswers = twice.filter((r) => r.status === "fulfilled" && r.value.deduplicated).length;

    const other1 = await showBlock(t, t.org.id, s.team.writer.id, s.channel.id, "Carrossel 3", CAROUSEL);
    const cardsBefore = (await s.portal.cards()).length;
    const both = await Promise.allSettled([
      execute(s, other1.id, { ...input, clientRequestId: "group-press-a1" }),
      execute(s, other1.id, { ...input, clientRequestId: "group-press-b1" }),
    ]);
    const busy = both.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
    same(
      "Q8",
      "two people at once: one runs, the other gets pipeline.busy",
      [
        both.filter((r) => r.status === "fulfilled").length,
        (busy?.reason as { code?: string })?.code,
        (await s.portal.cards()).length - cardsBefore,
      ],
      [1, "pipeline.busy", 1],
    );

    const spoof = await thrown(() =>
      setBlockState(t.artifactDeps, t.owner.id, t.org.id, block.id, {
        version: 1,
        values: { _pipeline: { stage: "portal" } },
      }),
    );
    same("Q8", "a person's values can't write _pipeline", spoof?.name, "ValidationError");

    const bia = await addMember(t.db, t.org.id, "member", "Bia");
    await everyoneWithout(t.db, t.org.id, "assign_work");
    await addChannelMember(t.db, t.owner.id, t.org.id, s.channel.id, { userId: bia.id });
    const own = await showBlock(t, t.org.id, s.team.writer.id, s.channel.id, "Carrossel da Bia", CAROUSEL);
    const approved = await approve(s, own.id, "Aprovar copy", "bia-approve-01", bia.id);
    same(
      "Q8",
      "without assign_work: approval works, hand-off suggested",
      approved.plan.recommendation.action,
      "handoff_agent_only",
    );
    const forbidden = await thrown(() =>
      execute(
        s,
        own.id,
        {
          version: 1,
          clientRequestId: "bia-card-0001",
          action: "handoff_and_card",
          agentId: s.team.designer.id,
          client: "cafe-aurora",
        },
        bia.id,
      ),
    );
    same("Q8", "without assign_work: no card (ForbiddenError)", forbidden?.name, "ForbiddenError");
    const handed = await execute(
      s,
      own.id,
      { version: 1, clientRequestId: "bia-hand-0001", action: "handoff_agent_only", agentId: s.team.designer.id },
      bia.id,
    );
    same("Q8", "without assign_work: hand-off in the conversation", handed.execution.agentName, "Rosa");

    const secret = await createChannel(t.db, t.owner.id, t.org.id, { name: "diretoria", visibility: "private" });
    const hidden = await createFileArtifact(t.artifactDeps, { type: "person", userId: t.owner.id }, t.org.id, {
      title: "planilha.png",
      name: "planilha.png",
      bytes: PNG,
      contentType: "image/png",
      channelId: secret.id,
    });
    const unreadable = await thrown(() =>
      execute(
        s,
        own.id,
        {
          version: 1,
          clientRequestId: "bia-file-0001",
          action: "handoff_agent_only",
          agentId: s.team.designer.id,
          artifactIds: [hidden.id],
        },
        bia.id,
      ),
    );
    same("Q8", "a Drive file the person can't read is refused", unreadable?.name, "NotFoundError");

    const carla = await addUser(t.db, "Carla");
    const { organization, general } = await createOrganization(t.db, carla.id, { name: "Outra", context: "" });
    const key = await createCredential(t.db, t.keyWrapper, carla.id, organization.id, {
      provider: "anthropic",
      label: "main",
      apiKey: "sk-ant-test-key-5678",
    });
    const writer = await createAgent(
      t.db,
      carla.id,
      organization.id,
      { name: "CHESS", handle: "chess", role: "Estrategista", credentialId: key.id },
      brain,
    );
    await createAgent(
      t.db,
      carla.id,
      organization.id,
      { name: "Rosa", handle: "rosa", role: "Designer", credentialId: key.id },
      brain,
    );
    const elsewhere = await showBlock(t, organization.id, writer.id, general.id, "Carrossel", CAROUSEL);
    const noPortal = await timed("approve", () =>
      approveBlockPipeline(s.deps, carla.id, organization.id, elsewhere.id, {
        version: 1,
        clientRequestId: "other-approve1",
        label: "Aprovar",
      }),
    );
    same(
      "Q8",
      "no portal here: portalEnabled false, hand-off only",
      [noPortal.plan.portalEnabled, noPortal.plan.recommendation.action],
      [false, "handoff_agent_only"],
    );

    const failing: Judge = {
      name: "jev",
      ask: async () => {
        throw new Error("timeout");
      },
    };
    const fallback = await timed("plan", () =>
      orchestrateBlockNextStep({ ...s.deps, judge: failing }, t.owner.id, t.org.id, block.id, { refresh: true }),
    );
    same("Q8", "Jev failing: the rules answer, nothing thrown", fallback.recommendation.source, "rules");
  });
}

async function q9() {
  await scenario("Q9", {}, async (s) => {
    const { t } = s;
    const { block, done } = await carouselToCard(s, "Q9");
    await Bun.sleep(20);
    const judged = await t.db
      .select()
      .from(schema.jevJudgments)
      .where(and(eq(schema.jevJudgments.orgId, t.org.id), eq(schema.jevJudgments.kind, CONTENT_PIPELINE_JUDGE_KIND)));
    check(
      "Q9",
      "jev_judgments rows for content_next_step",
      judged.length >= 1 && judged.every((r) => r.judge === "jev" && r.error === null),
      judged.length,
    );
    after.jevJudgmentRows = judged.length;
    const view = await getBlockState(t.artifactDeps, t.owner.id, t.org.id, block.id, 1);
    const text = blockStateText(block.title, view, "America/Sao_Paulo");
    const line = text.split("\n").find((l) => l.startsWith("[Pipeline: ")) ?? "";
    check(
      "Q9",
      "the agent reads one trusted [Pipeline: ...] line of ids and listed words",
      /^\[Pipeline: stage=[a-z]+(, [a-z_]+(=[A-Za-z0-9._#-]+)?)*\]$/.test(line) &&
        line.includes(`card=${done.execution.cardId}`) &&
        !line.includes("Rosa"),
      line,
    );
    const names = text.slice(text.indexOf(line) + line.length);
    check(
      "Q9",
      "the names people gave (list, producer) come after it as outside data",
      names.includes("<external_data") && names.includes("Rosa") && names.includes("Semana 15 a 21 dez"),
      names,
    );
    check("Q9", "the untrusted values carry no _pipeline", !text.slice(0, text.indexOf(line)).includes("_pipeline"));
  });

  // The app's HTTP routes run in their own suite (apps/server owns the server's harness): this runs it as it is.
  const root = new URL("../../../", import.meta.url).pathname;
  const suite = "apps/server/test/block-pipeline-routes.test.ts";
  const ran = await timed("http-suite", async () =>
    Bun.spawnSync(["bun", "test", suite], { cwd: root, stdout: "pipe", stderr: "pipe" }),
  );
  const output = `${ran.stdout.toString()}\n${ran.stderr.toString()}`;
  const passes = Number(/(\d+) pass/.exec(output)?.[1] ?? 0);
  const fails = Number(/(\d+) fail/.exec(output)?.[1] ?? 0);
  check(
    "Q9",
    `HTTP route suite (${suite}): plan, approve, execute, 400s, 409, 429 and jev_judgments`,
    ran.exitCode === 0 && passes >= 3 && fails === 0,
    ran.exitCode === 0 ? `${passes} pass` : output.slice(-2000),
  );
  after.httpSuitePasses = passes;
  after.httpSuiteMs = round(ops["http-suite"]?.at(-1) ?? 0);
}

/** Language and performance, over everything the other dimensions produced. */
async function q10() {
  for (const locale of ["pt-BR", "en"]) {
    const words: string[] = [];
    const walk = (v: unknown) => {
      if (typeof v === "string") words.push(v);
      else if (typeof v === "function")
        for (const arg of [0, 1, 3, null, "Rosa"]) walk((v as (a: unknown) => unknown)(arg));
      else if (v && typeof v === "object") for (const x of Object.values(v)) walk(x);
    };
    walk(pipelineWords(locale));
    same(
      "Q10",
      `pipelineWords(${locale}): no ";" and no "—"`,
      words.filter((w) => w.includes(";") || w.includes("—")),
      [],
    );
  }
  same(
    "Q10",
    `the ${producedWords.length} recommendation words produced: no ";" and no "—"`,
    producedWords.filter((w) => w.includes(";") || w.includes("—")),
    [],
  );
  // Ten more reads of one plan, deciding again each time, for the latency's spread.
  await scenario("Q10", {}, async (s) => {
    const { t } = s;
    const block = await showBlock(t, t.org.id, s.team.writer.id, s.channel.id, "Carrossel do café", CAROUSEL);
    for (let i = 0; i < 10; i++) await plan(s, block.id, true);
  });
  const planP95 = percentile(ops.plan ?? [], 95);
  const executeP95 = percentile(ops.execute ?? [], 95);
  check("Q10", `plan p95 ${round(planP95)} ms under 2500 ms (the judge's own wait)`, planP95 < 2500, planP95);
  check("Q10", `execute p95 ${round(executeP95)} ms under 5000 ms`, executeP95 < 5000, executeP95);
  same(
    "Q10",
    "100% of inline edits reached their cards",
    `${editsSeen.kept}/${editsSeen.total}`,
    `${editsSeen.total}/${editsSeen.total}`,
  );
  after.inlineEditsOnCardPct = editsSeen.total ? Math.round((editsSeen.kept / editsSeen.total) * 100) : 0;
}

// ── The run ─────────────────────────────────────────────────────────────────────────────────────────────────────

const started = performance.now();
await measureBefore();
for (const run of [q1, q2, q3, q4, q5, q6, q7, q8, q9, q10]) await run();

const dims = (Object.keys(DIMENSIONS) as Dim[]).map((dim) => {
  const mine = checks.filter((c) => c.dim === dim);
  const passed = mine.filter((c) => c.ok).length;
  return { dim, title: DIMENSIONS[dim], passed, total: mine.length, score: mine.length ? passed / mine.length : 0 };
});
const score = dims.reduce((sum, d) => sum + d.score, 0);
const failed = checks.filter((c) => !c.ok);
const latency = Object.fromEntries(
  Object.entries(ops).map(([op, values]) => [
    op,
    {
      n: values.length,
      p50: round(percentile(values, 50)),
      p95: round(percentile(values, 95)),
      max: round(Math.max(...values)),
    },
  ]),
);
const report = {
  score: round(score, 2),
  passScore: PASS_SCORE,
  passed: score >= PASS_SCORE && failed.length === 0,
  dimensions: dims.map((d) => ({ ...d, score: round(d.score, 2) })),
  before,
  after,
  latencyMs: latency,
  checks,
  failed,
  wallMs: round(performance.now() - started),
};

console.log(JSON.stringify(report, null, 2));
const lines = [
  "",
  "## Content pipeline QA: BEFORE (replyToBlock + agent turn) vs AFTER (Jev pipeline)",
  "",
  "| Dim | What | Checks | Score |",
  "| --- | --- | --- | --- |",
  ...dims.map((d) => `| ${d.dim} | ${d.title} | ${d.passed}/${d.total} | ${round(d.score, 2).toFixed(2)} |`),
  `| | **Total** | ${checks.filter((c) => c.ok).length}/${checks.length} | **${round(score, 2).toFixed(2)} / 10.00** |`,
  "",
  "| Measure | BEFORE | AFTER |",
  "| --- | --- | --- |",
  `| Clicks to a card in Gestão | ${before.clicks ?? "?"} click, then the conversation | ${after.clicks ?? "?"} (approve, confirm) |`,
  `| Cards the platform made | ${before.cardsMadeByPlatform ?? "?"} | ${after.cardsMadeByPlatform ?? "?"} |`,
  `| Agent runs started by the click | ${before.agentRunsStarted ?? "?"} (${before.modelCalls ?? "?"} model calls) | ${after.agentRunsBeforeCard ?? "?"} before the card, ${after.judgeCalls ?? "?"} Jev judgment |`,
  `| Card continuity (art on the copy's card, to the client) | ${before.cardContinuityPct ?? "?"}% | ${after.cardContinuityPct ?? "?"}% |`,
  `| Client posts made | ${before.clientPostsMade ?? "?"} | ${after.clientPostsMade ?? "?"} |`,
  `| Inline edits carried to a card | ${before.inlineEditsOnCardPct ?? "?"}% | ${after.inlineEditsOnCardPct ?? "?"}% |`,
  `| Formats taken to a step in Gestão | ${before.formatsToCard ?? "?"} | ${after.formatsToCard ?? "?"}/${after.formatsTried ?? "?"} |`,
  `| Duplicate cards from one request pressed twice at once | n/a | ${after.concurrentDuplicates ?? "?"} |`,
  `| ms from the click to the end of it | ${before.msToEndOfAgentTurn ?? "?"} (agent turn) | ${after.msApproveToCard ?? "?"} (card made, producer started) |`,
  "",
  "| Operation | n | p50 ms | p95 ms | max ms |",
  "| --- | --- | --- | --- | --- |",
  ...Object.entries(latency).map(([op, l]) => `| ${op} | ${l.n} | ${l.p50} | ${l.p95} | ${l.max} |`),
  "",
  failed.length
    ? ["### Failed checks", ...failed.map((c) => `- ${c.dim} ${c.name}${c.detail ? `: ${c.detail}` : ""}`)].join("\n")
    : "Every check holds.",
  "",
  `Result: ${report.passed ? "PASS" : "FAIL"} (${round(score, 2).toFixed(2)} / 10.00, needs ${PASS_SCORE} and every check)`,
];
console.log(lines.join("\n"));
process.exit(report.passed ? 0 : 1);
