import { afterEach, describe, expect, test } from "bun:test";
import type { ApprovalPortal, PortalJob } from "@talos/adapters";
import { and, desc, eq, schema } from "@talos/db";
import {
  afterApproveOf,
  createFileArtifact,
  DESIGN_DELIVER_JOB,
  decideVideoReview,
  deliverDesign,
  getVideoReview,
  sendDesignForReview,
  setAfterApprove,
  type VideoReviewDeps,
} from "../src";
import { type Fixture, setup } from "./fixtures";

/**
 * After "Aprovar" on a design piece (docs/adr/doug-0010-design-review.md §8, docs/adr/doug-0162-manual-client-approval-upload.md):
 * the approved slides, cover and caption go on the Gestão card, and nothing goes to the client's approval portal.
 */

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9]);

/** A portal that answers at once and writes down what it was asked. */
function fakePortal(
  card: {
    id: string;
    date: string | null;
    caption?: string;
    type?: "reel" | "carousel" | "image" | "story";
    files?: { id: string; name: string }[];
    item?: string | null;
  } | null,
) {
  const calls: string[] = [];
  const captions: (string | undefined)[] = [];
  const sends: { type: string; files: string[]; cover?: string; caption?: string; card?: string }[] = [];
  const job: PortalJob = {
    id: "job-1",
    state: "done",
    client: "cafe-aurora",
    item: "item-9",
    title: "Post",
    missing: [],
    link: "https://portal.example/p/item-9",
    error: null,
  };
  const portal = {
    upload: async (name: string) => {
      calls.push(`upload ${name}`);
      return `file-${name}`;
    },
    send: async (input: {
      client: string;
      type: string;
      files: string[];
      cover?: string;
      card?: string;
      key?: string;
      caption?: string;
    }) => {
      captions.push(input.caption);
      sends.push({
        type: input.type,
        files: input.files,
        cover: input.cover,
        caption: input.caption,
        card: input.card,
      });
      calls.push(`send ${input.client} ${input.type} ${input.files.length} card=${input.card ?? "-"} key=${input.key}`);
      return job;
    },
    job: async () => job,
    editItem: async (_c: string, item: string, edit: { status?: string }) => {
      calls.push(`edit ${item} ${edit.status}`);
    },
    scheduleItem: async (_c: string, item: string, when: string) => {
      calls.push(`schedule ${item} ${when}`);
    },
    cards: async () => (card ? [{ files: [], item: null, type: "image", ...card, client: "cafe-aurora" }] : []),
    updateCard: async (
      id: string,
      patch: { files?: { id: string; name: string }[]; item?: string | null; caption?: string },
    ) => {
      if (card && card.id === id) {
        if (patch.files !== undefined) card.files = patch.files;
        if (patch.item !== undefined) card.item = patch.item;
        if (patch.caption !== undefined) card.caption = patch.caption;
      }
      return card ? { files: [], item: null, type: "image", ...card, client: "cafe-aurora" } : null;
    },
  } as unknown as ApprovalPortal;
  return { portal, calls, captions, sends };
}

const deps = (portal: ApprovalPortal | null): VideoReviewDeps => ({
  db: f.db,
  pubsub: f.pubsub,
  artifacts: f.artifactDeps,
  engines: () => [],
  publicUrl: "https://doug.example",
  portal,
});

const ctx = () => ({
  orgId: f.org.id,
  agentId: f.agent.id,
  runId: crypto.randomUUID(),
  channelId: f.general.id,
  threadRootId: "",
  triggerMessageId: "",
});

async function approvedPiece(portal: ApprovalPortal | null, card: string | null, caption?: string) {
  const slides = [];
  for (const name of ["01.png", "02.png"]) {
    slides.push(
      await createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
        title: name,
        name,
        bytes: PNG,
        contentType: "image/png",
        channelId: f.general.id,
      }),
    );
  }
  const sent = await sendDesignForReview(deps(portal), ctx(), {
    pages: slides.map((s) => s.id),
    title: "Casa Ipê vendida",
    portalClient: "cafe-aurora",
  });
  if (card)
    await f.db.update(schema.videoReviews).set({ portalCard: card }).where(eq(schema.videoReviews.id, sent.review.id));
  await decideVideoReview(deps(portal), f.owner.id, f.org.id, sent.review.id, {
    decision: "approve",
    ...(caption !== undefined ? { caption } : {}),
  });
  return sent.review.id;
}

const lastBody = async () => {
  const [row] = await f.db
    .select({ body: schema.messages.body })
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, f.org.id), eq(schema.messages.channelId, f.general.id)))
    .orderBy(desc(schema.messages.createdAt))
    .limit(1);
  return row?.body ?? "";
};

describe("design delivery", () => {
  test("each client is `portal` until the team says `direct`", async () => {
    f = await setup();
    expect(await afterApproveOf(f.db, f.org.id, "vento-sul")).toBe("portal");
    await setAfterApprove(f.db, f.org.id, "vento-sul", "direct", f.owner.id);
    expect(await afterApproveOf(f.db, f.org.id, "vento-sul")).toBe("direct");
    await setAfterApprove(f.db, f.org.id, "vento-sul", "portal", f.owner.id);
    expect(await afterApproveOf(f.db, f.org.id, "vento-sul")).toBe("portal");
  });

  test("approved for a `portal` client: the slides are saved on the card, never uploaded to the client on their own", async () => {
    f = await setup({ rightHand: true });
    const card = { id: "card-7", date: null, files: [] as { id: string; name: string }[] };
    const { portal, calls } = fakePortal(card);
    const id = await approvedPiece(portal, "card-7");
    // The decision tells the agent the piece is on the card and that uploading to the client is a person's.
    const decision = await lastBody();
    expect(decision).toContain("A peça aprovada está guardada no cartão da Gestão de projetos (cafe-aurora)");
    expect(decision).toContain("Não suba ao portal de aprovação do cliente");
    const jobs = await f.db
      .select()
      .from(schema.outbox)
      .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, DESIGN_DELIVER_JOB)));
    expect(jobs).toEqual([]);
    expect(card.files.map((x) => x.name)).toEqual(["01.png", "02.png"]);

    // A job queued before this change keeps the files on the card and sends nothing.
    await deliverDesign({ ...deps(portal), portal }, id, 1);
    expect(calls.filter((c) => c.startsWith("send") || c.startsWith("upload"))).toEqual([]);
    const view = await getVideoReview(deps(portal), f.owner.id, f.org.id, id);
    expect(view.portal).toMatchObject({ client: "cafe-aurora", afterApprove: "portal" });
    expect(view.delivery).toBeNull();
  });

  test("the caption confirmed beside Aprovar is saved on the card, the card's own kept otherwise", async () => {
    f = await setup({ rightHand: true });
    const card = { id: "card-7", date: null, caption: "Vendida! #casaipe" };
    const { portal, sends } = fakePortal(card);
    // Approving with no caption of its own keeps the card's.
    const first = await approvedPiece(portal, "card-7");
    await deliverDesign({ ...deps(portal), portal }, first, 1);
    expect(card.caption).toBe("Vendida! #casaipe");

    // The caption confirmed beside Aprovar becomes the card's, and nothing goes to the client.
    const second = await approvedPiece(portal, "card-7", "  Outra legenda  ");
    expect(card.caption).toBe("Outra legenda");
    expect(await lastBody()).toContain("A peça aprovada e a legenda estão guardadas no cartão");
    await deliverDesign({ ...deps(portal), portal }, second, 1);
    expect(sends).toEqual([]);
  });

  test("before Aprovar, the review shows the card's caption", async () => {
    f = await setup({ rightHand: true });
    const { portal } = fakePortal({ id: "card-7", date: null, caption: "Do cartão" });
    const slide = await createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "01.png",
      name: "01.png",
      bytes: PNG,
      contentType: "image/png",
      channelId: f.general.id,
    });
    const sent = await sendDesignForReview(deps(portal), ctx(), {
      pages: [slide.id],
      title: "Peça",
      portalClient: "cafe-aurora",
    });
    await f.db
      .update(schema.videoReviews)
      .set({ portalCard: "card-7" })
      .where(eq(schema.videoReviews.id, sent.review.id));
    const view = await getVideoReview(deps(portal), f.owner.id, f.org.id, sent.review.id);
    expect(view.portal?.caption).toBe("Do cartão");
  });

  test("approved for a `direct` client: nothing is sent, approved or scheduled at the portal", async () => {
    f = await setup({ rightHand: true });
    await setAfterApprove(f.db, f.org.id, "cafe-aurora", "direct", f.owner.id);
    const { portal, calls } = fakePortal({ id: "card-7", date: "2099-11-18T10:00" });
    const id = await approvedPiece(portal, "card-7");
    expect(await lastBody()).toContain("Não suba ao portal de aprovação do cliente");
    await deliverDesign({ ...deps(portal), portal }, id, 1);
    // Nothing is sent, approved or scheduled at the portal by the team's approval: the card holds the piece.
    expect(calls).toEqual([]);
  });

  test("no portal on the server, or no client known: the agent delivers as before", async () => {
    f = await setup();
    const id = await approvedPiece(null, null);
    const [job] = await f.db
      .select()
      .from(schema.outbox)
      .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, DESIGN_DELIVER_JOB)));
    expect(job).toBeUndefined();
    expect(await lastBody()).not.toContain("portal");
    void id;
  });

  test("cover approved on a reel card with an approved video is saved on the card and as the video's cover, never uploaded on its own", async () => {
    f = await setup({ rightHand: true });
    const videoFile = await createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Tour virtual Casa Mar.mp4",
      name: "tour-casa-mar.mp4",
      bytes: new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]),
      contentType: "video/mp4",
      channelId: f.general.id,
    });
    const coverFile = await createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Vento Sul · Capa do reel Tour virtual · Casa Mar · V4",
      name: "capa-v4.png",
      bytes: PNG,
      contentType: "image/png",
      channelId: f.general.id,
    });
    const card = {
      id: "card-tour-1",
      date: null,
      caption: "Casa Mar, room by room.",
      type: "reel" as const,
      files: [{ id: videoFile.id, name: "Tour virtual Casa Mar.mp4" }],
      item: null as string | null,
    };
    const { portal, calls, sends } = fakePortal(card);

    const [task] = await f.db
      .insert(schema.issues)
      .values({
        orgId: f.org.id,
        number: 278,
        title: "Tour virtual Casa Mar",
        status: "in_review",
        source: { type: "portal", client: "cafe-aurora", cardId: card.id },
        createdByType: "user",
        createdById: f.owner.id,
      })
      .returning();
    if (!task) throw new Error("no task");

    const [videoReview] = await f.db
      .insert(schema.videoReviews)
      .values({
        orgId: f.org.id,
        senderUserId: f.owner.id,
        taskId: task.id,
        channelId: f.general.id,
        medium: "video",
        title: "Tour virtual Casa Mar",
        client: "cafe-aurora",
        portalClient: "cafe-aurora",
        portalCard: card.id,
        status: "approved",
        version: 1,
      })
      .returning();
    if (!videoReview) throw new Error("no video review");
    await f.db.insert(schema.videoReviewVersions).values({
      orgId: f.org.id,
      reviewId: videoReview.id,
      version: 1,
      artifactId: videoFile.id,
    });

    const sent = await sendDesignForReview(deps(portal), ctx(), {
      pages: [coverFile.id],
      title: "Vento Sul · Capa do reel Tour virtual · Casa Mar",
      task: "#278",
    });

    await decideVideoReview(deps(portal), f.owner.id, f.org.id, sent.review.id, { decision: "approve" });

    // The approval queues no delivery: the reel goes to the client only when a person uploads the card.
    const jobs = await f.db
      .select()
      .from(schema.outbox)
      .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, DESIGN_DELIVER_JOB)));
    expect(jobs).toEqual([]);
    await deliverDesign({ ...deps(portal), portal }, sent.review.id, 1);
    expect(sends).toEqual([]);
    expect(calls).toEqual([]);

    // The card is still on the board and keeps the video AND the approved cover (with image extension for SendDialog).
    expect((await portal.cards("cafe-aurora")).find((c) => c.id === card.id)).toBeDefined();
    expect(card.files.map((x) => x.id)).toEqual([videoFile.id, coverFile.id]);
    expect(card.files[1]?.name).toMatch(/\.png$/i);
    expect(card.caption).toBe("Casa Mar, room by room.");

    // The cover is the video's cover now, ready for the manual reel upload, and the video was never sent.
    const [updatedVideo] = await f.db
      .select({ delivery: schema.videoReviews.delivery, post: schema.videoReviews.post })
      .from(schema.videoReviews)
      .where(eq(schema.videoReviews.id, videoReview.id));
    expect(updatedVideo?.delivery).toBeNull();
    expect(updatedVideo?.post).toMatchObject({ cover: coverFile.id, coverOk: true });
    expect(await lastBody()).toContain("como a capa do vídeo do post");
  });

  test("cover approved on a default-image card that has a video file stays on the card beside it, never sent as an image", async () => {
    f = await setup({ rightHand: true });
    const videoFile = await createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Vídeo sem extensão no título",
      name: "openhouse.mov",
      bytes: new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]),
      contentType: "video/quicktime",
      channelId: f.general.id,
    });
    const coverFile = await createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Arte capa",
      name: "capa.png",
      bytes: PNG,
      contentType: "image/png",
      channelId: f.general.id,
    });
    // Card left at default type "image", holding a video artifact whose title has no .mov extension!
    const card = {
      id: "card-openhouse-1",
      date: null,
      type: "image" as const,
      files: [{ id: videoFile.id, name: "Vídeo sem extensão no título" }],
      item: null as string | null,
    };
    const { portal, calls, sends } = fakePortal(card);
    const sent = await sendDesignForReview(deps(portal), ctx(), {
      pages: [coverFile.id],
      title: "Openhouse Casa Mar",
      portalClient: "cafe-aurora",
    });
    await f.db
      .update(schema.videoReviews)
      .set({ portalCard: card.id })
      .where(eq(schema.videoReviews.id, sent.review.id));

    await decideVideoReview(deps(portal), f.owner.id, f.org.id, sent.review.id, { decision: "approve" });
    await deliverDesign({ ...deps(portal), portal }, sent.review.id, 1);

    // Never an upload of its own, as an image or anything else: the cover waits on the card beside the video.
    expect(sends).toEqual([]);
    expect(calls).toEqual([]);
    // Nothing is lost: the card stays and keeps the video and the cover.
    expect((await portal.cards("cafe-aurora")).find((c) => c.id === card.id)).toBeDefined();
    expect(card.files.map((x) => x.id)).toEqual([videoFile.id, coverFile.id]);
  });

  test("cover approved on a reel card with no video yet, or on a card already sent, or unlinked reel cover never uploads as standalone image", async () => {
    f = await setup({ rightHand: true });
    const coverFile = await createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "Capa.png",
      name: "capa.png",
      bytes: PNG,
      contentType: "image/png",
      channelId: f.general.id,
    });

    // 1. Reel card with no video yet
    const reelCard = { id: "card-reel-empty", date: null, type: "reel" as const, files: [], item: null };
    const p1 = fakePortal(reelCard);
    const r1 = await sendDesignForReview(deps(p1.portal), ctx(), {
      pages: [coverFile.id],
      title: "Capa 1",
      portalClient: "cafe-aurora",
    });
    await f.db
      .update(schema.videoReviews)
      .set({ portalCard: reelCard.id })
      .where(eq(schema.videoReviews.id, r1.review.id));
    await decideVideoReview(deps(p1.portal), f.owner.id, f.org.id, r1.review.id, { decision: "approve" });
    await deliverDesign({ ...deps(p1.portal), portal: p1.portal }, r1.review.id, 1);
    expect(p1.calls).toEqual([]);

    // 2. Card already sent to portal (card.item set)
    const sentCard = { id: "card-already-sent", date: null, type: "image" as const, files: [], item: "up-existing" };
    const p2 = fakePortal(sentCard);
    const r2 = await sendDesignForReview(deps(p2.portal), ctx(), {
      pages: [coverFile.id],
      title: "Post já enviado",
      portalClient: "cafe-aurora",
    });
    await f.db
      .update(schema.videoReviews)
      .set({ portalCard: sentCard.id })
      .where(eq(schema.videoReviews.id, r2.review.id));
    await decideVideoReview(deps(p2.portal), f.owner.id, f.org.id, r2.review.id, { decision: "approve" });
    await deliverDesign({ ...deps(p2.portal), portal: p2.portal }, r2.review.id, 1);
    expect(p2.calls).toEqual([]);

    // 3. Unlinked 1-slide reel cover by title
    const p3 = fakePortal(null);
    const r3 = await sendDesignForReview(deps(p3.portal), ctx(), {
      pages: [coverFile.id],
      title: "Vento Sul · Capa do reel Tour virtual · Casa Mar",
      portalClient: "cafe-aurora",
    });
    await decideVideoReview(deps(p3.portal), f.owner.id, f.org.id, r3.review.id, { decision: "approve" });
    await deliverDesign({ ...deps(p3.portal), portal: p3.portal }, r3.review.id, 1);
    expect(p3.calls).toEqual([]);
  });

  test("a delivery job queued before uploads were manual never calls the portal's send", async () => {
    f = await setup({ rightHand: true });
    const slide = await createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: "slide-1.png",
      name: "slide-1.png",
      bytes: PNG,
      contentType: "image/png",
      channelId: f.general.id,
    });
    const asked: string[] = [];
    const card = { id: "card-old", date: null, files: [] as { id: string; name: string }[] };
    const base = fakePortal(card).portal;
    const portal = {
      ...base,
      upload: async () => {
        asked.push("upload");
        return "f-1";
      },
      send: async () => {
        asked.push("send");
        throw new Error("must not be called");
      },
    } as unknown as ApprovalPortal;
    const sent = await sendDesignForReview(deps(portal), ctx(), {
      pages: [slide.id],
      title: "Carrossel antigo",
      portalClient: "cafe-aurora",
    });
    await f.db
      .update(schema.videoReviews)
      .set({ portalCard: card.id })
      .where(eq(schema.videoReviews.id, sent.review.id));
    await decideVideoReview(deps(portal), f.owner.id, f.org.id, sent.review.id, { decision: "approve" });
    // As a job left in the outbox by an older server would find it.
    await f.db
      .update(schema.videoReviews)
      .set({ delivery: { state: "sending", at: new Date().toISOString() } })
      .where(eq(schema.videoReviews.id, sent.review.id));
    await deliverDesign({ ...deps(portal), portal }, sent.review.id, 1);
    expect(asked).toEqual([]);
    expect(card.files.map((x) => x.id)).toEqual([slide.id]);
    const view = await getVideoReview(deps(portal), f.owner.id, f.org.id, sent.review.id);
    expect(view.delivery).toBeNull();
  });
});
