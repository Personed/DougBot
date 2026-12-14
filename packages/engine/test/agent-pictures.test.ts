import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { type AvatarGif, AvatarGifTooHeavy, createFakeZimMedia, type MediaModel } from "@talos/adapters";
import { eq, schema } from "@talos/db";
import {
  type AgentPictureDeps,
  agentPhotoKey,
  agentPictureStudio,
  clearAgentMoods,
  forgetMediaCatalog,
  moodFileKind,
  moodPlan,
  pickAgentPortrait,
  portraitPlan,
  portraitPrompt,
  setAgentMoodFile,
  setAgentPhoto,
  settleAgentPicture,
  startAgentMoods,
  startAgentPortrait,
} from "../src";
import { type Fixture, setup } from "./fixtures";

// An agent's face made with AI and animated by state (docs/adr/doug-0167-animated-agent-pictures.md): which models
// are asked, a portrait picked as the photo, its states made into GIFs, a person's own files, and a new photo
// taking the old states with it.

const MODELS: MediaModel[] = [
  {
    id: "muse-image-1",
    kind: "image",
    label: "Muse Images 1.0",
    description: "Images.",
    qualities: ["1K", "2K"],
    defaultQuality: "1K",
    aspects: ["1:1", "16:9"],
    prices: { "1K": 8, "2K": 12 },
  },
  {
    id: "gpt-image-2-5",
    kind: "image",
    label: "GPT Image 2.5",
    description: "Images.",
    qualities: ["1K"],
    defaultQuality: "1K",
    aspects: ["1:1"],
    prices: { "1K": 2 },
  },
  {
    // Cheaper, but no square.
    id: "wide-only",
    kind: "video",
    label: "Wide",
    description: "Video.",
    qualities: ["480p"],
    defaultQuality: "480p",
    aspects: ["16:9"],
    durations: { min: 2, max: 10, default: 5 },
    audio: "none",
    inputs: { images: 0, videos: 0, audios: 0, firstFrame: true, lastFrame: true },
    prices: { "480p": { perSecond: true, credits: 1, silentCredits: 1 } },
  },
  {
    id: "first-only",
    kind: "video",
    label: "First only",
    description: "Video.",
    qualities: ["480p"],
    defaultQuality: "480p",
    aspects: ["1:1"],
    durations: { min: 2, max: 10, default: 5 },
    audio: "none",
    inputs: { images: 0, videos: 0, audios: 0, firstFrame: true, lastFrame: false },
    prices: { "480p": { perSecond: true, credits: 10, silentCredits: 10 } },
  },
  {
    id: "loop",
    kind: "video",
    label: "Loop",
    description: "Video.",
    qualities: ["480p"],
    defaultQuality: "480p",
    aspects: ["1:1", "9:16"],
    durations: { min: 2, max: 10, default: 5 },
    audio: "none",
    inputs: { images: 0, videos: 0, audios: 0, firstFrame: true, lastFrame: true },
    prices: { "480p": { perSecond: true, credits: 10, silentCredits: 10 } },
  },
];

/** A 1×1 PNG. */
const PNG = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
);
const GIF = new TextEncoder().encode("GIF89a-made");

let f: Fixture;
beforeAll(async () => {
  f = await setup();
});
afterAll(async () => {
  await f.close();
});
beforeEach(() => forgetMediaCatalog());

/** Every GIF asked of ffmpeg here, with what it was asked. */
const gifs: { loop: string; seconds?: number }[] = [];
const fakeGif: AvatarGif = async (_video, options) => {
  gifs.push(options);
  return GIF;
};
const deps = (zim = createFakeZimMedia({ credits: 1000, models: MODELS }), avatarGif: AvatarGif | null = fakeGif) =>
  ({ db: f.db, zimMedia: zim, blobs: f.platformBlobs, pubsub: f.pubsub, avatarGif }) satisfies AgentPictureDeps;

const agentRow = async () => {
  const [row] = await f.db
    .select({ photo: schema.agents.photo, photoMoods: schema.agents.photoMoods })
    .from(schema.agents)
    .where(eq(schema.agents.id, f.agent.id));
  return row;
};
const settle = async (d: AgentPictureDeps, id: string) => {
  const [row] = await f.db.select().from(schema.agentPictures).where(eq(schema.agentPictures.id, id));
  if (!row || !d.zimMedia) throw new Error("no row");
  await settleAgentPicture(d, row, await d.zimMedia.generation(f.org.id, id));
};

describe("which models are asked", () => {
  test("a portrait on Muse Images 1.0 at its cheapest square, never another image model", () => {
    expect(portraitPlan(MODELS)).toEqual({ model: "muse-image-1", quality: "1K", credits: 8 });
    expect(portraitPlan(MODELS.filter((m) => m.id !== "muse-image-1"))).toBeNull();
  });

  test("a portrait is asked from the look picked and the agent's role, with no words to write in it", () => {
    const prompt = portraitPrompt({
      style: "pixel",
      name: "Trip Planner",
      role: "Plans the team's trips",
      details: "",
    });
    expect(prompt).toStartWith("No text anywhere in the picture.");
    expect(prompt).toContain("A 32 by 32 pixel art avatar");
    // An image model draws what a prompt names even after "no": nothing that holds writing is ever named.
    expect(prompt).not.toMatch(/\b(badge|lanyard|sign|map|book|paper)\b/i);
    expect(prompt).toContain("never written: Plans the team's trips.");
    // The name is never sent beside a role: an image model writes it in the picture.
    expect(prompt).not.toContain("Trip Planner");
    expect(prompt).not.toContain("Also");
    expect(portraitPrompt({ style: "realistic", name: "Ana", details: "round glasses" })).toContain(
      "Also, never written: round glasses.",
    );
    // No role: the name is all there is to dress it by.
    expect(portraitPrompt({ style: "realistic", name: "Ana" })).toContain("never written: Ana.");
  });

  test("a state on the cheapest square clip from a first frame, a closed loop on a tie", () => {
    expect(moodPlan(MODELS)).toEqual({ model: "loop", quality: "480p", seconds: 3, loop: "frames", credits: 30 });
    expect(moodPlan(MODELS.filter((m) => m.id !== "loop"))).toMatchObject({ model: "first-only", loop: "bounce" });
    expect(moodPlan(MODELS.filter((m) => m.kind === "image"))).toBeNull();
  });

  test("a sent file is read by its bytes", () => {
    expect(moodFileKind(PNG)).toBe("still");
    expect(moodFileKind(GIF)).toBe("moving");
    expect(moodFileKind(new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]))).toBe("moving");
    expect(moodFileKind(new TextEncoder().encode("<svg/>"))).toBeNull();
  });
});

describe("the studio", () => {
  test("a portrait picked as the photo, animated in two states, then a new photo takes them away", async () => {
    const zim = createFakeZimMedia({ credits: 1000, models: MODELS });
    const d = deps(zim);
    const actor = { userId: f.owner.id, name: "Ana" };
    const portrait = await startAgentPortrait(d, actor, f.org.id, f.agent.id, {
      style: "animated",
      clientId: "click-0001",
    });
    // An image finishes at once on the fake: the job's first look settles it.
    await settle(d, portrait.id);
    let studio = await agentPictureStudio(d, f.owner.id, f.org.id, f.agent.id);
    expect(studio.portraitCredits).toBe(8);
    expect(studio.mood).toEqual({ credits: 30, seconds: 3 });
    expect(studio.portraits[0]).toMatchObject({ id: portrait.id, status: "succeeded" });
    expect(zim.balanceOf(f.org.id)).toBe(992);

    // The same click again starts nothing more.
    await startAgentPortrait(d, actor, f.org.id, f.agent.id, { style: "pixel", clientId: "click-0001" });
    expect(zim.balanceOf(f.org.id)).toBe(992);

    const { photo } = await pickAgentPortrait(d, f.owner.id, f.org.id, f.agent.id, portrait.id);
    expect((await agentRow())?.photo).toBe(photo);

    const started = await startAgentMoods(d, actor, f.org.id, f.agent.id, {
      moods: ["working", "sleeping"],
      clientId: "click-0002",
    });
    expect(started.map((p) => p.mood)).toEqual(["working", "sleeping"]);
    expect(zim.balanceOf(f.org.id)).toBe(992 - 60);
    // Asked again while they run: nothing new.
    expect(
      await startAgentMoods(d, actor, f.org.id, f.agent.id, { moods: ["working"], clientId: "click-0003" }),
    ).toEqual([]);

    for (const p of started) {
      zim.finish(f.org.id, p.id);
      await settle(d, p.id);
    }
    expect(gifs.at(-1)).toEqual({ loop: "frames" });
    const moods = (await agentRow())?.photoMoods;
    expect(Object.keys(moods ?? {}).sort()).toEqual(["sleeping", "working"]);
    expect(moods?.working).toMatch(/\/photo\/[0-9a-f]{16}\.gif$/);
    studio = await agentPictureStudio(d, f.owner.id, f.org.id, f.agent.id);
    expect(studio.moods.working?.url).toBe(moods?.working ?? "");

    // A new photo: the states were of someone else.
    await setAgentPhoto(d, f.owner.id, f.org.id, f.agent.id, PNG);
    expect((await agentRow())?.photoMoods).toBeNull();
    expect((await agentPictureStudio(d, f.owner.id, f.org.id, f.agent.id)).moods).toEqual({});
  });

  test("a person's own files: a still as WebP, a GIF made again, too heavy refused, cleared back to the photo", async () => {
    const d = deps();
    await setAgentPhoto(d, f.owner.id, f.org.id, f.agent.id, PNG);
    const still = await setAgentMoodFile(d, f.owner.id, f.org.id, f.agent.id, "idle", PNG);
    expect(still).toMatchObject({ mood: "idle", status: "succeeded", credits: 0 });
    expect(still.url).toMatch(/\.webp$/);
    const moving = await setAgentMoodFile(d, f.owner.id, f.org.id, f.agent.id, "waiting", GIF);
    expect(moving.url).toMatch(/\.gif$/);
    expect(gifs.at(-1)).toEqual({ loop: "frames", seconds: 6 });
    expect((await agentRow())?.photoMoods).toEqual({ idle: still.url ?? "", waiting: moving.url ?? "" });

    const heavy = deps(undefined, async () => {
      throw new AvatarGifTooHeavy(900_000);
    });
    await expect(setAgentMoodFile(heavy, f.owner.id, f.org.id, f.agent.id, "working", GIF)).rejects.toMatchObject({
      code: "agent_picture.too_heavy",
    });
    await expect(
      setAgentMoodFile(d, f.owner.id, f.org.id, f.agent.id, "working", new TextEncoder().encode("<svg/>")),
    ).rejects.toMatchObject({ code: "agent_picture.type" });
    // No ffmpeg here: a still still goes, a GIF doesn't.
    const noGif = deps(undefined, null);
    expect((await agentPictureStudio(noGif, f.owner.id, f.org.id, f.agent.id)).upload.moving).toBe(false);
    await expect(setAgentMoodFile(noGif, f.owner.id, f.org.id, f.agent.id, "working", GIF)).rejects.toMatchObject({
      code: "agent_picture.no_gif",
    });

    await clearAgentMoods(d, f.owner.id, f.org.id, f.agent.id);
    expect((await agentRow())?.photoMoods).toBeNull();
    const file = still.url?.split("/").pop() ?? "";
    expect(await f.platformBlobs.get(agentPhotoKey(f.org.id, f.agent.id, file))).toBeNull();
  });

  test("a state needs a photo first", async () => {
    await f.db.update(schema.agents).set({ photo: null, photoMoods: null }).where(eq(schema.agents.id, f.agent.id));
    await expect(setAgentMoodFile(deps(), f.owner.id, f.org.id, f.agent.id, "idle", PNG)).rejects.toMatchObject({
      code: "agent_picture.no_photo",
    });
  });
});
