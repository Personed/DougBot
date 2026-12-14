import { afterEach, describe, expect, test } from "bun:test";
import { createMemoryBlobStore } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  clientDecision,
  clientDownload,
  clientPageData,
  clientPortalFile,
  clientPortalFileRange,
  clientPortalPage,
  createEmbeddedApprovalPortal,
  createFileArtifact,
  createPortalToolSource,
  decideVideoReview,
  deliverDesign,
  personPortalReader,
  sendDesignForReview,
  sendForApproval,
  type VideoReviewDeps,
} from "../src";
import { type Fixture, setup } from "./fixtures";

// One post per piece at the portal, posts taken off it and restored, and streaming a web video copy when present.
// On PGlite, with the server's own portal, a memory file store and no network.

const PUBLIC_URL = "https://acme.example";
const SECRET = "test-secret-".padEnd(48, "x");
const CLIENT = "cafe-aurora";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9]);

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const embedded = (blobs = createMemoryBlobStore()) =>
  createEmbeddedApprovalPortal({ db: f.db, blobs, publicUrl: PUBLIC_URL, secret: SECRET });
type Portal = ReturnType<typeof embedded>;

const deps = (portal: Portal): VideoReviewDeps => ({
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

async function slides(names: string[]) {
  const ids: string[] = [];
  for (const name of names) {
    const made = await createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: name,
      name,
      bytes: PNG,
      contentType: "image/png",
      channelId: f.general.id,
    });
    ids.push(made.id);
  }
  return ids;
}

/**
 * A design piece sent to Review and approved by the team: the approval only keeps it on its card, even when a legacy
 * delivery job still runs (docs/adr/doug-0162-manual-client-approval-upload.md). Nothing reaches the portal on its own.
 */
async function approveVersion(portal: Portal, pages: string[], reviewId?: string, card?: string) {
  const before = (await postsOf(portal)).map((p) => `${p.id}:${p.version}`);
  const sent = await sendDesignForReview(deps(portal), ctx(), {
    pages,
    ...(reviewId ? { reviewId } : { title: "05/12 · Carrossel Do armário ao look", portalClient: CLIENT }),
    ...(card ? { card } : {}),
  });
  await decideVideoReview(deps(portal), f.owner.id, f.org.id, sent.review.id, { decision: "approve" });
  await deliverDesign({ ...deps(portal), portal }, sent.review.id, sent.review.version);
  expect((await postsOf(portal)).map((p) => `${p.id}:${p.version}`)).toEqual(before);
  return sent.review.id;
}

/** A person uploads the card for the client's approval by hand, as the card's button does. */
async function uploadCard(portal: Portal, cardId: string, pages: string[]) {
  const card = (await portal.cards(CLIENT)).find((c) => c.id === cardId);
  return sendForApproval(portal, personPortalReader(f.artifactDeps, f.owner.id, f.org.id), {
    client: CLIENT,
    type: "carousel",
    artifactIds: pages,
    title: card?.title,
    caption: card?.caption || undefined,
    card: cardId,
    by: f.owner.name,
  });
}

const postsOf = async (portal: Portal) => (await portal.items()).filter((item) => item.client === CLIENT);
const upload = (portal: Portal, name: string) => portal.upload(name, PNG);

describe("portal: one post per piece", () => {
  test("two versions approved in a row end in a single post, with its caption and date, waiting on the client", async () => {
    f = await setup({ rightHand: true });
    const portal = embedded();
    const card = await portal.createCard(CLIENT, { title: "Carrossel 05/12", caption: "Legenda do cartão" });
    const v1 = await slides(["01.png", "02.png"]);
    const reviewId = await approveVersion(portal, v1, undefined, card.id);
    // The approved slides are on the card, and nothing went to the client until a person uploads it.
    expect((await portal.cards(CLIENT)).find((c) => c.id === card.id)?.files.map((x) => x.id)).toEqual(v1);
    expect(await postsOf(portal)).toEqual([]);
    await uploadCard(portal, card.id, v1);
    const [first] = await postsOf(portal);
    expect(first).toMatchObject({ version: 1, status: "sent", files: 2, caption: "Legenda do cartão" });
    // The client opened it, and the team had given it a day.
    const day = new Date("2026-12-05T12:00:00.000Z");
    await f.db
      .update(schema.portalPosts)
      .set({ status: "seen", scheduledFor: day })
      .where(eq(schema.portalPosts.id, first?.id ?? ""));

    const v2 = await slides(["01.png", "02.png", "03.png"]);
    await approveVersion(portal, v2, reviewId);
    await uploadCard(portal, card.id, v2);
    const after = await postsOf(portal);
    expect(after.length).toBe(1);
    expect(after[0]).toMatchObject({
      id: first?.id,
      version: 2,
      status: "sent",
      files: 3,
      caption: "Legenda do cartão",
      scheduledFor: day.toISOString(),
    });
    // The card stays tied to that one post.
    expect((await portal.cards(CLIENT)).find((c) => c.id === card.id)?.item).toBe(first?.id ?? null);
  });

  test("with no card, approving versions never posts anything to the client", async () => {
    f = await setup({ rightHand: true });
    const portal = embedded();
    const reviewId = await approveVersion(portal, await slides(["01.png"]));
    await approveVersion(portal, await slides(["01.png"]), reviewId);
    expect(await postsOf(portal)).toEqual([]);
  });

  test("a post the client already approved is never changed by a send: it fails and says why", async () => {
    f = await setup({ rightHand: true });
    const portal = embedded();
    const card = await portal.createCard(CLIENT, { title: "Frase 04/12" });
    const v1 = await slides(["01.png"]);
    const reviewId = await approveVersion(portal, v1, undefined, card.id);
    await uploadCard(portal, card.id, v1);
    const [first] = await postsOf(portal);
    await clientDecision(
      { db: f.db },
      { orgId: f.org.id, client: CLIENT },
      { postId: first?.id ?? "", decision: "approve" },
    );

    const v2 = await slides(["01.png"]);
    await approveVersion(portal, v2, reviewId);
    const job = await uploadCard(portal, card.id, v2).catch((error: Error) => ({
      state: "failed",
      error: error.message,
    }));
    const posts = await postsOf(portal);
    expect(posts.length).toBe(1);
    expect(posts[0]).toMatchObject({ id: first?.id, status: "approved", version: 1 });
    expect(job.state).toBe("failed");
    expect(String(job.error)).toContain("já foi aprovada pelo cliente");
  });

  test("the caption: a typed one replaces it, the card's only fills a post with none; a sent-back post turns adjusted", async () => {
    f = await setup();
    const portal = embedded();
    const card = await portal.createCard(CLIENT, { title: "Pergunta 10/12", caption: "Do cartão" });
    const a = await portal.send({
      client: CLIENT,
      type: "image",
      files: [await upload(portal, "a.png")],
      caption: "Do cartão",
      card: card.id,
    });
    const item = a.item ?? "";
    await portal.editItem(CLIENT, item, { caption: "Editada pela equipe" });
    const b = await portal.send({
      client: CLIENT,
      type: "image",
      files: [await upload(portal, "b.png")],
      caption: "Do cartão",
      card: card.id,
    });
    expect(b.item).toBe(item);
    expect((await postsOf(portal))[0]).toMatchObject({ version: 2, caption: "Editada pela equipe" });
    const c = await portal.send({
      client: CLIENT,
      type: "image",
      files: [await upload(portal, "c.png")],
      caption: "Nova legenda",
      replaces: item,
    });
    expect(c.item).toBe(item);
    expect((await postsOf(portal))[0]).toMatchObject({ version: 3, caption: "Nova legenda" });

    await clientDecision(
      { db: f.db },
      { orgId: f.org.id, client: CLIENT },
      { postId: item, decision: "adjust", text: "Trocar a cor" },
    );
    await portal.send({ client: CLIENT, type: "image", files: [await upload(portal, "d.png")], card: card.id });
    expect((await postsOf(portal))[0]).toMatchObject({ version: 4, status: "adjusted", caption: "Nova legenda" });

    // A send that names no card nor post is a new post, as before.
    const other = await portal.send({ client: CLIENT, type: "image", files: [await upload(portal, "e.png")] });
    expect(other.item).not.toBe(item);
    expect((await postsOf(portal)).length).toBe(2);
  });
});

describe("portal: taking a post off the portal", () => {
  test("taken off: out of the board, the client's page and decisions; listed, and brought back as it was", async () => {
    f = await setup();
    const portal = embedded();
    const card = await portal.createCard(CLIENT, { title: "Frase 11/12" });
    const a = await portal.send({
      client: CLIENT,
      type: "image",
      files: [await upload(portal, "a.png")],
      caption: "Legenda",
      card: card.id,
    });
    const item = a.item ?? "";
    await portal.archiveItem?.(CLIENT, item, f.owner.id, "duplicado");

    expect((await postsOf(portal)).map((p) => p.id)).not.toContain(item);
    const page = await clientPortalPage(f.db, { orgId: f.org.id, client: CLIENT, name: "Café", logo: null }, false);
    expect([...page.waiting, ...page.history].map((p) => p.id)).not.toContain(item);
    // The client's page reads clientPageData: the post is out of it too.
    const data = await clientPageData(f.db, { orgId: f.org.id, client: CLIENT, name: "Café", logo: null });
    expect(data.posts.map((p) => p.id)).not.toContain(item);
    await expect(
      clientDecision({ db: f.db }, { orgId: f.org.id, client: CLIENT }, { postId: item, decision: "approve" }),
    ).rejects.toThrow();
    const archived = (await portal.archivedItems?.(CLIENT)) ?? [];
    expect(archived.map((p) => p.id)).toEqual([item]);
    expect(archived[0]?.archivedBy).toBe(f.owner.id);

    // A send of the same card now goes up as a new post: the one taken off isn't brought back by it.
    const again = await portal.send({
      client: CLIENT,
      type: "image",
      files: [await upload(portal, "b.png")],
      card: card.id,
    });
    expect(again.item).not.toBe(item);

    await portal.restoreItem?.(CLIENT, item);
    const back = (await postsOf(portal)).find((p) => p.id === item);
    expect(back).toMatchObject({ version: 1, caption: "Legenda", status: "sent" });
    await expect(portal.restoreItem?.(CLIENT, item) ?? Promise.resolve()).rejects.toThrow();
  });

  test("a scheduled post can't be taken off", async () => {
    f = await setup();
    const portal = embedded();
    const a = await portal.send({ client: CLIENT, type: "image", files: [await upload(portal, "a.png")] });
    const item = a.item ?? "";
    await clientDecision({ db: f.db }, { orgId: f.org.id, client: CLIENT }, { postId: item, decision: "approve" });
    await portal.scheduleItem(CLIENT, item, "2099-12-05T12:00:00-03:00");
    await expect(portal.archiveItem?.(CLIENT, item) ?? Promise.resolve()).rejects.toThrow();
  });

  test("the agents' portal_archive tool takes off, lists and brings back", async () => {
    f = await setup();
    const portal = embedded();
    const a = await portal.send({
      client: CLIENT,
      type: "image",
      files: [await upload(portal, "a.png")],
      title: "Duplicado",
    });
    const item = a.item ?? "";
    const source = createPortalToolSource({ portal, artifacts: f.artifactDeps, here: async () => true });
    const run = { ...ctx(), db: f.db, background: false } as never;
    const tool = (await source.tools(run)).find((t) => t.name === "portal_archive");
    expect(tool).toBeDefined();
    const off = await tool?.execute({ action: "archive", client: CLIENT, item, reason: "duplicado" }, run);
    expect(off?.isError).toBeFalsy();
    expect((await postsOf(portal)).length).toBe(0);
    const listed = await tool?.execute({ action: "list", client: CLIENT }, run);
    expect(String(listed?.content)).toContain(item);
    await tool?.execute({ action: "restore", client: CLIENT, item }, run);
    expect((await postsOf(portal)).length).toBe(1);
  });
});

describe("portal: video streaming web copy", () => {
  test("clientPortalFileRange serves <blobKey>.portal.mp4 when present while clientDownload keeps original bytes", async () => {
    f = await setup();
    const blobs = createMemoryBlobStore();
    const portal = embedded(blobs);
    const original = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x71, 0x74]);
    const webCopy = new Uint8Array([0x00, 0x00, 0x00, 0x14, 0x6d, 0x70, 0x34, 0x32]);
    const up = await portal.upload("reel.mp4", original);
    const job = await portal.send({ client: CLIENT, type: "reel", files: [up], title: "Reel com cópia" });
    const postId = job.item ?? "";
    const [file] = await f.db.select().from(schema.portalPostFiles).where(eq(schema.portalPostFiles.postId, postId));
    expect(file).toBeDefined();

    await blobs.put(`${file?.blobKey}.portal.mp4`, webCopy, { contentType: "video/mp4" });

    const streamed = await clientPortalFileRange(
      { db: f.db, blobs },
      { orgId: f.org.id, client: CLIENT },
      file?.id as string,
      "bytes=0-",
    );
    expect(streamed).not.toBe("bad");
    if (streamed && streamed !== "bad") {
      expect(streamed.contentType).toBe("video/mp4");
      expect(streamed.size).toBe(webCopy.length);
      expect(streamed.body).toEqual(webCopy);
    }

    const direct = await clientPortalFile({ db: f.db, blobs }, { orgId: f.org.id, client: CLIENT }, file?.id as string);
    expect(direct?.body).toEqual(original);

    const downloaded = await clientDownload(
      { db: f.db, blobs },
      { orgId: f.org.id, client: CLIENT, name: "Café", logo: null },
      postId,
    );
    expect(new Uint8Array(downloaded.body)).toEqual(original);
  });
});
