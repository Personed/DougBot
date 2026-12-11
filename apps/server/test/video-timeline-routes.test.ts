import { afterEach, expect, test } from "bun:test";
import { createFileArtifact, sendForReview } from "@talos/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

/** A reviewed version's edit as a multi-track timeline over HTTP (`video-timeline.ts` in the engine). */

let t: TestServer;
afterEach(async () => {
  await t?.close();
});

const MP4 = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]);

const timeline = () => ({
  version: 1,
  fps: 30,
  durationMs: 9_000,
  tracks: [
    { id: "v1", code: "V1", name: "Footage", kind: "video" },
    { id: "a1", code: "A1", name: "Music", kind: "music" },
  ],
  clips: [
    { id: "c1", trackId: "v1", label: "Take 1", kind: "footage", startMs: 0, endMs: 9_000 },
    { id: "c2", trackId: "a1", label: "Bed", kind: "music", startMs: 0, endMs: 9_000, waveform: [0.2, 3, -1] },
  ],
  markers: [{ id: "m1", atMs: 4_500, label: "Drop", kind: "beat" }],
});

test("a version's timeline: flagged on the review, read and replaced by the team, kept within its workspace", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  const ana = browser(t);
  await signUp(ana, "ana@example.com");
  const { orgId, channelId, agentId } = await seedOrg(ana);
  const deps = t.engine.videoReviews;
  const actor = { type: "agent" as const, agentId, channelId, runId: null };
  const file = await createFileArtifact(deps.artifacts, actor, orgId, {
    title: "reel.mp4",
    name: "reel.mp4",
    bytes: MP4,
    contentType: "video/mp4",
    channelId,
  });
  const { review } = await sendForReview(
    deps,
    { orgId, agentId, runId: crypto.randomUUID(), channelId, threadRootId: "", triggerMessageId: "" },
    { artifactId: file.id, title: "Reel" },
  );
  const base = `/api/app/organizations/${orgId}/video-reviews/${review.id}`;
  const url = `${base}/versions/1/timeline`;

  // None yet: flagged off, read as null.
  const before = (await (await ana(base)).json()) as { versions: { hasTimeline: boolean }[] };
  expect(before.versions.map((v) => v.hasTimeline)).toEqual([false]);
  const empty = await ana(url);
  expect(empty.status).toBe(200);
  expect(await empty.json()).toEqual({ timeline: null });

  // Replaced: the server's copy comes back, waveform points within 0..1, unknown keys dropped.
  const put = await ana(url, { method: "PUT", json: { timeline: { ...timeline(), stray: 1 } } });
  expect(put.status).toBe(200);
  const saved = (await put.json()) as { timeline: { clips: { waveform?: number[] }[]; stray?: number } };
  expect(saved.timeline.clips[1]?.waveform).toEqual([0.2, 1, 0]);
  expect(saved.timeline.stray).toBeUndefined();
  const read = (await (await ana(url)).json()) as { timeline: { markers: { label: string }[] } };
  expect(read.timeline.markers[0]?.label).toBe("Drop");
  const after = (await (await ana(base)).json()) as { versions: Record<string, unknown>[] };
  expect(after.versions[0]?.hasTimeline).toBe(true);
  // The review itself never carries the timeline.
  expect(JSON.stringify(after)).not.toContain("Drop");

  // A bad one, a version that isn't there, a version that isn't a number.
  const bad = await ana(url, { method: "PUT", json: { timeline: { ...timeline(), fps: 1 } } });
  expect(bad.status).toBe(400);
  expect(JSON.stringify(await bad.json())).toContain("video_review.bad_timeline");
  const missing = await ana(`${base}/versions/7/timeline`);
  expect(missing.status).toBe(400);
  expect(JSON.stringify(await missing.json())).toContain("video_review.bad_version");
  expect((await ana(`${base}/versions/x/timeline`)).status).toBe(400);

  // Someone of another workspace reads nothing, through theirs or this one's address.
  const bia = browser(t);
  await signUp(bia, "bia@example.com");
  const made = await bia("/api/app/organizations", { json: { name: "Beta" } });
  const other = { orgId: ((await made.json()) as { organization: { id: string } }).organization.id };
  expect(other.orgId).not.toBe(orgId);
  expect((await bia(url)).status).toBe(404);
  expect((await bia(url, { method: "PUT", json: { timeline: timeline() } })).status).toBe(404);
  const elsewhere = `/api/app/organizations/${other.orgId}/video-reviews/${review.id}/versions/1/timeline`;
  expect((await bia(elsewhere)).status).toBe(404);
  expect((await ana(elsewhere)).status).toBe(404);
  // Nobody signed in.
  expect((await browser(t)(url)).status).toBe(401);
});

test("the API lists both timeline routes", async () => {
  t = await createTestServer();
  const doc = (await (await t.app.request("/api/openapi.json")).json()) as {
    paths: Record<string, Record<string, unknown>>;
  };
  const path = doc.paths["/app/organizations/{orgId}/video-reviews/{reviewId}/versions/{version}/timeline"];
  expect(Object.keys(path ?? {}).sort()).toEqual(["get", "put"]);
});
