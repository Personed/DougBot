import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createMemoryBlobStore, type PortalCard } from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  cardReviews,
  clientPortalPage,
  createChannel,
  createEmbeddedApprovalPortal,
  createFileArtifact,
  createIssue,
  createPortalToolSource,
  createToolGateway,
  DESIGN_DELIVER_JOB,
  decideVideoReview,
  type InvokeResult,
  insertMessage,
  isExplicitClientApprovalUploadRequest,
  MANUAL_UPLOAD_REFUSAL,
  openTaskConversation,
  personPortalReader,
  portalCardContextBlock,
  portalClientOfToken,
  sendAuthorizationForRun,
  sendDesignForReview,
  sendForApproval,
  sendForReview,
  setReviewPost,
  submitEditorVideo,
  type ToolContext,
  updateAgent,
  upsertPortalClient,
  type VideoReviewDeps,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/*
 * End to end, the way a team works a Gestão card (docs/adr/doug-0162-manual-client-approval-upload.md): a person
 * pastes the card's link, the agent sends its pieces to Review and they bind to the card on their own, each approval
 * saves the piece (and the caption) on the card, nothing reaches the client until a person uploads the card, and an
 * agent may upload only when a person asks for it in the chat.
 */

const PUBLIC_URL = "https://portal.example";
const SECRET = "qa-secret-".padEnd(48, "x");
const CLIENT = "cafe-aurora";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const MP4 = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
const WHY = "The person asked for this card to go to the client.";

let f: Fixture;
let portal: ReturnType<typeof createEmbeddedApprovalPortal>;
let token: string;

beforeEach(async () => {
  f = await setup({ rightHand: true });
  portal = createEmbeddedApprovalPortal({
    db: f.db,
    blobs: createMemoryBlobStore(),
    publicUrl: PUBLIC_URL,
    secret: SECRET,
  });
  const client = await upsertPortalClient(
    { db: f.db, publicUrl: PUBLIC_URL, secret: SECRET },
    f.org.id,
    { client: CLIENT, name: "Cafe Aurora", contacts: [] },
    f.owner.id,
  );
  token = (client.link as string).split("/").at(-1) as string;
});

afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const deps = (): VideoReviewDeps => ({
  db: f.db,
  pubsub: f.pubsub,
  artifacts: f.artifactDeps,
  engines: () => [],
  publicUrl: PUBLIC_URL,
  portal,
});

const cardLink = (cardId: string) => `${PUBLIC_URL}/org/${f.org.id}/portal?client=${CLIENT}&card=${cardId}`;

/** A person's message in a channel and the agent's run it starts. */
async function personAsks(
  body: string,
  meta: Record<string, unknown> = {},
  channelId = f.general.id,
): Promise<ToolContext> {
  const msg = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    author: { type: "person", userId: f.owner.id },
    body,
    meta,
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId,
      threadRootId: msg.id,
      triggerMessageId: msg.id,
      trigger: "mention",
      hop: 1,
    })
    .returning();
  if (!run) throw new Error("no run");
  return {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId,
    threadRootId: msg.id,
    triggerMessageId: msg.id,
  };
}

async function file(name: string, bytes: Uint8Array, contentType: string, channelId = f.general.id) {
  return createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
    title: name,
    name,
    bytes,
    contentType,
    channelId,
  });
}

const cardOf = async (id: string) =>
  (await portal.cards(CLIENT)).find((c) => c.id === id) as PortalCard & { files: { id: string; name: string }[] };

const reviewRow = async (id: string) =>
  (await f.db.select().from(schema.videoReviews).where(eq(schema.videoReviews.id, id)))[0];

const deliveryJobs = () =>
  f.db
    .select()
    .from(schema.outbox)
    .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, DESIGN_DELIVER_JOB)));

async function clientPage() {
  const who = await portalClientOfToken(f.db, token, SECRET);
  if (!who) throw new Error("no client");
  return clientPortalPage(f.db, who, false);
}

describe("flow 1: a reel with video, cover and caption", () => {
  test("pieces bind to the pasted card, approvals save them on it, nothing goes up until a person uploads it", async () => {
    const card = await portal.createCard(CLIENT, { title: "Tour virtual Casa Ipê", type: "reel" });
    const ctx = await personAsks(`@${f.agent.handle} faz o reel desse cartão ${cardLink(card.id)}`);
    const video = await file("tour.mp4", MP4, "video/mp4");
    const cover = await file("capa-tour.png", PNG, "image/png");

    // The agent names no card: the link the person pasted binds both pieces to it.
    const videoReview = await sendForReview(deps(), ctx, { artifactId: video.id, title: "Tour virtual" });
    const coverReview = await sendDesignForReview(deps(), ctx, {
      pages: [cover.id],
      title: "Capa do reel Tour virtual",
    });
    for (const id of [videoReview.review.id, coverReview.review.id]) {
      expect(await reviewRow(id)).toMatchObject({ portalCard: card.id, portalClient: CLIENT });
    }

    // While the team looks at them, the card reads both pieces in review, and nothing is on it yet.
    let reviews = (await cardReviews(f.db, f.org.id, [await cardOf(card.id)])).get(card.id);
    expect(reviews?.status).toBe("in_review");
    expect(reviews?.files.map((x) => x.status)).toEqual(["in_review", "in_review"]);
    expect((await cardOf(card.id)).files).toEqual([]);

    // The video approved: on the card, at no portal.
    await decideVideoReview(deps(), f.owner.id, f.org.id, videoReview.review.id, { decision: "approve" });
    expect((await cardOf(card.id)).files.map((x) => x.id)).toEqual([video.id]);
    expect(await portal.items()).toEqual([]);

    // The cover approved with its caption: both on the card, still nothing with the client.
    await decideVideoReview(deps(), f.owner.id, f.org.id, coverReview.review.id, {
      decision: "approve",
      caption: "Tour completo, cômodo por cômodo. #casaipe",
    });
    const ready = await cardOf(card.id);
    expect(ready.files.map((x) => x.id)).toEqual([video.id, cover.id]);
    expect(ready.files[1]?.name).toMatch(/\.png$/);
    expect(ready.caption).toBe("Tour completo, cômodo por cômodo. #casaipe");
    expect(ready.item).toBeNull();
    reviews = (await cardReviews(f.db, f.org.id, [ready])).get(card.id);
    expect(reviews?.status).toBe("approved");
    expect(await portal.items()).toEqual([]);
    expect(await deliveryJobs()).toEqual([]);
    expect((await clientPage()).waiting).toEqual([]);

    // A person presses the card's button: the reel goes up with the video, the cover and the card's caption.
    await sendForApproval(portal, personPortalReader(f.artifactDeps, f.owner.id, f.org.id), {
      client: CLIENT,
      type: "reel",
      artifactIds: [video.id],
      coverArtifactId: cover.id,
      title: ready.title,
      caption: ready.caption,
      card: card.id,
      by: f.owner.name,
    });
    const items = await portal.items();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ type: "reel", video: true, files: 1, caption: ready.caption });
    expect(items[0]?.missing).not.toContain("cover");
    const page = await clientPage();
    expect(page.waiting).toHaveLength(1);
    expect(page.waiting[0]?.video).toBe(true);
    expect(page.waiting[0]?.media).toHaveLength(1);
    expect(page.waiting[0]?.cover).not.toBeNull();
    expect((await cardOf(card.id)).item).toBe(items[0]?.id ?? null);
  });
});

describe("flow 2: a carousel", () => {
  test("its slides and caption land on the card on approval, and go up only by hand", async () => {
    const card = await portal.createCard(CLIENT, { title: "Carrossel 5 dicas", type: "carousel" });
    const ctx = await personAsks(`@${f.agent.handle} monta o carrossel deste cartão ${cardLink(card.id)}`);
    const slides = [
      await file("01.png", PNG, "image/png"),
      await file("02.png", PNG, "image/png"),
      await file("03.png", PNG, "image/png"),
    ];
    const sent = await sendDesignForReview(deps(), ctx, {
      pages: slides.map((s) => s.id),
      title: "Carrossel 5 dicas",
    });
    expect(await reviewRow(sent.review.id)).toMatchObject({ portalCard: card.id });

    await decideVideoReview(deps(), f.owner.id, f.org.id, sent.review.id, {
      decision: "approve",
      caption: "Cinco dicas para a semana.",
    });
    const ready = await cardOf(card.id);
    expect(ready.files.map((x) => x.id)).toEqual(slides.map((s) => s.id));
    expect(ready.caption).toBe("Cinco dicas para a semana.");
    expect(await portal.items()).toEqual([]);

    await sendForApproval(portal, personPortalReader(f.artifactDeps, f.owner.id, f.org.id), {
      client: CLIENT,
      type: "carousel",
      artifactIds: ready.files.map((x) => x.id),
      title: ready.title,
      caption: ready.caption,
      card: card.id,
      by: f.owner.name,
    });
    const page = await clientPage();
    expect(page.waiting).toHaveLength(1);
    expect(page.waiting[0]?.media).toHaveLength(3);
    expect((await portal.items())[0]).toMatchObject({ type: "carousel", files: 3, caption: ready.caption });
  });
});

describe("flow 3: who may upload to the client", () => {
  const source = () =>
    createPortalToolSource({
      portal,
      artifacts: f.artifactDeps,
      here: async () => true,
      settle: { waitMs: 50, pollMs: 10 },
    });

  /** An image approved in Review on its card: what a send may carry. */
  async function approvedImage() {
    const card = await portal.createCard(CLIENT, { title: "Post institucional", type: "image", caption: "Legenda" });
    const art = await file("post.png", PNG, "image/png");
    const ctx = await personAsks(`@${f.agent.handle} faz a arte deste cartão ${cardLink(card.id)}`);
    const sent = await sendDesignForReview(deps(), ctx, { pages: [art.id], title: "Post institucional" });
    await decideVideoReview(deps(), f.owner.id, f.org.id, sent.review.id, { decision: "approve" });
    expect(await portal.items()).toEqual([]);
    return { card, art };
  }

  const sendInput = (card: string, art: string) => ({
    client: CLIENT,
    type: "image",
    artifact_ids: [art],
    card,
  });

  test("a routine's run (the right hand's included) is never offered the upload", async () => {
    const ctx = await personAsks("bom dia");
    const tools = await source().tools({ ...ctx, background: true });
    expect(tools.map((t) => t.name)).not.toContain("send_for_approval");
  });

  test("a run an approval in Review woke is refused outright, even past a card", async () => {
    const { card, art } = await approvedImage();
    const ctx = await personAsks("Aprovado: «Post institucional» V1.", { videoReview: { reviewId: "r" } });
    expect(await sendAuthorizationForRun(f.db, f.org.id, ctx)).toMatchObject({
      explicitRequest: false,
      blockedTrigger: "video_review",
    });
    const tool = (await source().tools(ctx)).find((t) => t.name === "send_for_approval");
    const out = await tool?.execute(sendInput(card.id, art.id), ctx);
    expect(out).toMatchObject({ content: MANUAL_UPLOAD_REFUSAL, isError: true });
    expect(await portal.items()).toEqual([]);
  });

  test("a run a task's start woke is refused outright", async () => {
    const { card, art } = await approvedImage();
    const ctx = await personAsks("Começa a tarefa #12.", { issueWork: true, bodyCode: "issue_work_start" });
    expect((await sendAuthorizationForRun(f.db, f.org.id, ctx)).blockedTrigger).toBe("issue_work");
    const tool = (await source().tools(ctx)).find((t) => t.name === "send_for_approval");
    const out = await tool?.execute(sendInput(card.id, art.id), ctx);
    expect(out).toMatchObject({ content: MANUAL_UPLOAD_REFUSAL, isError: true });
    expect(await portal.items()).toEqual([]);
  });

  test("an agent that never asks still opens a card when nobody asked for the upload", async () => {
    const { card, art } = await approvedImage();
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, {
      approvalsLevel: "never",
      neverAskReason: "Test workspace",
    });
    const gateway = createToolGateway({ sources: [source()] });
    const ctx = await personAsks(`@${f.agent.handle} faz a capa desse cartão ${cardLink(card.id)}`);
    const result: InvokeResult = await gateway.invoke(ctx, {
      toolUseId: "call-1",
      name: "send_for_approval",
      input: { ...sendInput(card.id, art.id), why: WHY },
    });
    expect(result.type).toBe("approval");
    expect(await portal.items()).toEqual([]);
  });

  test("a person's own ask in the chat lets the upload run", async () => {
    const { card, art } = await approvedImage();
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, {
      approvalsLevel: "never",
      neverAskReason: "Test workspace",
    });
    const gateway = createToolGateway({ sources: [source()] });
    const ctx = await personAsks(
      `@${f.agent.handle} pode subir esse cartão para aprovação do cliente ${cardLink(card.id)}`,
    );
    expect((await sendAuthorizationForRun(f.db, f.org.id, ctx)).explicitRequest).toBe(true);
    const result = await gateway.invoke(ctx, {
      toolUseId: "call-2",
      name: "send_for_approval",
      // Asked by a person, the upload is no approval card, so it takes no reason of its own.
      input: sendInput(cardLink(card.id), art.id),
    });
    expect(result).toMatchObject({ type: "result", output: { data: { outcome: { code: "posts_sent" } } } });
    const items = await portal.items();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ type: "image", files: 1, caption: "Legenda" });
    expect((await cardOf(card.id)).item).toBe(items[0]?.id ?? null);
  });
});

describe("flow 4: cross-group links, human editor sync, portal_card updates, and upload-request guard", () => {
  const portalToolSource = () =>
    createPortalToolSource({
      portal,
      artifacts: f.artifactDeps,
      here: async () => true,
      settle: { waitMs: 50, pollMs: 10 },
    });

  test("cross-group card links bind to the same card and portalCardContextBlock skips finance cards", async () => {
    const prodList = await portal.createList(CLIENT, "Semana 1", "plan");
    const financeList = await portal.createList(CLIENT, "Financeiro", "finance");
    const financeCard = await portal.createCard(CLIENT, {
      title: "Nota Fiscal Fornecedor",
      list: financeList.id,
    });
    const card = await portal.createCard(CLIENT, {
      title: "Campanha Outono",
      type: "reel",
      list: prodList.id,
    });

    const arte = await createChannel(f.db, f.owner.id, f.org.id, { name: "arte-campanha" }, { pubsub: f.pubsub });

    // Group 1 (#general): pasted link for the video cut
    const ctxVideo = await personAsks(`@${f.agent.handle} corta o reel deste cartão ${cardLink(card.id)}`);
    const video = await file("outono.mp4", MP4, "video/mp4", f.general.id);
    const videoReview = await sendForReview(deps(), ctxVideo, { artifactId: video.id, title: "Corte Campanha" });
    expect(await reviewRow(videoReview.review.id)).toMatchObject({ portalCard: card.id, portalClient: CLIENT });

    // Group 2 (#arte-campanha): pasted finance link first and campaign reel link second for the cover
    const ctxCover = await personAsks(
      `@${f.agent.handle} confere ${cardLink(financeCard.id)} e faz a capa do ${cardLink(card.id)}`,
      {},
      arte.id,
    );
    const contextBlock = await portalCardContextBlock(f.db, f.org.id, ctxCover, portal);
    expect(contextBlock).toContain(`card: ${card.id}`);
    expect(contextBlock).toContain(`list: Semana 1`);
    expect(contextBlock).toContain(`title: Campanha Outono`);
    expect(contextBlock).toContain("pending review:");
    expect(contextBlock).toContain(`card: "${card.id}"`);
    expect(contextBlock).not.toContain(financeCard.id);
    expect(contextBlock).not.toContain("Nota Fiscal Fornecedor");

    const cover = await file("capa-outono.png", PNG, "image/png", arte.id);
    const coverReview = await sendDesignForReview(deps(), ctxCover, {
      pages: [cover.id],
      title: "Capa Campanha Outono",
    });
    expect(await reviewRow(coverReview.review.id)).toMatchObject({ portalCard: card.id, portalClient: CLIENT });

    // Approving pieces from both groups saves everything onto the same Gestão card, with 0 portal items.
    await decideVideoReview(deps(), f.owner.id, f.org.id, videoReview.review.id, { decision: "approve" });
    await decideVideoReview(deps(), f.owner.id, f.org.id, coverReview.review.id, {
      decision: "approve",
      caption: "Outono chegou na Casa. #outono",
    });
    const finalCard = await cardOf(card.id);
    expect(finalCard.files.map((x) => x.id)).toEqual([video.id, cover.id]);
    expect(finalCard.caption).toBe("Outono chegou na Casa. #outono");
    expect(await portal.items()).toEqual([]);
  });

  test("human editor upload + setReviewPost cover and caption sync directly onto the Gestão card without auto-upload", async () => {
    const card = await portal.createCard(CLIENT, { title: "Reel do editor", type: "reel" });
    const task = await createIssue({ db: f.db, pubsub: f.pubsub }, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Reel do editor",
    });
    await f.db
      .update(schema.issues)
      .set({
        source: {
          type: "portal",
          client: CLIENT,
          cardId: card.id,
          synced: { card: { stage: "doing" } },
        },
      })
      .where(eq(schema.issues.id, task.id));

    const conv = await openTaskConversation(f.db, { type: "person", userId: f.owner.id }, f.org.id, task.id);
    const editorVideo = await file("corte-editor.mp4", MP4, "video/mp4", conv.channelId);
    const editorCover = await file("capa-editor.png", PNG, "image/png", conv.channelId);

    const submitted = await submitEditorVideo(deps(), f.owner.id, f.org.id, task.id, { artifactId: editorVideo.id });
    expect(submitted.toClient).toBe(false);

    await decideVideoReview(deps(), f.owner.id, f.org.id, submitted.review.id, { decision: "approve" });
    expect((await cardOf(card.id)).files.map((x) => x.id)).toEqual([editorVideo.id]);
    expect(await portal.items()).toEqual([]);

    await setReviewPost(deps(), f.owner.id, f.org.id, submitted.review.id, {
      cover: editorCover.id,
      coverOk: true,
      caption: "Legenda aprovada do editor",
      captionOk: true,
    });
    const updated = await cardOf(card.id);
    expect(updated.files.map((x) => x.id)).toEqual([editorVideo.id, editorCover.id]);
    expect(updated.caption).toBe("Legenda aprovada do editor");
    expect(await portal.items()).toEqual([]);
  });

  test("portal_card update accepts a pasted URL and preserves existing files and checklist items", async () => {
    const initialFile = await file("roteiro.pdf", new Uint8Array([0x25, 0x50, 0x44, 0x46]), "application/pdf");
    const extraFile = await file("arte-final.png", PNG, "image/png");
    const card = await portal.createCard(CLIENT, {
      title: "Post completo",
      type: "image",
      files: [{ id: initialFile.id, name: "roteiro.pdf" }],
      checklist: [
        { id: "c1", text: "Roteiro", done: true },
        { id: "c2", text: "Capa", done: false },
      ],
    });

    const ctx = await personAsks(`@${f.agent.handle} atualiza esse cartão ${cardLink(card.id)}`);
    const tool = (await portalToolSource().tools(ctx)).find((t) => t.name === "portal_card");
    expect(tool).toBeDefined();
    const out = await tool?.execute(
      {
        action: "update",
        card: cardLink(card.id),
        add_files: [extraFile.id],
        upsert_checklist: [
          { text: "Capa", done: true },
          { text: "Legenda", done: true },
        ],
        caption: "Legenda via portal_card",
      },
      ctx,
    );
    expect(out?.isError).not.toBe(true);

    const updated = await cardOf(card.id);
    expect(updated.files.map((x) => x.id)).toEqual([initialFile.id, extraFile.id]);
    expect(updated.caption).toBe("Legenda via portal_card");
    expect(updated.checklist.map((c) => ({ text: c.text, done: c.done }))).toEqual([
      { text: "Roteiro", done: true },
      { text: "Capa", done: true },
      { text: "Legenda", done: true },
    ]);
    expect(await portal.items()).toEqual([]);
  });

  test("isExplicitClientApprovalUploadRequest authorizes only explicit client portal asks", () => {
    for (const phrase of [
      "pode subir esse cartão para aprovação do cliente",
      "manda pro cliente",
      "sobe pra aprovação",
      "send it for client approval",
      "pode subir",
      "sobe lá",
    ]) {
      expect(isExplicitClientApprovalUploadRequest(phrase)).toBe(true);
    }

    for (const phrase of [
      "pode mandar o vídeo para revisão",
      "pode subir para revisão interna",
      "go ahead and send it for review",
      "coloca a capa no cartão",
      "coloca no portal interno",
      "manda pra revisão, não para aprovação do cliente",
      "não sobe pro cliente ainda",
      "faz a capa desse cartão",
    ]) {
      expect(isExplicitClientApprovalUploadRequest(phrase)).toBe(false);
    }
  });
});
