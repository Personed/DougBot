import { afterEach, describe, expect, test } from "bun:test";
import { createFakeApprovalPortal, type PortalItem, type PortalStatus } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  backfillPortalTaskStatuses,
  cardReviews,
  commentIssue,
  createIssue,
  derivePortalTaskTransition,
  type IssueStatus,
  isCreationIssueStatus,
  isCreationPortalWork,
  isFinalDeliverableFilename,
  listIssueActivity,
  MANUAL_OVERRIDE_GRACE_MS,
  myPortalWork,
  openTasksBrief,
  PORTAL_POST_STATUS_STATUS,
  PORTAL_STAGE_STATUS,
  type PortalColumn,
  portalTaskOf,
  REVIEW_STAGE_STATUS,
  syncPortalTaskForItem,
  syncPortalTasks,
  syncTaskForReviewEvent,
  teamAgenda,
  teamStatus,
  updateIssue,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

const { artifacts, auditLog, issues, videoReviews } = schema;

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const item = (over: Partial<PortalItem> = {}): PortalItem => ({
  client: "acme",
  id: "p1",
  title: "Reel de lançamento",
  type: "reel",
  status: "sent",
  scheduledFor: null,
  publishedAt: null,
  createdAt: null,
  updatedAt: null,
  editor: null,
  caption: "",
  files: 1,
  video: true,
  version: 1,
  missing: [],
  released: false,
  lastNote: null,
  postUrl: null,
  link: "https://portal.example/p1",
  ...over,
});

describe("portal-task-sync pure mapping and safety rules", () => {
  test.each<[PortalColumn, IssueStatus]>([
    ["todo", "todo"],
    ["doing", "in_progress"],
    ["approval", "in_review"],
    ["adjusting", "in_progress"],
    ["approved", "in_review"],
    ["scheduled", "in_review"],
    ["posted", "done"],
  ])("PORTAL_STAGE_STATUS[%s] -> %s", (stage, expected) => {
    expect(PORTAL_STAGE_STATUS[stage]).toBe(expected);
  });

  test.each<[PortalStatus, IssueStatus]>([
    ["sent", "in_review"],
    ["seen", "in_review"],
    ["adjusted", "in_review"],
    ["adjust_requested", "in_progress"],
    ["adjusting", "in_progress"],
    ["approved", "in_review"],
    ["scheduled", "in_review"],
    ["published", "done"],
  ])("PORTAL_POST_STATUS_STATUS[%s] -> %s", (postStatus, expected) => {
    expect(PORTAL_POST_STATUS_STATUS[postStatus]).toBe(expected);
  });

  test("REVIEW_STAGE_STATUS maps internal team review states", () => {
    expect(REVIEW_STAGE_STATUS).toEqual({
      in_review: "in_review",
      changes: "in_progress",
      approved: "in_review",
    });
  });

  test("idempotent when already in target status", () => {
    const res = derivePortalTaskTransition({
      currentStatus: "in_review",
      trigger: { kind: "portal_stage", stage: "approval", postStatus: "sent" },
    });
    expect(res).toMatchObject({
      changed: false,
      nextStatus: "in_review",
      skipped: "already_in_status",
      reason: "portal_sent_for_approval",
    });
  });

  test("distinguishes initial send vs new version after adjustment", () => {
    const first = derivePortalTaskTransition({
      currentStatus: "in_progress",
      trigger: { kind: "portal_stage", stage: "approval", fromStage: "doing", postStatus: "sent" },
    });
    expect(first).toMatchObject({ changed: true, nextStatus: "in_review", reason: "portal_sent_for_approval" });

    const revised = derivePortalTaskTransition({
      currentStatus: "in_progress",
      trigger: { kind: "portal_stage", stage: "approval", fromStage: "adjusting", postStatus: "adjusted" },
    });
    expect(revised).toMatchObject({ changed: true, nextStatus: "in_review", reason: "portal_new_version_sent" });
  });

  test("never moves backwards from done except explicit adjusting or review changes", () => {
    expect(
      derivePortalTaskTransition({
        currentStatus: "done",
        trigger: { kind: "portal_stage", stage: "approval", postStatus: "sent" },
      }),
    ).toMatchObject({ changed: false, nextStatus: "done", skipped: "protected_done" });

    expect(
      derivePortalTaskTransition({
        currentStatus: "done",
        trigger: { kind: "portal_stage", stage: "scheduled", postStatus: "scheduled" },
      }),
    ).toMatchObject({ changed: false, nextStatus: "done", skipped: "protected_done" });

    expect(
      derivePortalTaskTransition({
        currentStatus: "done",
        trigger: { kind: "final_deliverable" },
      }),
    ).toMatchObject({ changed: false, nextStatus: "done", skipped: "protected_done" });

    // Explicit client adjustment or review changes reopens done -> in_progress.
    expect(
      derivePortalTaskTransition({
        currentStatus: "done",
        trigger: { kind: "portal_stage", stage: "adjusting", postStatus: "adjust_requested" },
      }),
    ).toMatchObject({ changed: true, nextStatus: "in_progress", reason: "portal_client_adjust_requested" });

    expect(
      derivePortalTaskTransition({
        currentStatus: "done",
        trigger: { kind: "team_review", reviewStatus: "changes" },
      }),
    ).toMatchObject({ changed: true, nextStatus: "in_progress", reason: "review_changes_requested" });
  });

  test("never touches canceled except when unshelving from client materials", () => {
    expect(
      derivePortalTaskTransition({
        currentStatus: "canceled",
        trigger: { kind: "portal_stage", stage: "approval", postStatus: "sent" },
      }),
    ).toMatchObject({ changed: false, nextStatus: "canceled", skipped: "protected_canceled" });

    expect(
      derivePortalTaskTransition({
        currentStatus: "canceled",
        trigger: { kind: "portal_stage", stage: "todo", unshelved: true },
      }),
    ).toMatchObject({ changed: true, nextStatus: "todo", reason: "portal_card_unshelved" });
  });

  test("manual-override grace window skips older/undated auto-moves and applies strictly newer events", () => {
    const now = 1_750_000_000_000;
    const manualAt = now - 2 * 60_000; // 2 min ago (< 10 min grace)

    // Undated poll/backfill within grace window -> skipped.
    expect(
      derivePortalTaskTransition({
        currentStatus: "in_progress",
        trigger: { kind: "portal_stage", stage: "approval", postStatus: "sent" },
        nowMs: now,
        lastManualStatusChangeAtMs: manualAt,
        eventAtMs: null,
      }),
    ).toMatchObject({ changed: false, nextStatus: "in_progress", skipped: "manual_override_active" });

    // Older event before the manual change -> skipped.
    expect(
      derivePortalTaskTransition({
        currentStatus: "in_progress",
        trigger: { kind: "portal_stage", stage: "approval", postStatus: "sent" },
        nowMs: now,
        lastManualStatusChangeAtMs: manualAt,
        eventAtMs: manualAt - 30_000,
      }),
    ).toMatchObject({ changed: false, nextStatus: "in_progress", skipped: "manual_override_active" });

    // Brand-new event strictly after the manual change -> applies!
    expect(
      derivePortalTaskTransition({
        currentStatus: "in_progress",
        trigger: { kind: "portal_stage", stage: "posted", postStatus: "published" },
        nowMs: now,
        lastManualStatusChangeAtMs: manualAt,
        eventAtMs: manualAt + 10_000,
      }),
    ).toMatchObject({ changed: true, nextStatus: "done", reason: "portal_published" });

    // After the grace window expires -> applies even without an event timestamp.
    expect(
      derivePortalTaskTransition({
        currentStatus: "in_progress",
        trigger: { kind: "portal_stage", stage: "approval", postStatus: "sent" },
        nowMs: manualAt + MANUAL_OVERRIDE_GRACE_MS + 1000,
        lastManualStatusChangeAtMs: manualAt,
        eventAtMs: null,
      }),
    ).toMatchObject({ changed: true, nextStatus: "in_review", reason: "portal_sent_for_approval" });
  });

  test("final deliverable filename matcher catches final files and ignores unrelated files", () => {
    for (const yes of [
      "reel-lancamento-final.mp4",
      "Carrossel_Versão_Final.pdf",
      "video_v2_final.mov",
      "entrega final.mp4",
      "final.mp4",
      "spot-master.mov",
      "arte-finalizada.png",
      "POST_FINAL_V3.jpg",
    ]) {
      expect({ yes, match: isFinalDeliverableFilename(yes) }).toEqual({ yes, match: true });
    }
    for (const no of [
      "briefing.pdf",
      "referencia.png",
      "rascunho-v1.mp4",
      "semifinal.mp4",
      "financeiro.pdf",
      "screenshot-01.png",
      "",
    ]) {
      expect({ no, match: isFinalDeliverableFilename(no) }).toEqual({ no, match: false });
    }
  });

  test("creation-work predicates exclude in_review/approved/scheduled/posted", () => {
    expect(isCreationIssueStatus("todo")).toBe(true);
    expect(isCreationIssueStatus("in_progress")).toBe(true);
    expect(isCreationIssueStatus("in_review")).toBe(false);
    expect(isCreationIssueStatus("done")).toBe(false);
    expect(isCreationIssueStatus("canceled")).toBe(false);

    expect(isCreationPortalWork("todo", null)).toBe(true);
    expect(isCreationPortalWork("doing", null)).toBe(true);
    expect(isCreationPortalWork("adjusting", null)).toBe(true);
    expect(isCreationPortalWork("doing", "changes")).toBe(true);
    expect(isCreationPortalWork("doing", "in_review")).toBe(false);
    expect(isCreationPortalWork("approved", "approved")).toBe(false);
    expect(isCreationPortalWork("approval", null)).toBe(false);
    expect(isCreationPortalWork("scheduled", null)).toBe(false);
    expect(isCreationPortalWork("posted", null)).toBe(false);
  });
});

describe("portal-task-sync integration: lifecycle, activity, audit, final files, backfill, daily views", () => {
  test("full portal lifecycle records auto issue_activity and org-scoped audit_log and closes only on published", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const post = item({ createdAt: new Date().toISOString() });
    const portal = createFakeApprovalPortal({ items: [post] });
    const card = await portal.createCard("acme", { title: "Reel campanha", members: [f.owner.id] });
    await syncPortalTasks(deps, portal, f.org.id);
    const task = await portalTaskOf(f.db, f.org.id, card.id);
    if (!task) throw new Error("expected task");
    expect(task.status).toBe("todo");

    // Sent for client approval -> in_review
    await portal.updateCard(card.id, { item: post.id });
    await syncPortalTaskForItem(deps, portal, f.org.id, { client: "acme", itemId: post.id });
    expect((await portalTaskOf(f.db, f.org.id, card.id))?.status).toBe("in_review");

    // Client asks for changes -> in_progress (work to do again)
    post.status = "adjust_requested";
    await syncPortalTaskForItem(deps, portal, f.org.id, { client: "acme", itemId: post.id });
    expect((await portalTaskOf(f.db, f.org.id, card.id))?.status).toBe("in_progress");

    // New version sent -> in_review (portal_new_version_sent)
    post.status = "adjusted";
    await syncPortalTaskForItem(deps, portal, f.org.id, { client: "acme", itemId: post.id });
    expect((await portalTaskOf(f.db, f.org.id, card.id))?.status).toBe("in_review");

    // Approved -> stays in_review (not to-do, open for scheduling)
    post.status = "approved";
    await syncPortalTaskForItem(deps, portal, f.org.id, { client: "acme", itemId: post.id });
    expect((await portalTaskOf(f.db, f.org.id, card.id))?.status).toBe("in_review");

    // Scheduled -> stays in_review (not to-do, only closes when published)
    post.status = "scheduled";
    await syncPortalTaskForItem(deps, portal, f.org.id, { client: "acme", itemId: post.id });
    expect((await portalTaskOf(f.db, f.org.id, card.id))?.status).toBe("in_review");

    // Published -> done (closed)
    post.status = "published";
    await syncPortalTaskForItem(deps, portal, f.org.id, { client: "acme", itemId: post.id });
    expect((await portalTaskOf(f.db, f.org.id, card.id))?.status).toBe("done");

    // Verify activity trail has auto: true and localized reason codes
    const activity = await listIssueActivity(f.db, { type: "person", userId: f.owner.id }, f.org.id, task.id);
    const autoMoves = activity.filter((a) => a.event === "status_changed" && a.auto === true);
    expect(autoMoves.map((a) => [a.textCode, a.textParams?.status, a.textParams?.reason])).toEqual([
      ["status_changed_auto", "in_review", "portal_sent_for_approval"],
      ["status_changed_auto", "in_progress", "portal_client_adjust_requested"],
      ["status_changed_auto", "in_review", "portal_new_version_sent"],
      ["status_changed_auto", "done", "portal_published"],
    ]);

    // Verify org-scoped audit_log entries exist for each automatic status move
    const audits = await f.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.orgId, f.org.id), eq(auditLog.action, "issue.status_auto_changed")));
    expect(audits).toHaveLength(4);
    expect(audits.map((a) => (a.details as { reason?: string }).reason)).toEqual([
      "portal_sent_for_approval",
      "portal_client_adjust_requested",
      "portal_new_version_sent",
      "portal_published",
    ]);
  });

  test("attaching a final deliverable file by assignee moves creation task to in_review automatically", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const editor = await addMember(f.db, f.org.id, "member", "Diego");
    const other = await addMember(f.db, f.org.id, "member", "Bia");

    const task = await createIssue(deps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Editar reel produto",
      assignees: [{ type: "person", id: editor.id }],
    });

    const makeFile = async (title: string, byUserId: string) => {
      const [file] = await f.db
        .insert(artifacts)
        .values({
          orgId: f.org.id,
          kind: "file",
          title,
          createdByType: "person",
          createdById: byUserId,
          updatedByType: "person",
          updatedById: byUserId,
        })
        .returning();
      if (!file) throw new Error("no file");
      return file;
    };

    // A reference file by assignee does NOT move status
    const refFile = await makeFile("briefing.pdf", editor.id);
    await commentIssue(deps, { type: "person", userId: editor.id }, f.org.id, task.id, "Lendo o briefing", {
      attachmentIds: [refFile.id],
    });
    expect((await f.db.select().from(issues).where(eq(issues.id, task.id)))[0]?.status).toBe("todo");

    // A final-named file by someone NOT assigned does NOT move status
    const otherFinal = await makeFile("video-final.mp4", other.id);
    await commentIssue(deps, { type: "person", userId: other.id }, f.org.id, task.id, "Referência", {
      attachmentIds: [otherFinal.id],
    });
    expect((await f.db.select().from(issues).where(eq(issues.id, task.id)))[0]?.status).toBe("todo");

    // Final file attached by the assignee moves task to in_review automatically!
    const finalFile = await makeFile("reel-produto-versao-final.mp4", editor.id);
    await commentIssue(deps, { type: "person", userId: editor.id }, f.org.id, task.id, "Entregue!", {
      attachmentIds: [finalFile.id],
    });
    expect((await f.db.select().from(issues).where(eq(issues.id, task.id)))[0]?.status).toBe("in_review");

    // Explicit `final: true` flag works regardless of filename
    const task2 = await createIssue(deps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Arte capa",
      assignees: [{ type: "person", id: editor.id }],
    });
    const plainExport = await makeFile("export-01.png", editor.id);
    await commentIssue(deps, { type: "person", userId: editor.id }, f.org.id, task2.id, "Pronta", {
      attachmentIds: [plainExport.id],
      final: true,
    });
    expect((await f.db.select().from(issues).where(eq(issues.id, task2.id)))[0]?.status).toBe("in_review");
  });

  test("review event hook moves linked task to in_review on submit and back to in_progress on changes", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const task = await createIssue(deps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Vídeo institucional",
      assignees: [{ type: "person", id: f.owner.id }],
    });
    const [rev] = await f.db
      .insert(videoReviews)
      .values({
        orgId: f.org.id,
        channelId: f.general.id,
        taskId: task.id,
        title: task.title,
        status: "in_review",
      })
      .returning();
    if (!rev) throw new Error("no review");

    await syncTaskForReviewEvent(deps, f.org.id, rev, { kind: "team_review", reviewStatus: "in_review" });
    expect((await f.db.select().from(issues).where(eq(issues.id, task.id)))[0]?.status).toBe("in_review");

    await syncTaskForReviewEvent(deps, f.org.id, rev, { kind: "team_review", reviewStatus: "changes" });
    expect((await f.db.select().from(issues).where(eq(issues.id, task.id)))[0]?.status).toBe("in_progress");
  });

  test("backfill logs dry-run counts, applies safely, protects done and recent manual overrides, and is idempotent", async () => {
    f = await setup();
    const logs: { msg: string; details?: Record<string, unknown> }[] = [];
    const deps = {
      db: f.db,
      pubsub: f.pubsub,
      log: {
        info: (msg: string, details?: Record<string, unknown>) => logs.push({ msg, details }),
        warn: () => {},
      },
    };
    const nowIso = new Date().toISOString();
    const pSent = item({ id: "p-sent", status: "sent", createdAt: nowIso });
    const pPub = item({ id: "p-pub", status: "published", createdAt: nowIso });
    const pManual = item({ id: "p-manual", status: "sent", createdAt: nowIso });
    const pDone = item({ id: "p-done", status: "approved", createdAt: nowIso });
    const portal = createFakeApprovalPortal({ items: [pSent, pPub, pManual, pDone] });

    const cSent = await portal.createCard("acme", { title: "Em aprovação" });
    const cPub = await portal.createCard("acme", { title: "Já publicado" });
    const cManual = await portal.createCard("acme", { title: "Movido manualmente" });
    const cDone = await portal.createCard("acme", { title: "Já concluído" });
    await syncPortalTasks(deps, portal, f.org.id);

    const tManual = await portalTaskOf(f.db, f.org.id, cManual.id);
    const tDone = await portalTaskOf(f.db, f.org.id, cDone.id);
    if (!tManual || !tDone) throw new Error("missing tasks");

    // Simulate legacy workspace drift: portal moved ahead while tasks stayed out of sync
    await portal.updateCard(cSent.id, { item: pSent.id });
    await portal.updateCard(cPub.id, { item: pPub.id });
    await portal.updateCard(cManual.id, { item: pManual.id });
    await portal.updateCard(cDone.id, { item: pDone.id });

    // Owner manually set tManual to in_progress just now, and tDone is already done
    await updateIssue(deps, { type: "person", userId: f.owner.id }, f.org.id, tManual.id, { status: "in_progress" });
    await updateIssue(deps, { type: "person", userId: f.owner.id }, f.org.id, tDone.id, { status: "done" });

    // 1. Dry-run reports exact counts without modifying tasks
    const dry = await backfillPortalTaskStatuses(deps, portal, f.org.id, { dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(dry.scanned).toBe(4);
    expect(dry.wouldChange).toBe(2);
    expect(dry.changed).toBe(0);
    expect(dry.skipped).toMatchObject({ manual_override_active: 1, protected_done: 1 });
    expect((await portalTaskOf(f.db, f.org.id, cSent.id))?.status).toBe("todo");

    // 2. Apply updates the 2 drifted tasks and preserves manual & done
    const applied = await backfillPortalTaskStatuses(deps, portal, f.org.id, { dryRun: false });
    expect(applied.wouldChange).toBe(2);
    expect(applied.changed).toBe(2);
    expect((await portalTaskOf(f.db, f.org.id, cSent.id))?.status).toBe("in_review");
    expect((await portalTaskOf(f.db, f.org.id, cPub.id))?.status).toBe("done");
    expect((await portalTaskOf(f.db, f.org.id, cManual.id))?.status).toBe("in_progress");
    expect((await portalTaskOf(f.db, f.org.id, cDone.id))?.status).toBe("done");
    expect(logs.some((l) => l.msg.includes("dry-run"))).toBe(true);
    expect(logs.some((l) => l.msg.includes("applied"))).toBe(true);

    // 3. Idempotent: second run changes nothing
    const again = await backfillPortalTaskStatuses(deps, portal, f.org.id, { dryRun: false });
    expect(again.wouldChange).toBe(0);
    expect(again.changed).toBe(0);
  });

  test("daily work views (teamAgenda, openTasksBrief, myPortalWork, teamStatus) separate in_review from creation work", async () => {
    f = await setup();
    const deps = { db: f.db, pubsub: f.pubsub };
    const editor = await addMember(f.db, f.org.id, "member", "Diego");
    const today = "2026-11-18";

    const createTask = await createIssue(deps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Criar novo carrossel",
      assignees: [{ type: "person", id: editor.id }],
      dueDate: today,
    });
    const reviewTask = await createIssue(deps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Vídeo já enviado ao cliente",
      assignees: [{ type: "person", id: editor.id }],
      dueDate: today,
    });
    await updateIssue(deps, { type: "person", userId: f.owner.id }, f.org.id, reviewTask.id, { status: "in_review" });

    // teamAgenda puts only creation work in `tasks`, and `in_review` in `inReview`
    const agenda = await teamAgenda(f.db, f.owner.id, f.org.id, { from: today, days: 7 });
    expect(agenda.tasks.map((t) => t.id)).toEqual([createTask.id]);
    expect(agenda.inReview.map((t) => t.id)).toEqual([reviewTask.id]);

    // openTasksBrief separates agent's creation work from in_review
    const agentTodo = await createIssue(deps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Escrever copy",
      assignees: [{ type: "agent", id: f.agent.id }],
    });
    const agentReview = await createIssue(deps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Copy em aprovação",
      assignees: [{ type: "agent", id: f.agent.id }],
    });
    await updateIssue(deps, { type: "person", userId: f.owner.id }, f.org.id, agentReview.id, { status: "in_review" });

    const brief = (await openTasksBrief(f.db, f.org.id, f.agent.id, f.general.id, true)) ?? "";
    expect(brief).toContain("# Your open tasks");
    expect(brief).toContain(`#${agentTodo.number} Escrever copy`);
    expect(brief).toContain("# Already in review (not to-do)");
    expect(brief).toContain(`#${agentReview.number} Copy em aprovação`);
    const openSection = brief.split("# Already in review")[0] ?? "";
    expect(openSection).not.toContain("Copy em aprovação");

    // teamStatus keeps in_review out of Open tasks and Stuck for hours
    const status = await teamStatus(f.db, f.org.id, f.owner.id);
    const openPart = status.split("In review, already made")[0] ?? "";
    expect(openPart).toContain("Criar novo carrossel");
    expect(openPart).not.toContain("Vídeo já enviado ao cliente");
    expect(status).toContain("In review, already made");
    expect(status).toContain("Vídeo já enviado ao cliente");

    // myPortalWork excludes cards in internal Review (`in_review`) from today/next/late buckets
    const portal = createFakeApprovalPortal();
    const cardMake = await portal.createCard("acme", { title: "Criar hoje", produceOn: today, members: [editor.id] });
    const cardReview = await portal.createCard("acme", {
      title: "Em revisão interna",
      produceOn: today,
      members: [editor.id],
    });
    await syncPortalTasks(deps, portal, f.org.id);
    const revTask = await portalTaskOf(f.db, f.org.id, cardReview.id);
    await f.db.insert(videoReviews).values({
      orgId: f.org.id,
      channelId: f.general.id,
      taskId: revTask?.id ?? null,
      portalCard: cardReview.id,
      title: cardReview.title,
      status: "in_review",
    });

    const work = await myPortalWork(portal, editor.id, new Date("2026-11-18T15:00:00Z"), "America/Sao_Paulo", (cards) =>
      cardReviews(f.db, f.org.id, cards),
    );
    expect(work.today_.map((c) => c.id)).toEqual([cardMake.id]);
    expect(work.inReview.map((c) => c.id)).toEqual([cardReview.id]);
  });
});
