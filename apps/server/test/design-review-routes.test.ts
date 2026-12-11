import { afterEach, expect, test } from "bun:test";
import { schema } from "@talos/db";
import { createFileArtifact, sendDesignForReview } from "@talos/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

/** Design review over HTTP (docs/adr/doug-0010-design-review.md): slides, the page, notes on a slide, a saved edit. */

let t: TestServer;
afterEach(async () => {
  await t?.close();
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7]);
const PAGE =
  '<!doctype html><html><body><section class="slide"><h1 data-layer="Título">Oi</h1></section></body></html>';

test("a person reads the slides and the page, notes a slide's point and saves an edit as the next version", async () => {
  t = await createTestServer();
  const b = browser(t);
  await signUp(b, "ana@example.com");
  const { orgId, channelId, agentId } = await seedOrg(b);
  const deps = t.engine.videoReviews;
  const actor = { type: "agent" as const, agentId, channelId, runId: null };
  const file = (name: string, bytes: Uint8Array, contentType: string) =>
    createFileArtifact(deps.artifacts, actor, orgId, { title: name, name, bytes, contentType, channelId });
  const slide = await file("01.png", PNG, "image/png");
  const page = await file("peca.html", new TextEncoder().encode(PAGE), "text/html");
  const { review } = await sendDesignForReview(
    deps,
    { orgId, agentId, runId: crypto.randomUUID(), channelId, threadRootId: "", triggerMessageId: "" },
    { pages: [slide.id], sourceArtifactId: page.id, title: "Post" },
  );
  const base = `/api/app/organizations/${orgId}/video-reviews/${review.id}`;

  const listed = (await (await b(`/api/app/organizations/${orgId}/video-reviews`)).json()) as {
    reviews: { id: string; medium: string; cover: string | null }[];
  };
  expect(listed.reviews[0]).toMatchObject({
    id: review.id,
    medium: "design",
    cover: slide.id,
    pageCount: 1,
    account: null,
  });

  const picture = await b(`${base}/versions/1/pages/1`);
  expect(picture.status).toBe(200);
  expect(picture.headers.get("content-security-policy")).toBe("sandbox");
  expect(new Uint8Array(await picture.arrayBuffer())).toEqual(PNG);
  expect((await b(`${base}/versions/1/pages/2`)).status).toBe(404);

  // The page comes as text, never as a page of this site.
  const source = await b(`${base}/versions/1/source`);
  expect(source.headers.get("content-type")).toContain("text/plain");
  expect(await source.text()).toBe(PAGE);

  const note = await b(`${base}/notes`, {
    json: { version: 1, atMs: null, page: 1, x: 0.5, y: 0.2, kind: "type", body: "título maior" },
  });
  expect(note.status).toBe(200);
  expect(await note.json()).toMatchObject({ page: 1, kind: "type" });

  const saved = await b(`${base}/design`, {
    json: { baseVersion: 1, html: PAGE.replace("Oi", "Olá"), note: "título trocado" },
  });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({ version: 2, openNotes: 1 });
  expect(await (await b(`${base}/versions/2/source`)).text()).toContain("Olá");
  const stale = await b(`${base}/design`, { json: { baseVersion: 1, html: PAGE } });
  expect(stale.status).toBe(409);
  expect(((await stale.json()) as { error: { code: string } }).error.code).toBe("video_review.stale_version");

  // Without a session nothing of the piece leaves.
  const stranger = browser(t);
  expect((await stranger(`${base}/versions/1/source`)).status).toBe(401);
  expect((await stranger(`${base}/versions/1/pages/1`)).status).toBe(401);
});

test("a piece shows as its post: its slides counted, the Gestão client's name and Instagram handle as the profile", async () => {
  t = await createTestServer();
  const b = browser(t);
  await signUp(b, "ana@example.com");
  const { orgId, channelId, agentId } = await seedOrg(b);
  const deps = t.engine.videoReviews;
  await deps.db
    .insert(schema.portalClients)
    .values({ orgId, client: "norte", name: "Norte Capital", handle: "@nortecapital" });
  const actor = { type: "agent" as const, agentId, channelId, runId: null };
  const slides = await Promise.all(
    ["01.png", "02.png", "03.png"].map((name) =>
      createFileArtifact(deps.artifacts, actor, orgId, {
        title: name,
        name,
        bytes: PNG,
        contentType: "image/png",
        channelId,
      }),
    ),
  );
  const run = { orgId, agentId, runId: crypto.randomUUID(), channelId, threadRootId: "", triggerMessageId: "" };
  const forClient = await sendDesignForReview(deps, run, {
    pages: slides.map((s) => s.id),
    title: "Carrossel",
    portalClient: "Norte",
  });
  // A client named by the agent alone has no handle; nobody named: the apps say an Instagram user.
  const named = await sendDesignForReview(deps, run, { pages: [slides[0]?.id ?? ""], title: "Post", client: "Aurora" });
  const nobody = await sendDesignForReview(deps, run, { pages: [slides[0]?.id ?? ""], title: "Capa" });

  const { reviews } = (await (await b(`/api/app/organizations/${orgId}/video-reviews`)).json()) as {
    reviews: { id: string; pageCount: number; account: { name: string; handle: string | null } | null }[];
  };
  const of = (id: string) => reviews.find((r) => r.id === id);
  expect(of(forClient.review.id)).toMatchObject({
    pageCount: 3,
    account: { name: "Norte Capital", handle: "nortecapital" },
  });
  expect(of(named.review.id)).toMatchObject({ pageCount: 1, account: { name: "Aurora", handle: null } });
  expect(of(nobody.review.id)).toMatchObject({ pageCount: 1, account: null });
});

test("a person sends their own piece from Revisão: uploaded to a group, opened there, theirs to send again", async () => {
  t = await createTestServer();
  const b = browser(t);
  await signUp(b, "ana@example.com");
  const { orgId, channelId } = await seedOrg(b);
  const base = `/api/app/organizations/${orgId}`;
  const upload = async (name: string) => {
    const form = new FormData();
    form.append("file", new File([PNG], name, { type: "image/png" }));
    form.append("channelId", channelId);
    const res = await b(`${base}/artifacts/files`, { method: "POST", body: form });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };
  const slides = [await upload("01.png"), await upload("02.png")];
  const sent = await b(`${base}/video-reviews`, {
    json: { medium: "design", files: slides, title: "Carrossel", channelId },
  });
  expect(sent.status).toBe(200);
  const { review } = (await sent.json()) as { review: { id: string; medium: string; sender: { id: string } | null } };
  expect(review.medium).toBe("design");
  expect(review.sender).not.toBeNull();
  expect((await b(`${base}/video-reviews/${review.id}/versions/1/pages/2`)).status).toBe(200);

  // With no group nor task it has nowhere to live.
  const nowhere = await b(`${base}/video-reviews`, { json: { medium: "design", files: slides, title: "X" } });
  expect(nowhere.status).toBe(400);
  expect(((await nowhere.json()) as { error: { code: string } }).error.code).toBe("video_review.no_place");

  const next = await b(`${base}/video-reviews`, {
    json: { medium: "design", files: [await upload("01-v2.png")], reviewId: review.id },
  });
  expect(next.status).toBe(200);
  expect(((await next.json()) as { review: { version: number } }).review.version).toBe(2);
});

test("page preview route snaps sizes, sets cache headers, and returns 404 word when trashed", async () => {
  t = await createTestServer();
  const b = browser(t);
  await signUp(b, "ana@example.com");
  const { orgId, channelId, agentId } = await seedOrg(b);
  const deps = t.engine.videoReviews;
  const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 9, 9, 9]);
  const widths: number[] = [];
  deps.imagePreview = async (_bytes, { width }) => {
    widths.push(width);
    return { body: WEBP, contentType: "image/webp" };
  };
  const actor = { type: "agent" as const, agentId, channelId, runId: null };
  const slide = await createFileArtifact(deps.artifacts, actor, orgId, {
    title: "01.png",
    name: "01.png",
    bytes: PNG,
    contentType: "image/png",
    channelId,
  });
  const { review } = await sendDesignForReview(
    deps,
    { orgId, agentId, runId: crypto.randomUUID(), channelId, threadRootId: "", triggerMessageId: "" },
    { pages: [slide.id], title: "Story" },
  );
  const base = `/api/app/organizations/${orgId}/video-reviews/${review.id}`;

  const small = await b(`${base}/versions/1/pages/1?w=240`);
  expect(small.status).toBe(200);
  expect(small.headers.get("content-type")).toBe("image/webp");
  expect(small.headers.get("cache-control")).toBe("private, max-age=86400, immutable");
  expect(small.headers.get("x-design-preview")).toBe("320");
  expect(new Uint8Array(await small.arrayBuffer())).toEqual(WEBP);

  const large = await b(`${base}/versions/1/pages/1?w=1800`);
  expect(large.status).toBe(200);
  expect(large.headers.get("x-design-preview")).toBe("1200");
  expect(widths).toEqual([320, 1200]);

  const orig = await b(`${base}/versions/1/pages/1`);
  expect(orig.status).toBe(200);
  expect(orig.headers.get("x-design-preview")).toBe("original");
  expect(new Uint8Array(await orig.arrayBuffer())).toEqual(PNG);

  expect((await b(`${base}/versions/1/pages/1?w=0`)).status).toBe(400);
  expect((await b(`${base}/versions/1/pages/1?w=abc`)).status).toBe(400);

  // Trashing the slide archives the review and makes the page route return 404 with the removed-file message & code.
  const del = await b(`/api/app/organizations/${orgId}/artifacts/${slide.id}`, { method: "DELETE" });
  expect(del.status).toBe(204);
  const gone = await b(`${base}/versions/1/pages/1?w=720`);
  expect(gone.status).toBe(404);
  expect(await gone.json()).toMatchObject({
    error: { code: "video_review.file_removed", message: "The file of this version was removed" },
  });
});

test("pages.zip packs every slide of a version for download with a safe filename and requires a session", async () => {
  t = await createTestServer();
  const b = browser(t);
  await signUp(b, "ana@example.com");
  const { orgId, channelId, agentId } = await seedOrg(b);
  const deps = t.engine.videoReviews;
  const actor = { type: "agent" as const, agentId, channelId, runId: null };
  const slideBytes = (tag: number) => new Uint8Array([...PNG, tag]);
  const upload = (name: string, tag: number) =>
    createFileArtifact(deps.artifacts, actor, orgId, {
      title: name,
      name,
      bytes: slideBytes(tag),
      contentType: "image/png",
      channelId,
    });
  const s1 = await upload("01.png", 11);
  const s2 = await upload("02.png", 22);
  const { review } = await sendDesignForReview(
    deps,
    { orgId, agentId, runId: crypto.randomUUID(), channelId, threadRootId: "", triggerMessageId: "" },
    { pages: [s1.id, s2.id], title: "Carrossel" },
  );
  const base = `/api/app/organizations/${orgId}/video-reviews/${review.id}`;

  const res = await b(`${base}/versions/1/pages.zip?name=${encodeURIComponent('Carrossel 05/12!"')}`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("application/zip");
  expect(res.headers.get("content-disposition")).toBe('attachment; filename="Carrossel-05-12.zip"');
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("content-security-policy")).toBe("sandbox");

  const zipBytes = new Uint8Array(await res.arrayBuffer());
  expect(Array.from(zipBytes.slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
  const text = new TextDecoder("latin1").decode(zipBytes);
  expect(text).toContain("01.png");
  expect(text).toContain("02.png");

  expect((await b(`${base}/versions/0/pages.zip`)).status).toBe(400);
  const stranger = browser(t);
  expect((await stranger(`${base}/versions/1/pages.zip`)).status).toBe(401);
});
