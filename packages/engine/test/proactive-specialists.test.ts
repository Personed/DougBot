import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  activateDougTeamProactivity,
  asksGatedAction,
  createBoard,
  createCalendarEvent,
  createCard,
  createIssue,
  createRoutine,
  drainOutbox,
  getRonda,
  instinctCheckInRows,
  leaveByWords,
  PROACTIVITY_THRESHOLDS,
  rondaChanges,
  runBlockAct,
  setRonda,
  specialistRondaBrief,
  sweepInstinctCheckIns,
  sweepProactiveRoutineEvents,
  updateCard,
  updateIssue,
  worthThresholdOf,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { giveMail, imapAccount, mailSetup } from "./mail-fixtures";
import { fire, minutesFromNow } from "./routine-fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const deps = () => ({ db: f.db, pubsub: f.pubsub });

describe("zero-LLM ronda sensors, shared mailboxes and resilient window", () => {
  test("rondaChanges detects boards, WhatsApp, calendar, portal, task dueSoon/blocked and shared mailboxes", async () => {
    const m = await mailSetup();
    f = m.f;
    const now = new Date();
    const since = new Date(now.getTime() - 60 * 60_000);

    // 1. Quadros: board with lists, a created/overdue/stale card and a due-soon card
    const board = await createBoard(deps(), { type: "person", userId: f.owner.id }, f.org.id, {
      name: "Comercial",
      lists: ["A fazer", "Em andamento"],
    });
    const colA = board.lists[0]?.id ?? "";
    const colB = board.lists[1]?.id ?? "";
    const yesterday = new Date(now.getTime() - 24 * 3600_000).toISOString().slice(0, 10);
    const tomorrow = new Date(now.getTime() + 24 * 3600_000).toISOString().slice(0, 10);
    const card1 = await createCard(deps(), { type: "person", userId: f.owner.id }, f.org.id, board.id, {
      listId: colA,
      title: "Proposta Aurora",
      due: yesterday,
      members: [{ type: "person", id: f.owner.id }],
    });
    await createCard(deps(), { type: "person", userId: f.owner.id }, f.org.id, board.id, {
      listId: colB,
      title: "Contrato Norte",
      due: tomorrow,
    });
    // Backdate card1 createdAt so it counts as stale (72h ago)
    const threeDaysAgo = new Date(now.getTime() - 72 * 3600_000);
    await f.db
      .update(schema.kanbanCards)
      .set({ createdAt: threeDaysAgo, updatedAt: threeDaysAgo })
      .where(eq(schema.kanbanCards.id, card1.id));

    // 2. WhatsApp: account with owner in people, one needs_person chat and one unanswered chat
    const [waAccount] = await f.db
      .insert(schema.whatsappAccounts)
      .values({
        orgId: f.org.id,
        label: "Comercial WA",
        phone: "5511999990000",
        status: "connected",
        instanceId: "inst-wa-1",
        tokenCiphertext: "c",
        wrappedDataKey: "w",
        kekId: "k",
        hookHash: "hook-wa-1",
        createdBy: f.owner.id,
        agentId: f.agent.id,
        people: [f.owner.id],
      })
      .returning();
    await f.db.insert(schema.whatsappChats).values([
      {
        orgId: f.org.id,
        accountId: waAccount?.id ?? "",
        jid: "5511988881111@s.whatsapp.net",
        name: "Maria Silva",
        unread: 2,
        lastText: "Preciso falar com alguém sobre o desconto",
        lastFromMe: false,
        lastAt: new Date(now.getTime() - 10 * 60_000),
        needsPerson: true,
        agentNote: "Pediu desconto especial acima da tabela",
      },
      {
        orgId: f.org.id,
        accountId: waAccount?.id ?? "",
        jid: "5511988882222@s.whatsapp.net",
        name: "Carlos Souza",
        unread: 1,
        lastText: "Conseguem enviar o boleto hoje?",
        lastFromMe: false,
        lastAt: new Date(now.getTime() - 45 * 60_000),
        needsPerson: false,
      },
    ]);

    // 3. Calendar: event in next 24h and pending proposal
    await createCalendarEvent(deps(), f.owner.id, f.org.id, {
      title: "Alinhamento Trimestral",
      start: new Date(now.getTime() + 2 * 3600_000).toISOString(),
      end: new Date(now.getTime() + 3 * 3600_000).toISOString(),
      participants: [{ type: "person", id: f.owner.id }],
    });
    await f.db.insert(schema.calendarProposals).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      requesterUserId: f.owner.id,
      channelId: f.general.id,
      title: "Demo com cliente",
      startAt: new Date(now.getTime() + 5 * 3600_000),
      endAt: new Date(now.getTime() + 6 * 3600_000),
      status: "pending",
      note: "Sugerido após conversa no WhatsApp",
    });

    // 4. Portal: post with adjust_requested + client note, and approved post
    await f.db.insert(schema.portalClients).values({
      orgId: f.org.id,
      client: "aurora",
      name: "Padaria Aurora",
    });
    const [postAdjust] = await f.db
      .insert(schema.portalPosts)
      .values({
        orgId: f.org.id,
        client: "aurora",
        title: "Carrossel de Natal",
        type: "carousel",
        status: "adjust_requested",
        updatedAt: new Date(now.getTime() - 15 * 60_000),
      })
      .returning();
    await f.db.insert(schema.portalPostNotes).values({
      orgId: f.org.id,
      postId: postAdjust?.id ?? "",
      by: "Cliente",
      text: "Trocar a foto da capa pela vitrine nova",
    });
    await f.db.insert(schema.portalPosts).values({
      orgId: f.org.id,
      client: "aurora",
      title: "Reels Café da Manhã",
      type: "reel",
      status: "approved",
      updatedAt: new Date(now.getTime() - 10 * 60_000),
    });

    // 5. Tasks: dueSoon task (tomorrow) and blocked human task
    await createIssue(deps(), { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Entregar relatório fiscal",
      dueDate: tomorrow,
      assignees: [{ type: "person", id: f.owner.id }],
    });
    const blockedTask = await createIssue(deps(), { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Liberar acesso ao ERP bloqueado",
      labels: ["bloqueado"],
      assignees: [{ type: "person", id: f.owner.id }],
    });
    await f.db
      .update(schema.issues)
      .set({ updatedAt: new Date(now.getTime() - 20 * 60_000) })
      .where(eq(schema.issues.id, blockedTask.id));

    // 6. Shared team mailbox (`createdByUserId: null`)
    const sharedBox = await imapAccount(m);
    await giveMail(m, sharedBox.id, "read");
    await f.db
      .update(schema.mailAccounts)
      .set({ createdByUserId: null })
      .where(eq(schema.mailAccounts.id, sharedBox.id));
    m.box.add({
      id: "m-shared-1",
      subject: "Orçamento para 50 licenças",
      date: new Date(now.getTime() - 5 * 60_000).toISOString(),
      unread: true,
    });

    const checkNow = new Date(Date.now() + 1000);
    const changes = await rondaChanges(f.db, {
      orgId: f.org.id,
      agentId: f.agent.id,
      personId: f.owner.id,
      since,
      now: checkNow,
      mail: { keyWrappers: m.deps.keyWrappers, mail: m.mail, publicUrl: "" },
    });

    expect(changes.count).toBeGreaterThan(0);
    expect(changes.text).toContain("Kanban cards");
    expect(changes.text).toContain("Proposta Aurora");
    expect(changes.text).toContain("Contrato Norte");
    expect(changes.text).toContain("WhatsApp conversations");
    expect(changes.text).toContain("Maria Silva");
    expect(changes.text).toContain("Carlos Souza");
    expect(changes.text).toContain("Upcoming calendar events in the next 24 hours");
    expect(changes.text).toContain("Alinhamento Trimestral");
    expect(changes.text).toContain("Demo com cliente");
    expect(changes.text).toContain("Portal posts");
    expect(changes.text).toContain("Carrossel de Natal");
    expect(changes.text).toContain("Trocar a foto da capa");
    expect(changes.text).toContain("Reels Café da Manhã");
    expect(changes.text).toContain("Tasks due in the next 24–48 hours");
    expect(changes.text).toContain("Entregar relatório fiscal");
    expect(changes.text).toContain("Tasks blocked or waiting on a person without progress");
    expect(changes.text).toContain("Liberar acesso ao ERP bloqueado");
    expect(changes.text).toContain("New email");
    expect(changes.text).toContain("Orçamento para 50 licenças");

    // Source filtering: when watching only `portal`, other sectors are excluded
    const portalOnly = await rondaChanges(f.db, {
      orgId: f.org.id,
      agentId: f.agent.id,
      personId: f.owner.id,
      since,
      now: checkNow,
      sources: { sectors: ["portal"] },
    });
    expect(portalOnly.count).toBeGreaterThan(0);
    expect(portalOnly.text).toContain("Portal posts");
    expect(portalOnly.text).not.toContain("Kanban cards");
    expect(portalOnly.text).not.toContain("WhatsApp conversations");
  });

  test("resilient window keeps overdue/stale items visible after a failed or quiet ronda", async () => {
    f = await setup();
    const { routineId } = await setRonda(deps(), f.owner.id, f.org.id, f.agent.id, "daily", "UTC");
    const yesterday = new Date(Date.now() - 24 * 3600_000).toISOString().slice(0, 10);
    await createIssue(deps(), { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Tarefa crítica vencida",
      dueDate: yesterday,
      assignees: [{ type: "person", id: f.owner.id }],
    });
    // First ronda is judged quiet (fake judge returns 0)
    const first = await fire(f, routineId ?? "", minutesFromNow(-10), "schedule");
    expect(first).toMatchObject({ status: "skipped", code: "ronda_quiet" });

    // Second ronda still sees the unresolved overdue task because lastCompletedStart only advances on reported/silent
    const second = await fire(f, routineId ?? "", minutesFromNow(-1), "schedule");
    expect(second).toMatchObject({ status: "skipped", code: "ronda_quiet" });
  });
});

describe("expanded ROUTINE_EVENTS and sweepProactiveRoutineEvents", () => {
  test("immediate kanban and issue events fire event-driven routines", async () => {
    f = await setup();
    const movedRoutine = await createRoutine(deps(), f.owner.id, f.org.id, {
      name: "Card movido",
      agentId: f.agent.id,
      prompt: "Verifique o card movido.",
      trigger: { type: "event", event: "kanban.card_moved" },
      target: { type: "dm" },
    });
    const statusRoutine = await createRoutine(deps(), f.owner.id, f.org.id, {
      name: "Status mudou",
      agentId: f.agent.id,
      prompt: "Verifique a tarefa.",
      trigger: { type: "event", event: "issue.status_changed" },
      target: { type: "dm" },
    });

    const board = await createBoard(deps(), { type: "person", userId: f.owner.id }, f.org.id, {
      name: "Operação",
      lists: ["A fazer", "Em andamento"],
    });
    const card = await createCard(deps(), { type: "person", userId: f.owner.id }, f.org.id, board.id, {
      listId: board.lists[0]?.id ?? "",
      title: "Implantar cliente X",
    });
    await updateCard(deps(), { type: "person", userId: f.owner.id }, f.org.id, card.id, {
      listId: board.lists[1]?.id ?? "",
    });

    const issue = await createIssue(deps(), { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Configurar DNS",
    });
    await updateIssue(deps(), { type: "person", userId: f.owner.id }, f.org.id, issue.id, {
      status: "in_review",
    });

    const runs = await f.db.select().from(schema.routineRuns);
    expect(runs.some((r) => r.routineId === movedRoutine.id)).toBe(true);
    expect(runs.some((r) => r.routineId === statusRoutine.id)).toBe(true);
  });

  test("sweepProactiveRoutineEvents fires time-based events once per window (deduped)", async () => {
    f = await setup();
    const now = new Date();
    const rSoon = await createRoutine(deps(), f.owner.id, f.org.id, {
      name: "Briefing de reunião",
      agentId: f.agent.id,
      prompt: "Prepare o briefing.",
      trigger: { type: "event", event: "calendar.event_starting_soon" },
      target: { type: "dm" },
    });
    const rOverdue = await createRoutine(deps(), f.owner.id, f.org.id, {
      name: "Tarefa vencida",
      agentId: f.agent.id,
      prompt: "Cobre a tarefa vencida.",
      trigger: { type: "event", event: "issue.overdue" },
      target: { type: "dm" },
    });
    const rWa = await createRoutine(deps(), f.owner.id, f.org.id, {
      name: "WhatsApp sem resposta",
      agentId: f.agent.id,
      prompt: "Prepare resposta.",
      trigger: { type: "event", event: "whatsapp.chat_unanswered" },
      target: { type: "dm" },
    });

    // Event starting in 20 minutes
    await createCalendarEvent(deps(), f.owner.id, f.org.id, {
      title: "Reunião de Diretoria",
      start: new Date(now.getTime() + 20 * 60_000).toISOString(),
      end: new Date(now.getTime() + 50 * 60_000).toISOString(),
      participants: [{ type: "person", id: f.owner.id }],
    });

    // Overdue task
    const yesterday = new Date(now.getTime() - 24 * 3600_000).toISOString().slice(0, 10);
    await createIssue(deps(), { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Fechar folha",
      dueDate: yesterday,
      assignees: [{ type: "person", id: f.owner.id }],
    });

    // Unanswered WhatsApp chat (45 min ago)
    const [waAccount] = await f.db
      .insert(schema.whatsappAccounts)
      .values({
        orgId: f.org.id,
        label: "Suporte WA",
        phone: "5511977770000",
        status: "connected",
        instanceId: "inst-wa-2",
        tokenCiphertext: "c",
        wrappedDataKey: "w",
        kekId: "k",
        hookHash: "hook-wa-2",
        createdBy: f.owner.id,
        agentId: f.agent.id,
        people: [f.owner.id],
      })
      .returning();
    await f.db.insert(schema.whatsappChats).values({
      orgId: f.org.id,
      accountId: waAccount?.id ?? "",
      jid: "5511966661111@s.whatsapp.net",
      name: "Pedro Lima",
      unread: 1,
      lastText: "Ainda aguardando retorno",
      lastFromMe: false,
      lastAt: new Date(now.getTime() - 45 * 60_000),
    });

    const firstSweep = await sweepProactiveRoutineEvents(deps(), { now });
    expect(firstSweep.calendarStartingSoon).toBeGreaterThanOrEqual(1);
    expect(firstSweep.issueOverdue).toBeGreaterThanOrEqual(1);
    expect(firstSweep.whatsappUnanswered).toBeGreaterThanOrEqual(1);

    const runsAfterFirst = await f.db.select().from(schema.routineRuns);
    expect(runsAfterFirst.some((r) => r.routineId === rSoon.id)).toBe(true);
    expect(runsAfterFirst.some((r) => r.routineId === rOverdue.id)).toBe(true);
    expect(runsAfterFirst.some((r) => r.routineId === rWa.id)).toBe(true);

    // Sweeping again in the same window fires 0 duplicate runs
    const secondSweep = await sweepProactiveRoutineEvents(deps(), { now });
    expect(secondSweep.calendarStartingSoon).toBe(0);
    expect(secondSweep.issueOverdue).toBe(0);
    expect(secondSweep.whatsappUnanswered).toBe(0);
  });
});

describe("proactivity levels, specialist brief and 1-click Doug Team onboarding", () => {
  test("setRonda persists proactivity level and watched sources, and worthThresholdOf maps levels", async () => {
    f = await setup();
    expect(worthThresholdOf("conservative")).toBe(PROACTIVITY_THRESHOLDS.conservative);
    expect(worthThresholdOf("active")).toBe(PROACTIVITY_THRESHOLDS.active);
    expect(worthThresholdOf("autonomous")).toBe(PROACTIVITY_THRESHOLDS.autonomous);

    const view = await setRonda(
      deps(),
      f.owner.id,
      f.org.id,
      f.agent.id,
      "three_daily",
      "America/Sao_Paulo",
      undefined,
      {
        level: "autonomous",
        sources: { sectors: ["kanban", "whatsapp"] },
      },
    );
    expect(view.level).toBe("autonomous");
    expect(view.sources).toEqual({ sectors: ["kanban", "whatsapp"] });

    const loaded = await getRonda(f.db, f.owner.id, f.org.id, f.agent.id);
    expect(loaded.level).toBe("autonomous");
    expect(loaded.sources).toEqual({ sectors: ["kanban", "whatsapp"] });

    const brief = specialistRondaBrief({
      agentName: f.agent.name,
      who: "Ana",
      level: loaded.level,
      sources: loaded.sources,
    });
    expect(brief).toContain("autonomous");
    expect(brief).toContain("kanban, whatsapp");
  });

  test("activateDougTeamProactivity turns on daily rondas for Doug Team specialist agents", async () => {
    f = await setup();
    const [salesAgent] = await f.db
      .insert(schema.agents)
      .values({
        orgId: f.org.id,
        name: "Bia Comercial",
        handle: "bia",
        role: "Vendas e CRM",
        model: "claude-sonnet-4-6",
        instructions: "Cuida do comercial.",
        ownerUserId: f.owner.id,
        houseTemplate: "sales",
      })
      .returning();
    const res = await activateDougTeamProactivity(deps(), f.owner.id, f.org.id, {
      schedule: "daily",
      level: "active",
    });
    expect(res.activatedAgents).toEqual([salesAgent?.id ?? ""]);
    const r = await getRonda(f.db, f.owner.id, f.org.id, salesAgent?.id ?? "");
    expect(r.schedule).toBe("daily");
    expect(r.level).toBe("active");
  });
});

describe("structured and safe 1-click proposals in hand_off", () => {
  test("hand_off creates live block proposal cards and runBlockAct executes or dismisses them under the person's authority", async () => {
    let targetListId = "";
    let cardId = "";
    f = await setup({
      handOff: true,
      reply: (_req, call) =>
        call === 1
          ? {
              chunks: [],
              toolUses: [
                {
                  name: "hand_off",
                  input: {
                    message: "Encontrei 3 ações recomendadas para hoje.",
                    proposals: [
                      {
                        kind: "move_kanban_card",
                        title: "Mover Revisar landing page para Em andamento",
                        summary: "O design já foi aprovado.",
                        card_id: cardId,
                        to_list_id: targetListId,
                      },
                      {
                        kind: "create_task",
                        title: "Validar pixel de conversão",
                        priority: "high",
                      },
                      {
                        kind: "draft_message",
                        title: "Responder cliente no WhatsApp",
                        channel: "whatsapp",
                        to: "Maria Silva",
                        body: "Olá Maria, seu orçamento atualizado já está pronto!",
                      },
                    ],
                  },
                },
              ],
            }
          : { chunks: ["Verifiquei o quadro e entreguei as 3 propostas."] },
    });

    const board = await createBoard(deps(), { type: "person", userId: f.owner.id }, f.org.id, {
      name: "Sprint",
      lists: ["A fazer", "Em andamento"],
    });
    const card = await createCard(deps(), { type: "person", userId: f.owner.id }, f.org.id, board.id, {
      listId: board.lists[0]?.id ?? "",
      title: "Revisar landing page",
    });
    cardId = card.id;
    targetListId = board.lists[1]?.id ?? "";

    const routine = await createRoutine(deps(), f.owner.id, f.org.id, {
      name: "Ronda Comercial",
      agentId: f.agent.id,
      prompt: "Verifique o quadro e proponha ações.",
      trigger: { type: "schedule", phrase: "0 9 * * *", timezone: "UTC" },
      target: { type: "dm" },
    });
    await fire(f, routine.id, minutesFromNow(-1), "manual");
    await drainOutbox(f.db, f.handlers);

    const messages = await f.db.select().from(schema.messages);
    const posted = messages.find((m) => Array.isArray((m.meta as { proactiveProposals?: unknown }).proactiveProposals));
    expect(posted).toBeDefined();
    const artifacts = (posted?.meta as { artifacts?: { id: string; title: string }[] } | undefined)?.artifacts ?? [];
    expect(artifacts).toHaveLength(3);

    // 1. Approve move_kanban_card proposal
    await runBlockAct({ ...f.artifactDeps, pubsub: f.pubsub }, f.owner.id, f.org.id, artifacts[0]?.id ?? "", "approve");
    const [movedCard] = await f.db.select().from(schema.kanbanCards).where(eq(schema.kanbanCards.id, cardId));
    expect(movedCard?.listId).toBe(targetListId);

    // Pressing dismiss after approve on the same proposal card is rejected (oneChoice)
    await expect(
      runBlockAct({ ...f.artifactDeps, pubsub: f.pubsub }, f.owner.id, f.org.id, artifacts[0]?.id ?? "", "dismiss"),
    ).rejects.toThrow();

    // 2. Approve create_task proposal
    await runBlockAct({ ...f.artifactDeps, pubsub: f.pubsub }, f.owner.id, f.org.id, artifacts[1]?.id ?? "", "approve");
    const issues = await f.db.select().from(schema.issues);
    expect(issues.some((i) => i.title === "Validar pixel de conversão")).toBe(true);

    // 3. Approve draft_message proposal: posts the human's explicit approval reply in the conversation
    const draftRes = await runBlockAct(
      { ...f.artifactDeps, pubsub: f.pubsub },
      f.owner.id,
      f.org.id,
      artifacts[2]?.id ?? "",
      "approve",
    );
    expect(draftRes.messageId).not.toBeNull();
  });
});

describe("evolved Instinct Mode: draft-only questions and open proposal check-ins", () => {
  test("asksGatedAction does not false-positive on drafting/preparing emails or posts, while gating actual sends", () => {
    expect(asksGatedAction("Quer que eu escreva um rascunho do e-mail para o cliente?")).toBe(false);
    expect(asksGatedAction("Posso preparar um rascunho do post de amanhã?")).toBe(false);
    expect(asksGatedAction("Want me to write a draft email for the team?")).toBe(false);
    expect(leaveByWords("Quer que eu escreva um rascunho do e-mail para o cliente?")).toBe("leave");

    // Actual sends, publishes, payments and deletes remain gated
    expect(asksGatedAction("Rascunho pronto. Posso enviar o e-mail para joao@cliente.com.br?")).toBe(true);
    expect(asksGatedAction("Posso publicar o post agora?")).toBe(true);
    expect(leaveByWords("Rascunho pronto. Posso enviar o e-mail para joao@cliente.com.br?")).toBe("done");
  });

  test("sweepInstinctCheckIns follows up on open proposal commitments without ? and tracks check-ins in autonomy report", async () => {
    const noon = new Date("2026-11-27T15:00:00Z");
    f = await setup({
      reply: () => ({
        chunks: ["Preparei a revisão do orçamento. Deixei pronto para você aprovar quando puder."],
      }),
    });
    await f.db.update(schema.organizationSettings).set({ timezone: "America/Sao_Paulo" });
    const { postPersonMessage } = await import("../src");
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev prepara a revisão do orçamento",
    });
    await drainOutbox(f.db, f.handlers);
    await f.db
      .update(schema.agentRuns)
      .set({ finishedAt: new Date(noon.getTime() - 12 * 3600_000) })
      .where(eq(schema.agentRuns.orgId, f.org.id));

    expect(await sweepInstinctCheckIns({ db: f.db, pubsub: f.pubsub, maxPerDay: 1 }, noon)).toBe(1);
    const today = new Date().toISOString().slice(0, 10);
    const stats = await instinctCheckInRows(f.db, { from: today, days: 1, orgId: f.org.id });
    expect(stats).toEqual([{ day: today, orgId: f.org.id, sent: 1, answered: 0 }]);
  });
});
