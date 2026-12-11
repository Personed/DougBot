import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { and, eq, schema } from "@talos/db";
import {
  CONTENT_PIPELINE_JUDGE_KIND,
  createAgent,
  createConversationArtifact,
  createFakeJudge,
  type JudgeAnswer,
  type JudgeQuestion,
  upsertPortalClient,
  withJudgmentLog,
} from "@talos/engine";
import type { BlockPart, BlockSpec } from "@talos/ui/blocks/spec";
import { PORTAL_SENDS_PER_PERSON } from "../src/routes/app/portal";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

/**
 * A content block's next step over HTTP (docs/adr/doug-0152-jev-content-pipeline.md): the app's routes for the plan,
 * the approval and the step, what they refuse before the engine sees it, and Jev's judgments kept on record. Jev is a
 * fake that reads the questions it is asked (no network).
 */

setDefaultTimeout(60_000);

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({ approvalPortalEmbedded: true });
});
afterEach(() => t.close());

const plain = (text: string) => text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

/** A stand-in for Jev: the designer for a carousel, the client the conversation names, this week's list. */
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
  if (id === "next_action") return answer(state.current_stage === "review" ? "attach_to_card" : "handoff_and_card");
  if (id === "target_agent") {
    const fit = criteria.find(([key, text]) => key !== "none" && /design|arte|visual/.test(plain(text)));
    return answer(fit ? fit[0] : "none");
  }
  if (id === "target_list") {
    const fit = criteria.find(([, text]) => text.includes("(this week)"));
    return answer(fit ? fit[0] : "none");
  }
  return answer("none");
}

const CAROUSEL: BlockPart[] = [
  { type: "tags", items: ["Carrossel", "Instagram"] },
  {
    type: "slides",
    name: "laminas",
    editable: true,
    account: "@cafeaurora",
    items: [
      { tag: "Capa", title: "O segredo do espresso", text: "Arraste para o lado", art: "Foto da xícara em close" },
      { tag: "CTA", title: "Peça já", text: "Link na bio", art: "Logo sobre fundo creme" },
    ],
  },
  { type: "copy", name: "legenda", editable: true, preview: "instagram", text: "Legenda do post" },
  { type: "actions", buttons: [{ label: "Aprovar e mandar pra Rosa", say: "Aprovado", primary: true }] },
];

const brain = { model: "claude-sonnet-5-5" } as const;

/** A workspace with Café Aurora's week in Gestão, CHESS and Rosa, and CHESS's carousel shown in the conversation. */
async function studio() {
  const b = browser(t);
  await signUp(b, "ana@example.com");
  const { orgId, channelId } = await seedOrg(b);
  const [me] = await t.db.select().from(schema.users).where(eq(schema.users.email, "ana@example.com"));
  if (!me) throw new Error("no user");
  // Jev, as the server wires it: its judgments kept with `withJudgmentLog`.
  t.engine.context.judge = withJudgmentLog({ name: "jev", ask: (r) => createFakeJudge(readingJev).ask(r) }, t.db);
  await upsertPortalClient(
    { db: t.db, publicUrl: t.config.PUBLIC_URL, secret: t.config.AGENTES_SECRET },
    orgId,
    { name: "Café Aurora", client: "cafe-aurora" },
    me.id,
  );
  const portal = t.adapters.approvalPortal;
  if (!portal) throw new Error("no portal");
  const today = new Date().toISOString().slice(0, 10);
  const week = await portal.createList("cafe-aurora", "Esta semana", "plan", { from: today, to: today });
  const [credential] = await t.db
    .select()
    .from(schema.providerCredentials)
    .where(eq(schema.providerCredentials.orgId, orgId));
  const make = (name: string, handle: string, role: string) =>
    createAgent(t.db, me.id, orgId, { name, handle, role, credentialId: credential?.id ?? null }, brain);
  const chess = await make("CHESS", "chess", "Estrategista de conteúdo");
  const rosa = await make("Rosa", "rosa", "Designer e direção de arte");
  const block = await createConversationArtifact(
    t.engine.artifacts,
    { type: "agent", agentId: chess.id, channelId, runId: null },
    orgId,
    { title: "Carrossel do café", content: { kind: "block", spec: { parts: CAROUSEL } as BlockSpec } },
  );
  return { b, me, orgId, portal, week, rosa, base: `/api/app/organizations/${orgId}/blocks/${block.id}/pipeline` };
}

test("plan, approve and execute answer through the app's routes; bad bodies are 400; jev_judgments has rows", async () => {
  const { b, orgId, portal, week, rosa, base } = await studio();

  const plan = await b(`${base}/plan`, { json: {} });
  expect(plan.status).toBe(200);
  expect(((await plan.json()) as { applicable: boolean }).applicable).toBe(true);

  const approved = await b(`${base}/approve`, {
    json: { version: 1, clientRequestId: "http-approve-1", label: "Aprovar e mandar pra Rosa" },
  });
  expect(approved.status).toBe(200);
  const rec = ((await approved.json()) as { plan: { recommendation: Record<string, string> } }).plan.recommendation;
  expect(rec).toMatchObject({ action: "handoff_and_card", agentId: rosa.id, client: "cafe-aurora", source: "jev" });

  // Bodies the routes refuse before the engine sees them.
  for (const json of [
    { version: 1, clientRequestId: "x", action: "handoff_and_card" },
    { version: 1, clientRequestId: "http-bad-0001", action: "launch_rocket" },
    { version: 1, clientRequestId: "http-bad-0002", action: "create_card_only", listId: "../finance" },
    { version: 1, clientRequestId: "http-bad-0003", action: "create_card_only", produceOn: "amanhã" },
  ]) {
    expect((await b(`${base}/execute`, { json })).status).toBe(400);
  }
  // A request from another site is refused.
  expect((await b(`${base}/plan`, { json: {}, origin: "https://evil.example" })).status).toBe(403);

  const step = {
    version: 1,
    clientRequestId: "http-execute-1",
    action: rec.action,
    agentId: rec.agentId,
    client: rec.client,
    listId: rec.listId,
  };
  const executed = await b(`${base}/execute`, { json: step });
  expect(executed.status).toBe(200);
  const body = (await executed.json()) as { deduplicated: boolean; execution: { cardId: string } };
  expect(body.deduplicated).toBe(false);
  const cards = await portal.cards("cafe-aurora");
  expect(cards.map((c) => [c.id, c.list])).toEqual([[body.execution.cardId, week.id]]);

  // The same request for another step is a conflict, never a second card.
  const reused = await b(`${base}/execute`, { json: { ...step, action: "create_card_only" } });
  expect(reused.status).toBe(409);
  expect(((await reused.json()) as { error: { code: string } }).error.code).toBe("pipeline.conflict");
  expect(await portal.cards("cafe-aurora")).toHaveLength(1);

  await Bun.sleep(20);
  const judged = await t.db
    .select()
    .from(schema.jevJudgments)
    .where(and(eq(schema.jevJudgments.orgId, orgId), eq(schema.jevJudgments.kind, CONTENT_PIPELINE_JUDGE_KIND)));
  expect(judged.length).toBeGreaterThanOrEqual(1);
  expect(judged.every((row) => row.judge === "jev" && row.error === null)).toBe(true);
  expect(Object.keys(judged[0]?.answers ?? {})).toContain("next_action");
});

test("an approval pressed again asks Jev nothing new; a plan read after it reads the same decision", async () => {
  const { b, orgId, base } = await studio();
  const approve = { version: 1, clientRequestId: "http-approve-2", label: "Aprovar e mandar pra Rosa" };
  expect((await b(`${base}/approve`, { json: approve })).status).toBe(200);
  expect((await b(`${base}/approve`, { json: approve })).status).toBe(200);
  expect((await b(`${base}/plan`, { json: {} })).status).toBe(200);
  await Bun.sleep(20);
  const judged = await t.db
    .select()
    .from(schema.jevJudgments)
    .where(and(eq(schema.jevJudgments.orgId, orgId), eq(schema.jevJudgments.kind, CONTENT_PIPELINE_JUDGE_KIND)));
  expect(judged).toHaveLength(1);
});

test("a send to the client's approval counts against the portal's own per-person limit", async () => {
  const { b, me, base } = await studio();
  for (let i = 0; i < PORTAL_SENDS_PER_PERSON.limit; i++) {
    await t.adapters.rateLimiter.consume(`portal-send:${me.id}`, PORTAL_SENDS_PER_PERSON);
  }
  const sent = await b(`${base}/execute`, {
    json: { version: 1, clientRequestId: "http-send-0001", action: "send_to_client_portal" },
  });
  expect(sent.status).toBe(429);
  expect(((await sent.json()) as { error: { code: string } }).error.code).toBe("rate_limited");
});
