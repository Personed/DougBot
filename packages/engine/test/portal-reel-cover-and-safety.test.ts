import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  type ApprovalPortal,
  createFakeApprovalPortal,
  createMemoryBlobStore,
  type PortalItem,
  type PortalJob,
} from "@talos/adapters";
import { and, eq, schema } from "@talos/db";
import {
  clientPortalPage,
  createEmbeddedApprovalPortal,
  createFileArtifact,
  DESIGN_DELIVER_JOB,
  decideVideoReview,
  deliverDesign,
  listCardFileBackups,
  personPortalReader,
  portalClientOfToken,
  portalPlan,
  restoreCardFiles,
  safeDeleteCard,
  sendDesignForReview,
  sendForApproval,
  sendForReview,
  sendNewVersion,
  setAfterApprove,
  submitEditorVideo,
  tieSentCards,
  upsertPortalClient,
  type VideoReviewDeps,
  verifyDonePortalJob,
} from "../src";
import { setup } from "./fixtures";

const PUBLIC_URL = "https://portal.example";
const SECRET = "test-secret-".padEnd(48, "x");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const MP4 = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);

let f: Awaited<ReturnType<typeof setup>>;
let blobs: ReturnType<typeof createMemoryBlobStore>;
let portal: ReturnType<typeof createEmbeddedApprovalPortal>;

beforeEach(async () => {
  f = await setup({ rightHand: true });
  blobs = createMemoryBlobStore();
  portal = createEmbeddedApprovalPortal({ db: f.db, blobs, publicUrl: PUBLIC_URL, secret: SECRET });
});

afterEach(async () => {
  await f?.close();
});

const reviewDeps = (p: ApprovalPortal | null = portal): VideoReviewDeps => ({
  db: f.db,
  pubsub: f.pubsub,
  artifacts: f.artifactDeps,
  engines: () => [],
  publicUrl: PUBLIC_URL,
  portal: p,
});

const agentCtx = () => ({
  orgId: f.org.id,
  agentId: f.agent.id,
  runId: crypto.randomUUID(),
  channelId: f.general.id,
  threadRootId: "",
  triggerMessageId: "",
});

async function makeClient(client = "cafe-aurora") {
  return upsertPortalClient(
    { db: f.db, publicUrl: PUBLIC_URL, secret: SECRET },
    f.org.id,
    { client, name: "Cafe Aurora", contacts: [] },
    f.owner.id,
  );
}

/** A person uploads a card for the client's approval by hand, as the card's button does (doug-0162). */
async function uploadByHand(
  cardId: string,
  input: { type: "reel" | "carousel" | "image"; artifactIds: string[]; coverArtifactId?: string },
) {
  const card = (await portal.cards("cafe-aurora")).find((c) => c.id === cardId);
  return sendForApproval(portal, personPortalReader(f.artifactDeps, f.owner.id, f.org.id), {
    client: "cafe-aurora",
    ...input,
    title: card?.title,
    caption: card?.caption || undefined,
    editor: card?.editor || undefined,
    card: cardId,
    by: f.owner.name,
  });
}

/** Approving in Review and a delivery job left from before never put anything at the portal. */
async function approveWithoutUpload(reviewId: string) {
  await decideVideoReview(reviewDeps(), f.owner.id, f.org.id, reviewId, { decision: "approve" });
  await deliverDesign({ ...reviewDeps(), portal }, reviewId, 1);
  expect(await portal.items()).toHaveLength(0);
}

async function uploadArtifact(name: string, bytes: Uint8Array, contentType: string, channelId = f.general.id) {
  return createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
    title: name,
    name,
    bytes,
    contentType,
    channelId,
  });
}

describe("case (a): an approved reel cover is saved on the card, and the manual upload goes as a REEL with video + cover + caption", () => {
  test("reel card with video in card.files: approval saves the cover, the manual upload is a reel with video media, cover and card caption", async () => {
    const client = await makeClient();
    const token = (client.link as string).split("/").at(-1) as string;
    const video = await uploadArtifact("Tour Visita.mp4", MP4, "video/mp4");
    const cover = await uploadArtifact("capa-v4.png", PNG, "image/png");

    const card = await portal.createCard("cafe-aurora", {
      title: "Tour virtual Casa Ipê",
      type: "reel",
      caption: "Tour completo da casa, comodo por comodo.",
      editor: "alex",
      files: [{ id: video.id, name: "Tour Visita.mp4" }],
    });

    const sent = await sendDesignForReview(reviewDeps(), agentCtx(), {
      pages: [cover.id],
      title: "Capa do reel Tour virtual Casa Ipê",
      portalClient: "cafe-aurora",
    });
    await f.db
      .update(schema.videoReviews)
      .set({ portalCard: card.id })
      .where(eq(schema.videoReviews.id, sent.review.id));

    await approveWithoutUpload(sent.review.id);
    const saved = (await portal.cards("cafe-aurora")).find((c) => c.id === card.id);
    expect(saved?.item).toBeNull();
    expect(saved?.files.map((x) => x.id)).toEqual([video.id, cover.id]);

    await uploadByHand(card.id, { type: "reel", artifactIds: [video.id], coverArtifactId: cover.id });

    // Portal item MUST be a REEL with 1 video media + 1 cover (never an image post).
    const items = await portal.items();
    expect(items).toHaveLength(1);
    const post = items[0] as PortalItem;
    expect(post).toMatchObject({
      client: "cafe-aurora",
      type: "reel",
      video: true,
      files: 1,
      title: "Tour virtual Casa Ipê",
      caption: "Tour completo da casa, comodo por comodo.",
      editor: "alex",
    });
    expect(post.missing).not.toContain("cover");
    expect(post.missing).not.toContain("caption");

    // Verify both media (video) and cover rows exist on the client's portal page and in portal_post_files.
    const clientInfo = await portalClientOfToken(f.db, token, SECRET);
    expect(clientInfo).not.toBeNull();
    const page = await clientPortalPage(f.db, clientInfo as NonNullable<typeof clientInfo>, false);
    expect(page.waiting).toHaveLength(1);
    expect(page.waiting[0]?.media).toHaveLength(1);
    expect(page.waiting[0]?.video).toBe(true);
    expect(page.waiting[0]?.cover).not.toBeNull();
    const postFiles = await f.db
      .select()
      .from(schema.portalPostFiles)
      .where(eq(schema.portalPostFiles.postId, post.id));
    expect(postFiles.find((pf) => pf.role === "media")?.contentType).toBe("video/mp4");
    expect(postFiles.find((pf) => pf.role === "cover")?.contentType).toBe("image/png");

    // Card is linked to the reel post and still retains BOTH the video and the cover.
    const cardAfter = (await portal.cards("cafe-aurora")).find((c) => c.id === card.id);
    expect(cardAfter?.item).toBe(post.id);
    expect(cardAfter?.files.map((x) => x.id)).toContain(video.id);
    expect(cardAfter?.files.map((x) => x.id)).toContain(cover.id);
  });

  test("even if card.type was left as image, the approved video and cover land on the card and the manual upload is a REEL (exact regression)", async () => {
    await makeClient();
    const card = await portal.createCard("cafe-aurora", {
      title: "Tour virtual Casa Ipê",
      type: "image", // default type forgotten when card was created
      caption: "Room by room walkthrough.",
    });
    const [task] = await f.db
      .insert(schema.issues)
      .values({
        orgId: f.org.id,
        number: 278,
        title: "Tour virtual Casa Ipê",
        description: "Tour",
        status: "in_review",
        source: { type: "portal", client: "cafe-aurora", cardId: card.id },
        createdByType: "person",
        createdById: f.owner.id,
      })
      .returning();
    await portal.updateCard(card.id, { task: task?.id ?? null });

    // Editor submits the video on the task and team approves it (puts video on card.files).
    const conv = await f.db
      .select()
      .from(schema.issues)
      .where(eq(schema.issues.id, task?.id as string));
    expect(conv).toHaveLength(1);
    const { openTaskConversation } = await import("../src/issues");
    const taskConv = await openTaskConversation(
      f.db,
      { type: "person", userId: f.owner.id },
      f.org.id,
      task?.id as string,
    );
    const video = await uploadArtifact("Tour Visita.mp4", MP4, "video/mp4", taskConv.channelId);
    const submitted = await submitEditorVideo(reviewDeps(), f.owner.id, f.org.id, task?.id as string, {
      artifactId: video.id,
    });
    await decideVideoReview(reviewDeps(), f.owner.id, f.org.id, submitted.review.id, { decision: "approve" });

    // Designer submits the cover referencing task #278 and team approves it.
    const cover = await uploadArtifact("capa-v4.png", PNG, "image/png");
    const coverSent = await sendDesignForReview(reviewDeps(), agentCtx(), {
      pages: [cover.id],
      title: "Capa do reel Tour virtual Casa Ipê",
      task: "#278",
    });
    await approveWithoutUpload(coverSent.review.id);

    // The card holds the approved video and the cover, and the video's review has the cover as its own.
    const saved = (await portal.cards("cafe-aurora")).find((c) => c.id === card.id);
    expect(saved?.files.map((x) => x.id)).toEqual([video.id, cover.id]);
    const [vidRow] = await f.db
      .select({ delivery: schema.videoReviews.delivery, post: schema.videoReviews.post })
      .from(schema.videoReviews)
      .where(eq(schema.videoReviews.id, submitted.review.id));
    expect(vidRow?.delivery).toBeNull();
    expect(vidRow?.post).toMatchObject({ cover: cover.id, coverOk: true });

    const job = await uploadByHand(card.id, { type: "reel", artifactIds: [video.id], coverArtifactId: cover.id });
    const items = await portal.items();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: job.item,
      type: "reel",
      video: true,
      files: 1,
      title: "Tour virtual Casa Ipê",
      caption: "Room by room walkthrough.",
    });
    expect(items[0]?.missing).not.toContain("cover");
  });

  test("reel cover with video for a direct client: approval sends nothing, the manual upload is a reel never scheduled", async () => {
    await makeClient();
    await setAfterApprove(f.db, f.org.id, "cafe-aurora", "direct", f.owner.id);
    const video = await uploadArtifact("clip.mp4", MP4, "video/mp4");
    const cover = await uploadArtifact("cover.png", PNG, "image/png");
    const card = await portal.createCard("cafe-aurora", {
      title: "Lancamento",
      type: "reel",
      caption: "Legenda direta",
      date: "2099-12-01T10:00",
      files: [{ id: video.id, name: "clip.mp4" }],
    });
    const sent = await sendDesignForReview(reviewDeps(), agentCtx(), {
      pages: [cover.id],
      title: "Capa Lancamento",
      portalClient: "cafe-aurora",
    });
    await f.db
      .update(schema.videoReviews)
      .set({ portalCard: card.id })
      .where(eq(schema.videoReviews.id, sent.review.id));
    await approveWithoutUpload(sent.review.id);
    await uploadByHand(card.id, { type: "reel", artifactIds: [video.id], coverArtifactId: cover.id });

    const items = await portal.items();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      type: "reel",
      video: true,
      scheduledFor: null,
      caption: "Legenda direta",
    });
  });
});

describe("case (b): reel cover when card has NO video stays on card and nothing uploads as a loose image", () => {
  test("reel card with no video: cover is saved on card, no outbox upload queued, nothing sent to portal", async () => {
    await makeClient();
    const cover = await uploadArtifact("capa-v1.png", PNG, "image/png");
    const card = await portal.createCard("cafe-aurora", {
      title: "Reel sem video ainda",
      type: "reel",
      caption: "Legenda pronta",
    });

    const sent = await sendDesignForReview(reviewDeps(), agentCtx(), {
      pages: [cover.id],
      title: "Capa do reel sem video",
      portalClient: "cafe-aurora",
    });
    await f.db
      .update(schema.videoReviews)
      .set({ portalCard: card.id })
      .where(eq(schema.videoReviews.id, sent.review.id));

    await decideVideoReview(reviewDeps(), f.owner.id, f.org.id, sent.review.id, { decision: "approve" });

    // Decision must NOT queue an automatic loose-image send.
    const queued = await f.db
      .select()
      .from(schema.outbox)
      .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, DESIGN_DELIVER_JOB)));
    expect(queued).toHaveLength(0);

    // Even if deliverDesign is called directly, it MUST NOT send anything as an image.
    await deliverDesign({ ...reviewDeps(), portal }, sent.review.id, 1);
    expect(await portal.items()).toHaveLength(0);

    // Cover is saved on the card, and card is NOT consumed.
    const cardAfter = (await portal.cards("cafe-aurora")).find((c) => c.id === card.id);
    expect(cardAfter?.item).toBeNull();
    expect(cardAfter?.files.map((x) => x.id)).toContain(cover.id);
  });

  test("card typed as image but titled as reel cover with no video (or unapproved video): kept on card, never sent as image", async () => {
    await makeClient();
    const cover = await uploadArtifact("capa-reel.png", PNG, "image/png");
    const card = await portal.createCard("cafe-aurora", {
      title: "Tour casa nova",
      type: "image",
      caption: "Legenda",
    });

    const sent = await sendDesignForReview(reviewDeps(), agentCtx(), {
      pages: [cover.id],
      title: "Capa do reel Tour casa nova",
      portalClient: "cafe-aurora",
    });
    await f.db
      .update(schema.videoReviews)
      .set({ portalCard: card.id })
      .where(eq(schema.videoReviews.id, sent.review.id));

    await decideVideoReview(reviewDeps(), f.owner.id, f.org.id, sent.review.id, { decision: "approve" });
    await deliverDesign({ ...reviewDeps(), portal }, sent.review.id, 1);

    expect(await portal.items()).toHaveLength(0);
    const cardAfter = (await portal.cards("cafe-aurora")).find((c) => c.id === card.id);
    expect(cardAfter?.item).toBeNull();
    expect(cardAfter?.files.map((x) => x.id)).toContain(cover.id);
  });

  test("multiple cover options on a reel card are never sent as a carousel", async () => {
    await makeClient();
    const opt1 = await uploadArtifact("opt1.png", PNG, "image/png");
    const opt2 = await uploadArtifact("opt2.png", PNG, "image/png");
    const card = await portal.createCard("cafe-aurora", {
      title: "Reel opcoes",
      type: "reel",
    });

    const sent = await sendDesignForReview(reviewDeps(), agentCtx(), {
      pages: [opt1.id, opt2.id],
      title: "Opcoes de capa",
      portalClient: "cafe-aurora",
    });
    await f.db
      .update(schema.videoReviews)
      .set({ portalCard: card.id })
      .where(eq(schema.videoReviews.id, sent.review.id));

    await decideVideoReview(reviewDeps(), f.owner.id, f.org.id, sent.review.id, { decision: "approve" });
    await deliverDesign({ ...reviewDeps(), portal }, sent.review.id, 1);

    expect(await portal.items()).toHaveLength(0);
    const cardAfter = (await portal.cards("cafe-aurora")).find((c) => c.id === card.id);
    expect(cardAfter?.item).toBeNull();
  });
});

describe("case (c): no card is deleted or consumed before the post is at the portal with all files verified", () => {
  test("reel, carousel and image: normal sends verify all files and link the card cleanly", async () => {
    await makeClient();

    // 1. Carousel (3 slides)
    const s1 = await uploadArtifact("s1.png", PNG, "image/png");
    const s2 = await uploadArtifact("s2.png", PNG, "image/png");
    const s3 = await uploadArtifact("s3.png", PNG, "image/png");
    const carouselCard = await portal.createCard("cafe-aurora", {
      title: "Carrossel 3 slides",
      type: "carousel",
      caption: "Legenda carrossel",
    });
    const carouselReview = await sendDesignForReview(reviewDeps(), agentCtx(), {
      pages: [s1.id, s2.id, s3.id],
      title: "Carrossel 3 slides",
      portalClient: "cafe-aurora",
    });
    await f.db
      .update(schema.videoReviews)
      .set({ portalCard: carouselCard.id })
      .where(eq(schema.videoReviews.id, carouselReview.review.id));
    await approveWithoutUpload(carouselReview.review.id);
    await uploadByHand(carouselCard.id, { type: "carousel", artifactIds: [s1.id, s2.id, s3.id] });

    // 2. Standalone image (1 slide, image card, non-cover title)
    const img = await uploadArtifact("post.png", PNG, "image/png");
    const imageCard = await portal.createCard("cafe-aurora", {
      title: "Post institucional",
      type: "image",
      caption: "Legenda imagem",
    });
    const imageReview = await sendDesignForReview(reviewDeps(), agentCtx(), {
      pages: [img.id],
      title: "Post institucional",
      portalClient: "cafe-aurora",
    });
    await f.db
      .update(schema.videoReviews)
      .set({ portalCard: imageCard.id })
      .where(eq(schema.videoReviews.id, imageReview.review.id));
    await decideVideoReview(reviewDeps(), f.owner.id, f.org.id, imageReview.review.id, { decision: "approve" });
    await deliverDesign({ ...reviewDeps(), portal }, imageReview.review.id, 1);
    expect(await portal.items()).toHaveLength(1);
    await uploadByHand(imageCard.id, { type: "image", artifactIds: [img.id] });

    // 3. Reel via sendForApproval with video + cover
    const vid = await uploadArtifact("tour.mp4", MP4, "video/mp4");
    const cov = await uploadArtifact("tour-capa.png", PNG, "image/png");
    const reelCard = await portal.createCard("cafe-aurora", {
      title: "Reel direto",
      type: "reel",
      caption: "Legenda reel",
      files: [{ id: vid.id, name: "tour.mp4" }],
    });
    const reelJob = await sendForApproval(
      portal,
      async (id) => (id === vid.id ? { name: "tour.mp4", bytes: MP4 } : { name: "tour-capa.png", bytes: PNG }),
      {
        client: "cafe-aurora",
        type: "reel",
        artifactIds: [vid.id],
        coverArtifactId: cov.id,
        card: reelCard.id,
      },
    );

    const items = await portal.items();
    expect(items).toHaveLength(3);
    expect(items.find((i) => i.type === "carousel")).toMatchObject({ files: 3, caption: "Legenda carrossel" });
    expect(items.find((i) => i.type === "image")).toMatchObject({ files: 1, caption: "Legenda imagem" });
    expect(items.find((i) => i.id === reelJob.item)).toMatchObject({
      type: "reel",
      video: true,
      files: 1,
      caption: "Legenda reel",
    });
  });

  test("embedded portal refuses reel with image file or missing blob, leaving card unconsumed and intact", async () => {
    await makeClient();
    const card = await portal.createCard("cafe-aurora", {
      title: "Reel protegido",
      type: "reel",
      files: [{ id: "vid-ref", name: "tour.mp4" }],
    });

    // Attempting to send an image as a reel fails before touching the card.
    const pngUpload = await portal.upload("capa.png", PNG);
    await expect(
      portal.send({ client: "cafe-aurora", type: "reel", files: [pngUpload], card: card.id }),
    ).rejects.toThrow("video file");

    // Attempting to send when a blob disappeared from storage fails and rolls back before touching the card.
    const videoUpload = await portal.upload("tour.mp4", MP4);
    blobs.objects.clear();
    await expect(
      portal.send({ client: "cafe-aurora", type: "reel", files: [videoUpload], card: card.id }),
    ).rejects.toThrow("missing from storage");

    // Card is still unconsumed (`item === null`) with its file untouched.
    const after = (await portal.cards("cafe-aurora")).find((c) => c.id === card.id);
    expect(after?.item).toBeNull();
    expect(after?.files).toEqual([{ id: "vid-ref", name: "tour.mp4" }]);
    expect(await portal.items()).toHaveLength(0);
  });

  test("unverified post at remote portal (incomplete files for carousel, missing cover/video for reel, missing item for image) unlinks card instead of consuming it", async () => {
    // 1. Carousel where portal only recorded 1 of 2 files -> verification fails and card is unlinked.
    const s1 = await uploadArtifact("c1.png", PNG, "image/png");
    const s2 = await uploadArtifact("c2.png", PNG, "image/png");
    const brokenCarouselPortal = createFakeApprovalPortal();
    const carouselCard = await brokenCarouselPortal.createCard("cafe-aurora", {
      title: "Carrossel incompleto",
      type: "carousel",
      files: [{ id: s1.id, name: "c1.png" }],
    });
    const origSend = brokenCarouselPortal.send;
    brokenCarouselPortal.send = async (input) => {
      const job = await origSend(input);
      const list = await brokenCarouselPortal.items();
      const post = list.find((i) => i.id === job.item);
      if (post) post.files = 1; // Simulate missing 2nd slide!
      return job;
    };
    const carReview = await sendDesignForReview(reviewDeps(brokenCarouselPortal), agentCtx(), {
      pages: [s1.id, s2.id],
      title: "Carrossel incompleto",
      portalClient: "cafe-aurora",
    });
    await f.db
      .update(schema.videoReviews)
      .set({ portalCard: carouselCard.id })
      .where(eq(schema.videoReviews.id, carReview.review.id));
    await decideVideoReview(reviewDeps(brokenCarouselPortal), f.owner.id, f.org.id, carReview.review.id, {
      decision: "approve",
    });
    await deliverDesign({ ...reviewDeps(brokenCarouselPortal), portal: brokenCarouselPortal }, carReview.review.id, 1);

    const carCardAfter = (await brokenCarouselPortal.cards("cafe-aurora")).find((c) => c.id === carouselCard.id);
    expect(carCardAfter?.item).toBeNull();
    expect(carCardAfter?.files.map((x) => x.id)).toContain(s1.id);

    // 2. Reel where portal returned post with missing cover -> sendForApproval rejects and unlinks card.
    const brokenReelPortal = createFakeApprovalPortal();
    const reelCard = await brokenReelPortal.createCard("cafe-aurora", {
      title: "Reel sem capa confirmada",
      type: "reel",
      files: [{ id: "v1", name: "reel.mp4" }],
    });
    const origReelSend = brokenReelPortal.send;
    brokenReelPortal.send = async (input) => {
      const job = await origReelSend(input);
      const post = (await brokenReelPortal.items()).find((i) => i.id === job.item);
      if (post) post.missing = ["cover"];
      return job;
    };
    await expect(
      sendForApproval(
        brokenReelPortal,
        async (id) => (id === "v1" ? { name: "reel.mp4", bytes: MP4 } : { name: "capa.png", bytes: PNG }),
        {
          client: "cafe-aurora",
          type: "reel",
          artifactIds: ["v1"],
          coverArtifactId: "c1",
          card: reelCard.id,
        },
      ),
    ).rejects.toThrow("capa");
    expect((await brokenReelPortal.cards("cafe-aurora")).find((c) => c.id === reelCard.id)?.item).toBeNull();

    // 3. Standalone image where portal job returns an item id that never appeared in portal.items() -> unlinks card.
    const brokenImagePortal = createFakeApprovalPortal();
    const imgCard = await brokenImagePortal.createCard("cafe-aurora", {
      title: "Post sumido",
      type: "image",
      files: [{ id: "img1", name: "post.png" }],
    });
    const origImgSend = brokenImagePortal.send;
    brokenImagePortal.send = async (input) => {
      const job: PortalJob = await origImgSend(input);
      await brokenImagePortal.deleteItem(input.client, job.item as string);
      return job;
    };
    await expect(
      sendForApproval(brokenImagePortal, async () => ({ name: "post.png", bytes: PNG }), {
        client: "cafe-aurora",
        type: "image",
        artifactIds: ["img1"],
        card: imgCard.id,
      }),
    ).rejects.toThrow("não foi encontrado");
    expect((await brokenImagePortal.cards("cafe-aurora")).find((c) => c.id === imgCard.id)?.item).toBeNull();
    expect((await brokenImagePortal.cards("cafe-aurora")).find((c) => c.id === imgCard.id)?.files).toEqual([
      { id: "img1", name: "post.png" },
    ]);
  });
});

describe("case (d): card files are never deleted and always go to recoverable backup (reel, carousel, image)", () => {
  test("reel: removing files, deleting card, or deleting sent item backs up every file and restores them cleanly", async () => {
    await makeClient();
    const video = await uploadArtifact("Tour Visita.mp4", MP4, "video/mp4");
    const cover = await uploadArtifact("capa-v4.png", PNG, "image/png");
    const card = await portal.createCard("cafe-aurora", {
      title: "Tour virtual Casa Ipê",
      type: "reel",
      caption: "Legenda reel",
      files: [
        { id: video.id, name: "Tour Visita.mp4" },
        { id: cover.id, name: "capa-v4.png" },
      ],
    });

    // 1. Removing the video from card.files writes a recoverable backup instead of losing it.
    await portal.updateCard(card.id, { files: [{ id: cover.id, name: "capa-v4.png" }] }, f.owner.id);
    const afterRemove = await listCardFileBackups(f.db, f.org.id, { cardId: card.id });
    expect(afterRemove).toHaveLength(1);
    expect(afterRemove[0]).toMatchObject({
      cardId: card.id,
      artifactId: video.id,
      fileName: "Tour Visita.mp4",
      reason: "file_removed",
    });

    // Restoring puts the video back onto the existing card alongside the cover.
    const restoredOnCard = await restoreCardFiles(f.db, portal, f.org.id, card.id, f.owner.id);
    expect(restoredOnCard?.restoredCount).toBe(1);
    expect(restoredOnCard?.card.files.map((x) => x.id)).toEqual([cover.id, video.id]);

    // 2. Deleting the card backs up BOTH files + full snapshot and lets us recover the whole card.
    await portal.deleteCard(card.id, f.owner.id);
    expect((await portal.cards("cafe-aurora")).find((c) => c.id === card.id)).toBeUndefined();
    const afterDelete = await listCardFileBackups(f.db, f.org.id, { cardId: card.id });
    const deletedRows = afterDelete.filter((b) => b.reason === "card_deleted");
    expect(deletedRows.map((b) => b.artifactId).sort()).toEqual([cover.id, video.id].sort());

    const recreated = await restoreCardFiles(f.db, portal, f.org.id, card.id, f.owner.id);
    expect(recreated?.card.title).toBe("Tour virtual Casa Ipê");
    expect(recreated?.card.type).toBe("reel");
    expect(recreated?.card.caption).toBe("Legenda reel");
    expect(recreated?.card.files.map((x) => x.id).sort()).toEqual([cover.id, video.id].sort());

    // 3. Deleting a sent reel post keeps its blobs intact in storage (never calls blobs.delete) and records backup.
    const upVid = await portal.upload("Tour Visita.mp4", MP4);
    const upCov = await portal.upload("capa-v4.png", PNG);
    const job = await portal.send({
      client: "cafe-aurora",
      type: "reel",
      files: [upVid],
      cover: upCov,
      card: recreated?.card.id,
    });
    const postFilesBefore = await f.db
      .select()
      .from(schema.portalPostFiles)
      .where(eq(schema.portalPostFiles.postId, job.item as string));
    expect(postFilesBefore).toHaveLength(2);
    await portal.deleteItem("cafe-aurora", job.item as string, f.owner.id);
    // Blobs MUST still be present and recoverable!
    for (const pf of postFilesBefore) {
      expect(await blobs.get(pf.blobKey)).not.toBeNull();
    }
    const itemBackups = await listCardFileBackups(f.db, f.org.id, { cardId: recreated?.card.id });
    expect(itemBackups.some((b) => b.reason === "item_deleted" && b.blobKey === postFilesBefore[0]?.blobKey)).toBe(
      true,
    );
  });

  test("carousel: sendNewVersion preserves prior files and safeDeleteCard backs up all slides for recovery", async () => {
    const fake = createFakeApprovalPortal({
      items: [
        {
          client: "cafe-aurora",
          id: "up-car-1",
          title: "Carrossel",
          type: "carousel",
          status: "adjust_requested",
          scheduledFor: null,
          publishedAt: null,
          createdAt: null,
          updatedAt: null,
          editor: null,
          caption: "",
          files: 2,
          video: false,
          version: 1,
          missing: [],
          released: false,
          lastNote: null,
          postUrl: null,
          link: "https://portal.example/i/cafe-aurora/up-car-1",
        },
      ],
    });
    const card = await fake.createCard("cafe-aurora", {
      title: "Carrossel",
      type: "carousel",
      item: "up-car-1",
      files: [
        { id: "old-1", name: "slide-old-1.png" },
        { id: "old-2", name: "slide-old-2.png" },
      ],
    });

    await sendNewVersion(fake, async (id) => ({ name: `${id}.png`, bytes: PNG }), {
      client: "cafe-aurora",
      item: "up-car-1",
      artifactIds: ["new-1", "new-2"],
      note: "Ajustado",
    });
    const updated = (await fake.cards("cafe-aurora")).find((c) => c.id === card.id);
    // New slides lead AND old slides remain preserved (never dropped).
    expect(updated?.files.map((x) => x.id)).toEqual(["new-1", "new-2", "old-1", "old-2"]);

    // Deleting the carousel card via safeDeleteCard backs up all 4 files and restores them.
    await safeDeleteCard(f.db, fake, f.org.id, card.id, f.owner.id);
    expect((await fake.cards("cafe-aurora")).find((c) => c.id === card.id)).toBeUndefined();
    const backups = await listCardFileBackups(f.db, f.org.id, { cardId: card.id });
    expect(backups).toHaveLength(4);
    const restored = await restoreCardFiles(f.db, fake, f.org.id, card.id, f.owner.id);
    expect(restored?.card.type).toBe("carousel");
    expect(restored?.card.files.map((x) => x.id).sort()).toEqual(["new-1", "new-2", "old-1", "old-2"].sort());
  });

  test("image: removing file or deleting image card backs up file and restores it", async () => {
    await makeClient();
    const img = await uploadArtifact("arte-final.png", PNG, "image/png");
    const card = await portal.createCard("cafe-aurora", {
      title: "Post unico",
      type: "image",
      caption: "Legenda unica",
      files: [{ id: img.id, name: "arte-final.png" }],
    });

    await portal.deleteCard(card.id, f.owner.id);
    const backups = await listCardFileBackups(f.db, f.org.id, { cardId: card.id });
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatchObject({
      cardId: card.id,
      artifactId: img.id,
      fileName: "arte-final.png",
      reason: "card_deleted",
    });

    const restored = await restoreCardFiles(f.db, portal, f.org.id, card.id, f.owner.id);
    expect(restored?.card).toMatchObject({
      title: "Post unico",
      type: "image",
      caption: "Legenda unica",
    });
    expect(restored?.card.files).toEqual([{ id: img.id, name: "arte-final.png" }]);
  });

  test("pending video review receives approved cover, approvedOnCard keeps extension, and tieSentCards skips non-video items", async () => {
    await makeClient();
    const video = await uploadArtifact("Tour Visita.mp4", MP4, "video/mp4");
    const cover = await uploadArtifact("capa-v4.png", PNG, "image/png");
    const card = await portal.createCard("cafe-aurora", {
      title: "Reel completo",
      type: "reel",
    });

    // Pending (unapproved) video review on the same card.
    const vidRev = await sendForReview(reviewDeps(), agentCtx(), {
      artifactId: video.id,
      title: "Video sem extensao no titulo",
    });
    await f.db
      .update(schema.videoReviews)
      .set({ portalClient: "cafe-aurora", portalCard: card.id })
      .where(eq(schema.videoReviews.id, vidRev.review.id));

    // Approving cover while video is still pending saves cover on card AND records cover on the video review.
    const coverRev = await sendDesignForReview(reviewDeps(), agentCtx(), {
      pages: [cover.id],
      title: "Capa do reel completo",
      portalClient: "cafe-aurora",
    });
    await f.db
      .update(schema.videoReviews)
      .set({ portalCard: card.id })
      .where(eq(schema.videoReviews.id, coverRev.review.id));

    await decideVideoReview(reviewDeps(), f.owner.id, f.org.id, coverRev.review.id, { decision: "approve" });
    expect(await portal.items()).toHaveLength(0);

    const [vidRowAfterCover] = await f.db
      .select({ post: schema.videoReviews.post })
      .from(schema.videoReviews)
      .where(eq(schema.videoReviews.id, vidRev.review.id));
    expect(vidRowAfterCover?.post).toMatchObject({ cover: cover.id, coverOk: true, noCover: false });

    // Approving video review keeps .mp4 extension on card.files even when review/artifact title lacked extension.
    await f.db.update(schema.artifacts).set({ title: "Tour Visita" }).where(eq(schema.artifacts.id, video.id));
    await decideVideoReview(reviewDeps(), f.owner.id, f.org.id, vidRev.review.id, { decision: "approve" });
    const cardAfter = (await portal.cards("cafe-aurora")).find((c) => c.id === card.id);
    expect(cardAfter?.files.find((x) => x.id === video.id)?.name).toBe("Tour Visita.mp4");

    // tieSentCards must NEVER mark a video review as sent when the portal item has video: false.
    await tieSentCards(
      f.db,
      f.org.id,
      [{ id: card.id, client: "cafe-aurora", item: "up-wrong-img", task: null }],
      new Map([["cafe-aurora/up-wrong-img", { video: false }]]),
    );
    const [vidAfterWrong] = await f.db
      .select({ delivery: schema.videoReviews.delivery })
      .from(schema.videoReviews)
      .where(eq(schema.videoReviews.id, vidRev.review.id));
    expect(vidAfterWrong?.delivery).toBeNull();

    const tiedGood = await tieSentCards(
      f.db,
      f.org.id,
      [{ id: card.id, client: "cafe-aurora", item: "up-real-reel", task: null }],
      new Map([["cafe-aurora/up-real-reel", { video: true }]]),
    );
    expect(tiedGood).toBe(1);
    const [vidAfterGood] = await f.db
      .select({ delivery: schema.videoReviews.delivery })
      .from(schema.videoReviews)
      .where(eq(schema.videoReviews.id, vidRev.review.id));
    expect(vidAfterGood?.delivery).toMatchObject({ state: "sent", item: "up-real-reel" });
  });

  test("portalPlan marks portalVerified only when the post is live with files, and verifyDonePortalJob fails missing posts", async () => {
    await makeClient();
    const img = await uploadArtifact("arte.png", PNG, "image/png");
    const card = await portal.createCard("cafe-aurora", {
      title: "Card verificado",
      type: "image",
      caption: "Legenda",
      files: [{ id: img.id, name: "arte.png" }],
    });

    const job = await uploadByHand(card.id, { type: "image", artifactIds: [img.id] });
    expect(job.state).toBe("done");
    expect(job.item).toBeTruthy();

    const planLive = await portalPlan(portal, "cafe-aurora");
    const cardLive = planLive.unlisted.find((c) => c.id === card.id);
    expect(cardLive).toMatchObject({ stage: "approval", portalVerified: true });

    // Once archived off the portal, portal.items() omits it and portalVerified becomes false.
    await portal.archiveItem?.("cafe-aurora", job.item as string, f.owner.id);
    const planArchived = await portalPlan(portal, "cafe-aurora");
    const cardArchived = planArchived.unlisted.find((c) => c.id === card.id);
    expect(cardArchived?.portalVerified).toBe(false);

    // verifyDonePortalJob turns an unverified done job into failed and unlinks the prematurely consumed card.
    const checked = await verifyDonePortalJob(portal, job, f.owner.id);
    expect(checked.state).toBe("failed");
    expect(checked.error).toContain("não foi encontrado no portal");
    const cardUnlinked = (await portal.cards("cafe-aurora")).find((c) => c.id === card.id);
    expect(cardUnlinked?.item).toBeNull();
  });
});
