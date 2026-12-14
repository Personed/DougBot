import { afterEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@talos/db";
import {
  createFileArtifact,
  createVideoReviewToolSource,
  getReviewTimeline,
  getVideoReview,
  sendForReview,
  setReviewTimeline,
  updateReviewTimeline,
  ValidationError,
  type VideoReviewDeps,
} from "../src";
import { validateJson } from "../src/tools/json-schema";
import {
  parseVideoTimeline,
  SET_REVIEW_TIMELINE_TOOL,
  TIMELINE_JSON_SCHEMA,
  TIMELINE_MAX_BYTES,
  TIMELINE_MAX_TRACKS,
} from "../src/video-timeline";
import { addUser, type Fixture, setup } from "./fixtures";

/** A reviewed version's edit as a multi-track timeline (`video-timeline.ts`). */

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const deps = (): VideoReviewDeps => ({
  db: f.db,
  pubsub: f.pubsub,
  artifacts: f.artifactDeps,
  engines: () => [],
  publicUrl: "https://doug.example/",
});

const video = (name: string) =>
  createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
    title: name,
    name,
    bytes: new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]),
    contentType: "video/mp4",
    channelId: f.general.id,
  });

const ctx = (agentId = f.agent.id) => ({
  orgId: f.org.id,
  agentId,
  runId: crypto.randomUUID(),
  channelId: f.general.id,
  threadRootId: "",
  triggerMessageId: "",
});

/** A short reel's edit: footage, a lettering, a whoosh, with a ramp and a marker. */
const timeline = () => ({
  version: 1,
  fps: 30,
  durationMs: 12_000,
  resolution: { width: 1080, height: 1920 },
  styleName: "Edição azul",
  renderEngine: "compositor",
  audioMaster: { integratedLufs: -14, truePeakDbtp: -1 },
  tracks: [
    { id: "v1", code: "V1", name: "Footage", kind: "video" },
    { id: "t1", code: "T1", name: "Lettering", kind: "text" },
    { id: "s1", code: "A2", name: "SFX", kind: "sfx", muted: false },
  ],
  clips: [
    {
      id: "c1",
      trackId: "v1",
      label: "Take 3",
      kind: "footage",
      startMs: 0,
      endMs: 8_000,
      sourceInMs: 1_200,
      sourceOutMs: 9_200,
      speedRamp: {
        points: [
          { offsetMs: 0, speed: 1 },
          { offsetMs: 4_000, speed: 2.5, easing: "whip" },
        ],
      },
      camera: { move: "push-in", fromScale: 1, toScale: 1.15, motionBlur: true, shutterAngle: 180 },
      effects: [{ name: "Grade", category: "color", params: { lut: "blue", strength: 0.7, on: true } }],
      cutCheck: { silenceMs: 1_700, safe: true },
    },
    {
      id: "c2",
      trackId: "t1",
      label: "Hook",
      kind: "lettering",
      startMs: 400,
      endMs: 2_400,
      text: { content: "Você sabia?", font: "Montserrat", safeZoneOk: true },
      transitionIn: { type: "whip", durationMs: 120 },
    },
    {
      id: "c3",
      trackId: "s1",
      label: "Whoosh",
      kind: "sfx",
      startMs: 380,
      endMs: 900,
      waveform: [0, 0.4, 1.8, -0.2, 0.9],
      audio: { gainDb: -6, hitMs: 120 },
    },
  ],
  markers: [{ id: "m1", atMs: 400, label: "Hook", kind: "hook" }],
});

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return error instanceof ValidationError ? error.code : String(error);
  }
  return null;
};

describe("parseVideoTimeline", () => {
  test("keeps a good edit, drops unknown keys and keeps waveform points within 0..1", () => {
    const raw = { ...timeline(), extra: "dropped" };
    const parsed = parseVideoTimeline(raw);
    expect(parsed.tracks.map((t) => t.id)).toEqual(["v1", "t1", "s1"]);
    expect(parsed.clips).toHaveLength(3);
    expect(parsed.clips[2]?.waveform).toEqual([0, 0.4, 1, 0, 0.9]);
    expect("extra" in parsed).toBe(false);
    expect(parsed.clips[0]?.effects?.[0]?.params).toEqual({ lut: "blue", strength: 0.7, on: true });
  });

  test("refuses what no editor could open", () => {
    const bad = (patch: (t: ReturnType<typeof timeline>) => unknown) =>
      code(() => parseVideoTimeline(patch(timeline())));
    expect(bad((t) => ({ ...t, version: 2 }))).toBe("video_review.bad_timeline");
    expect(bad((t) => ({ ...t, fps: 5 }))).toBe("video_review.bad_timeline");
    expect(bad((t) => ({ ...t, tracks: [] }))).toBe("video_review.bad_timeline");
    expect(bad(() => "not a timeline")).toBe("video_review.bad_timeline");
    expect(bad(() => undefined)).toBe("video_review.bad_timeline");
    // A clip on a track that isn't there, one that ends before it starts, a ramp too fast.
    expect(bad((t) => ({ ...t, clips: [{ ...t.clips[0], trackId: "nope" }] }))).toBe("video_review.bad_timeline");
    expect(bad((t) => ({ ...t, clips: [{ ...t.clips[0], startMs: 5_000, endMs: 4_000 }] }))).toBe(
      "video_review.bad_timeline",
    );
    expect(
      bad((t) => ({
        ...t,
        clips: [{ ...t.clips[0], speedRamp: { points: [{ offsetMs: 0, speed: 40 }] } }],
      })),
    ).toBe("video_review.bad_timeline");
    expect(bad((t) => ({ ...t, clips: [t.clips[0], t.clips[0]] }))).toBe("video_review.bad_timeline");
    expect(bad((t) => ({ ...t, tracks: [...t.tracks, t.tracks[0]] }))).toBe("video_review.bad_timeline");
    expect(
      bad((t) => ({
        ...t,
        tracks: Array.from({ length: TIMELINE_MAX_TRACKS + 1 }, (_, i) => ({
          id: `v${i}`,
          code: `V${i}`,
          name: "x",
          kind: "video",
        })),
        clips: [],
      })),
    ).toBe("video_review.bad_timeline");
    expect(bad((t) => ({ ...t, markers: [{ id: "m", atMs: 10, endMs: 5, label: "x", kind: "beat" }] }))).toBe(
      "video_review.bad_timeline",
    );
    // Larger than the cap, as JSON.
    expect(bad((t) => ({ ...t, styleName: "x".repeat(TIMELINE_MAX_BYTES) }))).toBe("video_review.bad_timeline");
  });

  test("its JSON Schema is plain and takes the same edit the parser takes", () => {
    expect(TIMELINE_JSON_SCHEMA.$schema).toBeUndefined();
    expect(TIMELINE_JSON_SCHEMA.type).toBe("object");
    expect(validateJson(TIMELINE_JSON_SCHEMA, timeline())).toEqual([]);
    expect(validateJson(TIMELINE_JSON_SCHEMA, { ...timeline(), fps: 500 }).length).toBeGreaterThan(0);
  });
});

describe("a review's timeline", () => {
  test("sent with the video, read by the team, flagged on the version, never in the review itself", async () => {
    f = await setup();
    const v1 = await video("reel.mp4");
    const sent = await sendForReview(deps(), ctx(), { artifactId: v1.id, title: "Reel", timeline: timeline() });
    const review = await getVideoReview(deps(), f.owner.id, f.org.id, sent.review.id);
    expect(review.versions[0]?.hasTimeline).toBe(true);
    expect(JSON.stringify(review)).not.toContain("Whoosh");
    const read = await getReviewTimeline(deps(), f.owner.id, f.org.id, sent.review.id, 1);
    expect(read?.clips.map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
    expect(read?.clips[2]?.waveform).toEqual([0, 0.4, 1, 0, 0.9]);

    // V2 without one: flagged off, read as null.
    const v2 = await video("reel-v2.mp4");
    await sendForReview(deps(), ctx(), { artifactId: v2.id, reviewId: sent.review.id });
    const again = await getVideoReview(deps(), f.owner.id, f.org.id, sent.review.id);
    expect(again.versions.map((v) => v.hasTimeline)).toEqual([true, false]);
    expect(await getReviewTimeline(deps(), f.owner.id, f.org.id, sent.review.id, 2)).toBeNull();
    // No such version.
    await expect(getReviewTimeline(deps(), f.owner.id, f.org.id, sent.review.id, 3)).rejects.toMatchObject({
      code: "video_review.bad_version",
    });
    // Someone outside the workspace reads nothing.
    const stranger = await addUser(f.db, "zed");
    await expect(getReviewTimeline(deps(), stranger.id, f.org.id, sent.review.id, 1)).rejects.toThrow("No such review");
  });

  test("a bad timeline sends nothing", async () => {
    f = await setup();
    const v1 = await video("reel.mp4");
    await expect(
      sendForReview(deps(), ctx(), { artifactId: v1.id, timeline: { ...timeline(), fps: 1 } }),
    ).rejects.toMatchObject({ code: "video_review.bad_timeline" });
    expect(await f.db.select().from(schema.videoReviews).where(eq(schema.videoReviews.orgId, f.org.id))).toEqual([]);
  });

  test("the agent that sent it keeps one on the newest version; another agent can't", async () => {
    f = await setup();
    const v1 = await video("reel.mp4");
    const sent = await sendForReview(deps(), ctx(), { artifactId: v1.id });
    expect((await getVideoReview(deps(), f.owner.id, f.org.id, sent.review.id)).versions[0]?.hasTimeline).toBe(false);

    const kept = await setReviewTimeline(deps(), ctx(), { reviewId: sent.review.id, timeline: timeline() });
    expect(kept).toEqual({ reviewId: sent.review.id, version: 1, clips: 3, tracks: 3 });
    expect((await getReviewTimeline(deps(), f.owner.id, f.org.id, sent.review.id, 1))?.durationMs).toBe(12_000);

    await expect(
      setReviewTimeline(deps(), ctx(crypto.randomUUID()), { reviewId: sent.review.id, timeline: timeline() }),
    ).rejects.toMatchObject({ code: "video_review.not_yours" });
    await expect(
      setReviewTimeline(deps(), ctx(), { reviewId: sent.review.id, version: 9, timeline: timeline() }),
    ).rejects.toMatchObject({ code: "video_review.bad_version" });
    await expect(
      setReviewTimeline(deps(), ctx(), { reviewId: sent.review.id, timeline: { nope: true } }),
    ).rejects.toMatchObject({ code: "video_review.bad_timeline" });
  });

  test("a person corrects it, and the agent's tool keeps one too", async () => {
    f = await setup();
    const v1 = await video("reel.mp4");
    const sent = await sendForReview(deps(), ctx(), { artifactId: v1.id, timeline: timeline() });
    const changed = { ...timeline(), markers: [{ id: "m2", atMs: 6_000, label: "Beat drop", kind: "beat" }] };
    const saved = await updateReviewTimeline(deps(), f.owner.id, f.org.id, sent.review.id, 1, changed);
    expect(saved.markers?.map((m) => m.label)).toEqual(["Beat drop"]);
    expect((await getReviewTimeline(deps(), f.owner.id, f.org.id, sent.review.id, 1))?.markers?.[0]?.id).toBe("m2");

    const source = createVideoReviewToolSource(deps());
    const tools = await source.tools({ ...ctx(), background: false } as never);
    const tool = tools.find((t) => t.name === SET_REVIEW_TIMELINE_TOOL);
    expect(tool).toBeDefined();
    expect(tools.find((t) => t.name === "send_for_review")?.inputSchema.properties).toHaveProperty("timeline");
    const out = await tool?.execute({ review_id: sent.review.id, timeline: timeline() }, ctx() as never);
    expect(out?.isError).toBeUndefined();
    expect(out?.content).toContain("3 tracks, 3 clips");
    const refused = await tool?.execute({ review_id: sent.review.id, timeline: { version: 1 } }, ctx() as never);
    expect(refused?.isError).toBe(true);
    expect(refused?.content).toContain("Timeline not kept");
  });
});
