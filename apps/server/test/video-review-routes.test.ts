import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import { createFileArtifact, sendForReview } from "@talos/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

/**
 * The review player's video over HTTP (docs/adr/doug-0012-editor-delivery.md, addendum 2026-11-27): an editor's master
 * plays at once while its light copy is made, a part at a time.
 */

let t: TestServer;
afterEach(async () => {
  await t?.close();
});

const MP4 = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]);

test("a master whose light copy is still being made plays at once: the player's parts, a 206 each", async () => {
  t = await createTestServer();
  const b = browser(t);
  await signUp(b, "ana@example.com");
  const { orgId, channelId, agentId } = await seedOrg(b);
  const deps = t.engine.videoReviews;
  const actor = { type: "agent" as const, agentId, channelId, runId: null };
  const master = await createFileArtifact(deps.artifacts, actor, orgId, {
    title: "master.mp4",
    name: "master.mp4",
    bytes: MP4,
    contentType: "video/mp4",
    channelId,
  });
  const { review } = await sendForReview(
    deps,
    { orgId, agentId, runId: crypto.randomUUID(), channelId, threadRootId: "", triggerMessageId: "" },
    { artifactId: master.id, title: "Master" },
  );
  // As an editor's master stands while its copy is made: larger than the server reads whole, the copy pending.
  await deps.db
    .update(schema.artifactVersions)
    .set({ size: 900 * 1024 * 1024 })
    .where(eq(schema.artifactVersions.artifactId, master.id));
  await deps.db
    .update(schema.videoReviewVersions)
    .set({ lightState: "pending" })
    .where(eq(schema.videoReviewVersions.reviewId, review.id));
  const video = `/api/app/organizations/${orgId}/video-reviews/${review.id}/versions/1/video`;

  // The first read a <video> makes, then a jump: only those bytes, never a 409 while the copy is made.
  const first = await b(video, { headers: { range: "bytes=0-" } });
  expect(first.status).toBe(206);
  expect(first.headers.get("content-range")).toBe(`bytes 0-11/${MP4.length}`);
  expect(first.headers.get("accept-ranges")).toBe("bytes");
  expect(first.headers.get("x-video-quality")).toBe("original");
  expect(first.headers.get("content-security-policy")).toBe("sandbox");
  expect(new Uint8Array(await first.arrayBuffer())).toEqual(MP4);
  const jump = await b(`${video}?quality=original`, { headers: { range: "bytes=4-7" } });
  expect(jump.status).toBe(206);
  expect(jump.headers.get("content-range")).toBe(`bytes 4-7/${MP4.length}`);
  expect(jump.headers.get("content-length")).toBe("4");
  expect(new Uint8Array(await jump.arrayBuffer())).toEqual(MP4.slice(4, 8));
  // Past the end: a 416 with the size.
  const past = await b(video, { headers: { range: "bytes=999999999999-" } });
  expect(past.status).toBe(416);
  // No range at all: the file's own download, which streams.
  const whole = await b(video);
  expect(whole.status).toBe(302);
  expect(whole.headers.get("location")).toBe(`/api/app/organizations/${orgId}/artifacts/${master.id}/file`);
});
