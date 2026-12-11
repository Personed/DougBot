import { afterEach, describe, expect, test } from "bun:test";
import { type ApprovalPortal, createFakeApprovalPortal, type PortalCard } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  addChannelMember,
  createAgent,
  createArtifactToolSource,
  createChannel,
  createEmbeddedApprovalPortal,
  createFileArtifact,
  createIssue,
  createIssueToolSource,
  createKanbanToolSource,
  createPortalToolSource,
  createSandboxToolSource,
  createToolGateway,
  deleteArtifact,
  ensureRightHand,
  getArtifact,
  grantScopes,
  insertMessage,
  listArtifacts,
  NEW_AGENT_DEFAULTS,
  openPersonAgentDm,
  openTaskConversation,
  PORTAL_BOARD_TOOL,
  PORTAL_CARD_TOOL,
  PORTAL_WORK_TOOL,
  portalTaskOf,
  RIGHT_HAND,
  safeDeleteCard,
  setAgentComputerTarget,
  setPortalCardFiles,
  storedFileOfArtifact,
  syncPortalTasks,
  type ToolContext,
  type ToolSource,
  updateIssue,
  withoutFinance,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { connectedComputer } from "./machine-fixtures";

/**
 * Every team agent (ROSA, CHESS, SONY, Doug...) can inspect portal cards (active, sent, done, archived or deleted)
 * and workspace tasks, see all their attachments (card files, review files, task attachments, task conversation files),
 * and read/download/share those attachments — while private tasks, private DMs/channels and finance cards stay private.
 */

let f: Fixture;
afterEach(async () => {
  setPortalCardFiles(null);
  await f?.machineHub?.stop();
  await f?.close();
});

const VIDEO_BYTES = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);

/**
 * The files the portal's live cards carry, read as the server reads them at boot (`portalCardFilesOf` in
 * `apps/server/src/start.ts`, tested there): the agents' view of the portal, so never a client's finance.
 */
const livePortalFiles = (agentsPortal: ApprovalPortal) =>
  setPortalCardFiles(async () => new Set((await agentsPortal.cards()).flatMap((card) => card.files.map((x) => x.id))));

async function makeAgent(name: string, handle: string) {
  const agent = await createAgent(f.db, f.owner.id, f.org.id, { name, handle }, NEW_AGENT_DEFAULTS);
  await grantScopes(f.db, f.org.id, agent.id, [
    { connectionId: null, scope: "drive:read" },
    { connectionId: null, scope: "drive:write" },
    { connectionId: null, scope: "issues:read" },
    { connectionId: null, scope: "issues:write" },
    { connectionId: null, scope: "sandbox:run" },
  ]);
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: agent.id }).catch(() => {});
  return agent;
}

async function runCtx(
  agentId: string,
  channelId: string,
  personId: string | null,
  body = "confere o anexo do cartão",
  background = false,
): Promise<ToolContext> {
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    author: personId
      ? { type: "person", userId: personId }
      : { type: "agent", agentId, runId: null, hop: 1, stretchId: null },
    body,
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId,
      channelId,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      status: "running",
      background,
    })
    .returning();
  if (!run) throw new Error("no run");
  return {
    db: f.db,
    orgId: f.org.id,
    agentId,
    runId: run.id,
    channelId,
    threadRootId: trigger.id,
    triggerMessageId: trigger.id,
    background,
  };
}

async function invoke(sources: ToolSource[], ctx: ToolContext, name: string, input: Record<string, unknown>) {
  const res = await createToolGateway({ sources }).invoke(ctx, {
    toolUseId: `tu_${crypto.randomUUID()}`,
    name,
    input,
  });
  if (res.type !== "result") throw new Error(`unexpected ${res.type}`);
  return res.output;
}

async function uploadVideoToTask(userId: string, taskId: string, filename = "Tour Visita.mp4") {
  const conv = await openTaskConversation(f.db, { type: "person", userId }, f.org.id, taskId);
  return createFileArtifact(f.artifactDeps, { type: "person", userId }, f.org.id, {
    title: filename,
    name: filename,
    bytes: VIDEO_BYTES,
    contentType: "video/mp4",
    channelId: conv.channelId,
    threadId: conv.rootId,
  });
}

describe("portal card and task attachments readable by every team agent", () => {
  test("ROSA and CHESS read and download a video attachment from an active and sent portal card and its task", async () => {
    f = await setup({ rightHand: true });
    const rosa = await makeAgent("ROSA", "rosa");
    const chess = await makeAgent("CHESS", "chess");
    const diego = await addMember(f.db, f.org.id, "member", "Diego");
    const editor = await addMember(f.db, f.org.id, "member", "Marina");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: diego.id }).catch(() => {});
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: editor.id }).catch(() => {});

    const portal = createFakeApprovalPortal();
    const agentsPortal = withoutFinance(portal);
    livePortalFiles(agentsPortal);
    const artifactDeps = { ...f.artifactDeps, portal: agentsPortal };
    const sources = [
      createArtifactToolSource(artifactDeps),
      createIssueToolSource(artifactDeps),
      createPortalToolSource({ portal: agentsPortal, artifacts: artifactDeps, here: async () => true }),
    ];

    const week = await portal.createList("aurora", "SEMANA 24/11 a 30/11");
    const card = await portal.createCard("aurora", {
      title: "Tour virtual Casa Ipê",
      type: "reel",
      caption: "Casa Ipê, room by room.",
      list: week.id,
      members: [diego.id],
    });
    await syncPortalTasks({ db: f.db, pubsub: f.pubsub }, portal, f.org.id);
    const task = await portalTaskOf(f.db, f.org.id, card.id);
    if (!task) throw new Error("portal task not synced");

    // Diego uploads the final video in the task's own conversation and creates a video review.
    const video = await uploadVideoToTask(diego.id, task.id, "Tour Visita.mp4");
    const conv = await openTaskConversation(f.db, { type: "person", userId: diego.id }, f.org.id, task.id);
    const [review] = await f.db
      .insert(schema.videoReviews)
      .values({
        orgId: f.org.id,
        senderUserId: diego.id,
        taskId: task.id,
        channelId: conv.channelId,
        threadId: conv.rootId,
        title: "Tour virtual Casa Ipê",
        client: "aurora",
        portalClient: "aurora",
        portalCard: card.id,
        status: "approved",
        version: 1,
      })
      .returning();
    if (!review) throw new Error("review not created");
    await f.db.insert(schema.videoReviewVersions).values({
      orgId: f.org.id,
      reviewId: review.id,
      version: 1,
      artifactId: video.id,
    });
    await portal.updateCard(card.id, { files: [{ id: video.id, name: "Tour Visita.mp4" }] });

    // Card is sent to the approval portal (becomes item up-...) — portal_board used to hide it!
    const up = await portal.upload("capa.png", new Uint8Array([137, 80, 78, 71]));
    const job = await portal.send({
      client: "aurora",
      type: "image",
      files: [up],
      title: "AURORA · Capa do reel Tour virtual · Casa Ipê",
      card: card.id,
    });
    const itemId = job.item ?? "";
    expect(itemId).toBeTruthy();

    // Test both ROSA (with non-admin requester) and CHESS (with NO person behind the run — e.g. routine / agent DM).
    for (const [agent, requester] of [
      [rosa, editor.id],
      [chess, null],
    ] as const) {
      const ctx = await runCtx(agent.id, f.general.id, requester);

      // 1. Open the sent portal card directly by card id via portal_board, portal_work and portal_card.
      const byBoard = await invoke(sources, ctx, PORTAL_BOARD_TOOL, { card: card.id });
      expect(byBoard.isError).toBeFalsy();
      expect(byBoard.content).toContain("Tour virtual Casa Ipê");
      expect(byBoard.content).toContain("Tour Visita.mp4");
      expect(byBoard.content).toContain(video.id);

      const byWork = await invoke(sources, ctx, PORTAL_WORK_TOOL, { card: card.id });
      expect(byWork.isError).toBeFalsy();
      expect(byWork.content).toContain(video.id);

      if (requester !== null) {
        const byCardTool = await invoke(sources, ctx, PORTAL_CARD_TOOL, { action: "read", card: card.id });
        expect(byCardTool.isError).toBeFalsy();
        expect(byCardTool.content).toContain(video.id);
      }

      // Also resolve the card by its portal item id.
      const byItem = await invoke(sources, ctx, PORTAL_BOARD_TOOL, { card: itemId });
      expect(byItem.isError).toBeFalsy();
      expect(byItem.content).toContain(card.id);
      expect(byItem.content).toContain(video.id);

      // Board overview for the client also exposes the card id and attachment artifact id on the sent post.
      const boardList = await invoke(sources, ctx, PORTAL_BOARD_TOOL, { client: "aurora" });
      expect(boardList.isError).toBeFalsy();
      expect(boardList.content).toContain(card.id);
      expect(boardList.content).toContain(video.id);

      // 2. Open the task via list_issues and see the portal card and video attachment id.
      const issueOut = await invoke(sources, ctx, "list_issues", { issue: `#${task.number}` });
      expect(issueOut.isError).toBeFalsy();
      expect(issueOut.content).toContain(card.id);
      expect(issueOut.content).toContain("Tour Visita.mp4");
      expect(issueOut.content).toContain(video.id);

      // 3. Read the video artifact via read_artifact.
      const readOut = await invoke(sources, ctx, "read_artifact", { artifact_id: video.id });
      expect(readOut.isError).toBeFalsy();
      expect(readOut.content).toContain("Tour Visita.mp4");

      // 4. Download/import access via storedFileOfArtifact (what import_file and send_for_approval call).
      const stored = await storedFileOfArtifact(
        artifactDeps,
        { type: "agent", agentId: agent.id, channelId: ctx.channelId, runId: ctx.runId },
        f.org.id,
        video.id,
      );
      expect(stored.name).toBe("Tour Visita.mp4");
      expect(stored.size).toBe(VIDEO_BYTES.byteLength);

      // 5. Share the video into the channel without failing or needing a byte copy.
      const shared = await invoke(sources, ctx, "share_artifact", { artifact_id: video.id });
      expect(shared.isError).toBeFalsy();
      expect(shared.content).not.toContain("copy");

      // 6. Find it via list_artifacts.
      const listed = await invoke(sources, ctx, "list_artifacts", { query: "Tour Visita" });
      expect(listed.isError).toBeFalsy();
      expect(listed.content).toContain(video.id);
    }

    // 7. Right hand (@doug) can open this workspace-visible portal task from a public channel (not just DM).
    await ensureRightHand(f.db, f.org.id);
    const [doug] = await f.db
      .select()
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
    if (!doug) throw new Error("no right hand");
    const dougChannelCtx = await runCtx(doug.id, f.general.id, editor.id, "@doug abre a #1");
    const dougIssue = await invoke(sources, dougChannelCtx, "list_issues", { issue: `#${task.number}` });
    expect(dougIssue.isError).toBeFalsy();
    expect(dougIssue.content).toContain("Tour Visita.mp4");
    expect(dougIssue.content).toContain(video.id);
  });

  test("ROSA and CHESS read and download a video attachment even after the portal card is deleted or archived", async () => {
    f = await setup();
    const rosa = await makeAgent("ROSA", "rosa");
    const chess = await makeAgent("CHESS", "chess");
    const diego = await addMember(f.db, f.org.id, "member", "Diego");
    const dm = await openPersonAgentDm(f.db, f.org.id, diego.id, rosa.id);

    const portal = createFakeApprovalPortal();
    const agentsPortal = withoutFinance(portal);
    livePortalFiles(agentsPortal);
    const artifactDeps = { ...f.artifactDeps, portal: agentsPortal };
    const sources = [
      createArtifactToolSource(artifactDeps),
      createIssueToolSource(artifactDeps),
      createPortalToolSource({ portal: agentsPortal, artifacts: artifactDeps, here: async () => true }),
    ];

    // Video uploaded privately by Diego in a DM, then attached to a portal card that gets deleted before sync.
    const videoFromDm = await createFileArtifact(artifactDeps, { type: "person", userId: diego.id }, f.org.id, {
      title: "Reel Deletado.mp4",
      name: "Reel Deletado.mp4",
      bytes: VIDEO_BYTES,
      contentType: "video/mp4",
      channelId: dm.id,
    });
    const cardA = await portal.createCard("aurora", {
      title: "Card apagado via ferramenta",
      type: "reel",
      files: [{ id: videoFromDm.id, name: "Reel Deletado.mp4" }],
    });

    // Delete cardA through portal_card tool (no task was even synced yet!)
    const ownerCtx = await runCtx(rosa.id, f.general.id, f.owner.id, "apaga o card");
    const delOut = await invoke(sources, ownerCtx, PORTAL_CARD_TOOL, { action: "delete", card: cardA.id });
    expect(delOut.isError).toBeFalsy();
    expect((await portal.cards()).find((c: PortalCard) => c.id === cardA.id)).toBeUndefined();

    // CHESS (who was NEVER in Diego's DM and has no person behind the run!) can still read the deleted card and video!
    const chessCtx = await runCtx(chess.id, f.general.id, null);
    const archivedCard = await invoke(sources, chessCtx, PORTAL_BOARD_TOOL, { card: cardA.id });
    expect(archivedCard.isError).toBeFalsy();
    expect(archivedCard.content).toContain("Card apagado via ferramenta");
    expect(archivedCard.content).toContain(videoFromDm.id);

    const readDeleted = await invoke(sources, chessCtx, "read_artifact", { artifact_id: videoFromDm.id });
    expect(readDeleted.isError).toBeFalsy();
    expect(readDeleted.content).toContain("Reel Deletado.mp4");

    const storedDeleted = await storedFileOfArtifact(
      artifactDeps,
      { type: "agent", agentId: chess.id, channelId: chessCtx.channelId, runId: chessCtx.runId },
      f.org.id,
      videoFromDm.id,
    );
    expect(storedDeleted.name).toBe("Reel Deletado.mp4");

    // Second deleted card: deleted directly at the bridge after task sync (only issues.source.synced.card remains!).
    const cardB = await portal.createCard("aurora", {
      title: "Card apagado na ponte",
      type: "reel",
      files: [],
    });
    await syncPortalTasks({ db: f.db, pubsub: f.pubsub }, portal, f.org.id);
    const taskB = await portalTaskOf(f.db, f.org.id, cardB.id);
    if (!taskB) throw new Error("taskB missing");
    const videoB = await uploadVideoToTask(diego.id, taskB.id, "Backup Ponte.mp4");
    await portal.updateCard(cardB.id, { files: [{ id: videoB.id, name: "Backup Ponte.mp4" }] });
    await syncPortalTasks({ db: f.db, pubsub: f.pubsub }, portal, f.org.id);
    await portal.deleteCard(cardB.id);

    const rosaCtx = await runCtx(rosa.id, f.general.id, null);
    const fromSynced = await invoke(sources, rosaCtx, PORTAL_WORK_TOOL, { card: cardB.id });
    expect(fromSynced.isError).toBeFalsy();
    expect(fromSynced.content).toContain("Card apagado na ponte");
    expect(fromSynced.content).toContain(videoB.id);
    expect((await invoke(sources, rosaCtx, "read_artifact", { artifact_id: videoB.id })).isError).toBeFalsy();
  });

  test("privacy holds: finance cards, private tasks, private DMs and trashed files stay refused", async () => {
    f = await setup({ rightHand: true });
    const rosa = await makeAgent("ROSA", "rosa");
    const bob = await addMember(f.db, f.org.id, "member", "Bob");
    const plain = await addMember(f.db, f.org.id, "member", "Clara");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: plain.id }).catch(() => {});

    const portal = createFakeApprovalPortal();
    const agentsPortal = withoutFinance(portal);
    livePortalFiles(agentsPortal);
    const artifactDeps = { ...f.artifactDeps, portal: agentsPortal };
    const sources = [
      createArtifactToolSource(artifactDeps),
      createIssueToolSource(artifactDeps),
      createPortalToolSource({ portal: agentsPortal, artifacts: artifactDeps, here: async () => true }),
    ];

    // 1. Finance card + private file attached ONLY to the finance card.
    const secretChan = await createChannel(f.db, bob.id, f.org.id, { name: "financas-bob", visibility: "private" });
    const financeFile = await createFileArtifact(artifactDeps, { type: "person", userId: bob.id }, f.org.id, {
      title: "fatura-privada.txt",
      name: "fatura-privada.txt",
      bytes: new TextEncoder().encode("Valor sigiloso R$ 99999"),
      contentType: "text/plain",
      channelId: secretChan.id,
    });
    const privateOnlyFile = await createFileArtifact(artifactDeps, { type: "person", userId: bob.id }, f.org.id, {
      title: "so-do-bob.txt",
      name: "so-do-bob.txt",
      bytes: new TextEncoder().encode("Só da conversa privada do Bob"),
      contentType: "text/plain",
      channelId: secretChan.id,
    });
    const financeList = await portal.createList("aurora", "A cobrar", "finance");
    const financeCard = await portal.createCard("aurora", {
      title: "Fatura Novembro",
      list: financeList.id,
      files: [{ id: financeFile.id, name: "fatura-privada.txt" }],
    });

    // 2. Private restricted task with an attachment.
    const privateTask = await createIssue(
      { db: f.db, pubsub: f.pubsub },
      { type: "person", userId: f.owner.id },
      f.org.id,
      {
        title: "Salário confidencial",
        audience: { mode: "people", userIds: [f.owner.id] },
      },
    );
    const privateTaskFile = await createFileArtifact(artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "holerite.txt",
      name: "holerite.txt",
      bytes: new TextEncoder().encode("Segredo folha"),
      contentType: "text/plain",
      channelId: (await openTaskConversation(f.db, { type: "person", userId: f.owner.id }, f.org.id, privateTask.id))
        .channelId,
    });
    await updateIssue(
      { db: f.db, pubsub: f.pubsub },
      { type: "person", userId: f.owner.id },
      f.org.id,
      privateTask.id,
      {
        addFiles: [privateTaskFile.id],
      },
    );

    // 3. Trashed file on a normal portal card still refuses as deleted.
    const normalCard = await portal.createCard("aurora", { title: "Post normal" });
    const trashedFile = await createFileArtifact(artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "apagado.txt",
      name: "apagado.txt",
      bytes: new TextEncoder().encode("lixo"),
      contentType: "text/plain",
      channelId: f.general.id,
    });
    await portal.updateCard(normalCard.id, { files: [{ id: trashedFile.id, name: "apagado.txt" }] });
    await deleteArtifact(artifactDeps, f.owner.id, f.org.id, trashedFile.id);

    const rosaCtx = await runCtx(rosa.id, f.general.id, plain.id);
    // Finance card refused
    expect((await invoke(sources, rosaCtx, PORTAL_BOARD_TOOL, { card: financeCard.id })).isError).toBe(true);
    expect((await invoke(sources, rosaCtx, "read_artifact", { artifact_id: financeFile.id })).isError).toBe(true);
    // Private task file refused
    expect((await invoke(sources, rosaCtx, "read_artifact", { artifact_id: privateTaskFile.id })).isError).toBe(true);
    // Trashed file refused as deleted
    const trashedRead = await invoke(sources, rosaCtx, "read_artifact", { artifact_id: trashedFile.id });
    expect(trashedRead.isError).toBe(true);
    expect(trashedRead.content).toContain("deleted");

    // An agent of the team, in a channel, doesn't open the private task or learn what it holds either.
    const privateOut = await invoke(sources, rosaCtx, "list_issues", { issue: `#${privateTask.number}` });
    expect(privateOut.isError).toBe(true);
    expect(privateOut.content).not.toContain("Salário");
    expect(privateOut.content).not.toContain(privateTaskFile.id);

    // A card of the portal that is NOT finance does open (a file nobody else could read, on a normal card).
    const openCard = await portal.createCard("aurora", {
      title: "Post aberto",
      files: [{ id: privateOnlyFile.id, name: "so-do-bob.txt" }],
    });
    expect(openCard.finance).toBe(false);
    expect((await invoke(sources, rosaCtx, "read_artifact", { artifact_id: privateOnlyFile.id })).isError).toBeFalsy();
  });

  test("embedded portal delete archives the card, regular workspace tasks expose attachments, and get_board_card guides portal ids", async () => {
    f = await setup();
    const rosa = await makeAgent("ROSA", "rosa");
    const chess = await makeAgent("CHESS", "chess");
    const diego = await addMember(f.db, f.org.id, "member", "Diego");
    const dm = await openPersonAgentDm(f.db, f.org.id, diego.id, rosa.id);

    const embedded = createEmbeddedApprovalPortal({
      db: f.db,
      blobs: f.platformBlobs,
      publicUrl: "https://talos.test",
      secret: "test-secret",
    });
    const agentsPortal = withoutFinance(embedded);
    const artifactDeps = { ...f.artifactDeps, portal: agentsPortal };
    const sources = [
      createArtifactToolSource(artifactDeps),
      createIssueToolSource(artifactDeps),
      createPortalToolSource({ portal: agentsPortal, artifacts: artifactDeps, here: async () => true }),
      createKanbanToolSource({ pubsub: f.pubsub }),
    ];

    // 1. Embedded portal deleteCard archives non-finance card so CHESS still reads it and downloads its video.
    const embVideo = await createFileArtifact(artifactDeps, { type: "person", userId: diego.id }, f.org.id, {
      title: "Embedded Video.mp4",
      name: "Embedded Video.mp4",
      bytes: VIDEO_BYTES,
      contentType: "video/mp4",
      channelId: dm.id,
    });
    const embCard = await embedded.createCard("aurora", {
      title: "Card Embedded Apagado",
      type: "reel",
      files: [{ id: embVideo.id, name: "Embedded Video.mp4" }],
    });
    await embedded.deleteCard(embCard.id, f.owner.id);

    const chessCtx = await runCtx(chess.id, f.general.id, null);
    const readEmb = await invoke(sources, chessCtx, PORTAL_BOARD_TOOL, { card: embCard.id });
    expect(readEmb.isError).toBeFalsy();
    expect(readEmb.content).toContain("Card Embedded Apagado");
    expect(readEmb.content).toContain(embVideo.id);
    expect((await invoke(sources, chessCtx, "read_artifact", { artifact_id: embVideo.id })).isError).toBeFalsy();

    // 2. Regular (non-portal) workspace-open task with attached file in task conversation.
    const openTask = await createIssue({ db: f.db, pubsub: f.pubsub }, { type: "person", userId: diego.id }, f.org.id, {
      title: "Entrega vídeo institucional",
    });
    const taskVideo = await uploadVideoToTask(diego.id, openTask.id, "Institucional.mp4");
    const taskView = await invoke(sources, chessCtx, "list_issues", { issue: `#${openTask.number}` });
    expect(taskView.isError).toBeFalsy();
    expect(taskView.content).toContain("Institucional.mp4");
    expect(taskView.content).toContain(taskVideo.id);
    expect((await invoke(sources, chessCtx, "read_artifact", { artifact_id: taskVideo.id })).isError).toBeFalsy();

    // 3. Calling get_board_card with a portal card id gives a clear redirect to portal_board/portal_work.
    const kanbanHint = await invoke(sources, chessCtx, "get_board_card", { card_id: "c-4551b3ee6874" });
    expect(kanbanHint.isError).toBe(true);
    expect(kanbanHint.content).toContain("portal_board");
  });

  test("members read, and the Drive lists, what the team's work carries: a card's file, a deleted card's, a task's; never finance, a restricted task or a file nothing carries", async () => {
    f = await setup();
    const diego = await addMember(f.db, f.org.id, "member", "Diego");
    const clara = await addMember(f.db, f.org.id, "member", "Clara");
    const rosa = await makeAgent("ROSA", "rosa");
    const dm = await openPersonAgentDm(f.db, f.org.id, diego.id, rosa.id);

    const embedded = createEmbeddedApprovalPortal({
      db: f.db,
      blobs: f.platformBlobs,
      publicUrl: "https://talos.test",
      secret: "test-secret",
    });
    const artifactDeps = { ...f.artifactDeps, portal: withoutFinance(embedded) };
    const inDm = (name: string) =>
      createFileArtifact(artifactDeps, { type: "person", userId: diego.id }, f.org.id, {
        title: name,
        name,
        bytes: new TextEncoder().encode(name),
        contentType: "text/plain",
        channelId: dm.id,
      });
    const onCard = await inDm("na-aprovacao.txt");
    const onDeletedCard = await inDm("do-cartao-apagado.txt");
    const onFinanceCard = await inDm("fatura.txt");
    const onLiveFinanceCard = await inDm("fatura-em-aberto.txt");
    const onTask = await inDm("da-tarefa.txt");
    const onRestrictedTask = await inDm("da-tarefa-restrita.txt");
    const alone = await inDm("so-na-conversa.txt");

    await embedded.createCard("aurora", { title: "Post", files: [{ id: onCard.id, name: onCard.title }] });
    const doomed = await embedded.createCard("aurora", {
      title: "Cartão apagado",
      files: [{ id: onDeletedCard.id, name: onDeletedCard.title }],
    });
    const financeList = await embedded.createList("aurora", "A cobrar", "finance");
    const invoice = await embedded.createCard("aurora", {
      title: "Fatura",
      list: financeList.id,
      files: [{ id: onFinanceCard.id, name: onFinanceCard.title }],
    });
    await embedded.createCard("aurora", {
      title: "Fatura em aberto",
      list: financeList.id,
      files: [{ id: onLiveFinanceCard.id, name: onLiveFinanceCard.title }],
    });
    // The card goes the way the routes and the portal_card tool take it: its files backed up, its snapshot kept.
    await safeDeleteCard(f.db, embedded, f.org.id, doomed.id, f.owner.id);
    await safeDeleteCard(f.db, embedded, f.org.id, invoice.id, f.owner.id);
    expect((await embedded.cards()).map((c) => c.title).sort()).toEqual(["Fatura em aberto", "Post"]);

    const person = { type: "person", userId: diego.id } as const;
    const open = await createIssue({ db: f.db, pubsub: f.pubsub }, person, f.org.id, { title: "Entrega" });
    await updateIssue({ db: f.db, pubsub: f.pubsub }, person, f.org.id, open.id, { addFiles: [onTask.id] });
    const limited = await createIssue({ db: f.db, pubsub: f.pubsub }, person, f.org.id, {
      title: "Só do Diego",
      audience: { mode: "people", userIds: [diego.id] },
    });
    await updateIssue({ db: f.db, pubsub: f.pubsub }, person, f.org.id, limited.id, {
      addFiles: [onRestrictedTask.id],
    });

    const asClara = { type: "person", userId: clara.id } as const;
    const reads = async (id: string) => {
      try {
        return (await getArtifact(artifactDeps, asClara, f.org.id, id)).id === id;
      } catch {
        return false;
      }
    };
    expect(await reads(onCard.id)).toBe(true);
    expect(await reads(onDeletedCard.id)).toBe(true);
    expect(await reads(onTask.id)).toBe(true);
    expect(await reads(alone.id)).toBe(false);
    expect(await reads(onFinanceCard.id)).toBe(false);
    expect(await reads(onLiveFinanceCard.id)).toBe(false);
    expect(await reads(onRestrictedTask.id)).toBe(false);

    // The Drive lists the same, from a statement that reads the team's work once.
    const listed = (await listArtifacts(f.db, asClara, f.org.id, { limit: 200 })).map((a) => a.id);
    expect(listed).toEqual(expect.arrayContaining([onCard.id, onDeletedCard.id, onTask.id]));
    for (const hidden of [alone.id, onFinanceCard.id, onLiveFinanceCard.id, onRestrictedTask.id]) {
      expect(listed).not.toContain(hidden);
    }
  });

  test("a task opens its files for the team only where the whole workspace sees it: one tied to a private channel stays private, one in a public channel opens", async () => {
    f = await setup();
    const diego = await addMember(f.db, f.org.id, "member", "Diego");
    const clara = await addMember(f.db, f.org.id, "member", "Clara");
    const rosa = await makeAgent("ROSA", "rosa");
    const chess = await makeAgent("CHESS", "chess");
    // Diego's conversation with CHESS: Clara and ROSA are not in it.
    const dm = await openPersonAgentDm(f.db, f.org.id, diego.id, chess.id);
    const person = { type: "person", userId: diego.id } as const;
    const deps = { db: f.db, pubsub: f.pubsub };
    const closed = await createChannel(f.db, diego.id, f.org.id, { name: "reservado", visibility: "private" });
    const open = await createChannel(f.db, diego.id, f.org.id, { name: "aberto", visibility: "public" });
    const inDm = (name: string) =>
      createFileArtifact(f.artifactDeps, person, f.org.id, {
        title: name,
        name,
        bytes: new TextEncoder().encode(name),
        contentType: "text/plain",
        channelId: dm.id,
      });
    const tiedToClosed = await createIssue(deps, person, f.org.id, { title: "No reservado", channelId: closed.id });
    const tiedToOpen = await createIssue(deps, person, f.org.id, { title: "No aberto", channelId: open.id });
    const attachedToClosed = await inDm("anexo-do-reservado.txt");
    const attachedToOpen = await inDm("anexo-do-aberto.txt");
    await updateIssue(deps, person, f.org.id, tiedToClosed.id, { addFiles: [attachedToClosed.id] });
    await updateIssue(deps, person, f.org.id, tiedToOpen.id, { addFiles: [attachedToOpen.id] });
    // What is made in each task's own conversation.
    const inConversation = async (taskId: string, name: string) => {
      const conversation = await openTaskConversation(f.db, person, f.org.id, taskId);
      return createFileArtifact(f.artifactDeps, person, f.org.id, {
        title: name,
        name,
        bytes: new TextEncoder().encode(name),
        contentType: "text/plain",
        channelId: conversation.channelId,
        threadId: conversation.rootId,
      });
    };
    const madeInClosed = await inConversation(tiedToClosed.id, "conversa-do-reservado.txt");
    const madeInOpen = await inConversation(tiedToOpen.id, "conversa-do-aberto.txt");

    const asClara = { type: "person", userId: clara.id } as const;
    const asRosa = { type: "agent", agentId: rosa.id, channelId: f.general.id, runId: null } as const;
    const reads = async (actor: typeof asClara | typeof asRosa, id: string) => {
      try {
        return (await getArtifact(f.artifactDeps, actor, f.org.id, id)).id === id;
      } catch {
        return false;
      }
    };
    for (const actor of [asClara, asRosa]) {
      expect(await reads(actor, attachedToOpen.id)).toBe(true);
      expect(await reads(actor, madeInOpen.id)).toBe(true);
      expect(await reads(actor, attachedToClosed.id)).toBe(false);
      expect(await reads(actor, madeInClosed.id)).toBe(false);
    }
    // The Drive lists the same for the person.
    const listed = (await listArtifacts(f.db, asClara, f.org.id, { limit: 200 })).map((a) => a.id);
    expect(listed).toContain(attachedToOpen.id);
    for (const hidden of [attachedToClosed.id, madeInClosed.id]) expect(listed).not.toContain(hidden);
  });

  test("ROSA and CHESS download video attachments to their computer with import_file (live, deleted, and background runs)", async () => {
    f = await setup({ machines: true });
    const rosa = await makeAgent("ROSA", "rosa");
    const chess = await makeAgent("CHESS", "chess");
    const diego = await addMember(f.db, f.org.id, "member", "Diego");
    const dm = await openPersonAgentDm(f.db, f.org.id, diego.id, rosa.id);

    const { paired, runner } = await connectedComputer(f);
    await setAgentComputerTarget({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, rosa.id, paired.machineId);
    await setAgentComputerTarget({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, chess.id, paired.machineId);

    const portal = createFakeApprovalPortal();
    const agentsPortal = withoutFinance(portal);
    livePortalFiles(agentsPortal);
    const artifactDeps = { ...f.artifactDeps, portal: agentsPortal };
    if (!f.sandboxDeps) throw new Error("sandboxDeps missing");
    const sources = [
      createArtifactToolSource(artifactDeps),
      createPortalToolSource({ portal: agentsPortal, artifacts: artifactDeps, here: async () => true }),
      createSandboxToolSource({
        ...f.sandboxDeps,
        artifacts: artifactDeps,
        skills: { blobs: artifactDeps.blobs },
        pubsub: f.pubsub,
      }),
    ];

    // Video uploaded in Diego's private DM with ROSA, attached to a portal card, then deleted.
    const video = await createFileArtifact(artifactDeps, { type: "person", userId: diego.id }, f.org.id, {
      title: "Tour Visita.mp4",
      name: "Tour Visita.mp4",
      bytes: VIDEO_BYTES,
      contentType: "video/mp4",
      channelId: dm.id,
    });
    const card = await portal.createCard("aurora", {
      title: "Tour virtual Casa Ipê",
      type: "reel",
      files: [{ id: video.id, name: "Tour Visita.mp4" }],
    });

    // ROSA downloads from the live card via import_file
    const rosaCtx = await runCtx(rosa.id, f.general.id, f.owner.id, "baixa o video");
    const rosaImp = await invoke(sources, rosaCtx, "import_file", {
      artifact_id: video.id,
      path: "rosa/tour.mp4",
    });
    expect(rosaImp.isError).toBeFalsy();
    expect(rosaImp.content).toContain("rosa/tour.mp4");
    expect(runner.files.get("rosa/tour.mp4")).toEqual(VIDEO_BYTES);

    // Delete the card, then CHESS downloads in a background autonomous run (no person behind the run!)
    await invoke(sources, rosaCtx, PORTAL_CARD_TOOL, { action: "delete", card: card.id });
    const chessBgCtx = await runCtx(chess.id, f.general.id, null, "rotina", true);
    const chessCard = await invoke(sources, chessBgCtx, PORTAL_BOARD_TOOL, { card: card.id });
    expect(chessCard.isError).toBeFalsy();
    expect(chessCard.content).toContain(video.id);

    const chessImp = await invoke(sources, chessBgCtx, "import_file", {
      artifact_id: video.id,
      path: "chess/tour.mp4",
    });
    expect(chessImp.isError).toBeFalsy();
    expect(chessImp.content).toContain("chess/tour.mp4");
    expect(runner.files.get("chess/tour.mp4")).toEqual(VIDEO_BYTES);
  });
});
